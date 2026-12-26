//! Lines at prices worth knowing: the previous day's close, and the highest and lowest in sight.

use crate::canvas::Canvas;
use crate::chart::Chart;
use crate::studies::crisp;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Time};
use tickr_base::session::Session;

/// The last close in regular hours before the newest bar's trading day.
pub fn previous_close(bars: &[Bar], day_of: impl Fn(Time) -> i64, sessions: &[Session]) -> Option<f64> {
    let today = day_of(bars.last()?.time);
    let before = bars.partition_point(|c| day_of(c.time) < today);
    let mut before = bars[..before].iter().rev();
    if sessions.is_empty() {
        return before.next().map(|c| c.close);
    }
    let is_regular = |c: &&Bar| {
        let after = sessions.partition_point(|s| s.open <= c.time);
        after == 0 || c.time < sessions[after - 1].close
    };
    before.find(is_regular).map(|c| c.close)
}

/// A line at a price, from a bar on or all the way across.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Mark {
    pub price: f64,
    pub from: Option<usize>,
    pub name: &'static str,
}

impl Chart {
    pub(crate) fn find_marks(&self, from: usize, to: usize) -> Vec<Mark> {
        let mut out = Vec::new();
        if self.look.previous_close && self.setup.interval_ms <= DAY {
            let close = previous_close(self.bars(), |time| self.setup.session(time), &self.sessions);
            out.extend(close.map(|price| Mark { price, from: None, name: "Prev close" }));
        }
        if self.look.high_low {
            let (mut high, mut low) = (from, from);
            for i in from + 1..=to {
                high = if self.bars[i].high > self.bars[high].high { i } else { high };
                low = if self.bars[i].low < self.bars[low].low { i } else { low };
            }
            out.push(Mark { price: self.bars[high].high, from: Some(high), name: "High" });
            out.push(Mark { price: self.bars[low].low, from: Some(low), name: "Low" });
        }
        out
    }

    pub(crate) fn draw_marks(&self, c: &mut Canvas) {
        if self.paper.marks.is_empty() {
            return;
        }
        (c.pen.stroke, c.pen.dash) = (self.theme.levels, [2.0, 3.0]);
        c.begin();
        for m in &self.paper.marks {
            let y = crisp(self.main.y(m.price));
            let left = m.from.map_or(0.0, |i| self.time.x(i as f64).max(0.0));
            c.move_to(left, y);
            c.line_to(self.paper.plot_w, y);
        }
        c.stroke();
        c.pen.dash = [0.0; 2];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: Time = 3_600_000;

    fn bar(hour: i64, close: f64) -> Bar {
        Bar { time: hour * HOUR, open: close, high: close, low: close, close, volume: 1.0, bought: f64::NAN }
    }

    fn session(day: i64) -> Session {
        let at = |hour: i64| (day * 24 + hour) * HOUR;
        Session { night_open: at(1), pre_open: at(9), open: at(14), close: at(20), post_close: at(24) }
    }

    #[test]
    fn finds_the_close_of_the_day_before() {
        let bars = [bar(15, 1.0), bar(19, 2.0), bar(21, 3.0), bar(34, 4.0), bar(39, 5.0)];
        let day = |time: Time| time / DAY;
        assert_eq!(previous_close(&bars, day, &[]), Some(3.0));
        assert_eq!(previous_close(&bars, day, &[session(0), session(1)]), Some(2.0));
        assert_eq!(previous_close(&bars[..2], day, &[]), None);
        assert_eq!(previous_close(&[], day, &[]), None);
    }
}
