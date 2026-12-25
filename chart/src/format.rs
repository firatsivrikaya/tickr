use std::cell::Cell;
use tickr_base::date::{DAY, Date, HOUR, MINUTE, SECOND, Time, weekday};
use tickr_base::number::{fixed, round};
use tickr_base::zone::Zone;

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/// A time zone that remembers how far off a day was, as a chart asks for thousands of moments in order.
#[derive(Clone, Debug)]
pub struct Clock {
    zone: Zone,
    /// The day, and its offset where it has only one.
    last: Cell<(i64, Option<Time>)>,
}

impl Clock {
    pub fn new(zone: Zone) -> Clock {
        Clock { zone, last: Cell::new((i64::MIN, None)) }
    }

    /// What a clock there shows, as if it were UTC.
    pub fn wall(&self, t: Time) -> Time {
        let day = t.div_euclid(DAY);
        let (last, mut offset) = self.last.get();
        if last != day {
            let (first, end) = (self.zone.offset(day * DAY), self.zone.offset(day * DAY + DAY - 1));
            offset = (first == end).then_some(first);
            self.last.set((day, offset));
        }
        t + offset.unwrap_or_else(|| self.zone.offset(t))
    }
}

/// How many digits it takes to write steps of this size.
pub fn step_precision(step: f64) -> usize {
    let is_whole = |digits: &usize| {
        let scaled = step * 10_f64.powi(*digits as i32);
        (scaled - round(scaled)).abs() <= 1e-9 * scaled
    };
    (0..10).find(is_whole).unwrap_or(10)
}

pub fn format_volume(v: f64) -> String {
    match v.abs() {
        size if size >= 1e9 => fixed(v / 1e9, 2) + "B",
        size if size >= 1e6 => fixed(v / 1e6, 2) + "M",
        size if size >= 1e3 => fixed(v / 1e3, 2) + "K",
        size => fixed(v, if size < 10.0 { 4 } else { 2 }),
    }
}

fn clock_text(wall: Time, with_seconds: bool) -> String {
    let past = wall.rem_euclid(DAY);
    let (h, m, s) = (past / HOUR, past % HOUR / MINUTE, past % MINUTE / SECOND);
    if with_seconds { format!("{h:02}:{m:02}:{s:02}") } else { format!("{h:02}:{m:02}") }
}

/// A bar's moment, as the crosshair tells it.
pub fn format_moment(t: Time, interval_ms: Time, clock: &Clock) -> String {
    let wall = clock.wall(t);
    let Date { year, month, day } = Date::of(wall);
    let name = DAYS[weekday(wall.div_euclid(DAY)) as usize];
    let year = year.to_string();
    let date = format!("{name} {day} {} '{}", MONTHS[month as usize - 1], year.get(2..).unwrap_or(""));
    if interval_ms >= DAY { date } else { format!("{date}  {}", clock_text(wall, interval_ms < MINUTE)) }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Ms(Time),
    Months(i64),
}

const WEEK: Time = 7 * DAY;
#[rustfmt::skip]
const STEPS: [Step; 27] = [
    Step::Ms(SECOND), Step::Ms(5 * SECOND), Step::Ms(10 * SECOND), Step::Ms(15 * SECOND), Step::Ms(30 * SECOND),
    Step::Ms(MINUTE), Step::Ms(2 * MINUTE), Step::Ms(5 * MINUTE), Step::Ms(10 * MINUTE), Step::Ms(15 * MINUTE),
    Step::Ms(30 * MINUTE), Step::Ms(HOUR), Step::Ms(2 * HOUR), Step::Ms(3 * HOUR), Step::Ms(4 * HOUR),
    Step::Ms(6 * HOUR), Step::Ms(12 * HOUR), Step::Ms(DAY), Step::Ms(2 * DAY), Step::Ms(WEEK), Step::Ms(2 * WEEK),
    Step::Months(1), Step::Months(3), Step::Months(6), Step::Months(12), Step::Months(24), Step::Months(60),
];

impl Step {
    fn ms(self) -> Time {
        match self {
            Step::Ms(ms) => ms,
            Step::Months(n) => n * 30 * DAY,
        }
    }

    /// How far apart to write moments so that they don't run into one another.
    pub fn choose(spacing: f64, interval_ms: Time) -> Step {
        let least = 90.0 / spacing * interval_ms as f64;
        let fits = |s: &&Step| s.ms() as f64 >= least && s.ms() >= interval_ms;
        STEPS.iter().find(fits).copied().unwrap_or(STEPS[STEPS.len() - 1])
    }

    /// Which step a moment is in.
    pub fn bucket(self, t: Time, clock: &Clock) -> i64 {
        let wall = clock.wall(t);
        match self {
            Step::Months(n) => {
                let Date { year, month, .. } = Date::of(wall);
                (year * 12 + month - 1).div_euclid(n)
            }
            // Weeks begin on a Monday, and 1970 on a Thursday.
            Step::Ms(ms) => (wall + if ms >= WEEK { 3 * DAY } else { 0 }).div_euclid(ms),
        }
    }

    pub fn label(self, t: Time, clock: &Clock, is_new_day: bool) -> String {
        let wall = clock.wall(t);
        let Date { year, month, day } = Date::of(wall);
        let month_name = MONTHS[month as usize - 1];
        let is_new_year = month == 1 && day == 1;
        let date = || if is_new_year { year.to_string() } else { format!("{day} {month_name}") };
        match self {
            Step::Months(_) if month == 1 => year.to_string(),
            Step::Months(_) => month_name.to_string(),
            Step::Ms(ms) if ms >= DAY && day == 1 && !is_new_year => month_name.to_string(),
            Step::Ms(ms) if ms >= DAY || is_new_day || wall.rem_euclid(DAY) < MINUTE => date(),
            Step::Ms(ms) => clock_text(wall, ms < MINUTE),
        }
    }
}

pub fn format_duration(ms: Time) -> String {
    if ms < MINUTE {
        return format!("{}s", round(ms as f64 / 1000.0));
    }
    let mut rest = round(ms as f64 / MINUTE as f64) as i64;
    let mut parts = Vec::new();
    for (name, size) in [("d", 1440), ("h", 60), ("m", 1)] {
        let n = rest / size;
        if n > 0 && parts.len() < 2 {
            parts.push(format!("{n}{name}"));
        }
        rest -= n * size;
    }
    if parts.is_empty() { "0m".to_string() } else { parts.join(" ") }
}
