//! Draws what people drew, and tells which of it the pointer is on.

use crate::canvas::{Align, Baseline, Canvas, Cap, Font, Measure, Verb};
use crate::drawing::{Across, Down, Drawing, Fib, Handle, Kind, LineEnd};
use crate::look::{Dash, Theme, ink_on, legible};
use crate::shapes::{self, arrow_head, change, extend, label, line_stats};
use crate::studies::crisp;
use std::f64::consts::{FRAC_PI_2, PI, TAU};
use tickr_base::number::{fixed, grouped, round, rounded, trimmed};
use tickr_study::color::Color;
use tickr_study::profile::VolumeProfile;

type Point = (f64, f64);

/// How near the pointer must be to a line, and to a handle.
pub const NEAR: f64 = 6.0;
const NEAR_HANDLE: f64 = 8.0;
const USUAL_WIDTH: f64 = 1.5;
const PIN_HEIGHT: f64 = 22.0;
const POST_HEIGHT: f64 = 46.0;
const COMMENT_TAIL: f64 = 12.0;
const CELL_PAD: f64 = 6.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hit {
    Target,
    Stop,
}

/// A line that follows the bars: where it begins, and as much of it as shows.
#[derive(Clone, Debug, PartialEq)]
pub struct Curve {
    pub start: Point,
    pub points: Vec<Point>,
}

/// The straight line that fits the closes best, and how far they stray from it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Trend {
    pub from: Point,
    pub to: Point,
    pub deviation: f64,
}

/// What drawings ask of the chart they are on.
pub trait Ground {
    fn x(&self, time: f64) -> f64;
    fn y(&self, price: f64) -> f64;
    fn price(&self, price: f64) -> String;
    fn ticks(&self, change: f64) -> String;
    fn span(&self, from: f64, to: f64) -> String;
    /// Whether price reached a position's target or its stop, and when.
    fn outcome(&self, kind: Kind, points: &[Point]) -> Option<(Hit, f64)>;
    fn vwap(&self, time: f64) -> Option<Curve>;
    fn profile(&self, from: f64, to: f64) -> Option<VolumeProfile>;
    fn regression(&self, from: f64, to: f64) -> Option<Trend>;
    fn has_picture(&self, source: &str) -> bool;
}

/// The part of a chart that drawings are on.
pub struct Sheet<'a> {
    pub ground: &'a dyn Ground,
    pub measure: &'a dyn Measure,
    pub theme: &'a Theme,
    pub width: f64,
    pub top: f64,
    pub bottom: f64,
    pub last_time: Option<f64>,
    /// How far apart bars are.
    pub spacing: f64,
}

impl<'a> std::ops::Deref for Sheet<'a> {
    type Target = dyn Ground + 'a;

    fn deref(&self) -> &Self::Target {
        self.ground
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum State {
    #[default]
    Normal,
    Hovered,
    Active,
}

pub fn near_segment(at: Point, a: Point, b: Point) -> f64 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length = dx * dx + dy * dy;
    let t = if length == 0.0 { 0.0 } else { (((at.0 - a.0) * dx + (at.1 - a.1) * dy) / length).clamp(0.0, 1.0) };
    (at.0 - (a.0 + t * dx)).hypot(at.1 - (a.1 + t * dy))
}

pub fn near_line(at: Point, line: &[Point], within: f64) -> bool {
    line.windows(2).any(|p| near_segment(at, p[0], p[1]) < within)
}

pub fn inside(at: Point, poly: &[Point]) -> bool {
    let before = poly.iter().cycle().skip(poly.len().saturating_sub(1));
    let crosses = |(a, b): (&Point, &Point)| {
        (a.1 > at.1) != (b.1 > at.1) && at.0 < (b.0 - a.0) * (at.1 - a.1) / (b.1 - a.1) + a.0
    };
    poly.iter().zip(before).filter(|pair| crosses(*pair)).count() % 2 == 1
}

fn apart(a: Point, b: Point) -> f64 {
    (a.0 - b.0).hypot(a.1 - b.1)
}

/// Left, top, width and height of the box between two corners.
fn span_of(a: Point, b: Point) -> [f64; 4] {
    [a.0.min(b.0), a.1.min(b.1), (b.0 - a.0).abs(), (b.1 - a.1).abs()]
}

fn is_within(at: Point, [x, y, w, h]: [f64; 4], beyond: f64) -> bool {
    at.0 >= x - beyond && at.0 <= x + w + beyond && at.1 >= y - beyond && at.1 <= y + h + beyond
}

/// Whether its other two corners can be dragged as well.
fn is_box(kind: Kind) -> bool {
    matches!(kind, Kind::Rect | Kind::Ellipse | Kind::Measure | Kind::PriceRange | Kind::DateRange)
}

pub fn note_font(d: &Drawing) -> Font {
    let width = d.style.width.unwrap_or(1.0);
    Font::new(if d.kind == Kind::Icon { 16.0 + 8.0 * width } else { 10.0 + 3.0 * width })
}

/// The box a note's words are in.
pub struct NoteBox {
    pub area: [f64; 4],
    size: f64,
    pad: f64,
}

/// What a table's cells say, how wide its columns are, and how high its rows.
struct Table<'a> {
    cells: Vec<Vec<&'a str>>,
    columns: Vec<f64>,
    row: f64,
}

fn words(d: &Drawing) -> &str {
    if d.text.is_empty() { " " } else { &d.text }
}

fn table<'a>(v: &Sheet, d: &'a Drawing) -> Table<'a> {
    let font = note_font(d);
    let cells: Vec<Vec<&str>> = words(d).split('\n').map(|row| row.split('|').map(str::trim).collect()).collect();
    let mut columns: Vec<f64> = Vec::new();
    for row in &cells {
        columns.resize(columns.len().max(row.len()), 0.0);
        for (column, cell) in columns.iter_mut().zip(row) {
            *column = column.max(v.measure.width(cell, font) + 2.0 * CELL_PAD);
        }
    }
    Table { cells, columns, row: font.size * 1.25 + 8.0 }
}

pub fn note_box(v: &Sheet, d: &Drawing) -> NoteBox {
    let font = note_font(d);
    let is_bubble = matches!(d.kind, Kind::Callout | Kind::Comment);
    let pad = if is_bubble { 8.0 } else { 5.0 };
    let widest = words(d).split('\n').map(|l| v.measure.width(l, font)).fold(0.0, f64::max);
    let w = widest + 2.0 * pad;
    let rows = words(d).split('\n').count() as f64;
    let h = rows * font.size * 1.25 + if is_bubble { 10.0 } else { 6.0 };
    let (x, y) = v.at(d.points[0]);
    let area = match d.kind {
        Kind::Table => {
            let t = table(v, d);
            [x, y, t.columns.iter().sum(), t.row * t.cells.len() as f64]
        }
        Kind::Comment => [x, y - COMMENT_TAIL - h, w, h],
        Kind::Icon => [x - w / 2.0, y - h / 2.0, w, h],
        Kind::Pin => [x - w / 2.0, y - PIN_HEIGHT - 6.0 - h, w, h],
        Kind::Signpost => [x - w / 2.0, y - POST_HEIGHT - h, w, h],
        Kind::Callout => {
            let (x, y) = v.at(d.points[1]);
            [x, y - h / 2.0, w, h]
        }
        _ => [x, y - h / 2.0, w, h],
    };
    NoteBox { area, size: font.size, pad }
}

/// How far a channel's other side is when the pointer is here.
pub fn channel_offset(v: &Sheet, points: &[Point], x: f64, price: f64) -> f64 {
    let (a, b) = (points[0], points[1]);
    let (x1, x2) = (v.x(a.0), v.x(b.0));
    let along = if x2 == x1 { 0.5 } else { (x - x1) / (x2 - x1) };
    price - (a.1 + (b.1 - a.1) * along)
}

/// How much traded between two times, and the box it is drawn in.
fn profile(v: &Sheet, d: &Drawing) -> Option<(VolumeProfile, [f64; 4])> {
    let from = d.points[0].0;
    let to = if d.kind == Kind::AnchoredProfile { v.last_time.unwrap_or(from).max(from) } else { d.points[1].0 };
    let p = v.profile(from, to)?;
    let (a, b) = (v.y(p.low + p.up.len() as f64 * p.step), v.y(p.low));
    let (x1, x2) = (v.x(from), v.x(to));
    Some((p, [x1.min(x2), a.min(b), (x2 - x1).abs(), (b - a).abs()]))
}

/// The left and right a tool's levels reach between.
fn fib_reach(v: &Sheet, d: &Drawing, fib: &Fib) -> (f64, f64) {
    let x = |k: usize| v.x(d.points[k].0);
    let (left, right) = if d.kind == Kind::FibExtension {
        (x(2), x(2) + (x(1) - x(0)).abs().max(40.0))
    } else {
        (x(0).min(x(1)), x(0).max(x(1)))
    };
    (if fib.left { 0.0 } else { left }, if fib.right { v.width } else { right })
}

/// The lines of a pitchfork: its middle, and one from each of the other two points.
fn pitchfork(v: &Sheet, d: &Drawing) -> [[Point; 2]; 3] {
    let [a, b, c] = [0, 1, 2].map(|k| v.at(d.points[k]));
    let end = extend(a, ((b.0 + c.0) / 2.0, (b.1 + c.1) / 2.0), false, true)[1];
    let carried = |p: Point| [p, (p.0 + end.0 - a.0, p.1 + end.1 - a.1)];
    [[a, end], carried(b), carried(c)]
}

/// A position's left and right, and the heights of its entry, target and stop.
fn position(v: &Sheet, d: &Drawing) -> (f64, f64, [f64; 3]) {
    let (a, b) = (v.x(d.points[0].0), v.x(d.points[1].0));
    (a.min(b), a.max(b), [0, 1, 2].map(|k| v.y(d.points[k].1)))
}

fn channel(v: &Sheet, d: &Drawing) -> [Point; 4] {
    let other = |p: Point| v.at((p.0, p.1 + d.offset));
    [v.at(d.points[0]), v.at(d.points[1]), other(d.points[1]), other(d.points[0])]
}

/// Both ends of a line, carried on where it goes on.
fn segment(v: &Sheet, d: &Drawing) -> [Point; 2] {
    let ends = d.ends().unwrap_or([LineEnd::Plain; 2]);
    extend(v.at(d.points[0]), v.at(d.points[1]), ends[0] == LineEnd::Extend, ends[1] == LineEnd::Extend)
}

impl Sheet<'_> {
    pub fn at(&self, p: Point) -> Point {
        (self.x(p.0), self.y(p.1))
    }
}

/// Where a drawing can be taken hold of.
pub fn handles(v: &Sheet, d: &Drawing) -> Vec<Point> {
    let all = |points: &[Point]| points.iter().map(|p| v.at(*p)).collect::<Vec<Point>>();
    match d.kind {
        Kind::VolumeProfile => {
            let y = profile(v, d).map_or_else(|| v.y(d.points[0].1), |(_, [_, y, _, h])| (y + (y + h)) / 2.0);
            vec![(v.x(d.points[0].0), y), (v.x(d.points[1].0), y)]
        }
        Kind::HRay | Kind::Callout => all(&d.points[..1]),
        Kind::AnchoredVwap => v.vwap(d.points[0].0).map(|line| line.start).into_iter().collect(),
        Kind::Long | Kind::Short => {
            let (left, right, [entry, target, stop]) = position(v, d);
            vec![(left, entry), (left, target), (left, stop), (right, entry)]
        }
        Kind::Channel => {
            let [a, b, c, d] = channel(v, d);
            vec![a, b, ((d.0 + c.0) / 2.0, (d.1 + c.1) / 2.0)]
        }
        kind if is_box(kind) => {
            let (a, b) = (v.at(d.points[0]), v.at(d.points[1]));
            vec![a, b, (a.0, b.1), (b.0, a.1)]
        }
        Kind::HLine | Kind::VLine | Kind::Brush | Kind::Highlighter => Vec::new(),
        kind if kind.is_note() => Vec::new(),
        _ => all(&d.points),
    }
}

/// What of a drawing is under the pointer.
/// Whether any of a drawing is in a box. One that is, is wholly in it, points and all, or crosses its edge.
pub fn touches_box(v: &Sheet, d: &Drawing, from: Point, to: Point) -> bool {
    const STEP: f64 = 8.0;
    let (left, right) = (from.0.min(to.0), from.0.max(to.0));
    let (top, bottom) = (from.1.min(to.1), from.1.max(to.1));
    let is_in = |p: &Point| p.0 >= left && p.0 <= right && p.1 >= top && p.1 <= bottom;
    let has_point = if matches!(d.kind, Kind::Brush | Kind::Highlighter) {
        is_in(&v.at(d.points[0]))
    } else if d.kind.is_note() {
        let [x, y, w, h] = note_box(v, d).area;
        is_in(&(x + w / 2.0, y + h / 2.0))
    } else {
        handles(v, d).iter().any(is_in)
    };
    let along = |from: f64, to: f64| {
        (0..=((to - from) / STEP).ceil() as i32).map(move |k| (from + f64::from(k) * STEP).min(to))
    };
    let is_on = |at: Point| hit(v, d, at).is_some();
    has_point
        || along(left, right).any(|x| is_on((x, top)) || is_on((x, bottom)))
        || along(top, bottom).any(|y| is_on((left, y)) || is_on((right, y)))
}

pub fn hit(v: &Sheet, d: &Drawing, at: Point) -> Option<Handle> {
    let first = v.at(d.points[0]);
    if d.kind == Kind::Callout {
        let [x, y, w, h] = note_box(v, d).area;
        return if apart(at, first) < NEAR_HANDLE {
            Some(Handle::Point(0))
        } else if is_within(at, [x, y, w, h], 4.0) {
            Some(Handle::Point(1))
        } else {
            (near_segment(at, first, (x + w / 2.0, y + h / 2.0)) < NEAR).then_some(Handle::Body)
        };
    }
    if let Some(k) = handles(v, d).iter().position(|h| apart(at, *h) < NEAR_HANDLE) {
        return Some(Handle::Point(k));
    }
    is_on(v, d, at, first).then_some(Handle::Body)
}

fn is_on(v: &Sheet, d: &Drawing, at: Point, first: Point) -> bool {
    match d.kind {
        Kind::HLine => (at.1 - first.1).abs() < NEAR,
        Kind::HRay => (at.1 - first.1).abs() < NEAR && at.0 >= first.0 - NEAR,
        Kind::VLine => (at.0 - first.0).abs() < NEAR,
        Kind::AnchoredVwap => v.vwap(d.points[0].0).is_some_and(|line| near_line(at, &line.points, NEAR)),
        Kind::Brush | Kind::Highlighter => d.points.windows(2).any(|p| near_segment(at, v.at(p[0]), v.at(p[1])) < NEAR),
        Kind::Pin => apart(at, (first.0, first.1 - PIN_HEIGHT + 7.0)) < 10.0,
        Kind::Signpost => {
            is_within(at, note_box(v, d).area, 4.0) || near_segment(at, first, (first.0, first.1 - POST_HEIGHT)) < NEAR
        }
        Kind::Text | Kind::Comment | Kind::Table | Kind::Icon => is_within(at, note_box(v, d).area, 4.0),
        Kind::VolumeProfile | Kind::AnchoredProfile => profile(v, d).is_some_and(|(_, area)| is_within(at, area, 0.0)),
        Kind::Long | Kind::Short => {
            let (left, right, [_, target, stop]) = position(v, d);
            is_within(at, span_of((left, target), (right, stop)), 0.0)
        }
        Kind::Ellipse => {
            let [x, y, w, h] = span_of(first, v.at(d.points[1]));
            let radius = |length: f64| if length == 0.0 { 1.0 } else { length / 2.0 };
            let (dx, dy) = ((at.0 - x - w / 2.0) / radius(w), (at.1 - y - h / 2.0) / radius(h));
            dx * dx + dy * dy <= 1.1
        }
        kind if is_box(kind) => is_within(at, span_of(first, v.at(d.points[1])), 0.0),
        Kind::Fib | Kind::FibExtension => {
            let fib = d.fib();
            let (left, right) = fib_reach(v, d, &fib);
            let is_level = |value: f64| (at.1 - v.y(d.fib_price(&fib, value))).abs() < 5.0;
            let trend = || d.points.windows(2).any(|p| near_segment(at, v.at(p[0]), v.at(p[1])) < 5.0);
            at.0 >= left && at.0 <= right && fib.shown.iter().any(|l| is_level(l.value)) || fib.trend && trend()
        }
        Kind::Channel => {
            let q = channel(v, d);
            near_line(at, &q[..2], NEAR) || near_line(at, &q[2..], NEAR) || inside(at, &q)
        }
        Kind::Triangle => {
            let corners = [first, v.at(d.points[1]), v.at(d.points[2])];
            inside(at, &corners) || near_line(at, &corners, NEAR)
        }
        Kind::Pitchfork => {
            let lines = pitchfork(v, d);
            lines.iter().any(|l| near_line(at, l, NEAR)) || near_segment(at, lines[1][0], lines[2][0]) < NEAR
        }
        kind if kind.is_shape() => shapes::is_on(v, d, at),
        _ => near_line(at, &segment(v, d), NEAR),
    }
}

/// Draws one drawing.
pub fn draw(c: &mut Canvas, v: &Sheet, d: &Drawing, state: State) {
    let color = d.color(v.theme);
    let is_marked = state != State::Normal;
    let dash = d.style.dash.unwrap_or(Dash::Solid);
    c.pen.stroke = color;
    c.pen.width = d.style.width.unwrap_or(USUAL_WIDTH) + if is_marked { 0.5 } else { 0.0 };
    c.pen.dash = dash.pattern();
    c.pen.cap = if dash == Dash::Dotted { Cap::Round } else { Cap::Butt };
    draw_kind(c, v, d, color, is_marked);
    c.pen.dash = [0.0; 2];
    c.pen.cap = Cap::Butt;
    if !d.label.is_empty() && d.kind.is_labelled() {
        draw_label(c, v, d, color);
    }
    if is_marked {
        draw_handles(c, v, d, color);
    }
    c.pen.width = 1.0;
}

fn trace(c: &mut Canvas, points: impl IntoIterator<Item = Point>) {
    points.into_iter().for_each(|(x, y)| c.line_to(x, y));
}

fn fill_poly(c: &mut Canvas, points: &[Point], color: Color) {
    c.fill_with(color);
    c.begin();
    trace(c, points.iter().copied());
    c.close();
    c.fill();
}

fn stroke_lines(c: &mut Canvas, lines: &[[Point; 2]]) {
    c.begin();
    for [a, b] in lines {
        c.move_to(a.0, a.1);
        c.line_to(b.0, b.1);
    }
    c.stroke();
}

fn draw_kind(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color, is_marked: bool) {
    let first = v.at(d.points[0]);
    let area = || span_of(first, v.at(d.points[1]));
    match d.kind {
        Kind::HLine | Kind::HRay => {
            let from = if d.kind == Kind::HRay { first.0 } else { 0.0 };
            c.line(from, crisp(first.1), v.width, crisp(first.1));
        }
        Kind::VLine => c.line(crisp(first.0), v.top, crisp(first.0), v.bottom),
        Kind::AnchoredVwap => {
            if let Some(line) = v.vwap(d.points[0].0) {
                c.begin();
                trace(c, line.points);
                c.stroke();
            }
        }
        Kind::Brush | Kind::Highlighter => {
            (c.pen.round_joins, c.pen.cap) = (true, Cap::Round);
            if d.kind == Kind::Highlighter {
                c.pen.stroke = color.faded(0.35);
                c.pen.width = 6.0 + 4.0 * d.style.width.unwrap_or(1.0);
            }
            c.begin();
            trace(c, d.points.iter().map(|p| v.at(*p)));
            c.stroke();
        }
        Kind::AnchoredProfile | Kind::VolumeProfile => draw_profile(c, v, d),
        Kind::Triangle => {
            fill_poly(c, &[first, v.at(d.points[1]), v.at(d.points[2])], color.faded(0.12));
            c.stroke();
        }
        Kind::Pitchfork => {
            let [middle, b, d] = pitchfork(v, d);
            fill_poly(c, &[b[0], b[1], d[1], d[0]], color.faded(0.08));
            stroke_lines(c, &[middle, b, d, [b[0], d[0]]]);
        }
        Kind::Text => draw_text(c, v, d, color, is_marked),
        Kind::Pin | Kind::Signpost => draw_post(c, v, d, color, is_marked),
        Kind::Comment => draw_comment(c, v, d, color, is_marked),
        Kind::Table => draw_table(c, v, d, color, is_marked),
        Kind::Icon => {
            let area @ [x, y, w, h] = note_box(v, d).area;
            c.pen.font = note_font(d);
            c.fill_with(color);
            (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Middle);
            c.write(&d.text, x + w / 2.0, y + h / 2.0);
            if is_marked {
                mark_box(c, area, color);
            }
        }
        Kind::Callout => draw_callout(c, v, d, color, is_marked),
        Kind::Rect => {
            let [x, y, w, h] = area();
            c.fill_with(color.faded(0.12));
            c.rect(x, y, w, h);
            c.stroke_rect(x, y, w, h);
        }
        Kind::Ellipse => {
            let [x, y, w, h] = area();
            let (rx, ry) = (w / 2.0, h / 2.0);
            c.begin();
            c.add(Verb::Arc { x: x + rx, y: y + ry, rx, ry, from: 0.0, to: TAU, is_back: false });
            c.fill_with(color.faded(0.12));
            c.fill();
            c.stroke();
        }
        Kind::PriceRange | Kind::DateRange => draw_range(c, v, d, color),
        Kind::Fib | Kind::FibExtension => draw_fib(c, v, d),
        Kind::Measure => draw_measure(c, v, d),
        Kind::Channel => draw_channel(c, v, d, color),
        Kind::Long | Kind::Short => draw_position(c, v, d),
        kind if kind.is_shape() => shapes::draw(c, v, d, color),
        _ => {
            let [a, b] = segment(v, d);
            c.line(a.0, a.1, b.0, b.1);
            let ends = d.ends().unwrap_or([LineEnd::Plain; 2]);
            let width = c.pen.width;
            if ends[0] == LineEnd::Arrow {
                arrow_head(c, b, a, color, width);
            }
            if ends[1] == LineEnd::Arrow {
                arrow_head(c, a, b, color, width);
            }
            line_stats(c, v, d, &d.style.stats, color);
        }
    }
}

/// Writes a drawing's label along it.
fn draw_label(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color) {
    let first = v.at(d.points[0]);
    let (a, b) = match d.kind {
        Kind::HLine => ((0.0, first.1), (v.width, first.1)),
        Kind::HRay => ((first.0.max(0.0), first.1), (v.width, first.1)),
        Kind::VLine => ((first.0, v.bottom), (first.0, v.top)),
        _ => (first, v.at(d.points[1])),
    };
    let angle = (b.1 - a.1).atan2(b.0 - a.0);
    let is_upside_down = angle > FRAC_PI_2 || angle <= -FRAC_PI_2;
    let half = apart(a, b) / 2.0;
    c.save();
    c.move_by((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0);
    c.turn(if is_upside_down { angle + PI } else { angle });
    c.pen.font = Font::new(12.0 + 2.0 * d.style.width.unwrap_or(1.0));
    c.fill_with(color);
    let (align, x) = match d.label_across {
        Across::Left => (Align::Left, 4.0 - half),
        Across::Center => (Align::Center, 0.0),
        Across::Right => (Align::Right, half - 4.0),
    };
    let (baseline, y) = match d.label_down {
        Down::Top => (Baseline::Bottom, -4.0),
        Down::Middle => (Baseline::Middle, 0.0),
        Down::Bottom => (Baseline::Top, 4.0),
    };
    (c.pen.align, c.pen.baseline) = (align, baseline);
    c.write(&d.label, x, y);
    c.restore();
}

fn draw_handles(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color) {
    let mut points = handles(v, d);
    let first = v.at(d.points[0]);
    match d.kind {
        Kind::HLine => points.push((v.width / 2.0, first.1)),
        Kind::VLine => points.push((first.0, (v.top + v.bottom) / 2.0)),
        _ => {}
    }
    c.pen.width = 1.5;
    c.fill_with(if d.locked { v.theme.levels } else { v.theme.background });
    c.pen.stroke = if d.locked { v.theme.levels } else { color };
    for (x, y) in points {
        c.begin();
        if d.locked {
            c.add(Verb::Rect(x - 3.0, y - 3.0, 6.0, 6.0));
        } else {
            c.circle(x, y, 4.0);
        }
        c.fill();
        c.stroke();
    }
}

fn draw_profile(c: &mut Canvas, v: &Sheet, d: &Drawing) {
    let Some((p, [x, top, w, h])) = profile(v, d) else { return };
    let most = p.up.iter().zip(&p.down).map(|(up, down)| up + down).fold(0.0, f64::max);
    if most <= 0.0 {
        return;
    }
    let theme = v.theme;
    c.fill_with(theme.drawing.faded(0.05));
    c.rect(x, top, w, h);
    let width = (w * 0.7).max(20.0);
    for (r, (up, down)) in p.up.iter().zip(&p.down).enumerate() {
        let (a, b) = (v.y(p.low + (r + 1) as f64 * p.step), v.y(p.low + r as f64 * p.step));
        let (top, height) = (a.min(b), (b - a).abs());
        let h = if height > 3.0 { height - 1.0 } else { height }.max(1.0);
        let strength = if r >= p.value.0 && r <= p.value.1 { 0.55 } else { 0.25 };
        let across = width * up / most;
        c.fill_with(theme.up.faded(strength));
        c.rect(x, top, across, h);
        c.fill_with(theme.down.faded(strength));
        c.rect(x + across, top, width * down / most, h);
    }
    let y = crisp(v.y(p.low + (p.most as f64 + 0.5) * p.step));
    (c.pen.stroke, c.pen.width, c.pen.dash) = (theme.alert, 1.5, [0.0; 2]);
    c.line(x, y, x + w, y);
}

fn draw_range(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color) {
    let (a, b) = (v.at(d.points[0]), v.at(d.points[1]));
    let [x, y, w, h] = span_of(a, b);
    c.fill_with(color.faded(0.2));
    c.rect(x, y, w, h);
    let is_price = d.kind == Kind::PriceRange;
    let (from, to) =
        if is_price { ((x + w / 2.0, a.1), (x + w / 2.0, b.1)) } else { ((a.0, y + h / 2.0), (b.0, y + h / 2.0)) };
    let edge = |p: Point| if is_price { [(x, p.1), (x + w, p.1)] } else { [(p.0, y), (p.0, y + h)] };
    stroke_lines(c, &[edge(a), edge(b), [from, to]]);
    arrow_head(c, from, to, color, 1.0);
    let ((t1, p1), (t2, p2)) = (d.points[0], d.points[1]);
    let by = p2 - p1;
    let text = if is_price {
        let percent = if p1 == 0.0 { 0.0 } else { by / p1 * 100.0 };
        format!("{} ({}%) {}", v.price(by), fixed(percent, 2), v.ticks(by))
    } else {
        v.span(t1, t2)
    };
    let y = if is_price && by < 0.0 { y + h + 6.0 } else { y - 27.0 };
    label(c, &[text], x + w / 2.0, y, color, Align::Center);
}

fn write_lines(c: &mut Canvas, d: &Drawing, b: &NoteBox, down: f64, color: Color) {
    c.pen.font = note_font(d);
    c.fill_with(color);
    (c.pen.align, c.pen.baseline) = (Align::Left, Baseline::Top);
    for (i, line) in words(d).split('\n').enumerate() {
        c.write(line, b.area[0] + b.pad, b.area[1] + down + i as f64 * b.size * 1.25);
    }
}

fn draw_text(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color, is_marked: bool) {
    let b = note_box(v, d);
    let [x, y, w, h] = b.area;
    c.pen.dash = [0.0; 2];
    c.fill_with(v.theme.background.faded(0.75));
    c.begin();
    c.round_rect(x, y, w, h, 4.0);
    c.fill();
    if is_marked {
        (c.pen.stroke, c.pen.width, c.pen.dash) = (color.faded(0.6), 1.0, [3.0; 2]);
        c.stroke();
        c.pen.dash = [0.0; 2];
    }
    write_lines(c, d, &b, 3.0, color);
}

fn draw_post(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color, is_marked: bool) {
    let (x, y) = v.at(d.points[0]);
    c.pen.dash = [0.0; 2];
    if d.kind == Kind::Signpost {
        c.line(x, y, x, y - POST_HEIGHT);
        draw_text(c, v, d, color, true);
        return;
    }
    let head = y - PIN_HEIGHT + 7.0;
    c.fill_with(color);
    c.begin();
    c.arc(x, head, 7.0, PI * 0.8, PI * 2.2, false);
    c.line_to(x, y);
    c.close();
    c.fill();
    c.fill_with(v.theme.background);
    c.begin();
    c.circle(x, head, 2.5);
    c.fill();
    if is_marked {
        draw_text(c, v, d, color, true);
    }
}

fn mark_box(c: &mut Canvas, [x, y, w, h]: [f64; 4], color: Color) {
    (c.pen.stroke, c.pen.width, c.pen.dash) = (color.faded(0.6), 1.0, [3.0; 2]);
    c.stroke_rect(x - 2.0, y - 2.0, w + 4.0, h + 4.0);
    c.pen.dash = [0.0; 2];
}

fn draw_comment(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color, is_marked: bool) {
    let b = note_box(v, d);
    let [left, top, w, h] = b.area;
    let (x, y) = v.at(d.points[0]);
    c.pen.dash = [0.0; 2];
    c.fill_with(color);
    c.begin();
    c.round_rect(left, top, w, h, 8.0);
    c.move_to(x + 4.0, top + h - 1.0);
    c.line_to(x, y);
    c.line_to(x + 16.0, top + h - 1.0);
    c.fill();
    if is_marked {
        mark_box(c, b.area, color);
    }
    write_lines(c, d, &b, 5.0, ink_on(color));
}

fn draw_table(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color, is_marked: bool) {
    let t = table(v, d);
    let (left, top) = v.at(d.points[0]);
    let (w, h) = (t.columns.iter().sum::<f64>(), t.row * t.cells.len() as f64);
    c.pen.dash = [0.0; 2];
    c.fill_with(v.theme.background.faded(0.9));
    c.rect(left, top, w, h);
    c.fill_with(color.faded(0.12));
    c.rect(left, top, w, t.row);
    (c.pen.stroke, c.pen.width) = (color.faded(if is_marked { 0.8 } else { 0.35 }), 1.0);
    let mut lines: Vec<[Point; 2]> = Vec::new();
    for i in 0..=t.cells.len() {
        let y = crisp(top + i as f64 * t.row);
        lines.push([(left, y), (left + w, y)]);
    }
    let mut x = left;
    for column in t.columns.iter().chain([&0.0]) {
        lines.push([(crisp(x), top), (crisp(x), top + h)]);
        x += column;
    }
    stroke_lines(c, &lines);
    c.fill_with(color);
    c.pen.font = note_font(d);
    (c.pen.align, c.pen.baseline) = (Align::Left, Baseline::Middle);
    for (i, row) in t.cells.iter().enumerate() {
        let mut x = left;
        for (cell, column) in row.iter().zip(&t.columns) {
            c.write(cell, x + CELL_PAD, top + (i as f64 + 0.5) * t.row);
            x += column;
        }
    }
}

fn draw_callout(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color, is_marked: bool) {
    let b = note_box(v, d);
    let [left, top, w, h] = b.area;
    let to = v.at(d.points[0]);
    let (x, y) = (left + w / 2.0, top + h / 2.0);
    let far = apart(to, (x, y));
    let half = (h / 2.0 - 2.0).min(5.0) / if far == 0.0 { 1.0 } else { far };
    let (nx, ny) = (-(to.1 - y) * half, (to.0 - x) * half);
    c.pen.dash = [0.0; 2];
    fill_poly(c, &[(x + nx, y + ny), to, (x - nx, y - ny)], color);
    c.begin();
    c.round_rect(left, top, w, h, 5.0);
    c.fill();
    if is_marked {
        (c.pen.stroke, c.pen.alpha, c.pen.width) = (ink_on(color), 0.5, 1.0);
        c.begin();
        c.round_rect(left + 2.0, top + 2.0, w - 4.0, h - 4.0, 4.0);
        c.stroke();
        c.pen.alpha = 1.0;
    }
    write_lines(c, d, &b, 5.0, ink_on(color));
}

fn draw_channel(c: &mut Canvas, v: &Sheet, d: &Drawing, color: Color) {
    let q @ [a, b, other_b, other_a] = channel(v, d);
    fill_poly(c, &q, color.faded(0.08));
    stroke_lines(c, &[[a, b], [other_a, other_b]]);
    let between = |a: Point, b: Point| ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0);
    c.save();
    (c.pen.width, c.pen.dash, c.pen.stroke) = (1.0, [4.0; 2], color.faded(0.6));
    stroke_lines(c, &[[between(a, other_a), between(b, other_b)]]);
    c.restore();
}

/// A quantity to three digits, or whole from ten up.
fn quantity(q: f64) -> String {
    let text = format!("{q:.2e}");
    let power = text.split_once('e').and_then(|(_, power)| power.parse::<i32>().ok()).unwrap_or(0);
    if q >= 10.0 {
        round(q).to_string()
    } else if power < -6 {
        text
    } else {
        fixed(q, (2 - power).max(0) as usize)
    }
}

fn draw_position(c: &mut Canvas, v: &Sheet, d: &Drawing) {
    let theme = v.theme;
    let (left, right, [entry, target, stop]) = position(v, d);
    let band = |c: &mut Canvas, to: f64, right: f64, color: Color, strength: f64| {
        c.fill_with(color.faded(strength));
        c.rect(left, entry.min(to), right - left, (to - entry).abs());
    };
    c.pen.dash = [0.0; 2];
    band(c, target, right, theme.up, 0.16);
    band(c, stop, right, theme.down, 0.16);

    let outcome = v.outcome(d.kind, &d.points);
    if let Some((hit, time)) = outcome {
        let x = v.x(time).min(right).max(left);
        let (exit, color) = if hit == Hit::Target { (target, theme.up) } else { (stop, theme.down) };
        band(c, exit, x, color, 0.22);
        (c.pen.stroke, c.pen.width, c.pen.dash) = (theme.text, 1.0, [4.0, 3.0]);
        c.line(left, entry, x, exit);
        c.pen.dash = [0.0; 2];
    }

    (c.pen.stroke, c.pen.width) = (theme.text, 1.5);
    c.line(left, crisp(entry), right, crisp(entry));

    let plan = d.position();
    let (gain, loss) = if d.is_long() { ("+", "-") } else { ("-", "+") };
    let middle = (left + right) / 2.0;
    let percent = |sign: &str, of: f64| format!("({sign}{}%)", fixed(of, 2));
    let target_text = format!("Target {} {}", v.price(d.points[1].1), percent(gain, plan.reward_percent));
    let stop_text = format!("Stop {} {}", v.price(d.points[2].1), percent(loss, plan.risk_percent));
    let is_above = target < entry;
    let (target_y, stop_y) = if is_above { (target - 23.0, stop + 2.0) } else { (target + 2.0, stop - 23.0) };
    label(c, &[target_text], middle, target_y, theme.up, Align::Center);
    label(c, &[stop_text], middle, stop_y, theme.down, Align::Center);

    let side = if d.is_long() { "Long" } else { "Short" };
    let ratio = plan.ratio.map_or_else(|| "—".to_string(), |r| fixed(r, 2));
    let size = plan.quantity.map_or_else(String::new, |q| format!(" · Qty {}", quantity(q)));
    let mut lines = vec![format!("{side} · R/R {ratio}{size}")];
    if let Some(amount) = plan.risk_amount {
        lines.push(format!("Risk {}", trimmed(&grouped(&rounded(amount, 2)))));
    }
    if let Some((hit, _)) = outcome {
        lines.push(if hit == Hit::Target { "Target hit" } else { "Stop hit" }.to_string());
    }
    let y = if is_above { entry + 4.0 } else { entry - 8.0 - lines.len() as f64 * 15.0 };
    label(c, &lines, middle, y, theme.label_back, Align::Center);
}

fn draw_fib(c: &mut Canvas, v: &Sheet, d: &Drawing) {
    let fib = d.fib();
    let (left, right) = fib_reach(v, d, &fib);
    let one = fib.color(v.theme);
    let is_outside = fib.rise == Down::Middle;
    let (x, align) = match fib.align {
        Across::Center => ((left + right) / 2.0, Align::Center),
        Across::Left if is_outside && !fib.left => (left - 6.0, Align::Right),
        Across::Left => (left + 4.0, Align::Left),
        Across::Right if is_outside && !fib.right => (right + 6.0, Align::Left),
        Across::Right => (right - 4.0, Align::Right),
    };
    let color = |own: Color| one.unwrap_or_else(|| legible(own, v.theme));
    if fib.fill > 0.0 {
        for pair in fib.shown.windows(2) {
            let (a, b) = (v.y(d.fib_price(&fib, pair[0].value)), v.y(d.fib_price(&fib, pair[1].value)));
            c.fill_with(color(pair[1].color).faded(fib.fill));
            c.rect(left, a.min(b), right - left, (b - a).abs());
        }
    }
    c.pen.font = Font::new(fib.size);
    let (baseline, lift) = match fib.rise {
        Down::Top => (Baseline::Bottom, -3.0),
        Down::Middle => (Baseline::Middle, 0.0),
        Down::Bottom => (Baseline::Top, 3.0),
    };
    (c.pen.align, c.pen.baseline) = (align, baseline);
    for level in &fib.shown {
        let price = d.fib_price(&fib, level.value);
        let y = crisp(v.y(price));
        c.pen.stroke = color(level.color);
        c.line(left, y, right, y);
        let name = fib.text(level.value);
        let text = match (fib.prices, name.is_empty()) {
            (false, _) => name,
            (true, true) => v.price(price),
            (true, false) => format!("{name} ({})", v.price(price)),
        };
        c.fill_with(color(level.color));
        c.write(&text, x, y + lift);
    }
    if fib.trend {
        (c.pen.width, c.pen.dash, c.pen.stroke) = (1.0, [4.0; 2], v.theme.drawing.faded(0.7));
        c.begin();
        trace(c, d.points.iter().map(|p| v.at(*p)));
        c.stroke();
        c.pen.dash = [0.0; 2];
    }
}

fn draw_measure(c: &mut Canvas, v: &Sheet, d: &Drawing) {
    let ((t1, p1), (t2, p2)) = (d.points[0], d.points[1]);
    let (a, b) = (v.at(d.points[0]), v.at(d.points[1]));
    let is_up = p2 >= p1;
    let color = if is_up { v.theme.up } else { v.theme.down };
    let [x, y, w, h] = span_of(a, b);
    c.pen.dash = [0.0; 2];
    c.fill_with(color.faded(0.15));
    c.rect(x, y, w, h);
    (c.pen.stroke, c.pen.width) = (color, 1.0);
    let middle = ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0);
    stroke_lines(c, &[[(middle.0, a.1), (middle.0, b.1)], [(a.0, middle.1), (b.0, middle.1)]]);
    let y = if is_up { y - 42.0 } else { y + h + 6.0 };
    label(c, &[change(v, p1, p2), v.span(t1, t2)], middle.0, y, color, Align::Center);
}

/// Where the bell of an alert on a drawing goes.
pub fn bell_at(v: &Sheet, d: &Drawing) -> Option<Point> {
    let beside = |(x, y): Point| Some(((x + 12.0).min(v.width - 10.0), y - 12.0));
    match d.kind {
        Kind::HLine => Some((v.width - 80.0, v.y(d.points[0].1) - 12.0)),
        Kind::Long | Kind::Short => {
            let (_, right, [entry, ..]) = position(v, d);
            beside((right, entry))
        }
        Kind::HRay | Kind::Triangle | Kind::FibExtension | Kind::Pitchfork => beside(v.at(d.points[0])),
        Kind::VLine | Kind::AnchoredVwap | Kind::Brush | Kind::Highlighter => None,
        kind if kind.is_note() => None,
        kind if kind.is_shape() => d.points.get(1).and_then(|p| beside(v.at(*p))),
        _ => {
            let (a, b) = (v.at(d.points[0]), v.at(d.points[1]));
            beside(if b.0 >= a.0 { b } else { a })
        }
    }
}

pub fn draw_bell(c: &mut Canvas, x: f64, y: f64, color: Color, back: Color) {
    c.pen.dash = [0.0; 2];
    c.fill_with(back);
    c.begin();
    c.circle(x, y, 8.0);
    c.fill();
    c.fill_with(color);
    c.begin();
    c.move_to(x - 4.5, y + 3.0);
    c.quad_to(x - 4.0, y - 5.0, x, y - 5.0);
    c.quad_to(x + 4.0, y - 5.0, x + 4.5, y + 3.0);
    c.close();
    c.fill();
    c.begin();
    c.circle(x, y + 4.5, 1.4);
    c.fill();
}
