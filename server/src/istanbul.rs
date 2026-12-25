//! Borsa Istanbul's index and one of its funds. The exchange's own files hold only a day each, so every day seen is
//! kept, and the series outlive their sources.

use crate::daily::{DayBars, ask_site, file_in};
use crate::file::JsonFile;
use crate::web::refuse;
use crate::wire::{bar_json, read_bar};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, HOUR, Time, weekday};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::cache::Cache;
use tickr_feed::time::now;
use tickr_feed::{lock, together};
use tickr_net::client::Request;
use tickr_net::server::HttpError;

const KEPT: Time = HOUR;

fn figure(text: &str) -> Option<f64> {
    text.trim().parse().ok().filter(|v: &f64| v.is_finite())
}

/// Reads `24-12-2026` or `24/12/2026`.
fn read_day(text: &str) -> Option<Time> {
    let [day, month, year] = text.trim().split(['-', '/']).collect::<Vec<&str>>()[..] else {
        return None;
    };
    Date::parse(&format!("{year}-{month}-{day}")).map(Date::start)
}

/// What is known of the index on a day. Only the days since the exchange's own file was first read have more than a
/// close.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct IndexDay {
    pub close: f64,
    /// What a dollar cost in lira.
    pub rate: Option<f64>,
    pub open: Option<f64>,
    pub high: Option<f64>,
    pub low: Option<f64>,
}

impl IndexDay {
    fn read(v: &Json) -> Option<IndexDay> {
        let at = |key| v.get(key).number();
        Some(IndexDay { close: at("c")?, rate: at("r"), open: at("o"), high: at("h"), low: at("l") })
    }

    fn json(&self) -> Json {
        let mut out = object! { "c" => self.close };
        for (key, value) in [("r", self.rate), ("o", self.open), ("h", self.high), ("l", self.low)] {
            if let Some(value) = value {
                out.set(key, value);
            }
        }
        out
    }
}

/// The index's closes, which a broker gives beside any share's.
pub fn read_history(body: &Json) -> Vec<(Time, IndexDay)> {
    let day = |row: &Json| {
        let above = |key| row.get(key).number().filter(|v| *v > 0.0);
        let day = IndexDay { close: above("END_DEGER")?, rate: above("DD_DEGER"), ..IndexDay::default() };
        Some((read_day(row.get("HGDG_TARIH").text()?)?, day))
    };
    body.get("value").list().iter().filter_map(day).collect()
}

/// The index's row of the exchange's own file: date, close, open, low, high.
pub fn read_official(csv: &str) -> Option<(Time, IndexDay)> {
    let row: Vec<&str> =
        csv.lines().map(|l| l.split(';').collect()).find(|f: &Vec<&str>| f.get(1) == Some(&"XU100"))?;
    let price = |k: usize| figure(row.get(k)?).filter(|v| *v > 0.0);
    let (close, open, low, high) = (price(6)?, price(7)?, price(8)?, price(9)?);
    let day = IndexDay { close, rate: None, open: Some(open), high: Some(high), low: Some(low) };
    Some((read_day(row.get(5)?)?, day))
}

/// Bars in lira, or in dollars by the last rate known on each day.
pub fn index_bars(days: &BTreeMap<Time, IndexDay>, in_dollars: bool) -> Vec<Bar> {
    let (mut out, mut before, mut rate) = (Vec::new(), None, None);
    for (time, d) in days {
        rate = d.rate.or(rate);
        let k = if in_dollars { rate.map(|r| 1.0 / r) } else { Some(1.0) };
        let Some(k) = k else {
            continue;
        };
        let open = d.open.or(before).unwrap_or(d.close);
        let high = d.high.unwrap_or(open.max(d.close));
        let low = d.low.unwrap_or(open.min(d.close));
        let (open, high, low, close) = (open * k, high * k, low * k, d.close * k);
        out.push(Bar { time: *time, open, high, low, close, volume: 0.0, bought: f64::NAN });
        before = Some(d.close);
    }
    out
}

pub struct Bist {
    file: JsonFile,
    days: Mutex<BTreeMap<Time, IndexDay>>,
    fresh: Cache<(), HttpError>,
}

fn history() -> Result<Vec<(Time, IndexDay)>, HttpError> {
    let Date { year, month, day } = Date::of(now() + DAY);
    let url = format!(
        "https://www.isyatirim.com.tr/_layouts/15/Isyatirim.Website/Common/Data.aspx/HisseTekil\
         ?hisse=THYAO&startdate=01-01-2016&enddate={day:02}-{month:02}-{year}"
    );
    Ok(read_history(&ask_site("İş Yatırım", &url)?.json().unwrap_or_default()))
}

fn official() -> Result<Vec<(Time, IndexDay)>, HttpError> {
    let archive = ask_site("Borsa Istanbul", "https://www.borsaistanbul.com/datum/PayEndeksleri.zip")?.body;
    let csv = file_in(&archive, Some("FiyatEndeksleri_PriceIndices.csv")).unwrap_or_default();
    Ok(read_official(&csv).into_iter().collect())
}

impl Bist {
    pub fn new(data: &Path) -> Bist {
        let file = JsonFile::new(data, "bist.json");
        let saved = file.read().unwrap_or_default();
        let day = |(t, v): &(String, Json)| Some((t.parse().ok()?, IndexDay::read(v)?));
        let days = saved.get("days").entries().iter().filter_map(day).collect();
        Bist { file, days: Mutex::new(days), fresh: Cache::new(1) }
    }

    pub fn bars(&self, series: &str) -> DayBars {
        if !matches!(series, "XU100" | "XU100USD") {
            return refuse(404, "Unknown series");
        }
        self.fresh.get("", KEPT, || {
            self.refresh();
            Ok(())
        })?;
        let bars = index_bars(&lock(&self.days), series == "XU100USD");
        if bars.is_empty() { refuse(502, "No BIST data yet") } else { Ok(bars) }
    }

    /// Takes in what either source gives. One that doesn't answer leaves the days as they are.
    fn refresh(&self) {
        let mut answers = together(vec![history as fn() -> _, official]).into_iter();
        let mut next = || answers.next().and_then(Result::ok).unwrap_or_default();
        let (history, official) = (next(), next());
        let mut days = lock(&self.days);
        let before = days.clone();
        for (t, day) in history {
            let own = days.entry(t).or_insert(day);
            own.rate = day.rate.or(own.rate);
            // The exchange's own close stands.
            if own.open.is_none() {
                own.close = day.close;
            }
        }
        for (t, day) in official {
            let rate = days.get(&t).and_then(|own| own.rate);
            days.insert(t, IndexDay { rate, ..day });
        }
        if *days != before {
            let entries = days.iter().map(|(t, d)| (t.to_string(), d.json())).collect();
            self.file.write(&object! { "days" => Json::Object(entries) });
        }
    }
}

const ISTANBUL: Time = 3 * HOUR;
/// How long after a day a missing bulletin means there was no trading.
const SETTLED: Time = 3 * DAY;
const AT_ONCE: usize = 8;
const SAVE_EVERY: usize = 50;

/// The fund's row of a bulletin, found by the English header's names, whose places have moved over the years. None when
/// the bulletin can't be read, and Some(None) when the fund isn't in it.
pub fn read_bulletin(csv: &str, code: &str) -> Option<Option<Bar>> {
    let head = csv.lines().find(|l| l.starts_with("TRADE DATE;"))?;
    let head: Vec<&str> = head.split(';').collect();
    let place = |name: &str| head.iter().position(|h| *h == name);
    let (date, series, volume) =
        (place("TRADE DATE")?, place("INSTRUMENT SERIES CODE")?, place("TOTAL TRADED VOLUME")?);
    let (open, high) = (place("OPENING PRICE")?, place("HIGHEST PRICE")?);
    let (low, close) = (place("LOWEST PRICE")?, place("CLOSING PRICE")?);
    let row = csv.lines().map(|l| l.split(';').collect()).find(|f: &Vec<&str>| f.get(series) == Some(&code));
    let Some(row) = row else {
        return Some(None);
    };
    let above = |k: usize| row.get(k).and_then(|v| figure(v)).filter(|v| *v > 0.0);
    let time = row.get(date).and_then(|d| Date::parse(d)).map(Date::start);
    let (Some(time), Some(close)) = (time, above(close)) else {
        return Some(None);
    };
    let open = above(open).unwrap_or(close);
    let high = above(high).unwrap_or(0.0).max(open).max(close);
    let low = above(low).unwrap_or(f64::INFINITY).min(open).min(close);
    Some(Some(Bar { time, open, high, low, close, volume: above(volume).unwrap_or(0.0), bought: f64::NAN }))
}

/// A day of the fund: its bar, or None for one without trading.
type FundDays = BTreeMap<Time, Option<Bar>>;

pub struct Bulletin {
    folder: PathBuf,
    days: Mutex<Option<FundDays>>,
    fresh: Cache<(), HttpError>,
}

const FUND: (&str, &str, &str) = ("ZPX30", "ZPX30.F", "2020-03-02");

fn fund_day(t: Time, today: Time) -> Option<Option<Bar>> {
    let Date { year, month, day } = Date::of(t);
    let folder = format!("https://www.borsaistanbul.com/data/thb/{year}/{month:02}");
    let url = format!("{folder}/thb{year}{month:02}{day:02}1.zip");
    let response = Request::get(url).with("User-Agent", "Mozilla/5.0 tickr").send().ok()?;
    if response.status == 404 {
        return (today - t >= SETTLED).then_some(None);
    }
    let csv = file_in(&response.body, None).filter(|_| response.is_ok())?;
    read_bulletin(&csv, FUND.1)
}

impl Bulletin {
    pub fn new(data: &Path) -> Bulletin {
        Bulletin { folder: data.to_path_buf(), days: Mutex::default(), fresh: Cache::new(1) }
    }

    fn file(&self) -> JsonFile {
        JsonFile::new(&self.folder, &format!("bist-{}.json", FUND.0))
    }

    fn saved(&self) -> FundDays {
        let saved = self.file().read().unwrap_or_default();
        let day =
            |(t, v): &(String, Json)| Some((t.parse().ok()?, if v.is_null() { None } else { Some(read_bar(v)?) }));
        saved.get("days").entries().iter().filter_map(day).collect()
    }

    fn save(&self, days: &FundDays) {
        let entries = days.iter().map(|(t, b)| (t.to_string(), b.as_ref().map(bar_json).into())).collect();
        self.file().write(&object! { "days" => Json::Object(entries) });
    }

    pub fn bars(&self, ticker: &str) -> DayBars {
        if ticker != FUND.0 {
            return refuse(404, "Unknown series");
        }
        self.fresh.get("", KEPT, || {
            self.refresh();
            Ok(())
        })?;
        let bars: Vec<Bar> = lock(&self.days).iter().flat_map(|days| days.values().flatten().copied()).collect();
        if bars.is_empty() { refuse(502, "No Borsa Istanbul data yet") } else { Ok(bars) }
    }

    fn refresh(&self) {
        let today = (now() + ISTANBUL).div_euclid(DAY) * DAY;
        let mut held = lock(&self.days);
        let days = held.get_or_insert_with(|| self.saved());
        let listed = Date::parse(FUND.2).map_or(today, Date::start);
        let is_missing = |t: &Time| !matches!(weekday(t.div_euclid(DAY)), 0 | 6) && !days.contains_key(t);
        let missing: Vec<Time> = (listed..=today).step_by(DAY as usize).filter(is_missing).collect();
        drop(held);
        let (next, unsaved) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let work = || {
            while let Some(t) = missing.get(next.fetch_add(1, Ordering::Relaxed)) {
                let Some(day) = fund_day(*t, today) else {
                    continue;
                };
                if let Some(days) = &mut *lock(&self.days) {
                    days.insert(*t, day);
                    if unsaved.fetch_add(1, Ordering::Relaxed) % SAVE_EVERY == SAVE_EVERY - 1 {
                        self.save(days);
                    }
                }
            }
        };
        together(vec![work; AT_ONCE]);
        if let Some(days) = lock(&self.days).as_ref().filter(|_| unsaved.load(Ordering::Relaxed) > 0) {
            self.save(days);
        }
    }
}
