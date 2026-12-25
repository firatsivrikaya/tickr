//! One live connection to Alpaca, which allows no more, shared by everyone who watches stocks. What it has no room for
//! is asked for in rounds.

use crate::alpaca::{Alpaca, Quote};
use crate::stock_time::Trade;
use crate::wire::read_time;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Condvar, Mutex, PoisonError, Weak};
use std::time::{Duration, Instant};
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::time::{after, apart};
use tickr_feed::{Following, lock};
use tickr_net::websocket::{Event, WebSocket};

const FLUSH: Duration = Duration::from_millis(100);
const LOOK: Duration = Duration::from_millis(50);
const CONNECT: Duration = Duration::from_secs(15);
const IDLE_CLOSE: Duration = Duration::from_secs(30);
/// How many of the requests Alpaca allows a minute the rounds may use.
const ROUNDS_PER_MINUTE: u64 = 80;

#[derive(Clone, Debug, PartialEq)]
pub struct StockTrade {
    pub ticker: String,
    pub trade: Trade,
    pub size: f64,
}

impl StockTrade {
    pub fn json(&self) -> Json {
        object! { "s" => self.ticker.as_str(), "p" => self.trade.price, "v" => self.size, "t" => self.trade.time }
    }
}

pub enum HubNews<'a> {
    Trades(&'a [StockTrade]),
    Quotes(&'a [Quote]),
}

type Hear = Arc<dyn Fn(HubNews) + Send + Sync>;

struct Listener {
    id: u64,
    /// Whose every trade it wants, and whose price.
    chart: HashSet<String>,
    watch: HashSet<String>,
    hear: Hear,
}

#[derive(Default)]
struct State {
    listeners: Vec<Listener>,
    next: u64,
    quotes: HashMap<String, Quote>,
    changed: HashSet<String>,
    trades: Vec<StockTrade>,
    nights: HashMap<String, Time>,
    flush: Option<Following>,
    is_connected: bool,
    is_polling: bool,
    /// Whether to begin the next round at once.
    is_hurried: bool,
    problem: Option<String>,
    is_closed: bool,
    last_warning: String,
}

impl State {
    /// The symbols wanted, those of charts first.
    fn wanted(&self) -> Vec<String> {
        let charts = self.listeners.iter().flat_map(|l| &l.chart);
        let watched = self.listeners.iter().flat_map(|l| &l.watch);
        crate::held_bars::unique(charts.chain(watched).cloned().collect())
    }

    fn is_watched(&self, ticker: &str) -> bool {
        self.listeners.iter().any(|l| l.watch.contains(ticker))
    }
}

pub struct Hub {
    alpaca: Arc<Alpaca>,
    state: Mutex<State>,
    hurry: Condvar,
}

/// How long to wait after a round that took so many requests.
fn round_wait(calls: usize) -> Duration {
    Duration::from_millis((calls as u64 * 60_000 / ROUNDS_PER_MINUTE).max(1000))
}

impl Hub {
    pub fn new(alpaca: Arc<Alpaca>) -> Arc<Hub> {
        Arc::new(Hub { alpaca, state: Mutex::default(), hurry: Condvar::new() })
    }

    /// Why stocks can't be followed, when they can't.
    pub fn problem(&self) -> Option<String> {
        lock(&self.state).problem.clone()
    }

    pub fn listen(
        self: &Arc<Hub>,
        chart: impl IntoIterator<Item = String>,
        watch: impl IntoIterator<Item = String>,
        hear: impl Fn(HubNews) + Send + Sync + 'static,
    ) -> Following {
        let (chart, watch): (HashSet<String>, HashSet<String>) =
            (chart.into_iter().collect(), watch.into_iter().collect());
        let hear: Hear = Arc::new(hear);
        let mut state = lock(&self.state);
        let known: Vec<Quote> = watch.iter().filter_map(|t| state.quotes.get(t)).cloned().collect();
        let id = state.next;
        state.next += 1;
        let is_watching = !watch.is_empty();
        state.listeners.push(Listener { id, chart, watch, hear: hear.clone() });
        let connects = !state.is_connected && state.problem.is_none() && !state.is_closed;
        state.is_connected |= connects;
        let polls = !state.is_polling && !state.is_closed;
        state.is_polling |= polls;
        state.is_hurried |= is_watching;
        drop(state);
        self.hurry.notify_all();
        if !known.is_empty() {
            hear(HubNews::Quotes(&known));
        }
        if connects {
            let own = self.clone();
            apart(move || own.stay_connected());
        }
        if polls {
            let own = self.clone();
            apart(move || own.keep_asking());
        }
        let own = Arc::downgrade(self);
        Following::until(move || {
            if let Some(own) = own.upgrade() {
                let mut state = lock(&own.state);
                state.listeners.retain(|l| l.id != id);
                let gone: Vec<String> = state.quotes.keys().filter(|t| !state.is_watched(t)).cloned().collect();
                gone.iter().for_each(|t| drop(state.quotes.remove(t)));
            }
        })
    }

    /// Stops for good, as when the keys change.
    pub fn close(&self) {
        let mut state = lock(&self.state);
        state.is_closed = true;
        state.listeners.clear();
        state.problem.get_or_insert_with(|| "Stock data connection closed.".to_string());
        drop(state);
        self.hurry.notify_all();
    }

    fn warn(&self, message: String) {
        let mut state = lock(&self.state);
        if state.last_warning != message {
            eprintln!("[stocks] {message}");
            state.last_warning = message;
        }
    }

    fn stay_connected(self: Arc<Hub>) {
        let mut attempt: u32 = 0;
        loop {
            if let Ok(mut socket) = WebSocket::connect(&self.alpaca.config.stream_url(), &[], CONNECT) {
                self.converse(&mut socket, &mut attempt);
                socket.close();
            }
            let until = Instant::now() + Duration::from_secs(1 << attempt.min(6)).min(Duration::from_secs(60));
            attempt += 1;
            loop {
                let mut state = lock(&self.state);
                if state.listeners.is_empty() || state.problem.is_some() {
                    state.is_connected = false;
                    return;
                }
                drop(state);
                if Instant::now() >= until {
                    break;
                }
                std::thread::sleep(LOOK);
            }
        }
    }

    fn converse(self: &Arc<Hub>, socket: &mut WebSocket, attempt: &mut u32) {
        let mut subscribed: HashSet<String> = HashSet::new();
        let mut is_known = false;
        let mut wanted_at = Instant::now();
        let mut pinged = Instant::now();
        loop {
            let state = lock(&self.state);
            if state.problem.is_some() {
                return;
            }
            let mut wanted = state.wanted();
            drop(state);
            if !wanted.is_empty() {
                wanted_at = Instant::now();
            } else if wanted_at.elapsed() >= IDLE_CLOSE {
                return;
            }
            if is_known {
                wanted.truncate(self.alpaca.config.stream_limit);
                let target: HashSet<String> = wanted.into_iter().collect();
                let change = |action: &str, of: Vec<&String>| {
                    let trades: Vec<&str> = of.into_iter().map(String::as_str).collect();
                    (!trades.is_empty()).then(|| object! { "action" => action, "trades" => trades }.to_string())
                };
                // First what is no longer wanted, to make room.
                let messages = [
                    change("unsubscribe", subscribed.difference(&target).collect()),
                    change("subscribe", target.difference(&subscribed).collect()),
                ];
                for message in messages.into_iter().flatten() {
                    if socket.send(&message).is_err() {
                        return;
                    }
                }
                subscribed = target;
            }
            if pinged.elapsed() >= IDLE_CLOSE {
                pinged = Instant::now();
                if socket.ping().is_err() {
                    return;
                }
            }
            let text = match socket.next(LOOK) {
                Ok(Event::Text(text)) => text,
                Ok(Event::Binary(_) | Event::Quiet) => continue,
                Ok(Event::Closed) | Err(_) => return,
            };
            for m in Json::parse(&text).unwrap_or_default().list() {
                match (m.get("T").text(), m.get("msg").text()) {
                    (Some("success"), Some("connected")) => {
                        let config = &self.alpaca.config;
                        let hello = object! {
                            "action" => "auth", "key" => config.key.as_str(), "secret" => config.secret.as_str(),
                        };
                        if socket.send(&hello.to_string()).is_err() {
                            return;
                        }
                    }
                    (Some("success"), Some("authenticated")) => {
                        is_known = true;
                        *attempt = 0;
                    }
                    (Some("error"), said) => self.hear_error(m.get("code").number(), said, attempt),
                    (Some("t"), _) => self.hear_trade(m),
                    _ => {}
                }
            }
        }
    }

    fn hear_error(&self, code: Option<f64>, said: Option<&str>, attempt: &mut u32) {
        let code = code.map_or(0, |c| c as i64);
        self.warn(format!("stream error {code}: {}", said.unwrap_or("")));
        let problem = match code {
            402 => "Alpaca no longer accepts your keys. Paste new ones.".to_string(),
            409 => {
                let feed = self.alpaca.config.feed();
                format!("Your Alpaca plan does not include the \"{feed}\" feed. Set ALPACA_FEED=iex.")
            }
            // Another session already holds the account's only connection.
            406 => {
                *attempt = (*attempt).max(5);
                return;
            }
            _ => return,
        };
        lock(&self.state).problem = Some(problem);
    }

    fn hear_trade(self: &Arc<Hub>, m: &Json) {
        let (ticker, price) = (m.get("S").text(), m.get("p").number());
        let time = m.get("t").text().and_then(read_time);
        let (Some(ticker), Some(price), Some(time)) = (ticker, price, time) else {
            return;
        };
        let size = m.get("s").number().unwrap_or(0.0);
        let part = self.alpaca.extended_part(time);
        let mut state = lock(&self.state);
        state.trades.push(StockTrade { ticker: ticker.to_string(), trade: Trade { price, time }, size });
        if let Some(quote) = state.quotes.get_mut(ticker).filter(|q| q.price != price) {
            (quote.price, quote.time, quote.part, quote.is_late) = (price, Some(time), part, false);
            state.changed.insert(ticker.to_string());
        }
        self.flush_soon(&mut state);
    }

    fn flush_soon(self: &Arc<Hub>, state: &mut State) {
        if state.flush.is_none() {
            let own: Weak<Hub> = Arc::downgrade(self);
            state.flush = Some(after(FLUSH, move || {
                if let Some(own) = own.upgrade() {
                    own.flush();
                }
            }));
        }
    }

    fn flush(&self) {
        let mut state = lock(&self.state);
        let flush = state.flush.take();
        let trades = std::mem::take(&mut state.trades);
        let changed = std::mem::take(&mut state.changed);
        let quotes: Vec<Quote> = changed.iter().filter_map(|t| state.quotes.get(t)).cloned().collect();
        let news = |l: &Listener| {
            let own: Vec<StockTrade> = trades.iter().filter(|t| l.chart.contains(&t.ticker)).cloned().collect();
            let quotes: Vec<Quote> = quotes.iter().filter(|q| l.watch.contains(&q.ticker)).cloned().collect();
            (l.hear.clone(), own, quotes)
        };
        let all: Vec<_> = state.listeners.iter().map(news).collect();
        drop(state);
        drop(flush);
        for (hear, trades, quotes) in all {
            if !trades.is_empty() {
                hear(HubNews::Trades(&trades));
            }
            if !quotes.is_empty() {
                hear(HubNews::Quotes(&quotes));
            }
        }
    }

    /// Asks for everyone's prices in rounds, until nobody wants any.
    fn keep_asking(self: Arc<Hub>) {
        loop {
            let mut state = lock(&self.state);
            state.is_hurried = false;
            let wanted = state.wanted();
            if wanted.is_empty() {
                state.is_polling = false;
                return;
            }
            drop(state);
            let calls = match self.alpaca.quotes(&wanted) {
                Ok((quotes, calls)) => {
                    self.take_in(quotes);
                    calls
                }
                Err(e) => {
                    self.warn(format!("snapshot poll failed: {}", e.message));
                    1
                }
            };
            let until = Instant::now() + round_wait(calls);
            let mut state = lock(&self.state);
            while !state.is_hurried && !state.is_closed {
                let Some(left) = until.checked_duration_since(Instant::now()).filter(|l| !l.is_zero()) else {
                    break;
                };
                state = self.hurry.wait_timeout(state, left).unwrap_or_else(PoisonError::into_inner).0;
            }
        }
    }

    fn take_in(self: &Arc<Hub>, quotes: Vec<Quote>) {
        let mut state = lock(&self.state);
        for q in quotes {
            // The live stream has no overnight trades, so a chart's forming overnight bar follows the overnight price.
            let night =
                q.time.filter(|t| q.part == Some("overnight") && *t > *state.nights.get(&q.ticker).unwrap_or(&0));
            if let Some(time) = night {
                state.nights.insert(q.ticker.clone(), time);
                let trade = Trade { price: q.price, time };
                state.trades.push(StockTrade { ticker: q.ticker.clone(), trade, size: 0.0 });
            }
            let is_same = state.quotes.get(&q.ticker).is_some_and(|own| {
                own.price == q.price && own.volume == q.volume && own.previous.to_bits() == q.previous.to_bits()
            });
            if state.is_watched(&q.ticker) && !is_same {
                state.changed.insert(q.ticker.clone());
                state.quotes.insert(q.ticker.clone(), q);
            }
        }
        self.flush_soon(&mut state);
    }
}
