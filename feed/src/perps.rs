//! Hyperliquid's history, within the rate it allows an address.

use crate::cache::Slot;
use crate::hyperliquid::candles;
use crate::time::{apart, now};
use crate::{Ask, Bars, FeedError, Trouble, lock};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::{HOUR, MINUTE, SECOND, Time};
use tickr_base::interval::Interval;
use tickr_net::client::{Request, Response};

/// Of the 1,200 it allows a minute. The rest is for the estimate being off, and for anything else at this address.
const WEIGHT_PER_MINUTE: usize = 1000;
const BACKGROUND_WEIGHT: usize = 500;
const RETRIES: u32 = 3;
const LATEST_KEPT: Time = 15 * SECOND;
const SETTLED_KEPT: Time = HOUR;
const MOST_KEPT: usize = 300;
/// How long after the last time a page asked its request gives up its turn.
const UNWANTED: Time = 15 * SECOND;
const LONGEST_RETRY: Time = 4 * SECOND;
const LOOK: Duration = Duration::from_millis(20);

fn weight(count: usize) -> usize {
    20 + count.div_ceil(60)
}

fn busy() -> FeedError {
    FeedError::new(Trouble::Busy, "Skipped while index data is busy.")
}

struct Entry {
    key: String,
    limit: usize,
    until: AtomicI64,
    asked_at: AtomicI64,
    /// Whether someone waits for it for as long as it takes.
    is_awaited: AtomicBool,
    bars: Slot<Result<Arc<Vec<Bar>>, FeedError>>,
}

impl Entry {
    fn is_wanted(&self) -> bool {
        self.is_awaited.load(Ordering::Relaxed) || now() - self.asked_at.load(Ordering::Relaxed) <= UNWANTED
    }
}

pub enum Answer {
    Bars(Vec<Bar>),
    /// The queue stands still. Asking again after so many milliseconds is worth it.
    Later(Time),
}

#[derive(Default)]
pub struct Perps {
    entries: Mutex<Vec<Arc<Entry>>>,
    /// When something was asked, and what it cost.
    spent: Mutex<VecDeque<(Time, usize)>>,
    turn: Mutex<()>,
    stalled_until: AtomicI64,
}

fn latest(bars: &Arc<Vec<Bar>>, limit: usize) -> Vec<Bar> {
    bars[bars.len().saturating_sub(limit)..].to_vec()
}

impl Perps {
    pub fn bars(self: &Arc<Perps>, symbol: &str, interval: Interval, ask: &Ask) -> Bars {
        let entry = self.entry(symbol, interval, ask).ok_or_else(busy)?;
        entry.is_awaited.store(true, Ordering::Relaxed);
        entry.bars.wait().map(|bars| latest(&bars, ask.count()))
    }

    /// For a page, which mustn't wait on an open connection: a browser has six for a whole site, and a few charts queued
    /// for their turn would leave none for anything else.
    pub fn ask(self: &Arc<Perps>, symbol: &str, interval: Interval, ask: &Ask) -> Result<Answer, FeedError> {
        let entry = self.entry(symbol, interval, ask).ok_or_else(busy)?;
        entry.asked_at.store(now(), Ordering::Relaxed);
        loop {
            if let Some(bars) = entry.bars.wait_for(LOOK) {
                return bars.map(|bars| Answer::Bars(latest(&bars, ask.count())));
            }
            let left = self.stalled_until.load(Ordering::Relaxed) - now();
            if left > 0 {
                return Ok(Answer::Later(left.clamp(500, LONGEST_RETRY)));
            }
        }
    }

    /// None when it is only for later and there is no room for it now.
    fn entry(self: &Arc<Perps>, symbol: &str, interval: Interval, ask: &Ask) -> Option<Arc<Entry>> {
        let (now, limit) = (now(), ask.count());
        let key = format!("{symbol}|{interval}|{}", ask.end.map(|e| e.to_string()).unwrap_or_default());
        let mut entries = lock(&self.entries);
        let fits = |e: &&Arc<Entry>| e.key == key && e.limit >= limit && e.until.load(Ordering::Relaxed) > now;
        if let Some(kept) = entries.iter().find(fits) {
            return Some(kept.clone());
        }
        if ask.background && self.used(now) >= BACKGROUND_WEIGHT {
            return None;
        }
        let entry = Arc::new(Entry {
            key,
            limit,
            until: AtomicI64::new(Time::MAX),
            asked_at: AtomicI64::new(now),
            is_awaited: AtomicBool::new(false),
            bars: Slot::default(),
        });
        entries.retain(|e| e.key != entry.key);
        entries.push(entry.clone());
        let extra = entries.len().saturating_sub(MOST_KEPT);
        entries.drain(..extra);
        drop(entries);
        let (own, loading, symbol, ask) = (self.clone(), entry.clone(), symbol.to_string(), ask.clone());
        apart(move || own.load(&loading, &symbol, interval, &ask));
        Some(entry)
    }

    fn load(&self, entry: &Arc<Entry>, symbol: &str, interval: Interval, ask: &Ask) {
        let mut spent_at = None;
        let bars = candles(symbol, interval, ask, |request| self.send(request, entry, &mut spent_at));
        match &bars {
            Ok(bars) => {
                let is_settled = ask.end.is_some_and(|end| end < now() - interval.ms());
                let keep = if is_settled { SETTLED_KEPT } else { LATEST_KEPT };
                entry.until.store(now() + keep, Ordering::Relaxed);
                // Only what came back is charged for, and a coin's older pages come back short.
                let mut spent = lock(&self.spent);
                if let Some(own) = spent.iter_mut().rev().find(|(at, _)| Some(*at) == spent_at) {
                    own.1 = weight(bars.len());
                }
            }
            Err(_) => lock(&self.entries).retain(|e| !Arc::ptr_eq(e, entry)),
        }
        entry.bars.put(bars.map(Arc::new));
    }

    fn send(&self, request: &Request, entry: &Entry, spent_at: &mut Option<Time>) -> Result<Response, FeedError> {
        let mut attempt = 0;
        loop {
            *spent_at = Some(self.reserve(weight(entry.limit), entry)?);
            let response = request.send()?;
            if response.status != 429 || attempt == RETRIES {
                return Ok(response);
            }
            std::thread::sleep(Duration::from_secs(1 << attempt));
            attempt += 1;
        }
    }

    fn used(&self, now: Time) -> usize {
        let mut spent = lock(&self.spent);
        while spent.front().is_some_and(|(at, _)| *at <= now - MINUTE) {
            spent.pop_front();
        }
        spent.iter().map(|(_, weight)| weight).sum()
    }

    /// Waits until there is room for a request of this weight, and gives the moment it was let go.
    fn reserve(&self, weight: usize, entry: &Entry) -> Result<Time, FeedError> {
        let _turn = lock(&self.turn);
        while entry.is_wanted() && self.used(now()) + weight > WEIGHT_PER_MINUTE {
            let first = lock(&self.spent).front().map(|(at, _)| *at);
            let Some(first) = first else {
                break;
            };
            let until = first + MINUTE + 10;
            self.stalled_until.store(until, Ordering::Relaxed);
            std::thread::sleep(Duration::from_millis((until - now()).max(0) as u64));
        }
        if !entry.is_wanted() {
            return Err(busy());
        }
        let at = now();
        lock(&self.spent).push_back((at, weight));
        Ok(at)
    }
}
