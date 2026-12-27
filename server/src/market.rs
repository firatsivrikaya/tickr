//! The whole market at once: what every stock usually trades, and the lists of those that stand out today.

use crate::file::JsonFile;
use crate::stock_facts::Asset;
use crate::stock_time::{DayBar, Snapshot, previous_close};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::session::new_york_day;
use tickr_feed::lock;
use tickr_net::server::HttpError;

const LIST_SIZE: usize = 100;
pub const USUAL_DAYS: usize = 20;
const LEAST_DAYS: usize = 5;
const LEAST_TRADED: f64 = 1e6;
const LEAST_GAP: f64 = 0.5;
const LEAST_VOLUME: f64 = 1.5;
/// Nasdaq and NYSE delist what stays below a dollar, and those swing by half on nothing.
const LEAST_PRICE: f64 = 1.0;
/// Bars and snapshots both answer for this many symbols at once (measured 2026-12-27).
pub const BATCH: usize = 2000;

/// The latest day known of a stock and what came before it: a snapshot can be of that day or of the next.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Usual {
    day: i64,
    close: f64,
    volume: f64,
    close_before: f64,
    /// Shares a day, over the days before the latest.
    usual: f64,
}

impl Usual {
    pub fn of(bars: &[Bar]) -> Option<Usual> {
        let (last, before) = bars.split_last().filter(|(_, before)| before.len() >= LEAST_DAYS)?;
        let before = &before[before.len().saturating_sub(USUAL_DAYS)..];
        let sum: f64 = before.iter().map(|b| b.volume).sum();
        Some(Usual {
            day: new_york_day(last.time),
            close: last.close,
            volume: last.volume,
            close_before: before.last()?.close,
            usual: (sum / before.len() as f64 + 0.5).floor(),
        })
    }

    fn read(v: &Json) -> Option<Usual> {
        let n = |key: &str| v.get(key).number();
        let (close, volume, close_before) = (n("close")?, n("volume")?, n("closeBefore")?);
        Some(Usual { day: n("day")? as i64, close, volume, close_before, usual: n("usual")? })
    }

    fn json(&self) -> Json {
        object! {
            "day" => self.day, "close" => self.close, "volume" => self.volume, "closeBefore" => self.close_before,
            "usual" => self.usual,
        }
    }

    pub fn is_traded(&self) -> bool {
        self.close * self.usual.max(self.volume) >= LEAST_TRADED
    }
}

/// Warrants, rights and units have a fifth letter of their own.
pub fn is_share(ticker: &str) -> bool {
    let stem = ticker.strip_suffix(".A").or_else(|| ticker.strip_suffix(".B")).unwrap_or(ticker);
    let is_plain = (1..=5).contains(&stem.len()) && stem.bytes().all(|b| b.is_ascii_uppercase());
    is_plain && !(ticker.len() == 5 && ticker.ends_with(['W', 'R', 'U']))
}

pub type Stocks = Arc<Vec<(String, Usual)>>;
type Loaded = Result<Stocks, HttpError>;

/// What every stock usually trades, loaded once a day and only when somebody looks.
pub struct UsualVolumes {
    file: Option<JsonFile>,
    known: Mutex<Option<(i64, Stocks)>>,
    /// Held by whoever loads.
    loading: Mutex<()>,
}

impl UsualVolumes {
    pub fn new(data: Option<&Path>) -> UsualVolumes {
        let file = data.map(|data| JsonFile::new(data, "usual-volumes.json"));
        let read = |saved: Json| {
            let day = saved.get("day").number().filter(|day| *day > 0.0)? as i64;
            let stock = |(ticker, v): &(String, Json)| Some((ticker.clone(), Usual::read(v)?));
            Some((day, Arc::new(saved.get("stocks").entries().iter().filter_map(stock).collect())))
        };
        let known = file.as_ref().and_then(JsonFile::read).and_then(read);
        UsualVolumes { file, known: Mutex::new(known), loading: Mutex::default() }
    }

    /// What is known, and whether it is today's.
    pub fn known(&self, now: Time) -> Option<(Stocks, bool)> {
        lock(&self.known).as_ref().map(|(day, stocks)| (stocks.clone(), *day == new_york_day(now)))
    }

    /// Loads today's, unless somebody else just did.
    pub fn load(&self, now: Time, find: impl FnOnce() -> Loaded) -> Loaded {
        let _loading = lock(&self.loading);
        if let Some((stocks, true)) = self.known(now) {
            return Ok(stocks);
        }
        let stocks = find()?;
        let day = new_york_day(now);
        if let Some(file) = &self.file {
            let all = stocks.iter().map(|(ticker, u)| (ticker.clone(), u.json())).collect();
            file.write(&object! { "day" => day, "stocks" => Json::Object(all) });
        }
        *lock(&self.known) = Some((day, stocks.clone()));
        Ok(stocks)
    }
}

struct Stock<'a> {
    ticker: &'a str,
    asset: &'a Asset,
    price: f64,
    before: f64,
    day: Bar,
    dollars: f64,
    /// How far from the last close the day opened, in percent.
    gap: f64,
    /// How many usual days' volume the day has had.
    times: f64,
    lists: Vec<&'static str>,
}

impl Stock<'_> {
    fn change(&self) -> f64 {
        if self.before > 0.0 { self.price / self.before - 1.0 } else { 0.0 }
    }

    fn is_mover(&self) -> bool {
        self.price >= LEAST_PRICE
    }
}

fn measured<'a>(ticker: &'a str, known: &Usual, snap: &Snapshot, asset: &'a Asset, now: Time) -> Option<Stock<'a>> {
    let DayBar { bar, average } = snap.day?;
    let day = new_york_day(bar.time);
    let day_before = snap.before.map(|d| new_york_day(d.bar.time));
    // The days loaded are adjusted for a split that the snapshot's last day may not know of.
    let before = if day == known.day {
        known.close_before
    } else if day_before == Some(known.day) {
        known.close
    } else {
        previous_close(snap, snap.trade.map_or(now, |t| t.time))
    };
    let days = USUAL_DAYS as f64;
    let usual = if day == known.day { known.usual } else { (known.usual * (days - 1.0) + known.volume) / days };
    Some(Stock {
        ticker,
        asset,
        price: snap.trade.map_or(bar.close, |t| t.price),
        before,
        day: bar,
        dollars: bar.volume * average.unwrap_or(bar.close),
        gap: if before > 0.0 { (bar.open / before - 1.0) * 100.0 } else { 0.0 },
        times: if usual > 0.0 { bar.volume / usual } else { 0.0 },
        lists: Vec::new(),
    })
}

fn list<'a>(
    all: &mut [Stock<'a>],
    name: &'static str,
    least: f64,
    by: impl Fn(&Stock<'a>) -> f64,
    fits: impl Fn(&Stock<'a>) -> bool,
) {
    let mut found: Vec<(usize, f64)> =
        all.iter().enumerate().filter(|(_, s)| fits(s) && by(s) > least).map(|(k, s)| (k, by(s))).collect();
    found.sort_by(|a, b| b.1.total_cmp(&a.1));
    found.iter().take(LIST_SIZE).for_each(|(k, _)| all[*k].lists.push(name));
}

/// The rows of the screener and the time of the newest trade there is.
pub fn screener_rows(
    usual: &[(String, Usual)],
    snapshots: &HashMap<String, Snapshot>,
    assets: &HashMap<&str, &Asset>,
    now: Time,
) -> (Vec<Json>, Time) {
    let mut as_of = 0;
    let mut stock = |(ticker, known): &'_ (String, Usual)| {
        let snap = snapshots.get(ticker)?;
        let (own, asset) = assets.get_key_value(ticker.as_str())?;
        let found = measured(own, known, snap, asset, now)?;
        as_of = as_of.max(snap.trade.map_or(found.day.time, |t| t.time));
        Some(found).filter(|s| s.dollars >= LEAST_TRADED)
    };
    let mut all: Vec<Stock> = usual.iter().filter_map(&mut stock).collect();
    list(&mut all, "active", 0.0, |s| s.dollars, |_| true);
    list(&mut all, "gainers", 0.0, Stock::change, Stock::is_mover);
    list(&mut all, "losers", 0.0, |s| -s.change(), Stock::is_mover);
    list(&mut all, "gaps", LEAST_GAP, |s| s.gap.abs(), Stock::is_mover);
    // Many times next to nothing is still nothing, so it has to be a stock that is traded on any day.
    let is_usual = |s: &Stock| s.is_mover() && s.dollars / s.times >= LEAST_TRADED;
    list(&mut all, "volume", LEAST_VOLUME, |s| s.times, is_usual);
    let row = |s: Stock| {
        object! {
            "s" => s.ticker, "x" => s.asset.exchange.as_str(), "n" => s.asset.name.as_str(), "p" => s.price,
            "pc" => s.before, "h" => s.day.high, "l" => s.day.low, "dv" => s.dollars, "gap" => s.gap, "rv" => s.times,
            "lists" => s.lists,
        }
    };
    (all.into_iter().filter(|s| !s.lists.is_empty()).map(row).collect(), as_of)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stock_time::Trade;
    use tickr_base::date::DAY;

    /// Midnight in New York, the day before and the day itself.
    const THURSDAY: Time = 1_792_036_800_000;
    const FRIDAY: Time = THURSDAY + DAY;

    fn bar(time: Time, open: f64, close: f64, volume: f64) -> Bar {
        Bar { time, open, high: open.max(close), low: open.min(close), close, volume, bought: f64::NAN }
    }

    fn usual() -> Usual {
        Usual { day: new_york_day(THURSDAY), close: 100.0, volume: 1e6, close_before: 90.0, usual: 1e6 }
    }

    fn snap(open: f64, close: f64, volume: f64, before: f64) -> Snapshot {
        let day = |bar| Some(DayBar { bar, average: None });
        Snapshot {
            trade: Some(Trade { price: close, time: FRIDAY + DAY / 2 }),
            day: day(bar(FRIDAY, open, close, volume)),
            before: day(bar(THURSDAY, before, before, 1.0)),
        }
    }

    fn rows(stocks: &[(&str, Usual, Snapshot)]) -> Vec<Json> {
        let assets: Vec<Asset> = stocks
            .iter()
            .map(|s| Asset { ticker: s.0.into(), name: format!("{} Inc.", s.0), exchange: "NASDAQ".into() })
            .collect();
        let by_ticker = assets.iter().map(|a| (a.ticker.as_str(), a)).collect();
        let known: Vec<(String, Usual)> = stocks.iter().map(|s| (s.0.to_string(), s.1)).collect();
        let snapshots = stocks.iter().map(|s| (s.0.to_string(), s.2)).collect();
        screener_rows(&known, &snapshots, &by_ticker, FRIDAY + DAY).0
    }

    fn told(row: &Json) -> String {
        let lists: Vec<&str> = row.get("lists").list().iter().filter_map(Json::text).collect();
        format!("{} {}", row.get("s").text().unwrap_or(""), lists.join(" "))
    }

    fn is_near(v: &Json, to: f64) -> bool {
        v.number().is_some_and(|v| (v - to).abs() < 1e-9)
    }

    #[test]
    fn the_average_is_of_the_days_before_the_latest() {
        let days = |n: i64, last: f64| -> Vec<Bar> {
            (0..n).map(|k| bar(THURSDAY + k * DAY, 1.0, k as f64, if k == n - 1 { last } else { 100.0 })).collect()
        };
        let u = Usual::of(&days(30, 9999.0)).expect("enough days");
        assert_eq!((u.usual, u.volume, u.close, u.close_before), (100.0, 9999.0, 29.0, 28.0));
        assert_eq!((Usual::of(&days(5, 1.0)), Usual::read(&u.json())), (None, Some(u)));
        let shares = ["AAPL", "BRK.B", "F", "GOOGL", "ABCDW", "ABCDU", "ABC.WS", "ABCDEF"];
        assert_eq!(shares.map(is_share), [true, true, true, true, false, false, false, false]);
    }

    #[test]
    fn each_stock_is_in_the_lists_it_belongs_to() {
        let all = rows(&[
            ("UP", usual(), snap(103.0, 110.0, 3e6, 100.0)),
            ("DOWN", usual(), snap(100.0, 95.0, 9e5, 100.0)),
            ("TINY", usual(), snap(150.0, 150.0, 100.0, 100.0)),
            ("PENNY", Usual { close: 0.5, ..usual() }, snap(0.6, 0.8, 9e6, 0.5)),
            ("ASLEEP", Usual { usual: 1000.0, volume: 1000.0, ..usual() }, snap(100.0, 100.1, 9e5, 100.0)),
        ]);
        let expected = ["UP active gainers gaps volume", "DOWN active losers", "PENNY active", "ASLEEP active gainers"];
        assert_eq!(all.iter().map(told).collect::<Vec<_>>(), expected);
        assert!(is_near(all[0].get("gap"), 3.0) && is_near(all[0].get("rv"), 3.0) && is_near(all[0].get("pc"), 100.0));
    }

    #[test]
    fn it_measures_the_same_whether_or_not_the_day_is_among_those_loaded() {
        let today = snap(103.0, 110.0, 3e6, 100.0);
        let later = Usual { day: new_york_day(FRIDAY), close: 110.0, volume: 3e6, close_before: 100.0, ..usual() };
        assert_eq!(rows(&[("A", later, today)]), rows(&[("A", usual(), today)]));
        // The day before is adjusted for a split here, and not in the snapshot.
        let split = &rows(&[("A", Usual { close: 50.0, ..usual() }, snap(51.0, 52.0, 2e6, 100.0))])[0];
        assert!(is_near(split.get("gap"), 2.0) && is_near(split.get("pc"), 50.0));
        let old = Usual { day: usual().day - 3, close: 7.0, ..usual() };
        assert!(is_near(rows(&[("A", old, today)])[0].get("pc"), 100.0));
    }

    #[test]
    fn a_list_keeps_its_strongest_hundred() {
        let names: Vec<String> = (0..250).map(|k| format!("S{k}")).collect();
        let stocks: Vec<(&str, Usual, Snapshot)> = names
            .iter()
            .enumerate()
            .map(|(k, name)| (name.as_str(), usual(), snap(100.0, 101.0 + k as f64 / 10.0, 1e6, 100.0)))
            .collect();
        let all = rows(&stocks);
        assert!(all.len() == 100 && all.iter().all(|r| r.get("p").number() > Some(115.0)));
    }

    #[test]
    fn volumes_are_loaded_once_a_day_and_kept() {
        let folder = std::env::temp_dir().join(format!("tickr-usual-{}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("a folder");
        let find = || Ok(Arc::new(vec![("AAA".to_string(), usual())]));
        let first = UsualVolumes::new(Some(&folder));
        assert!(first.known(FRIDAY).is_none() && first.load(FRIDAY, find).is_ok());
        assert!(first.load(FRIDAY, || panic!("it is known")).is_ok());
        crate::file::flush();
        let again = UsualVolumes::new(Some(&folder));
        assert_eq!(again.known(FRIDAY).map(|(s, is_todays)| (s[0].1, is_todays)), Some((usual(), true)));
        assert_eq!(again.known(FRIDAY + DAY).map(|k| k.1), Some(false));
        let _ = std::fs::remove_dir_all(folder);
    }
}
