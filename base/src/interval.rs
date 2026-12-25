use crate::date::{DAY, Date, HOUR, MINUTE, SECOND, Time, WEEK};
use crate::session::{from_new_york, new_york_day, new_york_offset};
use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Unit {
    Tick,
    Second,
    Minute,
    Hour,
    Day,
    Week,
    Month,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Interval {
    pub count: i64,
    pub unit: Unit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Zone {
    Utc,
    NewYork,
}

const FIRST_MONDAY: Time = 4 * DAY;

impl Unit {
    pub fn ms(self) -> Time {
        match self {
            Unit::Tick | Unit::Second => SECOND,
            Unit::Minute => MINUTE,
            Unit::Hour => HOUR,
            Unit::Day => DAY,
            Unit::Week => WEEK,
            Unit::Month => 30 * DAY,
        }
    }

    fn most(self) -> i64 {
        match self {
            Unit::Tick => 10_000,
            Unit::Second => 86_400,
            Unit::Minute => 10_080,
            Unit::Hour => 8_760,
            Unit::Day => 3_650,
            Unit::Week => 520,
            Unit::Month => 120,
        }
    }

    fn letter(self) -> char {
        match self {
            Unit::Tick => 'T',
            Unit::Second => 's',
            Unit::Minute => 'm',
            Unit::Hour => 'h',
            Unit::Day => 'd',
            Unit::Week => 'w',
            Unit::Month => 'M',
        }
    }

    fn name(self) -> &'static str {
        match self {
            Unit::Tick => "trade",
            Unit::Second => "second",
            Unit::Minute => "minute",
            Unit::Hour => "hour",
            Unit::Day => "day",
            Unit::Week => "week",
            Unit::Month => "month",
        }
    }

    fn within_day(self) -> bool {
        matches!(self, Unit::Second | Unit::Minute | Unit::Hour)
    }

    fn read(word: &str) -> Option<Unit> {
        if word == "M" {
            return Some(Unit::Month);
        }
        Some(match word.to_ascii_lowercase().as_str() {
            "" | "m" | "min" | "mins" | "minute" | "minutes" => Unit::Minute,
            "t" | "tick" | "ticks" => Unit::Tick,
            "s" | "sec" | "secs" | "second" | "seconds" => Unit::Second,
            "h" | "hr" | "hrs" | "hour" | "hours" => Unit::Hour,
            "d" | "day" | "days" => Unit::Day,
            "w" | "wk" | "week" | "weeks" => Unit::Week,
            "mo" | "mon" | "month" | "months" => Unit::Month,
            _ => return None,
        })
    }
}

impl fmt::Display for Interval {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}", self.count, self.unit.letter())
    }
}

impl Interval {
    pub const fn new(count: i64, unit: Unit) -> Interval {
        Interval { count, unit }
    }

    /// Reads what a person types, such as `90`, `4 hours` or `1M`.
    pub fn parse(text: &str) -> Option<Interval> {
        let text = text.trim();
        let split = text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len());
        let (digits, word) = (&text[..split], text[split..].trim_start());
        if text.is_empty() {
            return None;
        }
        let count = if digits.is_empty() { 1 } else { digits.parse().ok()? };
        let unit = Unit::read(word)?;
        (1..=unit.most()).contains(&count).then(|| Interval { count, unit }.shortest())
    }

    /// Reads one already in its shortest form, as saved files hold it.
    pub fn exact(text: &str) -> Option<Interval> {
        Interval::parse(text).filter(|i| i.to_string() == text)
    }

    /// Reads Pine's way of writing one: `60`, `D`, `30S`.
    pub fn pine(text: &str) -> Option<Interval> {
        let text = text.trim();
        let split = text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len());
        let count: i64 = if split == 0 { 1 } else { text[..split].parse().ok()? };
        let unit = match &text[split..] {
            "" if count % 60 == 0 => return Interval::exact(&format!("{}h", count / 60)),
            "" => Unit::Minute,
            "S" => Unit::Second,
            "D" => Unit::Day,
            "W" => Unit::Week,
            "M" => Unit::Month,
            _ => return None,
        };
        Interval::exact(&Interval { count, unit }.to_string())
    }

    fn shortest(self) -> Interval {
        let (per, next) = match self.unit {
            Unit::Second => (60, Unit::Minute),
            Unit::Minute => (60, Unit::Hour),
            Unit::Hour => (24, Unit::Day),
            _ => return self,
        };
        if self.count % per == 0 { Interval::new(self.count / per, next).shortest() } else { self }
    }

    pub fn is_ticks(self) -> bool {
        self.unit == Unit::Tick
    }

    pub fn ms(self) -> Time {
        if self.is_ticks() { SECOND } else { self.count * self.unit.ms() }
    }

    pub fn label(self) -> String {
        let text = self.to_string();
        if matches!(self.unit, Unit::Day | Unit::Week) { text.to_uppercase() } else { text }
    }

    pub fn name(self) -> String {
        format!("{} {}{}", self.count, self.unit.name(), if self.count == 1 { "" } else { "s" })
    }

    /// When the bar holding `t` began.
    pub fn start(self, t: Time, zone: Zone) -> Time {
        let midday = |start: Time| start.div_euclid(DAY) * DAY + DAY / 2;
        match self.unit {
            Unit::Second | Unit::Minute | Unit::Hour => {
                let ms = self.ms();
                if ms > DAY {
                    return t.div_euclid(ms) * ms;
                }
                let day = zone.day_start(t);
                day + (t - day).div_euclid(ms) * ms
            }
            Unit::Day => {
                let day = midday(zone.day_start(t)).div_euclid(DAY);
                zone.day_start((day - day % self.count) * DAY + DAY / 2)
            }
            Unit::Week => {
                let week = (midday(zone.week_start(t)) - FIRST_MONDAY).div_euclid(WEEK);
                zone.week_start((week - week % self.count) * WEEK + FIRST_MONDAY + DAY / 2)
            }
            Unit::Month | Unit::Tick => {
                let first = Date::of(midday(zone.month_start(t)));
                let month = first.year * 12 + first.month - 1;
                let start = month - month % self.count;
                zone.month_start(Date { year: 0, month: start + 1, day: 1 }.start() + DAY / 2)
            }
        }
    }

    /// The largest of a provider's own intervals that tiles this one exactly. Day, week and month bars build only on
    /// single ones, since providers count multi-day bars from dates of their own.
    pub fn base(self, natives: &[Interval]) -> Option<Interval> {
        if natives.contains(&self) {
            return Some(self);
        }
        let day = Interval::new(1, Unit::Day);
        match self.unit {
            Unit::Tick => None,
            Unit::Day | Unit::Week | Unit::Month => {
                [Interval::new(1, self.unit), day].into_iter().find(|i| natives.contains(i))
            }
            _ => {
                let tiles = |n: &&Interval| n.unit.within_day() && self.ms() % n.ms() == 0 && DAY % n.ms() == 0;
                natives.iter().filter(tiles).copied().max_by_key(|n| n.ms())
            }
        }
    }
}

impl Zone {
    pub fn day_start(self, t: Time) -> Time {
        match self {
            Zone::Utc => t.div_euclid(DAY) * DAY,
            Zone::NewYork => from_new_york(new_york_day(t) * DAY),
        }
    }

    pub fn week_start(self, t: Time) -> Time {
        match self {
            Zone::Utc => (t - FIRST_MONDAY).div_euclid(WEEK) * WEEK + FIRST_MONDAY,
            Zone::NewYork => {
                let day = new_york_day(t);
                from_new_york((day - (day + 3).rem_euclid(7)) * DAY)
            }
        }
    }

    pub fn month_start(self, t: Time) -> Time {
        let first = |t: Time| Date { day: 1, ..Date::of(t) }.start();
        match self {
            Zone::Utc => first(t),
            Zone::NewYork => from_new_york(first(t + new_york_offset(t))),
        }
    }
}
