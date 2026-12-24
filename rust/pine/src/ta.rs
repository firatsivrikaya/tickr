//! Pine's `ta` functions. Pine lets a length change from bar to bar, which the kernels don't, so a function keeps what it
//! was given and works out a fresh kernel when its length changes.

use crate::builtins::{Builtin, Named, Site, kept};
use crate::runtime::{Made, Runtime};
use crate::value::Value;
use tickr_base::bar::Bar;
use tickr_base::number::round;
use tickr_study::kernels::*;

const NAN: f64 = f64::NAN;
const NA: Made = Ok(Value::Na);

fn n(v: f64) -> Made {
    Ok(Value::Number(v))
}

fn list(values: &[f64]) -> Made {
    Ok(Value::tuple(values.iter().map(|v| Value::Number(*v)).collect()))
}

/// Longest a length may be; more bars than any chart holds.
const LONGEST: f64 = 1_000_000.0;

fn length(v: &Value) -> Option<usize> {
    let n = round(v.number());
    (1.0..=LONGEST).contains(&n).then_some(n as usize)
}

type Make = fn(usize) -> Box<dyn Kernel + Send>;

/// One kernel whose length may change.
struct Rolling {
    make: Make,
    kernel: Option<(usize, Box<dyn Kernel + Send>)>,
    past: Vec<f64>,
    /// The bar of the last step that stayed, its length, value and answer.
    last: Option<(usize, usize, f64, f64)>,
}

impl Rolling {
    fn new(make: Make) -> Rolling {
        Rolling { make, kernel: None, past: Vec::new(), last: None }
    }

    fn replayed(&self, end: usize, length: usize) -> Box<dyn Kernel + Send> {
        let mut k = (self.make)(length);
        for x in &self.past[end.saturating_sub(2 * length)..end] {
            k.step(*x, true);
        }
        k
    }

    fn step(&mut self, length: usize, x: f64, rt: &Runtime) -> f64 {
        // A call in a loop comes back several times on one bar; only its last value there stays.
        let again = self.last.filter(|last| last.0 == rt.bar_index);
        let end = self.past.len() - usize::from(again.is_some());
        let fits = |k: &Option<(usize, Box<dyn Kernel + Send>)>| k.as_ref().is_some_and(|(of, _)| *of == length);
        if !rt.commit {
            return match &mut self.kernel {
                Some((of, k)) if *of == length => k.step(x, false),
                _ => self.replayed(end, length).step(x, false),
            };
        }
        if let Some((_, of, before, answer)) = again
            && of == length
            && (before == x || (before.is_nan() && x.is_nan()))
        {
            return answer;
        }
        if again.is_some() || !fits(&self.kernel) {
            self.kernel = Some((length, self.replayed(end, length)));
        }
        let v = self.kernel.as_mut().map_or(NAN, |(_, k)| k.step(x, true));
        self.past.truncate(end);
        self.past.push(x);
        self.last = Some((rt.bar_index, length, x, v));
        v
    }
}

/// A function of a source and a length.
macro_rules! by_length {
    ($make:expr) => {
        kept(&["source", "length"], || {
            let mut k = Rolling::new($make);
            Box::new(move |a, rt| match length(&a[1]) {
                Some(len) => n(k.step(len, a[0].number(), rt)),
                None => NA,
            })
        })
    };
}

fn field(rt: &Runtime, side: Side) -> f64 {
    if side == Side::High { rt.bar.high } else { rt.bar.low }
}

/// `ta.highest(9)` looks at highs, `ta.highest(close, 9)` at what it is given.
fn source_and_length(a: &[Value], rt: &Runtime, side: Side) -> (f64, Option<usize>) {
    if a[1].is_omitted() {
        return (field(rt, side), length(&a[0]));
    }
    (if a[0].is_omitted() { field(rt, side) } else { a[0].number() }, length(&a[1]))
}

macro_rules! extreme {
    ($side:expr, $of:expr, $make:expr) => {
        kept(&["source", "length"], || {
            let mut k = Rolling::new($make);
            Box::new(move |a, rt| {
                let (x, len) = source_and_length(a, rt, $side);
                len.map_or(NA, |len| {
                    let of: fn(f64) -> f64 = $of;
                    n(of(k.step(len, x, rt)))
                })
            })
        })
        .needs(1)
    };
}

macro_rules! crossing {
    ($wanted:expr) => {
        kept(&["source1", "source2"], || {
            let mut k = Cross::default();
            Box::new(move |a, rt| {
                let crossed: i8 = k.step(a[0].number(), a[1].number(), rt.commit);
                let wanted: fn(i8) -> bool = $wanted;
                Ok(wanted(crossed).into())
            })
        })
    };
}

/// Keeps what is made for the settings at hand, and makes it again when they change.
struct Keyed<K, T> {
    held: Option<(K, T)>,
}

impl<K: PartialEq, T> Keyed<K, T> {
    fn new() -> Keyed<K, T> {
        Keyed { held: None }
    }

    fn at(&mut self, key: K, make: impl FnOnce(&K) -> T) -> &mut T {
        if self.held.as_ref().is_some_and(|(k, _)| *k != key) {
            self.held = None;
        }
        let made = |key: K| {
            let value = make(&key);
            (key, value)
        };
        &mut self.held.get_or_insert_with(|| made(key)).1
    }
}

struct Median(Vec<f64>, usize);

/// The window's values in order, with `x` as the newest, once it is full.
fn sorted(window: &mut Vec<f64>, size: usize, x: f64, commit: bool) -> Option<Vec<f64>> {
    let empty = window.is_empty();
    if x.is_nan() && empty {
        return None;
    }
    let full = window.len() + 1 >= size;
    let out = full.then(|| {
        let mut all: Vec<f64> = window[window.len() + 1 - size..].to_vec();
        all.push(x);
        // A typed array in JavaScript sorts NaN last.
        all.sort_by(|a, b| a.is_nan().cmp(&b.is_nan()).then(a.total_cmp(b)));
        all
    });
    if commit {
        window.push(x);
        if window.len() > 4 * size + 64 {
            window.drain(..window.len() - size);
        }
    }
    out
}

impl Kernel for Median {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        sorted(&mut self.0, self.1, x, commit).map_or(NAN, |s| {
            let half = s.len() / 2;
            if s.len() % 2 == 1 { s[half] } else { (s[half - 1] + s[half]) / 2.0 }
        })
    }
}

fn nearest_rank(s: &[f64], percent: f64) -> f64 {
    s[((percent / 100.0 * s.len() as f64).ceil() as usize).max(1) - 1]
}

fn linear_rank(s: &[f64], percent: f64) -> f64 {
    let k = percent / 100.0 * s.len() as f64 - 0.5;
    if k <= 0.0 {
        return s[0];
    }
    if k >= s.len() as f64 - 1.0 {
        return s[s.len() - 1];
    }
    let i = k.floor() as usize;
    s[i] + (s[i + 1] - s[i]) * (k - i as f64)
}

macro_rules! percentile {
    ($pick:expr) => {
        resizable!(&["source", "length", "percentage"], 1, || {
            let mut k: Keyed<usize, Vec<f64>> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[1]) else {
                    return NA;
                };
                let percent = a[2].number();
                let window = k.at(len, |_| Vec::new());
                let s = sorted(window, len, a[0].number(), rt.commit).filter(|_| !percent.is_nan());
                let pick: fn(&[f64], f64) -> f64 = $pick;
                n(s.map_or(NAN, |s| pick(&s, percent.clamp(0.0, 100.0))))
            })
        })
    };
}

struct PercentRank {
    window: Window,
    size: usize,
}

impl Kernel for PercentRank {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let ready = !x.is_nan() && self.window.len() + 1 > self.size;
        let v = if ready {
            let below = (0..self.size).filter(|k| self.window.ago(*k) <= x).count();
            (100 * below) as f64 / self.size as f64
        } else {
            NAN
        };
        if commit {
            self.window.push(x);
        }
        v
    }
}

/// A regression line read `offset` bars back.
struct LinregOffset {
    window: Window,
    size: usize,
    offset: f64,
}

impl Kernel for LinregOffset {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let ready = !(x.is_nan() && self.window.is_empty()) && self.window.len() + 1 >= self.size;
        let mut v = NAN;
        if ready {
            let len = self.size as f64;
            let (mut sx, mut sy, mut sxy, mut sxx) = (0.0, 0.0, 0.0, 0.0);
            for k in 0..self.size {
                let y = if k + 1 == self.size { x } else { self.window.ago(self.size - 2 - k) };
                let k = k as f64;
                (sx, sy, sxy, sxx) = (sx + k, sy + y, sxy + k * y, sxx + k * k);
            }
            let slope = if self.size == 1 { 0.0 } else { (len * sxy - sx * sy) / (len * sxx - sx * sx) };
            v = (sy - slope * sx) / len + slope * (len - 1.0 - self.offset);
        }
        if commit {
            self.window.push(x);
        }
        v
    }
}

/// Wraps a function that keeps kernels of one length, so that a change of length, or a second call on one bar, starts from
/// the bars before rather than from nothing.
struct Resizing {
    make: fn() -> Site,
    /// Which argument is the length.
    at: usize,
    inner: Site,
    past: Vec<(Vec<Value>, Bar)>,
    length: Option<usize>,
    bar: Option<usize>,
}

impl Resizing {
    fn caught_up(&self, end: usize, len: Option<usize>, rt: &mut Runtime) -> Result<Site, crate::runtime::Fail> {
        let mut inner = (self.make)();
        let Some(len) = len else {
            return Ok(inner);
        };
        let (bar, commit) = (rt.bar, rt.commit);
        rt.commit = true;
        for (asked, then) in &self.past[end.saturating_sub(2 * len)..end] {
            rt.bar = *then;
            let mut asked = asked.clone();
            asked[self.at] = Value::Number(len as f64);
            inner(&asked, rt)?;
        }
        (rt.bar, rt.commit) = (bar, commit);
        Ok(inner)
    }

    fn call(&mut self, a: &[Value], rt: &mut Runtime) -> Made {
        let len = length(&a[self.at]);
        let again = rt.commit && self.bar == Some(rt.bar_index);
        let end = self.past.len() - usize::from(again);
        let resized = again || (self.length.is_some() && len.is_some() && len != self.length);
        let mut fresh = if resized { Some(self.caught_up(end, len, rt)?) } else { None };
        let v = fresh.as_mut().unwrap_or(&mut self.inner)(a, rt)?;
        if rt.commit {
            self.past.truncate(end);
            self.past.push((a.to_vec(), rt.bar));
            self.bar = Some(rt.bar_index);
            self.inner = fresh.unwrap_or_else(|| std::mem::replace(&mut self.inner, Box::new(|_, _| NA)));
            self.length = len.or(self.length);
        }
        Ok(v)
    }
}

macro_rules! resizable {
    ($params:expr, $at:expr, $make:expr) => {
        kept($params, || {
            let make: fn() -> Site = $make;
            let mut all = Resizing { make, at: $at, inner: make(), past: Vec::new(), length: None, bar: None };
            Box::new(move |a, rt| all.call(a, rt))
        })
    };
}

fn typical(c: &Bar) -> f64 {
    (c.high + c.low + c.close) / 3.0
}

/// A running total that starts again with each session, or where it is told to.
struct SessionVwap {
    session: Option<i64>,
    sums: [f64; 3],
}

impl SessionVwap {
    /// The average, and how far prices stray from it.
    fn step(&mut self, rt: &Runtime, x: f64, anchor: Option<bool>) -> (f64, f64) {
        let session = Some(if anchor.is_none() { rt.setup.session(rt.bar.time) } else { 0 });
        let fresh = anchor == Some(true) || session != self.session;
        let [prices, volumes, squares] = if fresh { [0.0; 3] } else { self.sums };
        let volume = rt.bar.volume;
        let sums = [prices + x * volume, volumes + volume, squares + x * x * volume];
        if rt.commit {
            (self.session, self.sums) = (session, sums);
        }
        let mean = if sums[1] == 0.0 { NAN } else { sums[0] / sums[1] };
        let variance = sums[2] / sums[1] - mean * mean;
        (mean, if variance.is_nan() { NAN } else { variance.max(0.0).sqrt() })
    }
}

fn session_vwap() -> SessionVwap {
    SessionVwap { session: None, sums: [0.0; 3] }
}

/// Adds up something of each bar and the close before it.
fn running(of: fn(&Bar, f64) -> f64) -> Site {
    let (mut total, mut close) = (0.0, NAN);
    Box::new(move |_, rt| {
        let x = of(&rt.bar, close);
        let next = total + if x.is_nan() { 0.0 } else { x };
        if rt.commit {
            (total, close) = (next, rt.bar.close);
        }
        n(next)
    })
}

pub const NAMED: &[(&str, Named)] =
    &[
        (
            "tr",
            Named::Kept(|| {
                let mut k = TrueRange::strict();
                Box::new(move |_, rt| n(k.step(&rt.bar, rt.commit)))
            }),
        ),
        (
            "obv",
            Named::Kept(|| {
                running(|c, before| match c.close - before {
                    d if d.is_nan() => NAN,
                    d if d > 0.0 => c.volume,
                    d if d < 0.0 => -c.volume,
                    _ => 0.0,
                })
            }),
        ),
        (
            "accdist",
            Named::Kept(|| {
                running(|c, _| {
                    if c.high == c.low { 0.0 } else { (2.0 * c.close - c.low - c.high) / (c.high - c.low) * c.volume }
                })
            }),
        ),
        ("pvt", Named::Kept(|| running(|c, before| (c.close - before) / before * c.volume))),
        (
            "vwap",
            Named::Kept(|| {
                let mut k = session_vwap();
                Box::new(move |_, rt| n(k.step(rt, typical(&rt.bar), None).0))
            }),
        ),
    ];

struct Directions {
    range: TrueRange,
    averages: [Smooth; 4],
}

/// Rises and falls of a value added up apart, by a rule that splits each change.
macro_rules! up_and_down {
    ($params:expr, $split:expr, $combine:expr) => {
        resizable!($params, 1, || {
            let mut k: Keyed<usize, (Prev, Sum, Sum)> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[1]) else {
                    return NA;
                };
                let (prev, ups, downs) = k.at(len, |len| (Prev::default(), Sum::new(*len), Sum::new(*len)));
                let x = a[0].number();
                let change = x - prev.step(x, rt.commit);
                let split: fn(f64, f64, f64) -> (f64, f64) = $split;
                let (up, down) = if change.is_nan() { (NAN, NAN) } else { split(change, x, rt.bar.volume) };
                let (up, down) = (ups.step(up, rt.commit), downs.step(down, rt.commit));
                let combine: fn(f64, f64) -> f64 = $combine;
                n(combine(up, down))
            })
        })
    };
}

/// Compares a value with the extreme of those before it.
macro_rules! beyond {
    ($make:expr, $holds:expr) => {
        resizable!(&["source", "length"], 1, || {
            let mut k: Keyed<usize, (Prev, Extremum)> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[1]) else {
                    return NA;
                };
                let (prev, extreme) = k.at(len, |len| (Prev::default(), $make(*len)));
                let x = a[0].number();
                let before = extreme.step(prev.step(x, rt.commit), rt.commit);
                let holds: fn(f64, f64) -> bool = $holds;
                Ok(holds(x, before).into())
            })
        })
    };
}

/// The middle and the width of Bollinger bands.
fn bands(k: &mut Keyed<usize, (Sma, Stdev)>, a: &[Value], rt: &Runtime) -> Option<(f64, f64)> {
    let (mean, deviation) = k.at(length(&a[1])?, |len| (Sma::new(*len), Stdev::new(*len)));
    let x = a[0].number();
    Some((mean.step(x, rt.commit), a[2].number() * deviation.step(x, rt.commit)))
}

struct Channel {
    middle: Smooth,
    ranges: Smooth,
    range: TrueRange,
}

/// The middle and the width of Keltner channels.
fn channel(k: &mut Keyed<usize, Channel>, a: &[Value], rt: &Runtime) -> Option<(f64, f64)> {
    let k = k.at(length(&a[1])?, |len| Channel {
        middle: Smooth::ema(*len),
        ranges: Smooth::ema(*len),
        range: TrueRange::strict(),
    });
    let true_range = k.range.step(&rt.bar, rt.commit);
    let range = if matches!(a[3], Value::Bool(false)) { rt.bar.high - rt.bar.low } else { true_range };
    Some((k.middle.step(a[0].number(), rt.commit), a[2].number() * k.ranges.step(range, rt.commit)))
}

fn around((middle, width): (f64, f64)) -> Made {
    list(&[middle, middle + width, middle - width])
}

macro_rules! pivot {
    ($side:expr) => {
        kept(&["source", "leftbars", "rightbars"], || {
            let mut k: Keyed<(usize, usize), Pivot> = Keyed::new();
            Box::new(move |a, rt| {
                let own = field(rt, $side);
                let (x, left, right) = if a[2].is_omitted() {
                    (own, &a[0], &a[1])
                } else {
                    (if a[0].is_omitted() { own } else { a[0].number() }, &a[1], &a[2])
                };
                let bars = |v: &Value| Some(round(v.number())).filter(|n| (0.0..=LONGEST).contains(n));
                let (Some(left), Some(right)) = (bars(left), bars(right)) else {
                    return NA;
                };
                let key = (left as usize, right as usize);
                n(k.at(key, |(left, right)| Pivot::new(*left, *right, $side)).step(x, rt.commit))
            })
        })
        .needs(2)
    };
}

/// The value so many bars ago, by a lag that may change.
fn lagged(k: &mut Keyed<usize, Lag>, x: f64, bars: &Value, rt: &Runtime) -> f64 {
    let bars = round(bars.number());
    if !(0.0..=LONGEST).contains(&bars) {
        return NAN;
    }
    k.at(bars as usize, |bars| Lag::new(*bars)).step(x, rt.commit)
}

fn sample(deviation: f64, len: usize) -> f64 {
    let len = len as f64;
    deviation * (len / (len - 1.0)).sqrt()
}

/// The largest or smallest so far.
macro_rules! so_far {
    ($pick:expr) => {
        kept(&["source"], || {
            let mut best = NAN;
            Box::new(move |a, rt| {
                let pick: fn(f64, f64) -> f64 = $pick;
                // `f64::max` and `f64::min` leave a NaN out, as is wanted here.
                let next = pick(best, a[0].number());
                if rt.commit {
                    best = next;
                }
                n(next)
            })
        })
    };
}

pub const FUNCTIONS: &[(&str, Builtin)] = &[
    ("sma", by_length!(|n| Box::new(Sma::new(n)))),
    ("ema", by_length!(|n| Box::new(Smooth::ema(n)))),
    ("rma", by_length!(|n| Box::new(Smooth::rma(n)))),
    ("wma", by_length!(|n| Box::new(Wma::new(n)))),
    ("hma", by_length!(|n| Box::new(Hma::new(n)))),
    ("dev", by_length!(|n| Box::new(MeanDev::new(n)))),
    ("rsi", by_length!(|n| Box::new(Rsi::new(n)))),
    ("median", by_length!(|n| Box::new(Median(Vec::new(), n)))),
    ("percentrank", by_length!(|n| Box::new(PercentRank { window: Window::new(n + 1), size: n }))),
    ("percentile_linear_interpolation", percentile!(linear_rank)),
    ("percentile_nearest_rank", percentile!(nearest_rank)),
    (
        "vwma",
        resizable!(&["source", "length"], 1, || {
            let mut k: Keyed<usize, (Sum, Sum)> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[1]) else {
                    return NA;
                };
                let (prices, volumes) = k.at(len, |len| (Sum::new(*len), Sum::new(*len)));
                let (x, volume) = (a[0].number(), rt.bar.volume);
                let total = prices.step(x * volume, rt.commit);
                n(total / volumes.step(if x.is_nan() { NAN } else { volume }, rt.commit))
            })
        }),
    ),
    (
        "alma",
        resizable!(&["series", "length", "offset", "sigma", "floor"], 1, || {
            let mut k: Keyed<(usize, f64, f64), Alma> = Keyed::new();
            Box::new(move |a, rt| {
                let (offset, sigma) = (a[2].number(), a[3].number());
                let Some(len) = length(&a[1]).filter(|_| !offset.is_nan() && !sigma.is_nan()) else {
                    return NA;
                };
                n(k.at((len, offset, sigma), |k| Alma::new(k.0, k.1, k.2)).step(a[0].number(), rt.commit))
            })
        })
        .needs(4),
    ),
    (
        "swma",
        kept(&["source"], || {
            let mut window = Window::new(4);
            Box::new(move |a, rt| {
                let x = a[0].number();
                let ready = window.len() >= 3;
                let v = if ready {
                    window.ago(2) / 6.0 + window.ago(1) * (2.0 / 6.0) + window.ago(0) * (2.0 / 6.0) + x / 6.0
                } else {
                    NAN
                };
                if rt.commit {
                    window.push(x);
                }
                n(v)
            })
        }),
    ),
    (
        "linreg",
        resizable!(&["source", "length", "offset"], 1, || {
            let mut k: Keyed<(usize, i64), Box<dyn Kernel + Send>> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[1]) else {
                    return NA;
                };
                let k = k.at((len, round(a[2].number()) as i64), |(size, offset)| match offset {
                    0 => Box::new(Linreg::new(*size)),
                    _ => Box::new(LinregOffset { window: Window::new(*size), size: *size, offset: *offset as f64 }),
                });
                n(k.step(a[0].number(), rt.commit))
            })
        })
        .or(&[(2, Value::Number(0.0))]),
    ),
    (
        "stdev",
        kept(&["source", "length", "biased"], || {
            let mut k = Rolling::new(|n| Box::new(Stdev::new(n)));
            Box::new(move |a, rt| {
                let Some(len) = length(&a[1]) else {
                    return NA;
                };
                let v = k.step(len, a[0].number(), rt);
                n(if matches!(a[2], Value::Bool(false)) && len > 1 { sample(v, len) } else { v })
            })
        })
        .or(&[(2, Value::Bool(true))]),
    ),
    (
        "variance",
        kept(&["source", "length", "biased"], || {
            let mut k = Rolling::new(|n| Box::new(Stdev::new(n)));
            Box::new(move |a, rt| {
                let Some(len) = length(&a[1]) else {
                    return NA;
                };
                let v = k.step(len, a[0].number(), rt);
                let v = if matches!(a[2], Value::Bool(false)) && len > 1 { sample(v, len) } else { v };
                n(v * v)
            })
        })
        .or(&[(2, Value::Bool(true))]),
    ),
    ("highest", extreme!(Side::High, |v| v, |n| Box::new(Extremum::highest(n)))),
    ("lowest", extreme!(Side::Low, |v| v, |n| Box::new(Extremum::lowest(n)))),
    ("highestbars", extreme!(Side::High, |v| 0.0 - v, |n| Box::new(BarsSinceExtreme::new(n, Side::High)))),
    ("lowestbars", extreme!(Side::Low, |v| 0.0 - v, |n| Box::new(BarsSinceExtreme::new(n, Side::Low)))),
    (
        "change",
        kept(&["source", "length"], || {
            let mut k = Keyed::new();
            Box::new(move |a, rt| {
                let x = a[0].number();
                let before = lagged(&mut k, x, &a[1], rt);
                if matches!(a[0], Value::Bool(_)) {
                    return Ok(if before.is_nan() { Value::Na } else { (x != before).into() });
                }
                n(x - before)
            })
        })
        .or(&[(1, Value::Number(1.0))]),
    ),
    (
        "mom",
        kept(&["source", "length"], || {
            let mut k = Keyed::new();
            Box::new(move |a, rt| n(a[0].number() - lagged(&mut k, a[0].number(), &a[1], rt)))
        }),
    ),
    (
        "roc",
        kept(&["source", "length"], || {
            let mut k = Keyed::new();
            Box::new(move |a, rt| {
                let before = lagged(&mut k, a[0].number(), &a[1], rt);
                n(100.0 * (a[0].number() - before) / before)
            })
        }),
    ),
    (
        "tsi",
        kept(&["source", "short_length", "long_length"], || {
            let mut k: Keyed<(usize, usize), (Prev, [Smooth; 4])> = Keyed::new();
            Box::new(move |a, rt| {
                let (Some(short), Some(long)) = (length(&a[1]), length(&a[2])) else {
                    return NA;
                };
                let (prev, [once, twice, size_once, size_twice]) = k.at((short, long), |(short, long)| {
                    (Prev::default(), [*long, *short, *long, *short].map(Smooth::ema))
                });
                let x = a[0].number();
                let change = x - prev.step(x, rt.commit);
                let top = twice.step(once.step(change, rt.commit), rt.commit);
                let bottom = size_twice.step(size_once.step(change.abs(), rt.commit), rt.commit);
                n(if bottom == 0.0 { NAN } else { top / bottom })
            })
        }),
    ),
    (
        "cci",
        resizable!(&["source", "length"], 1, || {
            let mut k: Keyed<usize, (Sma, MeanDev)> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[1]) else {
                    return NA;
                };
                let (mean, spread) = k.at(len, |len| (Sma::new(*len), MeanDev::new(*len)));
                let x = a[0].number();
                let (m, d) = (mean.step(x, rt.commit), spread.step(x, rt.commit));
                n(if d == 0.0 { 0.0 } else { (x - m) / (0.015 * d) })
            })
        }),
    ),
    (
        "cmo",
        up_and_down!(
            &["series", "length"],
            |change, _, _| if change >= 0.0 { (change, 0.0) } else { (0.0, -change) },
            |up, down| if up + down == 0.0 { 0.0 } else { 100.0 * (up - down) / (up + down) }
        ),
    ),
    (
        "mfi",
        up_and_down!(
            &["series", "length"],
            |change, x, volume| (
                volume * if change <= 0.0 { 0.0 } else { x },
                volume * if change >= 0.0 { 0.0 } else { x }
            ),
            |up, down| if down == 0.0 { 100.0 } else { 100.0 - 100.0 / (1.0 + up / down) }
        ),
    ),
    (
        "atr",
        resizable!(&["length"], 0, || {
            let mut k: Keyed<usize, Atr> = Keyed::new();
            Box::new(move |a, rt| {
                length(&a[0]).map_or(NA, |len| n(k.at(len, |len| Atr::new(*len)).step(&rt.bar, rt.commit)))
            })
        }),
    ),
    (
        "tr",
        kept(&["handle_na"], || {
            let mut k: Keyed<bool, TrueRange> = Keyed::new();
            Box::new(move |a, rt| {
                let whole = matches!(a[0], Value::Bool(true));
                let k = k.at(whole, |whole| if *whole { TrueRange::new() } else { TrueRange::strict() });
                n(k.step(&rt.bar, rt.commit))
            })
        })
        .or(&[(0, Value::Bool(false))]),
    ),
    (
        "supertrend",
        kept(&["factor", "atrPeriod"], || {
            let mut k: Keyed<(f64, usize), SuperTrend> = Keyed::new();
            Box::new(move |a, rt| {
                let factor = a[0].number();
                let Some(len) = length(&a[1]).filter(|_| !factor.is_nan()) else {
                    return list(&[NAN, NAN]);
                };
                let now = k.at((factor, len), |(factor, len)| SuperTrend::new(*len, *factor)).step(&rt.bar, rt.commit);
                let (line, trend) = now.map_or((NAN, NAN), |(l, t)| (l, if t == Trend::Up { -1.0 } else { 1.0 }));
                list(&[line, trend])
            })
        }),
    ),
    (
        "sar",
        kept(&["start", "inc", "max"], || {
            let mut k: Keyed<[u64; 3], Psar> = Keyed::new();
            Box::new(move |a, rt| {
                let p = [a[0].number(), a[1].number(), a[2].number()];
                n(k.at(p.map(f64::to_bits), |_| Psar::new(p[0], p[1], p[2])).step(&rt.bar, rt.commit).0)
            })
        }),
    ),
    (
        "dmi",
        kept(&["diLength", "adxSmoothing"], || {
            let mut k: Keyed<(usize, usize), Directions> = Keyed::new();
            let mut before: Option<(f64, f64)> = None;
            Box::new(move |a, rt| {
                let (Some(di), Some(adx)) = (length(&a[0]), length(&a[1])) else {
                    return list(&[NAN; 3]);
                };
                let Directions { range, averages: [ranges, plus, minus, index] } = k.at((di, adx), |(di, adx)| {
                    Directions { range: TrueRange::strict(), averages: [*di, *di, *di, *adx].map(Smooth::rma) }
                });
                let (c, commit) = (rt.bar, rt.commit);
                let (mut rose, mut fell) = (NAN, NAN);
                if let Some((high, low)) = before.filter(|b| !b.0.is_nan()) {
                    let (up, down) = (c.high - high, low - c.low);
                    rose = if up > down && up > 0.0 { up } else { 0.0 };
                    fell = if down > up && down > 0.0 { down } else { 0.0 };
                }
                let whole = ranges.step(range.step(&c, commit), commit);
                let share = |v: f64| if whole > 0.0 { 100.0 * v / whole } else { NAN };
                let (up, down) = (share(plus.step(rose, commit)), share(minus.step(fell, commit)));
                let sum = up + down;
                let apart = 100.0 * (up - down).abs() / if sum == 0.0 { 1.0 } else { sum };
                let strength = index.step(apart, commit);
                if commit {
                    before = Some((c.high, c.low));
                }
                list(&[up, down, strength])
            })
        }),
    ),
    (
        "stoch",
        resizable!(&["source", "high", "low", "length"], 3, || {
            let mut k: Keyed<usize, Stoch> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[3]) else {
                    return NA;
                };
                let k = k.at(len, |len| Stoch::new(*len));
                n(k.step_bar(a[0].number(), a[1].number(), a[2].number(), rt.commit))
            })
        }),
    ),
    (
        "bb",
        resizable!(&["series", "length", "mult"], 1, || {
            let mut k = Keyed::new();
            Box::new(move |a, rt| around(bands(&mut k, a, rt).unwrap_or((NAN, NAN))))
        }),
    ),
    (
        "bbw",
        resizable!(&["series", "length", "mult"], 1, || {
            let mut k = Keyed::new();
            Box::new(move |a, rt| bands(&mut k, a, rt).map_or(NA, |(middle, width)| n(2.0 * width / middle)))
        }),
    ),
    (
        "kc",
        resizable!(&["series", "length", "mult", "useTrueRange"], 1, || {
            let mut k = Keyed::new();
            Box::new(move |a, rt| around(channel(&mut k, a, rt).unwrap_or((NAN, NAN))))
        })
        .or(&[(3, Value::Bool(true))]),
    ),
    (
        "kcw",
        resizable!(&["series", "length", "mult", "useTrueRange"], 1, || {
            let mut k = Keyed::new();
            Box::new(move |a, rt| channel(&mut k, a, rt).map_or(NA, |(middle, width)| n(2.0 * width / middle)))
        })
        .or(&[(3, Value::Bool(true))]),
    ),
    (
        "macd",
        kept(&["source", "fastlen", "slowlen", "siglen"], || {
            let mut k: Keyed<[usize; 3], [Smooth; 3]> = Keyed::new();
            Box::new(move |a, rt| {
                let (Some(fast), Some(slow), Some(signal)) = (length(&a[1]), length(&a[2]), length(&a[3])) else {
                    return list(&[NAN; 3]);
                };
                let [fast, slow, signal] = k.at([fast, slow, signal], |lengths| lengths.map(Smooth::ema));
                let x = a[0].number();
                let line = fast.step(x, rt.commit) - slow.step(x, rt.commit);
                let average = signal.step(line, rt.commit);
                list(&[line, average, line - average])
            })
        }),
    ),
    ("crossover", crossing!(|c| c == 1)),
    ("crossunder", crossing!(|c| c == -1)),
    ("cross", crossing!(|c| c != 0)),
    ("rising", beyond!(Extremum::highest, |x, before| x > before)),
    ("falling", beyond!(Extremum::lowest, |x, before| x < before)),
    (
        "cum",
        kept(&["source"], || {
            let mut total = 0.0;
            Box::new(move |a, rt| {
                let x = a[0].number();
                let next = total + if x.is_nan() { 0.0 } else { x };
                if rt.commit {
                    total = next;
                }
                n(next)
            })
        }),
    ),
    (
        "barssince",
        kept(&["condition"], || {
            let mut since = NAN;
            Box::new(move |a, rt| {
                let next = if a[0].is_true() { 0.0 } else { since + 1.0 };
                if rt.commit {
                    since = next;
                }
                n(next)
            })
        }),
    ),
    (
        "valuewhen",
        kept(&["condition", "source", "occurrence"], || {
            let mut held: Vec<Value> = Vec::new();
            Box::new(move |a, rt| {
                let back = round(a[2].number()).max(0.0) as usize;
                let holds = a[0].is_true();
                let ago = |k: usize| held.len().checked_sub(k + 1).map_or(Value::Na, |i| held[i].clone());
                let v = match (holds, back) {
                    (true, 0) => a[1].clone(),
                    (true, back) => ago(back - 1),
                    (false, back) => ago(back),
                };
                if rt.commit && holds {
                    held.push(a[1].clone());
                    if held.len() > 512 {
                        held.remove(0);
                    }
                }
                Ok(v)
            })
        })
        .or(&[(2, Value::Number(0.0))]),
    ),
    ("pivothigh", pivot!(Side::High)),
    ("pivotlow", pivot!(Side::Low)),
    (
        "vwap",
        kept(&["source", "anchor", "stdev_mult"], || {
            let mut k = session_vwap();
            Box::new(move |a, rt| {
                let x = if a[0].is_omitted() { typical(&rt.bar) } else { a[0].number() };
                let anchor = (!a[1].is_omitted()).then(|| matches!(a[1], Value::Bool(true)));
                let (mean, deviation) = k.step(rt, x, anchor);
                if a[2].is_omitted() { n(mean) } else { around((mean, a[2].number() * deviation)) }
            })
        })
        .needs(0),
    ),
    (
        "correlation",
        resizable!(&["source1", "source2", "length"], 2, || {
            let mut k: Keyed<usize, Pair> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[2]) else {
                    return NA;
                };
                n(k.at(len, |len| Pair::correlation(*len)).step(a[0].number(), a[1].number(), rt.commit))
            })
        }),
    ),
    (
        "wpr",
        resizable!(&["length"], 0, || {
            let mut k: Keyed<usize, (Extremum, Extremum)> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[0]) else {
                    return NA;
                };
                let (highest, lowest) = k.at(len, |len| (Extremum::highest(*len), Extremum::lowest(*len)));
                let c = rt.bar;
                let (h, l) = (highest.step(c.high, rt.commit), lowest.step(c.low, rt.commit));
                n(if h == l { NAN } else { 100.0 * (c.close - h) / (h - l) })
            })
        }),
    ),
    (
        "range",
        resizable!(&["source", "length"], 1, || {
            let mut k: Keyed<usize, (Extremum, Extremum)> = Keyed::new();
            Box::new(move |a, rt| {
                let Some(len) = length(&a[1]) else {
                    return NA;
                };
                let (highest, lowest) = k.at(len, |len| (Extremum::highest(*len), Extremum::lowest(*len)));
                let x = a[0].number();
                n(highest.step(x, rt.commit) - lowest.step(x, rt.commit))
            })
        }),
    ),
    ("max", so_far!(f64::max)),
    ("min", so_far!(f64::min)),
];

/// `math.sum`, which rolls as these do.
pub const SUM: Builtin = by_length!(|n| Box::new(Sum::new(n)));
