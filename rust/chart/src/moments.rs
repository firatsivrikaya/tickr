//! What is worked out from where bars are in time.

use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Time};
use tickr_base::session::Session;
use tickr_market::phase::Extended;

/// The first bar at or after a moment. The number of bars when there is none.
pub fn first_at(bars: &[Bar], time: f64) -> usize {
    bars.partition_point(|c| (c.time as f64) < time)
}

/// Another symbol's closes at each of the chart's bars. NaN before its first.
pub fn align_closes(bars: &[Bar], other: &[Bar]) -> Vec<f64> {
    let mut next = 0;
    let close = |c: &Bar| {
        while other.get(next).is_some_and(|o| o.time <= c.time) {
            next += 1;
        }
        next.checked_sub(1).map_or(f64::NAN, |k| other[k].close)
    };
    bars.iter().map(close).collect()
}

/// Where a trade made at bar `i` or after it goes: on the next bar when only that is of the trade's day.
pub fn trade_bar(bars: &[Bar], i: i64, time: Time) -> i64 {
    let at = |i: i64| usize::try_from(i).ok().and_then(|i| bars.get(i));
    let is_same_day = |c: Option<&Bar>| c.is_some_and(|c| c.time.div_euclid(DAY) == time.div_euclid(DAY));
    if is_same_day(at(i + 1)) && !is_same_day(at(i)) { i + 1 } else { i }
}

/// Calls `paint` with every stretch of more than one bar outside regular hours.
pub fn extended_runs(
    bars: &[Bar],
    (from, to): (usize, usize),
    ms: Time,
    sessions: &[Session],
    mut paint: impl FnMut(usize, usize, Extended),
) {
    let mut k = sessions.partition_point(|s| s.close <= bars[from].time);
    let mut part_at = |t: Time| {
        while sessions.get(k).is_some_and(|s| s.close <= t) {
            k += 1;
        }
        let Some(s) = sessions.get(k) else {
            return Some(Extended::Post);
        };
        (t + ms <= s.open).then_some(match t {
            t if t >= s.pre_open => Extended::Pre,
            t if t >= s.night_open => Extended::Overnight,
            _ => Extended::Post,
        })
    };
    let mut run: Option<(usize, Extended)> = None;
    let parts = bars[from..=to].iter().map(|c| part_at(c.time)).chain([None]);
    for (i, part) in (from..).zip(parts) {
        if let Some((start, own)) = run.filter(|(_, own)| Some(*own) != part) {
            if i - start > 1 {
                paint(start, i - 1, own);
            }
            run = None;
        }
        run = run.or(part.map(|part| (i, part)));
    }
}

/// The average price since a bar, weighed by volume, kept up as bars come in.
#[derive(Clone, Debug)]
pub struct Vwap {
    pub start: usize,
    values: Vec<f64>,
    worth: f64,
    volume: f64,
    /// How many bars have closed, and when the last did.
    closed: usize,
    last: Time,
}

impl Vwap {
    pub fn new(start: usize) -> Vwap {
        Vwap { start, values: Vec::new(), worth: 0.0, volume: 0.0, closed: 0, last: 0 }
    }

    /// Whether what it has is still of these bars.
    pub fn is_of(&self, bars: &[Bar], start: usize) -> bool {
        let last = || bars.get(start + self.closed - 1).map(|c| c.time);
        start == self.start && (self.closed == 0 || last() == Some(self.last))
    }

    pub fn update(&mut self, bars: &[Bar]) {
        self.values.truncate(self.closed);
        for (i, c) in bars.iter().enumerate().skip(self.start + self.closed) {
            let typical = (c.high + c.low + c.close) / 3.0;
            let (worth, volume) = (self.worth + typical * c.volume, self.volume + c.volume);
            self.values.push(if volume > 0.0 { worth / volume } else { typical });
            if i + 1 < bars.len() {
                (self.worth, self.volume, self.last) = (worth, volume, c.time);
                self.closed += 1;
            }
        }
    }

    pub fn at(&self, i: usize) -> f64 {
        i.checked_sub(self.start).and_then(|k| self.values.get(k)).copied().unwrap_or(f64::NAN)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(time: Time, price: f64, volume: f64) -> Bar {
        Bar { time, open: price, high: price, low: price, close: price, volume, bought: f64::NAN }
    }

    #[test]
    fn a_vwap_takes_in_the_forming_bar_without_keeping_it() {
        let mut bars = vec![bar(0, 1.0, 5.0), bar(1, 10.0, 1.0), bar(2, 20.0, 1.0)];
        let mut vwap = Vwap::new(1);
        vwap.update(&bars);
        assert_eq!((vwap.at(0).is_nan(), vwap.at(1), vwap.at(2)), (true, 10.0, 15.0));
        bars[2] = bar(2, 40.0, 3.0);
        vwap.update(&bars);
        assert_eq!(vwap.at(2), 32.5);
        bars.push(bar(3, 32.5, 4.0));
        vwap.update(&bars);
        assert_eq!((vwap.at(2), vwap.at(3)), (32.5, 32.5));
        assert!(vwap.is_of(&bars, 1) && !vwap.is_of(&bars, 2) && !vwap.is_of(&bars[1..], 1));
    }

    #[test]
    fn a_trade_goes_on_the_bar_of_its_day() {
        let bars = [bar(0, 1.0, 1.0), bar(DAY + 9, 1.0, 1.0)];
        assert_eq!([trade_bar(&bars, 0, DAY + 5), trade_bar(&bars, 0, 5), trade_bar(&bars, 1, DAY + 10)], [1, 0, 1]);
    }

    #[test]
    fn closes_are_of_the_last_bar_there_was() {
        let bars = [bar(0, 1.0, 1.0), bar(10, 1.0, 1.0), bar(20, 1.0, 1.0)];
        let closes = align_closes(&bars, &[bar(5, 7.0, 1.0), bar(20, 8.0, 1.0)]);
        assert!(closes[0].is_nan());
        assert_eq!(closes[1..], [7.0, 8.0]);
    }
}
