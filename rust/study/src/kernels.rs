//! Every kernel steps in one of two ways: `commit` closes a bar, and without it the forming bar is only tried out and
//! nothing changes.

use std::f64::consts::E;
use tickr_base::bar::Bar;
use tickr_base::number::{larger, smaller};

const NAN: f64 = f64::NAN;

/// Running totals are added up afresh this often, so rounding never piles up.
const RESYNC: usize = 512;

pub trait Kernel {
    fn step(&mut self, x: f64, commit: bool) -> f64;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    High,
    Low,
}

impl Side {
    fn sign(self) -> f64 {
        if self == Side::High { 1.0 } else { -1.0 }
    }
}

#[derive(Clone, Debug)]
pub struct Window {
    ring: Box<[f64]>,
    head: usize,
    count: usize,
}

impl Window {
    pub fn new(size: usize) -> Window {
        Window { ring: vec![0.0; size].into(), head: 0, count: 0 }
    }

    pub fn len(&self) -> usize {
        self.count
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    pub fn is_full(&self) -> bool {
        self.count == self.ring.len()
    }

    pub fn push(&mut self, x: f64) {
        if x.is_nan() && self.count == 0 {
            return;
        }
        self.ring[self.head] = x;
        self.head = if self.head + 1 == self.ring.len() { 0 } else { self.head + 1 };
        self.count = (self.count + 1).min(self.ring.len());
    }

    pub fn ago(&self, k: usize) -> f64 {
        let i = self.head + self.ring.len() - 1 - k;
        self.ring[if i >= self.ring.len() { i - self.ring.len() } else { i }]
    }

    fn total(&self) -> f64 {
        self.ring[..self.count].iter().sum()
    }

    /// Whether the window would be full with `x` as its newest value.
    fn ready(&self, x: f64) -> bool {
        !(x.is_nan() && self.count == 0) && self.count + 1 >= self.ring.len()
    }

    /// The window's values with `x` as the newest, oldest first. Only when `ready`.
    fn with(&self, x: f64) -> impl Iterator<Item = f64> + '_ {
        (0..self.ring.len() - 1).rev().map(|k| self.ago(k)).chain([x])
    }
}

/// Pine leaves na values out, so a window holds the last `period` values there were. Here and in the kernels with a
/// running total a gap repeats the latest result and moves nothing on, or one na would poison that total for good.
#[derive(Clone, Debug)]
pub struct Sum {
    window: Window,
    last: f64,
    total: f64,
    commits: usize,
}

impl Sum {
    pub fn new(period: usize) -> Sum {
        Sum { window: Window::new(period), last: NAN, total: 0.0, commits: 0 }
    }

    fn period(&self) -> usize {
        self.window.ring.len()
    }
}

impl Kernel for Sum {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        if x.is_nan() {
            return self.last;
        }
        let period = self.period();
        let dropped = if self.window.is_full() { self.window.ago(period - 1) } else { 0.0 };
        let v = if self.window.len() + 1 >= period { self.total - dropped + x } else { NAN };
        if commit {
            self.last = v;
            self.total += x - dropped;
            self.window.push(x);
            self.commits += 1;
            if self.commits.is_multiple_of(RESYNC) {
                self.total = self.window.total();
            }
        }
        v
    }
}

#[derive(Clone, Debug)]
struct Extreme {
    ring: Box<[(usize, f64)]>,
    head: usize,
    size: usize,
    count: usize,
    period: usize,
    sign: f64,
}

impl Extreme {
    fn new(period: usize, side: Side) -> Extreme {
        Extreme { ring: vec![(0, 0.0); period + 1].into(), head: 0, size: 0, count: 0, period, sign: side.sign() }
    }

    fn slot(&self, k: usize) -> usize {
        let j = self.head + k;
        if j >= self.ring.len() { j - self.ring.len() } else { j }
    }

    fn ready(&self, x: f64) -> bool {
        !(x.is_nan() && self.count == 0) && self.count + 1 >= self.period
    }

    /// The extreme with `x` as the newest value, and how many values ago it was.
    fn peek(&self, x: f64) -> (f64, usize) {
        let i = self.count;
        let stale = self.size > 0 && self.ring[self.head].0 + self.period <= i;
        let k = usize::from(stale);
        if k < self.size {
            let (at, value) = self.ring[self.slot(k)];
            if self.sign * value > self.sign * x {
                return (value, i - at);
            }
        }
        (x, 0)
    }

    fn push(&mut self, x: f64) {
        if x.is_nan() && self.count == 0 {
            return;
        }
        let i = self.count;
        self.count += 1;
        while self.size > 0 && self.sign * self.ring[self.slot(self.size - 1)].1 <= self.sign * x {
            self.size -= 1;
        }
        let j = self.slot(self.size);
        self.ring[j] = (i, x);
        self.size += 1;
        while self.ring[self.head].0 + self.period <= i {
            self.head = self.slot(1);
            self.size -= 1;
        }
    }
}

/// Sums over a window, of the values and of the values weighted by age, taken from `shift` to keep them small.
#[derive(Clone, Copy, Debug, Default)]
struct Moments {
    shift: f64,
    sum: f64,
    weighted: f64,
    squares: f64,
}

#[derive(Clone, Debug)]
struct MomentWindow {
    ring: Box<[f64]>,
    head: usize,
    count: usize,
    now: Moments,
    last: f64,
}

impl MomentWindow {
    fn new(period: usize) -> MomentWindow {
        MomentWindow { ring: vec![0.0; period].into(), head: 0, count: 0, now: Moments::default(), last: NAN }
    }

    fn preview(&self, x: f64) -> Moments {
        let Moments { shift, sum, weighted, squares } = self.now;
        let n = self.ring.len() as f64;
        let d = x - shift;
        if self.count < self.ring.len() {
            Moments { shift, sum: sum + d, weighted: weighted + n * d, squares: squares + d * d }
        } else {
            let o = self.ring[self.head] - shift;
            Moments { shift, sum: sum - o + d, weighted: weighted - sum + n * d, squares: squares - o * o + d * d }
        }
    }

    fn push(&mut self, x: f64) {
        let period = self.ring.len();
        if self.count == 0 {
            self.now.shift = x;
        }
        let m = &mut self.now;
        let d = x - m.shift;
        if self.count < period {
            m.weighted += (self.count + 1) as f64 * d;
            m.sum += d;
            m.squares += d * d;
        } else {
            let o = self.ring[self.head] - m.shift;
            m.weighted += period as f64 * d - m.sum;
            m.sum += d - o;
            m.squares += d * d - o * o;
        }
        self.ring[self.head] = x;
        self.head = if self.head + 1 == period { 0 } else { self.head + 1 };
        self.count += 1;
        if self.count.is_multiple_of(RESYNC) {
            self.resync();
        }
    }

    fn resync(&mut self) {
        let period = self.ring.len();
        let n = self.count.min(period);
        let start = if self.count >= period { self.head } else { 0 };
        let mut m = Moments { shift: self.ring[(start + n - 1) % period], ..Moments::default() };
        for k in 0..n {
            let d = self.ring[(start + k) % period] - m.shift;
            m.sum += d;
            m.weighted += (k + 1) as f64 * d;
            m.squares += d * d;
        }
        self.now = m;
    }

    fn step(&mut self, x: f64, commit: bool, value: impl Fn(Moments, f64) -> f64) -> f64 {
        if x.is_nan() {
            return self.last;
        }
        let ready = self.count + 1 >= self.ring.len();
        let v = if ready { value(self.preview(x), self.ring.len() as f64) } else { NAN };
        if commit {
            self.last = v;
            self.push(x);
        }
        v
    }
}

macro_rules! moment_kernel {
    ($name:ident, $value:expr) => {
        #[derive(Clone, Debug)]
        pub struct $name(MomentWindow);

        impl $name {
            pub fn new(period: usize) -> $name {
                $name(MomentWindow::new(period))
            }
        }

        impl Kernel for $name {
            fn step(&mut self, x: f64, commit: bool) -> f64 {
                self.0.step(x, commit, $value)
            }
        }
    };
}

moment_kernel!(Wma, |m, n| m.shift + m.weighted / ((n * (n + 1.0)) / 2.0));

moment_kernel!(Stdev, |m, n| {
    let mean = m.sum / n;
    let variance = m.squares / n - mean * mean;
    if variance <= 1e-14 * m.shift * m.shift { 0.0 } else { variance.sqrt() }
});

moment_kernel!(Linreg, |m, n| {
    let sx = (n * (n - 1.0)) / 2.0;
    let sxx = ((n - 1.0) * n * (2.0 * n - 1.0)) / 6.0;
    let sxy = m.weighted - m.sum;
    let slope = if n == 1.0 { 0.0 } else { (n * sxy - sx * m.sum) / (n * sxx - sx * sx) };
    m.shift + (m.sum - slope * sx) / n + slope * (n - 1.0)
});

#[derive(Clone, Debug)]
pub struct Sma(Sum);

impl Sma {
    pub fn new(period: usize) -> Sma {
        Sma(Sum::new(period))
    }
}

impl Kernel for Sma {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        self.0.step(x, commit) / self.0.period() as f64
    }
}

/// An exponential average that starts from a plain one, as Pine's `ta.ema` and `ta.rma` do.
#[derive(Clone, Debug)]
pub struct Smooth {
    period: usize,
    alpha: f64,
    count: usize,
    seed: f64,
    prev: f64,
}

impl Smooth {
    fn new(period: usize, alpha: f64) -> Smooth {
        Smooth { period, alpha, count: 0, seed: 0.0, prev: NAN }
    }

    pub fn ema(period: usize) -> Smooth {
        Smooth::new(period, 2.0 / (period as f64 + 1.0))
    }

    pub fn rma(period: usize) -> Smooth {
        Smooth::new(period, 1.0 / period as f64)
    }
}

impl Kernel for Smooth {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        if x.is_nan() {
            return self.prev;
        }
        let n = self.count + 1;
        let v = match n.cmp(&self.period) {
            std::cmp::Ordering::Less => NAN,
            std::cmp::Ordering::Equal => (self.seed + x) / self.period as f64,
            std::cmp::Ordering::Greater => x * self.alpha + self.prev * (1.0 - self.alpha),
        };
        if commit {
            self.count = n;
            if n <= self.period {
                self.seed += x;
            }
            self.prev = v;
        }
        v
    }
}

#[derive(Clone, Debug)]
pub struct MeanDev {
    sum: Sum,
    window: Window,
}

impl MeanDev {
    pub fn new(period: usize) -> MeanDev {
        MeanDev { sum: Sum::new(period), window: Window::new(period) }
    }
}

impl Kernel for MeanDev {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let period = self.sum.period();
        let total = self.sum.step(x, commit);
        let mut v = NAN;
        if !total.is_nan() {
            let mean = total / period as f64;
            v = (x - mean).abs();
            for k in 0..period - 1 {
                v += (self.window.ago(k) - mean).abs();
            }
            v /= period as f64;
        }
        if commit {
            self.window.push(x);
        }
        v
    }
}

#[derive(Clone, Debug)]
pub struct Extremum {
    values: Extreme,
    last: f64,
}

impl Extremum {
    pub fn highest(period: usize) -> Extremum {
        Extremum { values: Extreme::new(period, Side::High), last: NAN }
    }

    pub fn lowest(period: usize) -> Extremum {
        Extremum { values: Extreme::new(period, Side::Low), last: NAN }
    }
}

impl Kernel for Extremum {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        if x.is_nan() {
            return self.last;
        }
        let v = if self.values.ready(x) { self.values.peek(x).0 } else { NAN };
        if commit {
            self.last = v;
            self.values.push(x);
        }
        v
    }
}

#[derive(Clone, Debug)]
pub struct BarsSinceExtreme {
    extreme: Extreme,
    bar_of: Box<[usize]>,
    bar: usize,
    values: usize,
    last: f64,
}

impl BarsSinceExtreme {
    pub fn new(period: usize, side: Side) -> BarsSinceExtreme {
        let bar_of = vec![0; period + 1].into();
        BarsSinceExtreme { extreme: Extreme::new(period, side), bar_of, bar: 0, values: 0, last: NAN }
    }
}

impl Kernel for BarsSinceExtreme {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        if x.is_nan() {
            let v = self.last + 1.0;
            if commit {
                self.last = v;
                self.bar += 1;
            }
            return v;
        }
        let v = if self.extreme.ready(x) {
            match self.extreme.peek(x).1 {
                0 => 0.0,
                age => (self.bar - self.bar_of[(self.values - age) % self.bar_of.len()]) as f64,
            }
        } else {
            NAN
        };
        if commit {
            self.extreme.push(x);
            self.bar_of[self.values % self.bar_of.len()] = self.bar;
            self.values += 1;
            self.bar += 1;
            self.last = v;
        }
        v
    }
}

#[derive(Clone, Debug)]
pub struct Lag {
    window: Window,
    bars: usize,
}

impl Lag {
    pub fn new(bars: usize) -> Lag {
        Lag { window: Window::new(bars.max(1)), bars }
    }
}

impl Kernel for Lag {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let v = match self.bars {
            0 => x,
            bars if self.window.len() >= bars => self.window.ago(bars - 1),
            _ => NAN,
        };
        if commit {
            self.window.push(x);
        }
        v
    }
}

#[derive(Clone, Debug)]
pub struct Alma {
    window: Window,
    weights: Box<[f64]>,
    norm: f64,
}

impl Alma {
    pub fn new(size: usize, offset: f64, sigma: f64) -> Alma {
        let m = offset * (size as f64 - 1.0);
        let s = size as f64 / sigma;
        let weights: Box<[f64]> = (0..size).map(|k| E.powf(-(k as f64 - m).powi(2) / (2.0 * s * s))).collect();
        Alma { window: Window::new(size), norm: weights.iter().sum(), weights }
    }
}

impl Kernel for Alma {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let v = if self.window.ready(x) {
            self.window.with(x).zip(&self.weights).map(|(v, w)| v * w).sum::<f64>() / self.norm
        } else {
            NAN
        };
        if commit {
            self.window.push(x);
        }
        v
    }
}

#[derive(Clone, Debug)]
pub struct Prev(f64);

impl Default for Prev {
    fn default() -> Prev {
        Prev(NAN)
    }
}

impl Kernel for Prev {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let v = self.0;
        if commit {
            self.0 = x;
        }
        v
    }
}

#[derive(Clone, Debug, Default)]
pub struct Cum(f64);

impl Kernel for Cum {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let v = self.0 + x;
        if commit {
            self.0 = v;
        }
        v
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Relation {
    Correlation,
    Beta,
}

/// How two series move together over a window.
#[derive(Clone, Debug)]
pub struct Pair {
    a: Window,
    b: Window,
    relation: Relation,
}

impl Pair {
    pub fn correlation(period: usize) -> Pair {
        Pair { a: Window::new(period), b: Window::new(period), relation: Relation::Correlation }
    }

    pub fn beta(period: usize) -> Pair {
        Pair { a: Window::new(period), b: Window::new(period), relation: Relation::Beta }
    }

    pub fn step(&mut self, x: f64, y: f64, commit: bool) -> f64 {
        let ready = self.a.ready(x) && self.b.ready(y);
        let v = if ready { self.relate(x, y) } else { NAN };
        if commit {
            self.a.push(x);
            self.b.push(y);
        }
        v
    }

    fn relate(&self, x: f64, y: f64) -> f64 {
        let n = self.a.ring.len() as f64;
        let ma = self.a.with(x).sum::<f64>() / n;
        let mb = self.b.with(y).sum::<f64>() / n;
        let (mut cov, mut va, mut vb) = (0.0, 0.0, 0.0);
        for (p, q) in self.a.with(x).zip(self.b.with(y)) {
            cov += (p - ma) * (q - mb);
            va += (p - ma) * (p - ma);
            vb += (q - mb) * (q - mb);
        }
        match self.relation {
            Relation::Correlation if va == 0.0 || vb == 0.0 => NAN,
            Relation::Correlation => cov / (va * vb).sqrt(),
            Relation::Beta if vb == 0.0 => NAN,
            Relation::Beta => cov / vb,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Cross {
    a: f64,
    b: f64,
}

impl Default for Cross {
    fn default() -> Cross {
        Cross { a: NAN, b: NAN }
    }
}

impl Cross {
    /// 1 when `a` rises over `b`, -1 when it falls under, else 0.
    pub fn step(&mut self, a: f64, b: f64, commit: bool) -> i8 {
        let crossed = if self.a <= self.b && a > b {
            1
        } else if self.a >= self.b && a < b {
            -1
        } else {
            0
        };
        if commit {
            *self = Cross { a, b };
        }
        crossed
    }
}

#[derive(Clone, Debug)]
pub struct Pivot {
    window: Window,
    right: usize,
    sign: f64,
}

impl Pivot {
    pub fn new(left: usize, right: usize, side: Side) -> Pivot {
        Pivot { window: Window::new(left + right + 1), right, sign: side.sign() }
    }
}

impl Kernel for Pivot {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        if !commit {
            return NAN;
        }
        self.window.push(x);
        if !self.window.is_full() {
            return NAN;
        }
        let center = self.sign * self.window.ago(self.right);
        let beyond = |k: usize| k == self.right || center > self.sign * self.window.ago(k);
        if (0..self.window.len()).all(beyond) { self.sign * center } else { NAN }
    }
}

/// Bill Williams' fractal as Pine's built-in finds it: a bar beyond the n bars after it and the n before those, where up
/// to four bars just before it may equal it.
#[derive(Clone, Debug)]
pub struct Fractal {
    window: Window,
    n: usize,
    sign: f64,
}

impl Fractal {
    pub fn new(n: usize, side: Side) -> Fractal {
        Fractal { window: Window::new(2 * n + 5), n, sign: side.sign() }
    }
}

impl Kernel for Fractal {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        if commit {
            self.window.push(x);
        }
        let Fractal { window, n, sign } = self;
        let n = *n;
        let count = window.len() + usize::from(!commit);
        if count < 2 * n + 1 {
            return NAN;
        }
        let at = |k: usize| {
            *sign
                * match k {
                    _ if commit => window.ago(k),
                    0 => x,
                    _ => window.ago(k - 1),
                }
        };
        let center = at(n);
        if !(0..n).all(|k| at(k) < center) {
            return NAN;
        }
        let found = (0..=4)
            .take_while(|equal| 2 * n + equal < count)
            .any(|equal| (1..=n + equal).all(|k| if k <= equal { at(n + k) <= center } else { at(n + k) < center }));
        if found { *sign * center } else { NAN }
    }
}

#[derive(Clone, Debug)]
pub struct TrueRange {
    prev_close: f64,
    strict: bool,
}

impl TrueRange {
    /// The first bar's range is its height.
    pub fn new() -> TrueRange {
        TrueRange { prev_close: NAN, strict: false }
    }

    /// The first bar has no range, as nothing closed before it.
    pub fn strict() -> TrueRange {
        TrueRange { prev_close: NAN, strict: true }
    }

    pub fn step(&mut self, c: &Bar, commit: bool) -> f64 {
        let height = c.high - c.low;
        let v = if !self.prev_close.is_nan() {
            larger(larger(height, (c.high - self.prev_close).abs()), (c.low - self.prev_close).abs())
        } else if self.strict {
            NAN
        } else {
            height
        };
        if commit {
            self.prev_close = c.close;
        }
        v
    }
}

impl Default for TrueRange {
    fn default() -> TrueRange {
        TrueRange::new()
    }
}

#[derive(Clone, Debug)]
pub struct Atr {
    range: TrueRange,
    average: Smooth,
}

impl Atr {
    pub fn new(period: usize) -> Atr {
        Atr { range: TrueRange::new(), average: Smooth::rma(period) }
    }

    pub fn step(&mut self, c: &Bar, commit: bool) -> f64 {
        let range = self.range.step(c, commit);
        self.average.step(range, commit)
    }
}

#[derive(Clone, Debug)]
pub struct Rsi {
    prev: f64,
    gain: Smooth,
    loss: Smooth,
}

impl Rsi {
    pub fn new(period: usize) -> Rsi {
        Rsi { prev: NAN, gain: Smooth::rma(period), loss: Smooth::rma(period) }
    }
}

impl Kernel for Rsi {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let d = x - self.prev;
        let g = self.gain.step(larger(d, 0.0), commit);
        let l = self.loss.step(larger(-d, 0.0), commit);
        if commit && !x.is_nan() {
            self.prev = x;
        }
        if g.is_nan() {
            NAN
        } else if l == 0.0 {
            if g == 0.0 { 50.0 } else { 100.0 }
        } else {
            100.0 - 100.0 / (1.0 + g / l)
        }
    }
}

#[derive(Clone, Debug)]
pub struct Stoch {
    highest: Extremum,
    lowest: Extremum,
}

impl Stoch {
    pub fn new(period: usize) -> Stoch {
        Stoch { highest: Extremum::highest(period), lowest: Extremum::lowest(period) }
    }

    pub fn step_bar(&mut self, close: f64, high: f64, low: f64, commit: bool) -> f64 {
        let h = self.highest.step(high, commit);
        let l = self.lowest.step(low, commit);
        if h.is_nan() || l.is_nan() {
            NAN
        } else if h == l {
            50.0
        } else {
            (100.0 * (close - l)) / (h - l)
        }
    }
}

impl Kernel for Stoch {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        self.step_bar(x, x, x, commit)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trend {
    Up,
    Down,
}

#[derive(Clone, Debug)]
pub struct SuperTrend {
    atr: Atr,
    mult: f64,
    upper: f64,
    lower: f64,
    trend: Trend,
    prev_close: f64,
}

impl SuperTrend {
    pub fn new(period: usize, mult: f64) -> SuperTrend {
        SuperTrend { atr: Atr::new(period), mult, upper: NAN, lower: NAN, trend: Trend::Up, prev_close: NAN }
    }

    /// The line and the trend it follows, once there are enough bars.
    pub fn step(&mut self, c: &Bar, commit: bool) -> Option<(f64, Trend)> {
        let a = self.atr.step(c, commit);
        let SuperTrend { mut upper, mut lower, mut trend, prev_close, .. } = *self;
        if !a.is_nan() {
            let mid = (c.high + c.low) / 2.0;
            let (above, below) = (mid + self.mult * a, mid - self.mult * a);
            let first = upper.is_nan();
            if first || above < upper || prev_close > upper {
                upper = above;
            }
            if first || below > lower || prev_close < lower {
                lower = below;
            }
            if trend == Trend::Down && c.close > upper {
                trend = Trend::Up;
            } else if trend == Trend::Up && c.close < lower {
                trend = Trend::Down;
            }
        }
        if commit {
            (self.upper, self.lower, self.trend, self.prev_close) = (upper, lower, trend, c.close);
        }
        (!a.is_nan()).then_some((if trend == Trend::Up { lower } else { upper }, trend))
    }
}

#[derive(Clone, Copy, Debug)]
struct Stop {
    long: bool,
    sar: f64,
    extreme: f64,
    speed: f64,
}

/// Wilder's Parabolic SAR, in TA-Lib's form: the SAR for a bar is clamped against the two prior bars' range before that
/// bar is tested for a reversal, the opening direction follows the first bar's dominant directional move, and the first
/// step clamps against that bar alone.
#[derive(Clone, Debug)]
pub struct Psar {
    start: f64,
    inc: f64,
    max: f64,
    bars: usize,
    stop: Stop,
    high: f64,
    low: f64,
}

impl Psar {
    pub fn new(start: f64, inc: f64, max: f64) -> Psar {
        let stop = Stop { long: true, sar: NAN, extreme: NAN, speed: 0.0 };
        Psar { start, inc, max, bars: 0, stop, high: NAN, low: NAN }
    }

    /// The stop, and whether it lies below the price.
    pub fn step(&mut self, c: &Bar, commit: bool) -> (f64, bool) {
        let mut s = self.stop;
        let mut v = NAN;
        if self.bars == 1 {
            let (up, down) = (c.high - self.high, self.low - c.low);
            let long = !(down > 0.0 && down > up);
            s = Stop {
                long,
                extreme: if long { c.high } else { c.low },
                sar: if long { self.low } else { self.high },
                speed: self.start,
            };
        }
        if self.bars >= 1 {
            let (h1, l1) = if self.bars == 1 { (c.high, c.low) } else { (self.high, self.low) };
            if s.long && c.low <= s.sar {
                v = larger(larger(s.extreme, h1), c.high);
                let sar = larger(larger(v + self.start * (c.low - v), h1), c.high);
                s = Stop { long: false, sar, extreme: c.low, speed: self.start };
            } else if !s.long && c.high >= s.sar {
                v = smaller(smaller(s.extreme, l1), c.low);
                let sar = smaller(smaller(v + self.start * (c.high - v), l1), c.low);
                s = Stop { long: true, sar, extreme: c.high, speed: self.start };
            } else {
                v = s.sar;
                let further = if s.long { c.high > s.extreme } else { c.low < s.extreme };
                if further {
                    s.extreme = if s.long { c.high } else { c.low };
                    s.speed = smaller(s.speed + self.inc, self.max);
                }
                let sar = v + s.speed * (s.extreme - v);
                s.sar = if s.long { smaller(smaller(sar, l1), c.low) } else { larger(larger(sar, h1), c.high) };
            }
        }
        if commit {
            (self.stop, self.high, self.low) = (s, c.high, c.low);
            self.bars += 1;
        }
        (v, s.long)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Directional {
    pub plus: f64,
    pub minus: f64,
    pub adx: f64,
}

#[derive(Clone, Debug)]
pub struct Dmi {
    prev_high: f64,
    prev_low: f64,
    range: TrueRange,
    ranges: Smooth,
    plus: Smooth,
    minus: Smooth,
    adx: Smooth,
}

impl Dmi {
    pub fn new(period: usize) -> Dmi {
        let average = Smooth::rma(period);
        Dmi {
            prev_high: NAN,
            prev_low: NAN,
            range: TrueRange::strict(),
            ranges: average.clone(),
            plus: average.clone(),
            minus: average.clone(),
            adx: average,
        }
    }

    pub fn step(&mut self, c: &Bar, commit: bool) -> Directional {
        let (mut up_move, mut down_move) = (NAN, NAN);
        if !self.prev_high.is_nan() {
            let (up, down) = (c.high - self.prev_high, self.prev_low - c.low);
            up_move = if up > down && up > 0.0 { up } else { 0.0 };
            down_move = if down > up && down > 0.0 { down } else { 0.0 };
        }
        let range = self.range.step(c, commit);
        let tr = self.ranges.step(range, commit);
        let share = |v: f64| if tr > 0.0 { (100.0 * v) / tr } else { NAN };
        let plus = share(self.plus.step(up_move, commit));
        let minus = share(self.minus.step(down_move, commit));
        let sum = plus + minus;
        let dx = (100.0 * (plus - minus).abs()) / if sum == 0.0 { 1.0 } else { sum };
        let adx = self.adx.step(dx, commit);
        if commit {
            (self.prev_high, self.prev_low) = (c.high, c.low);
        }
        Directional { plus, minus, adx }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PivotKind {
    Traditional,
    Fibonacci,
    Woodie,
    Classic,
    Dm,
    Camarilla,
}

#[derive(Clone, Copy, Debug)]
struct Period {
    open: f64,
    high: f64,
    low: f64,
    close: f64,
}

/// P, R1, S1, R2, S2 … R5, S5. NaN where a kind has no such level.
pub type Levels = [f64; 11];

impl PivotKind {
    pub const ALL: [PivotKind; 6] = [
        PivotKind::Traditional,
        PivotKind::Fibonacci,
        PivotKind::Woodie,
        PivotKind::Classic,
        PivotKind::Dm,
        PivotKind::Camarilla,
    ];

    /// From the period before, and the open of this one.
    fn levels(self, before: Period, open: f64) -> Levels {
        let Period { open: o, high: h, low: l, close: c } = before;
        let r = h - l;
        let p = (h + l + c) / 3.0;
        let mut out = [NAN; 11];
        let mut put = |p: f64, levels: &[f64]| {
            out[0] = p;
            out[1..=levels.len()].copy_from_slice(levels);
        };
        match self {
            PivotKind::Traditional => put(
                p,
                &[
                    2.0 * p - l,
                    2.0 * p - h,
                    p + r,
                    p - r,
                    2.0 * p + (h - 2.0 * l),
                    2.0 * p - (2.0 * h - l),
                    3.0 * p + (h - 3.0 * l),
                    3.0 * p - (3.0 * h - l),
                    4.0 * p + (h - 4.0 * l),
                    4.0 * p - (4.0 * h - l),
                ],
            ),
            PivotKind::Fibonacci => {
                put(p, &[p + 0.382 * r, p - 0.382 * r, p + 0.618 * r, p - 0.618 * r, p + r, p - r]);
            }
            PivotKind::Woodie => {
                let p = (h + l + 2.0 * open) / 4.0;
                let (r3, s3) = (h + 2.0 * (p - l), l - 2.0 * (h - p));
                put(p, &[2.0 * p - l, 2.0 * p - h, p + r, p - r, r3, s3, r3 + r, s3 - r]);
            }
            PivotKind::Classic => {
                let (two, three) = (2.0 * r, 3.0 * r);
                put(p, &[2.0 * p - l, 2.0 * p - h, p + r, p - r, p + two, p - two, p + three, p - three]);
            }
            PivotKind::Dm => {
                let x = if o == c {
                    h + l + 2.0 * c
                } else if c > o {
                    2.0 * h + l + c
                } else {
                    2.0 * l + h + c
                };
                put(x / 4.0, &[x / 2.0 - l, x / 2.0 - h]);
            }
            PivotKind::Camarilla => {
                let step = |part: f64| (1.1 * r) / part;
                let r5 = (h / l) * c;
                put(
                    p,
                    &[
                        c + step(12.0),
                        c - step(12.0),
                        c + step(6.0),
                        c - step(6.0),
                        c + step(4.0),
                        c - step(4.0),
                        c + step(2.0),
                        c - step(2.0),
                        r5,
                        c - (r5 - c),
                    ],
                );
            }
        }
        out
    }
}

/// Pivot levels of the period before the one a bar is in. The first period seen is left out, as its start may be missing.
#[derive(Clone, Debug)]
pub struct PeriodPivots {
    kind: PivotKind,
    key: Option<i64>,
    partial: bool,
    now: Period,
    before: Option<Period>,
    /// Whether the latest bar opened a period.
    pub opened: bool,
}

impl PeriodPivots {
    pub fn new(kind: PivotKind) -> PeriodPivots {
        let now = Period { open: NAN, high: f64::NEG_INFINITY, low: f64::INFINITY, close: NAN };
        PeriodPivots { kind, key: None, partial: true, now, before: None, opened: false }
    }

    /// `key` names the period the bar is in.
    pub fn step(&mut self, c: &Bar, key: i64, commit: bool) -> Option<Levels> {
        let (mut now, mut before, mut partial) = (self.now, self.before, self.partial);
        self.opened = self.key != Some(key);
        if self.key.is_none() {
            now.open = c.open;
        } else if self.opened {
            before = (!partial).then_some(now);
            partial = false;
            now = Period { open: c.open, high: f64::NEG_INFINITY, low: f64::INFINITY, close: NAN };
        }
        if commit {
            self.key = Some(key);
            self.partial = partial;
            self.before = before;
            self.now =
                Period { open: now.open, high: larger(now.high, c.high), low: smaller(now.low, c.low), close: c.close };
        }
        before.filter(|b| !b.close.is_nan()).map(|b| self.kind.levels(b, now.open))
    }
}

#[derive(Clone, Debug)]
pub struct Kama {
    before: Prev,
    noise: Sum,
    lag: Lag,
    prev: f64,
    fast: f64,
    slow: f64,
}

impl Kama {
    pub fn new(period: usize, fast: f64, slow: f64) -> Kama {
        Kama {
            before: Prev::default(),
            noise: Sum::new(period),
            lag: Lag::new(period),
            prev: NAN,
            fast: 2.0 / (fast + 1.0),
            slow: 2.0 / (slow + 1.0),
        }
    }
}

impl Kernel for Kama {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let before = self.before.step(x, commit);
        let noise = self.noise.step((x - before).abs(), commit);
        let then = self.lag.step(x, commit);
        let mut v = NAN;
        if !noise.is_nan() {
            let ratio = if noise == 0.0 { 0.0 } else { (x - then).abs() / noise };
            let speed = (ratio * (self.fast - self.slow) + self.slow).powi(2);
            let base = if self.prev.is_nan() { x } else { self.prev };
            v = base + speed * (x - base);
        }
        if commit {
            self.prev = v;
        }
        v
    }
}

#[derive(Clone, Debug)]
pub struct McGinley {
    seed: Smooth,
    period: f64,
    prev: f64,
}

impl McGinley {
    pub fn new(period: usize) -> McGinley {
        McGinley { seed: Smooth::ema(period), period: period as f64, prev: NAN }
    }
}

impl Kernel for McGinley {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let seed = self.seed.step(x, commit);
        let v = if self.prev.is_nan() {
            seed
        } else {
            self.prev + (x - self.prev) / (self.period * (x / self.prev).powi(4))
        };
        if commit {
            self.prev = v;
        }
        v
    }
}

#[derive(Clone, Debug)]
pub struct Hma {
    half: Wma,
    full: Wma,
    root: Wma,
}

impl Hma {
    pub fn new(period: usize) -> Hma {
        Hma { half: Wma::new((period / 2).max(1)), full: Wma::new(period), root: Wma::new(period.isqrt().max(1)) }
    }
}

impl Kernel for Hma {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let lead = 2.0 * self.half.step(x, commit) - self.full.step(x, commit);
        self.root.step(lead, commit)
    }
}

#[derive(Clone, Debug)]
pub struct Dema(Smooth, Smooth);

impl Dema {
    pub fn new(period: usize) -> Dema {
        Dema(Smooth::ema(period), Smooth::ema(period))
    }
}

impl Kernel for Dema {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let a = self.0.step(x, commit);
        2.0 * a - self.1.step(a, commit)
    }
}

#[derive(Clone, Debug)]
pub struct Tema(Smooth, Smooth, Smooth);

impl Tema {
    pub fn new(period: usize) -> Tema {
        Tema(Smooth::ema(period), Smooth::ema(period), Smooth::ema(period))
    }
}

impl Kernel for Tema {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let a = self.0.step(x, commit);
        let b = self.1.step(a, commit);
        3.0 * a - 3.0 * b + self.2.step(b, commit)
    }
}

#[derive(Clone, Debug)]
pub struct Zlema {
    lag: Lag,
    average: Smooth,
}

impl Zlema {
    pub fn new(period: usize) -> Zlema {
        Zlema { lag: Lag::new((period - 1) / 2), average: Smooth::ema(period) }
    }
}

impl Kernel for Zlema {
    fn step(&mut self, x: f64, commit: bool) -> f64 {
        let lead = 2.0 * x - self.lag.step(x, commit);
        self.average.step(lead, commit)
    }
}
