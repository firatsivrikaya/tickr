//! US stocks' trading days, and what of their prices counts at which hour.

use crate::wire::{read_time, time_text};
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, HOUR, MINUTE, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::session::{Session, new_york_day, new_york_offset, new_york_time};

/// A day the market trades, with New York times: when trading starts, opens, closes and ends.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TradingDay {
    pub date: String,
    pub pre: String,
    pub open: String,
    pub close: String,
    pub post: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    Pre,
    Regular,
    Post,
}

/// The free plan sees the whole market this late.
pub const DELAY: Time = 15 * MINUTE;
const OVERNIGHT_OPEN: i64 = 20 * 60;
const OVERNIGHT_CLOSE: i64 = 4 * 60;

fn minutes(clock: &str) -> i64 {
    let (h, m) = clock.split_once(':').unwrap_or((clock, "0"));
    h.parse::<i64>().unwrap_or(0) * 60 + m.parse::<i64>().unwrap_or(0)
}

/// What a New York calendar and clock show: the date, and the minutes since midnight.
fn new_york_clock(t: Time) -> (String, i64) {
    let local = t + new_york_offset(t);
    (Date::of(local).to_string(), local.rem_euclid(DAY) / MINUTE)
}

impl TradingDay {
    /// As Alpaca writes it: `0930` or `09:30`.
    pub fn read(v: &Json) -> Option<TradingDay> {
        let clock = |key| {
            let t = v.get(key).text()?;
            Some(if t.contains(':') { t.to_string() } else { format!("{}:{}", t.get(..2)?, t.get(2..)?) })
        };
        let date = v.get("date").text()?.to_string();
        let (pre, post) = (clock("session_open")?, clock("session_close")?);
        Some(TradingDay { date, pre, open: clock("open")?, close: clock("close")?, post })
    }

    pub fn json(&self) -> Json {
        object! {
            "d" => self.date.as_str(), "pre" => self.pre.as_str(), "o" => self.open.as_str(),
            "c" => self.close.as_str(), "post" => self.post.as_str(),
        }
    }

    pub fn session(&self) -> Option<Session> {
        let at = |clock: &str| new_york_time(&self.date, clock);
        let before = Date::from_days(Date::parse(&self.date)?.days() - 1).to_string();
        Some(Session {
            night_open: new_york_time(&before, "20:00")?,
            pre_open: at(&self.pre)?,
            open: at(&self.open)?,
            close: at(&self.close)?,
            post_close: at(&self.post)?,
        })
    }

    pub fn at(&self, clock: &str) -> Time {
        new_york_time(&self.date, clock).unwrap_or(0)
    }
}

fn day_at(days: &[TradingDay], t: Time) -> Option<(&TradingDay, i64)> {
    let (date, minute) = new_york_clock(t);
    days.iter().find(|d| d.date == date).map(|d| (d, minute))
}

/// Whether the market trades. The late feed of the whole market keeps it going for as long as it lags.
pub fn in_session(days: &[TradingDay], t: Time) -> bool {
    let is_within = |(day, minute): (&TradingDay, i64)| minutes(&day.pre) <= minute && minute < minutes(&day.post) + 15;
    day_at(days, t).is_some_and(is_within)
}

pub fn session_part(days: &[TradingDay], t: Time) -> Option<Part> {
    let (day, minute) = day_at(days, t)?;
    if minute < minutes(&day.pre) || minute >= minutes(&day.post) {
        return None;
    }
    let is_early = minute < minutes(&day.open);
    Some(if is_early {
        Part::Pre
    } else if minute < minutes(&day.close) {
        Part::Regular
    } else {
        Part::Post
    })
}

/// Whether a trade is of an overnight session. One stamped outside, such as on Friday night, is a late report.
pub fn overnight_open(days: &[TradingDay], t: Time) -> bool {
    let (date, minute) = new_york_clock(t);
    let leads_into = if minute >= OVERNIGHT_OPEN {
        new_york_clock(t + 12 * HOUR).0
    } else if minute < OVERNIGHT_CLOSE {
        date
    } else {
        return false;
    };
    days.is_empty() || days.iter().any(|d| d.date == leads_into)
}

/// The hours outside the regular ones that a moment is in.
pub fn extended_part(days: &[TradingDay], t: Time) -> Option<&'static str> {
    match session_part(days, t)? {
        Part::Pre => Some("pre"),
        Part::Post => Some("post"),
        Part::Regular => None,
    }
}

/// The same for a quote's last trade, while those hours last: the late feed shows them for as long as it lags.
pub fn quote_part(days: &[TradingDay], t: Option<Time>, now: Time) -> Option<&'static str> {
    extended_part(days, now).or_else(|| extended_part(days, now - DELAY))?;
    extended_part(days, t?)
}

/// Leaves only the bars of sessions: overnight trades reach the whole market's feed stamped up to a day late.
pub fn session_bars(mut bars: Vec<Bar>, days: &[TradingDay], is_overnight: bool) -> Vec<Bar> {
    if is_overnight {
        bars.retain(|b| overnight_open(days, b.time));
    } else if !days.is_empty() {
        bars.retain(|b| session_part(days, b.time).is_some());
    }
    bars
}

pub fn with_overnight(day: Vec<Bar>, night: Vec<Bar>) -> Vec<Bar> {
    let Some(from) = day.first().map(|b| b.time) else {
        return day;
    };
    let mut out = day;
    out.extend(night.into_iter().filter(|b| b.time >= from));
    out.sort_by_key(|b| b.time);
    out
}

/// Puts one exchange's newest bars after the whole market's. Where both have a bar the first only stretches it, unless
/// it is settled.
pub fn merge_recent(mut history: Vec<Bar>, recent: &[Bar], is_settled: bool) -> Vec<Bar> {
    let last = history.last().copied();
    for bar in recent {
        match last {
            Some(last) if bar.time < last.time => {}
            Some(last) if bar.time == last.time => {
                if let Some(own) = history.last_mut().filter(|_| !is_settled) {
                    let (high, low) = (last.high.max(bar.high), last.low.min(bar.low));
                    *own = Bar { high, low, close: bar.close, ..last };
                }
            }
            _ => history.push(*bar),
        }
    }
    history
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Trade {
    pub price: f64,
    pub time: Time,
}

/// A day's bar with the average price of its trades.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DayBar {
    pub bar: Bar,
    pub average: Option<f64>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Snapshot {
    pub trade: Option<Trade>,
    pub day: Option<DayBar>,
    pub before: Option<DayBar>,
}

/// A bar as Alpaca writes it.
pub fn read_raw_bar(v: &Json) -> Option<Bar> {
    let at = |key| v.get(key).number();
    let (open, high, low, close) = (at("o")?, at("h")?, at("l")?, at("c")?);
    let time = read_time(v.get("t").text()?)?;
    Some(Bar { time, open, high, low, close, volume: at("v").unwrap_or(0.0), bought: f64::NAN })
}

impl Snapshot {
    pub fn read(v: &Json) -> Snapshot {
        let day = |key| {
            let v = v.get(key);
            read_raw_bar(v).map(|bar| DayBar { bar, average: v.get("vw").number() })
        };
        let trade = v.get("latestTrade");
        let time = trade.get("t").text().and_then(read_time);
        let trade = trade.get("p").number().zip(time).map(|(price, time)| Trade { price, time });
        Snapshot { trade, day: day("dailyBar"), before: day("prevDailyBar") }
    }
}

/// The snapshot with a price of a session. Trades off the exchanges are reported hours late at old prices, so outside
/// one the session's last bar stands in.
pub fn market_trade(snapshot: Snapshot, days: &[TradingDay], last_bar: Option<Bar>) -> Snapshot {
    let is_late = |t: &Trade| !days.is_empty() && session_part(days, t.time).is_none();
    let Some(trade) = snapshot.trade.filter(is_late) else {
        return snapshot;
    };
    let stand_in = match (last_bar, snapshot.day) {
        (Some(bar), _) => Trade { price: bar.close, time: bar.time },
        (None, Some(DayBar { bar, .. })) => {
            let (date, _) = new_york_clock(bar.time);
            let close = days.iter().find(|d| d.date == date).map_or(bar.time, |d| d.at(&d.close));
            Trade { price: bar.close, time: close.min(trade.time) }
        }
        (None, None) => return snapshot,
    };
    Snapshot { trade: Some(stand_in), ..snapshot }
}

/// A late trade, where it is still newer than the live one.
pub fn newer_trade(live: &Snapshot, late: Option<&Snapshot>) -> Option<Trade> {
    late?.trade.filter(|t| live.trade.is_none_or(|own| t.time > own.time))
}

pub fn previous_close(snapshot: &Snapshot, traded: Time) -> f64 {
    let before = snapshot.before.map(|d| d.bar.close);
    let Some(DayBar { bar, .. }) = snapshot.day else {
        return before.unwrap_or(f64::NAN);
    };
    let is_same_day = new_york_day(bar.time) == new_york_day(traded);
    if is_same_day { before.unwrap_or(bar.open) } else { bar.close }
}

/// The whole market's snapshot comes late, so it can still be on the day before, but never on a later day than a live
/// trade. For a stock the one exchange hasn't traded today it is, and then only that exchange's own days match its price.
pub fn official_previous_close(live: &Snapshot, whole: Option<&Snapshot>, traded: Time) -> f64 {
    let is_usable = |s: &&Snapshot| s.day.is_some_and(|d| new_york_day(d.bar.time) <= new_york_day(traded));
    previous_close(whole.filter(is_usable).unwrap_or(live), traded)
}

/// The years New York was in at these bars.
pub fn new_york_years(bars: &[Bar]) -> Vec<i64> {
    let mut years: Vec<i64> = bars.iter().map(|b| Date::of(b.time + new_york_offset(b.time)).year).collect();
    years.sort_unstable();
    years.dedup();
    years
}

/// As Alpaca reads a moment.
pub fn iso(t: Time) -> String {
    time_text(t)
}
