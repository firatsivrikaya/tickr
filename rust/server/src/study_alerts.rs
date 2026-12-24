//! Alerts that wait for something an indicator shows. Each symbol, interval and choice of hours has one stream, shared by
//! all the alerts on it, that steps every indicator they need.

use crate::actor::Actor;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::date::{SECOND, Time};
use tickr_base::interval::Interval;
use tickr_feed::time::{after, apart, now};
use tickr_feed::{Ask, Feed, Following, Link, Live, Start, lock, together};
use tickr_market::indices::{market_day, market_zone};
use tickr_market::pine_symbol::pine_symbol;
use tickr_shared::alerts::{Alert, AlertLine, AlertStudy, BarClose, Clock, Condition, Hours, Term, series_met};
use tickr_study::def::{Def, Fundamentals, Needs, Outside, Params, Setup, Shown, Study, Texts};

const SEED_BARS: usize = 1000;
const FILINGS_EVERY: Duration = Duration::from_secs(3600);
const RETRY: Duration = Duration::from_secs(30);
const FILED: &str = "filed|";
/// How long a longer bar may lag behind a shorter one that closed with it.
const BEHIND: Time = 10 * SECOND;

pub type Filings = Arc<dyn Fn(&str) -> Option<Vec<Fundamentals>> + Send + Sync>;

/// An alert that is met: what it was at, and the value it waited for.
#[derive(Clone, Debug, PartialEq)]
pub struct Met {
    pub alert: String,
    pub price: f64,
    pub now: Time,
    pub value: f64,
}

/// What it needs from whoever holds the alerts. Each call may only look at, not change, the alerts.
pub trait Host: Sized + 'static {
    fn studies(&mut self) -> &mut StudyAlerts<Self>;
    /// Called after everything that may have met an alert.
    fn take_met(&mut self);
    fn def(&mut self, study: &AlertStudy) -> Option<Def>;
    /// None while a line's trading hours aren't known yet.
    fn clock(&mut self, symbol: &str, line: &AlertLine) -> Option<Clock>;
}

fn stream_key(symbol: &str, s: &AlertStudy) -> String {
    format!("{symbol}|{}|{}", s.interval, if s.hours == Some(Hours::Regular) { "regular" } else { "all" })
}

fn study_key(s: &AlertStudy) -> String {
    format!("{}|{}|{:?}|{:?}", s.id, s.script.as_deref().unwrap_or(""), s.params, s.texts)
}

/// The value that meets a term between two sets of an indicator's values and prices.
fn met(condition: Condition, s: &AlertStudy, before: (&[f64], f64), now: (&[f64], f64)) -> Option<f64> {
    let pick = |(values, _): (&[f64], f64), k: usize| values.get(k).copied().unwrap_or(f64::NAN);
    let subject = |at: (&[f64], f64)| s.subject.map_or(at.1, |k| pick(at, k));
    let target = |at: (&[f64], f64)| s.target.map_or(s.value.unwrap_or(f64::NAN), |k| pick(at, k));
    series_met(condition, (subject(before), target(before)), (subject(now), target(now))).then(|| subject(now))
}

/// Bars and filings that indicators read besides the chart's own.
#[derive(Default)]
struct Beside {
    series: Mutex<HashMap<String, Arc<Vec<Bar>>>>,
    filings: Mutex<Arc<Vec<Fundamentals>>>,
}

impl Outside for Beside {
    fn fundamentals(&self) -> Arc<Vec<Fundamentals>> {
        lock(&self.filings).clone()
    }

    fn series(&self, key: &str) -> Option<Arc<Vec<Bar>>> {
        lock(&self.series).get(key).cloned()
    }
}

impl Beside {
    fn merge(&self, key: &str, bar: Bar) {
        let mut all = lock(&self.series);
        let list = Arc::make_mut(all.entry(key.to_string()).or_default());
        match list.last_mut() {
            Some(last) if last.time == bar.time => *last = bar,
            Some(last) if last.time > bar.time => {}
            _ => list.push(bar),
        }
    }
}

struct Instance {
    study: Box<dyn Study>,
    shown: Shown,
    /// Its values at every closed bar, kept for alerts of several conditions.
    past: Option<Vec<Vec<f64>>>,
    closed: Vec<f64>,
    before_closed: Vec<f64>,
    tip: Vec<f64>,
    before_tip: Vec<f64>,
}

impl Instance {
    fn step(&mut self, bar: &Bar, commit: bool) {
        self.shown.clear();
        self.study.step(bar, commit, &[], &mut self.shown);
        let (own, before) =
            if commit { (&mut self.closed, &mut self.before_closed) } else { (&mut self.tip, &mut self.before_tip) };
        std::mem::swap(own, before);
        own.clone_from(&self.shown.values);
        if let Some(past) = self.past.as_mut().filter(|_| commit) {
            past.push(self.shown.values.clone());
        }
    }
}

/// Closes: of the last closed bar and the one before, and of the forming one now and as it last was.
#[derive(Clone, Copy, Default)]
struct Closes {
    before: f64,
    closed: f64,
    before_tip: f64,
    tip: f64,
}

struct Stream {
    symbol: String,
    interval: Interval,
    regular_hours: bool,
    alerts: Vec<Alert>,
    /// The studies of alerts with several conditions, and whose they are.
    combined: Vec<(String, AlertStudy)>,
    instances: BTreeMap<String, Instance>,
    beside: Arc<Beside>,
    rows: Vec<BarClose>,
    forming: Option<Bar>,
    closes: Closes,
    is_ready: bool,
    was_lost: bool,
    checked: Option<Time>,
    /// Goes up with every start, so that what an earlier one set off is told apart.
    token: u64,
    following: Option<Following>,
    series: Vec<Following>,
    retry: Option<Following>,
    refile: Option<Following>,
}

impl Stream {
    fn studies(&self) -> impl Iterator<Item = (&str, &AlertStudy)> {
        let own = self.alerts.iter().filter_map(|a| Some((a.id.as_str(), a.terms[0].study()?)));
        own.chain(self.combined.iter().map(|(id, s)| (id.as_str(), s)))
    }

    /// When the bar after a closed one began.
    fn start_after(&self, i: usize) -> Time {
        self.rows.get(i + 1).map(|r| r.time).or(self.forming.map(|f| f.time)).unwrap_or(Time::MAX)
    }

    fn is_behind(&self, t: Time) -> bool {
        self.forming.is_none_or(|f| f.time + self.interval.ms() <= t)
    }

    fn held_at(&self, condition: Condition, s: &AlertStudy, t: Time) -> bool {
        let past = self.instances.get(&study_key(s)).and_then(|i| i.past.as_ref());
        let i = (0..self.rows.len()).rev().find(|i| self.start_after(*i) <= t);
        let (Some(past), Some(i)) = (past, i) else {
            return false;
        };
        let at = |k: Option<usize>| {
            k.map_or((&[][..], f64::NAN), |k| (past.get(k).map_or(&[][..], Vec::as_slice), self.rows[k].close))
        };
        met(condition, s, at(i.checked_sub(1)), at(Some(i))).is_some()
    }

    fn holds(&self, condition: Condition, s: &AlertStudy) -> bool {
        let Closes { closed, tip, .. } = self.closes;
        let own = self.instances.get(&study_key(s));
        own.is_some_and(|i| met(condition, s, (&i.closed, closed), (&i.tip, tip)).is_some())
    }

    fn value(&self, s: &AlertStudy) -> Option<f64> {
        let own = self.instances.get(&study_key(s))?;
        s.subject.map_or(Some(self.closes.tip), |k| own.tip.get(k).copied())
    }
}

/// An alert of several conditions, and the streams its studies are on.
struct Combined {
    alert: Alert,
    streams: Vec<String>,
    is_up_to_date: bool,
}

pub struct StudyAlerts<H: Host> {
    own: Actor<H>,
    feed: Arc<dyn Feed>,
    filings: Filings,
    streams: BTreeMap<String, Stream>,
    combined: BTreeMap<String, Combined>,
    /// The last closed bar each alert was checked at, so that what happened while tickr was down still counts.
    pub seen: BTreeMap<String, Time>,
    pub met: Vec<Met>,
    next_token: u64,
}

/// What a start has to be fetched for.
struct Seed {
    bars: Vec<Bar>,
    /// None when they weren't asked for or can't be had.
    filings: Option<Vec<Fundamentals>>,
}

impl<H: Host> StudyAlerts<H> {
    pub fn new(own: Actor<H>, feed: Arc<dyn Feed>, filings: Filings, seen: BTreeMap<String, Time>) -> StudyAlerts<H> {
        let (streams, combined) = (BTreeMap::new(), BTreeMap::new());
        StudyAlerts { own, feed, filings, streams, combined, seen, met: Vec::new(), next_token: 0 }
    }

    /// Does something with this from another thread, then lets the host see what was met.
    fn later(own: &Actor<H>, job: impl FnOnce(&mut H) + Send + 'static) {
        own.tell(move |host| {
            job(host);
            host.take_met();
        });
    }

    pub fn value(&self, alert: &Alert) -> Option<f64> {
        let study = alert.terms[0].study()?;
        self.streams.get(&stream_key(&alert.symbol, study))?.value(study).filter(|v| v.is_finite())
    }

    pub fn checked(&self, alert: &Alert) -> Option<Time> {
        self.streams.get(&stream_key(&alert.symbol, alert.studies().next()?))?.checked
    }

    fn token(&mut self) -> u64 {
        self.next_token += 1;
        self.next_token
    }
}

/// Takes everything up again, as when the feeds change.
pub fn change_feed<H: Host>(host: &mut H, feed: Arc<dyn Feed>, alerts: &[Alert]) {
    let own = host.studies();
    own.streams.clear();
    own.combined.clear();
    own.feed = feed;
    set_alerts(host, alerts);
}

/// Watches these alerts and no others.
pub fn set_alerts<H: Host>(host: &mut H, alerts: &[Alert]) {
    let running: HashSet<&str> = alerts.iter().filter(|a| a.active).map(|a| a.id.as_str()).collect();
    host.studies().seen.retain(|key, _| running.contains(key.strip_prefix(FILED).unwrap_or(key)));
    let mut runnable: Vec<&Alert> = alerts.iter().filter(|a| a.active && a.is_on_bars()).collect();
    runnable.retain(|a| a.studies().all(|s| host.def(s).is_some()));

    #[derive(Default)]
    struct Group {
        alerts: Vec<Alert>,
        combined: Vec<(String, AlertStudy)>,
    }
    let mut groups: BTreeMap<String, (String, AlertStudy, Group)> = BTreeMap::new();
    for a in &runnable {
        for study in a.studies() {
            let key = stream_key(&a.symbol, study);
            let (.., group) = groups.entry(key).or_insert_with(|| (a.symbol.clone(), study.clone(), Group::default()));
            if a.terms.len() > 1 {
                group.combined.push((a.id.clone(), study.clone()));
            } else {
                group.alerts.push((*a).clone());
            }
        }
    }
    let own = host.studies();
    own.streams.retain(|key, _| groups.contains_key(key));
    let before = std::mem::take(&mut own.combined);
    for a in runnable.iter().filter(|a| a.terms.len() > 1) {
        let streams = a.studies().map(|s| stream_key(&a.symbol, s)).collect();
        let is_up_to_date = before.get(&a.id).is_some_and(|c| c.is_up_to_date);
        own.combined.insert(a.id.clone(), Combined { alert: (*a).clone(), streams, is_up_to_date });
    }
    let mut begin = Vec::new();
    for (key, (symbol, study, Group { alerts, combined })) in groups {
        let stream = own.streams.entry(key.clone()).or_insert_with(|| Stream {
            symbol,
            interval: study.interval,
            regular_hours: study.hours == Some(Hours::Regular),
            alerts: Vec::new(),
            combined: Vec::new(),
            instances: BTreeMap::new(),
            beside: Arc::default(),
            rows: Vec::new(),
            forming: None,
            closes: Closes::default(),
            is_ready: false,
            was_lost: false,
            checked: None,
            token: 0,
            following: None,
            series: Vec::new(),
            retry: None,
            refile: None,
        });
        (stream.alerts, stream.combined) = (alerts, combined);
        let wanted: HashSet<String> = stream.studies().map(|(_, s)| study_key(s)).collect();
        let has_past = |s: &AlertStudy| stream.instances.get(&study_key(s)).is_some_and(|i| i.past.is_some());
        let is_missing = wanted.iter().any(|key| !stream.instances.contains_key(key))
            || !stream.combined.iter().all(|(_, s)| has_past(s));
        stream.instances.retain(|key, _| wanted.contains(key));
        if is_missing {
            begin.push(key);
        }
    }
    begin.iter().for_each(|key| start(host, key));
}

fn reads_filings<H: Host>(host: &mut H, key: &str) -> bool {
    let studies: Vec<AlertStudy> =
        host.studies().streams.get(key).into_iter().flat_map(Stream::studies).map(|(_, s)| s.clone()).collect();
    studies.iter().any(|s| host.def(s).is_some_and(|d| d.needs == Needs::Fundamentals))
}

/// Reads the bars so far on another thread, then goes on in `seeded`.
fn start<H: Host>(host: &mut H, key: &str) {
    let wants_filings = reads_filings(host, key);
    let own = host.studies();
    let token = own.token();
    let (feed, filings, actor) = (own.feed.clone(), own.filings.clone(), own.own.clone());
    let Some(stream) = own.streams.get_mut(key) else {
        return;
    };
    stream.token = token;
    stream.is_ready = false;
    (stream.retry, stream.following) = (None, None);
    let (symbol, interval, regular_hours) = (stream.symbol.clone(), stream.interval, stream.regular_hours);
    let key = key.to_string();
    apart(move || {
        let ask = Ask { regular_hours, ..Ask::latest(SEED_BARS) };
        let (bars, filings) = std::thread::scope(|s| {
            let filings = wants_filings.then(|| s.spawn(|| filings(&symbol)));
            let bars = feed.bars(&symbol, interval, &ask).unwrap_or_default();
            (bars, filings.and_then(|f| f.join().ok()).flatten())
        });
        StudyAlerts::later(&actor, move |host: &mut H| {
            seeded(host, &key, token, Seed { bars, filings }, wants_filings)
        });
    });
}

/// Looks for new filings every hour.
fn watch_filings<H: Host>(own: &mut StudyAlerts<H>, key: &str, was_answered: bool) {
    let (filings, actor) = (own.filings.clone(), own.own.clone());
    let Some(stream) = own.streams.get_mut(key) else {
        return;
    };
    let (symbol, key) = (stream.symbol.clone(), key.to_string());
    let look = move || {
        apart(move || {
            let found = filings(&symbol);
            StudyAlerts::later(&actor, move |host: &mut H| {
                let was_answered = found.is_some();
                let Some(stream) = host.studies().streams.get(&key) else {
                    return;
                };
                let last = |all: &[Fundamentals]| all.last().map(|f| f.time);
                let is_news = found.as_ref().is_some_and(|f| last(f) != last(&lock(&stream.beside.filings)));
                if is_news {
                    // It reads them again itself.
                    start(host, &key);
                } else {
                    watch_filings(host.studies(), &key, was_answered);
                }
            });
        });
    };
    stream.refile = Some(after(if was_answered { FILINGS_EVERY } else { RETRY }, look));
}

/// Has the bars since the news of a filing looked at again: what it says holds from when it was filed, which is before
/// the bars already seen.
fn rewind_to_filings<H: Host>(host: &mut H, key: &str) {
    let Some(stream) = host.studies().streams.get(key) else {
        return;
    };
    let filings = lock(&stream.beside.filings).clone();
    let interval = stream.interval.ms();
    let studies: Vec<(String, AlertStudy)> = stream.studies().map(|(id, s)| (id.to_string(), s.clone())).collect();
    let Some(latest) = filings.last().map(|f| f.time) else {
        return;
    };
    for (id, study) in studies {
        if host.def(&study).is_none_or(|d| d.needs != Needs::Fundamentals) {
            continue;
        }
        let seen = &mut host.studies().seen;
        let known = seen.insert(format!("{FILED}{id}"), latest);
        let news = known.and_then(|known| filings.iter().find(|f| f.time > known));
        if let (Some(news), Some(at)) = (news, seen.get_mut(&id)) {
            *at = (*at).min(news.time - interval - 1);
        }
    }
}

fn seeded<H: Host>(host: &mut H, key: &str, token: u64, seed: Seed, wants_filings: bool) {
    let Some(stream) = host.studies().streams.get_mut(key).filter(|s| s.token == token) else {
        return;
    };
    let was_answered = seed.filings.is_some();
    if let Some(filings) = seed.filings {
        *lock(&stream.beside.filings) = Arc::new(filings);
    }
    if wants_filings {
        watch_filings(host.studies(), key, was_answered);
    }
    let bars = seed.bars;
    let Some((forming, closed)) = bars.split_last().filter(|(_, closed)| !closed.is_empty()) else {
        let (actor, again) = (host.studies().own.clone(), key.to_string());
        let retry = after(RETRY, move || {
            StudyAlerts::later(&actor, move |host: &mut H| {
                if host.studies().streams.get(&again).is_some_and(|s| s.token == token) {
                    start(host, &again);
                }
            })
        });
        if let Some(stream) = host.studies().streams.get_mut(key) {
            stream.retry = Some(retry);
        }
        return;
    };
    rewind_to_filings(host, key);

    let own = host.studies();
    let seen = own.seen.clone();
    let Some(stream) = own.streams.get(key) else {
        return;
    };
    let (alerts, symbol) = (stream.alerts.clone(), stream.symbol.clone());
    let combined: HashSet<String> = stream.combined.iter().map(|(_, s)| study_key(s)).collect();
    let studies: Vec<AlertStudy> = stream.studies().map(|(_, s)| s.clone()).collect();
    let day_symbol = symbol.clone();
    let setup = Setup {
        symbol: symbol.clone(),
        regular_hours: stream.regular_hours,
        day_of: Some(Arc::new(move |t| market_day(&day_symbol, t))),
        outside: stream.beside.clone(),
        ..Setup::new(stream.interval.ms(), market_zone(&symbol))
    };
    let mut instances: BTreeMap<String, Instance> = BTreeMap::new();
    let mut missed: BTreeMap<String, (f64, f64)> = BTreeMap::new();
    let mut asks: Vec<String> = Vec::new();
    for study in studies {
        let name = study_key(&study);
        if instances.contains_key(&name) {
            continue;
        }
        let Some(def) = host.def(&study) else {
            continue;
        };
        let mut params = Params::default();
        study.params.iter().for_each(|(k, v)| params.set(k, *v));
        let mut own = Instance {
            study: (def.create)(&params, &setup, &Texts(study.texts.clone())),
            shown: Shown::default(),
            past: combined.contains(&name).then(Vec::new),
            closed: Vec::new(),
            before_closed: Vec::new(),
            tip: Vec::new(),
            before_tip: Vec::new(),
        };
        own.study.expect(closed.len(), forming.time);
        let waiting: Vec<(&Alert, &Term, &AlertStudy, Time)> = alerts
            .iter()
            .filter_map(|a| Some((a, &a.terms[0], a.terms[0].study()?, *seen.get(&a.id)?)))
            .filter(|(_, _, s, _)| study_key(s) == name)
            .collect();
        let mut before = f64::NAN;
        for bar in closed {
            own.step(bar, true);
            for (alert, term, s, since) in &waiting {
                if bar.time <= *since || alert.fired.is_some_and(|fired| fired >= bar.time) {
                    continue;
                }
                let found = met(term.condition, s, (&own.before_closed, before), (&own.closed, bar.close));
                if let Some(value) = found {
                    missed.insert(alert.id.clone(), (bar.close, value));
                }
            }
            before = bar.close;
        }
        own.step(forming, false);
        own.before_tip = own.tip.clone();
        asks.extend(own.study.asks());
        instances.insert(name, own);
    }
    if load_series(host, key, token, asks) {
        return;
    }

    let last = closed[closed.len() - 1];
    let now = now();
    let own = host.studies();
    for alert in &alerts {
        own.seen.insert(alert.id.clone(), last.time);
        if let Some((price, value)) = missed.get(&alert.id).filter(|_| alert.is_ready(now)) {
            own.met.push(Met { alert: alert.id.clone(), price: *price, now, value: *value });
        }
    }
    let (feed, actor) = (own.feed.clone(), own.own.clone());
    let Some(stream) = own.streams.get_mut(key) else {
        return;
    };
    let before = closed.len().checked_sub(2).map_or(f64::NAN, |k| closed[k].close);
    stream.closes = Closes { before, closed: last.close, before_tip: forming.close, tip: forming.close };
    stream.forming = Some(*forming);
    stream.rows = closed.iter().map(|b| BarClose { time: b.time, close: b.close }).collect();
    stream.instances = instances;
    stream.was_lost = false;
    let name = key.to_string();
    let hear = move |live| {
        let name = name.clone();
        StudyAlerts::later(&actor, move |host: &mut H| match live {
            Live::Bar(bar) => hear_bar(host, &name, token, bar),
            Live::State(link) => hear_link(host, &name, token, link),
            // Only bars of trades have gaps, and alerts don't run on those.
            Live::Gap => {}
        });
    };
    let begin = Start { seed: Some(*forming), regular_hours: stream.regular_hours, dividends: false };
    stream.following = Some(feed.follow(&stream.symbol, stream.interval, begin, Arc::new(hear)));
    stream.is_ready = true;
    check_combined(host, key, true);
}

/// Fetches the bars of what scripts ask for, then starts again. False when there is nothing new to fetch.
fn load_series<H: Host>(host: &mut H, key: &str, token: u64, asks: Vec<String>) -> bool {
    let own = host.studies();
    let (feed, actor) = (own.feed.clone(), own.own.clone());
    let Some(stream) = own.streams.get(key) else {
        return false;
    };
    let mut known = lock(&stream.beside.series);
    let mut missing: Vec<String> = asks.into_iter().filter(|a| !known.contains_key(a)).collect();
    missing.sort();
    missing.dedup();
    missing.iter().for_each(|a| drop(known.insert(a.clone(), Arc::default())));
    drop(known);
    if missing.is_empty() {
        return false;
    }
    let (beside, symbol, interval) = (stream.beside.clone(), stream.symbol.clone(), stream.interval);
    let (regular_hours, key) = (stream.regular_hours, key.to_string());
    apart(move || {
        let load = |ask: &String| {
            let (symbol, interval) = series_of(ask, &symbol, interval)?;
            let bars = feed.bars(&symbol, interval, &Ask { regular_hours, ..Ask::latest(SEED_BARS) });
            bars.unwrap_or_default().into_iter().for_each(|bar| beside.merge(ask, bar));
            let (own, ask) = (beside.clone(), ask.clone());
            let hear = move |live| {
                if let Live::Bar(bar) = live {
                    own.merge(&ask, bar);
                }
            };
            Some(feed.follow(&symbol, interval, Start { regular_hours, ..Start::default() }, Arc::new(hear)))
        };
        let following = together(missing.iter().map(|ask| || load(ask)).collect());
        StudyAlerts::later(&actor, move |host: &mut H| {
            if let Some(stream) = host.studies().streams.get_mut(&key) {
                stream.series.extend(following.into_iter().flatten());
                if stream.token == token {
                    start(host, &key);
                }
            }
        });
    });
    true
}

/// The symbol and interval a script means by `NASDAQ:AAPL|60`, or by `5` for its own symbol.
pub fn series_of(ask: &str, symbol: &str, interval: Interval) -> Option<(String, Interval)> {
    let (named, frame) = ask.rsplit_once('|').map_or((None, ask), |(s, f)| (Some(s), f));
    let symbol = named.map_or_else(|| Some(symbol.to_string()), pine_symbol)?;
    Some((symbol, if frame.is_empty() { interval } else { Interval::pine(frame)? }))
}

fn hear_link<H: Host>(host: &mut H, key: &str, token: u64, link: Link) {
    let Some(stream) = host.studies().streams.get_mut(key).filter(|s| s.token == token) else {
        return;
    };
    match link {
        Link::Closed => (stream.was_lost, stream.is_ready) = (true, false),
        // Bars may have closed meanwhile.
        Link::Open if stream.was_lost => start(host, key),
        _ => {}
    }
}

fn hear_bar<H: Host>(host: &mut H, key: &str, token: u64, bar: Bar) {
    let own = host.studies();
    let Some(stream) = own.streams.get_mut(key).filter(|s| s.token == token) else {
        return;
    };
    let Some(forming) = stream.forming.filter(|f| bar.time >= f.time) else {
        return;
    };
    let now = now();
    stream.checked = Some(now);
    if bar.time > forming.time {
        stream.instances.values_mut().for_each(|i| i.step(&forming, true));
        stream.rows.push(BarClose { time: forming.time, close: forming.close });
        if stream.rows.len() > SEED_BARS {
            stream.rows.remove(0);
            stream.instances.values_mut().filter_map(|i| i.past.as_mut()).for_each(|past| drop(past.remove(0)));
        }
        (stream.closes.before, stream.closes.closed) = (stream.closes.closed, forming.close);
        evaluate(stream, true, now, &mut own.met);
        for alert in &stream.alerts {
            own.seen.insert(alert.id.clone(), forming.time);
        }
    }
    stream.forming = Some(bar);
    stream.instances.values_mut().for_each(|i| i.step(&bar, false));
    (stream.closes.before_tip, stream.closes.tip) = (stream.closes.tip, bar.close);
    evaluate(stream, false, now, &mut own.met);
    check_combined(host, key, false);
}

fn evaluate(stream: &Stream, is_close: bool, now: Time, out: &mut Vec<Met>) {
    for alert in &stream.alerts {
        let term = &alert.terms[0];
        let Some(s) = term.study().filter(|s| s.on_close == is_close && alert.is_ready(now)) else {
            continue;
        };
        let Some(i) = stream.instances.get(&study_key(s)) else {
            continue;
        };
        let c = stream.closes;
        let (before, at) = if is_close {
            ((&i.before_closed[..], c.before), (&i.closed[..], c.closed))
        } else {
            ((&i.before_tip[..], c.before_tip), (&i.tip[..], c.tip))
        };
        if let Some(value) = met(term.condition, s, before, at) {
            out.push(Met { alert: alert.id.clone(), price: at.1, now, value });
        }
    }
}

fn check_combined<H: Host>(host: &mut H, key: &str, was_seeded: bool) {
    let own = host.studies();
    let ids: Vec<String> =
        own.combined.iter().filter(|(_, c)| c.streams.iter().any(|s| s == key)).map(|(id, _)| id.clone()).collect();
    for id in ids {
        if let Some(c) = host.studies().combined.get_mut(&id) {
            c.is_up_to_date &= !was_seeded;
        }
        check_one(host, &id, now());
    }
}

/// Whether every condition holds between two closes. None while a line's trading hours aren't known.
fn all_hold(
    terms: &[Term],
    clocks: &[Option<Clock>],
    (before, bar): (BarClose, BarClose),
    study_holds: impl Fn(&AlertStudy, Condition) -> bool,
) -> Option<bool> {
    let mut all = true;
    for (term, clock) in terms.iter().zip(clocks) {
        let clock = clock.as_ref()?;
        all = all
            && match term.study() {
                // A script's own condition is a line that is above nothing while it holds.
                Some(s) if s.script.is_some() => study_holds(s, Condition::Above),
                Some(s) => study_holds(s, term.condition),
                None => term.is_met_by_bars(before, bar, clock),
            };
    }
    Some(all)
}

fn check_one<H: Host>(host: &mut H, id: &str, now: Time) {
    let Some(alert) = host.studies().combined.get(id).map(|c| c.alert.clone()) else {
        return;
    };
    let clocks: Vec<Option<Clock>> = alert
        .terms
        .iter()
        .map(|t| t.line().map_or(Some(Clock::Continuous), |line| host.clock(&alert.symbol, line)))
        .collect();
    let own = host.studies();
    let Some(c) = own.combined.get_mut(id) else {
        return;
    };
    let streams: Vec<&Stream> = c.streams.iter().filter_map(|key| own.streams.get(key)).collect();
    let is_ready = streams.len() == c.streams.len() && streams.iter().all(|s| s.is_ready);
    // The shortest interval leads, as its bars tell the soonest.
    let Some(lead) = streams.iter().min_by_key(|s| s.interval.ms()).filter(|_| is_ready) else {
        return;
    };
    if alert.is_expired(now) {
        return;
    }
    let rows = &lead.rows;
    let (Some(last), Some(forming)) = (rows.len().checked_sub(1), lead.forming) else {
        return;
    };
    let stream_of = |s: &AlertStudy| own.streams.get(&stream_key(&alert.symbol, s));
    let is_on_close = alert.studies().all(|s| s.on_close);
    let since = own.seen.get(id).copied().filter(|since| rows[last].time > *since);
    let mut missed = None;
    if let Some(since) = since.filter(|_| is_on_close || !c.is_up_to_date) {
        let end = lead.start_after(last);
        if now < end + BEHIND && streams.iter().any(|s| s.is_behind(end)) {
            return;
        }
        for i in (1..=last).rev().take_while(|i| rows[*i].time > since) {
            let t = lead.start_after(i);
            if alert.fired.is_some_and(|fired| fired >= if is_on_close { t } else { rows[i].time }) {
                break;
            }
            let holds = |s: &AlertStudy, k| stream_of(s).is_some_and(|stream| stream.held_at(k, s, t));
            let Some(held) = all_hold(&alert.terms, &clocks, (rows[i - 1], rows[i]), holds) else {
                return;
            };
            if held {
                missed = Some(rows[i]);
                break;
            }
        }
    }
    own.seen.insert(id.to_string(), rows[last].time);
    c.is_up_to_date = true;
    let clock = clocks[0].clone().unwrap_or(Clock::Continuous);
    let fire = |bar: BarClose| {
        let value = alert.terms[0].level(bar.time, &clock);
        Met { alert: id.to_string(), price: bar.close, now, value }
    };
    if let Some(bar) = missed {
        own.met.push(fire(bar));
        return;
    }
    let rests = alert.fired.is_some_and(|f| f >= forming.time || now - f < tickr_shared::alerts::REPEAT_COOLDOWN);
    if is_on_close || rests {
        return;
    }
    let tip = BarClose { time: forming.time.max(now), close: forming.close };
    let holds = |s: &AlertStudy, k| stream_of(s).is_some_and(|stream| stream.holds(k, s));
    if all_hold(&alert.terms, &clocks, (rows[last], tip), holds) == Some(true) {
        own.met.push(fire(tip));
    }
}
