//! US stocks as a feed: history from wherever it is held, with a forming bar made from its trades.

use crate::time::{after, apart, every, now};
use crate::{Ask, Bars, Feed, FeedError, Following, Link, Live, OnLive, OnTicker, Start, Unwanted, lock, together};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, MINUTE, Time};
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_base::session::Session;
use tickr_market::bars::is_intraday;
use tickr_market::symbol::{Listing, ticker_of};
use tickr_market::trades::Aggregator;

/// The lengths stocks' bars come in.
#[rustfmt::skip]
pub static NATIVES: [Interval; 8] = [
    Interval::new(1, Unit::Minute), Interval::new(5, Unit::Minute), Interval::new(15, Unit::Minute),
    Interval::new(30, Unit::Minute), Interval::new(1, Unit::Hour), Interval::new(1, Unit::Day),
    Interval::new(1, Unit::Week), Interval::new(1, Unit::Month),
];

/// Trading days to know ahead.
const AHEAD: Time = 40 * DAY;
const RETRY: Time = MINUTE;
/// The official close and the day's real volume reach the whole market's history this long after trading ends.
const SETTLES: Time = 16 * MINUTE;
/// How long trades wait for the bar so far.
const HOLD: Duration = Duration::from_secs(3);
/// History has a minute's trades once the minute is over.
const PUBLISHED: Duration = Duration::from_secs(75);

/// A trade of a stock.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Print {
    pub price: f64,
    pub size: f64,
    pub time: Time,
}

/// Where stocks' bars, prices and trading days come from.
pub trait StockSource: Send + Sync {
    fn bars(&self, ticker: &str, interval: Interval, ask: &Ask) -> Bars;

    /// The sessions of a year.
    fn calendar(&self, year: i64) -> Result<Vec<Session>, FeedError>;

    fn trades(&self, ticker: &str, on: Arc<dyn Fn(Traded) + Send + Sync>) -> Following;

    fn quotes(&self, symbols: &[String], on: OnTicker) -> Following;

    fn search(&self, query: &str) -> Result<Vec<Listing>, FeedError>;
}

pub enum Traded<'a> {
    Prints(&'a [Print]),
    State(Link),
}

#[derive(Clone)]
pub struct StockFeed(pub Arc<dyn StockSource>);

impl StockFeed {
    fn trading_sessions(&self, from: Time, to: Time) -> Result<Vec<Session>, FeedError> {
        let years = Date::of(from).year..=Date::of(to).year;
        let load = |year| move || self.0.calendar(year);
        let found = together(years.map(load).collect());
        let all: Vec<Vec<Session>> = found.into_iter().collect::<Result<_, _>>()?;
        Ok(all.into_iter().flatten().filter(|s| s.post_close >= from && s.pre_open <= to).collect())
    }

    fn latest(&self, symbol: &str, interval: Interval, dividends: bool) -> Option<Bar> {
        let ask = Ask { regular_hours: true, dividends, ..Ask::latest(1) };
        self.bars(symbol, interval, &ask).ok()?.last().copied()
    }
}

/// A bar being made from trades. They say nothing of the part of it that passed before they were followed, so they wait
/// for the bar so far, or one begun midway would take the place of the whole one on the chart.
struct Making {
    feed: StockFeed,
    symbol: String,
    interval: Interval,
    dividends: bool,
    aggregator: Aggregator,
    held: Option<Vec<Print>>,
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

    fn add(&mut self, trades: Vec<Print>) {
        if let Some(held) = &mut self.held {
            held.extend(trades);
            return;
        }
        let mut latest = None;
        for t in &trades {
            if !self.counts(t.time) {
                continue;
            }
            latest = self.aggregator.add(t.price, t.size, t.time).or(latest);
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
    let (feed, symbol, interval, dividends) = {
        let own = lock(making);
        (own.feed.clone(), own.symbol.clone(), own.interval, own.dividends)
    };
    if let Some(bar) = feed.latest(&symbol, interval, dividends) {
        lock(making).aggregator.resume(bar);
    }
}

/// One exchange's trades never give the official close or the day's real volume, so a day's bar is taken again from
/// history once each close has settled there, and again after trading ends: the closing auction can land after a late odd
/// lot, and volume keeps counting.
fn settle(making: &Shared, settled_to: &Mutex<Time>) {
    let (feed, symbol, interval, dividends, end) = {
        let own = lock(making);
        let from = *lock(settled_to);
        let ends = own.sessions.iter().flat_map(|s| [s.close, s.post_close]);
        let end = ends.filter(|end| *end > from && *end <= now() - SETTLES).max();
        (own.feed.clone(), own.symbol.clone(), own.interval, own.dividends, end)
    };
    let Some(end) = end else {
        return;
    };
    let Some(bar) = feed.latest(&symbol, interval, dividends) else {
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
        self.0.bars(&ticker_of(symbol), interval, ask)
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        let stopped = Unwanted::default();
        let making = Arc::new(Mutex::new(Making {
            feed: self.clone(),
            symbol: symbol.to_string(),
            interval,
            dividends: start.dividends,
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
        let opened = Mutex::new(false);
        all.push(self.0.trades(
            &ticker_of(symbol),
            Arc::new(move |news| match news {
                Traded::Prints(prints) => lock(&making).add(prints.to_vec()),
                Traded::State(link) => {
                    // Back after a while away, the bar misses what was traded meanwhile.
                    if link == Link::Open && std::mem::replace(&mut *lock(&opened), true) {
                        lock(&making).held.get_or_insert_default();
                        let own = making.clone();
                        apart(move || {
                            resume(&own);
                            lock(&own).release();
                        });
                    }
                    on(Live::State(link));
                }
            }),
        ));
        Following::until(move || {
            stopped.give_up();
            drop(all);
        })
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        self.0.quotes(symbols, on)
    }

    fn supports(&self, _symbol: &str, interval: Interval) -> bool {
        NATIVES.contains(&interval)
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
        self.0.search(query)
    }
}
