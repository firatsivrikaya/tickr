use tickr_base::date::{DAY, Date, MINUTE, SECOND, Time};
use tickr_study::def::Setup;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Unit {
    Seconds,
    Minutes,
    Days,
    Weeks,
    Months,
}

/// A length of bar as Pine writes it: `60`, `D`, `30S`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Timeframe {
    pub unit: Unit,
    pub count: i64,
}

const LONGEST: i64 = 1_000_000_000;

impl Timeframe {
    pub fn read(text: &str) -> Option<Timeframe> {
        let text = text.trim();
        let split = text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len());
        let unit = match &text.as_bytes()[split..] {
            b"" => Unit::Minutes,
            b"S" | b"s" => Unit::Seconds,
            b"D" | b"d" => Unit::Days,
            b"W" | b"w" => Unit::Weeks,
            b"M" | b"m" => Unit::Months,
            _ => return None,
        };
        let count = match &text[..split] {
            "" if unit == Unit::Minutes => return None,
            "" => 1,
            digits => digits.parse().ok()?,
        };
        (1..=LONGEST).contains(&count).then_some(Timeframe { unit, count })
    }

    pub fn ms(self) -> Time {
        let one = match self.unit {
            Unit::Seconds => SECOND,
            Unit::Minutes => MINUTE,
            Unit::Days => DAY,
            Unit::Weeks => 7 * DAY,
            Unit::Months => 30 * DAY,
        };
        self.count * one
    }

    pub fn is_intraday(self) -> bool {
        matches!(self.unit, Unit::Seconds | Unit::Minutes)
    }

    /// Numbers its bars, so two moments in the same one get the same number.
    pub fn bucket(self, t: Time, setup: &Setup) -> i64 {
        if self.is_intraday() {
            return t.div_euclid(self.ms());
        }
        let day = setup.session(t);
        match self.unit {
            Unit::Weeks => (day + 3).div_euclid(7 * self.count),
            Unit::Months => {
                let date = Date::from_days(day);
                (date.year * 12 + date.month - 1).div_euclid(self.count)
            }
            _ => day.div_euclid(self.count),
        }
    }

    /// When a numbered bar starts.
    pub fn start(self, bucket: i64) -> Time {
        match self.unit {
            Unit::Seconds | Unit::Minutes => bucket * self.ms(),
            Unit::Days => bucket * self.count * DAY,
            Unit::Weeks => (bucket * 7 * self.count - 3) * DAY,
            Unit::Months => Date { year: 0, month: bucket * self.count + 1, day: 1 }.start(),
        }
    }
}

/// What `timeframe.period` says for bars of this length.
pub fn period(ms: Time) -> String {
    let minutes = ms as f64 / MINUTE as f64;
    let of = |size: f64| tickr_base::number::round(minutes / size) as i64;
    match minutes {
        m if m < 1.0 => format!("{}S", tickr_base::number::round(ms as f64 / SECOND as f64)),
        m if m < 1440.0 => of(1.0).to_string(),
        m if m < 10_080.0 => format!("{}D", of(1440.0)),
        m if m < 40_000.0 => format!("{}W", of(10_080.0)),
        _ => format!("{}M", of(43_200.0)),
    }
}
