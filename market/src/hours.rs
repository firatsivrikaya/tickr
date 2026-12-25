use tickr_base::date::{DAY, Date, MINUTE, Time, weekday};
use tickr_base::session::{Session, from_new_york, new_york_day};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Calendar {
    UsFutures,
    Forex,
}

/// When a market that trades nearly round the clock opens and closes, in minutes of a New York day. A session opens the
/// evening before the day it is named after.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hours {
    open: i64,
    close: i64,
    regular: Option<(i64, i64)>,
    calendar: Calendar,
}

pub const FUTURES: Hours = Hours { open: 18 * 60, close: 17 * 60, regular: None, calendar: Calendar::UsFutures };
pub const FOREX: Hours = Hours { open: 17 * 60, close: 17 * 60, regular: None, calendar: Calendar::Forex };
pub const EQUITY_FUTURES: Hours = Hours { regular: Some((9 * 60 + 30, 16 * 60 + 15)), ..FUTURES };
pub const BRENT: Hours = Hours { open: 20 * 60, close: 18 * 60, ..FUTURES };

const EARLY_CLOSE: i64 = 13 * 60;
const LATE_EARLY_CLOSE: i64 = 13 * 60 + 15;
const MONDAY: i64 = 1;
const THURSDAY: i64 = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Trading {
    Full,
    Until(i64),
    Closed,
}

fn is_weekday(day: i64) -> bool {
    !matches!(weekday(day), 0 | 6)
}

fn date(year: i64, month: i64, day: i64) -> i64 {
    Date { year, month, day }.days()
}

fn nth(year: i64, month: i64, wanted: i64, n: i64) -> i64 {
    let first = date(year, month, 1);
    first + (wanted - weekday(first)).rem_euclid(7) + 7 * (n - 1)
}

fn last_monday(year: i64, month: i64) -> i64 {
    let last = date(year, month + 1, 0);
    last - (weekday(last) - MONDAY).rem_euclid(7)
}

/// A holiday on a Saturday is kept the Friday before, one on a Sunday the Monday after.
fn observed(day: i64) -> i64 {
    match weekday(day) {
        6 => day - 1,
        0 => day + 1,
        _ => day,
    }
}

/// New Year's Day on a Saturday isn't moved to the Friday before.
fn is_new_year(year: i64, day: i64) -> bool {
    let first = date(year, 1, 1);
    weekday(first) != 6 && day == observed(first)
}

/// Easter Sunday by the anonymous Gregorian algorithm.
fn easter(year: i64) -> i64 {
    let a = year % 19;
    let (b, c) = (year / 100, year % 100);
    let h = (19 * a + b - b / 4 - (8 * b + 13) / 25 + 15) % 30;
    let l = (32 + 2 * (b % 4) + 2 * (c / 4) - h - c % 4) % 7;
    let m = (a + 11 * h + 22 * l) / 451;
    let rest = h + l - 7 * m + 114;
    date(year, rest / 31, rest % 31 + 1)
}

fn us_futures(day: i64) -> Trading {
    let year = Date::from_days(day).year;
    let christmas = observed(date(year, 12, 25));
    let thanksgiving = nth(year, 11, THURSDAY, 4);
    if day == christmas || day == easter(year) - 2 || is_new_year(year, day) {
        return Trading::Closed;
    }
    if day == thanksgiving + 1 || day == date(year, 12, 24) {
        return Trading::Until(LATE_EARLY_CLOSE);
    }
    let early = day == nth(year, 1, MONDAY, 3)
        || day == nth(year, 2, MONDAY, 3)
        || day == last_monday(year, 5)
        || day == observed(date(year, 7, 4))
        || day == nth(year, 9, MONDAY, 1)
        || day == thanksgiving
        || (year >= 2022 && day == observed(date(year, 6, 19)));
    if early { Trading::Until(EARLY_CLOSE) } else { Trading::Full }
}

fn us_stocks_closed(day: i64) -> bool {
    let year = Date::from_days(day).year;
    is_new_year(year, day)
        || day == nth(year, 2, MONDAY, 3)
        || day == easter(year) - 2
        || day == last_monday(year, 5)
        || day == observed(date(year, 7, 4))
        || day == nth(year, 9, MONDAY, 1)
        || day == nth(year, 11, THURSDAY, 4)
        || day == observed(date(year, 12, 25))
        || (year >= 1998 && day == nth(year, 1, MONDAY, 3))
        || (year >= 2022 && day == observed(date(year, 6, 19)))
}

pub fn us_stocks_trade(t: Time) -> bool {
    let day = t.div_euclid(DAY);
    is_weekday(day) && !us_stocks_closed(day)
}

/// Whether a weekday in New York is a day off for its stock market.
pub fn is_us_stock_holiday(now: Time) -> bool {
    let day = new_york_day(now);
    is_weekday(day) && us_stocks_closed(day)
}

impl Hours {
    fn trading(self, day: i64) -> Trading {
        if !is_weekday(day) {
            return Trading::Closed;
        }
        match self.calendar {
            Calendar::UsFutures => us_futures(day),
            Calendar::Forex => {
                let Date { month, day, .. } = Date::from_days(day);
                if matches!((month, day), (12, 25) | (1, 1)) { Trading::Closed } else { Trading::Full }
            }
        }
    }

    fn session_on(self, day: i64) -> Option<Session> {
        let close = match self.trading(day) {
            Trading::Closed => return None,
            Trading::Until(close) => close,
            Trading::Full => self.close,
        };
        let wall = |day: i64, minutes: i64| from_new_york(day * DAY + minutes * MINUTE);
        let opens = wall(day - 1, self.open);
        let closes = wall(day, close);
        let whole = Session { night_open: opens, pre_open: opens, open: opens, close: closes, post_close: closes };
        Some(match self.regular {
            None => whole,
            Some((open, close)) => Session { open: wall(day, open), close: wall(day, close).min(closes), ..whole },
        })
    }

    pub fn sessions(self, from: Time, to: Time) -> Vec<Session> {
        (new_york_day(from) - 1..=new_york_day(to) + 1).filter_map(|day| self.session_on(day)).collect()
    }

    /// The day a moment's session is named after, whether or not the market is open.
    pub fn trading_day(self, t: Time) -> i64 {
        new_york_day(t + DAY - self.open * MINUTE)
    }

    /// The day of the session a moment falls in.
    pub fn session_day(self, t: Time) -> Option<i64> {
        let day = self.trading_day(t);
        self.session_on(day).filter(|s| t >= s.pre_open && t < s.post_close).map(|_| day)
    }
}
