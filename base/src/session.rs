use crate::date::{DAY, Date, HOUR, Time, weekday};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Session {
    pub night_open: Time,
    pub pre_open: Time,
    pub open: Time,
    pub close: Time,
    pub post_close: Time,
}

fn nth_sunday(year: i64, month: i64, n: i64) -> Date {
    let first = weekday(Date { year, month, day: 1 }.days());
    Date { year, month, day: 1 + (7 - first) % 7 + 7 * (n - 1) }
}

pub fn new_york_offset(t: Time) -> Time {
    let year = Date::of(t).year;
    let start = nth_sunday(year, 3, 2).start() + 7 * HOUR;
    let end = nth_sunday(year, 11, 1).start() + 6 * HOUR;
    if t >= start && t < end { -4 * HOUR } else { -5 * HOUR }
}

pub fn new_york_day(t: Time) -> i64 {
    (t + new_york_offset(t)).div_euclid(DAY)
}

/// The moment a New York clock reads `local`, a time written as if it were UTC.
pub fn from_new_york(local: Time) -> Time {
    local - new_york_offset(local + 4 * HOUR)
}

/// Reads `2026-12-24` and `09:30` as a New York clock shows them.
pub fn new_york_time(date: &str, clock: &str) -> Option<Time> {
    let (hours, minutes) = clock.split_once(':')?;
    let past = hours.parse::<i64>().ok()? * 60 + minutes.parse::<i64>().ok()?;
    Some(from_new_york(Date::parse(date)?.start() + past * 60_000))
}
