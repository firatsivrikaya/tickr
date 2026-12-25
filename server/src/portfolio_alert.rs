//! Tells when the portfolio loses much in a day, or something in it moves much.

use crate::actor::Actor;
use crate::alerts::check_json;
use crate::file::JsonFile;
use crate::prices::{PriceFeeds, Priced, Prices};
use crate::web::{Reply, answered, ok, refuse, wrong_method};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::number::fixed;
use tickr_base::zone::Zone;
use tickr_feed::Following;
use tickr_feed::time::{after, apart, every, now};
use tickr_market::symbol::{Market, market_of, ticker_of};
use tickr_net::server::Asked;
use tickr_shared::alerts::AlertEvent;
use tickr_shared::portfolio::{HoldingValue, Ledger, Quote, Split, in_known_portfolios, in_todays_shares, valuate};
use tickr_shared::portfolio_alert::{PortfolioAlert, dollars, signed_dollars};
use tickr_shared::trades::{Trade, TradeCopy};

const SPLITS_EVERY: Duration = Duration::from_secs(86_400);
/// How long after it starts to watch something it waits for every price.
const QUIET: Duration = Duration::from_secs(30);
/// How far below its limit something has to come before it can be told of again.
const REARM: f64 = 0.8;

pub type Splits = HashMap<String, Vec<Split>>;
/// None while they can't be had.
pub type LoadSplits = Arc<dyn Fn(&[String]) -> Option<Splits> + Send + Sync>;
type Tell = Box<dyn Fn(AlertEvent) + Send>;

fn percent(v: f64) -> String {
    let sign = match v {
        v if v > 0.0 => "+",
        v if v < 0.0 => "−",
        _ => "",
    };
    format!("{sign}{}%", fixed(v.abs(), 1))
}

/// Tells once when something passes a limit, and again only after it has come well back.
#[derive(Default)]
struct Edges(HashMap<String, bool>);

impl Edges {
    fn passes(&mut self, key: &str, value: f64, limit: f64) -> bool {
        let is_armed = self.0.entry(key.to_string()).or_insert(true);
        if value >= limit {
            return std::mem::replace(is_armed, false);
        }
        *is_armed |= value < REARM * limit;
        false
    }
}

struct Desk {
    own: Actor<Desk>,
    rule: Option<PortfolioAlert>,
    checked: Option<Time>,
    file: JsonFile,
    prices: Prices,
    trades: Vec<Trade>,
    load_splits: LoadSplits,
    splits: Splits,
    ledger: Ledger,
    watched: Vec<String>,
    quotes: HashMap<String, Quote>,
    edges: Edges,
    /// While it waits for prices. What is already past a limit when it first starts isn't news.
    quiet: Option<(Following, bool)>,
    tell: Tell,
    _refresh: Following,
}

fn all_trades(copy: &TradeCopy) -> Vec<Trade> {
    in_known_portfolios(&copy.trades, copy.portfolios.as_deref().unwrap_or_default())
}

impl Desk {
    fn stocks(&self) -> Vec<String> {
        let mut all: Vec<String> = self.trades.iter().map(|t| t.symbol.clone()).collect();
        all.retain(|s| market_of(s) == Market::Us);
        all.sort();
        all.dedup();
        all
    }

    fn refresh_splits(&mut self) {
        let (own, load, stocks) = (self.own.clone(), self.load_splits.clone(), self.stocks());
        if stocks.is_empty() {
            return;
        }
        apart(move || {
            if let Some(splits) = load(&stocks) {
                own.tell(move |desk| {
                    desk.splits = splits;
                    desk.rebuild(false);
                });
            }
        });
    }

    fn set_trades(&mut self, trades: Vec<Trade>) {
        self.trades = trades;
        self.rebuild(false);
        if self.stocks().iter().any(|s| !self.splits.contains_key(s)) {
            self.refresh_splits();
        }
    }

    fn rebuild(&mut self, is_start: bool) {
        self.ledger = Ledger::of(&in_todays_shares(&self.trades, &self.splits), &Zone::local());
        let held: Vec<String> = self.ledger.holdings.iter().map(|h| move_key(&h.symbol)).collect();
        self.edges.0.retain(|key, _| key == "loss" || held.contains(key));
        self.follow(is_start);
        self.evaluate(false);
    }

    fn follow(&mut self, is_start: bool) {
        let holdings = self.ledger.holdings.iter().filter(|_| self.rule.is_some());
        let watched: Vec<String> = holdings.map(|h| h.symbol.clone()).collect();
        self.prices.follow(&watched);
        if watched.iter().any(|s| !self.watched.contains(s)) {
            let own = self.own.clone();
            let end = after(QUIET, move || own.tell(Desk::end_quiet));
            let is_first = is_start && self.quiet.as_ref().is_none_or(|(_, first)| *first);
            self.quiet = Some((end, is_first));
        }
        self.quotes.retain(|s, _| watched.contains(s));
        self.watched = watched;
    }

    fn end_quiet(&mut self) {
        if let Some((_, is_first)) = self.quiet.take() {
            self.evaluate(is_first);
        }
    }

    fn hear(&mut self, symbol: &str, priced: Priced) {
        if !self.watched.iter().any(|s| s == symbol) {
            return;
        }
        let quote = Quote { price: Some(priced.price), change: priced.change, time: priced.time };
        self.quotes.insert(symbol.to_string(), quote);
        if self.quiet.is_none() {
            self.evaluate(false);
        } else if self.watched.iter().all(|s| self.quotes.contains_key(s)) {
            self.end_quiet();
        }
    }

    /// With `is_first` it only notes what is past a limit already.
    fn evaluate(&mut self, is_first: bool) {
        let Some(rule) = self.rule.clone().filter(|r| r.active && self.quiet.is_none()) else {
            return;
        };
        let now = now();
        self.checked = Some(now);
        let v = valuate(&self.ledger, |s| self.quotes.get(s).copied(), now);
        let event = |symbol: &str, text: String, price: f64| AlertEvent {
            alert: "portfolio".to_string(),
            symbol: symbol.to_string(),
            message: Some(rule.message.clone().unwrap_or_else(|| text.clone())),
            text,
            price,
            time: now,
        };
        let share = |today: f64, value: f64| {
            let before = value - today;
            (before > 0.0).then(|| today / before * 100.0)
        };
        let mut events = Vec::new();
        if rule.loss_over.is_some_and(|limit| self.edges.passes("loss", -v.today, limit)) {
            let share = share(v.today, v.value).map(|p| format!(" ({})", percent(p))).unwrap_or_default();
            events.push(event("", format!("Portfolio down {} today{share}", dollars(-v.today)), v.value));
        }
        for HoldingValue { holding, price, value, today, .. } in v.rows.iter().filter(|_| rule.move_over.is_some()) {
            let moved = share(*today, *value).unwrap_or(0.0);
            let limit = rule.move_over.unwrap_or(f64::INFINITY);
            if self.edges.passes(&move_key(&holding.symbol), moved.abs(), limit) {
                let ticker = ticker_of(&holding.symbol);
                let text = format!("{ticker} {} today ({})", percent(moved), signed_dollars(*today));
                events.push(event(&holding.symbol, text, *price));
            }
        }
        if !is_first {
            events.into_iter().for_each(|e| (self.tell)(e));
        }
    }

    fn set_rule(&mut self, rule: Option<PortfolioAlert>) {
        self.file.write(&rule.as_ref().map(PortfolioAlert::json).into());
        self.rule = rule;
        self.edges.0.clear();
        self.follow(false);
        self.evaluate(false);
    }
}

fn move_key(symbol: &str) -> String {
    format!("move:{symbol}")
}

#[derive(Clone)]
pub struct PortfolioAlerts {
    desk: Actor<Desk>,
}

impl PortfolioAlerts {
    pub fn start(
        data: &Path,
        feeds: PriceFeeds,
        trades: &TradeCopy,
        load_splits: LoadSplits,
        tell: Tell,
    ) -> PortfolioAlerts {
        let (file, trades) = (JsonFile::new(data, "portfolio-alert.json"), all_trades(trades));
        let desk = Actor::start("portfolio", move |own: Actor<Desk>| {
            let saved = file.read().filter(|saved| !saved.is_null());
            let rule = saved.as_ref().and_then(PortfolioAlert::read);
            if saved.is_some() && rule.is_none() {
                eprintln!("[alerts] portfolio-alert.json holds an invalid rule; {}", file.keep_copy("invalid"));
            }
            let to = own.clone();
            let hear = move |symbol: &str, priced: Priced| {
                let symbol = symbol.to_string();
                to.tell(move |desk| desk.hear(&symbol, priced));
            };
            let refresher = own.clone();
            let mut desk = Desk {
                own,
                _refresh: every(SPLITS_EVERY, move || refresher.tell(Desk::refresh_splits)),
                rule,
                checked: None,
                file,
                prices: Prices::new(feeds, Arc::new(hear)),
                trades,
                load_splits,
                splits: HashMap::new(),
                ledger: Ledger::default(),
                watched: Vec::new(),
                quotes: HashMap::new(),
                edges: Edges::default(),
                quiet: None,
                tell,
            };
            desk.rebuild(true);
            desk
        });
        PortfolioAlerts { desk }
    }

    pub fn change_trades(&self, copy: &TradeCopy) {
        let trades = all_trades(copy);
        self.desk.tell(move |desk| desk.set_trades(trades));
    }

    pub fn change_feeds(&self, feeds: PriceFeeds) {
        self.desk.tell(move |desk| {
            desk.prices.change_feeds(feeds);
            desk.watched.clear();
            desk.follow(false);
            desk.refresh_splits();
        });
    }

    pub fn checks(&self) -> Vec<Json> {
        let check = |desk: &mut Desk| {
            let is_active = desk.rule.as_ref().is_some_and(|r| r.active);
            is_active.then(|| check_json("portfolio", "portfolio", "Portfolio", desk.checked))
        };
        self.desk.ask(check).flatten().into_iter().collect()
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        let set = |rule: Option<PortfolioAlert>| {
            let json: Json = rule.as_ref().map(PortfolioAlert::json).into();
            answered(self.desk.ask(move |desk| desk.set_rule(rule)))?;
            ok(json)
        };
        match asked.method.as_str() {
            "GET" => ok(answered(self.desk.ask(|desk| desk.rule.as_ref().map(PortfolioAlert::json)))?),
            "PUT" => match PortfolioAlert::read(&asked.json(4096)?) {
                Some(rule) => set(Some(rule)),
                None => refuse(400, "Invalid portfolio alert"),
            },
            "DELETE" => set(None),
            _ => wrong_method(),
        }
    }
}
