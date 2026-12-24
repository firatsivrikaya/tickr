//! Chart patterns by the rules TradingView's help gives for its auto chart patterns: each is a run of swings between 5/5
//! pivots in the last 600 bars, broken by a close, then followed until it reaches its target or fails. Where the help
//! names a tolerance but not its default, the values here are tickr's.

use crate::zigzag::{Swing, ZigZag};
use tickr_base::bar::Bar;

const RECENT: usize = 600;
const PIVOT_LEGS: usize = 10;
const ALIKE: f64 = 0.1;
const SHOULDERS_ALIKE: f64 = 0.25;
const CHANNEL_ALIKE: f64 = 0.2;
const NARROWS_TO: f64 = 0.7;
const MAX_ROLLBACK: f64 = 0.5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    HeadShoulders,
    Double,
    Triple,
    Triangle,
    Wedge,
    Flag,
    Pennant,
    Rectangle,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Awaiting,
    Reached,
    Failed,
    Indefinable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    Up,
    Down,
    Both,
}

/// A swing, turned upside down when the pattern is, so every rule is written for the upright one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Corner {
    pub x: usize,
    pub y: f64,
}

/// A straight line through a corner.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Edge {
    x: f64,
    y: f64,
    run: f64,
    rise: f64,
}

impl Edge {
    fn through(a: Corner, b: Corner) -> Edge {
        Edge { x: a.x as f64, y: a.y, run: b.x as f64 - a.x as f64, rise: b.y - a.y }
    }

    fn flat(y: f64) -> Edge {
        Edge { x: 0.0, y, run: 1.0, rise: 0.0 }
    }

    pub fn at(self, x: f64) -> f64 {
        self.y + (self.rise * (x - self.x)) / self.run
    }

    fn on(self, corner: Corner) -> f64 {
        self.at(corner.x as f64)
    }
}

#[derive(Clone, Copy, Debug)]
struct Fit {
    upper: Option<Edge>,
    lower: Option<Edge>,
    reach: f64,
    way: Way,
    /// Where a break up or down has failed.
    stop_up: f64,
    stop_down: f64,
    /// Beyond these before a break, there is no pattern.
    ceiling: Option<f64>,
    floor: Option<f64>,
    score: f64,
}

#[derive(Clone, Debug)]
pub struct Found {
    pub kind: Kind,
    pub flipped: bool,
    pub corners: Vec<Corner>,
    pub upper: Option<Edge>,
    pub lower: Option<Edge>,
    pub reach: f64,
    pub way: Way,
    pub status: Status,
    pub broken_at: Option<usize>,
    pub target: f64,
    pub ended_at: Option<usize>,
    pub tentative: bool,
    broke_up: bool,
    fit: Fit,
}

impl Found {
    pub fn sign(&self) -> f64 {
        if self.flipped { -1.0 } else { 1.0 }
    }

    fn first(&self) -> usize {
        self.corners[0].x
    }

    fn last(&self) -> usize {
        self.corners[self.corners.len() - 1].x
    }

    fn rank(&self) -> u8 {
        match self.status {
            Status::Awaiting => 2,
            Status::Indefinable => 0,
            _ => 1,
        }
    }
}

/// A top broken downwards.
fn top(lower: Edge, reach: f64, last: f64, apart: f64) -> Fit {
    Fit {
        upper: None,
        lower: Some(lower),
        reach,
        way: Way::Down,
        stop_up: f64::NAN,
        stop_down: last,
        ceiling: Some(last),
        floor: None,
        score: -apart / reach,
    }
}

fn double_top(c: &[Corner]) -> Option<Fit> {
    let [start, first, low, second] = *c else {
        return None;
    };
    let height = first.y.max(second.y) - low.y;
    let apart = (first.y - second.y).abs();
    (start.y <= low.y && apart <= ALIKE * height).then(|| top(Edge::flat(low.y), height, second.y, apart))
}

fn triple_top(c: &[Corner]) -> Option<Fit> {
    let [start, first, low1, second, low2, third] = *c else {
        return None;
    };
    let neck = low1.y.min(low2.y);
    let highest = first.y.max(second.y).max(third.y);
    let apart = highest - first.y.min(second.y).min(third.y);
    let height = highest - neck;
    let level = apart <= ALIKE * height && (low1.y - low2.y).abs() <= ALIKE * height;
    (start.y <= neck && level).then(|| top(Edge::flat(neck), height, third.y, apart))
}

fn head_shoulders(c: &[Corner]) -> Option<Fit> {
    let [start, left, low1, head, low2, right] = *c else {
        return None;
    };
    let neck = Edge::through(low1, low2);
    let height = head.y - neck.on(head);
    let (l, r) = (left.y - neck.on(left), right.y - neck.on(right));
    let apart = (l - r).abs();
    let refused = start.y > neck.on(start)
        || l.min(r) <= 0.0
        || l.max(r) > (1.0 - ALIKE) * height
        || left.y.max(right.y) >= head.y
        || apart > SHOULDERS_ALIKE * height;
    (!refused).then(|| top(neck, height, right.y, apart))
}

fn rectangle(c: &[Corner]) -> Option<Fit> {
    let [a, b, c, d] = *c else {
        return None;
    };
    let (high, low) = (a.y.max(c.y), b.y.min(d.y));
    let height = high - low;
    let level = high - a.y.min(c.y) <= ALIKE * height && b.y.max(d.y) - low <= ALIKE * height;
    level.then(|| Fit {
        upper: Some(Edge::flat(high)),
        lower: Some(Edge::flat(low)),
        reach: height,
        way: Way::Both,
        stop_up: d.y,
        stop_down: c.y,
        ceiling: None,
        floor: None,
        score: d.x as f64 - a.x as f64,
    })
}

fn triangle(c: &[Corner]) -> Option<Fit> {
    let [a, b, c, d, e] = *c else {
        return None;
    };
    let (upper, lower) = (Edge::through(a, e), Edge::through(b, d));
    let width = |c: Corner| upper.on(c) - lower.on(c);
    let base = width(a);
    let slack = ALIKE * base;
    let refused = !(width(e) > 0.0 && width(e) <= NARROWS_TO * base)
        || (c.y - upper.on(c)).abs() > ALIKE * width(c)
        || e.y - a.y > slack
        || lower.on(e) - lower.on(a) < -slack;
    (!refused).then_some(Fit {
        upper: Some(upper),
        lower: Some(lower),
        reach: base,
        way: Way::Both,
        stop_up: d.y,
        stop_down: e.y,
        ceiling: None,
        floor: None,
        score: e.x as f64 - a.x as f64,
    })
}

fn rising_wedge(c: &[Corner], starts_high: bool) -> Option<Fit> {
    let [a, b, c, d] = *c else {
        return None;
    };
    let (highs, lows) = if starts_high { ((a, c), (b, d)) } else { ((b, d), (a, c)) };
    let (upper, lower) = (Edge::through(highs.0, highs.1), Edge::through(lows.0, lows.1));
    let base = upper.on(a) - lower.on(a);
    let end = upper.on(d) - lower.on(d);
    let slack = ALIKE * base;
    let refused = !(end > 0.0 && end <= NARROWS_TO * base)
        || upper.on(d) - upper.on(a) <= slack
        || lower.on(d) - lower.on(a) <= slack;
    (!refused).then_some(Fit {
        upper: Some(upper),
        lower: Some(lower),
        reach: base,
        way: Way::Down,
        stop_up: f64::NAN,
        stop_down: highs.1.y,
        ceiling: None,
        floor: None,
        score: d.x as f64 - a.x as f64,
    })
}

fn bull_flag(c: &[Corner]) -> Option<Fit> {
    let [start, top, low1, high, low2] = *c else {
        return None;
    };
    let pole = top.y - start.y;
    let upper = Edge::through(top, high);
    let depths = (upper.on(low1) - low1.y, upper.on(low2) - low2.y);
    let depth = depths.0.max(depths.1);
    let floor = top.y - MAX_ROLLBACK * pole;
    let off = (depths.0 - depths.1).abs() / depth;
    let lowest = low1.y.min(low2.y);
    let refused = high.y >= top.y || off > CHANNEL_ALIKE || lowest < floor;
    (!refused).then(|| Fit {
        upper: Some(upper),
        lower: Some(Edge { y: upper.y - depth, ..upper }),
        reach: pole,
        way: Way::Up,
        stop_up: lowest,
        stop_down: f64::NAN,
        ceiling: None,
        floor: Some(floor),
        score: -off,
    })
}

fn bull_pennant(c: &[Corner]) -> Option<Fit> {
    let [start, top, low1, high, low2] = *c else {
        return None;
    };
    let pole = top.y - start.y;
    let refused = high.y >= top.y || low2.y <= low1.y || top.y - low1.y > MAX_ROLLBACK * pole;
    (!refused).then(|| Fit {
        upper: Some(Edge::through(top, high)),
        lower: Some(Edge::through(low1, low2)),
        reach: pole,
        way: Way::Up,
        stop_up: low2.y,
        stop_down: f64::NAN,
        ceiling: None,
        floor: None,
        score: low2.x as f64 - start.x as f64,
    })
}

impl Kind {
    pub const ALL: [(Kind, &'static str, &'static str); 8] = [
        (Kind::HeadShoulders, "headShoulders", "Head and shoulders, and inverse"),
        (Kind::Double, "double", "Double top and bottom"),
        (Kind::Triple, "triple", "Triple top and bottom"),
        (Kind::Triangle, "triangle", "Triangle"),
        (Kind::Wedge, "wedge", "Rising and falling wedge"),
        (Kind::Flag, "flag", "Bullish and bearish flag"),
        (Kind::Pennant, "pennant", "Bullish and bearish pennant"),
        (Kind::Rectangle, "rectangle", "Rectangle"),
    ];

    pub fn name(self, flipped: bool) -> &'static str {
        match (self, flipped) {
            (Kind::HeadShoulders, false) => "Head and shoulders",
            (Kind::HeadShoulders, true) => "Inverse head and shoulders",
            (Kind::Double, false) => "Double top",
            (Kind::Double, true) => "Double bottom",
            (Kind::Triple, false) => "Triple top",
            (Kind::Triple, true) => "Triple bottom",
            (Kind::Triangle, _) => "Triangle",
            (Kind::Wedge, false) => "Rising wedge",
            (Kind::Wedge, true) => "Falling wedge",
            (Kind::Flag, false) => "Bullish flag",
            (Kind::Flag, true) => "Bearish flag",
            (Kind::Pennant, false) => "Bullish pennant",
            (Kind::Pennant, true) => "Bearish pennant",
            (Kind::Rectangle, _) => "Rectangle",
        }
    }

    fn corners(self) -> usize {
        match self {
            Kind::HeadShoulders | Kind::Triple => 6,
            Kind::Triangle | Kind::Flag | Kind::Pennant => 5,
            Kind::Double | Kind::Wedge | Kind::Rectangle => 4,
        }
    }

    /// From which corner on the closes must stay inside.
    fn inside(self) -> usize {
        usize::from(!matches!(self, Kind::Triangle | Kind::Wedge | Kind::Rectangle))
    }

    /// Whether the upright pattern starts at a high. A wedge may start at either.
    fn starts_high(self) -> Option<bool> {
        match self {
            Kind::Wedge => None,
            Kind::Triangle | Kind::Rectangle => Some(true),
            _ => Some(false),
        }
    }

    fn fit(self, corners: &[Corner], starts_high: bool) -> Option<Fit> {
        match self {
            Kind::HeadShoulders => head_shoulders(corners),
            Kind::Double => double_top(corners),
            Kind::Triple => triple_top(corners),
            Kind::Triangle => triangle(corners),
            Kind::Wedge => rising_wedge(corners, starts_high),
            Kind::Flag => bull_flag(corners),
            Kind::Pennant => bull_pennant(corners),
            Kind::Rectangle => rectangle(corners),
        }
    }
}

pub struct ChartPatterns {
    kinds: Vec<Kind>,
    zigzag: ZigZag,
    /// High, low and close of every bar, the forming one last.
    bars: Vec<[f64; 3]>,
    closed: usize,
    found: Vec<Found>,
    shown: Vec<Found>,
}

impl ChartPatterns {
    pub fn new(kinds: Vec<Kind>) -> ChartPatterns {
        let zigzag = ZigZag::new(PIVOT_LEGS, 0.0);
        ChartPatterns { kinds, zigzag, bars: Vec::new(), closed: 0, found: Vec::new(), shown: Vec::new() }
    }

    pub fn last_bar(&self) -> usize {
        self.bars.len().saturating_sub(1)
    }

    pub fn step(&mut self, c: &Bar, commit: bool) {
        let at = self.closed;
        self.bars.truncate(at);
        self.bars.push([c.high, c.low, c.close]);
        let (count, newest) = (self.zigzag.pivots().len(), self.zigzag.pivots().last().copied());
        self.zigzag.step(c, commit);
        self.shown = self.found.iter().filter_map(|p| self.advance(p.clone(), at)).collect();
        if !commit {
            return;
        }
        self.closed += 1;
        let pivots = self.zigzag.pivots();
        let replaced = count > 0 && pivots.get(count - 1).copied() != newest;
        for n in if replaced { count } else { count + 1 }..=pivots.len() {
            let fresh = self.matches(&pivots[..n], at, false);
            if !fresh.is_empty() {
                self.shown.retain(|p| p.first() + RECENT >= at);
                self.shown.extend(fresh);
            }
        }
        self.found.clone_from(&self.shown);
    }

    pub fn patterns(&self, emerging: bool) -> Vec<Found> {
        let at = self.last_bar();
        let mut all = self.shown.clone();
        if let Some(tip) = self.zigzag.tip.filter(|_| emerging) {
            let mut run = self.zigzag.latest(6);
            run.push(tip);
            all.extend(self.matches(&run, at, true));
        }
        let settled = |p: &Found| emerging || p.broken_at.is_some() || p.fit.ceiling.is_none();
        all.retain(|p| p.first() + RECENT >= at && settled(p));
        without_overlaps(all)
    }

    /// Every pattern the last swings make.
    fn matches(&self, swings: &[Swing], at: usize, tentative: bool) -> Vec<Found> {
        let mut out = Vec::new();
        for &kind in &self.kinds {
            let Some(start) = swings.len().checked_sub(kind.corners()) else {
                continue;
            };
            let run = &swings[start..];
            let ways: &[bool] = match kind.starts_high() {
                None => &[false, true],
                Some(high) if high == run[0].high => &[false],
                Some(_) => &[true],
            };
            for &flipped in ways {
                out.extend(self.fit(kind, run, flipped, at, tentative));
            }
        }
        out
    }

    fn fit(&self, kind: Kind, run: &[Swing], flipped: bool, at: usize, tentative: bool) -> Option<Found> {
        let sign = if flipped { -1.0 } else { 1.0 };
        let corners: Vec<Corner> = run.iter().map(|s| Corner { x: s.index, y: s.price * sign }).collect();
        let fit = kind.fit(&corners, run[0].high != flipped)?;
        let end = corners[corners.len() - 1].x;
        if !self.stays_inside(&fit, sign, corners[kind.inside()].x, end) {
            return None;
        }
        let found = Found {
            kind,
            flipped,
            corners,
            upper: fit.upper,
            lower: fit.lower,
            reach: fit.reach,
            way: fit.way,
            status: Status::Awaiting,
            broken_at: None,
            target: f64::NAN,
            ended_at: None,
            tentative,
            broke_up: false,
            fit,
        };
        (end + 1..=at).try_fold(found, |found, i| self.advance(found, i))
    }

    fn stays_inside(&self, fit: &Fit, sign: f64, from: usize, to: usize) -> bool {
        let slack = fit.reach * 1e-9;
        (from..=to).all(|i| {
            let (x, close) = (i as f64, self.bars[i][2] * sign);
            !(fit.upper.is_some_and(|e| close > e.at(x) + slack) || fit.lower.is_some_and(|e| close < e.at(x) - slack))
        })
    }

    /// The pattern after bar `i`, or none when the bar undid it.
    fn advance(&self, mut p: Found, i: usize) -> Option<Found> {
        if p.ended_at.is_some() {
            return Some(p);
        }
        let [h, l, c] = self.bars[i];
        let (high, low, close) = if p.flipped { (-l, -h, -c) } else { (h, l, c) };
        let end = |mut p: Found, status: Status| {
            p.status = status;
            p.ended_at = Some(i);
            Some(p)
        };
        if p.broken_at.is_some() {
            let reached = if p.broke_up { high >= p.target } else { low <= p.target };
            let failed = if p.broke_up { low < p.fit.stop_up } else { high > p.fit.stop_down };
            return match (reached, failed) {
                (true, true) => end(p, Status::Indefinable),
                (true, false) => end(p, Status::Reached),
                (false, true) => end(p, Status::Failed),
                (false, false) => Some(p),
            };
        }
        if p.fit.ceiling.is_some_and(|ceiling| high > ceiling) {
            return None;
        }
        let x = i as f64;
        let above = p.upper.map(|e| e.at(x)).filter(|edge| close > *edge);
        let below = p.lower.map(|e| e.at(x)).filter(|edge| close < *edge);
        let (target, reached) = match (above, below) {
            (None, None) if p.fit.floor.is_some_and(|floor| low < floor) => return end(p, Status::Failed),
            (None, None) => return Some(p),
            (Some(edge), None) if p.way != Way::Down => (edge + p.reach, high >= edge + p.reach),
            (None, Some(edge)) if p.way != Way::Up => (edge - p.reach, low <= edge - p.reach),
            _ => return end(p, Status::Failed),
        };
        p.broke_up = above.is_some();
        p.broken_at = Some(i);
        p.target = target;
        if reached { end(p, Status::Reached) } else { Some(p) }
    }
}

fn without_overlaps(mut all: Vec<Found>) -> Vec<Found> {
    all.sort_by(|a, b| b.rank().cmp(&a.rank()).then(b.fit.score.total_cmp(&a.fit.score)).then(b.last().cmp(&a.last())));
    let mut kept: Vec<Found> = Vec::new();
    for p in all {
        if !kept.iter().any(|k| k.kind == p.kind && k.first() < p.last() && p.first() < k.last()) {
            kept.push(p);
        }
    }
    kept.sort_by_key(|p| (p.first(), p.last()));
    kept
}
