use crate::Pos;
use crate::broker::Broker;
use crate::heap::{Array, Handle, Heap, Matrix, Object};
use crate::timeframe::{Timeframe, period};
use crate::value::Value;
use crate::zone::Zone;
use std::borrow::Cow;
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval;
use tickr_base::number::price_precision;
use tickr_study::color::Color;
use tickr_study::def::{Mark, Setup};

/// Why a script had to stop.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fail {
    pub message: Cow<'static, str>,
    /// Where, when it isn't the instruction at hand: a request runs the script elsewhere.
    pub pos: Option<Pos>,
}

pub type Made = Result<Value, Fail>;

pub fn fail<T>(message: impl Into<Cow<'static, str>>) -> Result<T, Fail> {
    Err(Fail { message: message.into(), pos: None })
}

pub const MAX_WORK: usize = 1_000_000;
pub const MAX_ARRAY: usize = 100_000;
pub const TOO_MUCH_WORK: &str = "The script did too much work on one bar (over 1,000,000 loop steps or array elements)";

/// The latest values of something, newest first.
#[derive(Clone, Debug)]
pub struct Ring {
    items: Vec<Value>,
    head: usize,
    size: usize,
}

impl Ring {
    pub fn new(size: usize) -> Ring {
        Ring { items: Vec::new(), head: 0, size: size.max(1) }
    }

    pub fn push(&mut self, v: Value) {
        if self.items.len() < self.size {
            self.items.push(v);
            return;
        }
        self.items[self.head] = v;
        self.head = if self.head + 1 == self.size { 0 } else { self.head + 1 };
    }

    /// 1 is the newest.
    #[inline]
    pub fn get(&self, back: usize) -> &Value {
        let count = self.items.len();
        if back == 0 || back > count {
            return &Value::Na;
        }
        let i = self.head + count - back;
        &self.items[if i >= count { i - count } else { i }]
    }

    pub fn items(&self) -> &[Value] {
        &self.items
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Source {
    Close,
    Open,
    High,
    Low,
    Hl2,
    Hlc3,
    Ohlc4,
    Hlcc4,
    Volume,
    Time,
    BarIndex,
}

impl Source {
    pub const ALL: [(Source, &'static str); 11] = [
        (Source::Close, "close"),
        (Source::Open, "open"),
        (Source::High, "high"),
        (Source::Low, "low"),
        (Source::Hl2, "hl2"),
        (Source::Hlc3, "hlc3"),
        (Source::Ohlc4, "ohlc4"),
        (Source::Hlcc4, "hlcc4"),
        (Source::Volume, "volume"),
        (Source::Time, "time"),
        (Source::BarIndex, "bar_index"),
    ];
    /// How many of them, from the first, an input can pick.
    pub const PRICES: usize = 8;

    pub fn named(name: &str) -> Option<Source> {
        Source::ALL.iter().find(|(_, n)| *n == name).map(|(s, _)| *s)
    }
}

/// What the calls that ask for other bars reach through.
pub trait Requests: Send {
    /// One expression at a longer interval or on another symbol, as of the bar at hand.
    fn read(&mut self, ask: &Ask, rt: &mut Runtime) -> Made;
    /// Every value of an expression at a shorter interval within the bar at hand.
    fn read_all(&mut self, ask: &Ask, rt: &mut Runtime) -> Result<Vec<Value>, Fail>;
    /// Which series of bars it needs from outside.
    fn keys(&self) -> Vec<String>;
}

#[derive(Clone, Debug)]
pub struct Ask {
    pub call: usize,
    /// Empty for the chart's own.
    pub symbol: String,
    /// Empty for the chart's own.
    pub timeframe: String,
    pub lookahead: bool,
    pub gaps: bool,
}

pub const LINES: usize = 0;
pub const LABELS: usize = 1;
pub const BOXES: usize = 2;
pub const TABLES: usize = 3;

pub struct Runtime {
    pub setup: Setup,
    pub zone: Zone,
    pub bar: Bar,
    pub commit: bool,
    /// Counts every run, tries included.
    pub turn: u64,
    pub bar_index: usize,
    pub is_new_bar: bool,
    pub work: usize,
    pub heap: Heap,
    /// The arrays behind `line.all` and the others.
    pub drawings: [Handle; 4],
    pub drawing_limits: [usize; 3],
    pub inputs: Vec<Value>,
    pub lines: Vec<Option<f64>>,
    pub values: Vec<f64>,
    pub colors: Vec<Option<Color>>,
    pub marks: Vec<Mark>,
    /// What each request came to on this bar.
    pub secured: Vec<Value>,
    pub requests: Option<Box<dyn Requests>>,
    pub broker: Option<Broker>,
    /// The symbol this run is for, when it isn't the chart's.
    pub symbol: String,
    pub own_timeframe: Option<Timeframe>,
    /// Runs over the smaller bars inside the chart's.
    pub within_bars: bool,
    pub mintick: f64,
    pub previous_time: Option<Time>,
    /// The chart's last bar.
    pub last_bar: Option<(usize, Time)>,
    pub histories: [Option<Ring>; Source::ALL.len()],
    committed_time: Option<Time>,
    last_tip: Option<usize>,
    seed: i64,
    committed_seed: i64,
}

impl Runtime {
    pub fn new(setup: Setup) -> Runtime {
        let mut heap = Heap::new();
        let drawings = [(); 4].map(|()| heap.add(Object::Array(Array::default())));
        let zone = Zone::named(match setup.zone {
            interval::Zone::Utc => "UTC",
            interval::Zone::NewYork => "America/New_York",
        });
        let nan = f64::NAN;
        let own_timeframe = Timeframe::read(&period(setup.interval_ms));
        Runtime {
            setup,
            own_timeframe,
            zone,
            bar: Bar { time: 0, open: nan, high: nan, low: nan, close: nan, volume: nan, bought: nan },
            commit: true,
            turn: 0,
            bar_index: 0,
            is_new_bar: true,
            work: 0,
            heap,
            drawings,
            drawing_limits: [50; 3],
            inputs: Vec::new(),
            lines: Vec::new(),
            values: Vec::new(),
            colors: Vec::new(),
            marks: Vec::new(),
            secured: Vec::new(),
            requests: None,
            broker: None,
            symbol: String::new(),
            within_bars: false,
            mintick: nan,
            previous_time: None,
            last_bar: None,
            histories: [const { None }; Source::ALL.len()],
            committed_time: None,
            last_tip: None,
            seed: 1,
            committed_seed: 1,
        }
    }

    pub fn begin(&mut self, c: &Bar, commit: bool) {
        self.heap.begin(commit);
        self.turn += 1;
        if self.mintick.is_nan() && c.close.is_finite() {
            self.mintick = 10_f64.powi(-(price_precision(c.close) as i32));
        }
        if self.committed_time != Some(c.time) {
            self.previous_time = self.committed_time;
        }
        if commit {
            self.committed_time = Some(c.time);
        }
        self.is_new_bar = commit || self.last_tip != Some(self.bar_index);
        if !commit {
            self.last_tip = Some(self.bar_index);
        }
        (self.bar, self.commit, self.work, self.seed) = (*c, commit, 0, self.committed_seed);
        self.values.fill(f64::NAN);
        self.colors.fill(None);
        self.secured.fill(Value::Na);
        self.marks.clear();
    }

    pub fn end(&mut self) {
        if !self.commit {
            return;
        }
        for (source, _) in Source::ALL {
            let v = self.source(source);
            if let Some(ring) = &mut self.histories[source as usize] {
                ring.push(Value::Number(v));
            }
        }
        self.committed_seed = self.seed;
        self.bar_index += 1;
    }

    pub fn source(&self, source: Source) -> f64 {
        let c = &self.bar;
        match source {
            Source::Close => c.close,
            Source::Open => c.open,
            Source::High => c.high,
            Source::Low => c.low,
            Source::Hl2 => (c.high + c.low) / 2.0,
            Source::Hlc3 => (c.high + c.low + c.close) / 3.0,
            Source::Ohlc4 => (c.open + c.high + c.low + c.close) / 4.0,
            Source::Hlcc4 => (c.high + c.low + 2.0 * c.close) / 4.0,
            Source::Volume => c.volume,
            Source::Time => c.time as f64,
            Source::BarIndex => self.bar_index as f64,
        }
    }

    /// Made-up numbers that come out the same on every run.
    pub fn random(&mut self, min: f64, max: f64) -> f64 {
        self.seed = self.seed * 16_807 % 2_147_483_647;
        min + (self.seed - 1) as f64 / 2_147_483_646.0 * (max - min)
    }

    /// Counts loop steps and array elements against what a bar may use.
    pub fn toil(&mut self, steps: usize) -> Result<(), Fail> {
        self.work += steps;
        if self.work > MAX_WORK { fail(TOO_MUCH_WORK) } else { Ok(()) }
    }

    /// Makes sure `extra` more elements fit where `size` are.
    pub fn room(&mut self, size: usize, extra: usize) -> Result<(), Fail> {
        if size.saturating_add(extra) > MAX_ARRAY {
            return fail("Arrays hold at most 100,000 elements");
        }
        self.toil(extra)
    }

    pub fn array(&mut self, items: Vec<Value>) -> Value {
        self.heap.add(Object::Array(Array::new(items))).into()
    }

    pub fn matrix(&mut self, rows: usize, columns: usize, items: Vec<Value>) -> Made {
        self.room(0, items.len())?;
        Ok(self.heap.add(Object::Matrix(Matrix { rows, columns, items })).into())
    }

    /// The smallest step of the price, or a tiny one before it is known.
    pub fn tick(&self) -> f64 {
        if self.mintick.is_finite() { self.mintick } else { 1e-8 }
    }
}
