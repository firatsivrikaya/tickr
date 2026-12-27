//! What US funds hold, from their reports to the SEC.

use crate::companies::{Fact, Sec, tidy};
use crate::web::{Reply, refuse, wrong_method};
use std::collections::HashMap;
use std::sync::Arc;
use tickr_base::date::{DAY, Date, HOUR, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::cache::Cache;
use tickr_feed::time::now;
use tickr_feed::together;
use tickr_market::symbol::{Market, Symbol};
use tickr_net::server::{Answer, Asked, HttpError};

const KEPT: Time = 12 * HOUR;
const MOST_KEPT: usize = 50;
const TOP: usize = 10;
const QUARTERS: i64 = 9;
const RECENT: i64 = 200;

#[derive(Clone, Debug, PartialEq)]
pub struct Holding {
    pub name: String,
    pub title: String,
    pub isin: String,
    pub value: f64,
    pub balance: f64,
    pub is_stock: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Report {
    pub name: String,
    pub as_of: String,
    pub net_assets: f64,
    pub holdings: Vec<Holding>,
}

fn decode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest.find(';').filter(|end| *end < 12);
        let known = end.and_then(|end| match &rest[1..end] {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            code => char::from_u32(code.strip_prefix('#')?.parse().ok()?),
        });
        match (known, end) {
            (Some(c), Some(end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}

/// What stands between a tag and its end.
fn between<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let (_, rest) = xml.split_once(&format!("<{name}>"))?;
    rest.split_once(&format!("</{name}>")).map(|(inside, _)| inside)
}

pub fn tag(xml: &str, name: &str) -> String {
    between(xml, name).filter(|t| !t.contains('<')).map(|t| decode(t.trim())).unwrap_or_default()
}

fn attribute(xml: &str, from: &str) -> String {
    let rest = xml.split_once(from).map(|(_, rest)| rest);
    rest.and_then(|r| r.split_once('"')).map_or(String::new(), |(value, _)| value.to_string())
}

pub fn read_report(xml: &str) -> Report {
    let number = |xml: &str, name: &str| tag(xml, name).parse().unwrap_or(0.0);
    let holding = |part: &str| {
        let part = part.split_once("</invstOrSec>")?.0;
        Some(Holding {
            name: tag(part, "name"),
            title: tag(part, "title"),
            isin: attribute(part, "<isin value=\""),
            value: number(part, "valUSD"),
            balance: number(part, "balance"),
            is_stock: tag(part, "assetCat") == "EC" && tag(part, "units") == "NS",
        })
    };
    Report {
        name: tag(xml, "seriesName"),
        as_of: tag(xml, "repPdDate"),
        net_assets: number(xml, "netAssets"),
        holdings: xml.split("<invstOrSec>").skip(1).filter_map(holding).collect(),
    }
}

#[rustfmt::skip]
const ENDINGS: [&str; 20] = [
    "INC", "INCORPORATED", "CORP", "CORPORATION", "CO", "COS", "COMPANY", "COMPANIES", "LTD", "LIMITED", "PLC", "NV",
    "SA", "AG", "SE", "HOLDING", "HOLDINGS", "GROUP", "THE", "LLC",
];

/// A company's name as it can be compared. Funds name a holding as they like ("Procter & Gamble Co/The") and the SEC adds
/// the state ("QUALCOMM INC/DE"), so punctuation, legal endings and anything after a slash are left out.
pub fn company_key(name: &str) -> String {
    let name = name.to_uppercase();
    let name = name.split('/').next().unwrap_or("").replace('&', " AND ");
    let plain: String =
        name.chars().map(|c| if c.is_ascii_uppercase() || c.is_ascii_digit() { c } else { ' ' }).collect();
    let words: Vec<&str> = plain.split_whitespace().collect();
    let mut out: Vec<&str> = Vec::new();
    let mut k = 0;
    while k < words.len() {
        let is_letter = |w: Option<&&str>| w.is_some_and(|w| w.len() == 1 && w.as_bytes()[0].is_ascii_uppercase());
        if matches!(words[k], "CLASS" | "CL") && is_letter(words.get(k + 1)) || words[k..].starts_with(&["N", "V"]) {
            k += 2;
            continue;
        }
        if !ENDINGS.contains(&words[k]) && words[k] != "LP" {
            out.push(words[k]);
        }
        k += 1;
    }
    out.join(" ")
}

/// What a company earned over its last four quarters. None when some are missing or they are old.
pub fn last_four_quarters(facts: &[Fact], today: i64) -> Option<f64> {
    let mut quarters: Vec<Fact> = facts.iter().filter(|f| f.is_quarter()).cloned().collect();
    for year in facts.iter().filter(|f| f.is_year()) {
        let is_inside = |q: &&Fact| q.start >= year.start.map(|s| s - 8) && q.end <= year.end + 8;
        let inside: Vec<&Fact> = quarters.iter().filter(is_inside).collect();
        if inside.len() != 3 || inside.iter().any(|q| (q.end - year.end).abs() < 8) {
            continue;
        }
        let start = inside.iter().map(|q| q.end).max();
        let value = year.value - inside.iter().map(|q| q.value).sum::<f64>();
        quarters.push(Fact { start, end: year.end, value, ..Fact::default() });
    }
    quarters.sort_by_key(|q| q.end);
    let four = &quarters[quarters.len().checked_sub(4)?..];
    let is_steady = four.windows(2).all(|w| (80..=100).contains(&(w[1].end - w[0].end)));
    let is_recent = today - four[3].end <= RECENT;
    (is_steady && is_recent).then(|| tidy(four.iter().map(|q| q.value).sum()))
}

pub fn summarize(symbol: &str, url: &str, report: &Report, eps: &HashMap<String, f64>) -> Json {
    let (mut value, mut earnings) = (0.0, 0.0);
    let mut weights: Vec<(&str, f64)> = Vec::new();
    let mut places: HashMap<&str, usize> = HashMap::new();
    for h in &report.holdings {
        let place = *places.entry(&h.name).or_insert_with(|| {
            weights.push((&h.name, 0.0));
            weights.len() - 1
        });
        weights[place].1 += h.value / report.net_assets;
        let known = eps.get(&company_key(&h.name)).filter(|_| h.is_stock && h.balance > 0.0);
        // Earnings above the price are another share class's, such as Berkshire's A against the B a fund holds.
        if let Some(own) = known.filter(|own| own.abs() * h.balance < h.value) {
            value += h.value;
            earnings += own * h.balance;
        }
    }
    let count = weights.len();
    weights.sort_by(|a, b| b.1.total_cmp(&a.1));
    let top = |(name, weight): &(&str, f64)| object! { "name" => *name, "weight" => *weight };
    object! {
        "symbol" => symbol,
        "name" => report.name.as_str(),
        "asOf" => report.as_of.as_str(),
        "url" => url,
        "count" => count as f64,
        "top" => weights.iter().take(TOP).map(top).collect::<Vec<Json>>(),
        "pe" => (earnings > 0.0).then(|| value / earnings),
        "covered" => if report.net_assets > 0.0 { value / report.net_assets } else { 0.0 },
    }
}

/// The calendar quarters and years the SEC groups figures by, back from now.
fn periods(now: Time) -> Vec<String> {
    let Date { year, month, .. } = Date::of(now);
    let quarter = year * 4 + (month - 1) / 3;
    let quarters = (0..QUARTERS).map(|k| format!("CY{}Q{}", (quarter - k) / 4, (quarter - k) % 4 + 1));
    quarters.chain([year, year - 1].map(|y| format!("CY{y}"))).collect()
}

type Table<T> = Cache<Arc<HashMap<String, T>>, HttpError>;

pub struct Funds {
    sec: Sec,
    series: Table<String>,
    eps: Table<f64>,
    all: Cache<Option<Json>, HttpError>,
}

impl Funds {
    pub fn new(contact: Option<&str>) -> Funds {
        Funds { sec: Sec::new(contact), series: Cache::new(1), eps: Cache::new(1), all: Cache::new(MOST_KEPT) }
    }

    fn series(&self, ticker: &str) -> Result<Option<String>, HttpError> {
        let all = self.series.get("", 2 * KEPT, || {
            let list = self.sec.json("https://www.sec.gov/files/company_tickers_mf.json")?;
            let list = list.filter(|l| l.has("data"));
            let list = list.ok_or_else(|| HttpError::new(502, "SEC EDGAR has no fund list right now."))?;
            let row = |r: &Json| Some((r.at(3).text()?.to_uppercase(), r.at(1).text()?.to_string()));
            Ok(Arc::new(list.get("data").list().iter().filter_map(row).collect()))
        })?;
        Ok(all.get(&ticker.to_uppercase()).cloned())
    }

    /// What every company earned a share, by its name.
    fn earnings(&self) -> Result<Arc<HashMap<String, f64>>, HttpError> {
        self.eps.get("", KEPT, || {
            let load = |period: &String| {
                let base = "https://data.sec.gov/api/xbrl/frames/us-gaap/EarningsPerShareDiluted/USD-per-shares";
                self.sec.json(&format!("{base}/{period}.json"))
            };
            let frames = together(periods(now()).iter().map(|p| move || load(p)).collect());
            let mut companies: HashMap<i64, (String, Vec<Fact>)> = HashMap::new();
            for frame in frames {
                for row in frame?.unwrap_or_default().get("data").list() {
                    let (Some(id), Some(fact)) = (row.get("cik").number(), Fact::read(row)) else {
                        continue;
                    };
                    let name = || (row.get("entityName").text().unwrap_or("").to_string(), Vec::new());
                    companies.entry(id as i64).or_insert_with(name).1.push(fact);
                }
            }
            let today = now().div_euclid(DAY);
            // None for a name that several companies share.
            let mut out: HashMap<String, Option<f64>> = HashMap::new();
            for (name, facts) in companies.values() {
                let value = last_four_quarters(facts, today);
                let key = company_key(name);
                if let Some(own) = out.get_mut(&key) {
                    *own = None;
                } else if value.is_some() {
                    out.insert(key, value);
                }
            }
            Ok(Arc::new(out.into_iter().filter_map(|(name, v)| Some((name, v?))).collect()))
        })
    }

    /// A fund's latest report, and where it is.
    pub fn report(&self, ticker: &str) -> Result<Option<(String, Report)>, HttpError> {
        let Some(series) = self.series(ticker)? else {
            return Ok(None);
        };
        let list = format!(
            "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={series}&type=NPORT-P&owner=include&count=10\
             &output=atom"
        );
        let atom = self.sec.get(&list)?.map(|r| r.text()).unwrap_or_default();
        let Some(url) = between(&atom, "filing-href") else {
            return Ok(None);
        };
        let folder = url.rsplit_once('/').map_or(url, |(folder, _)| folder);
        let report = self.sec.get(&format!("{folder}/primary_doc.xml"))?;
        Ok(report.map(|r| (url.to_string(), read_report(&r.text()))))
    }

    fn load(&self, symbol: &str) -> Result<Option<Json>, HttpError> {
        std::thread::scope(|s| {
            let eps = s.spawn(|| self.earnings());
            let found = self.report(&Symbol::read(symbol).ticker)?;
            let eps = eps.join().unwrap_or_else(|_| refuse(502, "SEC EDGAR has no earnings right now."))?;
            Ok(found.map(|(url, report)| summarize(symbol, &url, &report, &eps)))
        })
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        if asked.method != "GET" {
            return wrong_method();
        }
        let symbol = asked.query.get("symbol").unwrap_or("");
        if Symbol::read(symbol).market != Market::Us {
            return refuse(400, "Fund holdings are for US funds.");
        }
        let fund = self.all.get(symbol, KEPT, || self.load(symbol))?;
        Ok(fund.map_or_else(|| Answer::empty(204), |fund| Answer::ok(&fund)))
    }
}
