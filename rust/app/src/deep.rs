//! Runs a strategy over any stretch of a symbol's history, apart from the chart.

use crate::pane::asked_for;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_client::charts::{ChartOf, Charts, Limits, Reach, load_range};
use tickr_client::markets::Markets;
use tickr_feed::time::now;
use tickr_feed::{FeedError, Unwanted, lock};
use tickr_study::def::{Def, Outside, Params, Setup, Texts};
use tickr_study::report::Report;
use tickr_study::runner::Runner;

const MOST_BARS: usize = 2_000_000;
const HALF_HOUR: Time = 1_800_000;
const TELL_EVERY: Duration = Duration::from_millis(100);

/// What is run, and on what.
pub struct Backtest {
    pub markets: Arc<Markets>,
    pub charts: Arc<Charts>,
    pub def: Def,
    pub params: Params,
    pub texts: Texts,
    pub setup: Setup,
    pub of: ChartOf,
    pub range: (Time, Time),
    pub unwanted: Unwanted,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Stage {
    Loading,
    Busy,
    Running,
}

pub struct Done {
    pub report: Arc<Report>,
    pub bars: usize,
    pub from: Time,
    pub to: Time,
}

/// The bars a script asks for beside its own.
#[derive(Default)]
struct Inside(Mutex<HashMap<String, Arc<Vec<Bar>>>>);

impl Outside for Inside {
    fn series(&self, key: &str) -> Option<Arc<Vec<Bar>>> {
        lock(&self.0).get(key).cloned()
    }
}

/// Fewer points of a long equity line: the lowest, the highest and the last of every half hour.
fn thinned(points: &[(Time, f64)]) -> Vec<(Time, f64)> {
    let mut out = Vec::new();
    for bucket in points.chunk_by(|a, b| a.0.div_euclid(HALF_HOUR) == b.0.div_euclid(HALF_HOUR)) {
        let (mut low, mut high) = (0, 0);
        for (k, p) in bucket.iter().enumerate() {
            low = if p.1 < bucket[low].1 { k } else { low };
            high = if p.1 > bucket[high].1 { k } else { high };
        }
        let mut kept = [low, high, bucket.len() - 1].to_vec();
        kept.sort_unstable();
        kept.dedup();
        out.extend(kept.into_iter().map(|k| bucket[k]));
    }
    out
}

impl Backtest {
    pub fn run(self, tell: &(dyn Fn(Stage, f64) + Sync)) -> Result<Done, String> {
        let words = |e: FeedError| e.message;
        let (from, to) = (self.range.0, self.range.1.min(now()));
        let inside = Arc::new(Inside::default());
        let share = Mutex::new(0.0);
        let hear = |reach| match reach {
            Reach::Share(done) => {
                *lock(&share) = done;
                tell(Stage::Loading, done);
            }
            Reach::Busy => tell(Stage::Busy, *lock(&share)),
        };
        let load = |of: &ChartOf, from: Time, most: usize| {
            let limits = Limits { most: Some(most), unwanted: self.unwanted.clone() };
            load_range(&*self.markets, of, (from, to), &limits, &hear)
        };
        let bars = load(&self.of, from, MOST_BARS).map_err(words)?;
        let (Some(first), Some(last)) = (bars.first().copied(), bars.last().copied()) else {
            return Err("There are no bars in this range.".to_string());
        };
        let setup = Setup { outside: inside.clone(), ..self.setup.clone() };
        loop {
            let mut runner = Runner::new(self.def.clone(), self.params.clone(), setup.clone(), self.texts.clone());
            tell(Stage::Running, 0.0);
            runner.begin(&bars, 0);
            while !runner.advance(&bars, Some(Instant::now() + TELL_EVERY)) {
                if self.unwanted.is_given_up() {
                    return Err("Stopped.".to_string());
                }
                tell(Stage::Running, runner.reached() as f64 / bars.len() as f64);
            }
            if last.time + setup.interval_ms <= now() {
                runner.commit(&last);
            }
            if let Some(e) = runner.problem() {
                return Err(format!("Line {}: {}", e.line, e.message));
            }
            let missing: Vec<String> = {
                let known = lock(&inside.0);
                runner.asks().into_iter().filter(|key| !known.contains_key(key)).collect()
            };
            if missing.is_empty() {
                let report = runner.showing.report.clone().ok_or("This script isn’t a strategy.")?;
                let report = Arc::new(Report { equity: thinned(&report.equity), ..(*report).clone() });
                return Ok(Done { report, bars: bars.len(), from: first.time, to: last.time });
            }
            for key in missing {
                let asked = asked_for(&self.markets, &self.charts, &key, &self.of);
                let found = match asked {
                    Some(a) => load(&a.of, from - a.warm_up, a.most).map_err(words)?,
                    None => Vec::new(),
                };
                lock(&inside.0).insert(key, Arc::new(found));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_equity_line_keeps_its_turns() {
        const MINUTE: Time = 60_000;
        let values = [5.0, 1.0, 9.0, 4.0];
        let mut points: Vec<(Time, f64)> = values.iter().zip(0..).map(|(v, k)| (k * MINUTE, *v)).collect();
        points.push((31 * MINUTE, 7.0));
        let kept: Vec<f64> = thinned(&points).iter().map(|p| p.1).collect();
        assert_eq!(kept, [1.0, 9.0, 4.0, 7.0]);
    }
}
