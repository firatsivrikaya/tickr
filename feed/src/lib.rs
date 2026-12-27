//! Where bars and prices come from. Every source is a `Feed`. Asking for history blocks. What is live calls back until
//! the `Following` it gave is dropped.
//!
//! A callback only passes on what it is told: it is called with locks held, so it must neither wait nor drop what
//! calls it.

pub mod binance;
pub mod cache;
pub mod depth;
pub mod failover;
pub mod futures;
pub mod hyperliquid;
pub mod index;
pub mod okx;
pub mod perps;
pub mod prints;
pub mod resample;
pub mod screen;
pub mod sources;
pub mod spread;
pub mod stocks;
pub mod time;
pub mod wire;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Zone};
use tickr_base::json::Json;
use tickr_base::session::Session;
use tickr_market::phase::Ticker;
use tickr_market::symbol::Listing;
use tickr_net::client::Failed;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    NotFound,
    Network,
    Unavailable,
    /// The source has no room for it now, so it is worth asking again.
    Busy,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FeedError {
    pub kind: Trouble,
    pub message: String,
    pub status: Option<u16>,
}

impl FeedError {
    pub fn new(kind: Trouble, message: impl Into<String>) -> FeedError {
        FeedError { kind, message: message.into(), status: None }
    }

    pub fn with_status(self, status: u16) -> FeedError {
        FeedError { status: Some(status), ..self }
    }
}

impl std::fmt::Display for FeedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for FeedError {}

impl From<Failed> for FeedError {
    fn from(e: Failed) -> FeedError {
        FeedError::new(Trouble::Network, e.to_string())
    }
}

/// Told when nobody waits for an answer any more, so that work not yet begun can be left.
#[derive(Clone, Debug, Default)]
pub struct Unwanted(Arc<AtomicBool>);

impl Unwanted {
    pub fn give_up(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    /// Whether giving up on one is giving up on the other.
    pub fn is_same(&self, other: &Unwanted) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    pub fn is_given_up(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

#[derive(Clone, Debug, Default)]
pub struct Ask {
    /// The last moment a bar may begin. None for the newest.
    pub end: Option<Time>,
    pub limit: Option<usize>,
    /// The moment to reach back to. A source that can loads all of it side by side, up to `limit`; one that can't goes by
    /// `limit`.
    pub since: Option<Time>,
    pub regular_hours: bool,
    /// Takes the dividends paid since out of past prices.
    pub dividends: bool,
    /// Left undone when the source is busy.
    pub background: bool,
    /// One of several asked for at once, which the source may answer together.
    pub batch: bool,
    pub unwanted: Unwanted,
}

pub const PAGE: usize = 1000;

impl Ask {
    pub fn latest(limit: usize) -> Ask {
        Ask { limit: Some(limit), ..Ask::default() }
    }

    pub fn count(&self) -> usize {
        self.limit.unwrap_or(PAGE)
    }

    /// The same, for `limit` bars up to `end` and however far they reach.
    pub fn page(&self, end: Option<Time>, limit: usize) -> Ask {
        Ask { end, limit: Some(limit), since: None, ..self.clone() }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Link {
    Connecting,
    Open,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Live {
    Bar(Bar),
    State(Link),
    /// Too much was missed to go on from, so the history has to be asked for again.
    Gap,
}

pub type OnLive = Arc<dyn Fn(Live) + Send + Sync>;
pub type OnTicker = Arc<dyn Fn(Ticker) + Send + Sync>;

/// What to follow a chart's forming bar with.
#[derive(Clone, Copy, Debug, Default)]
pub struct Start {
    /// The forming bar as history gave it.
    pub seed: Option<Bar>,
    pub regular_hours: bool,
    pub dividends: bool,
}

/// Something that goes on until this is dropped.
#[must_use]
#[derive(Default)]
pub struct Following(Option<Box<dyn FnOnce() + Send>>);

impl Following {
    pub fn until(stop: impl FnOnce() + Send + 'static) -> Following {
        Following(Some(Box::new(stop)))
    }

    /// Nothing to stop.
    pub fn none() -> Following {
        Following(None)
    }

    pub fn all(parts: Vec<Following>) -> Following {
        Following::until(move || drop(parts))
    }
}

impl Drop for Following {
    fn drop(&mut self) {
        if let Some(stop) = self.0.take() {
            stop();
        }
    }
}

pub type Bars = Result<Vec<Bar>, FeedError>;

pub trait Feed: Send + Sync {
    /// The bars asked for, oldest first.
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars;

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following;

    fn tickers(&self, _symbols: &[String], _on: OnTicker) -> Following {
        Following::none()
    }

    fn supports(&self, _symbol: &str, _interval: Interval) -> bool {
        true
    }

    fn has_sessions(&self) -> bool {
        false
    }

    /// None for a market that never closes.
    fn sessions(&self, _symbol: &str, _from: Time, _to: Time) -> Result<Option<Vec<Session>>, FeedError> {
        Ok(None)
    }

    fn zone(&self, _symbol: &str) -> Zone {
        Zone::Utc
    }

    fn search(&self, _query: &str) -> Result<Vec<Listing>, FeedError> {
        Ok(Vec::new())
    }

    /// Says so when the data comes from elsewhere than usual.
    fn source_note(&self, _symbol: &str) -> Option<String> {
        None
    }

    fn on_source_change(&self, _on: Arc<dyn Fn() + Send + Sync>) -> Following {
        Following::none()
    }

    /// Where a chart's data goes over from one source to another, and what to say there.
    fn source_change(&self, _symbol: &str) -> Result<Option<(Time, Vec<String>)>, FeedError> {
        Ok(None)
    }
}

/// Does all of them side by side, and gives the answers in order.
pub fn together<T: Send>(jobs: Vec<impl FnOnce() -> T + Send>) -> Vec<T> {
    std::thread::scope(|scope| {
        let mut jobs = jobs.into_iter();
        let first = jobs.next();
        let others: Vec<_> = jobs.map(|job| scope.spawn(job)).collect();
        let first = first.map(|job| job());
        let rest = others.into_iter().map(|t| t.join().unwrap_or_else(|e| std::panic::resume_unwind(e)));
        first.into_iter().chain(rest).collect()
    })
}

/// Locks, also after a thread died holding it: what is guarded here is never left half changed.
pub fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A number that may be written as text, as exchanges do.
pub fn figure(value: &Json) -> f64 {
    value.number().or_else(|| value.text()?.trim().parse().ok()).unwrap_or(f64::NAN)
}

pub(crate) fn moment(value: &Json) -> Time {
    figure(value) as Time
}

/// The price now and a day ago, as a ticker.
pub fn since(symbol: &str, price: f64, before: f64, volume: Option<f64>) -> Ticker {
    let change = price - before;
    Ticker {
        symbol: symbol.to_string(),
        price,
        change,
        change_percent: if before == 0.0 || before.is_nan() { 0.0 } else { change / before * 100.0 },
        volume,
        regular_close: None,
        time: None,
        extended: None,
        delayed: false,
    }
}
