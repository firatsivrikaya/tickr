use crate::binance::{Binance, is_reachable};
use crate::okx::{Okx, instrument};
use crate::time::{after, every};
use crate::{Ask, Bars, Feed, Following, Link, Live, OnLive, OnTicker, Start, Trouble, lock};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::interval::{Interval, Unit};
use tickr_market::symbol::Listing;

const DOWN_AFTER: Duration = Duration::from_secs(30);
const CHECK_EVERY: Duration = Duration::from_secs(60);
const HEARTBEAT: &str = "BINANCE:BTCUSDT";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    Auto,
    Primary,
    Backup,
}

/// Something that is followed now, and how to follow it at either source.
struct Followed {
    begin: Box<dyn Fn(bool) -> Following + Send + Sync>,
    now: Mutex<Option<Following>>,
}

struct State {
    mode: Mode,
    on_backup: bool,
    heartbeat: Link,
    are_requests_failing: bool,
    watching: Option<Following>,
    /// Ends in going over to the backup, unless things get better.
    down: Option<Following>,
    checking: Option<Following>,
}

type Listener = Arc<dyn Fn() + Send + Sync>;

struct Inner {
    primary: Arc<dyn Feed>,
    backup: Arc<dyn Feed>,
    covers: fn(&str) -> bool,
    is_reachable: fn() -> bool,
    name: &'static str,
    down_after: Duration,
    check_every: Duration,
    state: Mutex<State>,
    live: Mutex<Vec<Arc<Followed>>>,
    listeners: Mutex<Vec<(u64, Listener)>>,
    /// Held while everything followed moves, so that two moves don't cross.
    moving: Mutex<u64>,
}

/// Reads from one source, and from another while that one is down.
#[derive(Clone)]
pub struct Failover(Arc<Inner>);

/// Binance, with OKX behind it.
pub fn crypto() -> Failover {
    Failover::new(Arc::new(Binance::default()), Arc::new(Okx), |s| instrument(s).is_some(), is_reachable, "OKX")
}

impl Failover {
    pub fn new(
        primary: Arc<dyn Feed>,
        backup: Arc<dyn Feed>,
        covers: fn(&str) -> bool,
        is_reachable: fn() -> bool,
        name: &'static str,
    ) -> Failover {
        let state = State {
            mode: Mode::Auto,
            on_backup: false,
            heartbeat: Link::Connecting,
            are_requests_failing: false,
            watching: None,
            down: None,
            checking: None,
        };
        Failover(Arc::new(Inner {
            primary,
            backup,
            covers,
            is_reachable,
            name,
            down_after: DOWN_AFTER,
            check_every: CHECK_EVERY,
            state: Mutex::new(state),
            live: Mutex::default(),
            listeners: Mutex::default(),
            moving: Mutex::new(0),
        }))
    }

    /// With other waits, for tests.
    pub fn with_waits(self, down_after: Duration, check_every: Duration) -> Failover {
        match Arc::try_unwrap(self.0) {
            Ok(inner) => Failover(Arc::new(Inner { down_after, check_every, ..inner })),
            Err(inner) => Failover(inner),
        }
    }

    pub fn is_on_backup(&self) -> bool {
        lock(&self.0.state).on_backup
    }

    pub fn set_mode(&self, mode: Mode) {
        let mut state = lock(&self.0.state);
        state.mode = mode;
        let down = state.down.take();
        let is_down = state.heartbeat != Link::Open || state.are_requests_failing;
        let to_backup = mode == Mode::Backup || (mode == Mode::Auto && state.on_backup && is_down);
        let is_watched = state.watching.is_some();
        drop(state);
        drop(down);
        self.go(to_backup);
        if mode == Mode::Auto && !to_backup && is_down && is_watched {
            self.failing();
        }
    }

    fn watch(&self) {
        let mut state = lock(&self.0.state);
        if state.watching.is_some() {
            return;
        }
        state.watching = Some(Following::none());
        drop(state);
        let own = Arc::downgrade(&self.0);
        let on = move |live| {
            let (Live::State(link), Some(own)) = (live, own.upgrade()) else {
                return;
            };
            lock(&own.state).heartbeat = link;
            if link != Link::Open {
                Failover(own).failing();
            }
        };
        let minute = Interval::new(1, Unit::Minute);
        let watching = self.0.primary.follow(HEARTBEAT, minute, Start::default(), Arc::new(on));
        lock(&self.0.state).watching = Some(watching);
    }

    /// Goes over to the backup if it is still so after a while.
    fn failing(&self) {
        let mut state = lock(&self.0.state);
        if state.mode != Mode::Auto || state.on_backup || state.down.is_some() {
            return;
        }
        let own = Arc::downgrade(&self.0);
        state.down = Some(after(self.0.down_after, move || {
            let Some(own) = own.upgrade().map(Failover) else {
                return;
            };
            let mut state = lock(&own.0.state);
            let down = state.down.take();
            let is_down = down.is_some() && (state.heartbeat != Link::Open || state.are_requests_failing);
            drop(state);
            drop(down);
            if is_down {
                own.go(true);
            }
        }));
    }

    /// Moves everything that is followed to the backup, or back.
    fn go(&self, to_backup: bool) {
        let moving = lock(&self.0.moving);
        let mut state = lock(&self.0.state);
        let is_change = state.on_backup != to_backup;
        state.on_backup = to_backup;
        let checking = state.checking.take();
        if to_backup && state.mode == Mode::Auto {
            state.checking = Some(self.check());
        }
        drop(state);
        drop(checking);
        if !is_change {
            return;
        }
        let live: Vec<Arc<Followed>> = lock(&self.0.live).clone();
        for followed in live {
            let mut now = lock(&followed.now);
            // One that was left meanwhile has nothing here, and stays so.
            if now.take().is_some() {
                *now = Some((followed.begin)(to_backup));
            }
        }
        drop(moving);
        let listeners: Vec<Listener> = lock(&self.0.listeners).iter().map(|(_, on)| on.clone()).collect();
        listeners.iter().for_each(|on| on());
    }

    fn check(&self) -> Following {
        let own = Arc::downgrade(&self.0);
        let wait = self.0.check_every;
        let begun = std::time::Instant::now();
        every(wait, move || {
            let Some(own) = own.upgrade().map(Failover) else {
                return;
            };
            if begun.elapsed() < wait || !(own.0.is_reachable)() {
                return;
            }
            let mut state = lock(&own.0.state);
            let is_back = state.heartbeat == Link::Open && state.on_backup && state.mode == Mode::Auto;
            if is_back {
                state.are_requests_failing = false;
            }
            drop(state);
            if is_back {
                own.go(false);
            }
        })
    }

    fn track(&self, begin: impl Fn(bool) -> Following + Send + Sync + 'static) -> Following {
        self.watch();
        let moving = lock(&self.0.moving);
        let now = begin(self.is_on_backup());
        let followed = Arc::new(Followed { begin: Box::new(begin), now: Mutex::new(Some(now)) });
        lock(&self.0.live).push(followed.clone());
        drop(moving);
        let own = Arc::downgrade(&self.0);
        Following::until(move || {
            if let Some(own) = own.upgrade() {
                lock(&own.live).retain(|f| !Arc::ptr_eq(f, &followed));
            }
            let now = lock(&followed.now).take();
            drop(now);
        })
    }
}

impl Feed for Failover {
    fn bars(&self, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        self.watch();
        let is_covered = (self.0.covers)(symbol);
        if is_covered && self.is_on_backup() {
            return self.0.backup.bars(symbol, interval, ask);
        }
        let answer = self.0.primary.bars(symbol, interval, ask);
        let Err(e) = &answer else {
            lock(&self.0.state).are_requests_failing = false;
            return answer;
        };
        // A rate limit, and the ban that follows it, refuse everything from this address for a while.
        let is_refused = matches!(e.status, Some(403 | 418 | 429 | 451));
        if !is_refused && (e.kind == Trouble::Network || e.status.is_some_and(|s| s >= 500)) {
            lock(&self.0.state).are_requests_failing = true;
            self.failing();
        }
        if !is_refused || !is_covered || lock(&self.0.state).mode != Mode::Auto {
            return answer;
        }
        self.go(true);
        self.0.backup.bars(symbol, interval, ask)
    }

    fn follow(&self, symbol: &str, interval: Interval, start: Start, on: OnLive) -> Following {
        let (primary, backup, covers) = (self.0.primary.clone(), self.0.backup.clone(), self.0.covers);
        let symbol = symbol.to_string();
        self.track(move |on_backup| {
            let feed = if on_backup && covers(&symbol) { &backup } else { &primary };
            feed.follow(&symbol, interval, start, on.clone())
        })
    }

    fn tickers(&self, symbols: &[String], on: OnTicker) -> Following {
        let (primary, backup, covers) = (self.0.primary.clone(), self.0.backup.clone(), self.0.covers);
        let symbols = symbols.to_vec();
        self.track(move |on_backup| {
            let (moved, stayed): (Vec<String>, Vec<String>) =
                symbols.iter().cloned().partition(|s| on_backup && covers(s));
            let follow = |feed: &Arc<dyn Feed>, symbols: &[String]| {
                if symbols.is_empty() { Following::none() } else { feed.tickers(symbols, on.clone()) }
            };
            Following::all(vec![follow(&primary, &stayed), follow(&backup, &moved)])
        })
    }

    fn supports(&self, symbol: &str, interval: Interval) -> bool {
        self.0.primary.supports(symbol, interval)
    }

    fn search(&self, query: &str) -> Result<Vec<Listing>, crate::FeedError> {
        self.0.primary.search(query)
    }

    fn source_note(&self, symbol: &str) -> Option<String> {
        (self.is_on_backup() && (self.0.covers)(symbol)).then(|| format!("via {}", self.0.name))
    }

    fn on_source_change(&self, on: Arc<dyn Fn() + Send + Sync>) -> Following {
        let mut next = lock(&self.0.moving);
        *next += 1;
        let id = *next;
        drop(next);
        lock(&self.0.listeners).push((id, on));
        let own = Arc::downgrade(&self.0);
        Following::until(move || {
            if let Some(own) = own.upgrade() {
                lock(&own.listeners).retain(|(k, _)| *k != id);
            }
        })
    }
}
