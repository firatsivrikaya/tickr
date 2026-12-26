//! Evaluates every alert around the clock and tells whoever should know.

use crate::actor::Actor;
use crate::file::{JsonFile, numbers};
use crate::held_bars::unique;
use crate::prices::{PriceFeeds, Priced, Prices};
use crate::scripts::Scripts;
use crate::study_alerts::{Filings, Host, Met, StudyAlerts, change_feed, set_alerts};
use crate::web::{Board, Reply, answered, ok, refuse, wrong_method};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::number::{format_price, price_precision};
use tickr_base::object;
use tickr_feed::time::{after, apart, every, now};
use tickr_feed::{Feed, Following};
use tickr_market::formula::Formula;
use tickr_market::symbol::ticker_of;
use tickr_net::server::{Asked, HttpError};
use tickr_shared::alerts::{
    Alert, AlertEvent, AlertLine, AlertStudy, CLOCK_AFTER, CLOCK_BEFORE, Clock, Hours, LOG_LIMIT, PriceWatch, expire,
    next_expiry,
};
use tickr_shared::{MAX_SCRIPT_LENGTH, is_script_hash};
use tickr_study::catalog;
use tickr_study::def::Def;

const MOST_ALERTS: usize = 10_000;
const MAX_BODY: usize = 1_000_000;
const VALUES_EVERY: Duration = Duration::from_secs(5);
const PRICES_EVERY: Duration = Duration::from_secs(30);
/// How long after a start alerts are held back, while a page that watched them meanwhile says which already fired.
const HANDOVER: Duration = Duration::from_secs(10);
const CLOCK_RETRY: Duration = Duration::from_secs(60);

/// A price as an alert shows it.
pub fn shown_price(price: f64) -> String {
    format_price(price, price_precision(price))
}

/// Tells of what fired. Whether it did so quietly.
type Notify = Box<dyn Fn(&AlertEvent) -> bool + Send>;

/// The trading hours lines of a symbol are read by.
struct Known {
    from: Time,
    to: Time,
    clock: Option<Clock>,
    is_loading: bool,
}

pub struct Setup {
    pub feed: Arc<dyn Feed>,
    pub prices: PriceFeeds,
    pub filings: Filings,
    pub notify: Notify,
    pub handover: Duration,
}

impl Setup {
    pub fn new(feed: Arc<dyn Feed>, prices: PriceFeeds, filings: Filings, notify: Notify) -> Setup {
        Setup { feed, prices, filings, notify, handover: HANDOVER }
    }
}

struct Desk {
    own: Actor<Desk>,
    alerts: Vec<Alert>,
    log: Vec<AlertEvent>,
    alerts_file: JsonFile,
    log_file: JsonFile,
    prices_file: JsonFile,
    seen_file: JsonFile,
    feed: Arc<dyn Feed>,
    prices: Prices,
    watch: PriceWatch,
    watched: HashSet<String>,
    /// Formulas that are watched, and the last price of each symbol in them.
    formulas: Vec<(String, Formula)>,
    legs: HashMap<String, f64>,
    /// When each symbol last had a price.
    priced: HashMap<String, Time>,
    clocks: HashMap<String, Known>,
    studies: StudyAlerts<Desk>,
    scripts: Scripts,
    values: Option<Following>,
    /// What was met during the handover.
    held: Option<BTreeMap<String, (Option<Time>, Met)>>,
    expiry: Option<Following>,
    notify: Notify,
    board: Arc<Board>,
    _timers: Vec<Following>,
}

fn alerts_json(alerts: &[Alert]) -> Json {
    Json::List(alerts.iter().map(Alert::json).collect())
}

fn log_json(log: &[AlertEvent]) -> Json {
    Json::List(log.iter().map(AlertEvent::json).collect())
}

fn read_alerts(file: &JsonFile) -> Vec<Alert> {
    let Some(saved) = file.read() else {
        return Vec::new();
    };
    let alerts: Vec<Alert> = saved.list().iter().filter_map(Alert::read).collect();
    let invalid = saved.list().len() - alerts.len();
    if invalid > 0 || !matches!(saved, Json::List(_)) {
        eprintln!("[alerts] alerts.json holds {invalid} invalid alerts; {}", file.keep_copy("invalid"));
    }
    alerts
}

impl Host for Desk {
    fn studies(&mut self) -> &mut StudyAlerts<Desk> {
        &mut self.studies
    }

    fn take_met(&mut self) {
        for met in std::mem::take(&mut self.studies.met) {
            self.fire(met);
        }
    }

    fn def(&mut self, study: &AlertStudy) -> Option<Def> {
        match &study.script {
            Some(hash) => self.scripts.def(hash, &study.id),
            None => catalog::find(&study.id).cloned(),
        }
    }

    fn clock(&mut self, symbol: &str, line: &AlertLine) -> Option<Clock> {
        let is_regular = line.hours == Some(Hours::Regular);
        let key = format!("{symbol}|{is_regular}|{}", line.daily);
        let (now, need) = (now(), line.from.0.min(line.to.0));
        let known = self.clocks.entry(key.clone()).or_insert(Known { from: 0, to: 0, clock: None, is_loading: false });
        let is_enough = known.from <= need && known.to >= now;
        if !is_enough && !known.is_loading {
            known.is_loading = true;
            let (own, feed) = (self.own.clone(), self.feed.clone());
            let (symbol, line) = (symbol.to_string(), line.clone());
            let (from, to) = (need - CLOCK_BEFORE, now + CLOCK_AFTER);
            apart(move || {
                let found = trading_hours(&*feed, &symbol, from, to);
                if found.is_err() {
                    std::thread::sleep(CLOCK_RETRY);
                }
                own.tell(move |desk| {
                    let Some(known) = desk.clocks.get_mut(&key) else {
                        return;
                    };
                    known.is_loading = false;
                    if let Ok(sessions) = found {
                        let clock = sessions.map_or(Clock::Continuous, |s| Clock::for_line(&line, &s));
                        *known = Known { from, to, clock: Some(clock), is_loading: false };
                    }
                });
            });
        }
        known.clock.clone()
    }
}

type Sessions = Option<Vec<tickr_base::session::Session>>;

/// The sessions a line's time is counted by. None where the market never closes: only stocks, and indices made from
/// funds, have lines that skip the hours between.
fn trading_hours(feed: &dyn Feed, symbol: &str, from: Time, to: Time) -> Result<Sessions, tickr_feed::FeedError> {
    use tickr_market::{
        indices::index_info,
        symbol::{Market, market_of},
    };
    let is_stock = market_of(symbol) == Market::Us || index_info(symbol).is_some_and(|i| i.etf.is_some());
    if is_stock { feed.sessions(symbol, from, to) } else { Ok(None) }
}

impl Desk {
    fn hear(&mut self, symbol: &str, price: f64) {
        self.check(symbol, price);
        if !self.formulas.iter().any(|(_, f)| f.legs.iter().any(|leg| leg == symbol)) {
            return;
        }
        self.legs.insert(symbol.to_string(), price);
        let worth = |(id, f): &(String, Formula)| {
            let legs: Vec<f64> = f.legs.iter().map(|leg| self.legs.get(leg).copied().unwrap_or(f64::NAN)).collect();
            let value = f.root.worth(&legs);
            (f.legs.iter().any(|leg| leg == symbol) && value.is_finite()).then(|| (id.clone(), value))
        };
        let worths: Vec<(String, f64)> = self.formulas.iter().filter_map(worth).collect();
        for (id, value) in worths {
            self.check(&id, value);
        }
    }

    fn check(&mut self, symbol: &str, price: f64) {
        let now = now();
        self.priced.insert(symbol.to_string(), now);
        let lines = self.alerts.iter().filter(|a| a.symbol == symbol && a.active).flat_map(|a| &a.terms);
        let lines: Vec<AlertLine> = lines.filter_map(|t| t.line().cloned()).collect();
        let clocks: Vec<(AlertLine, Option<Clock>)> =
            lines.into_iter().map(|line| (line.clone(), self.clock(symbol, &line))).collect();
        let clock = |line: &AlertLine| clocks.iter().find(|(own, _)| own == line)?.1.clone();
        let fired = self.watch.check(&self.alerts, symbol, price, now, clock);
        let met =
            |f: tickr_shared::alerts::Fired| Met { alert: self.alerts[f.alert].id.clone(), price, now, value: f.level };
        let met: Vec<Met> = fired.into_iter().map(met).collect();
        met.into_iter().for_each(|m| self.fire(m));
    }

    fn fire(&mut self, met: Met) {
        let Some(alert) = self.alerts.iter_mut().find(|a| a.id == met.alert && a.active) else {
            return;
        };
        if let Some(held) = &mut self.held {
            held.entry(met.alert.clone()).or_insert((alert.fired, met));
            return;
        }
        let ticker = ticker_of(&alert.symbol).into_owned();
        let event = alert.fire(met.price, met.now, &ticker, &shown_price(met.value));
        self.alerts_file.write(&alerts_json(&self.alerts));
        self.record(event);
        self.board.tell("alerts", &alerts_json(&self.alerts));
        self.follow();
    }

    /// Notes something that fired, and tells of it.
    fn record(&mut self, event: AlertEvent) {
        let mut told = event.json();
        if (self.notify)(&event) {
            told.set("quiet", true);
        }
        self.board.tell("fired", &told);
        self.log.insert(0, event);
        self.log.truncate(LOG_LIMIT);
        self.log_file.write(&log_json(&self.log));
    }

    /// Ends the handover: what was met fires now, unless it is known to have fired already.
    fn release(&mut self) {
        for (id, (fired, met)) in self.held.take().unwrap_or_default() {
            if self.alerts.iter().any(|a| a.id == id && a.fired == fired) {
                self.fire(met);
            }
        }
    }

    fn replace(&mut self, alerts: Vec<Alert>) {
        self.alerts = alerts;
        self.alerts_file.write(&alerts_json(&self.alerts));
        let hashes = self.script_hashes().into_iter().collect();
        self.scripts.keep_only(&hashes);
        self.follow();
        self.board.tell("alerts", &alerts_json(&self.alerts));
    }

    fn change(&mut self, mut set: Vec<Alert>, remove: &[String]) -> Json {
        let mut next: Vec<Alert> = Vec::new();
        for alert in self.alerts.iter().filter(|a| !remove.contains(&a.id)) {
            let edited = set.iter().position(|a| a.id == alert.id).map(|k| set.remove(k));
            next.push(edited.unwrap_or_else(|| alert.clone()));
        }
        // One that is changed and removed at once is gone.
        set.retain(|a| !self.alerts.iter().any(|own| own.id == a.id));
        next.extend(set);
        self.replace(next);
        let missing: Vec<String> = self.script_hashes().into_iter().filter(|h| !self.scripts.has(h)).collect();
        object! { "alerts" => alerts_json(&self.alerts), "missingScripts" => missing }
    }

    fn script_hashes(&self) -> Vec<String> {
        unique(self.alerts.iter().flat_map(Alert::studies).filter_map(|s| s.script.clone()).collect())
    }

    /// Expires what is due, and wakes again for the next.
    fn watch_expiry(&mut self) {
        self.expiry = next_expiry(&self.alerts).map(|at| {
            let own = self.own.clone();
            let wait = Duration::from_millis((at - now()).max(0) as u64);
            after(wait, move || {
                own.tell(|desk| {
                    let mut alerts = desk.alerts.clone();
                    if expire(&mut alerts, now()) {
                        desk.replace(alerts);
                    } else {
                        desk.watch_expiry();
                    }
                });
            })
        });
    }

    fn values_json(&self) -> Json {
        let value = |a: &Alert| Some((a.id.clone(), self.studies.value(a)?.into()));
        Json::Object(self.alerts.iter().filter_map(value).collect())
    }

    /// Follows what the alerts need and nothing else.
    fn follow(&mut self) {
        self.watch_expiry();
        let alerts = self.alerts.clone();
        set_alerts(self, &alerts);
        let is_on_bars = alerts.iter().any(|a| a.active && a.is_on_bars());
        if !is_on_bars {
            self.values = None;
        } else if self.values.is_none() {
            let own = self.own.clone();
            let tell = |desk: &mut Desk| desk.board.tell("values", &desk.values_json());
            self.values = Some(every(VALUES_EVERY, move || own.tell(tell)));
        }
        let active: HashSet<String> =
            alerts.iter().filter(|a| a.active && !a.is_on_bars()).map(|a| a.symbol.clone()).collect();
        for symbol in self.watched.difference(&active) {
            self.watch.forget(symbol);
        }
        self.formulas = active.iter().filter_map(|id| Some((id.clone(), Formula::of(id)?))).collect();
        let legs: HashSet<String> = self.formulas.iter().flat_map(|(_, f)| f.legs.clone()).collect();
        self.legs.retain(|leg, _| legs.contains(leg));
        self.prices.follow(active.union(&legs));
        self.watched = active;
    }

    fn save_prices(&mut self) {
        let seen = self.watch.seen().iter().map(|(s, p)| (s.clone(), (*p).into())).collect();
        self.prices_file.write(&Json::Object(seen));
        let seen = self.studies.seen.iter().map(|(id, t)| (id.clone(), (*t).into())).collect();
        self.seen_file.write(&Json::Object(seen));
    }

    fn snapshot(&self) -> Json {
        object! { "alerts" => alerts_json(&self.alerts), "log" => log_json(&self.log), "values" => self.values_json() }
    }

    fn checks(&self) -> Vec<Json> {
        let check = |a: &Alert| {
            let on_bars = a.is_on_bars();
            let checked = if on_bars { self.studies.checked(a) } else { self.priced.get(&a.symbol).copied() };
            check_json(&a.id, if on_bars { "indicator" } else { "price" }, &a.symbol, checked)
        };
        self.alerts.iter().filter(|a| a.active).map(check).collect()
    }
}

/// When an alert was last looked at.
pub fn check_json(id: &str, kind: &str, subject: &str, checked: Option<Time>) -> Json {
    object! { "id" => id, "kind" => kind, "subject" => subject, "checked" => checked }
}

#[derive(Clone)]
pub struct Alerts {
    desk: Actor<Desk>,
    pub board: Arc<Board>,
}

fn read_change(body: &Json) -> Result<(Vec<Alert>, Vec<String>), HttpError> {
    let invalid = || HttpError::new(400, "Invalid alerts");
    let (set, remove) = (body.get("set"), body.get("remove"));
    if !matches!((set, remove), (Json::List(set), Json::List(remove)) if set.len().max(remove.len()) <= MOST_ALERTS) {
        return Err(invalid());
    }
    let set: Vec<Alert> = set.list().iter().map(Alert::read).collect::<Option<_>>().ok_or_else(invalid)?;
    let id = |v: &Json| v.text().map(str::to_string);
    let remove = remove.list().iter().map(id).collect::<Option<_>>().ok_or_else(invalid)?;
    let ids: HashSet<&str> = set.iter().map(|a| a.id.as_str()).collect();
    if ids.len() != set.len() { refuse(400, "Duplicate alert ids") } else { Ok((set, remove)) }
}

impl Alerts {
    pub fn start(data: &Path, setup: Setup) -> Alerts {
        let board = Arc::new(Board::default());
        let (own_board, data) = (board.clone(), data.to_path_buf());
        let desk = Actor::start("alerts", move |own: Actor<Desk>| {
            let Setup { feed, prices, filings, notify, handover } = setup;
            let file = |name| JsonFile::new(&data, name);
            let (alerts_file, log_file) = (file("alerts.json"), file("alert-log.json"));
            let (prices_file, seen_file) = (file("alert-prices.json"), file("study-alert-seen.json"));
            let alerts = read_alerts(&alerts_file);
            let log = log_file.read().unwrap_or_default().list().iter().filter_map(AlertEvent::read).collect();
            let seen = numbers(seen_file.read()).into_iter().map(|(id, t)| (id, t as Time)).collect();
            let to = own.clone();
            let hear = move |symbol: &str, priced: Priced| {
                let symbol = symbol.to_string();
                to.tell(move |desk| desk.hear(&symbol, priced.price));
            };
            let (saver, releaser) = (own.clone(), own.clone());
            let timers = vec![
                every(PRICES_EVERY, move || saver.tell(Desk::save_prices)),
                after(handover, move || releaser.tell(Desk::release)),
            ];
            let mut desk = Desk {
                alerts,
                log,
                watch: PriceWatch::resume(numbers(prices_file.read())),
                alerts_file,
                log_file,
                prices_file,
                seen_file,
                prices: Prices::new(prices, Arc::new(hear)),
                watched: HashSet::new(),
                formulas: Vec::new(),
                legs: HashMap::new(),
                priced: HashMap::new(),
                clocks: HashMap::new(),
                studies: StudyAlerts::new(own.clone(), feed.clone(), filings, seen),
                scripts: Scripts::new(&data),
                values: None,
                held: Some(BTreeMap::new()),
                expiry: None,
                notify,
                board: own_board,
                feed,
                own,
                _timers: timers,
            };
            desk.follow();
            desk
        });
        Alerts { desk, board }
    }

    /// Notes something another kind of alert found.
    pub fn record(&self, event: AlertEvent) {
        self.desk.tell(move |desk| desk.record(event));
    }

    /// Takes everything up again after the feeds changed.
    pub fn change_feeds(&self, prices: PriceFeeds) {
        self.desk.tell(move |desk| {
            desk.clocks.clear();
            desk.prices.change_feeds(prices);
            let (feed, alerts) = (desk.feed.clone(), desk.alerts.clone());
            change_feed(desk, feed, &alerts);
            desk.follow();
        });
    }

    pub fn snapshot(&self) -> Result<Json, HttpError> {
        answered(self.desk.ask(|desk| desk.snapshot()))
    }

    /// The alerts and what fired of late, newest first.
    pub fn list(&self) -> (Vec<Alert>, Vec<AlertEvent>) {
        self.desk.ask(|desk| (desk.alerts.clone(), desk.log.clone())).unwrap_or_default()
    }

    pub fn checks(&self) -> Vec<Json> {
        self.desk.ask(|desk| desk.checks()).unwrap_or_default()
    }

    /// Keeps what was seen, before the program ends.
    pub fn close(&self) {
        self.desk.ask(Desk::save_prices);
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        if let Some(hash) = asked.path.strip_prefix("/api/scripts/").map(str::to_string) {
            if !is_script_hash(&hash) {
                return refuse(404, "Not found");
            }
            if asked.method != "PUT" {
                return wrong_method();
            }
            let body = asked.json(MAX_SCRIPT_LENGTH * 4 + 1024)?;
            let add = move |desk: &mut Desk| {
                desk.scripts.add(&hash, body.get("source").text())?;
                desk.follow();
                Ok(())
            };
            answered(self.desk.ask(add))??;
            return ok(object! { "ok" => true });
        }
        let log = |desk: &mut Desk| log_json(&desk.log);
        match (asked.method.as_str(), asked.path.as_str()) {
            ("GET", "/api/alerts") => ok(self.snapshot()?),
            ("PATCH", "/api/alerts") => {
                let (set, remove) = read_change(&asked.json(MAX_BODY)?)?;
                ok(answered(self.desk.ask(move |desk| desk.change(set, &remove)))?)
            }
            ("GET", "/api/alerts/log") => ok(answered(self.desk.ask(log))?),
            ("DELETE", "/api/alerts/log") => {
                let clear = |desk: &mut Desk| {
                    desk.log.clear();
                    desk.log_file.write(&log_json(&[]));
                    desk.board.tell("log", &log_json(&[]));
                };
                answered(self.desk.ask(clear))?;
                ok(object! { "log" => Vec::<Json>::new() })
            }
            (_, "/api/alerts" | "/api/alerts/log" | "/api/alerts/stream") => wrong_method(),
            _ => refuse(404, "Not found"),
        }
    }
}
