//! What Alpaca knows of stocks besides their prices: news, dividends, splits, which there are, and which move.

use crate::alpaca::{Alpaca, query};
use crate::config::DATA_URL;
use crate::line::For;
use crate::market::{self, Usual};
use crate::news_alert::Story;
use crate::stock_time::{Snapshot, read_raw_bar};
use crate::wire::{day_text, read_time};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, HOUR, MINUTE, SECOND, Time, iso_text};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::session::new_york_day;
use tickr_feed::cache::Cache;
use tickr_feed::time::{apart, now};
use tickr_feed::together;
use tickr_net::server::HttpError;

const EXCHANGES: [&str; 5] = ["NASDAQ", "NYSE", "ARCA", "AMEX", "BATS"];
const KEPT: usize = 300;
const MOST_PAGES: usize = 20;
const BATCH: usize = 100;
const MOST_FOUND: usize = 50;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asset {
    pub ticker: String,
    pub name: String,
    pub exchange: String,
}

impl Asset {
    pub fn json(&self) -> Json {
        object! { "s" => self.ticker.as_str(), "n" => self.name.as_str(), "x" => self.exchange.as_str() }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Dividend {
    pub ex_date: String,
    pub amount: f64,
    pub paid: Option<String>,
    pub is_special: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct StockSplit {
    pub date: String,
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Actions {
    pub dividends: Vec<Dividend>,
    pub splits: Vec<StockSplit>,
}

impl Dividend {
    fn read(v: &Json) -> Option<Dividend> {
        Some(Dividend {
            ex_date: v.get("ex_date").text()?.to_string(),
            amount: v.get("rate").number()?,
            paid: v.get("payable_date").text().map(str::to_string),
            is_special: v.get("special").bool() == Some(true),
        })
    }

    fn json(&self) -> Json {
        let mut out = object! { "d" => self.ex_date.as_str(), "a" => self.amount };
        if let Some(paid) = &self.paid {
            out.set("pay", paid.as_str());
        }
        if self.is_special {
            out.set("special", true);
        }
        out
    }
}

pub fn dividends_json(all: &[Dividend]) -> Json {
    Json::List(all.iter().map(Dividend::json).collect())
}

impl Actions {
    pub fn splits_json(&self) -> Json {
        let split = |s: &StockSplit| object! { "d" => s.date.as_str(), "from" => s.from, "to" => s.to };
        Json::List(self.splits.iter().map(split).collect())
    }

    pub fn json(&self) -> Json {
        object! { "dividends" => dividends_json(&self.dividends), "splits" => self.splits_json() }
    }
}

/// Something of each of several stocks.
pub type ByTicker<T> = Vec<(String, Arc<T>)>;

type Read<T> = Cache<Arc<T>, HttpError>;

pub(crate) struct Kept {
    assets: Read<Vec<Asset>>,
    actions: Read<Actions>,
    dividends: Read<Vec<Dividend>>,
    news: Cache<Json, HttpError>,
    newest: Cache<Json, HttpError>,
    screener: Cache<Json, HttpError>,
    closes: Read<HashMap<String, f64>>,
}

impl Default for Kept {
    fn default() -> Kept {
        Kept {
            assets: Cache::new(1),
            actions: Cache::new(KEPT),
            dividends: Cache::new(KEPT),
            news: Cache::new(KEPT),
            newest: Cache::new(20),
            screener: Cache::new(1),
            closes: Cache::new(20),
        }
    }
}

/// Text without the marks of a web page.
pub fn plain_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find(['<', '&']) {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let is_tag = rest.starts_with('<');
        let end = rest.find(if is_tag { '>' } else { ';' });
        match end {
            Some(end) if is_tag => rest = &rest[end + 1..],
            Some(end) if entity(&rest[1..end]).is_some() => {
                out.extend(entity(&rest[1..end]));
                rest = &rest[end + 1..];
            }
            _ => {
                out.push_str(&rest[..1]);
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out.split_whitespace().collect::<Vec<&str>>().join(" ")
}

fn entity(name: &str) -> Option<char> {
    let lower = name.to_ascii_lowercase();
    match lower.as_str() {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        _ => {
            let code = lower.strip_prefix('#')?;
            let code = match code.strip_prefix('x') {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => code.parse().ok()?,
            };
            char::from_u32(code).filter(|c| *c != '\0')
        }
    }
}

fn story(v: &Json) -> Option<Json> {
    let headline = v.get("headline").text().filter(|h| !h.is_empty())?;
    let url = v.get("url").text().filter(|u| u.starts_with("http://") || u.starts_with("https://"))?;
    let source = v.get("source").text().unwrap_or("");
    let first = source.chars().next().map(|c| c.to_uppercase().collect::<String>()).unwrap_or_default();
    let source = first + source.get(1..).unwrap_or("");
    let symbols: Vec<Json> = v.get("symbols").list().to_vec();
    Some(object! {
        "id" => v.get("id").clone(), "t" => v.get("created_at").text().and_then(read_time),
        "headline" => plain_text(headline), "summary" => plain_text(v.get("summary").text().unwrap_or("")),
        "source" => source, "url" => url, "symbols" => symbols,
    })
}

/// Each batch of symbols goes back as far as its page does, so only what is newer than where the shortest of them ends
/// is whole.
fn newest_of(pages: Vec<(Vec<Json>, bool)>) -> Json {
    let time = |s: &Json| s.get("t").number().unwrap_or(0.0);
    let id = |s: &Json| s.get("id").number().unwrap_or(0.0);
    let ends = pages.iter().filter(|(_, has_more)| *has_more).filter_map(|(all, _)| all.last().map(time));
    let whole = ends.fold(f64::NEG_INFINITY, f64::max);
    let has_more = pages.iter().any(|(_, has_more)| *has_more);
    let mut all: Vec<Json> = Vec::new();
    let mut seen: HashSet<i64> = HashSet::new();
    for s in pages.into_iter().flat_map(|(all, _)| all) {
        if time(&s) >= whole && seen.insert(id(&s) as i64) {
            all.push(s);
        }
    }
    all.sort_by(|a, b| time(b).total_cmp(&time(a)).then(id(b).total_cmp(&id(a))));
    object! { "stories" => all, "more" => has_more }
}

fn told_story(v: &Json) -> Option<Story> {
    let word = |key: &str| v.get(key).text().unwrap_or("").to_string();
    Some(Story {
        id: v.get("id").number()? as i64,
        time: v.get("t").number()? as Time,
        symbols: v.get("symbols").list().iter().filter_map(|s| s.text().map(str::to_string)).collect(),
        headline: word("headline"),
        summary: word("summary"),
        source: word("source"),
        url: word("url"),
    })
}

impl Alpaca {
    pub fn assets(&self) -> Result<Arc<Vec<Asset>>, HttpError> {
        self.reads.assets.get("", 12 * HOUR, || {
            let url = format!("{}/v2/assets?status=active&asset_class=us_equity", self.config.trading_url);
            let asset = |v: &Json| {
                let text = |key: &str| v.get(key).text().map(str::to_string);
                let exchange = text("exchange").filter(|x| EXCHANGES.contains(&x.as_str()))?;
                let is_tradable = v.get("tradable").bool() == Some(true);
                is_tradable.then_some(Asset { ticker: text("symbol")?, name: text("name")?, exchange })
            };
            Ok(Arc::new(self.line.get(&url, &For::SOMEONE)?.list().iter().filter_map(asset).collect()))
        })
    }

    pub fn search(&self, words: &str) -> Result<Vec<Asset>, HttpError> {
        let words = words.to_uppercase();
        let assets = self.assets()?;
        let rank = |a: &Asset| {
            let name = a.name.to_uppercase();
            if a.ticker == words {
                Some(0)
            } else if a.ticker.starts_with(&words) {
                Some(1)
            } else if name.starts_with(&words) {
                Some(2)
            } else {
                name.contains(&words).then_some(3)
            }
        };
        let mut found: Vec<(i32, &Asset)> = assets.iter().filter_map(|a| Some((rank(a)?, a))).collect();
        found.sort_by_key(|(rank, a)| (*rank, a.ticker.len(), a.ticker.clone()));
        Ok(found.into_iter().take(MOST_FOUND).map(|(_, a)| a.clone()).collect())
    }

    pub fn listed(&self, tickers: &[String]) -> Result<Vec<Asset>, HttpError> {
        Ok(self.assets()?.iter().filter(|a| tickers.contains(&a.ticker)).cloned().collect())
    }

    pub fn news(&self, ticker: &str) -> Result<Json, HttpError> {
        self.reads.news.get(ticker, 2 * MINUTE, || {
            let pairs = [("symbols", ticker), ("limit", "40"), ("sort", "desc")];
            let body = self.line.get(&format!("{DATA_URL}/v1beta1/news?{}", query(&pairs)), &For::SOMEONE)?;
            Ok(Json::List(body.get("news").list().iter().filter_map(story).collect()))
        })
    }

    /// The newest about any of them, up to a moment, and whether there is more before that.
    pub fn news_of(&self, tickers: &[String], before: Option<Time>) -> Result<Json, HttpError> {
        let load = || {
            let page = |some: &[String]| {
                let (names, end) = (some.join(","), before.map(iso_text));
                let mut pairs = vec![("symbols", names.as_str()), ("limit", "50"), ("sort", "desc")];
                pairs.extend(end.as_deref().map(|end| ("end", end)));
                let body = self.line.get(&format!("{DATA_URL}/v1beta1/news?{}", query(&pairs)), &For::SOMEONE)?;
                let stories: Vec<Json> = body.get("news").list().iter().filter_map(story).collect();
                Ok((stories, body.get("next_page_token").text().is_some()))
            };
            let pages = together(tickers.chunks(100).map(|some| move || page(some)).collect());
            Ok(newest_of(pages.into_iter().collect::<Result<_, HttpError>>()?))
        };
        if before.is_some() {
            return load();
        }
        let mut names = tickers.to_vec();
        names.sort();
        self.reads.newest.get(&names.join(","), 2 * MINUTE, load)
    }

    /// Everything written about any of them since a moment.
    pub fn news_since(&self, tickers: &[String], since: Time) -> Result<Vec<Story>, HttpError> {
        let mut out: Vec<Story> = Vec::new();
        for some in tickers.chunks(100) {
            let (names, start) = (some.join(","), iso_text(since));
            let pairs = [("symbols", names.as_str()), ("start", &start), ("limit", "50"), ("sort", "asc")];
            let base = format!("{DATA_URL}/v1beta1/news?{}", query(&pairs));
            let mut url = base.clone();
            for _ in 0..6 {
                let body = self.line.get(&url, &For::LATER)?;
                for s in body.get("news").list().iter().filter_map(story).filter_map(|s| told_story(&s)) {
                    if !out.iter().any(|known| known.id == s.id) {
                        out.push(s);
                    }
                }
                let Some(token) = body.get("next_page_token").text() else { break };
                url = format!("{base}&{}", query(&[("page_token", token)]));
            }
        }
        Ok(out)
    }

    /// Goes through the pages of corporate actions.
    fn corporate_actions(&self, pairs: &[(&str, &str)], mut read: impl FnMut(&Json)) -> Result<(), HttpError> {
        let base = format!("{DATA_URL}/v1/corporate-actions?{}", query(pairs));
        let mut url = base.clone();
        for _ in 0..MOST_PAGES {
            let body = self.line.get(&url, &For::LATER)?;
            read(body.get("corporate_actions"));
            let Some(token) = body.get("next_page_token").text() else {
                break;
            };
            url = format!("{base}&{}", query(&[("page_token", token)]));
        }
        Ok(())
    }

    /// Dividends of the last year and a bit, with those declared for up to a year ahead: without an end date Alpaca
    /// leaves out the ones not yet paid.
    pub fn dividends(&self, tickers: &[String]) -> Result<ByTicker<Vec<Dividend>>, HttpError> {
        let kept = &self.reads.dividends;
        let missing: Vec<&String> = tickers.iter().filter(|t| !kept.has(t)).collect();
        for batch in missing.chunks(BATCH) {
            let mut found = self.load_dividends(batch)?;
            for ticker in batch {
                let own = Arc::new(found.remove(*ticker).unwrap_or_default());
                let _ = kept.get(ticker, 6 * HOUR, || Ok(own));
            }
        }
        let one = |t: &String| Ok((t.clone(), kept.held(t).unwrap_or_else(|| Ok(Arc::default()))?));
        tickers.iter().map(one).collect()
    }

    fn load_dividends(&self, tickers: &[&String]) -> Result<HashMap<String, Vec<Dividend>>, HttpError> {
        let symbols = tickers.iter().map(|t| t.as_str()).collect::<Vec<&str>>().join(",");
        let (start, end) = (day_text(now() - 400 * DAY), day_text(now() + 365 * DAY));
        let pairs = [
            ("symbols", symbols.as_str()),
            ("types", "cash_dividend"),
            ("start", &start),
            ("end", &end),
            ("limit", "1000"),
        ];
        let mut out: HashMap<String, Vec<Dividend>> = HashMap::new();
        self.corporate_actions(&pairs, |found| {
            for v in found.get("cash_dividends").list() {
                if let (Some(ticker), Some(dividend)) = (v.get("symbol").text(), Dividend::read(v)) {
                    out.entry(ticker.to_string()).or_default().push(dividend);
                }
            }
        })?;
        Ok(out)
    }

    pub fn actions(&self, ticker: &str) -> Result<Arc<Actions>, HttpError> {
        let load =
            || self.load_actions(&[ticker.to_string()]).map(|mut all| Arc::new(all.remove(ticker).unwrap_or_default()));
        self.reads.actions.get(ticker, DAY, load)
    }

    /// Those of several stocks, without the ones that can't be had.
    pub fn actions_many(&self, tickers: &[String]) -> ByTicker<Actions> {
        let kept = &self.reads.actions;
        let missing: Vec<String> = tickers.iter().filter(|t| !kept.has(t)).cloned().collect();
        for batch in missing.chunks(BATCH) {
            let Ok(mut found) = self.load_actions(batch) else {
                continue;
            };
            for ticker in batch {
                let own = Arc::new(found.remove(ticker).unwrap_or_default());
                let _ = kept.get(ticker, DAY, || Ok(own));
            }
        }
        tickers.iter().filter_map(|t| Some((t.clone(), kept.held(t)?.ok()?))).collect()
    }

    /// When each ticker's stock began to trade, by the month.
    fn listings(&self, tickers: &[String]) -> Result<HashMap<String, Time>, HttpError> {
        let symbols = tickers.join(",");
        let pairs = [
            ("symbols", symbols.as_str()),
            ("timeframe", "1Month"),
            ("start", "2015-01-01T00:00:00Z"),
            ("limit", "10000"),
            ("sort", "asc"),
            ("feed", "sip"),
        ];
        let base = format!("{DATA_URL}/v2/stocks/bars?{}", query(&pairs));
        let (mut out, mut url) = (HashMap::new(), base.clone());
        loop {
            let body = self.line.get(&url, &For::LATER)?;
            for (ticker, bars) in body.get("bars").entries() {
                if let Some(first) = bars.at(0).get("t").text().and_then(read_time) {
                    out.entry(ticker.clone()).or_insert(first);
                }
            }
            let Some(token) = body.get("next_page_token").text() else {
                return Ok(out);
            };
            url = format!("{base}&{}", query(&[("page_token", token)]));
        }
    }

    fn load_actions(&self, tickers: &[String]) -> Result<BTreeMap<String, Actions>, HttpError> {
        let (symbols, start) = (tickers.join(","), day_text(now() - 3650 * DAY));
        let types = "cash_dividend,forward_split,reverse_split";
        let pairs = [("symbols", symbols.as_str()), ("types", types), ("start", &start), ("limit", "1000")];
        let mut out: BTreeMap<String, Actions> = tickers.iter().map(|t| (t.clone(), Actions::default())).collect();
        let (listed, found) = std::thread::scope(|s| {
            let listed = s.spawn(|| self.listings(tickers).unwrap_or_default());
            let found = self.corporate_actions(&pairs, |found| {
                for v in found.get("cash_dividends").list() {
                    let own = v.get("symbol").text().and_then(|t| out.get_mut(t));
                    if let (Some(own), Some(dividend)) = (own, Dividend::read(v)) {
                        own.dividends.push(dividend);
                    }
                }
                for v in [found.get("forward_splits"), found.get("reverse_splits")].into_iter().flat_map(Json::list) {
                    let own = v.get("symbol").text().and_then(|t| out.get_mut(t));
                    let (from, to) = (v.get("old_rate").number(), v.get("new_rate").number());
                    if let (Some(own), Some(from), Some(to), Some(date)) = (own, from, to, v.get("ex_date").text()) {
                        own.splits.push(StockSplit { date: date.to_string(), from, to });
                    }
                }
            });
            (listed.join().unwrap_or_default(), found)
        });
        found?;
        // Corporate actions go by ticker, so a reused one brings an earlier stock's.
        for (ticker, own) in &mut out {
            let since = day_text(listed.get(ticker).copied().unwrap_or(0));
            own.dividends.retain(|d| d.ex_date >= since);
            own.dividends.sort_by(|a, b| a.ex_date.cmp(&b.ex_date));
            own.splits.retain(|s| s.date >= since);
            own.splits.sort_by(|a, b| a.date.cmp(&b.date));
        }
        Ok(out)
    }

    pub fn screener(self: &Arc<Alpaca>) -> Result<Json, HttpError> {
        self.reads.screener.get("", 30 * SECOND, || self.load_screener())
    }

    fn load_screener(self: &Arc<Alpaca>) -> Result<Json, HttpError> {
        let assets = self.assets()?;
        let usual = match self.usual.known(now()) {
            Some((stocks, true)) => stocks,
            // Yesterday's will do while today's load.
            Some((stocks, false)) => {
                let own = self.clone();
                apart(move || drop(own.load_usual()));
                stocks
            }
            None => self.load_usual()?,
        };
        let by_ticker: HashMap<&str, &Asset> = assets.iter().map(|a| (a.ticker.as_str(), a)).collect();
        let tickers: Vec<&str> = usual.iter().map(|(ticker, _)| ticker.as_str()).collect();
        let snapshots = self.market_snapshots(&tickers)?;
        let (rows, as_of) = market::screener_rows(&usual, &snapshots, &by_ticker, now());
        let delay = if self.config.is_sip { 0.0 } else { 15.0 };
        Ok(object! { "asOf" => as_of, "delayedMinutes" => delay, "rows" => rows })
    }

    /// Of the whole market: the live feed of one exchange sees only a few percent of what is traded.
    pub fn market_snapshots(&self, tickers: &[&str]) -> Result<HashMap<String, Snapshot>, HttpError> {
        let feed = if self.config.is_sip { "sip" } else { "delayed_sip" };
        let batch = |some: &[&str]| self.snapshots(&some.join(","), feed, &For::SOMEONE);
        let mut out = HashMap::new();
        for found in together(tickers.chunks(market::BATCH).map(|some| move || batch(some)).collect()) {
            out.extend(found?.iter().map(|(s, snap)| (s.clone(), *snap)));
        }
        Ok(out)
    }

    /// The last close up to the end of a day, adjusted for the splits since.
    pub fn closes_on(&self, tickers: &[&str], day: Date) -> Result<Arc<HashMap<String, f64>>, HttpError> {
        let (text, today) = (iso_text(day.start())[..10].to_string(), new_york_day(now()));
        self.reads.closes.get(&format!("{text}|{today}|{}", tickers.len()), DAY, || {
            let start = iso_text(day.start() - 10 * DAY)[..10].to_string();
            let days = self.market_days(tickers, &start, Some(&format!("{text}T23:59:59Z")))?;
            Ok(Arc::new(days.into_iter().filter_map(|(ticker, bars)| Some((ticker, bars.last()?.close))).collect()))
        })
    }

    /// The daily bars of many stocks, in the order they came.
    fn market_days(
        &self,
        tickers: &[&str],
        start: &str,
        end: Option<&str>,
    ) -> Result<Vec<(String, Vec<Bar>)>, HttpError> {
        let names = tickers.join(",");
        let mut pairs = vec![
            ("symbols", names.as_str()),
            ("timeframe", "1Day"),
            ("adjustment", "split"),
            ("feed", "sip"),
            ("limit", "10000"),
            ("start", start),
        ];
        pairs.extend(end.map(|end| ("end", end)));
        let base = format!("{DATA_URL}/v2/stocks/bars?{}", query(&pairs));
        let mut url = base.clone();
        let mut out: Vec<(String, Vec<Bar>)> = Vec::new();
        let mut places: HashMap<String, usize> = HashMap::new();
        loop {
            let body = self.line.get(&url, &For::LATER)?;
            for (ticker, bars) in body.get("bars").entries() {
                let k = *places.entry(ticker.clone()).or_insert_with(|| {
                    out.push((ticker.clone(), Vec::new()));
                    out.len() - 1
                });
                out[k].1.extend(bars.list().iter().filter_map(read_raw_bar));
            }
            let Some(token) = body.get("next_page_token").text() else { break };
            url = format!("{base}&{}", query(&[("page_token", token)]));
        }
        Ok(out)
    }

    /// A month of every share's days.
    fn load_usual(&self) -> Result<market::Stocks, HttpError> {
        let time = now();
        self.usual.load(time, || {
            let assets = self.assets()?;
            let tickers: Vec<&str> = assets.iter().map(|a| a.ticker.as_str()).filter(|t| market::is_share(t)).collect();
            let start = iso_text(time - 2 * market::USUAL_DAYS as Time * DAY)[..10].to_string();
            let mut out = Vec::new();
            for some in tickers.chunks(market::BATCH) {
                let days = self.market_days(some, &start, None)?;
                let usual =
                    |(ticker, bars): (String, Vec<Bar>)| Some((ticker, Usual::of(&bars).filter(Usual::is_traded)?));
                out.extend(days.into_iter().filter_map(usual));
            }
            Ok(Arc::new(out))
        })
    }
}
