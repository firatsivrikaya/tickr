//! What a portfolio was worth over time, against the money put in and maybe against an index.

use crate::act::{Act, act};
use crate::app::App;
use crate::menu::item;
use crate::money::{money, signed_money, tone};
use crate::widgets::View;
use std::cell::Cell;
use std::rc::Rc;
use tickr_base::color::Color;
use tickr_base::date::{DAY, Date, Time, weekday};
use tickr_base::number::{fixed, grouped, larger, round, smaller};
use tickr_base::zone::{Zone, format_time};
use tickr_chart::look::{DARK, LIGHT, Theme};
use tickr_feed::time::now;
use tickr_market::symbol::ticker_of;
use tickr_marks::{Align, Baseline, Canvas, Cap, Face, Font, Paint, Weight};
use tickr_shared::paper::Side;
use tickr_shared::portfolio::{Flow, HistoryPoint, range_result};
use tickr_ui::{Cursor, Drag, DragPhase, Palette, Rect, Span, column, drawing, row, spans, text};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Range {
    Day,
    Week,
    Month,
    Quarter,
    ThisYear,
    Year,
    All,
    Custom,
}

pub const RANGES: [(Range, &str); 8] = [
    (Range::Day, "1D"),
    (Range::Week, "1W"),
    (Range::Month, "1M"),
    (Range::Quarter, "3M"),
    (Range::ThisYear, "YTD"),
    (Range::Year, "1Y"),
    (Range::All, "All"),
    (Range::Custom, "Custom"),
];

impl Range {
    pub fn name(self) -> &'static str {
        RANGES.iter().find(|(own, _)| *own == self).map_or("", |(_, name)| name)
    }

    /// When it begins. None for one that takes in everything.
    pub fn start(self, now: Time) -> Option<Time> {
        let ago = |days: i64| Some(now - days * DAY);
        match self {
            Range::Day => ago(1),
            Range::Week => ago(7),
            Range::Month => ago(30),
            Range::Quarter => ago(91),
            Range::ThisYear => Some(Date { month: 1, day: 1, ..Date::of(now) }.start()),
            Range::Year => ago(365),
            Range::All | Range::Custom => None,
        }
    }
}

const HOUR: Time = 3_600_000;
/// Days are counted here as they are in the bars.
const UTC: Zone = Zone::Fixed(0);
const LEAST_POINTS: f64 = 7.0;
const AXIS_GAP: f64 = 8.0;
const SIZE: f64 = 11.0;
const TOP: f64 = 10.0;
const RIGHT: f64 = 8.0;
const FOOT: f64 = 22.0;
const LEFT: f64 = 4.0;

/// An amount beside the axis, as short as the step between two of them allows.
fn axis_money(v: f64, step: f64, largest: f64) -> String {
    if v.abs() < step / 1e6 {
        return "$0".to_string();
    }
    let (unit, suffix) = match largest {
        l if l >= 1e6 => (1e6, "M"),
        l if l >= 1e4 => (1e3, "K"),
        _ => (1.0, ""),
    };
    let digits = (-(step / unit).log10() - 1e-9).ceil().clamp(0.0, 2.0) as usize;
    format!("{}${}{suffix}", if v < 0.0 { "−" } else { "" }, grouped(&fixed(v.abs() / unit, digits)))
}

fn nice_step(span: f64, count: f64) -> f64 {
    let raw = span / larger(1.0, count);
    let power = 10f64.powf(raw.log10().floor());
    let unit = raw / power;
    power
        * match unit {
            u if u < 1.5 => 1.0,
            u if u < 3.0 => 2.0,
            u if u < 7.0 => 5.0,
            _ => 10.0,
        }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Unit {
    Hours,
    Weeks,
    Months,
}

/// Where the time axis is marked: the moments, and which of them begin something larger.
fn time_ticks(from: Time, to: Time, room: f64, step: Time, zone: &Zone) -> (Vec<(Time, bool)>, Unit) {
    let days = (to - from) as f64 / DAY as f64;
    let fits = larger(2.0, (room / 64.0).floor());
    if step < DAY {
        let every = [1, 2, 3, 6, 12].into_iter().find(|h| days * 24.0 / *h as f64 <= fits).unwrap_or(24);
        let hours = (from.div_euclid(HOUR)..=to.div_euclid(HOUR)).map(|h| h * HOUR);
        let hour = |t: Time| zone.clock(t).hour();
        let is_marked = |t: &Time| *t >= from && hour(*t) % every == 0;
        return (hours.filter(is_marked).map(|t| (t, hour(t) == 0)).collect(), Unit::Hours);
    }
    if days / 7.0 <= fits * 1.5 {
        let every = larger(1.0, round(days / 7.0 / fits)) as i64;
        let first = Date::of(from).days();
        let monday = first + (8 - weekday(first)) % 7;
        let all = (0..).map(|k| (monday + 7 * every * k) * DAY).take_while(|t| *t <= to);
        return (all.map(|t| (t, Date::of(t).day <= 7 * every)).collect(), Unit::Weeks);
    }
    let every = [1, 2, 3, 6, 12].into_iter().find(|m| days / 30.4 / *m as f64 <= fits).unwrap_or(12);
    let start = Date::of(from);
    let months = (start.year * 12 + start.month..).map(|k| Date { year: k.div_euclid(12), month: k % 12 + 1, day: 1 });
    let all = months.take_while(|d| d.start() <= to).filter(|d| (d.month - 1) % every == 0);
    (all.map(|d| (d.start(), d.month == 1)).collect(), Unit::Months)
}

fn tick_label(t: Time, is_major: bool, unit: Unit, zone: &Zone) -> String {
    let utc = &UTC;
    match unit {
        Unit::Hours if is_major => format_time(t, "MMM d", zone),
        Unit::Hours => format_time(t, "HH:mm", zone),
        Unit::Months if is_major => format_time(t, "yyyy", utc),
        Unit::Months => format_time(t, "MMM", utc),
        Unit::Weeks => format_time(t, "MMM d", utc),
    }
}

fn moment(t: Time, step: Time) -> String {
    if step < DAY {
        return format_time(t, "MMM d, HH:mm", &Zone::local());
    }
    let is_this_year = Date::of(t).year == Date::of(now()).year;
    format_time(t, if is_this_year { "MMM d" } else { "MMM d, yyyy" }, &UTC)
}

fn dollars(v: f64) -> String {
    format!("{}${}", if v < 0.0 { "−" } else { "" }, grouped(&fixed(round(v.abs()), 0)))
}

fn signed_dollars(v: f64) -> String {
    if round(v) > 0.0 { format!("+{}", dollars(v)) } else { dollars(v) }
}

fn flows_text(flows: &[Flow]) -> String {
    let side = |side: Side, verb: &str| {
        let own: Vec<&Flow> = flows.iter().filter(|f| f.side == side).collect();
        let mut names: Vec<String> = Vec::new();
        for f in &own {
            let name = ticker_of(&f.symbol).to_string();
            if !names.contains(&name) {
                names.push(name);
            }
        }
        let total: f64 = own.iter().map(|f| f.amount).sum();
        let more = names.len().saturating_sub(2);
        let named = if names.len() <= 3 { names.join(", ") } else { format!("{} +{more}", names[..2].join(", ")) };
        (!own.is_empty()).then(|| format!("{verb} {named} {}", dollars(total)))
    };
    let all: Vec<String> = [side(Side::Buy, "Bought"), side(Side::Sell, "Sold")].into_iter().flatten().collect();
    if all.is_empty() { "no trades".to_string() } else { all.join(" · ") }
}

/// Where the chart is in its node, and which amounts it goes from and to.
#[derive(Clone, Copy, Debug)]
struct Frame {
    left: f64,
    right: f64,
    top: f64,
    bottom: f64,
    foot: f64,
    end: f64,
    low: f64,
    high: f64,
    step: f64,
    largest: f64,
}

/// Everything a picture of it is made from.
#[derive(Clone)]
struct Shown {
    points: Rc<Vec<HistoryPoint>>,
    /// Which points are in sight, in parts of one.
    view: (f64, f64),
    hover: Option<usize>,
    stretch: f64,
    range: Range,
    step: Time,
    is_gain: bool,
    period: Option<(Time, Time)>,
    benchmark: &'static str,
}

pub struct PortfolioChart {
    own: Shown,
    /// How it was laid out the last time.
    frame: Rc<Cell<Option<Frame>>>,
    dragged: Dragged,
    is_on_axis: bool,
}

#[derive(Clone, Copy, Default)]
enum Dragged {
    #[default]
    Nothing,
    View(f64, f64),
    Axis(f64),
}

impl Default for PortfolioChart {
    fn default() -> PortfolioChart {
        let own = Shown {
            points: Rc::default(),
            view: (0.0, -1.0),
            hover: None,
            stretch: 1.0,
            range: Range::Quarter,
            step: DAY,
            is_gain: false,
            period: None,
            benchmark: "",
        };
        PortfolioChart { own, frame: Rc::default(), dragged: Dragged::Nothing, is_on_axis: false }
    }
}

/// How a chart is to be shown.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Manner {
    pub range: Range,
    pub is_gain: bool,
    /// The days of a range that was picked.
    pub period: Option<(Time, Time)>,
    pub step: Time,
    /// What it is compared with, or nothing.
    pub benchmark: &'static str,
}

impl Shown {
    fn default_view(&self) -> (f64, f64) {
        let all = &self.points;
        let last = all.len().saturating_sub(1);
        let first = |from: Time| all.iter().position(|p| p.time >= from).unwrap_or(0);
        if let Some((from, to)) = self.period {
            let end = all.iter().rposition(|p| p.time <= to).unwrap_or(0);
            return (first(from).min(end) as f64, end as f64);
        }
        let from = self.range.start(now()).map_or(0, |from| first(from - self.step));
        (from as f64, last as f64)
    }

    fn set_view(&mut self, start: f64, end: f64) {
        let last = self.points.len() as f64 - 1.0;
        let span = smaller(larger(last, LEAST_POINTS - 1.0), larger(LEAST_POINTS - 1.0, end - start));
        let slack = span / 3.0;
        let start = larger(-slack, smaller(last + slack - span, start));
        self.view = (start, start + span);
        let (from, to) = self.in_sight();
        self.hover = self.hover.filter(|k| (from..to).contains(k));
    }

    fn reset_view(&mut self) {
        let (start, end) = self.default_view();
        (self.hover, self.stretch) = (None, 1.0);
        self.set_view(start, end);
    }

    fn has_moved(&self) -> bool {
        let (start, end) = self.default_view();
        (start - self.view.0).abs() > 0.5 || (end - self.view.1).abs() > 0.5
    }

    /// The points in sight, from one up to before another.
    fn in_sight(&self) -> (usize, usize) {
        let count = self.points.len();
        let from = (self.view.0.max(0.0) as usize).min(count);
        (from, ((self.view.1.ceil().max(-1.0) + 1.0) as usize).clamp(from, count))
    }

    fn sight(&self) -> &[HistoryPoint] {
        let (from, to) = self.in_sight();
        &self.points[from..to]
    }

    fn top(&self, p: &HistoryPoint) -> f64 {
        if self.is_gain { p.value - p.invested } else { p.value }
    }

    fn base(&self, p: &HistoryPoint) -> f64 {
        if self.is_gain { 0.0 } else { p.invested }
    }

    /// The same money in what it is compared with.
    fn shadow(&self, p: &HistoryPoint) -> Option<f64> {
        let held = p.benchmark.filter(|_| !self.benchmark.is_empty())?;
        Some(held - if self.is_gain { p.invested } else { 0.0 })
    }

    fn x(&self, k: f64, f: &Frame) -> f64 {
        let (start, end) = self.view;
        f.left + (k - start) / larger(1e-9, end - start) * (f.right - f.left)
    }

    fn measure(&self, c: &Canvas, area: Rect) -> Frame {
        let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
        for p in self.sight() {
            for v in [Some(self.top(p)), Some(self.base(p)), self.shadow(p)].into_iter().flatten() {
                (low, high) = (smaller(low, v), larger(high, v));
            }
        }
        if high - low < 1e-9 {
            high += larger(1.0, high.abs() * 0.01);
            low -= larger(1.0, low.abs() * 0.01);
        }
        let is_usual = self.stretch == 1.0;
        if !is_usual {
            let (middle, half) = ((low + high) / 2.0, (high - low) / 2.0 * 1.06 * self.stretch);
            (low, high) = (middle - half, middle + half);
        }
        let step = nice_step(high - low, ((area.h - TOP - FOOT) / 40.0).floor().clamp(2.0, 8.0));
        if is_usual {
            let air = (high - low) * 0.06;
            (low, high) = (((low - air) / step).floor() * step, ((high + air) / step).ceil() * step);
        }
        let largest = larger(low.abs(), high.abs());
        let frame = Frame {
            left: area.x + LEFT,
            right: 0.0,
            top: area.y + TOP,
            bottom: area.bottom() - FOOT,
            foot: area.bottom(),
            end: area.right(),
            low,
            high,
            step,
            largest,
        };
        let last = self.sight().last();
        let tags =
            last.into_iter().flat_map(|p| [self.top(p), p.invested]).map(|v| axis_money(v, step / 10.0, largest));
        let labels = frame.levels().map(|v| axis_money(v, step, largest));
        let widest = tags.chain(labels).map(|words| c.width_of(&words)).fold(0.0, f64::max);
        Frame { right: area.right() - RIGHT - widest - AXIS_GAP, ..frame }
    }
}

impl Frame {
    fn y(&self, v: f64) -> f64 {
        self.top + (self.high - v) / (self.high - self.low) * (self.bottom - self.top)
    }

    /// The amounts the axis is marked at.
    fn levels(&self) -> impl Iterator<Item = f64> + use<> {
        let (first, step, end) = ((self.low / self.step - 1e-9).ceil(), self.step, self.high + self.step / 2.0);
        (0..).map(move |k| (first + f64::from(k)) * step).take_while(move |v| *v <= end)
    }
}

struct Painter<'a> {
    c: &'a mut Canvas,
    own: &'a Shown,
    f: Frame,
    theme: Theme,
}

impl Painter<'_> {
    fn paint(&mut self) {
        let f = self.f;
        self.grid();
        self.c.save();
        self.c.clip_rect(f.left, f.top, f.right - f.left, f.bottom - f.top);
        if self.own.is_gain {
            self.gain();
        } else {
            self.value();
        }
        self.benchmark();
        self.c.restore();
        match self.own.hover {
            Some(k) => self.crosshair(k),
            None => self.last(),
        }
    }

    /// How high the points in sight are, and where they are across.
    fn heights(&self, of: impl Fn(&HistoryPoint) -> f64) -> Vec<(f64, f64)> {
        let (from, _) = self.own.in_sight();
        let place = |(k, p): (usize, &HistoryPoint)| (self.own.x((from + k) as f64, &self.f), self.f.y(of(p)));
        self.own.sight().iter().enumerate().map(place).collect()
    }

    fn trace(&mut self, line: &[(f64, f64)]) {
        self.c.begin();
        for (k, (x, y)) in line.iter().enumerate() {
            if k == 0 { self.c.move_to(*x, *y) } else { self.c.line_to(*x, *y) }
        }
    }

    fn grid(&mut self) {
        let (own, f, theme) = (self.own, self.f, self.theme);
        let zone = Zone::local();
        let origin = own.points[0].time;
        let at = |k: f64| origin + (k * own.step as f64) as Time;
        let (ticks, unit) = time_ticks(at(own.view.0), at(own.view.1), f.right - f.left, own.step, &zone);
        let x = |t: Time| own.x((t - origin) as f64 / own.step as f64, &f);
        let c = &mut *self.c;
        (c.pen.stroke, c.pen.width) = (theme.grid, 1.0);
        c.begin();
        for v in f.levels() {
            let y = round(f.y(v)) + 0.5;
            c.move_to(f.left, y);
            c.line_to(f.right, y);
        }
        for (t, _) in &ticks {
            let x = round(x(*t)) + 0.5;
            c.move_to(x, f.top);
            c.line_to(x, f.bottom);
        }
        c.stroke();
        c.fill_with(theme.muted);
        (c.pen.align, c.pen.baseline) = (Align::Left, Baseline::Middle);
        for v in f.levels() {
            c.write(&axis_money(v, f.step, f.largest), f.right + AXIS_GAP, f.y(v));
        }
        (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Alphabetic);
        let mut end = f64::NEG_INFINITY;
        for (t, is_major) in ticks {
            let label = tick_label(t, is_major, unit, &zone);
            c.pen.font.weight = if is_major { Weight::Bold } else { Weight::Regular };
            let (x, half) = (x(t), c.width_of(&label) / 2.0);
            if x - half >= larger(end + 8.0, f.left) && x + half <= f.right {
                c.fill_with(if is_major { theme.text } else { theme.muted });
                c.write(&label, x, f.foot - 6.0);
                end = x + half;
            }
        }
        c.pen.font.weight = Weight::Regular;
    }

    fn value(&mut self) {
        let (own, theme) = (self.own, self.theme);
        let points = own.sight();
        let worth = self.heights(|p| p.value);
        let put_in = self.heights(|p| p.invested);
        let ahead =
            |k: usize| points[k].value - points[k].invested + points[k + 1].value - points[k + 1].invested >= 0.0;
        let pieces = |is_up: bool| (0..points.len().saturating_sub(1)).filter(move |k| ahead(*k) == is_up);
        for (is_up, color) in [(true, theme.up), (false, theme.down)] {
            self.c.begin();
            for k in pieces(is_up) {
                self.c.move_to(worth[k].0, worth[k].1);
                self.c.line_to(worth[k + 1].0, worth[k + 1].1);
                self.c.line_to(put_in[k + 1].0, put_in[k + 1].1);
                self.c.line_to(put_in[k].0, put_in[k].1);
                self.c.close();
            }
            self.c.fill_with(color.faded(0.14));
            self.c.fill();
        }
        self.c.pen.round_joins = true;
        (self.c.pen.stroke, self.c.pen.width, self.c.pen.dash) = (theme.muted, 1.25, [4.0, 4.0]);
        self.trace(&put_in);
        self.c.stroke();
        (self.c.pen.width, self.c.pen.dash, self.c.pen.cap) = (2.0, [0.0; 2], Cap::Round);
        for (is_up, color) in [(true, theme.up), (false, theme.down)] {
            self.c.pen.stroke = color;
            self.c.begin();
            let mut end = None;
            for k in pieces(is_up) {
                if end != Some(k) {
                    self.c.move_to(worth[k].0, worth[k].1);
                }
                self.c.line_to(worth[k + 1].0, worth[k + 1].1);
                end = Some(k + 1);
            }
            self.c.stroke();
        }
        self.c.pen.cap = Cap::Butt;
        if let [(x, y)] = worth[..] {
            self.dot(x, y, if points[0].value >= points[0].invested { theme.up } else { theme.down }, 3.0);
        }
    }

    fn gain(&mut self) {
        let (own, f, theme) = (self.own, self.f, self.theme);
        let line = self.heights(|p| own.top(p));
        let zero = f.y(0.0);
        (self.c.pen.stroke, self.c.pen.width, self.c.pen.dash) = (theme.muted, 1.0, [4.0, 4.0]);
        self.c.line(f.left, round(zero) + 0.5, f.right, round(zero) + 0.5);
        self.c.pen.dash = [0.0; 2];
        self.c.pen.round_joins = true;
        for (is_up, color) in [(true, theme.up), (false, theme.down)] {
            let (top, height, edge) =
                if is_up { (f.top, zero - f.top, f.top) } else { (zero, f.bottom - zero, f.bottom) };
            self.c.save();
            self.c.clip_rect(f.left - 2.0, top, f.right - f.left + 4.0, larger(0.0, height));
            self.trace(&line);
            if let (Some(first), Some(last)) = (line.first(), line.last()) {
                self.c.line_to(last.0, zero);
                self.c.line_to(first.0, zero);
                self.c.close();
            }
            self.c.fill_with(Paint::Shade { from: (edge, color.faded(0.24)), to: (zero, color.faded(0.02)) });
            self.c.fill();
            (self.c.pen.stroke, self.c.pen.width) = (color, 2.0);
            self.trace(&line);
            self.c.stroke();
            self.c.restore();
        }
    }

    fn benchmark(&mut self) {
        let own = self.own;
        let line = self.heights(|p| own.shadow(p).unwrap_or(f64::NAN));
        (self.c.pen.stroke, self.c.pen.width, self.c.pen.round_joins) = (self.theme.line, 1.5, true);
        self.c.begin();
        let mut is_drawing = false;
        for (x, y) in line {
            match (y.is_nan(), is_drawing) {
                (true, _) => {}
                (false, true) => self.c.line_to(x, y),
                (false, false) => self.c.move_to(x, y),
            }
            is_drawing = !y.is_nan();
        }
        self.c.stroke();
    }

    fn dot(&mut self, x: f64, y: f64, color: Color, r: f64) {
        self.c.fill_with(color);
        self.c.begin();
        self.c.circle(x, y, r);
        self.c.fill();
    }

    fn tag(&mut self, y: f64, words: &str, back: Color, front: Color) {
        const HEIGHT: f64 = SIZE + 8.0;
        let f = self.f;
        let top = larger(f.top - TOP, smaller(f.foot - HEIGHT, y - HEIGHT / 2.0));
        self.c.fill_with(back);
        self.c.begin();
        self.c.round_rect(f.right + 2.0, top, f.end - f.right - 2.0, HEIGHT, 3.0);
        self.c.fill();
        self.c.fill_with(front);
        (self.c.pen.align, self.c.pen.baseline) = (Align::Left, Baseline::Middle);
        self.c.write(words, f.right + AXIS_GAP, top + HEIGHT / 2.0 + 0.5);
    }

    /// What a point comes to beside the axis, with the money put in when that is shown.
    fn tags(&mut self, p: &HistoryPoint) {
        let (own, f, theme) = (self.own, self.f, self.theme);
        let words = |v: f64| axis_money(v, f.step / 10.0, f.largest);
        let color = if p.value >= p.invested { theme.up } else { theme.down };
        let white = Color::rgb(0xffffff);
        let (mut y, mut put_in) = (f.y(own.top(p)), f.y(p.invested));
        if !own.is_gain {
            const APART: f64 = SIZE + 10.0;
            if (y - put_in).abs() < APART {
                let (middle, half) = ((y + put_in) / 2.0, if y <= put_in { APART / 2.0 } else { -APART / 2.0 });
                (y, put_in) = (middle - half, middle + half);
            }
            self.tag(put_in, &words(p.invested), theme.muted, theme.background);
        }
        self.tag(y, &words(own.top(p)), color, white);
    }

    fn last(&mut self) {
        let (own, f, theme) = (self.own, self.f, self.theme);
        let Some(last) = own.sight().last() else { return };
        let y = round(f.y(own.top(last))) + 0.5;
        let color = if last.value >= last.invested { theme.up } else { theme.down };
        let x = own.x(own.in_sight().1 as f64 - 1.0, &f);
        (self.c.pen.stroke, self.c.pen.width, self.c.pen.dash) = (color.faded(0.6), 1.0, [1.0, 3.0]);
        self.c.line(x, y, f.right, y);
        self.c.pen.dash = [0.0; 2];
        self.tags(last);
    }

    fn crosshair(&mut self, k: usize) {
        let (own, f, theme) = (self.own, self.f, self.theme);
        let p = &own.points[k];
        let (x, y) = (round(own.x(k as f64, &f)) + 0.5, f.y(own.top(p)));
        (self.c.pen.stroke, self.c.pen.width, self.c.pen.dash) = (theme.crosshair, 1.0, [4.0, 4.0]);
        self.c.line(x, f.top, x, f.bottom);
        self.c.line(f.left, round(y) + 0.5, f.right, round(y) + 0.5);
        self.c.pen.dash = [0.0; 2];
        self.dot(x, y, theme.background, 6.0);
        self.dot(x, y, if p.value >= p.invested { theme.up } else { theme.down }, 4.0);
        self.tags(p);
        let label = moment(p.time, own.step);
        let width = self.c.width_of(&label) + 12.0;
        let left = larger(f.left, smaller(f.right - width, x - width / 2.0));
        self.c.fill_with(theme.label_back);
        self.c.begin();
        self.c.round_rect(left, f.bottom + 3.0, width, SIZE + 6.0, 3.0);
        self.c.fill();
        self.c.fill_with(theme.label_text);
        (self.c.pen.align, self.c.pen.baseline) = (Align::Center, Baseline::Middle);
        self.c.write(&label, left + width / 2.0, f.bottom + 3.0 + (SIZE + 6.0) / 2.0 + 0.5);
    }
}

fn on_chart(job: impl Fn(&mut PortfolioChart) + 'static) -> Act {
    act(move |app: &mut App| job(&mut app.portfolio.chart))
}

impl PortfolioChart {
    /// Takes in what it shows. The part in sight stays unless something else is looked at now.
    pub fn set(&mut self, points: Vec<HistoryPoint>, manner: Manner) {
        let own = &mut self.own;
        let period = manner.period.filter(|_| manner.range == Range::Custom);
        let before = (own.range, own.is_gain, own.step, own.period);
        let is_same = before == (manner.range, manner.is_gain, manner.step, period) && own.view.1 >= 0.0;
        let is_at_end = own.view.1 >= own.points.len() as f64 - 1.0;
        let grown = points.len() as f64 - own.points.len() as f64;
        own.points = Rc::new(points);
        (own.range, own.is_gain, own.step, own.period) = (manner.range, manner.is_gain, manner.step, period);
        own.benchmark = manner.benchmark;
        if !is_same {
            own.reset_view();
            return;
        }
        let by = if is_at_end { larger(0.0, grown) } else { 0.0 };
        own.set_view(own.view.0 + by, own.view.1 + by);
    }

    fn hover(&mut self, at: Option<(f64, f64)>) {
        let Some(f) = self.frame.get() else { return };
        self.is_on_axis = at.is_some_and(|(x, _)| x > f.right - f.left);
        let own = &mut self.own;
        let (from, to) = own.in_sight();
        own.hover = at.filter(|_| to > from).map(|(x, _)| {
            let k = own.view.0 + (x - LEFT) / (f.right - f.left) * (own.view.1 - own.view.0);
            (round(k).max(0.0) as usize).clamp(from, to - 1)
        });
    }

    fn drag(&mut self, d: Drag) {
        let Some(f) = self.frame.get() else { return };
        let own = &mut self.own;
        match (d.phase, self.dragged) {
            (DragPhase::Start, _) => {
                let is_on_axis = d.x > f.right - f.left + LEFT;
                self.dragged =
                    if is_on_axis { Dragged::Axis(own.stretch) } else { Dragged::View(own.view.0, own.view.1) };
            }
            (DragPhase::Move, Dragged::Axis(from)) => own.stretch = (from * (d.dy / 120.0).exp()).clamp(0.1, 10.0),
            (DragPhase::Move, Dragged::View(start, end)) => {
                own.hover = None;
                let by = -d.dx * (end - start) / larger(1.0, f.right - f.left);
                own.set_view(start + by, end + by);
            }
            _ => self.dragged = Dragged::Nothing,
        }
    }

    fn wheel(&mut self, x: f64, down: f64) {
        let Some(f) = self.frame.get().filter(|_| self.own.points.len() > 1) else { return };
        let (start, end) = self.own.view;
        let next = (end - start) * if down > 0.0 { 1.15 } else { 1.0 / 1.15 };
        let share = ((x - LEFT) / (f.right - f.left)).clamp(0.0, 1.0);
        let anchor = start + share * (end - start);
        self.own.set_view(anchor - share * next, anchor - share * next + next);
    }

    fn double(&mut self) {
        if self.is_on_axis { self.own.stretch = 1.0 } else { self.own.reset_view() }
    }

    /// The picture itself, as high as the node it is put in.
    pub fn picture(&self, p: &Palette) -> View {
        let (own, frame, is_dark) = (self.own.clone(), self.frame.clone(), p.is_dark);
        let draw = move |c: &mut Canvas, area: Rect, _: Option<(f64, f64)>| {
            if own.sight().is_empty() {
                frame.set(None);
                return;
            }
            c.save();
            c.pen.font = Font { face: Face::Figures, ..Font::new(SIZE) };
            let f = own.measure(c, area);
            frame.set(Some(f));
            Painter { c, own: &own, f, theme: if is_dark { *DARK } else { *LIGHT } }.paint();
            c.restore();
        };
        let cursor = match self.dragged {
            Dragged::View(..) => Cursor::Grabbing,
            _ if self.is_on_axis => Cursor::UpDown,
            _ => Cursor::Cross,
        };
        drawing(draw)
            .cursor(cursor)
            .hover(|at| Some(on_chart(move |own| own.hover(at))))
            .drag(|d| Some(on_chart(move |own| own.drag(d))))
            .wheel(|x, _, down| on_chart(move |own| own.wheel(x, down)))
            .double(on_chart(PortfolioChart::double))
            .menu(|x, y| {
                act(move |app| {
                    let reset = item("Reset chart", |app| app.portfolio.chart.own.reset_view()).hint("Double-click");
                    app.open_menu(x, y, vec![reset.into()]);
                })
            })
    }

    /// Two lines of what is under the pointer, or of all that is in sight.
    pub fn readout(&self, p: &Palette, size: f64) -> View {
        let own = &self.own;
        let points = own.sight();
        let plain = |words: String| Span::new(words).color(p.muted);
        let strong = |words: String| Span::new(words).bold().color(p.text);
        let gained = |v: f64| Span::new(signed_money(v)).bold().color(tone(p, v).unwrap_or(p.muted));
        let market = |v: f64| Span::new(signed_dollars(v)).bold().color(tone(p, v).unwrap_or(p.muted));
        let profit = |own: &HistoryPoint| own.value - own.invested;
        let line = |all: Vec<Span>| spans(all).size(size).line_height(18.0).shrink();
        let both = |a: Vec<Span>, b: Vec<Span>| column().height(36.0).figures().child(line(a)).child(line(b));
        let Some(last) = points.last() else { return column().height(36.0) };
        let stood = |own_point: &HistoryPoint, lead: String| {
            if own.is_gain {
                return vec![plain(lead), gained(profit(own_point))];
            }
            let put_in = format!(" · invested {}", money(own_point.invested));
            let lead = if lead.is_empty() { Vec::new() } else { vec![plain(lead)] };
            let rest = [strong(money(own_point.value)), plain(" · ".into()), gained(profit(own_point)), plain(put_in)];
            lead.into_iter().chain(rest).collect()
        };
        if let Some(k) = own.hover {
            let at = &own.points[k];
            let moved = if k > own.in_sight().0 { profit(at) - profit(&own.points[k - 1]) } else { 0.0 };
            let lead = format!("{} · {}", moment(at.time, own.step), if own.is_gain { "profit " } else { "" });
            let below = vec![plain("Market ".into()), market(moved), plain(format!(" · {}", flows_text(&at.flows)))];
            return both(stood(at, lead), below);
        }
        let result = range_result(points);
        let over = match own.period {
            _ if own.has_moved() => String::new(),
            Some((from, to)) => format!("{} – {}: ", moment(from, DAY), moment(to, DAY)),
            None if own.range == Range::All => "All time: ".to_string(),
            None => format!("{}: ", own.range.name()),
        };
        let lead = if own.is_gain { "Profit now ".to_string() } else { String::new() };
        let moved = format!(" · in {} · out {}", dollars(result.put_in), dollars(result.taken_out));
        both(stood(last, lead), vec![plain(format!("{over}Market ")), market(result.market), plain(moved)])
    }

    pub fn legend(&self, p: &Palette) -> View {
        let own = &self.own;
        let theme = if p.is_dark { *DARK } else { *LIGHT };
        let key = |color: Color, is_dashed: bool| {
            let line = drawing(move |c, area: Rect, _| {
                (c.pen.stroke, c.pen.width) = (color, 2.0);
                c.pen.dash = if is_dashed { [4.0, 3.0] } else { [0.0; 2] };
                c.line(area.x, area.y + 1.0, area.right(), area.y + 1.0);
                c.pen.dash = [0.0; 2];
            });
            row().pads(0.0, 0.0, 0.0, 8.0).child(line.width(14.0).height(2.0))
        };
        let words = |words: String| text(words).size(SIZE).color(p.muted);
        let base = if own.is_gain { "Break-even" } else { "Invested" };
        let at = own.hover.map_or(own.sight().last(), |k| own.points.get(k));
        let versus = at.and_then(|at| Some((own.shadow(at)?, at.value - at.benchmark.unwrap_or(0.0))));
        let versus = versus.map(|(shadow, ahead)| {
            let amount = if own.is_gain { signed_money(shadow) } else { money(shadow) };
            let side = if ahead < 0.0 { "behind" } else { "ahead" };
            let told = text(format!("{side} {}", money(ahead.abs()))).size(SIZE).bold();
            row()
                .gap(4.0)
                .child(key(theme.line, false))
                .child(words(format!("{} {amount} ·", own.benchmark)))
                .child(told.color(tone(p, ahead).unwrap_or(p.muted)))
        });
        row()
            .wraps()
            .gap(4.0)
            .along(tickr_ui::Along::End)
            .figures()
            .child(key(theme.up, false))
            .child(words("In profit".into()))
            .child(key(theme.down, false))
            .child(words("In loss".into()))
            .child(key(theme.muted, true))
            .child(words(base.into()))
            .maybe(versus)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(year: i64, month: i64, day: i64) -> Time {
        Date { year, month, day }.start()
    }

    fn days(ticks: &[(Time, bool)]) -> Vec<String> {
        ticks.iter().map(|(t, _)| format_time(*t, "yyyy-MM-dd", &UTC)).collect()
    }

    #[test]
    fn amounts_step_by_one_two_or_five() {
        let steps =
            [(23_000.0, 4.0), (1_300.0, 4.0), (90.0, 5.0), (0.7, 4.0)].map(|(span, count)| nice_step(span, count));
        assert_eq!(steps, [5_000.0, 500.0, 20.0, 0.2]);
        assert_eq!(axis_money(-1_250.0, 250.0, 12_000.0), "−$1.3K");
        assert_eq!((axis_money(0.0, 5.0, 10.0), axis_money(2e6, 5e5, 2e6)), ("$0".into(), "$2.0M".into()));
    }

    #[test]
    fn weeks_are_marked_at_mondays_and_years_at_months() {
        let utc = &UTC;
        let (ticks, unit) = time_ticks(day(2026, 9, 25), day(2026, 10, 25), 300.0, DAY, utc);
        assert_eq!(unit, Unit::Weeks);
        assert_eq!(days(&ticks), ["2026-09-28", "2026-10-05", "2026-10-12", "2026-10-19"]);
        let (ticks, unit) = time_ticks(day(2025, 4, 8), day(2026, 10, 25), 300.0, DAY, utc);
        assert_eq!(unit, Unit::Months);
        assert_eq!(days(&ticks), ["2025-07-01", "2026-01-01", "2026-07-01"]);
        assert_eq!(ticks.iter().map(|t| t.1).collect::<Vec<bool>>(), [false, true, false]);
    }

    #[test]
    fn a_day_is_marked_at_whole_hours() {
        let from = day(2026, 10, 27) + 14 * HOUR + 20 * 60_000;
        let (ticks, unit) = time_ticks(from, from + DAY, 600.0, 300_000, &UTC);
        assert_eq!(unit, Unit::Hours);
        let hours: Vec<i64> = ticks.iter().map(|(t, _)| UTC.clock(*t).hour()).collect();
        assert_eq!(hours, [15, 18, 21, 0, 3, 6, 9, 12]);
        assert!(ticks.iter().all(|(t, is_major)| *is_major == (UTC.clock(*t).hour() == 0)));
    }
}
