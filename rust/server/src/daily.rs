//! Series that have one value a day, each from whoever publishes it, kept for when they don't answer.

use crate::cot::Cot;
use crate::file::JsonFile;
use crate::istanbul::{Bist, Bulletin};
use crate::web::{from_network, refuse};
use crate::wire::{bars_json, read_bars};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, HOUR, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::cache::Cache;
use tickr_feed::lock;
use tickr_feed::time::{apart, now};
use tickr_market::hours::us_stocks_trade;
use tickr_net::client::{Request, Response};
use tickr_net::deflate::unzip;
use tickr_net::server::HttpError;
use tickr_net::url::escape;

pub type DayBars = Result<Vec<Bar>, HttpError>;

const KEPT: Time = HOUR;
/// How old a copy may be for a page that would rather not wait.
const STALE: Time = 24 * HOUR;
const LARGEST_FILE: usize = 64 * 1024 * 1024;

/// Asks a site that turns away what doesn't look like a browser.
pub fn ask_site(who: &str, url: &str) -> Result<Response, HttpError> {
    let response = Request::get(url).with("User-Agent", "Mozilla/5.0 tickr").send().map_err(from_network)?;
    if response.is_ok() { Ok(response) } else { refuse(502, format!("{who}: {}", response.status)) }
}

/// A file of a zip archive, as text in the old Western alphabet.
pub fn file_in(archive: &[u8], name: Option<&str>) -> Option<String> {
    let files = unzip(archive, LARGEST_FILE)?;
    let (_, body) = files.into_iter().find(|(own, _)| name.is_none_or(|name| own == name))?;
    Some(body.into_iter().map(char::from).collect())
}

/// Bars from closes alone: each opens where the one before closed.
pub fn from_closes(closes: impl IntoIterator<Item = (Time, f64)>) -> Vec<Bar> {
    let mut before = None;
    let bar = |(time, close): (Time, f64)| {
        let open = before.replace(close).unwrap_or(close);
        Bar { time, open, high: open.max(close), low: open.min(close), close, volume: 0.0, bought: f64::NAN }
    };
    closes.into_iter().map(bar).collect()
}

fn figure(text: &str) -> Option<f64> {
    text.trim().parse().ok().filter(|v: &f64| v.is_finite())
}

/// FRED has values for some days these markets were shut. Left in, each would add a bar and shift every long average.
const US_STOCK_INDICES: [&str; 2] = ["NASDAQ100", "SP500"];

pub fn read_fred(csv: &str, series: &str) -> Vec<Bar> {
    let is_stocks = US_STOCK_INDICES.contains(&series);
    let close = |line: &str| {
        let (date, value) = line.trim().split_once(',')?;
        let t = Date::parse(date)?.start();
        let value = figure(value)?;
        (!is_stocks || us_stocks_trade(t)).then_some((t, value))
    };
    from_closes(csv.lines().skip(1).filter_map(close))
}

fn fred(series: &str) -> DayBars {
    let url = format!("https://fred.stlouisfed.org/graph/fredgraph.csv?id={}", escape(series));
    let response = Request::get(url).send().map_err(from_network)?;
    if !response.is_ok() {
        return refuse(502, format!("FRED: {}", response.status));
    }
    let bars = read_fred(&response.text(), series);
    if bars.is_empty() { refuse(502, "FRED returned no data") } else { Ok(bars) }
}

pub fn read_vix(csv: &str) -> Vec<Bar> {
    let bar = |line: &str| {
        let parts: Vec<&str> = line.trim().split(',').collect();
        let [date, open, high, low, close] = parts[..] else {
            return None;
        };
        let [month, day, year] = date.split('/').collect::<Vec<&str>>()[..] else {
            return None;
        };
        let time = Date::parse(&format!("{year}-{month}-{day}"))?.start();
        let price = |text| figure(text).filter(|v| *v > 0.0);
        let (open, high, low, close) = (price(open)?, price(high)?, price(low)?, price(close)?);
        Some(Bar { time, open, high, low, close, volume: 0.0, bought: f64::NAN })
    };
    csv.lines().skip(1).filter_map(bar).collect()
}

fn cboe(series: &str) -> DayBars {
    if series != "VIX" {
        return refuse(404, "Unknown series");
    }
    let url = "https://cdn-api.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv";
    let bars = read_vix(&ask_site("Cboe", url)?.text());
    if bars.is_empty() { refuse(502, "Cboe returned no data") } else { Ok(bars) }
}

/// What a euro was worth on a day in each currency.
pub type EuroRates = (Time, BTreeMap<String, f64>);

pub fn read_euro_rates(csv: &str) -> Vec<EuroRates> {
    let mut lines = csv.lines();
    let names: Vec<&str> = lines.next().unwrap_or("").split(',').map(str::trim).collect();
    let day = |line: &str| {
        let fields: Vec<&str> = line.split(',').collect();
        let t = Date::parse(fields[0])?.start();
        let rate = |(name, value): (&&str, &&str)| {
            let value = figure(value).filter(|v| *v > 0.0 && !name.is_empty())?;
            Some((name.to_string(), value))
        };
        Some((t, names.iter().zip(&fields).skip(1).filter_map(rate).collect()))
    };
    let mut days: Vec<EuroRates> = lines.filter_map(day).collect();
    days.sort_by_key(|(t, _)| *t);
    days
}

/// ICE's published formula for the US Dollar Index.
fn dollar_index(rate: impl Fn(&str) -> f64) -> f64 {
    let usd = rate("USD");
    [
        (usd, -0.576),
        (rate("JPY") / usd, 0.136),
        (usd / rate("GBP"), -0.119),
        (rate("CAD") / usd, 0.091),
        (rate("SEK") / usd, 0.042),
        (rate("CHF") / usd, 0.036),
    ]
    .iter()
    .fold(50.143_481_12, |v, (price, weight)| v * price.powf(*weight))
}

pub fn from_euro_rates(days: &[EuroRates], series: &str) -> Vec<Bar> {
    let close = |(t, rates): &EuroRates| {
        let rate = |name: &str| rates.get(name).copied().unwrap_or(f64::NAN);
        let value = if series == "DXY" { dollar_index(rate) } else { rate("KRW") / rate("USD") };
        (value.is_finite() && value > 0.0).then_some((*t, value))
    };
    from_closes(days.iter().filter_map(close))
}

struct MetalFund {
    ticker: &'static str,
    ounces: f64,
    fee: f64,
    since: &'static str,
}

/// A share of each fund began as a set weight of metal, and the fund pays its yearly fee out of that metal. So the
/// weight behind a share on any day is known, and the share's price divided by it is the price of an ounce. SLV's weight
/// is the one after its 10-for-1 split, as its split-adjusted prices are.
fn metal_fund(series: &str) -> Option<MetalFund> {
    match series {
        "GOLD" => Some(MetalFund { ticker: "GLD", ounces: 0.1, fee: 0.004, since: "2004-11-18" }),
        "SILVER" => Some(MetalFund { ticker: "SLV", ounces: 1.0, fee: 0.005, since: "2006-04-28" }),
        _ => None,
    }
}

pub fn ounce_prices(series: &str, shares: &[Bar]) -> Option<Vec<Bar>> {
    let fund = metal_fund(series)?;
    let since = Date::parse(fund.since)?.start();
    let bar = |b: &Bar| {
        let years = (b.time - since) as f64 / (365.25 * DAY as f64);
        let ounces = fund.ounces * (-fund.fee * years).exp();
        let price = |v: f64| tickr_base::number::round(v / ounces * 100.0) / 100.0;
        let (open, high, low, close) = (price(b.open), price(b.high), price(b.low), price(b.close));
        let time = b.time.div_euclid(DAY) * DAY;
        Bar { time, open, high, low, close, volume: 0.0, bought: f64::NAN }
    };
    Some(shares.iter().map(bar).collect())
}

/// Daily bars of a fund's shares. None while US stocks aren't connected.
pub type ShareBars = Box<dyn Fn(&str) -> Option<DayBars> + Send + Sync>;

#[derive(Clone)]
struct Held {
    at: Time,
    bars: Arc<Vec<Bar>>,
}

/// Every daily series, by its name: FRED's, or another source's after its own name and a colon.
pub struct Daily {
    held: Mutex<BTreeMap<String, Held>>,
    loading: Cache<Arc<Vec<Bar>>, HttpError>,
    folder: PathBuf,
    bist: Bist,
    bulletin: Bulletin,
    cot: Cot,
    euro: Cache<Arc<Vec<EuroRates>>, HttpError>,
    shares: ShareBars,
}

impl Daily {
    pub fn new(data: &Path, shares: ShareBars) -> Arc<Daily> {
        Arc::new(Daily {
            held: Mutex::default(),
            loading: Cache::new(64),
            folder: data.join("rates"),
            bist: Bist::new(data),
            bulletin: Bulletin::new(data),
            cot: Cot::default(),
            euro: Cache::new(1),
            shares,
        })
    }

    fn file(&self, series: &str) -> JsonFile {
        JsonFile::new(&self.folder, &format!("{}.json", escape(series)))
    }

    /// Which series are held, and since when.
    pub fn copies(&self) -> Vec<(String, Time)> {
        lock(&self.held).iter().map(|(series, held)| (series.clone(), held.at)).collect()
    }

    fn held(&self, series: &str) -> Option<Held> {
        if let Some(held) = lock(&self.held).get(series) {
            return Some(held.clone());
        }
        let saved = self.file(series).read()?;
        let held = Held { at: saved.get("at").number()? as Time, bars: Arc::new(read_bars(saved.get("bars"))?) };
        Some(lock(&self.held).entry(series.to_string()).or_insert(held).clone())
    }

    /// The series, from its source when the copy here is over an hour old. With `stale_ok` a copy of today is given at
    /// once and the source asked meanwhile.
    pub fn bars(self: &Arc<Daily>, series: &str, stale_ok: bool) -> Result<Arc<Vec<Bar>>, HttpError> {
        let held = self.held(series);
        let age = held.as_ref().map_or(Time::MAX, |h| now() - h.at);
        let Some(held) = held else {
            return self.load(series);
        };
        if age < KEPT {
            return Ok(held.bars);
        }
        if stale_ok && age < STALE {
            let (own, series) = (self.clone(), series.to_string());
            apart(move || {
                let _ = own.load(&series);
            });
            return Ok(held.bars);
        }
        // An old copy is better than none.
        Ok(self.load(series).unwrap_or(held.bars))
    }

    fn load(&self, series: &str) -> Result<Arc<Vec<Bar>>, HttpError> {
        // Only those who ask at the same time share one answer. How long it holds is decided above.
        self.loading.get(series, 1000, || {
            let bars = Arc::new(self.ask_source(series)?);
            let at = now();
            lock(&self.held).insert(series.to_string(), Held { at, bars: bars.clone() });
            self.file(series).write(&object! { "at" => at, "bars" => bars_json(&bars) });
            Ok(bars)
        })
    }

    fn ask_source(&self, series: &str) -> DayBars {
        let Some((source, name)) = series.split_once(':') else {
            return fred(series);
        };
        match source {
            "bist" => self.bist.bars(name),
            "bistfund" => self.bulletin.bars(name),
            "cboe" => cboe(name),
            "cot" => self.cot.bars(name),
            "ecb" => self.euro_bars(name),
            "ounce" => self.ounce_bars(name),
            _ => refuse(404, "Unknown series"),
        }
    }

    fn euro_bars(&self, series: &str) -> DayBars {
        if !matches!(series, "DXY" | "USDKRW") {
            return refuse(404, "Unknown series");
        }
        let days = self.euro.get("", KEPT, || {
            let url = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip";
            let archive = ask_site("ECB", url)?.body;
            let csv = file_in(&archive, Some("eurofxref-hist.csv")).unwrap_or_default();
            Ok(Arc::new(read_euro_rates(&csv)))
        })?;
        let bars = from_euro_rates(&days, series);
        if bars.is_empty() { refuse(502, "ECB returned no data") } else { Ok(bars) }
    }

    fn ounce_bars(&self, series: &str) -> DayBars {
        let Some(fund) = metal_fund(series) else {
            return refuse(404, "Unknown series");
        };
        let Some(shares) = (self.shares)(fund.ticker) else {
            return refuse(503, "Ounce prices before the perp need US stock data");
        };
        let bars = ounce_prices(series, &shares?).unwrap_or_default();
        if bars.is_empty() { refuse(502, format!("No {} bars", fund.ticker)) } else { Ok(bars) }
    }
}

/// Asks for JSON, giving up after `wait`.
pub fn ask_json(who: &str, url: &str, wait: Duration) -> Result<Json, HttpError> {
    let response = Request::get(url).within(wait).send().map_err(from_network)?;
    if !response.is_ok() {
        return refuse(502, format!("{who}: {}", response.status));
    }
    response.json().ok_or_else(|| HttpError::new(502, format!("{who} answered with something unreadable")))
}
