//! US stocks as a feed: Alpaca's history, with a forming bar made from its trades.

use crate::alpaca::{Alpaca, BarAsk, Quote};
use crate::hub::{Hub, HubNews, StockTrade};
use crate::line::{For, Gone};
use crate::stock_time::TradingDay;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, MINUTE, Time};
use tickr_base::interval::{Interval, Zone};
use tickr_base::session::Session;
use tickr_feed::time::{after, apart, every, now};
use tickr_feed::{
    Ask, Bars, Feed, FeedError, Following, Link, Live, OnLive, OnTicker, Start, Trouble, Unwanted, lock, since,
};
use tickr_market::bars::is_intraday;
use tickr_market::phase::{Extended, Ticker};
use tickr_market::symbol::{Listing, Market, ticker_of};
use tickr_market::trades::Aggregator;
use tickr_net::server::HttpError;

/// Trading days to know ahead.
const AHEAD: Time = 40 * DAY;
const RETRY: Time = MINUTE;
/// The official close and the day's real volume reach the whole market's history this long after trading ends.
const SETTLES: Time = 16 * MINUTE;
/// How long trades wait for the bar so far.
const HOLD: Duration = Duration::from_secs(3);
/// History has a minute's trades once the minute is over.
const PUBLISHED: Duration = Duration::from_secs(75);

#[derive(Clone)]
pub struct StockFeed {
    pub alpaca: Arc<Alpaca>,
    pub hub: Arc<Hub>,
}

pub fn feed_error(e: HttpError) -> FeedError {
    let kind = match e.status {
        400 | 404 => Trouble::NotFound,
        429 => Trouble::Busy,
        _ => Trouble::Unavailable,
    };
    FeedError::new(kind, e.message).with_status(e.status)
}

/// A stock's quote as a ticker of the symbol it was asked for by.
pub fn ticker(id: &str, q: &Quote) -> Ticker {
    Ticker {
        volume: q.volume,
        regular_close: q.regular,
        time: q.time,
        extended: match q.part {
            Some("pre") => Some(Extended::Pre),
            Some("post") => Some(Extended::Post),
            Some("overnight") => Some(Extended::Overnight),
            _ => None,
        },
        delayed: q.is_late,
        ..since(id, q.price, q.previous, None)
    }
}

impl StockFeed {
    fn trading_sessions(&self, from: Time, to: Time) -> Result<Vec<Session>, FeedError> {
        let mut out = Vec::new();
        for year in Date::of(from).year..=Date::of(to).year {
            out.extend(self.alpaca.calendar(year).map_err(feed_error)?.iter().map(TradingDay::session));
        }
        Ok(out)
    }

    fn latest(&self, symbol: &str, interval: Interval) -> Option<Bar> {
        let ask = Ask { regular_hours: true, ..Ask::latest(1) };
        self.bars(symbol, interval, &ask).ok()?.last().copied()
    }
}

/// A bar being made from trades. They say nothing of the part of it that passed before they were followed, so they wait
/// for the bar so far, or one begun midway would take the place of the whole one on the chart.
struct Making {
    feed: StockFeed,
    symbol: String,
    interval: Interval,
    aggregator: Aggregator,
    held: Option<Vec<StockTrade>>,
    sessions: Vec<Session>,
    /// How far ahead the sessions are known.
    known_to: Time,
    stopped: Unwanted,
    on: OnLive,
}

type Shared = Arc<Mutex<Making>>;

impl Making {
    /// Whether a trade then belongs on the chart: one of the regular hours on a daily one, any but a late report on a
    /// shorter one.
    fn counts(&self, t: Time) -> bool {
        if is_intraday(self.interval) {
            self.sessions.is_empty() || self.sessions.iter().any(|s| t >= s.night_open && t < s.post_close)
        } else {
            self.sessions.iter().any(|s| t >= s.open && t < s.close)
        }
    }

    fn add(&mut self, trades: Vec<StockTrade>) {
        if let Some(held) = &mut self.held {
            held.extend(trades);
            return;
        }
        let mut latest = None;
        for t in &trades {
            if !self.counts(t.trade.time) {
                continue;
            }
            latest = self.aggregator.add(t.trade.price, t.size, t.trade.time).or(latest);
        }
        if let Some(bar) = latest.filter(|_| !self.stopped.is_given_up()) {
            (self.on)(Live::Bar(bar));
        }
    }

    fn release(&mut self) {
        if let Some(held) = self.held.take() {
            self.add(held);
        }
    }
}

/// Reads the sessions around `t`, which only the thread it is on waits for.
fn learn_sessions(making: &Shared, t: Time) {
    let feed = {
        let mut own = lock(making);
        own.known_to = t + AHEAD;
        own.feed.clone()
    };
    let found = feed.trading_sessions(t - DAY, t + AHEAD);
    let mut own = lock(making);
    match found {
        Ok(sessions) => own.sessions = sessions,
        Err(_) => own.known_to = t + RETRY,
    }
}

fn resume(making: &Shared) {
    let (feed, symbol, interval) = {
        let own = lock(making);
        (own.feed.clone(), own.symbol.clone(), own.interval)
    };
    if let Some(bar) = feed.latest(&symbol, interval) {
        lock(making).aggregator.resume(bar);
    }
}

/// One exchange's trades never give the official close or the day's real volume, so a day's bar is taken again from
/// history once each close has settled there, and again after trading ends: the closing auction can land after a late odd
/// lot, and volume keeps counting.
fn settle(making: &Shared, settled_to: &Mutex<Time>) {
    let (feed, symbol, interval, end) = {
        let own = lock(making);
        let from = *lock(settled_to);
        let ends = own.sessions.iter().flat_map(|s| [s.close, s.post_close]);
        let end = ends.filter(|end| *end > from && *end <= now() - SETTLES).max();
        (own.feed.clone(), own.symbol.clone(), own.interval, end)
    };
    let Some(end) = end else {
        return;
    };
    let Some(bar) = feed.latest(&symbol, interval) else {
        return;
    };
    *lock(settled_to) = end;
    let mut own = lock(making);
    if !own.stopped.is_given_up() {
        own.aggregator.settled(bar);
        (own.on)(Live::Bar(bar));
    }
}

impl Feed for StockFeed {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let ticker = ticker_of(symbol);
        let wanted = BarAsk {
            ticker: &ticker,
            interval,
            end: ask.end,
            limit: ask.count(),
            overnight: !ask.regular_hours,
            dividends: ask.dividends,
        };
        let unwanted = ask.unwanted.clone();
        let who = For { background: ask.background, gone: Gone::when(move || unwanted.is_given_up()) };
        Ok(self.alpaca.bars(&wanted, &who).map_err(feed_error)?.to_vec())
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        let stopped = Unwanted::default();
        let making = Arc::new(Mutex::new(Making {
            feed: self.clone(),
            symbol: symbol.to_string(),
            interval,
            aggregator: Aggregator::new(interval, start.seed),
            held: start.seed.is_none().then(Vec::new),
            sessions: Vec::new(),
            known_to: 0,
            stopped: stopped.clone(),
            on: on.clone(),
        }));
        let own = making.clone();
        let is_seeded = start.seed.is_some();
        apart(move || {
            learn_sessions(&own, now());
            if !is_seeded {
                resume(&own);
                lock(&own).release();
            }
        });
        let mut all = Vec::new();
        if !is_seeded {
            let own = making.clone();
            all.push(after(HOLD, move || lock(&own).release()));
            let own = making.clone();
            all.push(after(PUBLISHED, move || apart(move || resume(&own))));
        }
        let settled_to = Mutex::new(now() - SETTLES);
        let own = making.clone();
        all.push(every(Duration::from_secs(60), move || {
            let known_to = lock(&own).known_to;
            if now() >= known_to {
                learn_sessions(&own, now());
            }
            if !is_intraday(interval) {
                settle(&own, &settled_to);
            }
        }));
        on(Live::State(Link::Open));
        all.push(self.hub.listen([ticker_of(symbol).into_owned()], [], move |news| {
            if let HubNews::Trades(trades) = news {
                lock(&making).add(trades.to_vec());
            }
        }));
        Following::until(move || {
            stopped.give_up();
            drop(all);
        })
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        let ids: HashMap<String, String> = symbols.iter().map(|id| (ticker_of(id).into_owned(), id.clone())).collect();
        let watch: Vec<String> = ids.keys().cloned().collect();
        self.hub.listen([], watch, move |news| {
            if let HubNews::Quotes(quotes) = news {
                quotes.iter().filter_map(|q| Some(ticker(ids.get(&q.ticker)?, q))).for_each(|t| on(t));
            }
        })
    }

    fn supports(&self, _symbol: &str, interval: Interval) -> bool {
        crate::alpaca::NATIVES.contains(&interval)
    }

    fn has_sessions(&self) -> bool {
        true
    }

    fn sessions(&self, _symbol: &str, from: Time, to: Time) -> Result<Option<Vec<Session>>, FeedError> {
        self.trading_sessions(from, to).map(Some)
    }

    fn zone(&self, _symbol: &str) -> Zone {
        Zone::NewYork
    }

    fn search(&self, query: &str) -> Result<Vec<Listing>, FeedError> {
        let found = self.alpaca.search(query).map_err(feed_error)?;
        let listing = |a: crate::stock_facts::Asset| Listing {
            id: format!("{}:{}", a.exchange, a.ticker),
            ticker: a.ticker,
            exchange: a.exchange,
            market: Market::Us,
            name: Some(a.name),
            alias: None,
            note: None,
        };
        Ok(found.into_iter().map(listing).collect())
    }
}
