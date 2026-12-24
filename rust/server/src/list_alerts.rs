//! Alerts on every symbol of a watchlist, looked at when a bar closes.

use crate::alerts::check_json;
use crate::file::{JsonFile, numbers};
use crate::web::{Reply, ok, refuse, wrong_method};
use std::collections::{BTreeMap, HashSet};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, HOUR, MINUTE, SECOND, Time};
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::time::{apart, now};
use tickr_feed::{Ask, Feed, lock, together};
use tickr_market::symbol::{Market, market_of, ticker_of};
use tickr_net::server::{Asked, HttpError};
use tickr_shared::alerts::AlertEvent;
use tickr_study::def::Setup;
use tickr_study::instance::BuiltIn;
use tickr_study::rules::{self, Comparison, Rule};

const MOST: usize = 10_000;
const MAX_BODY: usize = 1_000_000;
const LOOK_EVERY: Duration = Duration::from_secs(60);
const LONGEST_STEP: Time = 30 * MINUTE;
/// A bar takes a moment to settle at its source after it closes.
const SETTLES: Time = 20 * SECOND;
const AT_ONCE: usize = 4;
const MOST_MISSED: i64 = 200;

#[derive(Clone, Debug, PartialEq)]
pub struct ListAlert {
    pub id: String,
    pub list: String,
    pub list_name: String,
    pub symbols: Vec<String>,
    pub rule: Rule,
    pub interval: Interval,
    pub active: bool,
    pub created: f64,
    pub message: Option<String>,
}

fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

impl ListAlert {
    pub fn read(v: &Json) -> Option<ListAlert> {
        let text = |key: &str| v.get(key).text();
        let id = text("id").filter(|id| (1..=64).contains(&id.len()))?;
        let is_word = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-');
        let name = text("listName").filter(|n| (1..=60).contains(&length(n)) && !n.chars().any(|c| c < ' '))?;
        let symbols = v.get("symbols").list();
        let symbol = |s: &Json| s.text().filter(|s| length(s) <= 200 && s.contains(':')).map(str::to_string);
        let symbols = symbols.iter().map(symbol).collect::<Option<Vec<String>>>().filter(|s| s.len() <= MOST)?;
        let message = v.get("message");
        if !message.is_null() && message.text().is_none_or(|m| length(m) > 500) {
            return None;
        }
        Some(ListAlert {
            id: id.bytes().all(is_word).then(|| id.to_string())?,
            list: text("listId").filter(|l| length(l) <= 64)?.to_string(),
            list_name: name.to_string(),
            symbols: crate::held_bars::unique(symbols),
            rule: Rule::read(v.get("rule"), &|id| rules::indicators().find(|d| d.id == id).cloned())?,
            interval: Interval::exact(text("interval")?)?,
            active: v.get("active").bool()?,
            created: v.get("created").number()?,
            message: message.text().filter(|m| !m.is_empty()).map(str::to_string),
        })
    }

    pub fn json(&self) -> Json {
        let mut out = object! {
            "id" => self.id.as_str(), "listId" => self.list.as_str(), "listName" => self.list_name.as_str(),
            "symbols" => self.symbols.clone(), "rule" => self.rule.json(), "interval" => self.interval.to_string(),
            "active" => self.active, "created" => self.created,
        };
        if let Some(message) = &self.message {
            out.set("message", message.as_str());
        }
        out
    }
}

/// Whether a bar has closed and settled.
pub fn is_closed(symbol: &str, time: Time, interval: Interval, now: Time) -> bool {
    let end = match interval.unit {
        Unit::Day if interval.count == 1 && market_of(symbol) == Market::Us => {
            Zone::NewYork.day_start(time) + 16 * HOUR
        }
        Unit::Month => {
            let Date { year, month, day } = Date::of(time);
            let months = year * 12 + month - 1 + interval.count;
            let first = Date { year: months.div_euclid(12), month: months.rem_euclid(12) + 1, day: 1 };
            first.start() + (day - 1) * DAY + time.rem_euclid(DAY)
        }
        _ => time + interval.ms(),
    };
    now >= end + SETTLES
}

fn list_json(all: &[ListAlert]) -> Json {
    Json::List(all.iter().map(ListAlert::json).collect())
}

type Tell = Box<dyn Fn(AlertEvent) + Send + Sync>;

#[derive(Default)]
struct State {
    alerts: Vec<ListAlert>,
    /// The last bar looked at, by alert and symbol.
    seen: BTreeMap<String, Time>,
    due: BTreeMap<String, Time>,
    checked: BTreeMap<String, Time>,
    is_hurried: bool,
}

pub struct ListAlerts {
    state: Mutex<State>,
    hurry: Condvar,
    file: JsonFile,
    seen_file: JsonFile,
    feed: Arc<dyn Feed>,
    tell: Tell,
}

fn seen_key(alert: &str, symbol: &str) -> String {
    format!("{alert}|{symbol}")
}

impl ListAlerts {
    pub fn start(data: &Path, feed: Arc<dyn Feed>, tell: Tell) -> Arc<ListAlerts> {
        let (file, seen_file) = (JsonFile::new(data, "list-alerts.json"), JsonFile::new(data, "list-alert-seen.json"));
        let saved = file.read().unwrap_or_default();
        let mut alerts: Vec<ListAlert> = Vec::new();
        for alert in saved.list().iter().filter_map(ListAlert::read) {
            alerts.retain(|a| a.id != alert.id);
            alerts.push(alert);
        }
        let (all, invalid) = (saved.list().len(), saved.list().len() - alerts.len());
        if invalid > 0 {
            let copy = file.keep_copy("invalid");
            eprintln!("[alerts] {invalid} of {all} watchlist alerts are invalid; {copy}");
        }
        let seen = numbers(seen_file.read()).into_iter().map(|(key, t)| (key, t as Time)).collect();
        let state = Mutex::new(State { alerts, seen, ..State::default() });
        let own = Arc::new(ListAlerts { state, hurry: Condvar::new(), file, seen_file, feed, tell });
        let looking = own.clone();
        apart(move || looking.keep_looking());
        own
    }

    pub fn list(&self) -> Vec<ListAlert> {
        lock(&self.state).alerts.clone()
    }

    pub fn checks(&self) -> Vec<Json> {
        let state = lock(&self.state);
        let check = |a: &ListAlert| check_json(&a.id, "watchlist", &a.list_name, state.checked.get(&a.id).copied());
        state.alerts.iter().filter(|a| a.active).map(check).collect()
    }

    pub fn change(&self, set: Vec<ListAlert>, remove: &[String]) -> Vec<ListAlert> {
        let mut state = lock(&self.state);
        let before = std::mem::take(&mut state.alerts);
        for a in &set {
            let old = before.iter().find(|o| o.id == a.id);
            let is_edited = old.is_none_or(|o| o.rule != a.rule || o.interval != a.interval);
            for symbol in &a.symbols {
                // A symbol new to it starts at the bar it finds, rather than going back.
                if !a.active || is_edited || old.is_some_and(|o| !o.symbols.contains(symbol)) {
                    state.seen.remove(&seen_key(&a.id, symbol));
                }
            }
        }
        let is_replaced = |a: &ListAlert| remove.contains(&a.id) || set.iter().any(|s| s.id == a.id);
        let mut next: Vec<ListAlert> = before.into_iter().filter(|a| !is_replaced(a)).collect();
        next.extend(set);
        let ids: HashSet<String> = next.iter().map(|a| a.id.clone()).collect();
        state.seen.retain(|key, _| key.split_once('|').is_some_and(|(id, _)| ids.contains(id)));
        state.due.retain(|id, _| ids.contains(id));
        state.alerts = next.clone();
        state.is_hurried = true;
        drop(state);
        self.file.write(&list_json(&next));
        self.hurry.notify_all();
        next
    }

    fn keep_looking(&self) {
        loop {
            lock(&self.state).is_hurried = false;
            for alert in self.list().into_iter().filter(|a| a.active) {
                let now = now();
                let mut state = lock(&self.state);
                if now < state.due.get(&alert.id).copied().unwrap_or(0) {
                    continue;
                }
                let step = alert.interval.ms().min(LONGEST_STEP);
                state.due.insert(alert.id.clone(), now.div_euclid(step) * step + step + SETTLES);
                drop(state);
                self.check(&alert);
                lock(&self.state).checked.insert(alert.id.clone(), tickr_feed::time::now());
                self.save_seen();
            }
            let until = Instant::now() + LOOK_EVERY;
            let mut state = lock(&self.state);
            while !state.is_hurried {
                let Some(left) = until.checked_duration_since(Instant::now()).filter(|l| !l.is_zero()) else {
                    break;
                };
                state = self.hurry.wait_timeout(state, left).unwrap_or_else(PoisonError::into_inner).0;
            }
        }
    }

    fn save_seen(&self) {
        let seen = lock(&self.state).seen.iter().map(|(key, t)| (key.clone(), (*t).into())).collect();
        self.seen_file.write(&Json::Object(seen));
    }

    fn check(&self, alert: &ListAlert) {
        let next = AtomicUsize::new(0);
        let work = || {
            while let Some(symbol) = alert.symbols.get(next.fetch_add(1, Ordering::Relaxed)) {
                // One symbol's fault mustn't stop every alert after it.
                let _ = catch_unwind(AssertUnwindSafe(|| self.check_symbol(alert, symbol)));
            }
        };
        together(vec![work; AT_ONCE]);
    }

    fn check_symbol(&self, alert: &ListAlert, symbol: &str) {
        let (now, key) = (now(), seen_key(&alert.id, symbol));
        let before = lock(&self.state).seen.get(&key).copied();
        let ms = alert.interval.ms();
        let missed = before.map_or(0, |before| ((now - before) as f64 / ms as f64).ceil() as i64).clamp(0, MOST_MISSED);
        let limit = alert.rule.bars_needed(&BuiltIn) + 2 + missed as usize;
        let ask = Ask { regular_hours: true, ..Ask::latest(limit) };
        // One that can't be had now is looked at again with the next bar.
        let Ok(mut bars) = self.feed.bars(symbol, alert.interval, &ask) else {
            return;
        };
        while bars.last().is_some_and(|b| !is_closed(symbol, b.time, alert.interval, now)) {
            bars.pop();
        }
        let Some(last) = bars.last().map(|b| b.time).filter(|_| bars.len() >= 3) else {
            return;
        };
        let mut state = lock(&self.state);
        if !state.alerts.contains(alert) || before.is_some_and(|before| last <= before) {
            return;
        }
        state.seen.insert(key, last);
        drop(state);
        let Some(before) = before else {
            return;
        };
        let setup = Setup::new(ms, Zone::Utc);
        let passes = |bars: &[Bar]| {
            let values = alert.rule.values(&BuiltIn, bars, &setup).unwrap_or_default();
            alert.rule.evaluate(bars, &values).is_some_and(|o| o.pass)
        };
        let crosses = matches!(alert.rule.op, Comparison::CrossesAbove | Comparison::CrossesBelow);
        let newer = (3..=bars.len()).rev().take_while(|end| bars[end - 1].time > before);
        let met = newer.into_iter().find(|end| passes(&bars[..*end]) && (crosses || !passes(&bars[..end - 1])));
        let Some(end) = met else {
            return;
        };
        self.save_seen();
        let bar = bars[end - 1];
        let text = crate::wire::time_text(bar.time)[..16].replace('T', " ");
        let when = if end == bars.len() { String::new() } else { format!(", on the bar of {text} UTC") };
        (self.tell)(AlertEvent {
            alert: alert.id.clone(),
            symbol: symbol.to_string(),
            text: format!(
                "{} {} · {} ({}){when}",
                ticker_of(symbol),
                alert.rule.describe(&BuiltIn),
                alert.interval.label(),
                alert.list_name
            ),
            price: bar.close,
            time: now,
            message: alert.message.clone(),
        });
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        match asked.method.as_str() {
            "GET" => ok(list_json(&self.list())),
            "POST" => {
                let body = asked.json(MAX_BODY)?;
                let invalid = |what: &str| HttpError::new(400, what);
                let (Json::List(set), Json::List(remove)) = (body.get("set"), body.get("remove")) else {
                    return refuse(400, "Invalid watchlist alerts");
                };
                let id = |v: &Json| v.text().map(str::to_string);
                let remove = remove.iter().map(id).collect::<Option<Vec<String>>>();
                let remove = remove.filter(|_| set.len() <= MOST).ok_or_else(|| invalid("Invalid watchlist alerts"))?;
                let set = set.iter().map(ListAlert::read).collect::<Option<Vec<ListAlert>>>();
                let set = set.ok_or_else(|| invalid("Invalid watchlist alert"))?;
                let ids: HashSet<&str> = set.iter().map(|a| a.id.as_str()).collect();
                if ids.len() != set.len() {
                    return refuse(400, "Duplicate alert ids");
                }
                ok(list_json(&self.change(set, &remove)))
            }
            _ => wrong_method(),
        }
    }
}
