use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_base::session::Session;

pub fn is_intraday(interval: Interval) -> bool {
    interval.unit < Unit::Day
}

/// Joins bars that `bucket` puts at the same time, leaving out those it puts nowhere.
pub fn group(bars: &[Bar], bucket: impl Fn(Time) -> Option<Time>) -> Vec<Bar> {
    let mut out: Vec<Bar> = Vec::new();
    for c in bars {
        let Some(time) = bucket(c.time) else {
            continue;
        };
        match out.last_mut() {
            Some(bar) if bar.time == time => {
                bar.high = bar.high.max(c.high);
                bar.low = bar.low.min(c.low);
                bar.close = c.close;
                bar.volume += c.volume;
                bar.bought += c.bought;
            }
            _ => out.push(Bar { time, ..*c }),
        }
    }
    out
}

pub fn resample(bars: &[Bar], interval: Interval, zone: Zone) -> Vec<Bar> {
    group(bars, |t| Some(interval.start(t, zone)))
}

/// When the bar of a session that holds `t` began. None outside the sessions.
pub fn session_bucket(t: Time, ms: Time, sessions: &[Session]) -> Option<Time> {
    let s = sessions.get(sessions.partition_point(|s| s.close <= t)).filter(|s| t >= s.open)?;
    Some(s.open + (t - s.open).div_euclid(ms) * ms)
}

pub fn resample_regular(bars: &[Bar], ms: Time, sessions: &[Session]) -> Vec<Bar> {
    group(bars, |t| session_bucket(t, ms, sessions))
}

/// The largest of a provider's intervals that lines up with a session's open and close, given from the day's start.
pub fn regular_base(interval: Interval, natives: &[Interval], open: Time, close: Time) -> Option<Interval> {
    let fits = |n: &&Interval| is_intraday(**n) && [interval.ms(), open, close].iter().all(|t| t % n.ms() == 0);
    natives.iter().filter(fits).copied().max_by_key(|n| n.ms())
}
