//! Bars made from prices alone, whatever the time they take: Renko and its relatives.

use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::number::round;
use tickr_study::kernels::Atr;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Style {
    #[default]
    Candles,
    Hollow,
    VolumeCandles,
    Heikin,
    Bars,
    HighLow,
    Line,
    LineMarkers,
    StepLine,
    Area,
    HlcArea,
    Baseline,
    Columns,
    Renko,
    LineBreak,
    Range,
    Kagi,
    PointFigure,
    Footprint,
    Tpo,
}

impl Style {
    /// Each with the name it is saved under and the one it is shown by.
    pub const ALL: [(Style, &'static str, &'static str); 20] = [
        (Style::Candles, "candles", "Candles"),
        (Style::Hollow, "hollow", "Hollow candles"),
        (Style::VolumeCandles, "volcandles", "Volume candles"),
        (Style::Heikin, "heikin", "Heikin Ashi"),
        (Style::Bars, "bars", "Bars"),
        (Style::HighLow, "highlow", "High-low"),
        (Style::Line, "line", "Line"),
        (Style::LineMarkers, "linemarkers", "Line with markers"),
        (Style::StepLine, "stepline", "Step line"),
        (Style::Area, "area", "Area"),
        (Style::HlcArea, "hlcarea", "HLC area"),
        (Style::Baseline, "baseline", "Baseline"),
        (Style::Columns, "columns", "Columns"),
        (Style::Renko, "renko", "Renko"),
        (Style::LineBreak, "linebreak", "Line break"),
        (Style::Range, "range", "Range bars"),
        (Style::Kagi, "kagi", "Kagi"),
        (Style::PointFigure, "pnf", "Point & figure"),
        (Style::Footprint, "footprint", "Footprint"),
        (Style::Tpo, "tpo", "TPO"),
    ];

    pub fn named(name: &str) -> Option<Style> {
        Style::ALL.iter().find(|s| s.1 == name).map(|s| s.0)
    }

    pub fn name(self) -> &'static str {
        Style::ALL[self as usize].1
    }

    pub fn title(self) -> &'static str {
        Style::ALL[self as usize].2
    }

    /// Whether its bars are made from prices rather than time.
    pub fn is_built(self) -> bool {
        matches!(self, Style::Renko | Style::LineBreak | Style::Range | Style::Kagi | Style::PointFigure)
    }

    /// Whether a person can choose how large its boxes are.
    pub fn is_boxed(self) -> bool {
        self.is_built() && self != Style::LineBreak
    }

    pub fn is_close_line(self) -> bool {
        matches!(self, Style::Line | Style::LineMarkers | Style::StepLine | Style::Area | Style::Baseline)
    }

    pub fn is_close_only(self) -> bool {
        self.is_close_line() || self == Style::Columns
    }
}

fn bar(time: Time, open: f64, close: f64, high: f64, low: f64, volume: f64) -> Bar {
    let (high, low) = (high.max(open).max(close), low.min(open).min(close));
    Bar { time, open, high, low, close, volume, bought: f64::NAN }
}

const BREAK_LINES: usize = 3;
const REVERSAL: f64 = 3.0;

#[derive(Clone, Copy, Debug)]
struct Swing {
    way: f64,
    start: f64,
    end: f64,
    time: Time,
    volume: f64,
}

const NO_SWING: Swing = Swing { way: 0.0, start: f64::NAN, end: f64::NAN, time: 0, volume: 0.0 };

#[derive(Clone, Debug)]
enum Kind {
    /// The top and bottom of the last brick, in boxes, and the volume since.
    Renko(Option<(f64, f64)>, f64),
    /// The last few lines' opens and closes.
    LineBreak(Vec<(f64, f64)>),
    Range(Option<Bar>),
    Kagi(Swing),
    /// The lowest and highest box of the column.
    PointFigure(Swing),
}

/// Turns bars of time into bars of price.
#[derive(Clone, Debug)]
pub struct Builder {
    pub size: f64,
    kind: Kind,
}

impl Builder {
    pub fn new(style: Style, size: f64) -> Builder {
        let kind = match style {
            Style::LineBreak => Kind::LineBreak(Vec::new()),
            Style::Range => Kind::Range(None),
            Style::Kagi => Kind::Kagi(NO_SWING),
            Style::PointFigure => Kind::PointFigure(NO_SWING),
            _ => Kind::Renko(None, 0.0),
        };
        Builder { size: if style == Style::LineBreak { BREAK_LINES as f64 } else { size }, kind }
    }

    /// Adds the bars that one of time comes to. Without `commit` nothing is kept, as for a bar still forming.
    pub fn step(&mut self, c: &Bar, commit: bool, out: &mut Vec<Bar>) {
        let size = self.size;
        let next = match &self.kind {
            Kind::Renko(last, volume) => renko(size, *last, *volume, c, out),
            Kind::LineBreak(lines) => line_break(lines, c, out),
            Kind::Range(current) => range(size, *current, c, commit, out),
            Kind::Kagi(swing) => kagi(size, *swing, c, commit, out),
            Kind::PointFigure(swing) => point_figure(size, *swing, c, commit, out),
        };
        if commit {
            self.kind = next;
        }
    }
}

fn renko(size: f64, last: Option<(f64, f64)>, volume: f64, c: &Bar, out: &mut Vec<Bar>) -> Kind {
    let (mut top, mut bottom) = last.unwrap_or_else(|| {
        let bottom = (c.close / size).floor();
        (bottom + 1.0, bottom)
    });
    let mut volume = volume + c.volume;
    let mut time = c.time;
    let mut brick = |open: f64, close: f64| {
        out.push(bar(time, open * size, close * size, open * size, close * size, std::mem::take(&mut volume)));
        time += 1;
    };
    while c.close >= (top + 1.0) * size {
        brick(top, top + 1.0);
        (bottom, top) = (top, top + 1.0);
    }
    while c.close <= (bottom - 1.0) * size {
        brick(bottom, bottom - 1.0);
        (top, bottom) = (bottom, bottom - 1.0);
    }
    Kind::Renko(Some((top, bottom)), volume)
}

fn line_break(lines: &[(f64, f64)], c: &Bar, out: &mut Vec<Bar>) -> Kind {
    let p = c.close;
    let line = match lines.last() {
        None => (p != c.open).then_some((c.open, p)),
        Some((open, close)) => {
            let high = lines.iter().map(|l| l.0.max(l.1)).fold(f64::NEG_INFINITY, f64::max);
            let low = lines.iter().map(|l| l.0.min(l.1)).fold(f64::INFINITY, f64::min);
            let is_up = close > open;
            if if is_up { p > *close } else { p < *close } {
                Some((*close, p))
            } else {
                (if is_up { p < low } else { p > high }).then_some((*open, p))
            }
        }
    };
    let mut lines = lines.to_vec();
    if let Some((open, close)) = line {
        out.push(bar(c.time, open, close, open, close, c.volume));
        lines.push((open, close));
        let extra = lines.len().saturating_sub(BREAK_LINES);
        lines.drain(..extra);
    }
    Kind::LineBreak(lines)
}

fn range(size: f64, current: Option<Bar>, c: &Bar, commit: bool, out: &mut Vec<Bar>) -> Kind {
    let mut b = current.unwrap_or_else(|| bar(c.time, c.open, c.open, c.open, c.open, 0.0));
    let mut time = c.time;
    let path = if c.close >= c.open { [c.open, c.low, c.high, c.close] } else { [c.open, c.high, c.low, c.close] };
    for p in path {
        while p != b.close {
            let is_up = p > b.close;
            let limit = if is_up { b.low + size } else { b.high - size };
            if if is_up { p <= limit } else { p >= limit } {
                b = Bar { high: b.high.max(p), low: b.low.min(p), close: p, ..b };
                break;
            }
            out.push(bar(b.time, b.open, limit, b.high.max(limit), b.low.min(limit), b.volume));
            time += 1;
            b = bar(time, limit, limit, limit, limit, 0.0);
        }
    }
    b.volume += c.volume;
    if !commit {
        out.push(bar(b.time, b.open, b.close, b.high, b.low, b.volume));
    }
    Kind::Range(Some(b))
}

fn kagi(size: f64, was: Swing, c: &Bar, commit: bool, out: &mut Vec<Bar>) -> Kind {
    let p = c.close;
    let mut s = if was.start.is_nan() { Swing { start: c.open, end: c.open, time: c.time, ..was } } else { was };
    s.volume += c.volume;
    let line = |s: &Swing, volume: f64| bar(s.time, s.start, s.end, s.start, s.end, volume);
    if s.way == 0.0 {
        if (p - s.start).abs() >= size {
            (s.way, s.end) = ((p - s.start).signum(), p);
        }
    } else if (p - s.end) * s.way > 0.0 {
        s.end = p;
    } else if (s.end - p) * s.way >= size {
        out.push(line(&s, s.volume - c.volume));
        s = Swing { way: -s.way, start: s.end, end: p, time: c.time + 1, volume: c.volume };
    }
    if !commit && s.way != 0.0 {
        out.push(line(&s, s.volume));
    }
    Kind::Kagi(s)
}

fn point_figure(size: f64, was: Swing, c: &Bar, commit: bool, out: &mut Vec<Bar>) -> Kind {
    let p = c.close;
    let first = round(p / size);
    // Here the start is the column's lowest box and the end its highest.
    let mut s = if was.start.is_nan() { Swing { start: first, end: first, time: c.time, ..was } } else { was };
    s.volume += c.volume;
    let column = |s: &Swing, volume: f64| {
        let (low, high) = (s.start * size, s.end * size);
        let (open, close) = if s.way > 0.0 { (low, high) } else { (high, low) };
        bar(s.time, open, close, high, low, volume)
    };
    let (up, down) = ((p / size).floor(), (p / size).ceil());
    if s.way == 0.0 {
        if up > s.end {
            (s.way, s.end) = (1.0, up);
        } else if down < s.start {
            (s.way, s.start) = (-1.0, down);
        }
    } else if s.way > 0.0 {
        if up > s.end {
            s.end = up;
        } else if p <= (s.end - 1.0 - REVERSAL) * size {
            out.push(column(&s, s.volume - c.volume));
            s = Swing { way: -1.0, start: down, end: s.end - 1.0, time: c.time + 1, volume: c.volume };
        }
    } else if down < s.start {
        s.start = down;
    } else if p >= (s.start + 1.0 + REVERSAL) * size {
        out.push(column(&s, s.volume - c.volume));
        s = Swing { way: 1.0, start: s.start + 1.0, end: up, time: c.time + 1, volume: c.volume };
    }
    if !commit && s.way != 0.0 {
        out.push(column(&s, s.volume));
    }
    Kind::PointFigure(s)
}

/// The usual size of a box: the average range of the last 14 bars, to two digits. NaN where nothing moved.
pub fn usual_size(bars: &[Bar]) -> f64 {
    let mut atr = Atr::new(14);
    let mut v = f64::NAN;
    for c in bars {
        v = atr.step(c, true);
    }
    let is_some = |v: f64| v > 0.0;
    if !is_some(v) {
        let closes = || bars.iter().map(|c| c.close);
        let moved = closes().fold(f64::NEG_INFINITY, f64::max) - closes().fold(f64::INFINITY, f64::min);
        v = (bars.iter().fold(0.0, |sum, c| sum + c.high - c.low) / bars.len() as f64).min(moved / 4.0);
    }
    if !is_some(v) || v.is_infinite() {
        return f64::NAN;
    }
    let scale = 10_f64.powi(v.log10().floor() as i32 - 1);
    round(v / scale) * scale
}

/// Where a Kagi line turns thick or thin: how each bar begins, and the price it changes at, if it does.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct KagiLines(pub Vec<(bool, Option<f64>)>);

impl KagiLines {
    /// Works them out again from a bar on.
    pub fn follow(&mut self, bars: &[Bar], from: usize) {
        self.0.truncate(from);
        let is_up = |c: &Bar| c.close > c.open;
        let mut is_thick = match self.0.last() {
            Some((was, change)) => *was != change.is_some(),
            None => bars.first().is_some_and(is_up),
        };
        // The last peak and trough, which passing turns the line.
        let (mut peak, mut trough) = (None, None);
        for c in &bars[from.saturating_sub(2)..from] {
            *(if is_up(c) { &mut peak } else { &mut trough }) = Some(c.close);
        }
        for c in &bars[from..] {
            let turns_up = !is_thick && is_up(c);
            let turns_down = is_thick && c.close < c.open;
            let change = if turns_up {
                peak.filter(|p| c.close > *p)
            } else if turns_down {
                trough.filter(|t| c.close < *t)
            } else {
                None
            };
            self.0.push((is_thick, change));
            is_thick ^= change.is_some();
            *(if is_up(c) { &mut peak } else { &mut trough }) = Some(c.close);
        }
    }
}

pub fn heikin_ashi(c: &Bar, before: Option<&Bar>) -> Bar {
    let close = (c.open + c.high + c.low + c.close) / 4.0;
    let open = before.map_or((c.open + c.close) / 2.0, |b| (b.open + b.close) / 2.0);
    Bar { open, high: c.high.max(open).max(close), low: c.low.min(open).min(close), close, ..*c }
}
