//! Indicators worked out on bars longer than the chart's.

use crate::def::{Def, Lines, Needs, Profile, Setup, Shown, Study};
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Unit, Zone};

pub const TIMEFRAMES: [Interval; 10] = [
    Interval::new(5, Unit::Minute),
    Interval::new(15, Unit::Minute),
    Interval::new(30, Unit::Minute),
    Interval::new(1, Unit::Hour),
    Interval::new(2, Unit::Hour),
    Interval::new(4, Unit::Hour),
    Interval::new(12, Unit::Hour),
    Interval::new(1, Unit::Day),
    Interval::new(1, Unit::Week),
    Interval::new(1, Unit::Month),
];

pub fn is_supported(def: &Def) -> bool {
    let draws = ["patterns", "chartpatterns", "zigzag", "autofib"].contains(&def.id.as_str());
    let needs_other = matches!(def.needs, Needs::Derivative(_) | Needs::OtherSymbol);
    let is_script = def.source.is_some() || def.author.is_some() || def.id.starts_with("script:");
    !is_script && def.profile == Profile::No && !needs_other && !draws
}

/// Those a chart of this interval can show.
pub fn choices(chart_ms: Time) -> impl Iterator<Item = Interval> {
    TIMEFRAMES.into_iter().filter(move |t| t.ms() > chart_ms)
}

/// The indicator on bars of `interval`, whatever the chart's are.
pub fn on_timeframe(def: &Def, interval: Interval) -> Def {
    let (label, create) = (def.label.clone(), def.create.clone());
    Def {
        label: Arc::new(move |p, texts| format!("{} · {}", label(p, texts), interval.label())),
        alerts: Vec::new(),
        create: Arc::new(move |p, setup, texts| {
            let inner = create(p, &Setup { interval_ms: interval.ms(), ..setup.clone() }, texts);
            if interval.ms() <= setup.interval_ms {
                return inner;
            }
            let warm = setup.outside.history(interval);
            let (bar, lines, closed) = (None, Vec::new(), Shown::default());
            Box::new(Longer { inner, interval, zone: setup.zone, warm, bar, lines, closed })
        }),
        ..def.clone()
    }
}

struct Longer {
    inner: Box<dyn Study>,
    interval: Interval,
    zone: Zone,
    /// Longer bars from before the chart's first, until they are used.
    warm: Option<Arc<Vec<Bar>>>,
    /// The longer bar as far as it has formed, and the lines fed to its last part.
    bar: Option<Bar>,
    lines: Vec<Option<f64>>,
    /// What the last longer bar that closed came to.
    closed: Shown,
}

impl Longer {
    fn show(from: &Shown, out: &mut Shown) {
        out.values.extend_from_slice(&from.values);
        out.colors.extend_from_slice(&from.colors);
    }
}

impl Study for Longer {
    fn step(&mut self, c: &Bar, commit: bool, lines: Lines, out: &mut Shown) {
        let start = self.interval.start(c.time, self.zone);
        for h in self.warm.take().iter().flat_map(|w| w.iter()).filter(|h| lines.is_empty() && h.time < start) {
            self.closed.clear();
            self.inner.step(h, true, &[], &mut self.closed);
        }
        match &mut self.bar {
            Some(bar) if bar.time == start => {
                if commit {
                    bar.high = bar.high.max(c.high);
                    bar.low = bar.low.min(c.low);
                    bar.close = c.close;
                    bar.volume += c.volume;
                    bar.bought += c.bought;
                    self.lines = lines.to_vec();
                }
                Longer::show(&self.closed, out);
            }
            before => {
                if let Some(done) = before {
                    let mut shown = Shown::default();
                    self.inner.step(done, commit, &self.lines, &mut shown);
                    Longer::show(&shown, out);
                    if commit {
                        self.closed = shown;
                    }
                } else {
                    Longer::show(&self.closed, out);
                }
                if commit {
                    *before = Some(Bar { time: start, ..*c });
                    self.lines = lines.to_vec();
                }
            }
        }
    }
}
