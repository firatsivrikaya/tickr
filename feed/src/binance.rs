use crate::time::{after, apart, now};
use crate::wire::{Said, Speech, Wire};
use crate::{
    Ask, Bars, Feed, FeedError, Following, Live, OnLive, OnTicker, Start, Trouble, Unwanted, figure, lock, moment,
    since, together,
};
use std::cmp::Ordering;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::{MINUTE, Time};
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_market::symbol::{CRYPTO, Listing, Market, is_perpetual, pair_of, ticker_of};
use tickr_market::trades::Forming;
use tickr_net::client::{Request, Response};
use tickr_net::url::escape;

#[rustfmt::skip]
pub static NATIVES: [Interval; 16] = [
    Interval::new(1, Unit::Second), Interval::new(1, Unit::Minute), Interval::new(3, Unit::Minute),
    Interval::new(5, Unit::Minute), Interval::new(15, Unit::Minute), Interval::new(30, Unit::Minute),
    Interval::new(1, Unit::Hour), Interval::new(2, Unit::Hour), Interval::new(4, Unit::Hour),
    Interval::new(6, Unit::Hour), Interval::new(8, Unit::Hour), Interval::new(12, Unit::Hour),
    Interval::new(1, Unit::Day), Interval::new(3, Unit::Day), Interval::new(1, Unit::Week),
    Interval::new(1, Unit::Month),
];
pub const QUOTES: [&str; 7] = ["USDT", "USDC", "FDUSD", "BTC", "ETH", "EUR", "TRY"];
/// Everything pairs trade against.
#[rustfmt::skip]
const MONEY: [&str; 31] = [
    "USDT", "USDC", "FDUSD", "TUSD", "BUSD", "USDP", "USD1", "DAI", "BTC", "ETH", "BNB", "SOL", "XRP", "DOGE", "TRX",
    "EUR", "EURI", "TRY", "BRL", "ARS", "MXN", "COP", "JPY", "GBP", "AUD", "PLN", "RON", "CZK", "UAH", "ZAR", "IDR",
];

/// The coin and what it trades against, which is empty when that isn't known.
pub fn split_pair(pair: &str) -> (&str, &str) {
    let quotes = MONEY.iter().filter(|q| pair.len() > q.len() && pair.ends_with(**q));
    pair.split_at(pair.len() - quotes.map(|q| q.len()).max().unwrap_or(0))
}

/// Trades come far faster than they need drawing.
const FLUSH: Duration = Duration::from_millis(100);

fn limited() -> FeedError {
    FeedError::new(Trouble::Busy, "Binance asked for a pause. Retrying shortly.").with_status(429)
}

#[derive(Default)]
struct Spent {
    minute: i64,
    used: u32,
    paused_until: Time,
}

/// Counts what requests cost. After a 429 or 418 everything waits, since asking on regardless gets the address banned.
pub struct Meter {
    budget: u32,
    spent: Mutex<Spent>,
}

impl Meter {
    pub const fn new(budget: u32) -> Meter {
        Meter { budget, spent: Mutex::new(Spent { minute: 0, used: 0, paused_until: 0 }) }
    }

    pub fn take(&self, weight: u32, background: bool, now: Time) -> Result<(), FeedError> {
        let mut spent = lock(&self.spent);
        if now < spent.paused_until {
            return Err(limited());
        }
        let minute = now.div_euclid(MINUTE);
        if minute != spent.minute {
            (spent.minute, spent.used) = (minute, 0);
        }
        if background && spent.used + weight > self.budget {
            return Err(FeedError::new(Trouble::Busy, "Skipped while Binance requests are busy."));
        }
        spent.used += weight;
        Ok(())
    }

    pub fn pause(&self, seconds: i64, now: Time) {
        lock(&self.spent).paused_until = (now + seconds * 1000).max((now.div_euclid(MINUTE) + 1) * MINUTE);
    }
}

/// Binance's spot market or its futures.
pub struct Venue {
    pub rest: &'static str,
    pub stream: LazyLock<Wire>,
    pub depth_stream: LazyLock<Wire>,
    meter: Meter,
    klines_weight: fn(usize) -> u32,
    pub is_futures: bool,
    pub trades_weight: u32,
    pub depth_weight: u32,
    pub all_tickers_weight: u32,
    pub footprint_pages: usize,
}

fn subscribe(channels: &[&str], on: bool) -> Vec<String> {
    let method = if on { "SUBSCRIBE" } else { "UNSUBSCRIBE" };
    vec![object! { "method" => method, "params" => channels.to_vec(), "id" => 1.0 }.to_string()]
}

fn read(mut message: Json) -> Vec<(String, Json)> {
    let Some(channel) = message.get("stream").text().map(str::to_string) else {
        return Vec::new();
    };
    vec![(channel, message.take("data"))]
}

/// Binance takes 1,024 streams a connection and five messages a second.
const fn speech(url: &'static str) -> Speech {
    Speech {
        url,
        subscribe,
        read,
        ping: r#"{"method":"LIST_SUBSCRIPTIONS","id":2}"#,
        ping_every: Duration::from_secs(30),
        quiet: Duration::from_secs(40),
        most: 1000,
        batch: 200,
        pause: Duration::from_millis(250),
        repeats: false,
    }
}

const SPOT_STREAM: &str = "wss://stream.binance.com:9443/stream";

pub static SPOT: Venue = Venue {
    rest: "https://api.binance.com/api/v3",
    stream: LazyLock::new(|| Wire::new(speech(SPOT_STREAM))),
    depth_stream: LazyLock::new(|| Wire::new(speech(SPOT_STREAM))),
    meter: Meter::new(3000),
    klines_weight: |_| 2,
    is_futures: false,
    trades_weight: 4,
    depth_weight: 50,
    all_tickers_weight: 80,
    footprint_pages: 150,
};

/// Futures streams are split by path, order books on /public and the rest on /market. The wrong path accepts a
/// subscription but sends nothing.
pub static FUTURES: Venue = Venue {
    rest: "https://fapi.binance.com/fapi/v1",
    stream: LazyLock::new(|| Wire::new(speech("wss://fstream.binance.com/market/stream"))),
    depth_stream: LazyLock::new(|| Wire::new(speech("wss://fstream.binance.com/public/stream"))),
    meter: Meter::new(1200),
    klines_weight: |limit| match limit {
        0..100 => 1,
        100..500 => 2,
        500..=1000 => 5,
        _ => 10,
    },
    is_futures: true,
    trades_weight: 20,
    depth_weight: 20,
    all_tickers_weight: 40,
    footprint_pages: 40,
};

pub fn venue_of(symbol: &str) -> &'static Venue {
    if is_perpetual(&ticker_of(symbol)) { &FUTURES } else { &SPOT }
}

pub fn pair_for(symbol: &str) -> String {
    pair_of(&ticker_of(symbol)).to_string()
}

impl Venue {
    pub fn ask(&self, path: &str, weight: u32, background: bool) -> Result<Response, FeedError> {
        self.ask_at(&format!("{}/{path}", self.rest), weight, background)
    }

    pub fn ask_at(&self, url: &str, weight: u32, background: bool) -> Result<Response, FeedError> {
        self.meter.take(weight, background, now())?;
        let response = Request::get(url).send()?;
        if matches!(response.status, 418 | 429) {
            self.meter.pause(response.header("retry-after").and_then(|s| s.parse().ok()).unwrap_or(0), now());
            return Err(limited());
        }
        Ok(response)
    }

    pub fn json(&self, path: &str, weight: u32) -> Result<Json, FeedError> {
        let response = self.ask(path, weight, false)?;
        let failed = || {
            let message = format!("Binance {}", response.status);
            FeedError::new(Trouble::Unavailable, message).with_status(response.status)
        };
        if response.is_ok() { response.json().ok_or_else(failed) } else { Err(failed()) }
    }

    pub fn id(&self, pair: &str) -> String {
        format!("{CRYPTO}:{pair}{}", if self.is_futures { ".P" } else { "" })
    }

    fn day(&self, row: &Json) -> tickr_market::phase::Ticker {
        let id = self.id(row.get("symbol").text().unwrap_or(""));
        since(&id, figure(row.get("lastPrice")), figure(row.get("openPrice")), Some(figure(row.get("volume"))))
    }
}

pub fn is_reachable() -> bool {
    Request::get(format!("{}/ping", SPOT.rest)).send().is_ok_and(|r| r.is_ok())
}

fn bar(row: &Json) -> Bar {
    let at = |i| figure(row.at(i));
    let (open, high, low, close) = (at(1), at(2), at(3), at(4));
    Bar { time: moment(row.at(0)), open, high, low, close, volume: at(5), bought: at(9) }
}

#[derive(Default)]
pub struct Binance {
    pairs: Mutex<Option<Arc<Vec<String>>>>,
}

/// The forming bar, and the timer that shows what trades made of it.
#[derive(Default)]
struct Shown {
    forming: Forming,
    flush: Option<Following>,
}

impl Binance {
    fn list(&self) -> Result<Arc<Vec<String>>, FeedError> {
        if let Some(known) = &*lock(&self.pairs) {
            return Ok(known.clone());
        }
        let ask = |venue: &'static Venue, weight: u32| move || venue.json("ticker/price", weight);
        let mut answers = together(vec![ask(&SPOT, 4), ask(&FUTURES, 2)]).into_iter();
        let (spot, futures) = (answers.next().unwrap_or(Ok(Json::Null))?, answers.next().and_then(Result::ok));
        let name = |row: &Json| row.get("symbol").text().map(str::to_string);
        let mut all: Vec<String> = spot.list().iter().filter_map(name).collect();
        let is_complete = futures.is_some();
        let futures = futures.unwrap_or_default();
        let perpetual = futures.list().iter().filter_map(name).filter(|s| !s.contains('_'));
        all.extend(perpetual.map(|s| format!("{s}.P")));
        all.sort_unstable();
        let all = Arc::new(all);
        if is_complete {
            *lock(&self.pairs) = Some(all.clone());
        }
        Ok(all)
    }
}

impl Feed for Binance {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let venue = venue_of(symbol);
        let limit = ask.count();
        let mut path = format!("klines?symbol={}&interval={interval}&limit={limit}", escape(&pair_for(symbol)));
        if let Some(end) = ask.end {
            path.push_str(&format!("&endTime={end}"));
        }
        let response = venue.ask(&path, (venue.klines_weight)(limit), ask.background)?;
        let body = response.json().unwrap_or_default();
        if !response.is_ok() {
            let kind = if response.status == 400 { Trouble::NotFound } else { Trouble::Unavailable };
            let said = body.get("msg").text().map_or_else(|| format!("HTTP {}", response.status), str::to_string);
            return Err(FeedError::new(kind, format!("Binance: {said}")).with_status(response.status));
        }
        Ok(body.list().iter().map(bar).collect())
    }

    fn follow(&self, symbol: &str, interval: Interval, _start: Start, on: OnLive) -> Following {
        let venue = venue_of(symbol);
        let pair = pair_for(symbol).to_lowercase();
        let shown = Arc::new(Mutex::new(Shown::default()));
        let (own, tell) = (shown.clone(), on.clone());
        let bars = venue.stream.listen(&format!("{pair}@kline_{interval}"), move |said| match said {
            Said::State(link) => tell(Live::State(link)),
            Said::Data(data) => {
                let k = data.get("k");
                let at = |key| figure(k.get(key));
                let (open, high, low, close) = (at("o"), at("h"), at("l"), at("c"));
                let time = moment(k.get("t"));
                let bar = Bar { time, open, high, low, close, volume: at("v"), bought: at("V") };
                let mut shown = lock(&own);
                let settled = k.get("x").bool().unwrap_or(false);
                let (bar, next) = shown.forming.push(bar, moment(k.get("T")), moment(k.get("L")), settled);
                let flush = shown.flush.take();
                tell(Live::Bar(bar));
                if let Some(next) = next {
                    tell(Live::Bar(next));
                }
                drop(shown);
                drop(flush);
            }
        });
        let own = shown.clone();
        let trades = venue.stream.listen(&format!("{pair}@aggTrade"), move |said| {
            let Said::Data(t) = said else {
                return;
            };
            let mut shown = lock(&own);
            let changed = shown.forming.trade(figure(t.get("p")), moment(t.get("T")), moment(t.get("l")));
            if changed && shown.flush.is_none() {
                let (own, tell) = (own.clone(), on.clone());
                shown.flush = Some(after(FLUSH, move || {
                    let mut shown = lock(&own);
                    let flush = shown.flush.take();
                    if let Some(bar) = shown.forming.shown().filter(|_| flush.is_some()) {
                        tell(Live::Bar(bar));
                    }
                    drop(shown);
                    drop(flush);
                }));
            }
        });
        Following::until(move || {
            drop((bars, trades));
            let flush = lock(&shown).flush.take();
            drop(flush);
        })
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        let (futures, spot): (Vec<&String>, Vec<&String>) = symbols.iter().partition(|s| venue_of(s).is_futures);
        let pairs = |all: &[&String]| all.iter().map(|s| pair_for(s)).collect::<Vec<String>>();
        let (futures, spot) = (pairs(&futures), pairs(&spot));
        let stopped = Unwanted::default();
        let follow = |venue: &'static Venue, pair: &String| {
            let on = on.clone();
            venue.stream.listen(&format!("{}@miniTicker", pair.to_lowercase()), move |said| {
                if let Said::Data(t) = said {
                    let id = venue.id(t.get("s").text().unwrap_or(""));
                    on(since(&id, figure(t.get("c")), figure(t.get("o")), Some(figure(t.get("v")))));
                }
            })
        };
        let mut all: Vec<Following> = spot.iter().map(|p| follow(&SPOT, p)).collect();
        all.extend(futures.iter().map(|p| follow(&FUTURES, p)));
        let is_stopped = stopped.clone();
        apart(move || {
            let tell = |ticker| {
                if !is_stopped.is_given_up() {
                    on(ticker);
                }
            };
            if !spot.is_empty() {
                let weight = match spot.len() {
                    0..=20 => 2,
                    21..=100 => 40,
                    _ => 80,
                };
                let path = format!("ticker/24hr?symbols={}", escape(&Json::from(spot).to_string()));
                // What the stream says later stands in for an answer that didn't come.
                let rows = SPOT.json(&path, weight).unwrap_or_default();
                rows.list().iter().for_each(|row| tell(SPOT.day(row)));
            }
            // Futures give one symbol a request, or all of them at forty times the weight.
            for pair in futures {
                if let Ok(row) = FUTURES.json(&format!("ticker/24hr?symbol={}", escape(&pair)), 1) {
                    tell(FUTURES.day(&row));
                }
            }
        });
        Following::until(move || {
            stopped.give_up();
            drop(all);
        })
    }

    fn supports(&self, _symbol: &str, interval: Interval) -> bool {
        NATIVES.contains(&interval)
    }

    fn search(&self, query: &str) -> Result<Vec<Listing>, FeedError> {
        let query = query.trim().to_uppercase();
        let all = self.list()?;
        let mut found: Vec<(usize, &String)> =
            all.iter().filter(|t| t.contains(&query)).map(|t| (rank(t, &query), t)).collect();
        found.sort_by(|(a, x), (b, y)| a.cmp(b).then(x.len().cmp(&y.len())).then_with(|| x.cmp(y)));
        Ok(found.into_iter().take(50).map(|(_, ticker)| listing(ticker)).collect())
    }
}

/// Pairs that begin with what is looked for come first, then those of just that coin, then by what they trade against.
fn rank(ticker: &str, query: &str) -> usize {
    let pair = pair_of(ticker);
    let quote = QUOTES.iter().position(|q| pair.ends_with(q));
    let base = quote.map_or(pair, |k| &pair[..pair.len() - QUOTES[k].len()]);
    let starts = if ticker.starts_with(query) { 0 } else { 2000 };
    let is_coin = if base.cmp(query) == Ordering::Equal { 0 } else { 200 };
    starts + is_coin + 2 * quote.unwrap_or(QUOTES.len()) + usize::from(is_perpetual(ticker))
}

fn listing(ticker: &str) -> Listing {
    Listing {
        id: format!("{CRYPTO}:{ticker}"),
        ticker: ticker.to_string(),
        exchange: CRYPTO.to_string(),
        market: Market::Crypto,
        name: None,
        alias: None,
        note: is_perpetual(ticker).then(|| "Perpetual".to_string()),
    }
}
