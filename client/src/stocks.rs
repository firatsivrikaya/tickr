//! US stocks through tickr's server, which holds the keys.

use crate::server::{Server, query, read};
use crate::stream::{ServerStream, Want};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, MINUTE, Time};
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::session::{Session, from_new_york, new_york_time};
use tickr_feed::cache::Slot;
use tickr_feed::screen::{AsOf, OnScreen, Row, Screened};
use tickr_feed::stocks::{Print, StockSource, Traded};
use tickr_feed::time::{after, apart, now};
use tickr_feed::{Ask, Bars, FeedError, Following, Link, OnTicker, Trouble, Unwanted, lock, since};
use tickr_market::phase::{Extended, Ticker};
use tickr_market::symbol::{Listing, Market, ticker_of};

const NOT_CONNECTED: &str = "Connect a free Alpaca account to chart US stocks. No deposit is needed.";
/// Charts that open together ask together: this long is waited for the others, and so many go in one request.
const GATHER: Duration = Duration::from_millis(30);
const MOST: usize = 100;

/// Whether the server has keys, and what is wrong with them if something is.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Status {
    pub is_configured: bool,
    pub is_sip: bool,
    pub error: Option<String>,
}

pub struct Problem {
    pub message: String,
    /// Whether giving other keys would mend it.
    pub needs_keys: bool,
}

type Table = Result<Arc<HashMap<String, Vec<Bar>>>, FeedError>;

/// Bars of one kind that several charts want.
struct Batch {
    tickers: Vec<String>,
    answer: Slot<Table>,
    timer: Option<Following>,
}

type BatchKind = (Interval, usize, bool, bool);

pub struct ServerStocks {
    pub server: Server,
    pub stream: Arc<ServerStream>,
    status: Mutex<Option<Status>>,
    batches: Mutex<HashMap<BatchKind, Batch>>,
    calendars: Mutex<HashMap<i64, Arc<Vec<Session>>>>,
    /// Calendars as they were saved last, and where to save new ones.
    saved: Mutex<Json>,
    save: Box<dyn Fn(&Json) + Send + Sync>,
    own: std::sync::Weak<ServerStocks>,
}

pub fn read_bars(list: &Json) -> Vec<Bar> {
    let bar = |b: &Json| {
        let at = |key| b.get(key).number().unwrap_or(f64::NAN);
        let (open, high, low, close) = (at("o"), at("h"), at("l"), at("c"));
        Bar { time: at("t") as Time, open, high, low, close, volume: at("v"), bought: f64::NAN }
    };
    list.list().iter().map(bar).collect()
}

/// A day of the market, from the evening before.
fn read_session(v: &Json) -> Option<Session> {
    let day = v.get("d").text()?;
    let at = |key: &str| new_york_time(day, v.get(key).text()?);
    let evening = from_new_york((Date::parse(day)?.days() - 1) * DAY + 20 * 60 * MINUTE);
    Some(Session {
        night_open: evening,
        pre_open: at("pre")?,
        open: at("o")?,
        close: at("c")?,
        post_close: at("post")?,
    })
}

pub fn read_ticker(id: &str, q: &Json) -> Ticker {
    let n = |key: &str| q.get(key).number();
    let price = n("p").unwrap_or(f64::NAN);
    Ticker {
        volume: n("v"),
        regular_close: n("rc"),
        time: n("t").map(|t| t as Time),
        extended: match q.get("x").text() {
            Some("pre") => Some(Extended::Pre),
            Some("post") => Some(Extended::Post),
            Some("overnight") => Some(Extended::Overnight),
            _ => None,
        },
        delayed: n("dl") == Some(1.0),
        ..since(id, price, n("pc").unwrap_or(f64::NAN), None)
    }
}

fn busy() -> FeedError {
    FeedError::new(Trouble::Busy, "Skipped while US stock data is busy.")
}

impl ServerStocks {
    /// `saved` are calendars known from before, and `save` is given them anew when they change.
    pub fn new(
        server: Server,
        stream: Arc<ServerStream>,
        saved: Json,
        save: impl Fn(&Json) + Send + Sync + 'static,
    ) -> Arc<ServerStocks> {
        Arc::new_cyclic(|own| ServerStocks {
            server,
            stream,
            status: Mutex::default(),
            batches: Mutex::default(),
            calendars: Mutex::default(),
            saved: Mutex::new(saved),
            save: Box::new(save),
            own: own.clone(),
        })
    }

    pub fn status(&self, is_fresh: bool) -> Status {
        if let Some(known) = lock(&self.status).clone().filter(|_| !is_fresh) {
            return known;
        }
        let Ok(v) = self.server.json("/api/us/status") else {
            return Status::default();
        };
        let status = Status {
            is_configured: v.get("configured").bool() == Some(true),
            is_sip: v.get("feed").text() == Some("sip"),
            error: v.get("error").text().map(str::to_string),
        };
        *lock(&self.status) = Some(status.clone());
        status
    }

    pub fn problem(&self) -> Option<Problem> {
        let status = self.status(true);
        if !status.is_configured {
            return Some(Problem { message: NOT_CONNECTED.to_string(), needs_keys: true });
        }
        status.error.map(|message| Problem { needs_keys: message.contains("keys"), message })
    }

    pub fn connect(&self, id: &str, secret: &str) -> Result<(), FeedError> {
        self.server.send("POST", "/api/us/keys", &object! { "keyId" => id, "secret" => secret })?;
        *lock(&self.status) = None;
        Ok(())
    }

    pub fn disconnect(&self) -> Result<(), FeedError> {
        self.server.send("DELETE", "/api/us/keys", &Json::Null)?;
        *lock(&self.status) = None;
        Ok(())
    }

    fn check(&self) -> Result<(), FeedError> {
        let is_there = self.status(false).is_configured;
        if is_there { Ok(()) } else { Err(FeedError::new(Trouble::Unavailable, NOT_CONNECTED)) }
    }

    /// Bars of the newest page, asked for together with whatever other charts want.
    fn batched(&self, ticker: &str, kind: BatchKind) -> Bars {
        let answer = {
            let mut all = lock(&self.batches);
            let batch = all.entry(kind).or_insert_with(|| {
                let own = self.own.clone();
                let send = move || {
                    if let Some(own) = own.upgrade() {
                        apart(move || own.send_batch(kind));
                    }
                };
                Batch { tickers: Vec::new(), answer: Slot::default(), timer: Some(after(GATHER, send)) }
            });
            if !batch.tickers.iter().any(|t| t == ticker) {
                batch.tickers.push(ticker.to_string());
            }
            let answer = batch.answer.clone();
            let is_full = batch.tickers.len() >= MOST;
            drop(all);
            if is_full {
                self.send_batch(kind);
            }
            answer
        };
        Ok(answer.wait()?.get(ticker).cloned().unwrap_or_default())
    }

    fn send_batch(&self, kind: BatchKind) {
        let Some(batch) = lock(&self.batches).remove(&kind) else {
            return;
        };
        let (interval, limit, background, dividends) = kind;
        let mut path = format!(
            "/api/us/bars/many?{}",
            query(&[
                ("symbols", &batch.tickers.join(",")),
                ("interval", &interval.to_string()),
                ("limit", &limit.to_string())
            ])
        );
        path += if background { "&background=1" } else { "" };
        path += if dividends { "&adjust=dividends" } else { "" };
        let load = || -> Table {
            let response = self.server.get(&path)?;
            if response.status == 204 {
                return Err(busy());
            }
            let found = read(Ok(response))?;
            let Json::Object(all) = found else {
                return Ok(Arc::default());
            };
            Ok(Arc::new(all.iter().map(|(ticker, bars)| (ticker.clone(), read_bars(bars))).collect()))
        };
        batch.answer.put(load());
        drop(batch.timer);
    }

    fn fetch_calendar(&self, year: i64) -> Result<Arc<Vec<Session>>, FeedError> {
        self.check()?;
        let list = self.server.json(&format!("/api/us/calendar?year={year}"))?;
        let sessions = Arc::new(list.list().iter().filter_map(read_session).collect::<Vec<Session>>());
        let mut saved = lock(&self.saved);
        if !matches!(&*saved, Json::Object(_)) {
            *saved = Json::Object(Vec::new());
        }
        saved.set(&year.to_string(), list);
        (self.save)(&saved);
        drop(saved);
        lock(&self.calendars).insert(year, sessions.clone());
        Ok(sessions)
    }

    /// Follows the screener's stocks. They are asked for again and again, as the free plan streams too few.
    pub fn screen(self: &Arc<Self>, on: OnScreen) -> Following {
        let stopped = Unwanted::default();
        let (own, is_stopped) = (self.clone(), stopped.clone());
        apart(move || own.keep_screening(&on, &is_stopped));
        Following::until(move || stopped.give_up())
    }

    fn keep_screening(&self, on: &OnScreen, stopped: &Unwanted) {
        const FRESH: u64 = 30;
        const STALE: u64 = 5 * 60;
        const LONGEST: u64 = 60;
        on(Screened::State(Link::Connecting));
        let mut retry = 2;
        while !stopped.is_given_up() {
            let found = self.server.json("/api/us/screener");
            if stopped.is_given_up() {
                return;
            }
            let wait = if let Ok(found) = found {
                retry = 2;
                let n = |key: &str| found.get(key).number().unwrap_or(0.0) as i64;
                let as_of = AsOf { time: n("asOf"), minutes_late: n("delayedMinutes") };
                let rows = found.get("rows").list().iter().filter_map(read_row);
                on(Screened::Rows(&rows.map(|r| (r.id.clone(), r)).collect(), None, Some(as_of)));
                on(Screened::State(Link::Open));
                let is_stale = now() - as_of.time > (20 + as_of.minutes_late) * MINUTE;
                if is_stale { STALE } else { FRESH }
            } else {
                on(Screened::State(Link::Closed));
                retry = (retry * 2).min(LONGEST);
                retry / 2
            };
            for _ in 0..wait * 4 {
                if stopped.is_given_up() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(250));
            }
        }
    }
}

fn read_row(w: &Json) -> Option<Row> {
    let n = |key: &str| w.get(key).number().unwrap_or(f64::NAN);
    let word = |key: &str| w.get(key).text().map(str::to_string);
    let (ticker, exchange) = (word("s")?, word("x")?);
    let (price, before) = (n("p"), n("pc"));
    let change = if before > 0.0 { price - before } else { 0.0 };
    Some(Row {
        id: format!("{exchange}:{ticker}"),
        base: ticker.clone(),
        ticker,
        quote: exchange,
        price,
        change,
        change_percent: if before > 0.0 { change / before * 100.0 } else { 0.0 },
        high: n("h"),
        low: n("l"),
        quote_volume: n("dv"),
        dollar_volume: n("dv"),
        gap: n("gap"),
        times_usual: n("rv"),
        name: word("n"),
        lists: w.get("lists").list().iter().filter_map(|l| l.text().map(str::to_string)).collect(),
        is_of_stock: false,
    })
}

impl StockSource for ServerStocks {
    fn bars(&self, ticker: &str, interval: Interval, ask: &Ask) -> Bars {
        self.check()?;
        let is_batched = match interval.unit {
            Unit::Minute => interval.count == 5,
            Unit::Hour | Unit::Day | Unit::Week | Unit::Month => interval.count == 1,
            _ => false,
        };
        if (ask.background || ask.batch) && ask.end.is_none() && is_batched {
            return self.batched(ticker, (interval, ask.count(), ask.background, ask.dividends));
        }
        let mut path = format!(
            "/api/us/bars?{}",
            query(&[("symbol", ticker), ("interval", &interval.to_string()), ("limit", &ask.count().to_string())])
        );
        path += &ask.end.map_or(String::new(), |end| format!("&end={end}"));
        path += if ask.background { "&background=1" } else { "" };
        path += if ask.regular_hours { "&hours=regular" } else { "" };
        path += if ask.dividends { "&adjust=dividends" } else { "" };
        let response = self.server.get(&path)?;
        if response.status == 204 {
            return Err(busy());
        }
        Ok(read_bars(&read(Ok(response))?))
    }

    fn calendar(&self, year: i64) -> Result<Vec<Session>, FeedError> {
        if let Some(known) = lock(&self.calendars).get(&year) {
            return Ok(known.to_vec());
        }
        let saved = lock(&self.saved).get(&year.to_string()).clone();
        if saved.list().is_empty() {
            return Ok(self.fetch_calendar(year)?.to_vec());
        }
        let sessions: Vec<Session> = saved.list().iter().filter_map(read_session).collect();
        lock(&self.calendars).insert(year, Arc::new(sessions.clone()));
        // A year that isn't over may have changed since, as for a day of mourning.
        if year >= Date::of(now()).year
            && let Some(own) = self.own.upgrade()
        {
            apart(move || _ = own.fetch_calendar(year));
        }
        Ok(sessions)
    }

    fn trades(&self, ticker: &str, on: Arc<dyn Fn(Traded) + Send + Sync>) -> Following {
        let (own, tell) = (ticker.to_string(), on.clone());
        let hear = move |list: &Json| {
            let of_it = list.list().iter().filter(|t| t.get("s").text() == Some(&own));
            let print = |t: &Json| {
                let n = |key: &str| t.get(key).number();
                Some(Print { price: n("p")?, size: n("v")?, time: n("t")? as Time })
            };
            let prints: Vec<Print> = of_it.filter_map(print).collect();
            if !prints.is_empty() {
                tell(Traded::Prints(&prints));
            }
        };
        let trades = self.stream.listen(vec![Want::Chart(ticker.to_string())], "trades", Arc::new(hear));
        let link = self.stream.on_link(Arc::new(move |link| on(Traded::State(link))));
        Following::all(vec![trades, link])
    }

    fn quotes(&self, symbols: &[String], on: OnTicker) -> Following {
        if symbols.is_empty() {
            return Following::none();
        }
        let ids: HashMap<String, String> = symbols.iter().map(|id| (ticker_of(id).into_owned(), id.clone())).collect();
        let wants = ids.keys().cloned().map(Want::Watch).collect();
        let hear = move |list: &Json| {
            for q in list.list() {
                if let Some(id) = q.get("s").text().and_then(|s| ids.get(s)) {
                    on(read_ticker(id, q));
                }
            }
        };
        self.stream.listen(wants, "quotes", Arc::new(hear))
    }

    fn search(&self, words: &str) -> Result<Vec<Listing>, FeedError> {
        if !self.status(false).is_configured {
            return Ok(Vec::new());
        }
        let found = self.server.json(&format!("/api/us/search?{}", query(&[("q", words.trim())])))?;
        let listing = |a: &Json| {
            let word = |key: &str| a.get(key).text().map(str::to_string);
            let (ticker, exchange) = (word("s")?, word("x")?);
            let id = format!("{exchange}:{ticker}");
            Some(Listing { id, ticker, exchange, market: Market::Us, name: word("n"), alias: None, note: None })
        };
        Ok(found.list().iter().filter_map(listing).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_begins_the_evening_before() {
        let v = Json::parse(r#"{"d":"2026-11-02","pre":"04:00","o":"09:30","c":"16:00","post":"20:00"}"#)
            .unwrap_or_default();
        let s = read_session(&v).expect("a session");
        let at = |day: &str, clock: &str| new_york_time(day, clock).expect("a time");
        // Summer time ended on the first.
        assert_eq!((s.night_open, s.open), (at("2026-11-01", "20:00"), at("2026-11-02", "09:30")));
        assert_eq!(s.post_close - s.pre_open, 16 * 60 * MINUTE);
    }
}
