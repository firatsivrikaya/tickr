use crate::color::Color;
use crate::def::{Def, Input, InputKind, Line, Lines, Params, Profile, Ray, Shown, Study};
use crate::kernels::{Kernel, Sma, Smooth, Stdev, Sum, Wma};
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::number::number_text;

const NAN: f64 = f64::NAN;

pub fn text(v: f64) -> String {
    number_text(v)
}

/// `SMA 9`, `MACD 12 26 9`.
pub fn titled(name: &'static str, keys: &'static [&'static str]) -> impl Fn(&Params) -> String + Send + Sync {
    move |p| keys.iter().fold(name.to_string(), |out, key| format!("{out} {}", text(p.n(key))))
}

pub fn number(key: &str, label: &str, value: f64) -> Input {
    stepped(key, label, value, 1.0)
}

pub fn stepped(key: &str, label: &str, value: f64, step: f64) -> Input {
    least(key, label, value, step, step)
}

pub fn least(key: &str, label: &str, value: f64, step: f64, min: f64) -> Input {
    Input { min: Some(min), step: Some(step), ..Input::new(key, label, value, InputKind::Number) }
}

pub fn length(value: f64) -> Input {
    length_named(value, "Length")
}

pub fn length_named(value: f64, label: &str) -> Input {
    Input { max: Some(1000.0), ..number("length", label, value) }
}

pub fn toggle(key: &str, label: &str, on: bool) -> Input {
    let ends = Input::new(key, label, if on { 1.0 } else { 0.0 }, InputKind::Toggle);
    Input { min: Some(0.0), max: Some(1.0), step: Some(1.0), ..ends }
}

pub fn choice(key: &str, label: &str, value: usize, options: &[&str]) -> Input {
    let options = options.iter().map(ToString::to_string).collect();
    Input::new(key, label, value as f64, InputKind::Choice(options))
}

pub fn hl2(c: &Bar) -> f64 {
    (c.high + c.low) / 2.0
}

pub fn hlc3(c: &Bar) -> f64 {
    (c.high + c.low + c.close) / 3.0
}

pub const SOURCES: [&str; 8] = ["Close", "Open", "High", "Low", "HL2", "HLC3", "OHLC4", "HLCC4"];

fn price_at(source: usize, c: &Bar) -> Option<f64> {
    Some(match source {
        0 => c.close,
        1 => c.open,
        2 => c.high,
        3 => c.low,
        4 => hl2(c),
        5 => hlc3(c),
        6 => (c.open + c.high + c.low + c.close) / 4.0,
        7 => (c.high + c.low + 2.0 * c.close) / 4.0,
        _ => return None,
    })
}

pub const AVERAGES: [&str; 5] = ["SMA", "EMA", "SMMA (RMA)", "WMA", "VWMA"];
const SMOOTHINGS: [&str; 7] = ["None", "SMA", "SMA + Bollinger Bands", "EMA", "SMMA (RMA)", "WMA", "VWMA"];
const WITH_BANDS: usize = 2;

/// An average whose kind a person picks.
pub enum Average {
    Plain(Box<dyn Kernel + Send>),
    ByVolume(Sum, Sum),
}

impl Average {
    /// By its place in `AVERAGES`.
    pub fn new(kind: usize, length: usize) -> Average {
        match kind {
            1 => Average::Plain(Box::new(Smooth::ema(length))),
            2 => Average::Plain(Box::new(Smooth::rma(length))),
            3 => Average::Plain(Box::new(Wma::new(length))),
            4 => Average::ByVolume(Sum::new(length), Sum::new(length)),
            _ => Average::Plain(Box::new(Sma::new(length))),
        }
    }

    fn smoothing(kind: usize, length: usize) -> Average {
        Average::new(if kind <= WITH_BANDS { 0 } else { kind - 2 }, length)
    }

    pub fn step(&mut self, x: f64, volume: f64, commit: bool) -> f64 {
        match self {
            Average::Plain(k) => k.step(x, commit),
            Average::ByVolume(total, volumes) => total.step(x * volume, commit) / volumes.step(volume, commit),
        }
    }
}

/// Reads another price than the close, and draws an average over what the study shows.
struct Common {
    inner: Box<dyn Study>,
    source: Option<usize>,
    average: Option<Average>,
    deviation: Option<Stdev>,
    mult: f64,
}

impl Study for Common {
    fn step(&mut self, c: &Bar, commit: bool, lines: Lines, out: &mut Shown) {
        let fed = lines.first().copied().flatten();
        match fed.or_else(|| self.source.and_then(|s| price_at(s, c))) {
            Some(close) => self.inner.step(&Bar { close, ..*c }, commit, &[], out),
            None => self.inner.step(c, commit, &[], out),
        }
        let Some(average) = &mut self.average else {
            return;
        };
        let v = out.values.first().copied().unwrap_or(NAN);
        let m = average.step(v, c.volume, commit);
        out.put(&[m]);
        if let Some(deviation) = &mut self.deviation {
            let d = self.mult * deviation.step(v, commit);
            out.put(&[m + d, m - d]);
        }
    }

    fn rays(&self) -> Vec<Ray> {
        self.inner.rays()
    }

    fn drawings(&self) -> Option<Arc<crate::def::Drawings>> {
        self.inner.drawings()
    }

    fn asks(&self) -> Vec<String> {
        self.inner.asks()
    }
}

/// Adds the inputs most indicators share: what they read, how they are smoothed and how far they are moved.
pub fn with_common_inputs(def: Def) -> Def {
    let plots = !(def.lines)(&def.defaults()).is_empty() && def.profile == Profile::No;
    let movable = plots && !def.inputs.iter().any(|i| i.key == "shift");
    if def.price_source.is_none() && def.smoothing.is_none() && !plots {
        return def;
    }
    let mut out = def.clone();
    if let Some(source) = def.price_source {
        out.inputs.push(Input { source: true, ..choice("source", "Source", source, &SOURCES) });
    }
    if let Some(first) = def.smoothing {
        out.inputs.push(choice("maType", "Smoothing", first, &SMOOTHINGS));
        out.inputs.push(Input { key: "maLength".into(), ..length_named(14.0, "Smoothing length") });
        out.inputs.push(stepped("maMult", "Smoothing BB StdDev", 2.0, 0.1));
    }
    if movable {
        let ends = Input::new("shift", "Offset", 0.0, InputKind::Number);
        out.inputs.push(Input { min: Some(-500.0), max: Some(500.0), step: Some(1.0), ..ends });
    }
    let Def { price_source, smoothing, label, lines, create, .. } = def;
    out.label = Arc::new(move |p, texts| {
        let title = label(p, texts);
        match price_source {
            Some(own) if p.choice("source") != own => {
                format!("{title} {}", SOURCES.get(p.choice("source")).copied().unwrap_or(""))
            }
            _ => title,
        }
    });
    out.lines = Arc::new(move |p| {
        let mut shown = lines(p);
        if smoothing.is_some() && p.on("maType") {
            shown.push(Line::new("Smoothing", Color::rgb(0xfdd835)));
            if p.choice("maType") == WITH_BANDS {
                shown.push(Line::new("Upper band", crate::color::PINE_GREEN));
                shown.push(Line::new("Lower band", crate::color::PINE_GREEN));
            }
        }
        if movable && p.on("shift") {
            shown.iter_mut().for_each(|line| line.offset += p.n("shift") as i32);
        }
        shown
    });
    if price_source.is_none() && smoothing.is_none() {
        return out;
    }
    out.create = Arc::new(move |p, setup, texts| {
        let inner = create(p, setup, texts);
        let kind = if smoothing.is_some() { p.choice("maType") } else { 0 };
        let smooth = kind != 0;
        if price_source.is_none() && !smooth {
            return inner;
        }
        let length = p.len("maLength");
        Box::new(Common {
            inner,
            source: price_source.map(|_| p.choice("source")).filter(|s| *s != 0),
            average: smooth.then(|| Average::smoothing(kind, length)),
            deviation: (kind == WITH_BANDS).then(|| Stdev::new(length)),
            mult: p.n("maMult"),
        })
    });
    out
}
