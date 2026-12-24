//! Drawings made of points: what lines, areas and words each kind is, for drawing it and for telling whether the pointer
//! is on it.

use crate::canvas::{Align, Baseline, Canvas, FONT_BOLD, FONT_SMALL, Font};
use crate::drawing::{Drawing, FIB_COLORS, Fib, Kind, Stat, fib_name, fib_tool};
use crate::look::{Dash, legible};
use crate::sheet::{Hit, NEAR, Sheet, inside, near_line};
use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, GOLDEN_RATIO, PI, TAU};
use tickr_base::number::{fixed, round};
use tickr_study::color::Color;

pub type Poly = Vec<(f64, f64)>;

pub const WHITE: Color = Color::rgb(0xffffff);
const CURVE_STEPS: usize = 48;
const SPEED: [f64; 7] = [0.0, 0.25, 0.382, 0.5, 0.618, 0.75, 1.0];
const GANN: [f64; 9] = [8.0, 4.0, 3.0, 2.0, 1.0, 1.0 / 2.0, 1.0 / 3.0, 1.0 / 4.0, 1.0 / 8.0];

/// A line in a colour of its own, which may be named.
struct Level {
    line: Poly,
    color: Color,
    text: String,
    at: (f64, f64, Align, Baseline),
}

impl Level {
    fn new(line: Poly, color: Color, text: String, x: f64, y: f64, align: Align, baseline: Baseline) -> Level {
        Level { line, color, text, at: (x, y, align, baseline) }
    }

    fn plain(line: Poly, color: Color) -> Level {
        Level::new(line, color, String::new(), 0.0, 0.0, Align::Left, Baseline::Top)
    }
}

struct Geometry {
    lines: Vec<Poly>,
    fills: Vec<Poly>,
    /// How strongly the areas are filled. At nothing they still catch the pointer.
    alpha: f64,
    levels: Vec<Level>,
}

impl Default for Geometry {
    fn default() -> Geometry {
        Geometry { lines: Vec::new(), fills: Vec::new(), alpha: 0.12, levels: Vec::new() }
    }
}

fn lines(lines: Vec<Poly>) -> Geometry {
    Geometry { lines, ..Geometry::default() }
}

fn areas(fills: Vec<Poly>, alpha: f64) -> Geometry {
    Geometry { fills, alpha, ..Geometry::default() }
}

fn leveled(levels: Vec<Level>) -> Geometry {
    Geometry { levels, ..Geometry::default() }
}

struct Shape<'a> {
    v: &'a Sheet<'a>,
    d: &'a Drawing,
    at: Poly,
    color: Color,
}

/// A line carried on past its ends, far off the screen.
pub fn extend(from: (f64, f64), to: (f64, f64), is_back: bool, is_ahead: bool) -> [(f64, f64); 2] {
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    let far = 1e5 / dx.hypot(dy).max(1e-9);
    let (dx, dy) = (dx * far, dy * far);
    [if is_back { (from.0 - dx, from.1 - dy) } else { from }, if is_ahead { (to.0 + dx, to.1 + dy) } else { to }]
}

fn ray(from: (f64, f64), to: (f64, f64)) -> Poly {
    extend(from, to, false, true).to_vec()
}

/// Words on a filled box, from this height down.
pub fn label(c: &mut Canvas, text: &[String], x: f64, y: f64, back: Color, align: Align) {
    c.pen.font = FONT_SMALL;
    let w = text.iter().map(|t| c.width_of(t)).fold(f64::NEG_INFINITY, f64::max) + 12.0;
    let left = if align == Align::Center { x - w / 2.0 } else { x };
    c.fill_with(back);
    c.begin();
    c.round_rect(left, y, w, text.len() as f64 * 15.0 + 6.0, 4.0);
    c.fill();
    c.fill_with(WHITE);
    (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Top);
    for (i, t) in text.iter().enumerate() {
        c.write(t, left + w / 2.0, y + 4.0 + i as f64 * 15.0);
    }
}

pub fn arrow_head(c: &mut Canvas, from: (f64, f64), to: (f64, f64), color: Color, width: f64) {
    let angle = (to.1 - from.1).atan2(to.0 - from.0);
    let len = 9.0 + width * 2.0;
    c.pen.dash = [0.0; 2];
    c.fill_with(color);
    c.begin();
    c.move_to(to.0, to.1);
    for side in [angle - 0.42, angle + 0.42] {
        c.line_to(to.0 - len * side.cos(), to.1 - len * side.sin());
    }
    c.close();
    c.fill();
}

fn price_change(v: &Sheet, from: f64, to: f64) -> String {
    format!("{}{}", if to >= from { "+" } else { "" }, v.price(to - from))
}

pub fn percent_change(from: f64, to: f64) -> String {
    let percent = if from == 0.0 { 0.0 } else { (to - from) / from * 100.0 };
    format!("{}{}%", if percent >= 0.0 { "+" } else { "" }, fixed(percent, 2))
}

pub fn change(v: &Sheet, from: f64, to: f64) -> String {
    format!("{} ({})", price_change(v, from, to), percent_change(from, to))
}

fn degrees(from: (f64, f64), to: (f64, f64)) -> f64 {
    (from.1 - to.1).atan2(to.0 - from.0) * 180.0 / PI
}

/// Clears the bell of an alert on the line, which sits 12 px right of the same point.
const STATS_GAP: f64 = 24.0;

pub fn line_stats(c: &mut Canvas, v: &Sheet, d: &Drawing, stats: &[Stat], color: Color) {
    let ((t1, p1), (t2, p2)) = (d.points[0], d.points[1]);
    let (from, to) = (v.at(d.points[0]), v.at(d.points[1]));
    let has = |stat: Stat| stats.contains(&stat);
    let moved = match (has(Stat::Price), has(Stat::Percent)) {
        (true, true) => change(v, p1, p2),
        (true, false) => price_change(v, p1, p2),
        (false, true) => percent_change(p1, p2),
        (false, false) => String::new(),
    };
    let span = if has(Stat::Bars) { v.span(t1, t2) } else { String::new() };
    let angle = if has(Stat::Angle) { fixed(degrees(from, to), 1) + "°" } else { String::new() };
    let mut text = vec![moved, span, angle];
    text.retain(|t| !t.is_empty());
    if text.is_empty() {
        return;
    }
    let rises_right = (to.1 - from.1) * (to.0 - from.0) < 0.0;
    let y = if rises_right { to.1 + 8.0 } else { to.1 - text.len() as f64 * 15.0 - 14.0 };
    label(c, &text, to.0 + STATS_GAP, y, color.faded(0.85), Align::Left);
}

fn sample(n: usize, at: impl Fn(f64) -> (f64, f64)) -> Poly {
    (0..=n).map(|i| at(i as f64 / n as f64)).collect()
}

fn arc_around(center: (f64, f64), r: f64, from: f64, sweep: f64) -> Poly {
    sample(64, |t| (center.0 + r * (from + sweep * t).cos(), center.1 + r * (from + sweep * t).sin()))
}

fn boxed(a: (f64, f64), b: (f64, f64)) -> Poly {
    vec![a, (b.0, a.1), b, (a.0, b.1)]
}

fn closed(mut poly: Poly) -> Poly {
    poly.push(poly[0]);
    poly
}

fn center(a: (f64, f64), b: (f64, f64)) -> (f64, f64) {
    ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0)
}

/// How far it is to turn from one direction to another, the short way.
fn sweep(a: f64, b: f64) -> f64 {
    ((b - a + 3.0 * PI) % TAU) - PI
}

/// The middle and radius of the circle through three points. None when they are in line.
fn circle_through(a: (f64, f64), b: (f64, f64), c: (f64, f64)) -> Option<((f64, f64), f64)> {
    let d = 2.0 * (a.0 * (b.1 - c.1) + b.0 * (c.1 - a.1) + c.0 * (a.1 - b.1));
    if d.abs() < 1e-6 {
        return None;
    }
    let square = |p: (f64, f64)| p.0 * p.0 + p.1 * p.1;
    let (a2, b2, c2) = (square(a), square(b), square(c));
    let x = (a2 * (b.1 - c.1) + b2 * (c.1 - a.1) + c2 * (a.1 - b.1)) / d;
    let y = (a2 * (c.0 - b.0) + b2 * (a.0 - c.0) + c2 * (b.0 - a.0)) / d;
    Some(((x, y), (a.0 - x).hypot(a.1 - y)))
}

fn fat_arrow(from: (f64, f64), to: (f64, f64), head: f64) -> Poly {
    let length = (to.0 - from.0).hypot(to.1 - from.1);
    let len = if length == 0.0 { 1.0 } else { length };
    let (ux, uy) = ((to.0 - from.0) / len, (to.1 - from.1) / len);
    let h = head.min(len);
    let neck = (to.0 - ux * h, to.1 - uy * h);
    let beside = |p: (f64, f64), by: f64| (p.0 - uy * by, p.1 + ux * by);
    let (w, s) = (head * 0.55, head * 0.18);
    vec![beside(from, s), beside(neck, s), beside(neck, w), to, beside(neck, -w), beside(neck, -s), beside(from, -s)]
}

fn level_color(k: usize) -> Color {
    FIB_COLORS[k % FIB_COLORS.len()]
}

fn rings(center: (f64, f64), r: f64, levels: &[(f64, Color, String)], from: f64, sweep: f64, angle: f64) -> Geometry {
    let ring = |(value, color, text): &(f64, Color, String)| {
        let (x, y) = (center.0 + r * value * angle.cos() + 3.0, center.1 + r * value * angle.sin() - 2.0);
        let line = arc_around(center, r * value, from, sweep);
        Level::new(line, *color, text.clone(), x, y, Align::Left, Baseline::Bottom)
    };
    leveled(levels.iter().map(ring).collect())
}

/// The names of a pattern's points.
fn names(kind: Kind) -> &'static [&'static str] {
    match kind {
        Kind::Xabcd | Kind::Cypher => &["X", "A", "B", "C", "D"],
        Kind::Abcd | Kind::TrianglePattern => &["A", "B", "C", "D"],
        Kind::HeadShoulders => &["", "Left shoulder", "", "Head", "", "Right shoulder"],
        Kind::ThreeDrives => &["", "Drive 1", "", "Drive 2", "", "Drive 3"],
        Kind::ElliottImpulse => &["(0)", "(1)", "(2)", "(3)", "(4)", "(5)"],
        Kind::ElliottCorrection => &["(0)", "(A)", "(B)", "(C)"],
        Kind::ElliottTriangle => &["(0)", "(A)", "(B)", "(C)", "(D)", "(E)"],
        Kind::ElliottDouble => &["(0)", "(W)", "(X)", "(Y)"],
        Kind::ElliottTriple => &["(0)", "(W)", "(X)", "(Y)", "(X)", "(Z)"],
        _ => &[],
    }
}

impl<'a> Shape<'a> {
    fn new(v: &'a Sheet<'a>, d: &'a Drawing, color: Color) -> Shape<'a> {
        Shape { v, d, at: d.points.iter().map(|p| v.at(*p)).collect(), color }
    }

    /// Where a point is. Nowhere while it isn't placed yet.
    fn p(&self, k: usize) -> (f64, f64) {
        self.at.get(k).copied().unwrap_or((f64::NAN, f64::NAN))
    }

    fn part(&self, from: usize, to: usize) -> Poly {
        self.at[from.min(self.at.len())..(to + 1).min(self.at.len())].to_vec()
    }

    /// Each level of a Fibonacci tool: how far, in what colour, and what it says.
    fn fib_levels(&self, fib: &Fib) -> Vec<(f64, Color, String)> {
        let one = fib.color(self.v.theme);
        fib.shown.iter().map(|l| (l.value, one.unwrap_or(l.color), fib.text(l.value))).collect()
    }

    fn verticals(&self, levels: &[(f64, Color, String)], at: impl Fn(f64) -> f64) -> Vec<Level> {
        let (top, bottom) = (self.v.top, self.v.bottom);
        let line = |(value, color, text): &(f64, Color, String)| {
            let x = at(*value);
            let line = vec![(x, top), (x, bottom)];
            Level::new(line, *color, text.clone(), x + 3.0, bottom - 4.0, Align::Left, Baseline::Bottom)
        };
        levels.iter().map(line).filter(|l| l.line[0].0.abs() < 1e5).collect()
    }

    fn pitchfork(&self, from: (f64, f64)) -> Geometry {
        let (a, b, c) = (self.p(0), self.p(1), self.p(2));
        let end = extend(from, center(b, c), false, true)[1];
        let carried = |p: (f64, f64)| (p.0 + end.0 - from.0, p.1 + end.1 - from.1);
        let lines = vec![vec![from, end], vec![b, carried(b)], vec![c, carried(c)], vec![b, c], vec![a, from]];
        Geometry { lines, ..areas(vec![vec![b, carried(b), carried(c), c]], 0.08) }
    }

    /// How far price goes from one point to another.
    fn leg(&self, a: usize, b: usize) -> f64 {
        let price = |k: usize| self.d.points.get(k).map_or(f64::NAN, |p| p.1);
        (price(b) - price(a)).abs()
    }

    /// A line between two points that says how one leg compares with another.
    fn ratio(&self, a: usize, b: usize, leg: (usize, usize), to: (usize, usize)) -> Level {
        let ratio = self.leg(leg.0, leg.1) / self.leg(to.0, to.1);
        let text = if ratio.is_finite() { fixed(ratio, 3) } else { String::new() };
        let (x, y) = center(self.p(a), self.p(b));
        let line = vec![self.p(a), self.p(b)];
        Level::new(line, self.color.faded(0.6), text, x, y - 3.0, Align::Center, Baseline::Bottom)
    }

    fn harmonic(&self) -> Geometry {
        let n = self.at.len();
        if n < 3 {
            return lines(vec![self.at.clone()]);
        }
        let is_cypher = self.d.kind == Kind::Cypher;
        let mut levels = vec![self.ratio(0, 2, (1, 2), (0, 1))];
        if n > 3 {
            levels.push(if is_cypher { self.ratio(0, 3, (0, 3), (0, 1)) } else { self.ratio(1, 3, (2, 3), (1, 2)) });
        }
        if n > 4 && is_cypher {
            levels.push(self.ratio(0, 4, (3, 4), (0, 3)));
        } else if n > 4 {
            levels.push(self.ratio(2, 4, (3, 4), (2, 3)));
            levels.push(self.ratio(0, 4, (1, 4), (0, 1)));
        }
        let mut fills = vec![self.part(0, 2)];
        if n > 4 {
            fills.push(self.part(2, 4));
        }
        Geometry { lines: vec![self.at.clone()], fills, levels, ..Geometry::default() }
    }

    fn head_shoulders(&self) -> Geometry {
        let n = self.at.len();
        if n < 5 {
            return lines(vec![self.at.clone()]);
        }
        let (from, to) = (self.p(2), self.p(4));
        let slope = if to.0 == from.0 { 0.0 } else { (to.1 - from.1) / (to.0 - from.0) };
        let neck = |x: f64| (x, from.1 + slope * (x - from.0));
        let (left, right) = (neck(self.p(0).0), neck(self.p(n - 1).0));
        let mut shape = self.at.clone();
        shape.extend([right, left]);
        Geometry { lines: vec![self.at.clone(), vec![left, right]], ..areas(vec![shape], 0.12) }
    }

    fn arc(&self) -> Geometry {
        let (a, b, c) = (self.p(0), self.p(1), self.p(2));
        let Some((o, r)) = circle_through(a, c, b) else {
            return lines(vec![vec![a, b]]);
        };
        let angle = |p: (f64, f64)| (p.1 - o.1).atan2(p.0 - o.0);
        let from = angle(a);
        let turn = |to: f64| ((to - from) % TAU + TAU) % TAU;
        let (end, past) = (turn(angle(b)), turn(angle(c)));
        let sweep = if past <= end { end } else { end - TAU };
        let line = sample(CURVE_STEPS, |t| (o.0 + r * (from + sweep * t).cos(), o.1 + r * (from + sweep * t).sin()));
        Geometry { lines: vec![line.clone()], ..areas(vec![line], 0.12) }
    }

    fn gann_fixed(&self) -> Geometry {
        let (a, b) = (self.p(0), self.p(1));
        let side = (b.0 - a.0).abs();
        let (sx, sy) = (if b.0 < a.0 { -1.0 } else { 1.0 }, if b.1 > a.1 { 1.0 } else { -1.0 });
        let at = |i: f64, j: f64| (a.0 + sx * side * i / 5.0, a.1 + sy * side * j / 5.0);
        let mut levels = Vec::new();
        for k in 1..5 {
            let far = k as f64;
            levels.push(Level::plain(vec![at(far, 0.0), at(far, 5.0)], level_color(k)));
            levels.push(Level::plain(vec![at(0.0, far), at(5.0, far)], level_color(k)));
        }
        for far in [1.0, 2.0, 3.0, 4.0, 5.0] {
            let quarter = sample(32, |t| at(far * (t * PI / 2.0).cos(), far * (t * PI / 2.0).sin()));
            levels.push(Level::plain(vec![at(0.0, 0.0), at(5.0, far)], level_color(5)));
            levels.push(Level::plain(vec![at(0.0, 0.0), at(far, 5.0)], level_color(5)));
            levels.push(Level::plain(quarter, level_color(3)));
        }
        let around = closed(boxed(at(0.0, 0.0), at(5.0, 5.0)));
        Geometry { lines: vec![around.clone()], levels, ..areas(vec![around], 0.05) }
    }

    fn gann_square(&self) -> Geometry {
        let (a, b) = (self.p(0), self.p(1));
        let (w, h) = (b.0 - a.0, b.1 - a.1);
        let mut levels = Vec::new();
        for (k, l) in [0.25, 0.5, 0.75].into_iter().enumerate() {
            levels.push(Level::plain(vec![(a.0 + w * l, a.1), (a.0 + w * l, b.1)], level_color(k + 2)));
            levels.push(Level::plain(vec![(a.0, a.1 + h * l), (b.0, a.1 + h * l)], level_color(k + 2)));
        }
        for l in [0.25, 0.5, 0.75, 1.0] {
            let at = |t: f64| (a.0 + w * l * (t * PI / 2.0).cos(), a.1 + h * l * (t * PI / 2.0).sin());
            levels.push(Level::plain(sample(32, at), level_color(5)));
        }
        let around = closed(boxed(a, b));
        let across = vec![(b.0, a.1), (a.0, b.1)];
        Geometry { lines: vec![around.clone(), vec![a, b], across], levels, ..areas(vec![around], 0.05) }
    }

    fn gann_box(&self) -> Geometry {
        let (a, b) = (self.p(0), self.p(1));
        let mut levels = Vec::new();
        for (k, l) in SPEED.into_iter().enumerate() {
            let (x, y) = (a.0 + (b.0 - a.0) * l, a.1 + (b.1 - a.1) * l);
            let (color, name) = (level_color(k), fib_name(l));
            let (above, before) = (a.1.min(b.1) - 3.0, a.0.min(b.0) - 4.0);
            let down = vec![(x, a.1), (x, b.1)];
            levels.push(Level::new(down, color, name.clone(), x, above, Align::Center, Baseline::Bottom));
            let across = vec![(a.0, y), (b.0, y)];
            levels.push(Level::new(across, color, name, before, y, Align::Right, Baseline::Middle));
        }
        Geometry { levels, ..areas(vec![boxed(a, b)], 0.05) }
    }

    fn regression(&self) -> Geometry {
        let (from, to) = (self.d.points[0].0, self.d.points.get(1).map_or(f64::NAN, |p| p.0));
        let Some(r) = self.v.regression(from, to) else {
            return lines(vec![self.at.clone()]);
        };
        let band = |k: f64| {
            let at = |p: (f64, f64)| self.v.at((p.0, p.1 + k * r.deviation));
            vec![at(r.from), at(r.to)]
        };
        let (upper, lower) = (band(2.0), band(-2.0));
        let fill = vec![upper[0], upper[1], lower[1], lower[0]];
        let levels = vec![Level::plain(band(0.0), self.color.faded(0.7))];
        Geometry { lines: vec![upper, lower], levels, ..areas(vec![fill], 0.08) }
    }

    fn fib_channel(&self, fib: &Fib) -> Geometry {
        let (a, b, c) = (self.p(0), self.p(1), self.p(2));
        let along = if b.0 == a.0 { 0.0 } else { (c.0 - a.0) / (b.0 - a.0) };
        let width = c.1 - (a.1 + (b.1 - a.1) * along);
        let level = |(l, color, text): (f64, Color, String)| {
            let line = vec![(a.0, a.1 + width * l), (b.0, b.1 + width * l)];
            let y = if a.0 < b.0 { a.1 } else { b.1 } + width * l;
            Level::new(line, color, text, a.0.min(b.0) - 4.0, y, Align::Right, Baseline::Middle)
        };
        let levels = self.fib_levels(fib).into_iter().map(level).collect();
        Geometry { levels, ..areas(vec![vec![a, b, (b.0, b.1 + width), (a.0, a.1 + width)]], fib.fill) }
    }

    fn fib_fan(&self, fib: &Fib) -> Geometry {
        let (a, b) = (self.p(0), self.p(1));
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let mut levels = Vec::new();
        for (l, color, text) in self.fib_levels(fib) {
            let (x, y) = (a.0 + dx * l, a.1 + dy * l);
            let line = ray(a, (b.0, y));
            levels.push(Level::new(line, color, text.clone(), b.0 + 3.0, y, Align::Left, Baseline::Middle));
            let (gap, baseline) = if dy > 0.0 { (3.0, Baseline::Top) } else { (-3.0, Baseline::Bottom) };
            levels.push(Level::new(ray(a, (x, b.1)), color, text, x, b.1 + gap, Align::Center, baseline));
        }
        Geometry { lines: vec![closed(boxed(a, b))], levels, ..Geometry::default() }
    }

    fn pitch_fan(&self, fib: &Fib) -> Geometry {
        let (a, b, c) = (self.p(0), self.p(1), self.p(2));
        let level = |(l, color, text): (f64, Color, String)| {
            let to = (b.0 + (c.0 - b.0) * l, b.1 + (c.1 - b.1) * l);
            Level::new(ray(a, to), color, text, to.0 + 4.0, to.1, Align::Left, Baseline::Middle)
        };
        let levels = self.fib_levels(fib).into_iter().map(level).collect();
        Geometry { lines: vec![vec![b, c]], levels, ..Geometry::default() }
    }

    fn gann_fan(&self) -> Geometry {
        let (a, b) = (self.p(0), self.p(1));
        let level = |(k, r): (usize, f64)| {
            let to = if r >= 1.0 { (a.0 + (b.0 - a.0) / r, b.1) } else { (b.0, a.1 + (b.1 - a.1) * r) };
            let name = if r >= 1.0 { format!("{r}/1") } else { format!("1/{}", round(1.0 / r)) };
            Level::new(ray(a, to), level_color(k), name, to.0 + 3.0, to.1, Align::Left, Baseline::Middle)
        };
        leveled(GANN.into_iter().enumerate().map(level).collect())
    }

    /// Where a repeating line is, from the first point on. `least` is how far apart they must be to be told apart.
    fn repeats(&self, least: f64, most: usize) -> (f64, Vec<f64>) {
        let (a, b) = (self.p(0).0, self.p(1).0);
        let step = (b - a).abs();
        let mut at = Vec::new();
        let mut x = a.min(b);
        while step >= least && x <= self.v.width && at.len() < most {
            at.push(x);
            x += step;
        }
        (step, at)
    }

    /// Where copied bars are: their left, top, right and bottom.
    fn pattern_box(&self) -> Poly {
        let price = self.d.points[0].1;
        let high = self.d.bars.iter().map(|b| price + b[1]).fold(price, f64::max);
        let low = self.d.bars.iter().map(|b| price + b[2]).fold(price, f64::min);
        boxed((self.p(0).0, self.v.y(high)), (self.p(1).0, self.v.y(low)))
    }

    fn geometry(&self) -> Geometry {
        let (a, b, c, d) = (self.p(0), self.p(1), self.p(2), self.p(3));
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let (radius, toward) = (dx.hypot(dy), dy.atan2(dx));
        let v = self.v;
        let path = || self.at.clone();
        match self.d.kind {
            Kind::CrossLine => lines(vec![vec![(0.0, a.1), (v.width, a.1)], vec![(a.0, v.top), (a.0, v.bottom)]]),
            Kind::FlatTop | Kind::Disjoint => {
                let end = if self.d.kind == Kind::FlatTop { c.1 } else { c.1 - (b.1 - a.1) };
                let (near, far) = ((a.0, c.1), (b.0, end));
                Geometry { lines: vec![vec![a, b], vec![near, far]], ..areas(vec![vec![a, b, far, near]], 0.08) }
            }
            Kind::Schiff => self.pitchfork((a.0, (a.1 + b.1) / 2.0)),
            Kind::ModifiedSchiff => self.pitchfork(center(a, b)),
            Kind::Circle => {
                let ring = arc_around(a, radius, 0.0, TAU);
                Geometry { lines: vec![ring.clone()], ..areas(vec![ring], 0.12) }
            }
            Kind::RotatedRect => {
                let len = if radius == 0.0 { 1.0 } else { radius };
                let (nx, ny) = (-dy / len, dx / len);
                let w = (c.0 - a.0) * nx + (c.1 - a.1) * ny;
                let across = |p: (f64, f64)| (p.0 + nx * w, p.1 + ny * w);
                let around = vec![a, b, across(b), across(a), a];
                Geometry { lines: vec![around.clone()], ..areas(vec![around], 0.12) }
            }
            Kind::Arc => self.arc(),
            Kind::Curve => {
                let at =
                    |a: f64, b: f64, c: f64, t: f64| (1.0 - t) * (1.0 - t) * a + 2.0 * (1.0 - t) * t * c + t * t * b;
                lines(vec![sample(CURVE_STEPS, |t| (at(a.0, b.0, c.0, t), at(a.1, b.1, c.1, t)))])
            }
            Kind::DoubleCurve => {
                let at = |a: f64, b: f64, c: f64, d: f64, t: f64| {
                    let u = 1.0 - t;
                    u * u * u * a + 3.0 * u * u * t * c + 3.0 * u * t * t * d + t * t * t * b
                };
                lines(vec![sample(CURVE_STEPS, |t| (at(a.0, b.0, c.0, d.0, t), at(a.1, b.1, c.1, d.1, t)))])
            }
            Kind::ArrowMarker => areas(vec![fat_arrow(a, b, 22.0)], 1.0),
            Kind::ArrowUp => areas(vec![fat_arrow((a.0, a.1 + 26.0), (a.0, a.1 + 2.0), 14.0)], 1.0),
            Kind::ArrowDown => areas(vec![fat_arrow((a.0, a.1 - 26.0), (a.0, a.1 - 2.0), 14.0)], 1.0),
            Kind::DatePriceRange => {
                let (x, y) = center(a, b);
                let lines = vec![vec![(x, a.1), (x, b.1)], vec![(a.0, y), (b.0, y)]];
                Geometry { lines, ..areas(vec![boxed(a, b)], 0.12) }
            }
            Kind::PriceLabel => {
                let (left, top, w) = self.price_label();
                areas(vec![boxed((left, top), (left + w, top + 21.0))], 0.0)
            }
            Kind::Flag => {
                let cloth = vec![(a.0, a.1 - 26.0), (a.0 + 16.0, a.1 - 21.0), (a.0, a.1 - 16.0)];
                Geometry { lines: vec![vec![a, (a.0, a.1 - 26.0)]], ..areas(vec![cloth], 1.0) }
            }
            Kind::FibChannel => self.fib_channel(&self.d.fib()),
            Kind::FibTimeZone => leveled(self.verticals(&self.fib_levels(&self.d.fib()), |l| a.0 + l * dx)),
            Kind::FibTime => {
                let fib = self.d.fib();
                let mut levels = self.verticals(&self.fib_levels(&fib), |l| c.0 + dx * l);
                if fib.trend {
                    levels.push(Level::plain(self.part(0, 2), v.theme.drawing.faded(0.7)));
                }
                leveled(levels)
            }
            Kind::FibFan => self.fib_fan(&self.d.fib()),
            Kind::FibCircles | Kind::FibArcs => {
                let fib = self.d.fib();
                let (from, sweep, angle) = if self.d.kind == Kind::FibCircles {
                    (0.0, TAU, -FRAC_PI_4)
                } else {
                    (toward - FRAC_PI_2, PI, toward)
                };
                let lines = if fib.trend { vec![path()] } else { Vec::new() };
                Geometry { lines, ..rings(a, radius, &self.fib_levels(&fib), from, sweep, angle) }
            }
            Kind::FibWedge => {
                let to = (c.1 - a.1).atan2(c.0 - a.0);
                let edge = vec![a, (a.0 + radius * to.cos(), a.1 + radius * to.sin())];
                let levels = self.fib_levels(&self.d.fib());
                Geometry {
                    lines: vec![vec![a, b], edge],
                    ..rings(a, radius, &levels, toward, sweep(toward, to), toward)
                }
            }
            Kind::FibSpiral => {
                let spiral = sample(400, |t| {
                    let turn = -6.0 * PI + 9.0 * PI * t;
                    let r = radius * GOLDEN_RATIO.powf(2.0 * turn / PI);
                    (a.0 + r * (toward + turn).cos(), a.1 + r * (toward + turn).sin())
                });
                lines(vec![spiral, vec![a, b]])
            }
            Kind::PitchFan => self.pitch_fan(&self.d.fib()),
            Kind::GannBox => self.gann_box(),
            Kind::GannSquare => self.gann_square(),
            Kind::GannFan => self.gann_fan(),
            Kind::GannFixed => self.gann_fixed(),
            Kind::Regression => self.regression(),
            Kind::Sector => {
                let to = (c.1 - a.1).atan2(c.0 - a.0);
                let mut pie = vec![a];
                pie.extend(arc_around(a, radius, toward, sweep(toward, to)));
                pie.push(a);
                Geometry { lines: vec![pie.clone()], ..areas(vec![pie], 0.12) }
            }
            Kind::PriceNote => {
                let w = self.price_width() / 2.0;
                let around = boxed((b.0 - w, b.1 - 10.5), (b.0 + w, b.1 + 10.5));
                Geometry { lines: vec![vec![a, b]], ..areas(vec![around], 0.0) }
            }
            Kind::Xabcd | Kind::Cypher => self.harmonic(),
            Kind::Abcd | Kind::ThreeDrives => {
                // Each leg against the one before it.
                let legs: &[usize] = if self.d.kind == Kind::Abcd { &[1, 2] } else { &[2, 4] };
                let has = |i: &&usize| self.at.len() > **i + 1;
                let ratio = |i: &usize| self.ratio(i - 1, i + 1, (*i, i + 1), (i - 1, *i));
                Geometry { lines: vec![path()], ..leveled(legs.iter().filter(has).map(ratio).collect()) }
            }
            Kind::HeadShoulders => self.head_shoulders(),
            Kind::TrianglePattern if self.at.len() >= 4 => {
                let faint = self.color.faded(0.6);
                let levels =
                    vec![Level::plain(vec![a, ray(a, c)[1]], faint), Level::plain(vec![b, ray(b, d)[1]], faint)];
                Geometry { lines: vec![path()], levels, ..areas(vec![vec![a, c, d, b]], 0.12) }
            }
            Kind::Cyclic => {
                let at = self.repeats(2.0, 2000).1;
                lines(at.into_iter().map(|x| vec![(x, v.top), (x, v.bottom)]).collect())
            }
            Kind::TimeCycles => {
                let (step, at) = self.repeats(4.0, 500);
                let half = if b.1 <= a.1 { PI } else { -PI };
                let arcs = at.into_iter().map(|x| arc_around((x + step / 2.0, a.1), step / 2.0, PI, half));
                lines(std::iter::once(vec![(0.0, a.1), (v.width, a.1)]).chain(arcs).collect())
            }
            Kind::SineLine => {
                let half = if dx == 0.0 { 1.0 } else { dx };
                let steps = ((v.width / 2.0).ceil() as usize).max(1);
                lines(vec![sample(steps, |t| {
                    let x = t * v.width;
                    (x, a.1 + dy * (1.0 - (PI * (x - a.0) / half).cos()) / 2.0)
                })])
            }
            Kind::GhostFeed => leveled(vec![Level::plain(path(), self.color.faded(0.3))]),
            Kind::BarsPattern => areas(vec![self.pattern_box()], 0.0),
            Kind::Image => areas(vec![boxed(a, b)], 0.0),
            Kind::AnchoredProfile => Geometry::default(),
            _ => lines(vec![path()]),
        }
    }

    fn price_width(&self) -> f64 {
        let price = self.d.points.first().map_or(f64::NAN, |p| p.1);
        self.v.measure.width(&self.v.price(price), FONT_SMALL) + 12.0
    }

    /// The left, top and width of a price label's box.
    fn price_label(&self) -> (f64, f64, f64) {
        (self.p(0).0 + 4.0, self.p(0).1 - 30.0, self.price_width())
    }

    fn dot(&self, c: &mut Canvas, k: usize) {
        c.fill_with(self.color);
        c.begin();
        c.circle(self.p(k).0, self.p(k).1, 3.5);
        c.fill();
    }

    fn decorate(&self, c: &mut Canvas) {
        let (a, b) = (self.p(0), self.p(1));
        let price = |k: usize| self.d.points[k].1;
        match self.d.kind {
            Kind::InfoLine => {
                line_stats(c, self.v, self.d, &[Stat::Price, Stat::Percent, Stat::Bars, Stat::Angle], self.color);
            }
            Kind::TrendAngle => self.draw_angle(c, a, b),
            Kind::Path if self.at.len() > 1 => {
                let n = self.at.len() - 1;
                let width = c.pen.width;
                arrow_head(c, self.p(n - 1), self.p(n), self.color, width);
            }
            Kind::DatePriceRange => {
                let (x, y) = center(a, b);
                arrow_head(c, (x, a.1), (x, b.1), self.color, 1.0);
                arrow_head(c, (a.0, y), (b.0, y), self.color, 1.0);
                let span = self.v.span(self.d.points[0].0, self.d.points[1].0);
                let y = if price(1) < price(0) { a.1.max(b.1) + 6.0 } else { a.1.min(b.1) - 42.0 };
                label(c, &[change(self.v, price(0), price(1)), span], x, y, self.color, Align::Center);
            }
            Kind::PriceLabel => {
                let (left, top, _) = self.price_label();
                c.fill_with(self.color);
                c.begin();
                c.move_to(a.0, a.1);
                c.line_to(left + 6.0, top + 21.0);
                c.line_to(left + 16.0, top + 21.0);
                c.close();
                c.fill();
                label(c, &[self.v.price(price(0))], left, top, self.color, Align::Left);
            }
            Kind::Forecast => self.draw_forecast(c),
            Kind::PriceNote => {
                self.dot(c, 0);
                label(c, &[self.v.price(price(0))], b.0, b.1 - 10.5, self.color, Align::Center);
            }
            Kind::GhostFeed => self.draw_ghosts(c),
            Kind::BarsPattern => self.draw_pattern(c),
            Kind::Image => {
                let (x, y, w, h) = (a.0.min(b.0), a.1.min(b.1), (b.0 - a.0).abs(), (b.1 - a.1).abs());
                if let Some(source) = self.d.picture.as_deref().filter(|s| self.v.has_picture(s)) {
                    c.picture(source, x, y, w, h);
                    return;
                }
                c.save();
                (c.pen.width, c.pen.dash, c.pen.stroke) = (1.0, [4.0, 4.0], self.color);
                c.stroke_rect(x, y, w, h);
                c.restore();
            }
            kind => self.draw_names(c, names(kind)),
        }
    }

    fn draw_angle(&self, c: &mut Canvas, a: (f64, f64), b: (f64, f64)) {
        let angle = degrees(a, b);
        let r = (b.0 - a.0).hypot(b.1 - a.1).min(40.0);
        (c.pen.dash, c.pen.width) = ([3.0, 3.0], 1.0);
        c.line(a.0, a.1, a.0 + (r + 20.0).max((b.0 - a.0).abs()), a.1);
        c.pen.dash = [0.0; 2];
        c.begin();
        c.arc(a.0, a.1, r, 0.0, -angle * PI / 180.0, angle > 0.0);
        c.stroke();
        c.pen.font = FONT_SMALL;
        c.fill_with(self.color);
        (c.pen.align, c.pen.baseline) = (Align::Left, Baseline::Middle);
        let gap = if angle > 0.0 { -8.0 } else { 8.0 };
        c.write(&(fixed(angle, 1) + "°"), a.0 + r + 6.0, a.1 + gap);
    }

    fn draw_forecast(&self, c: &mut Canvas) {
        let ((t1, p1), (t2, p2)) = (self.d.points[0], self.d.points[1]);
        let is_up = p2 >= p1;
        let (kind, stop) = if is_up { (Kind::Long, f64::NEG_INFINITY) } else { (Kind::Short, f64::INFINITY) };
        let is_hit = self.v.outcome(kind, &[(t1, p1), (t2, p2), (t1, stop)]).is_some_and(|o| o.0 == Hit::Target);
        let is_missed = !is_hit && self.v.last_time.unwrap_or(0.0) >= t2;
        self.dot(c, 0);
        self.dot(c, 1);
        let mut text = vec![change(self.v, p1, p2), self.v.span(t1, t2)];
        let mut back = self.color;
        if is_hit || is_missed {
            text.push(if is_hit { "Success" } else { "Failure" }.to_string());
            back = if is_hit { self.v.theme.up } else { self.v.theme.down };
        }
        let (x, y) = self.p(1);
        let y = if is_up { y - 12.0 - text.len() as f64 * 15.0 } else { y + 10.0 };
        label(c, &text, x, y, back, Align::Center);
    }

    /// Candles made up along the line, the same each time they are drawn.
    fn draw_ghosts(&self, c: &mut Canvas) {
        let noise = |n: f64| {
            let s = (n * 12.9898 + 78.233).sin() * 43_758.545_3;
            s - s.floor()
        };
        let (step, theme) = (self.v.spacing, self.v.theme);
        let body = (step * 0.6).max(1.0);
        let mut open = self.p(0).1;
        let mut k = 0.0;
        c.save();
        for pair in self.at.windows(2) {
            let ((x1, y1), (x2, y2)) = (pair[0], pair[1]);
            let n = round((x2 - x1).abs() / step).max(1.0);
            let by = (y2 - y1) / n;
            let swing = by.abs().max(3.0);
            for j in 1..=n as usize {
                let far = j as f64;
                let x = x1 + (x2 - x1) * far / n;
                let close = if far == n { y2 } else { y1 + by * far + (noise(k) - 0.5) * swing * 1.5 };
                let high = open.min(close) - noise(k + 0.5) * swing * 0.8;
                let low = open.max(close) + noise(k + 0.25) * swing * 0.8;
                c.fill_with(if close <= open { theme.up } else { theme.down }.faded(0.6));
                c.rect(x - 0.5, high, 1.0, low - high);
                c.rect(x - body / 2.0, open.min(close), body, (close - open).abs().max(1.0));
                open = close;
                k += 1.0;
            }
        }
        c.restore();
    }

    fn draw_pattern(&self, c: &mut Canvas) {
        let n = self.d.bars.len();
        let base = self.d.points[0].1;
        let (from, to) = (self.p(0).0, self.p(1).0);
        let gap = if n > 1 { (to - from) / (n - 1) as f64 } else { 0.0 };
        let tick = if n > 1 { (gap.abs() * 0.4).min(4.0) } else { 4.0 };
        c.save();
        (c.pen.width, c.pen.dash, c.pen.stroke) = (1.0, [0.0; 2], self.color);
        c.begin();
        for (i, bar) in self.d.bars.iter().enumerate() {
            let x = round(from + gap * i as f64) + 0.5;
            let [open, high, low, close] = bar.map(|p| self.v.y(base + p));
            c.move_to(x, high);
            c.line_to(x, low);
            c.move_to(x - tick, open);
            c.line_to(x, open);
            c.move_to(x, close);
            c.line_to(x + tick, close);
        }
        c.stroke();
        c.restore();
    }

    fn draw_names(&self, c: &mut Canvas, names: &[&str]) {
        if names.is_empty() {
            return;
        }
        (c.pen.font, c.pen.align) = (FONT_BOLD, Align::Center);
        c.fill_with(self.color);
        for (i, (name, (x, y))) in names.iter().zip(&self.at).enumerate().filter(|(_, (name, _))| !name.is_empty()) {
            let next = self.at.get(i + 1).map(|p| p.1);
            let beside = i.checked_sub(1).map(|k| self.at[k].1).or(next).unwrap_or(*y);
            let is_high = *y <= beside && *y <= next.unwrap_or(beside);
            c.pen.baseline = if is_high { Baseline::Bottom } else { Baseline::Top };
            c.write(name, *x, y + if is_high { -6.0 } else { 6.0 });
        }
    }

    fn draw_levels(&self, c: &mut Canvas, levels: &[Level]) {
        let is_fib = fib_tool(self.d.kind).is_some();
        let (style, size) = (&self.d.style, if is_fib { self.d.fib().size } else { 11.0 });
        c.save();
        c.pen.width = style.width.filter(|_| is_fib).unwrap_or(1.0);
        c.pen.dash = style.dash.filter(|_| is_fib).unwrap_or(Dash::Solid).pattern();
        c.pen.font = Font { size, bold: false };
        for l in levels {
            let color = legible(l.color, self.v.theme);
            c.pen.stroke = color;
            c.begin();
            trace(c, &l.line);
            c.stroke();
            let (x, y, align, baseline) = l.at;
            c.fill_with(color);
            (c.pen.align, c.pen.baseline) = (align, baseline);
            c.write(&l.text, x, y);
        }
        c.restore();
    }
}

fn trace(c: &mut Canvas, poly: &Poly) {
    for (i, (x, y)) in poly.iter().enumerate() {
        if i == 0 {
            c.move_to(*x, *y);
        } else {
            c.line_to(*x, *y);
        }
    }
}

pub fn draw(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color) {
    let shape = Shape::new(v, d, color);
    let g = shape.geometry();
    if !g.fills.is_empty() && g.alpha > 0.0 {
        c.save();
        c.fill_with(color.faded(g.alpha));
        c.begin();
        for fill in &g.fills {
            trace(c, fill);
            c.close();
        }
        c.fill();
        c.restore();
    }
    c.pen.round_joins = true;
    c.begin();
    g.lines.iter().for_each(|line| trace(c, line));
    c.stroke();
    if !g.levels.is_empty() {
        shape.draw_levels(c, &g.levels);
    }
    shape.decorate(c);
}

/// Whether a point is on it.
pub fn is_on(v: &Sheet, d: &Drawing, at: (f64, f64)) -> bool {
    let g = Shape::new(v, d, WHITE).geometry();
    let mut lines = g.lines.iter().chain(g.levels.iter().map(|l| &l.line));
    lines.any(|line| near_line(at, line, NEAR)) || g.fills.iter().any(|fill| inside(at, fill))
}
