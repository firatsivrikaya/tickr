//! Runs a script again over other bars, for `request.security` and `request.security_lower_tf`: the chart's own at a longer
//! or shorter interval, or another symbol's.

use crate::ast::Script;
use crate::compile::{Given, Program, build};
use crate::heap::{Array, Handle, Heap, Map, Matrix, Object, Record};
use crate::machine::{Instance, Stop};
use crate::runtime::{Ask, Fail, Made, Requests, Runtime};
use crate::timeframe::{Timeframe, Unit, period};
use crate::value::Value;
use std::collections::HashMap;
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, Time};
use tickr_study::def::Setup;

/// Brings a value over from another run, with everything it holds.
fn carry(v: &Value, from: &Heap, to: &mut Heap, seen: &mut HashMap<Handle, Handle>) -> Value {
    match v {
        Value::Tuple(items) => Value::tuple(items.iter().map(|v| carry(v, from, to, seen)).collect()),
        Value::Ref(h) => {
            if let Some(known) = seen.get(h) {
                return (*known).into();
            }
            let Some(object) = from.get(*h) else {
                return Value::Na;
            };
            // Its place is taken first, as what it holds may lead back to it.
            let place = to.add(Object::Array(Array::default()));
            seen.insert(*h, place);
            let all = |items: &[Value], to: &mut Heap, seen: &mut HashMap<Handle, Handle>| -> Vec<Value> {
                items.iter().map(|v| carry(v, from, to, seen)).collect()
            };
            let copy = match object {
                Object::Array(a) => Object::Array(Array::new(all(a.items(), to, seen))),
                Object::Matrix(m) => {
                    Object::Matrix(Matrix { rows: m.rows, columns: m.columns, items: all(&m.items, to, seen) })
                }
                Object::Record(r) => Object::Record(Record { kind: r.kind, fields: all(&r.fields, to, seen) }),
                Object::Map(m) => {
                    let mut copy = Map::default();
                    for (k, v) in m.iter() {
                        copy.put(carry(k, from, to, seen), carry(v, from, to, seen));
                    }
                    Object::Map(copy)
                }
                drawing => drawing.clone(),
            };
            if let Some(object) = to.get_mut(place) {
                *object = copy;
            }
            place.into()
        }
        other => other.clone(),
    }
}

/// The script over other bars.
struct Elsewhere {
    run: Instance,
}

impl Elsewhere {
    fn step(&mut self, c: &Bar, commit: bool, lines: &[Option<f64>], chart: &Runtime) -> Result<(), Fail> {
        self.run.rt.lines = lines.to_vec();
        self.run.rt.last_bar = chart.last_bar;
        let stopped = |stop: Stop| Fail { message: stop.message.into(), pos: Some(stop.pos) };
        self.run.step(c, commit, &[]).map_err(stopped)
    }

    fn give(&self, values: &[Value], call: usize, rt: &mut Runtime) -> Value {
        let v = values.get(call).unwrap_or(&Value::Na);
        carry(v, &self.run.rt.heap, &mut rt.heap, &mut HashMap::new())
    }

    fn secured(&self, call: usize, rt: &mut Runtime) -> Value {
        self.give(&self.run.rt.secured, call, rt)
    }

    /// Keeps what the last closed bar came to.
    fn confirm(&mut self) {
        self.run.held = self.run.rt.secured.clone();
    }
}

fn bar_end(frame: Timeframe, t: Time) -> Time {
    if frame.unit == Unit::Months {
        let date = Date::of(t);
        return Date { month: date.month + frame.count, day: 1, ..date }.start();
    }
    if frame.ms() >= DAY { t.div_euclid(DAY) * DAY + frame.ms() } else { t + frame.ms() }
}

/// The chart's bars joined into longer ones. As on TradingView's history, a value shows once its bar has closed;
/// lookahead shows the bar as it forms.
struct Longer {
    away: Elsewhere,
    frame: Timeframe,
    bucket: i64,
    forming: Option<Bar>,
    forming_lines: Vec<Option<f64>>,
    next: Option<Bar>,
    closing: bool,
    confirmed_on: Option<Time>,
    turn: u64,
}

impl Longer {
    fn read(&mut self, ask: &Ask, rt: &mut Runtime) -> Made {
        let bar = rt.bar;
        if self.turn != rt.turn {
            self.turn = rt.turn;
            let bucket = self.frame.bucket(bar.time, &rt.setup);
            if let Some(done) = self.forming.filter(|_| bucket != self.bucket) {
                let lines = std::mem::take(&mut self.forming_lines);
                self.away.step(&done, true, &lines, rt)?;
                self.away.confirm();
                self.forming = None;
                if !self.frame.is_intraday() {
                    self.confirmed_on = Some(bar.time);
                }
            }
            let start = if self.frame.is_intraday() { bucket * self.frame.ms() } else { bar.time };
            let next = self.forming.map_or(Bar { time: start, ..bar }, |f| Bar {
                high: f.high.max(bar.high),
                low: f.low.min(bar.low),
                close: bar.close,
                volume: f.volume + bar.volume,
                ..f
            });
            if rt.commit {
                self.forming = Some(next);
                self.forming_lines.clone_from(&rt.lines);
                self.bucket = bucket;
            }
            self.next = Some(next);
            let end = (bucket + 1) * self.frame.ms();
            self.closing = self.frame.is_intraday() && bar.time + rt.setup.interval_ms >= end;
        }
        if !ask.lookahead && !self.closing {
            let old = ask.gaps && self.confirmed_on != Some(bar.time);
            return Ok(if old { Value::Na } else { self.away.give(&self.away.run.held, ask.call, rt) });
        }
        if let Some(next) = self.next.take() {
            let lines = rt.lines.clone();
            self.away.step(&next, false, &lines, rt)?;
        }
        Ok(self.away.secured(ask.call, rt))
    }
}

/// The bars of a shorter interval inside each of the chart's.
struct Shorter {
    away: Elsewhere,
    chart: Timeframe,
    key: String,
    done: usize,
    bucket: Option<i64>,
    /// What each request came to on the bars that have closed, and with the one still forming.
    closed: Vec<Vec<Value>>,
    shown: Vec<Vec<Value>>,
    turn: u64,
}

impl Shorter {
    fn read(&mut self, ask: &Ask, rt: &mut Runtime) -> Result<Vec<Value>, Fail> {
        if self.turn != rt.turn {
            self.turn = rt.turn;
            let lines = nothing_fed(rt);
            let bars = rt.setup.outside.series(&self.key).unwrap_or_default();
            let bucket = self.chart.bucket(rt.bar.time, &rt.setup);
            if self.bucket != Some(bucket) {
                self.bucket = Some(bucket);
                self.closed = vec![Vec::new(); self.away.run.program.securities];
            }
            let of = |k: usize| bars.get(k).map(|c| self.chart.bucket(c.time, &rt.setup));
            while of(self.done).is_some_and(|b| b < bucket) {
                self.done += 1;
            }
            while of(self.done) == Some(bucket) && (rt.commit || self.done + 1 < bars.len()) {
                self.away.step(&bars[self.done], true, &lines, rt)?;
                take(&self.away, &mut self.closed);
                self.done += 1;
            }
            self.away.run.held = self.closed.concat();
            self.shown.clone_from(&self.closed);
            if of(self.done) == Some(bucket) {
                self.away.step(&bars[self.done], false, &lines, rt)?;
                take(&self.away, &mut self.shown);
            }
        }
        let count = self.shown.get(ask.call).map_or(0, Vec::len);
        Ok((0..count).map(|k| self.away.give(&self.shown[ask.call], k, rt)).collect())
    }
}

fn take(away: &Elsewhere, into: &mut [Vec<Value>]) {
    into.iter_mut().zip(&away.run.rt.secured).for_each(|(list, v)| list.push(v.clone()));
}

/// Lines fed from the chart's other indicators say nothing about other bars.
fn nothing_fed(rt: &Runtime) -> Vec<Option<f64>> {
    rt.lines.iter().map(|v| v.map(|_| f64::NAN)).collect()
}

struct Other {
    away: Elsewhere,
    chart: Timeframe,
    frame: Timeframe,
    key: String,
    done: usize,
    fresh: bool,
    open: Option<Bar>,
    closing: bool,
    previewed: bool,
    turn: u64,
}

impl Other {
    fn read(&mut self, ask: &Ask, rt: &mut Runtime) -> Made {
        let lines = nothing_fed(rt);
        let t = rt.bar.time;
        if self.turn != rt.turn {
            self.turn = rt.turn;
            let bars = rt.setup.outside.series(&self.key).unwrap_or_default();
            let closes = bar_end(self.chart, t);
            self.fresh = false;
            while let Some(c) = bars.get(self.done) {
                let end = bar_end(self.frame, c.time);
                if !(end <= t || (rt.commit && end <= closes)) {
                    break;
                }
                self.away.step(c, true, &lines, rt)?;
                self.done += 1;
                self.fresh = true;
            }
            if self.fresh {
                self.away.confirm();
            }
            self.open = bars.get(self.done).filter(|c| c.time <= t).copied();
            self.closing = self.open.is_some_and(|c| bar_end(self.frame, c.time) <= closes);
            self.previewed = false;
        }
        if let Some(open) = self.open.filter(|_| ask.lookahead || self.closing) {
            if !std::mem::replace(&mut self.previewed, true) {
                self.away.step(&open, false, &lines, rt)?;
            }
            return Ok(self.away.secured(ask.call, rt));
        }
        let old = ask.gaps && !self.fresh;
        Ok(if old { Value::Na } else { self.away.give(&self.away.run.held, ask.call, rt) })
    }
}

/// Everything a script has asked for beyond the chart's own bars.
pub struct Asked {
    script: Arc<Script>,
    given: Given,
    setup: Setup,
    program: Option<Arc<Program>>,
    longer: HashMap<String, Option<Longer>>,
    shorter: HashMap<String, Option<Shorter>>,
    others: HashMap<String, Option<Other>>,
}

fn key_of(ask: &Ask) -> String {
    if ask.symbol.is_empty() { ask.timeframe.clone() } else { format!("{}|{}", ask.symbol, ask.timeframe) }
}

impl Asked {
    pub fn new(script: Arc<Script>, given: Given, setup: Setup) -> Asked {
        let given = Given { secured_only: true, ..given };
        let (longer, shorter, others) = (HashMap::new(), HashMap::new(), HashMap::new());
        Asked { script, given, setup, program: None, longer, shorter, others }
    }

    fn elsewhere(&mut self, frame: Timeframe, symbol: &str) -> Elsewhere {
        let program = self.program.get_or_insert_with(|| Arc::new(build(&self.script, Some(&self.given)))).clone();
        let mut rt = Runtime::new(Setup { interval_ms: frame.ms(), ..self.setup.clone() });
        rt.symbol = symbol.to_string();
        Elsewhere { run: Instance::new(program, rt, self.given.inputs.clone(), None) }
    }

    fn chart(&self) -> Option<Timeframe> {
        Timeframe::read(&period(self.setup.interval_ms))
    }

    /// The series of bars it needs from outside.
    pub fn keys(&self) -> Vec<String> {
        let shorter = self.shorter.iter().filter(|(_, v)| v.is_some()).map(|(k, _)| k);
        let mut keys: Vec<String> =
            shorter.chain(self.others.iter().filter(|(_, v)| v.is_some()).map(|(k, _)| k)).cloned().collect();
        keys.sort();
        keys
    }

    fn read_longer(&mut self, ask: &Ask, rt: &mut Runtime) -> Made {
        if !self.longer.contains_key(&ask.timeframe) {
            let frame = Timeframe::read(&ask.timeframe).filter(|f| f.ms() > self.setup.interval_ms);
            let made = frame.map(|frame| Longer {
                away: self.elsewhere(frame, ""),
                frame,
                bucket: 0,
                forming: None,
                forming_lines: Vec::new(),
                next: None,
                closing: false,
                confirmed_on: None,
                turn: 0,
            });
            self.longer.insert(ask.timeframe.clone(), made);
        }
        match self.longer.get_mut(&ask.timeframe) {
            Some(Some(longer)) => longer.read(ask, rt),
            _ => Ok(Value::Na),
        }
    }
}

impl Requests for Asked {
    fn read(&mut self, ask: &Ask, rt: &mut Runtime) -> Made {
        if ask.symbol.is_empty() {
            return self.read_longer(ask, rt);
        }
        let key = key_of(ask);
        if !self.others.contains_key(&key) {
            let chart = self.chart();
            let frame = if ask.timeframe.is_empty() { chart } else { Timeframe::read(&ask.timeframe) };
            let made = frame.zip(chart).map(|(frame, chart)| Other {
                away: self.elsewhere(frame, &ask.symbol),
                chart,
                frame,
                key: key.clone(),
                done: 0,
                fresh: false,
                open: None,
                closing: false,
                previewed: false,
                turn: 0,
            });
            self.others.insert(key.clone(), made);
        }
        match self.others.get_mut(&key) {
            Some(Some(other)) => other.read(ask, rt),
            _ => Ok(Value::Na),
        }
    }

    fn read_all(&mut self, ask: &Ask, rt: &mut Runtime) -> Result<Vec<Value>, Fail> {
        let key = key_of(ask);
        if !self.shorter.contains_key(&key) {
            let frame = Timeframe::read(&ask.timeframe).filter(|f| f.ms() < self.setup.interval_ms);
            let made = frame.zip(self.chart()).map(|(frame, chart)| {
                let mut away = self.elsewhere(frame, &ask.symbol);
                away.run.rt.within_bars = true;
                let (closed, shown) = (Vec::new(), Vec::new());
                Shorter { away, chart, key: key.clone(), done: 0, bucket: None, closed, shown, turn: 0 }
            });
            self.shorter.insert(key.clone(), made);
        }
        match self.shorter.get_mut(&key) {
            Some(Some(shorter)) => shorter.read(ask, rt),
            _ => Ok(Vec::new()),
        }
    }

    fn keys(&self) -> Vec<String> {
        Asked::keys(self)
    }
}

/// The smaller bars inside each of the chart's, for filling a strategy's orders in the order prices were met.
#[derive(Default)]
pub struct Magnifier {
    at: usize,
}

pub const MAGNIFIER: &str = "magnifier";

impl Magnifier {
    pub fn within(&mut self, t: Time, setup: &Setup) -> Vec<Bar> {
        let bars = setup.outside.series(MAGNIFIER).unwrap_or_default();
        let Some(chart) = Timeframe::read(&period(setup.interval_ms)) else {
            return Vec::new();
        };
        if bars.first().is_none_or(|first| first.time > t) {
            return Vec::new();
        }
        let count =
            |from: usize, until: Time| bars[from.min(bars.len())..].iter().take_while(|c| c.time < until).count();
        let start = self.at + count(self.at, t);
        self.at = start + count(start, bar_end(chart, t));
        bars[start..self.at].to_vec()
    }
}
