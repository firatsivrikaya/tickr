use crate::candle_patterns::{CandlePatterns, Lean, Pattern};
use crate::chart_patterns::{ChartPatterns, Found, Kind, Status, Way};
use crate::color::{BLUE, Color, DOWN, NEUTRAL, PINE_GREEN, PINE_RED, UP};
use crate::common::{choice, least, number, titled, toggle};
use crate::def::*;
use crate::kernels::Atr;
use crate::text::price_text;
use crate::zigzag::{Swing, ZigZag};
use std::sync::{Arc, OnceLock};
use tickr_base::bar::Bar;
use tickr_base::number::compact;
use tickr_base::number::number_text;

const SWINGS_DRAWN: usize = 300;
const NECK: Color = Color::rgb(0x7e57c2);
const GREY: Color = Color::rgb(0x787b86);
const WHITE: Color = Color::rgb(0xffffff);

const FIB_LEVELS: [(f64, u32, bool); 22] = [
    (-0.65, 0x009688, false),
    (-0.618, 0x009688, false),
    (-0.382, 0x81c784, false),
    (-0.236, 0xf44336, false),
    (0.0, 0x787b86, true),
    (0.236, 0xf44336, true),
    (0.382, 0x81c784, true),
    (0.5, 0x4caf50, true),
    (0.618, 0x009688, true),
    (0.65, 0x009688, false),
    (0.786, 0x64b5f6, true),
    (1.0, 0x787b86, true),
    (1.272, 0x81c784, false),
    (1.414, 0xf44336, false),
    (1.618, 0x2962ff, true),
    (1.65, 0x2962ff, false),
    (2.618, 0xf44336, true),
    (2.65, 0xf44336, false),
    (3.618, 0x9c27b0, true),
    (3.65, 0x9c27b0, false),
    (4.236, 0xe91e63, true),
    (4.618, 0x81c784, false),
];

fn fib_key(level: f64) -> String {
    format!("fib{}", number_text(level).replace('-', "m").replace('.', "_"))
}

fn line(from: (f64, f64), to: (f64, f64), color: Color, stroke: Stroke, width: f64) -> DrawnLine {
    DrawnLine { from, to, along: Along::Bar, extend: Extend::None, color: Some(color), stroke, width }
}

fn swing_line(a: &Swing, b: &Swing) -> DrawnLine {
    line((a.index as f64, a.price), (b.index as f64, b.price), BLUE, Stroke::Solid, 2.0)
}

fn swing_label(b: &Swing, before: Option<&Swing>) -> DrawnLabel {
    let mut text = price_text(b.price);
    if let Some(before) = before {
        let diff = b.price - before.price;
        text += &format!(" ({}{})", if diff > 0.0 { "+" } else { "" }, price_text(diff));
        if b.volume > before.volume {
            text += &format!("\n{}", compact(b.volume - before.volume, 2));
        }
    }
    DrawnLabel {
        at: (b.index as f64, b.price),
        along: Along::Bar,
        place: if b.high { LabelPlace::AboveBar } else { LabelPlace::BelowBar },
        text,
        color: None,
        style: LabelStyle::None,
        text_color: Some(if b.high { PINE_GREEN } else { PINE_RED }),
        size: TextSize::Normal,
        align: Align::Center,
    }
}

struct ZigZagStudy {
    zigzag: ZigZag,
    projects: bool,
    labels: bool,
}

impl Study for ZigZagStudy {
    fn step(&mut self, c: &Bar, commit: bool, _lines: Lines, _out: &mut Shown) {
        self.zigzag.step(c, commit);
    }

    fn drawings(&self) -> Option<Arc<Drawings>> {
        let mut points = self.zigzag.latest(SWINGS_DRAWN);
        points.extend(self.zigzag.tip.filter(|_| self.projects));
        let lines = points.windows(2).map(|w| swing_line(&w[0], &w[1])).collect();
        let label = |(k, b): (usize, &Swing)| swing_label(b, k.checked_sub(1).map(|k| &points[k]));
        let labels = if self.labels { points.iter().enumerate().map(label).collect() } else { Vec::new() };
        Some(Arc::new(Drawings { lines, labels, ..Drawings::default() }))
    }
}

struct AutoFib {
    zigzag: ZigZag,
    atr: Atr,
    deviation: f64,
    reverse: bool,
    extend: Extend,
    levels: Vec<(f64, Color)>,
}

impl Study for AutoFib {
    fn step(&mut self, c: &Bar, commit: bool, _lines: Lines, _out: &mut Shown) {
        let deviation = (self.atr.step(c, commit) / c.close) * 100.0 * self.deviation;
        self.zigzag.step_by(c, commit, deviation);
    }

    fn drawings(&self) -> Option<Arc<Drawings>> {
        let [from, to] = self.zigzag.latest(2)[..] else {
            return Some(Arc::default());
        };
        let (zero, one) = if self.reverse { (from.price, to.price) } else { (to.price, from.price) };
        let (left, right) = (from.index as f64, to.index as f64);
        let price = |level: f64| zero + (one - zero) * level;
        let swing = DrawnLine { color: Some(GREY), stroke: Stroke::Dashed, width: 1.0, ..swing_line(&from, &to) };
        let level_line = |&(level, color): &(f64, Color)| DrawnLine {
            extend: self.extend,
            ..line((left, price(level)), (right, price(level)), color, Stroke::Solid, 1.0)
        };
        let level_label = |&(level, color): &(f64, Color)| DrawnLabel {
            at: (left, price(level)),
            along: Along::Bar,
            place: LabelPlace::Price,
            text: format!("{}({})", number_text(level), price_text(price(level))),
            color: None,
            style: LabelStyle::Right,
            text_color: Some(color),
            size: TextSize::Normal,
            align: Align::End,
        };
        let between = |w: &[(f64, Color)]| {
            let (a, b) = (price(w[0].0), price(w[1].0));
            DrawnBox {
                left,
                right,
                top: a.max(b),
                bottom: a.min(b),
                along: Along::Bar,
                extend: self.extend,
                border: None,
                border_width: 0.0,
                border_stroke: Stroke::Solid,
                fill: Some(w[1].1.faded(0.15)),
                text: String::new(),
                text_size: TextSize::Normal,
                text_color: None,
                across: Align::Center,
                down: Align::Center,
            }
        };
        Some(Arc::new(Drawings {
            lines: [swing].into_iter().chain(self.levels.iter().map(level_line)).collect(),
            labels: self.levels.iter().map(level_label).collect(),
            boxes: self.levels.windows(2).map(between).collect(),
            tables: Vec::new(),
        }))
    }
}

/// Which statuses each choice of what to show lets through, `Awaiting` first.
fn shows(choice: usize, status: Status) -> bool {
    match choice {
        0 => true,
        1 => matches!(status, Status::Awaiting | Status::Reached),
        2 => status == Status::Awaiting,
        _ => false,
    }
}

const LAST_AWAITING: usize = 3;

struct ChartPatternStudy {
    patterns: ChartPatterns,
    show: usize,
    targets: usize,
    emerging: bool,
    /// Worked out when first asked for, as most steps are never looked at.
    drawn: OnceLock<Arc<Drawings>>,
}

impl Study for ChartPatternStudy {
    fn step(&mut self, c: &Bar, commit: bool, _lines: Lines, _out: &mut Shown) {
        self.patterns.step(c, commit);
        self.drawn = OnceLock::new();
    }

    fn drawings(&self) -> Option<Arc<Drawings>> {
        let draw = || {
            let mut found = self.patterns.patterns(self.emerging);
            found.retain(|p| shows(self.show.min(2), p.status));
            let skip = if self.show == LAST_AWAITING { found.len().saturating_sub(1) } else { 0 };
            let mut out = Drawings::default();
            for p in &found[skip..] {
                draw_pattern(p, self.patterns.last_bar(), shows(self.targets, p.status), &mut out);
            }
            Arc::new(out)
        };
        Some(self.drawn.get_or_init(draw).clone())
    }
}

fn draw_pattern(p: &Found, at: usize, targets: bool, out: &mut Drawings) {
    let sign = p.sign();
    let corners = &p.corners;
    let end = corners[corners.len() - 1];
    let mut add = |from: (f64, f64), to: (f64, f64), color: Color, stroke: Stroke, width: f64| {
        out.lines.push(line((from.0, from.1 * sign), (to.0, to.1 * sign), color, stroke, width));
    };
    for (k, w) in corners.windows(2).enumerate() {
        let stroke = if p.tentative && k + 2 >= corners.len() { Stroke::Dashed } else { Stroke::Solid };
        add((w[0].x as f64, w[0].y), (w[1].x as f64, w[1].y), BLUE, stroke, 2.0);
    }
    let failed_at = p.ended_at.filter(|_| p.status == Status::Failed);
    let to = p.broken_at.or(failed_at).unwrap_or(end.x) as f64;
    match (p.upper, p.lower) {
        (None, Some(lower)) => {
            let (from, top) = (corners[0], corners[1]);
            let (fx, tx) = (from.x as f64, top.x as f64);
            let (a, b) = (from.y - lower.at(fx), top.y - lower.at(tx));
            let x = fx + ((tx - fx) * a) / (a - b);
            add((x, lower.at(x)), (to, lower.at(to)), NECK, Stroke::Solid, 1.0);
            if let Some(broken) = p.broken_at {
                let x = broken as f64;
                add((end.x as f64, end.y), (x, lower.at(x)), BLUE, Stroke::Solid, 2.0);
            }
        }
        (Some(upper), Some(lower)) => {
            let from = corners[usize::from(matches!(p.kind, Kind::Flag | Kind::Pennant))].x as f64;
            for edge in [upper, lower] {
                add((from, edge.at(from)), (to, edge.at(to)), NECK, Stroke::Solid, 1.0);
            }
        }
        _ => {}
    }
    let color = match p.status {
        Status::Awaiting => BLUE,
        Status::Reached => PINE_GREEN,
        Status::Failed => PINE_RED,
        Status::Indefinable => GREY,
    };
    let tag = |x: f64, y: f64, text: String, color: Color, style: LabelStyle| DrawnLabel {
        at: (x, y * sign),
        along: Along::Bar,
        place: LabelPlace::Price,
        text,
        color: Some(color),
        style,
        text_color: Some(WHITE),
        size: TextSize::Small,
        align: Align::Center,
    };
    let mut aims: Vec<(usize, f64)> = Vec::new();
    if let (true, Some(broken)) = (targets, p.broken_at) {
        aims.push((broken, p.target));
    } else if targets && p.ended_at.is_none() {
        aims.extend(p.upper.filter(|_| p.way != Way::Down).map(|e| (end.x, e.at(at as f64) + p.reach)));
        aims.extend(p.lower.filter(|_| p.way != Way::Up).map(|e| (end.x, e.at(at as f64) - p.reach)));
    }
    for (x, y) in aims {
        let until = (x + 1).max(p.ended_at.unwrap_or(at)) as f64;
        add((x as f64, y), (until, y), color, Stroke::Dotted, 1.0);
        let text = format!("Target {} · {:?}", price_text(y * sign), p.status);
        out.labels.push(tag(until, y, text, color, LabelStyle::Left));
    }
    let peak = corners[1..].iter().fold(corners[0], |best, c| if c.y > best.y { *c } else { best });
    let status = if targets { String::new() } else { format!(" · {:?}", p.status) };
    let style = if p.flipped { LabelStyle::Up } else { LabelStyle::Down };
    out.labels.push(tag(peak.x as f64, peak.y, format!("{}{status}", p.kind.name(p.flipped)), NECK, style));
}

fn candle_patterns(p: &Params) -> Box<dyn Study> {
    let wanted = Pattern::ALL.iter().filter(|(_, key, _)| p.on(key)).map(|(pattern, _, _)| *pattern);
    let mut patterns = CandlePatterns::new(wanted.collect());
    study(move |c, commit, out| {
        let found = patterns.step(c, commit);
        let names = |up: bool| {
            let names: Vec<&str> = found.iter().filter(|f| (f.1 == Lean::Up) == up).map(|f| f.0).collect();
            (!names.is_empty()).then(|| names.join(" · "))
        };
        if let Some(text) = names(true) {
            out.marks.push(Mark { text: Some(text), ..Mark::new(c.low, Place::Below, UP) });
        }
        if let Some(text) = names(false) {
            let color = if found.iter().any(|f| f.1 == Lean::Down) { DOWN } else { NEUTRAL };
            out.marks.push(Mark { text: Some(text), ..Mark::new(c.high, Place::Above, color) });
        }
    })
}

fn level(id: &str, name: &str, about: &str) -> Def {
    Def::new(id, name, Group::Levels).overlay(true).autoscale(false).about(about)
}

pub fn all() -> Vec<Def> {
    let mut pattern_inputs: Vec<Input> = Kind::ALL.iter().map(|(_, key, label)| toggle(key, label, true)).collect();
    pattern_inputs.extend([
        choice("show", "Patterns", 0, &["All", "Awaiting and reached", "Only awaiting", "Last awaiting"]),
        choice("targets", "Price targets", 1, &["All", "Awaiting and reached", "Only awaiting", "None"]),
        toggle("emerging", "In progress", false),
    ]);
    let mut fib_inputs = vec![
        least("deviation", "Deviation", 3.0, 0.1, 0.0),
        least("depth", "Depth", 10.0, 1.0, 2.0),
        toggle("reverse", "Reverse", false),
        toggle("extendLeft", "Extend left", false),
        toggle("extendRight", "Extend right", true),
    ];
    fib_inputs
        .extend(FIB_LEVELS.iter().map(|(l, _, on)| toggle(&fib_key(*l), &format!("Level {}", number_text(*l)), *on)));
    vec![
        level(
            "patterns",
            "Candlestick Patterns",
            "Classic candlestick patterns, as TA-Lib defines them: bullish ones labelled below the bar, bearish ones above.",
        )
        .inputs(Pattern::ALL.iter().map(|(p, key, label)| toggle(key, label, *p != Pattern::Doji)).collect())
        .label(titled("Patterns", &[]))
        .create(|p, _| candle_patterns(p)),
        level(
            "chartpatterns",
            "Auto Chart Patterns",
            "Head and shoulders, tops and bottoms, triangles, wedges, flags, pennants and rectangles in the last 600 \
             bars, with where each should take the price and whether it did.",
        )
        .inputs(pattern_inputs)
        .label(titled("Chart patterns", &[]))
        .create(|p, _| {
            let kinds = Kind::ALL.iter().filter(|(_, key, _)| p.on(key)).map(|(kind, _, _)| *kind);
            Box::new(ChartPatternStudy {
                patterns: ChartPatterns::new(kinds.collect()),
                show: p.choice("show"),
                targets: p.choice("targets"),
                emerging: p.on("emerging"),
                drawn: OnceLock::new(),
            })
        }),
        level(
            "zigzag",
            "Zig Zag",
            "Joins swing highs and lows that are at least the deviation apart, labelling each with its price, move and volume.",
        )
        .inputs(vec![
            least("deviation", "Price deviation for reversals (%)", 5.0, 0.5, 0.00001),
            Input { min: Some(2.0), ..number("depth", "Pivot legs", 10.0) },
            toggle("extend", "Calculate projected pivots", true),
            toggle("labels", "Reversal price, change and volume", true),
        ])
        .label(titled("Zig Zag", &["deviation", "depth"]))
        .create(|p, _| {
            let zigzag = ZigZag::new(p.len("depth"), p.n("deviation"));
            Box::new(ZigZagStudy { zigzag, projects: p.on("extend"), labels: p.on("labels") })
        }),
        level(
            "autofib",
            "Auto Fib Retracement",
            "Fibonacci retracement of the latest Zig Zag swing, redrawn as new swings form.",
        )
        .inputs(fib_inputs)
        .label(titled("Auto Fib", &["deviation", "depth"]))
        .create(|p, _| {
            let levels = FIB_LEVELS.iter().filter(|(level, _, _)| p.on(&fib_key(*level)));
            Box::new(AutoFib {
                zigzag: ZigZag::new(p.len("depth"), 0.0),
                atr: Atr::new(10),
                deviation: p.n("deviation"),
                reverse: p.on("reverse"),
                extend: match (p.on("extendLeft"), p.on("extendRight")) {
                    (true, true) => Extend::Both,
                    (true, false) => Extend::Left,
                    (false, true) => Extend::Right,
                    (false, false) => Extend::None,
                },
                levels: levels.map(|(level, color, _)| (*level, Color::rgb(*color))).collect(),
            })
        }),
    ]
}
