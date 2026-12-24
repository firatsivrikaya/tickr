//! What a symbol did in each year, day by day, and how often a part of the year went up.

use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date};

/// The first day of each month in a year of 365, and of the year after.
pub const MONTHS_FROM: [i64; 13] = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365];
const LEAP_DAY: i64 = 59;
const MATCHED_DAYS: usize = 60;
const LEAST_MATCHED: usize = 20;
/// How many days a market may be closed for at a time.
const CLOSED: i64 = 5;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Year {
    pub year: i64,
    /// Days of the year, from none on, with the change since the last close of the year before.
    pub points: Vec<(i64, f64)>,
    /// Whether the history began in it.
    pub is_partial: bool,
}

/// Days of a year of 365: from one up to before another.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub from: i64,
    pub until: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stats {
    pub count: usize,
    pub up: usize,
    pub average: f64,
    pub best: (i64, f64),
    pub worst: (i64, f64),
}

pub fn years_of(bars: &[Bar]) -> Vec<Year> {
    let mut out: Vec<Year> = Vec::new();
    let (mut base, mut before) = (f64::NAN, f64::NAN);
    for bar in bars {
        // Stocks' days are stamped at midnight in New York, which is the same day at noon anywhere.
        let day = Date::of(bar.time + DAY / 2);
        if out.last().is_none_or(|y| y.year != day.year) {
            let is_partial = before.is_nan();
            base = if is_partial { bar.close } else { before };
            out.push(Year { year: day.year, points: Vec::new(), is_partial });
        }
        let first = Date { month: 1, day: 1, ..day }.days();
        if let Some(year) = out.last_mut() {
            year.points.push((day.days() - first, bar.close / base - 1.0));
        }
        before = bar.close;
    }
    out
}

/// The same day in a year that may have one more.
fn day_in(year: i64, day: i64) -> i64 {
    let is_leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    day + i64::from(is_leap && day >= LEAP_DAY)
}

impl Year {
    /// Its change up to a day, carried over days without a close.
    pub fn at(&self, day: i64) -> f64 {
        self.known_at(day).unwrap_or(0.0)
    }

    pub fn known_at(&self, day: i64) -> Option<f64> {
        self.points[..self.points.partition_point(|p| p.0 <= day)].last().map(|p| p.1)
    }

    pub fn over(&self, span: Span) -> Option<f64> {
        let (first, last) = (self.points.first()?.0, self.points.last()?.0);
        let (start, end) = (day_in(self.year, span.from), day_in(self.year, span.until) - 1);
        let is_short = last < end - CLOSED || first > start + CLOSED || self.is_partial && first >= start;
        (!is_short).then(|| (1.0 + self.at(end)) / (1.0 + self.at(start - 1)) - 1.0)
    }
}

pub fn stats<'a>(years: impl Iterator<Item = &'a Year>, span: Span) -> Option<Stats> {
    let all: Vec<(i64, f64)> = years.filter_map(|y| Some((y.year, y.over(span)?))).collect();
    let pick = |is_better: fn(f64, f64) -> bool| {
        all.iter().copied().reduce(|best, own| if is_better(own.1, best.1) { own } else { best })
    };
    Some(Stats {
        count: all.len(),
        up: all.iter().filter(|r| r.1 > 0.0).count(),
        average: all.iter().map(|r| r.1).sum::<f64>() / all.len() as f64,
        best: pick(|a, b| a > b)?,
        worst: pick(|a, b| a < b)?,
    })
}

/// How the full years among these went on average, day by day.
pub fn average(years: &[&Year]) -> Vec<f64> {
    let whole: Vec<&&Year> = years.iter().filter(|y| y.over(Span { from: 0, until: 365 }).is_some()).collect();
    if whole.is_empty() {
        return Vec::new();
    }
    let at = |day: i64| whole.iter().map(|y| y.at(day_in(y.year, day))).sum::<f64>() / whole.len() as f64;
    (0..365).map(at).collect()
}

fn correlation(a: &[f64], b: &[f64]) -> f64 {
    let mean = |all: &[f64]| all.iter().sum::<f64>() / all.len() as f64;
    let (ma, mb) = (mean(a), mean(b));
    let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
    for (x, y) in a.iter().zip(b) {
        ab += (x - ma) * (y - mb);
        aa += (x - ma).powi(2);
        bb += (y - mb).powi(2);
    }
    if aa > 0.0 && bb > 0.0 { ab / (aa * bb).sqrt() } else { f64::NAN }
}

/// The past year that moved most like the latest one lately, with their correlation.
pub fn closest(past: &[&Year], latest: &Year) -> Option<(i64, f64)> {
    let recent = &latest.points[latest.points.len().saturating_sub(MATCHED_DAYS)..];
    if recent.len() < LEAST_MATCHED {
        return None;
    }
    let path: Vec<f64> = recent.iter().map(|p| p.1).collect();
    let (from, to) = (recent[0].0, recent[recent.len() - 1].0);
    let mut best: Option<(i64, f64)> = None;
    for y in past {
        let covers = |a: &(i64, f64), b: &(i64, f64)| a.0 <= from && b.0 >= to - CLOSED;
        if !y.points.first().zip(y.points.last()).is_some_and(|(a, b)| covers(a, b)) {
            continue;
        }
        let own: Vec<f64> = recent.iter().map(|p| y.at(p.0)).collect();
        let r = correlation(&path, &own);
        if r > best.map_or(0.0, |b| b.1) {
            best = Some((y.year, r));
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn whole(year: i64, change: impl Fn(i64) -> f64) -> Year {
        let days = if year % 4 == 0 { 366 } else { 365 };
        Year { year, points: (0..days).map(|d| (d, change(d))).collect(), is_partial: false }
    }

    fn month(k: usize) -> Span {
        Span { from: MONTHS_FROM[k], until: MONTHS_FROM[k + 1] }
    }

    fn is_near(a: Option<f64>, b: f64) -> bool {
        a.is_some_and(|a| (a - b).abs() < 1e-9)
    }

    #[test]
    fn each_year_is_measured_from_the_last_close_before_it() {
        let bar = |day: &str, close: f64| {
            let time = Date::parse(day).expect("a day").start();
            Bar { time, open: close, high: close, low: close, close, volume: 1.0, bought: f64::NAN }
        };
        let all = [
            bar("2024-12-30", 90.0),
            bar("2024-12-31", 100.0),
            bar("2025-01-01", 110.0),
            bar("2025-03-01", 80.0),
            bar("2026-01-02", 60.0),
        ];
        let years = years_of(&all);
        assert_eq!(
            years.iter().map(|y| (y.year, y.is_partial)).collect::<Vec<_>>(),
            [(2024, true), (2025, false), (2026, false)]
        );
        assert_eq!(years[0].points, [(364, 0.0), (365, 100.0 / 90.0 - 1.0)]);
        assert_eq!(years[1].points.iter().map(|p| p.0).collect::<Vec<_>>(), [0, 59]);
        assert_eq!(years[2].points, [(1, -0.25)]);
    }

    #[test]
    fn a_span_goes_from_the_close_before_it_to_its_last() {
        let y = whole(2025, |d| {
            if d < 31 {
                0.25
            } else if d < 59 {
                0.5
            } else {
                1.0
            }
        });
        assert!(is_near(y.over(month(0)), 0.25) && is_near(y.over(month(1)), 1.5 / 1.25 - 1.0));
        let leap = whole(2024, |d| {
            if d == 59 {
                0.5
            } else if d > 59 {
                0.8
            } else {
                0.0
            }
        });
        assert!(is_near(leap.over(month(1)), 0.5) && is_near(leap.over(month(2)), 1.8 / 1.5 - 1.0));
    }

    #[test]
    fn years_that_dont_cover_a_span_are_left_out() {
        let mut now = whole(2026, |_| 0.1);
        now.points.truncate(100);
        assert!(is_near(now.over(month(2)), 0.0) && now.over(month(3)).is_none());
        let listed = Year { points: whole(2020, |_| 0.0).points.split_off(200), year: 2020, is_partial: true };
        assert!(listed.over(month(1)).is_none() && is_near(listed.over(month(8)), 0.0));
        let all = [whole(2021, |_| 0.1), whole(2022, |_| -0.2), whole(2023, |_| 0.4)];
        let s = stats(all.iter(), month(0)).expect("three years");
        assert_eq!((s.up, s.count, s.best.0, s.worst.0), (2, 3, 2023, 2022));
        assert!(is_near(Some(s.average), 0.1) && stats([].iter(), month(0)).is_none());
        assert_eq!(average(&[&now]), [0.0; 0]);
        assert!(is_near(average(&[&all[0], &all[2], &now]).get(100).copied(), 0.25));
    }

    #[test]
    fn the_closest_year_is_the_one_that_moved_alike() {
        let wave = |d: i64| (d as f64 / 9.0).sin();
        let mut latest = whole(2026, wave);
        latest.points.truncate(200);
        let past = [whole(2021, |d| -wave(d)), whole(2022, |d| 3.0 * wave(d)), whole(2023, |d| d as f64 / 365.0)];
        let past: Vec<&Year> = past.iter().collect();
        assert!(closest(&past, &latest).is_some_and(|(year, r)| year == 2022 && (r - 1.0).abs() < 1e-9));
        latest.points.truncate(5);
        assert_eq!(closest(&past, &latest), None);
    }
}
