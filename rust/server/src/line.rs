//! Alpaca takes 200 requests a minute for everything, so requests wait in line, those for later behind the rest.

use crate::config::StockConfig;
use crate::web::{from_network, refuse};
use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;
use tickr_base::date::{MINUTE, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::lock;
use tickr_feed::time::now;
use tickr_net::client::Request;
use tickr_net::server::HttpError;
use tickr_net::url::{Query, Url};

const AT_ONCE: usize = 6;
const RETRIES: u32 = 3;
const PER_MINUTE: usize = 200;
const BACKGROUND_BUDGET: usize = 140;
const REMEMBERED: Time = 10 * MINUTE;
/// How often one that waits looks whether its answer is still wanted.
const LOOK: Duration = Duration::from_millis(100);
/// Nobody waits for the answer any more.
pub const GONE: u16 = 499;

/// Tells whether whoever waits has gone.
#[derive(Clone, Default)]
pub struct Gone(Option<Arc<dyn Fn() -> bool + Send + Sync>>);

impl Gone {
    pub fn when(is_gone: impl Fn() -> bool + Send + Sync + 'static) -> Gone {
        Gone(Some(Arc::new(is_gone)))
    }

    fn is_so(&self) -> bool {
        self.0.as_ref().is_some_and(|is_gone| is_gone())
    }
}

/// Who is waiting for an answer.
#[derive(Clone)]
pub struct For {
    /// Nobody yet: it is only to have it ready.
    pub background: bool,
    pub gone: Gone,
}

impl For {
    pub const SOMEONE: For = For { background: false, gone: Gone(None) };
    pub const LATER: For = For { background: true, gone: Gone(None) };

    pub fn is_gone(&self) -> bool {
        self.gone.is_so()
    }
}

/// Everyone who waits for the same answer. They have gone once the last of them has.
#[derive(Clone, Default)]
pub struct Waiters(Arc<Mutex<Vec<Gone>>>);

impl Waiters {
    pub fn join(&self, who: &For) {
        lock(&self.0).push(who.gone.clone());
    }

    pub fn together(&self, background: bool) -> For {
        let all = self.clone();
        For { background, gone: Gone::when(move || lock(&all.0).iter().all(Gone::is_so)) }
    }
}

struct Call {
    at: Time,
    what: String,
    was_refused: bool,
}

#[derive(Default)]
struct Waiting {
    in_flight: usize,
    next: u64,
    first: VecDeque<u64>,
    later: VecDeque<u64>,
    /// Those let through that haven't noticed yet.
    called: Vec<u64>,
    calls: VecDeque<Call>,
}

impl Waiting {
    fn calls_last_minute(&mut self, now: Time) -> usize {
        while self.calls.front().is_some_and(|c| c.at <= now - REMEMBERED) {
            self.calls.pop_front();
        }
        self.calls.iter().rev().take_while(|c| c.at > now - MINUTE).count()
    }
}

pub struct Line {
    config: StockConfig,
    waiting: Mutex<Waiting>,
    moved: Condvar,
}

/// A place at the counter, given to the next in line when dropped.
struct Place<'a>(&'a Line);

impl Drop for Place<'_> {
    fn drop(&mut self) {
        let mut waiting = lock(&self.0.waiting);
        match waiting.first.pop_front().or_else(|| waiting.later.pop_front()) {
            Some(next) => waiting.called.push(next),
            None => waiting.in_flight -= 1,
        }
        drop(waiting);
        self.0.moved.notify_all();
    }
}

impl Line {
    pub fn new(config: StockConfig) -> Line {
        Line { config, waiting: Mutex::default(), moved: Condvar::new() }
    }

    /// Whether work for later should be left for later.
    pub fn is_busy(&self) -> bool {
        let mut waiting = lock(&self.waiting);
        !waiting.first.is_empty() || waiting.calls_last_minute(now()) >= BACKGROUND_BUDGET
    }

    fn enter(&self, who: &For) -> Result<Place<'_>, HttpError> {
        let mut waiting = lock(&self.waiting);
        if waiting.in_flight < AT_ONCE {
            waiting.in_flight += 1;
            return Ok(Place(self));
        }
        let own = waiting.next;
        waiting.next += 1;
        let queue = if who.background { &mut waiting.later } else { &mut waiting.first };
        queue.push_back(own);
        loop {
            waiting = self.moved.wait_timeout(waiting, LOOK).unwrap_or_else(PoisonError::into_inner).0;
            if let Some(k) = waiting.called.iter().position(|id| *id == own) {
                waiting.called.swap_remove(k);
                return Ok(Place(self));
            }
            drop(waiting);
            let is_gone = who.is_gone();
            waiting = lock(&self.waiting);
            // It may have been let through while it looked, and then takes its place.
            if is_gone && !waiting.called.contains(&own) {
                waiting.first.retain(|id| *id != own);
                waiting.later.retain(|id| *id != own);
                return refuse(GONE, "Nobody is waiting for these bars any more");
            }
        }
    }

    fn note(&self, what: &str) {
        lock(&self.waiting).calls.push_back(Call { at: now(), what: what.to_string(), was_refused: false });
    }

    /// Marks the latest request of its kind as turned away.
    fn note_refusal(&self, what: &str) {
        if let Some(call) = lock(&self.waiting).calls.iter_mut().rev().find(|c| c.what == what && !c.was_refused) {
            call.was_refused = true;
        }
    }

    pub fn get(&self, url: &str, who: &For) -> Result<Json, HttpError> {
        let _place = self.enter(who)?;
        if who.is_gone() {
            return refuse(GONE, "Nobody is waiting for these bars any more");
        }
        let what = kind_of(url, who.background);
        let mut attempt = 0;
        let response = loop {
            self.note(&what);
            let request = Request::get(url)
                .with("APCA-API-KEY-ID", &self.config.key)
                .with("APCA-API-SECRET-KEY", &self.config.secret);
            let response = request.send().map_err(from_network)?;
            if response.status != 429 {
                break response;
            }
            self.note_refusal(&what);
            if attempt == RETRIES {
                break response;
            }
            let after = response.header("retry-after").and_then(|s| s.parse::<u64>().ok()).filter(|s| *s > 0);
            std::thread::sleep(Duration::from_secs(after.map_or(1 << attempt, |s| s.min(30))));
            attempt += 1;
        };
        let body = response.json();
        if !response.is_ok() {
            let said = body.as_ref().and_then(|b| b.get("message").text());
            let said = said.map_or_else(|| format!("HTTP {}", response.status), str::to_string);
            let status = if matches!(response.status, 401 | 403) { response.status } else { 502 };
            return refuse(status, format!("Alpaca: {said}"));
        }
        body.ok_or_else(|| HttpError::new(502, "Alpaca answered with something unreadable"))
    }

    /// How many requests went out in the last minute, and how many were turned away of late.
    pub fn health(&self) -> Json {
        let mut waiting = lock(&self.waiting);
        let last_minute = waiting.calls_last_minute(now());
        let refused = waiting.calls.iter().filter(|c| c.was_refused).count();
        object! { "lastMinute" => last_minute as f64, "limit" => PER_MINUTE as f64, "refused" => refused as f64 }
    }

    pub fn usage(&self) -> Json {
        let mut waiting = lock(&self.waiting);
        let now = now();
        let last_minute = waiting.calls_last_minute(now);
        let mut kinds: Vec<(&str, [usize; 3])> = Vec::new();
        for c in &waiting.calls {
            let k = kinds.iter().position(|(what, _)| *what == c.what).unwrap_or_else(|| {
                kinds.push((&c.what, [0; 3]));
                kinds.len() - 1
            });
            let counts = &mut kinds[k].1;
            counts[0] += usize::from(c.at > now - MINUTE);
            counts[1] += 1;
            counts[2] += usize::from(c.was_refused);
        }
        kinds.sort_by_key(|(_, counts)| std::cmp::Reverse(counts[1]));
        let row = |(what, [minute, ten, refused]): &(&str, [usize; 3])| {
            object! {
                "what" => *what, "lastMinute" => *minute as f64, "last10Minutes" => *ten as f64,
                "refused" => *refused as f64,
            }
        };
        object! {
            "lastMinute" => last_minute as f64, "limit" => PER_MINUTE as f64,
            "byEndpoint" => kinds.iter().map(row).collect::<Vec<Json>>(),
        }
    }
}

/// What a request is for, without which symbols.
fn kind_of(url: &str, background: bool) -> String {
    let path = Url::parse(url).map(|u| u.path).unwrap_or_default();
    let (path, query) = path.split_once('?').unwrap_or((&path, ""));
    let options = "/options/snapshots";
    let path = path.find(options).map_or(path, |at| &path[..at + options.len()]);
    let timeframe = Query::parse(query).get("timeframe").map(|t| format!(" {t}")).unwrap_or_default();
    format!("{path}{timeframe}{}", if background { " (background)" } else { "" })
}
