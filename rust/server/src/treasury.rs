//! The US Treasury's yield curve on any day since 1990.

use crate::file::JsonFile;
use crate::web::{Reply, from_network, ok, refuse, wrong_method};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tickr_base::date::{Date, HOUR, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::cache::Cache;
use tickr_feed::time::{apart, now};
use tickr_feed::{lock, together};
use tickr_net::client::Request;
use tickr_net::server::{Asked, HttpError};

const FIRST_YEAR: i64 = 1990;
const KEPT: Time = HOUR;
const STALE: Time = 24 * HOUR;
const MOST_DATES: usize = 12;

/// The columns Treasury publishes, shortest first. It has added some over the years.
#[rustfmt::skip]
const COLUMNS: [&str; 14] = [
    "1 Mo", "1.5 Month", "2 Mo", "3 Mo", "4 Mo", "6 Mo", "1 Yr", "2 Yr", "3 Yr", "5 Yr", "7 Yr", "10 Yr", "20 Yr",
    "30 Yr",
];

type Day = (String, Vec<Option<f64>>);

#[derive(Clone)]
struct Year {
    at: Time,
    days: Arc<Vec<Day>>,
}

pub fn read_curves(csv: &str) -> Vec<Day> {
    let mut lines = csv.lines();
    let names: Vec<String> = lines.next().unwrap_or("").split(',').map(|s| s.replace('"', "").trim().into()).collect();
    let places = COLUMNS.map(|c| names.iter().position(|n| n == c));
    let day = |line: &str| {
        let fields: Vec<&str> = line.split(',').collect();
        let [month, day, year] = fields[0].split('/').collect::<Vec<&str>>()[..] else {
            return None;
        };
        let date = Date::parse(&format!("{year}-{month}-{day}")).filter(|_| fields[0].len() == 10)?;
        let value = |k: &Option<usize>| fields.get((*k)?)?.trim().parse().ok().filter(|v: &f64| v.is_finite());
        let yields: Vec<Option<f64>> = places.iter().map(value).collect();
        yields.iter().any(Option::is_some).then(|| (date.to_string(), yields))
    };
    let mut out: Vec<Day> = lines.filter_map(day).collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

pub struct Curves {
    folder: PathBuf,
    years: Mutex<BTreeMap<i64, Year>>,
    loading: Cache<Year, HttpError>,
}

fn this_year() -> i64 {
    Date::of(now()).year
}

impl Curves {
    pub fn new(data: &Path) -> Arc<Curves> {
        Arc::new(Curves { folder: data.join("rates"), years: Mutex::default(), loading: Cache::new(40) })
    }

    pub fn copies(&self) -> Vec<(String, Time)> {
        lock(&self.years).iter().map(|(year, held)| (format!("treasury:{year}"), held.at)).collect()
    }

    /// The curve of a day, or of the last one before it that has one.
    fn on(self: &Arc<Curves>, day: &str) -> Result<Option<Json>, HttpError> {
        let year = day[..4].parse::<i64>().unwrap_or(0).min(this_year());
        for year in ((year - 1).max(FIRST_YEAR)..=year).rev() {
            let days = self.year(year)?.days;
            if let Some((found, yields)) = days.iter().rev().find(|(d, _)| d.as_str() <= day) {
                let yields: Vec<Json> = yields.iter().map(|y| (*y).into()).collect();
                return Ok(Some(object! { "on" => day, "day" => found.as_str(), "yields" => yields }));
            }
        }
        Ok(None)
    }

    fn file(&self, year: i64) -> JsonFile {
        JsonFile::new(&self.folder, &format!("treasury-{year}.json"))
    }

    fn held(&self, year: i64) -> Option<Year> {
        if let Some(held) = lock(&self.years).get(&year) {
            return Some(held.clone());
        }
        let saved = self.file(year).read()?;
        let day = |v: &Json| {
            Some((v.at(0).text()?.to_string(), v.at(1).list().iter().map(Json::number).collect::<Vec<Option<f64>>>()))
        };
        let days = saved.get("days").list().iter().map(day).collect::<Option<Vec<Day>>>()?;
        let held = Year { at: saved.get("at").number()? as Time, days: Arc::new(days) };
        Some(lock(&self.years).entry(year).or_insert(held).clone())
    }

    fn year(self: &Arc<Curves>, year: i64) -> Result<Year, HttpError> {
        let Some(held) = self.held(year) else {
            return self.load(year);
        };
        // A year that was over when it was read doesn't change.
        let over = Date { year: year + 1, month: 1, day: 8 }.start();
        let age = now() - held.at;
        if held.at > over || age < KEPT {
            return Ok(held);
        }
        if age < STALE {
            let own = self.clone();
            apart(move || {
                let _ = own.load(year);
            });
            return Ok(held);
        }
        Ok(self.load(year).unwrap_or(held))
    }

    fn load(&self, year: i64) -> Result<Year, HttpError> {
        self.loading.get(&year.to_string(), 1000, || {
            let url = format!(
                "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/\
                 {year}/all?type=daily_treasury_yield_curve&field_tdr_date_value={year}&page&_format=csv"
            );
            let response = Request::get(url).send().map_err(from_network)?;
            // A new year has no file until its first curve is out.
            let is_unborn = response.status == 404 && year == this_year();
            if !response.is_ok() && !is_unborn {
                return refuse(502, format!("US Treasury: {}", response.status));
            }
            let days = if is_unborn { Vec::new() } else { read_curves(&response.text()) };
            if days.is_empty() && !is_unborn {
                return refuse(502, "US Treasury returned no data");
            }
            let at = now();
            let row = |(day, yields): &Day| {
                let yields: Vec<Json> = yields.iter().map(|y| (*y).into()).collect();
                Json::List(vec![day.as_str().into(), yields.into()])
            };
            let rows: Vec<Json> = days.iter().map(row).collect();
            self.file(year).write(&object! { "at" => at, "days" => rows });
            let loaded = Year { at, days: Arc::new(days) };
            lock(&self.years).insert(year, loaded.clone());
            Ok(loaded)
        })
    }

    pub fn answer(self: &Arc<Curves>, asked: &mut Asked) -> Reply {
        if asked.method != "GET" {
            return wrong_method();
        }
        let mut days: Vec<&str> = Vec::new();
        for day in asked.query.get("on").unwrap_or("").split(',') {
            if !days.contains(&day) {
                days.push(day);
            }
        }
        if days.len() > MOST_DATES || !days.iter().all(|d| d.len() == 10 && Date::parse(d).is_some()) {
            return refuse(400, "Invalid dates");
        }
        let curves = together(days.into_iter().map(|day| move || self.on(day)).collect());
        let curves = curves.into_iter().collect::<Result<Vec<Option<Json>>, HttpError>>()?;
        ok(curves.into_iter().flatten().collect::<Vec<Json>>())
    }
}
