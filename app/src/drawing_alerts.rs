//! Alerts on what is drawn: a line, a level, or a channel.

use tickr_base::date::{DAY, Time};
use tickr_chart::drawing::{Drawing, Kind, LineEnd, Point, fib_name};
use tickr_shared::alerts::{Alert, AlertLine, Reach, Watches};

/// The line itself, without what is said of it.
#[derive(Clone, Debug, PartialEq)]
pub struct Shape {
    pub from: (Time, f64),
    pub to: (Time, f64),
    pub reach: Reach,
    pub offset: Option<f64>,
}

/// A part of a drawing an alert can follow.
#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub part: Option<String>,
    pub label: String,
    pub shape: Shape,
}

fn level(from: f64, price: f64) -> Shape {
    let from = from as Time;
    Shape { from: (from, price), to: (from + DAY, price), reach: Reach::Ray, offset: None }
}

fn line(a: Point, b: Point, reach: Reach) -> Shape {
    Shape { from: (a.0 as Time, a.1), to: (b.0 as Time, b.1), reach, offset: None }
}

fn whole(label: &str, shape: Shape) -> Vec<Target> {
    vec![Target { part: None, label: label.to_string(), shape }]
}

fn fib_targets(d: &Drawing, from: f64, name: &str) -> Vec<Target> {
    let fib = d.fib();
    let mut out: Vec<Target> = Vec::new();
    for own in &fib.shown {
        let named = fib_name(own.value);
        let part = Some(format!("fib:{named}"));
        let shape = level(from, d.fib_price(&fib, own.value));
        match out.iter_mut().find(|t| t.part == part) {
            Some(same) => same.shape = shape,
            None => out.push(Target { part, label: format!("{name} {named}"), shape }),
        }
    }
    out
}

pub fn targets(d: &Drawing) -> Vec<Target> {
    let p = &d.points;
    match d.kind {
        Kind::HLine => whole("horizontal line", Shape { reach: Reach::Extended, ..level(0.0, p[0].1) }),
        Kind::HRay => whole("horizontal ray", level(p[0].0, p[0].1)),
        Kind::CrossLine => whole("cross line", Shape { reach: Reach::Extended, ..level(0.0, p[0].1) }),
        Kind::Long | Kind::Short => {
            let part = |name: &str, price: f64| Target {
                part: Some(name.to_string()),
                label: name.to_string(),
                shape: level(p[0].0, price),
            };
            vec![part("target", p[1].1), part("stop", p[2].1), part("entry", p[0].1)]
        }
        Kind::Pitchfork => {
            let middle = ((p[1].0 + p[2].0) / 2.0, (p[1].1 + p[2].1) / 2.0);
            if middle.0 == p[0].0 { Vec::new() } else { whole("pitchfork median", line(p[0], middle, Reach::Ray)) }
        }
        Kind::FibExtension => fib_targets(d, p[2].0, "fib extension"),
        Kind::Fib => fib_targets(d, p[0].0.min(p[1].0), "fib"),
        Kind::InfoLine | Kind::TrendAngle if p[0].0 != p[1].0 => {
            let label = if d.kind == Kind::InfoLine { "info line" } else { "trend angle" };
            whole(label, line(p[0], p[1], Reach::Segment))
        }
        Kind::Rect | Kind::PriceRange => {
            let (low, high) = if p[0].1 < p[1].1 { (p[0].1, p[1].1) } else { (p[1].1, p[0].1) };
            let label = if d.kind == Kind::Rect { "rectangle" } else { "price range" };
            whole(label, Shape { offset: Some(high - low), ..level(p[0].0.min(p[1].0), low) })
        }
        Kind::Channel => whole("channel", Shape { offset: Some(d.offset), ..line(p[0], p[1], Reach::Segment) }),
        Kind::Trend | Kind::Ray | Kind::Extended | Kind::Arrow if p[0].0 != p[1].0 => {
            let label = match d.kind {
                Kind::Trend => "trend line",
                Kind::Ray => "ray",
                Kind::Extended => "extended line",
                _ => "arrow",
            };
            let shape = match d.ends().map(|ends| ends.map(|end| end == LineEnd::Extend)) {
                Some([true, false]) => line(p[1], p[0], Reach::Ray),
                Some([true, true]) => line(p[0], p[1], Reach::Extended),
                Some([false, true]) => line(p[0], p[1], Reach::Ray),
                _ => line(p[0], p[1], Reach::Segment),
            };
            whole(label, shape)
        }
        _ => Vec::new(),
    }
}

fn follow(own: &mut AlertLine, drawings: &[Drawing]) -> bool {
    let drawing = own.drawing.as_ref().and_then(|id| drawings.iter().find(|d| d.id == *id));
    let Some(target) = drawing.and_then(|d| targets(d).into_iter().find(|t| t.part == own.part)) else {
        return false;
    };
    let Shape { from, to, reach, offset } = target.shape;
    let next = AlertLine { from, to, reach, offset, ..own.clone() };
    let is_other = next != *own;
    *own = next;
    is_other
}

/// Moves the alerts of a symbol to where its drawings are. Whether any moved.
pub fn follow_drawings(alerts: &mut [Alert], symbol: &str, drawings: &[Drawing]) -> bool {
    let terms = alerts.iter_mut().filter(|a| a.symbol == symbol).flat_map(|a| &mut a.terms);
    let lines = terms.filter_map(|t| if let Watches::Line(line) = &mut t.watches { Some(line) } else { None });
    let mut moved = false;
    lines.for_each(|line| moved |= follow(line, drawings));
    moved
}
