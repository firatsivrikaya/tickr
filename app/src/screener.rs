//! Every symbol of a market in a list that can be sorted, filtered and held against rules on indicators.

use crate::act::{Act, act};
use crate::app::App;
use crate::menu::{Item, item};
use crate::panels::Tab;
use crate::pictures::csv;
use crate::store::{SCREENER, Store};
use crate::watch::dollars;
use crate::widgets::{View, button, icons, input, pic, select, small_icon};
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tickr_base::bar::Bar;
use tickr_base::date::{MINUTE, Time};
use tickr_base::interval::{Interval, Zone as MarketZone};
use tickr_base::json::Json;
use tickr_base::number::{fixed, format_price, grouped, number_text, price_precision};
use tickr_base::object;
use tickr_base::zone::{Zone, format_time};
use tickr_client::markets::Screen;
use tickr_feed::binance::split_pair;
use tickr_feed::screen::{AsOf, Row, Screened};
use tickr_feed::time::now;
use tickr_feed::{Ask, Feed, Following, Link, Trouble, lock};
use tickr_market::indices::index_info;
use tickr_market::phase::Ticker;
use tickr_market::symbol::{Market, Symbol, is_perpetual, market_of, pair_of, ticker_of};
use tickr_study::def::Setup;
use tickr_study::instance::Defs;
use tickr_study::rules::{self, LastValues, Outcome, Rule};
use tickr_ui::{Key, column, drawing, list, row, scroll, scroll_across, text};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Source {
    #[default]
    Coins,
    Perpetuals,
    Stocks,
    /// A watchlist, by its id.
    List(String),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum SortBy {
    Ticker,
    Price,
    Change,
    #[default]
    Volume,
    Range,
    Gap,
    Unusual,
    Rule,
}

const SORTS: [(SortBy, &str); 8] = [
    (SortBy::Ticker, "ticker"),
    (SortBy::Price, "price"),
    (SortBy::Change, "changePct"),
    (SortBy::Volume, "volumeUsd"),
    (SortBy::Range, "range"),
    (SortBy::Gap, "gap"),
    (SortBy::Unusual, "relVolume"),
    (SortBy::Rule, "rule"),
];
const QUOTES: [&str; 8] = ["USDT", "USDC", "FDUSD", "BTC", "ETH", "EUR", "TRY", ""];
/// Lists of stocks: their names, and what each is sorted by, from the least or not.
const LISTS: [(&str, &str, SortBy, bool); 6] = [
    ("active", "Most active", SortBy::Volume, false),
    ("gainers", "Gainers", SortBy::Change, false),
    ("losers", "Losers", SortBy::Change, true),
    ("gaps", "Gaps", SortBy::Gap, false),
    ("volume", "Unusual volume", SortBy::Unusual, false),
    ("", "All", SortBy::Volume, false),
];
const INTERVALS: [&str; 5] = ["15m", "1h", "4h", "1d", "1w"];
const VOLUMES: [(u32, &str); 4] =
    [(0, "Any volume"), (1_000_000, "Vol ≥ $1M"), (10_000_000, "Vol ≥ $10M"), (100_000_000, "Vol ≥ $100M")];
const ROW: f64 = 30.0;
/// How long what a rule said stays good.
const CHECKED_FOR: Duration = Duration::from_secs(120);
const RETRY: Duration = Duration::from_secs(5);
const IDLE: Duration = Duration::from_secs(30);
const RECENT: usize = 90;

/// What the rules said of a symbol, and its last bars.
struct Checked {
    at: Instant,
    outcomes: Vec<Option<Outcome>>,
    recent: Arc<Vec<Bar>>,
}

/// Symbols that wait to be held against the rules, for the threads that do it.
struct Queue {
    waiting: Mutex<VecDeque<String>>,
    turn: u64,
}

pub struct Screener {
    source: Source,
    quote: String,
    list: String,
    words: String,
    least_volume: u32,
    sort: SortBy,
    is_up: bool,
    rules: Vec<Rule>,
    interval: Interval,
    rows: HashMap<String, Row>,
    /// Those that pass the filters, and those of them that pass the rules too, in their order.
    base: Vec<String>,
    pub view: Rc<Vec<Row>>,
    at: Option<String>,
    link: Link,
    as_of: Option<AsOf>,
    started: Instant,
    /// Goes up with every start, and with every change of the rules.
    turn: u64,
    rule_turn: u64,
    following: Option<Following>,
    listed: Vec<String>,
    checked: HashMap<String, Checked>,
    queued: HashSet<String>,
    queue: Arc<Queue>,
    workers: usize,
    has_keys: bool,
}

fn default_interval() -> Interval {
    Interval::exact("1d").unwrap_or_else(|| unreachable!("a day is an interval"))
}

impl Screener {
    pub fn load(store: &Store, defs: &dyn Defs) -> Screener {
        let v = store.read(SCREENER);
        let word = |key: &str, usual: &str| v.get(key).text().unwrap_or(usual).to_string();
        let source = match v.get("market").text() {
            Some("perps") => Source::Perpetuals,
            Some("us") => Source::Stocks,
            Some("list") => Source::List(word("watchlist", "")),
            _ => Source::Coins,
        };
        let sort = v.get("sort").text().and_then(|s| SORTS.iter().find(|(_, name)| *name == s)).map(|(s, _)| *s);
        let volume = v.get("minVolume").number().map_or(1_000_000, |v| v as u32);
        let interval = v.get("ruleInterval").text().filter(|i| INTERVALS.contains(i)).and_then(Interval::exact);
        Screener {
            source,
            quote: Some(word("quote", "USDT")).filter(|q| QUOTES.contains(&q.as_str())).unwrap_or("USDT".into()),
            list: Some(word("list", "active")).filter(|l| LISTS.iter().any(|o| o.0 == l)).unwrap_or("active".into()),
            words: String::new(),
            least_volume: if VOLUMES.iter().any(|(own, _)| *own == volume) { volume } else { 1_000_000 },
            sort: sort.unwrap_or_default(),
            is_up: v.get("dir").number() == Some(1.0),
            rules: v.get("rules").list().iter().filter_map(|r| Rule::read(r, &|id| defs.find(id))).collect(),
            interval: interval.unwrap_or_else(default_interval),
            rows: HashMap::new(),
            base: Vec::new(),
            view: Rc::default(),
            at: None,
            link: Link::Connecting,
            as_of: None,
            started: Instant::now(),
            turn: 0,
            rule_turn: 0,
            following: None,
            listed: Vec::new(),
            checked: HashMap::new(),
            queued: HashSet::new(),
            queue: Arc::new(Queue { waiting: Mutex::default(), turn: 0 }),
            workers: 0,
            has_keys: false,
        }
    }

    fn save(&self, store: &Store) {
        let (market, watchlist) = match &self.source {
            Source::Coins => ("crypto", ""),
            Source::Perpetuals => ("perps", ""),
            Source::Stocks => ("us", ""),
            Source::List(id) => ("list", id.as_str()),
        };
        let sort = SORTS.iter().find(|(s, _)| *s == self.sort).map_or("", |(_, name)| *name);
        let rules: Vec<Json> = self.rules.iter().map(Rule::json).collect();
        let v = object! {
            "market" => market, "watchlist" => watchlist, "quote" => self.quote.as_str(), "list" => self.list.as_str(),
            "minVolume" => f64::from(self.least_volume), "sort" => sort, "dir" => if self.is_up { 1.0 } else { -1.0 },
            "rules" => rules, "ruleInterval" => self.interval.to_string(),
        };
        store.write(SCREENER, &v);
    }

    fn is_list(&self) -> bool {
        matches!(self.source, Source::List(_))
    }

    pub fn outcomes(&self, id: &str) -> Option<&[Option<Outcome>]> {
        self.checked.get(id).map(|c| c.outcomes.as_slice())
    }

    /// The last bars of a symbol, when the rules looked at them at this interval.
    pub fn recent(&self, id: &str, interval: Interval) -> Option<Arc<Vec<Bar>>> {
        self.checked.get(id).filter(|_| interval == self.interval).map(|c| c.recent.clone())
    }

    /// What the chosen list is about, shown in the place of the range.
    fn own_column(&self) -> Option<(SortBy, &'static str, &'static str)> {
        match self.list.as_str() {
            _ if self.source != Source::Stocks || !self.rules.is_empty() => None,
            "gaps" => Some((SortBy::Gap, "Gap", "How far from the last close the day opened")),
            "volume" => {
                let hint = "Volume today, as times the average whole day over the last 20";
                Some((SortBy::Unusual, "× usual", hint))
            }
            _ => None,
        }
    }

    fn passes(&self, id: &str) -> bool {
        self.outcomes(id).is_some_and(|all| all.iter().all(|o| o.is_some_and(|o| o.pass)))
    }

    /// What a row is sorted by.
    fn figure(&self, r: &Row) -> f64 {
        match self.sort {
            SortBy::Rule if self.rules.is_empty() => r.dollar_volume,
            SortBy::Rule => self.outcomes(&r.id).and_then(|all| all.first()?.map(|o| o.value)).unwrap_or(f64::NAN),
            SortBy::Price => r.price,
            SortBy::Change => r.change_percent,
            SortBy::Range => r.range(),
            SortBy::Gap if self.source == Source::Stocks => r.gap,
            SortBy::Unusual if self.source == Source::Stocks => r.times_usual,
            _ => r.dollar_volume,
        }
    }

    /// Works out anew which rows show.
    fn filter(&mut self) {
        let words = self.words.trim().to_uppercase();
        let is_coins = matches!(self.source, Source::Coins | Source::Perpetuals);
        let is_stocks = self.source == Source::Stocks;
        let least = if self.is_list() { 0.0 } else { f64::from(self.least_volume) };
        let fits = |r: &&Row| {
            (!is_coins || self.quote.is_empty() || r.quote == self.quote)
                && (!is_stocks || self.list.is_empty() || r.lists.contains(&self.list))
                && (words.is_empty() || r.ticker.contains(&words))
                && (least <= 0.0 || r.dollar_volume >= least)
        };
        let mut found: Vec<(f64, &Row)> = self.rows.values().filter(fits).map(|r| (self.figure(r), r)).collect();
        let is_up = self.is_up;
        if self.sort == SortBy::Ticker {
            found.sort_by(|a, b| if is_up { a.1.ticker.cmp(&b.1.ticker) } else { b.1.ticker.cmp(&a.1.ticker) });
        } else {
            found.sort_by(|(a, x), (b, y)| {
                let order = a.is_nan().cmp(&b.is_nan());
                let by = if is_up { a.partial_cmp(b) } else { b.partial_cmp(a) };
                order.then(by.unwrap_or(std::cmp::Ordering::Equal)).then_with(|| x.ticker.cmp(&y.ticker))
            });
        }
        let has_rules = !self.rules.is_empty();
        let view = found.iter().filter(|(_, r)| !has_rules || self.passes(&r.id)).map(|(_, r)| (*r).clone());
        let view: Vec<Row> = view.collect();
        self.base = found.iter().map(|(_, r)| r.id.clone()).collect();
        self.view = Rc::new(view);
    }
}

/// A row of a list, from its price.
fn row_of(t: &Ticker) -> Row {
    let Symbol { exchange, ticker, market } = Symbol::read(&t.symbol);
    let volume = t.volume.map_or(f64::NAN, |v| v * t.price);
    let in_dollars = match market {
        Market::Us => true,
        Market::Crypto => {
            let quote = split_pair(pair_of(&ticker)).1;
            quote.contains("USD") || quote == "DAI"
        }
        _ => false,
    };
    Row {
        id: t.symbol.clone(),
        base: index_info(&t.symbol).map_or_else(|| ticker.to_string(), |i| i.alias.to_string()),
        quote: if market == Market::Us { exchange.to_string() } else { String::new() },
        ticker: ticker.to_string(),
        price: t.price,
        change: t.change,
        change_percent: t.change_percent,
        high: f64::NAN,
        low: f64::NAN,
        quote_volume: volume,
        dollar_volume: if in_dollars { volume } else { f64::NAN },
        gap: f64::NAN,
        times_usual: f64::NAN,
        name: None,
        lists: Vec::new(),
        is_of_stock: false,
    }
}

/// What came of looking at one symbol.
enum Looked {
    Done(Vec<Option<Outcome>>, Arc<Vec<Bar>>),
    Later,
}

fn look(app: &Looker, id: &str) -> Looked {
    let ask = Ask { regular_hours: true, background: true, batch: true, ..Ask::latest(app.bars) };
    let bars = match app.feed.bars(id, app.interval, &ask) {
        Ok(bars) => bars,
        Err(e) if matches!(e.kind, Trouble::Busy | Trouble::Network) => return Looked::Later,
        Err(_) => return Looked::Done(vec![None; app.rules.len()], Arc::default()),
    };
    let zone = if market_of(id) == Market::Us { MarketZone::NewYork } else { MarketZone::Utc };
    let setup = Setup::new(app.interval.ms(), zone);
    let mut known: Vec<(&Rule, Option<LastValues>)> = Vec::new();
    let mut outcomes = Vec::new();
    for rule in &app.rules {
        let same = known.iter().position(|(own, _)| own.id == rule.id && own.params == rule.params);
        let at = same.unwrap_or_else(|| {
            known.push((rule, rule.values(&*app.defs, &bars, &setup)));
            known.len() - 1
        });
        outcomes.push(known[at].1.as_ref().and_then(|values| rule.evaluate(&bars, values)));
    }
    let from = bars.len().saturating_sub(RECENT);
    Looked::Done(outcomes, Arc::new(bars[from..].to_vec()))
}

/// What a thread needs to hold symbols against rules.
struct Looker {
    feed: Arc<tickr_client::markets::Markets>,
    defs: Arc<crate::scripts::Library>,
    rules: Vec<Rule>,
    interval: Interval,
    bars: usize,
}

impl App {
    /// Follows the market while its panel is open, and for a little while after.
    pub fn keep_screening(&mut self) {
        let is_open = self.is_tab_open(Tab::Screen) || self.is_open::<crate::screen_charts::ScreenCharts>();
        if !is_open {
            if self.screener.following.is_some() && !self.has_timer("screen:stop") {
                self.after("screen:stop", IDLE, |app| {
                    if !app.is_tab_open(Tab::Screen) {
                        app.stop_screening();
                    }
                });
            }
            return;
        }
        self.cancel_timer("screen:stop");
        let has_moved = self.screener.is_list() && self.screened_list() != self.screener.listed;
        if self.screener.following.is_none() || has_moved {
            self.screen();
        }
    }

    fn stop_screening(&mut self) {
        let before = self.screener.following.take();
        self.screener.turn += 1;
        self.screener.queued.clear();
        lock(&self.screener.queue.waiting).clear();
        drop(before);
    }

    fn screened_list(&self) -> Vec<String> {
        let Source::List(id) = &self.screener.source else { return Vec::new() };
        self.settings.watchlists.iter().find(|l| l.id == *id).map(|l| l.symbols.clone()).unwrap_or_default()
    }

    /// Starts to follow the chosen market.
    fn screen(&mut self) {
        self.stop_screening();
        let is_gone =
            matches!(&self.screener.source, Source::List(id) if !self.settings.watchlists.iter().any(|l| l.id == *id));
        if is_gone {
            self.screener.source = Source::Coins;
        }
        let listed = self.screened_list();
        let s = &mut self.screener;
        (s.rows, s.checked, s.as_of) = Default::default();
        (s.link, s.started) = (Link::Connecting, Instant::now());
        s.listed.clone_from(&listed);
        s.filter();
        let turn = s.turn;
        let following = if s.is_list() {
            let heard = self.mail.gather(move |app, all: Vec<Ticker>| {
                if app.screener.turn == turn {
                    let rows = all.iter().map(|t| (t.symbol.clone(), row_of(t)));
                    app.screener.rows.extend(rows);
                    app.screener.link = Link::Open;
                    app.screened();
                }
            });
            self.markets.tickers(&listed, Arc::new(heard))
        } else {
            enum Came {
                Rows(Vec<Row>, bool, Option<AsOf>),
                State(Link),
            }
            let heard = self.mail.gather(move |app, all: Vec<Came>| {
                if app.screener.turn != turn {
                    return;
                }
                for came in all {
                    match came {
                        Came::State(link) => app.screener.link = link,
                        Came::Rows(rows, is_whole, as_of) => {
                            if is_whole {
                                app.screener.rows.clear();
                            }
                            app.screener.rows.extend(rows.into_iter().map(|r| (r.id.clone(), r)));
                            app.screener.as_of = as_of.or(app.screener.as_of);
                        }
                    }
                }
                app.screened();
            });
            let on = move |came: Screened| match came {
                Screened::State(link) => heard(Came::State(link)),
                Screened::Rows(rows, None, as_of) => heard(Came::Rows(rows.values().cloned().collect(), true, as_of)),
                Screened::Rows(rows, Some(changed), as_of) => {
                    let own = changed.iter().filter_map(|id| rows.get(id)).cloned().collect();
                    heard(Came::Rows(own, false, as_of));
                }
            };
            let screen = match &self.screener.source {
                Source::Perpetuals => Screen::Perpetuals,
                Source::Stocks => Screen::Stocks,
                _ => Screen::Coins,
            };
            self.markets.screen(screen, Arc::new(on))
        };
        self.screener.following = Some(following);
        // What is told while it loads changes with time.
        for wait in [3, 15] {
            self.later(Duration::from_secs(wait), |_| {});
        }
    }

    /// Rows came, or are to be chosen anew.
    fn screened(&mut self) {
        self.screener.filter();
        self.scan();
        self.charts_screened();
    }

    /// Holds the rows that haven't been, or not for a while, against the rules.
    fn scan(&mut self) {
        let s = &mut self.screener;
        if s.rules.is_empty() || s.following.is_none() {
            return;
        }
        if s.queue.turn != s.rule_turn {
            s.queue = Arc::new(Queue { waiting: Mutex::default(), turn: s.rule_turn });
            s.queued.clear();
            s.workers = 0;
        }
        let is_due =
            |id: &&String| !s.queued.contains(*id) && s.checked.get(*id).is_none_or(|c| c.at.elapsed() >= CHECKED_FOR);
        let due: Vec<String> = s.base.iter().filter(is_due).cloned().collect();
        if due.is_empty() {
            return;
        }
        s.queued.extend(due.iter().cloned());
        lock(&s.queue.waiting).extend(due);
        self.look_at_rows();
    }

    fn look_at_rows(&mut self) {
        let s = &mut self.screener;
        let is_stocks = s.base.iter().all(|id| market_of(id) == Market::Us);
        // The server takes stocks together, and coins go one by one until their source has enough of it.
        let most = if is_stocks { 100 } else { 32 };
        let waiting = lock(&s.queue.waiting).len();
        let defs = self.scripts.clone();
        let bars = s.rules.iter().map(|r| r.bars_needed(&*defs)).max().unwrap_or(120);
        let (rules, interval) = (s.rules.clone(), s.interval);
        let looker = Arc::new(Looker { feed: self.markets.clone(), defs, rules, interval, bars });
        while s.workers < most.min(waiting) {
            s.workers += 1;
            let (queue, looker, mail) = (s.queue.clone(), looker.clone(), self.mail.clone());
            tickr_feed::time::apart(move || {
                let turn = queue.turn;
                loop {
                    let next = lock(&queue.waiting).pop_front();
                    let Some(id) = next else { break };
                    let looked = look(&looker, &id);
                    let is_later = matches!(looked, Looked::Later);
                    mail.post(move |app| app.looked_at(turn, id, looked));
                    if is_later {
                        std::thread::sleep(RETRY);
                    }
                }
                mail.post(move |app| {
                    if app.screener.queue.turn == turn {
                        app.screener.workers = app.screener.workers.saturating_sub(1);
                    }
                });
            });
        }
    }

    fn looked_at(&mut self, turn: u64, id: String, looked: Looked) {
        let s = &mut self.screener;
        if s.queue.turn != turn || turn != s.rule_turn {
            return;
        }
        match looked {
            Looked::Later => {
                if s.following.is_some() {
                    lock(&s.queue.waiting).push_back(id);
                    self.look_at_rows();
                }
                return;
            }
            Looked::Done(outcomes, recent) => {
                s.queued.remove(&id);
                s.checked.insert(id, Checked { at: Instant::now(), outcomes, recent });
            }
        }
        if !self.has_timer("screen:filter") {
            self.after("screen:filter", Duration::from_millis(100), App::screened);
        }
    }

    fn change_screen(&mut self, change: impl FnOnce(&mut Screener)) {
        change(&mut self.screener);
        self.screener.save(&self.store);
        self.changed_settings();
        self.screened();
    }

    /// The biggest rises of the market the active chart is of.
    pub fn open_movers(&mut self) {
        self.open_tab(Tab::Screen);
        let symbol = self.active().symbol();
        let source = match market_of(symbol) {
            Market::Crypto if is_perpetual(&ticker_of(symbol)) => Source::Perpetuals,
            Market::Crypto => Source::Coins,
            _ => Source::Stocks,
        };
        let has_moved = self.screener.source != source;
        self.screener.source = source;
        self.change_screen(|s| {
            if s.source == Source::Stocks {
                s.list = "gainers".to_string();
            }
            (s.sort, s.is_up) = (SortBy::Change, false);
        });
        if has_moved {
            self.screen();
        }
    }

    fn set_rules(&mut self, change: impl FnOnce(&mut Screener)) {
        self.screener.rule_turn += 1;
        self.screener.checked.clear();
        self.change_screen(change);
    }

    fn edit_rule(&mut self, at: Option<usize>) {
        let own = at.and_then(|k| self.screener.rules.get(k)).cloned();
        let (title, action) = if own.is_some() { ("Edit rule", "Save") } else { ("New rule", "Add rule") };
        self.write_rule(title, action, own, None, true, move |app, rule, _| {
            app.set_rules(|s| match at {
                Some(k) if k < s.rules.len() => s.rules[k] = rule,
                _ if s.rules.contains(&rule) => {}
                _ => s.rules.push(rule),
            });
        });
    }

    fn rule_items(&self) -> Vec<Item> {
        let preset = |rule: Rule| -> Item {
            let is_new = !self.screener.rules.contains(&rule);
            let label = rule.describe(&*self.scripts);
            let add = move |app: &mut App| {
                let rule = rule.clone();
                app.set_rules(|s| s.rules.push(rule));
            };
            item(label, add).usable(is_new).into()
        };
        let any = item("Any indicator or script…", |app| app.edit_rule(None));
        [any.into(), Item::Line].into_iter().chain(rules::presets().into_iter().map(preset)).collect()
    }

    fn export_screen(&mut self) {
        let s = &self.screener;
        let cell = |v: f64| if v.is_finite() { number_text(crate::money::precise(v, 12)) } else { String::new() };
        let mut header: Vec<String> =
            ["Symbol", "Name", "Price", "Change", "Change %", "Volume (USD)", "Position in day range %"]
                .map(str::to_string)
                .into();
        header.extend(s.rules.iter().map(|r| r.describe(&*self.scripts)));
        let line = |r: &Row| {
            let mut out = vec![r.id.clone(), r.name.clone().unwrap_or_default()];
            out.extend([r.price, r.change, r.change_percent, r.dollar_volume, r.range() * 100.0].map(cell));
            let outcomes = s.outcomes(&r.id);
            out.extend(s.rules.iter().enumerate().map(|(k, rule)| {
                let Some(own) = outcomes.and_then(|all| all.get(k).copied().flatten()) else { return String::new() };
                if self.is_signal(rule) { if own.pass { "yes" } else { "no" }.to_string() } else { cell(own.value) }
            }));
            out
        };
        let rows: Vec<Vec<String>> = s.view.iter().map(line).collect();
        let name = match &s.source {
            Source::Coins => "crypto".to_string(),
            Source::Perpetuals => "perps".to_string(),
            Source::Stocks => "us".to_string(),
            Source::List(id) => {
                let own = self.settings.watchlists.iter().find(|l| l.id == *id).map(|l| l.name.clone());
                let own = own.unwrap_or_default();
                own.split(|c: char| c.is_whitespace() || "\\/:*?\"<>|".contains(c)).collect::<Vec<_>>().join("-")
            }
        };
        let stamp = tickr_base::date::iso_text(now())[..16].replace(['-', ':'], "").replace('T', "-");
        let name = format!("screener_{name}_{}_{stamp}.csv", s.interval);
        self.save_file(&name, csv(&header, &rows).into_bytes());
    }

    fn is_signal(&self, rule: &Rule) -> bool {
        let tickr_study::rules::Operand::Plot(plot) = rule.left else { return false };
        let is_its = || self.scripts.find(&rule.id).is_some_and(|d| d.alerts.iter().any(|a| a.series == plot));
        rule.is_script() && is_its()
    }

    /// Keys in the list. False when it has no use for one.
    pub fn screen_key(&mut self, key: &Key) -> bool {
        if !self.screener.has_keys || self.screener.view.is_empty() {
            return false;
        }
        let view = self.screener.view.clone();
        let at = self.screener.at.as_ref().and_then(|id| view.iter().position(|r| r.id == *id));
        let last = view.len() - 1;
        let page = 15;
        let next = match (key, at) {
            (Key::Enter, Some(k)) => {
                self.select_symbol(&view[k].id);
                return true;
            }
            (Key::Home, _) => 0,
            (Key::End, _) => last,
            (Key::Down | Key::Up | Key::PageDown | Key::PageUp, None) => 0,
            (Key::Down, Some(k)) => (k + 1).min(last),
            (Key::Up, Some(k)) => k.saturating_sub(1),
            (Key::PageDown, Some(k)) => (k + page).min(last),
            (Key::PageUp, Some(k)) => k.saturating_sub(page),
            _ => return false,
        };
        self.screener.at = Some(view[next].id.clone());
        true
    }

    /// The keys are for the chart again.
    pub fn leave_lists(&mut self) {
        self.panels.has_watch_keys = false;
        self.screener.has_keys = false;
    }

    fn choose_screened(&mut self, id: &str) {
        self.screener.has_keys = true;
        self.screener.at = Some(id.to_string());
        self.select_symbol(id);
    }

    // How it looks

    fn screen_status(&self) -> (String, tickr_base::color::Color, bool) {
        let p = &self.palette;
        let s = &self.screener;
        let is_stocks = s.source == Source::Stocks;
        let noun = if s.is_list() {
            "symbols"
        } else if is_stocks {
            "stocks"
        } else {
            "pairs"
        };
        if s.is_list() && s.listed.is_empty() {
            return (String::new(), p.muted, false);
        }
        let waited = s.started.elapsed().as_secs();
        if s.rows.is_empty() {
            let is_stalled = s.link == Link::Closed || waited >= 15;
            let words = match s.link {
                Link::Closed => "Can’t reach the market. Retrying…".to_string(),
                _ if is_stalled => "Slow to respond. Still trying…".to_string(),
                _ => {
                    let verb = if waited >= 3 { "Still loading" } else { "Loading" };
                    let what = match noun {
                        "symbols" => "the list",
                        "stocks" => "US stocks",
                        _ => "every pair",
                    };
                    format!("{verb} {what}…")
                }
            };
            return (words, if s.link == Link::Closed { p.down } else { p.muted }, is_stalled);
        }
        if s.link == Link::Closed {
            return ("Reconnecting. Prices may be stale".to_string(), p.down, false);
        }
        let count = |n: usize| grouped(&n.to_string());
        let (shown, all) = (s.view.len(), s.base.len());
        let told = if s.rules.is_empty() {
            format!("{} of {} {noun}", count(shown), count(s.rows.len()))
        } else {
            let pending = s.base.iter().filter(|id| !s.checked.contains_key(*id)).count();
            let matches = if shown == 1 { "match" } else { "matches" };
            let rest = if pending > 0 {
                format!(" · checking {} of {}", count(all - pending), count(all))
            } else {
                format!(" of {} {noun}", count(all))
            };
            format!("{} {matches}{rest}", count(shown))
        };
        let late = s.as_of.map_or(0, |a| a.minutes_late);
        let is_shut = s.as_of.is_some_and(|a| now() - a.time > (20 + a.minutes_late) * MINUTE);
        if let Some(as_of) = s.as_of.filter(|_| is_shut) {
            let day = format_time(as_of.time as Time, "EEE, MMM d", &Zone::named("America/New_York"));
            return (format!("{told} · Market closed · data from {day}"), p.muted, false);
        }
        let told = if late > 0 { format!("{told} · delayed {late} min") } else { told };
        (told, if s.link == Link::Open { p.up } else { p.muted }, false)
    }

    /// What the first rule's indicator is worth for a symbol.
    fn rule_value(&self, id: &str, is_signal: bool, is_price: bool) -> String {
        let Some(all) = self.screener.outcomes(id) else { return String::new() };
        let Some(own) = all.first().copied().flatten() else { return "—".to_string() };
        if is_signal {
            return if own.pass { "Yes" } else { "—" }.to_string();
        }
        let v = own.value;
        match v.abs() {
            _ if !v.is_finite() => "—".to_string(),
            _ if is_price => format_price(v, price_precision(v)),
            a if a >= 1e5 => dollars(v).replacen('$', "", 1),
            a if a >= 100.0 => fixed(v, 1),
            _ => fixed(v, 2),
        }
    }

    pub fn screener_view(&self) -> View {
        let p = &self.palette;
        let s = &self.screener;
        let mut sources = vec![
            (Source::Coins, "Crypto".to_string()),
            (Source::Perpetuals, "Crypto perps".to_string()),
            (Source::Stocks, "US stocks".to_string()),
        ];
        sources.extend(self.settings.watchlists.iter().map(|l| (Source::List(l.id.clone()), l.name.clone())));
        let source = select(p, "screen:source", sources, &s.source, |app, source| {
            app.screener.source = source;
            app.screener.save(&app.store);
            app.changed_settings();
            app.screen();
        });
        let search = input(p, "screen:search", &s.words, |app, words| {
            app.screener.words = words.to_string();
            app.screened();
        });
        let volumes = VOLUMES.map(|(v, name)| (v, name.to_string())).to_vec();
        let volume = select(p, "screen:volume", volumes, &s.least_volume, |app, v| {
            app.change_screen(|s| s.least_volume = v);
        });
        let plain = |n: View| n.height(28.0).size(12.0).ring(p.border);
        let controls = row()
            .gap(4.0)
            .pads(6.0, 8.0, 4.0, 8.0)
            .child(plain(source).most_width(120.0))
            .child(plain(search.placeholder("Filter")).grow().shrink())
            .maybe((!s.is_list()).then(|| plain(volume)));
        let pill = |label: String, is_on: bool, on: Act| {
            let own = row().height(24.0).pad_xy(6.0, 0.0).round(12.0).size(11.0).centered().hover_color(p.text);
            let own = own.child(text(label).bold()).press(on);
            if is_on { own.back(p.active) } else { own.ring(p.border).color(p.muted) }
        };
        let pills: Vec<View> = match &s.source {
            Source::List(_) => Vec::new(),
            Source::Stocks => LISTS
                .iter()
                .map(|(list, label, sort, is_up)| {
                    let choose = act(move |app| {
                        app.change_screen(|s| (s.list, s.sort, s.is_up) = (list.to_string(), *sort, *is_up));
                    });
                    pill(label.to_string(), s.list == *list, choose)
                })
                .collect(),
            _ => QUOTES
                .iter()
                .map(|quote| {
                    let label = if quote.is_empty() { "All" } else { quote };
                    let choose = act(move |app| app.change_screen(|s| s.quote = quote.to_string()));
                    pill(label.to_string(), s.quote == *quote, choose)
                })
                .collect(),
        };
        let pills = (!pills.is_empty())
            .then(|| scroll_across("screen:pills", row().gap(3.0).pads(2.0, 8.0, 6.0, 8.0).children(pills)));
        let rule = |(k, own): (usize, &Rule)| {
            let words = own.describe(&*self.scripts);
            let open = row().height(24.0).pads(0.0, 0.0, 0.0, 8.0).child(text(words).size(11.0).bold().shrink());
            let open = open.hint("Edit this rule").press(act(move |app| app.edit_rule(Some(k)))).shrink();
            let remove = act(move |app: &mut App| {
                app.set_rules(|s| {
                    s.rules.remove(k);
                });
            });
            let remove = small_icon(p, icons::CLOSE, "Remove", remove).width(20.0).color(p.accent);
            row().round(12.0).ring(p.accent).back(p.active).color(p.accent).child(open).child(remove)
        };
        let add = row().height(24.0).pad_xy(8.0, 0.0).gap(4.0).round(12.0).ring(p.border).color(p.muted).size(11.0);
        let add = add.hover_color(p.text).child(pic(icons::PLUS).height(12.0)).child(text("Indicator").bold());
        let add = add.hint("Only show rows whose indicators or scripts pass a rule").press_at(|area| {
            let place = tickr_ui::Place::At(area.x, area.bottom() + 4.0);
            act(move |app| app.open_menu_by("rules", place, app.rule_items()))
        });
        let interval = (!s.rules.is_empty()).then(|| {
            let all = INTERVALS.iter().filter_map(|i| Interval::exact(i)).map(|i| (i, i.label())).collect();
            let chosen = select(p, "screen:interval", all, &s.interval, |app, i| app.set_rules(|s| s.interval = i));
            chosen.height(24.0).size(11.0).ring(p.border)
        });
        let rules = row().wraps().gaps(4.0, 4.0).pads(0.0, 8.0, 6.0, 8.0);
        let rules = rules.children(s.rules.iter().enumerate().map(rule)).child(add).maybe(interval);
        let has_rules = !s.rules.is_empty();
        let first = s.rules.first();
        let head = |by: SortBy, label: String, hint: String, width: Option<f64>| {
            let is_on = s.sort == by;
            let arrow = if !is_on {
                ""
            } else if s.is_up {
                " ▲"
            } else {
                " ▼"
            };
            let own = text(format!("{label}{arrow}")).size(11.0).hover_color(p.text).hint(hint);
            let own = own.color(if is_on { p.text } else { p.muted }).press(act(move |app| {
                app.change_screen(|s| {
                    s.is_up = if s.sort == by { !s.is_up } else { by == SortBy::Ticker };
                    s.sort = by;
                });
            }));
            match width {
                Some(width) => own.to_right().width(width),
                None => own.grow(),
            }
        };
        let own_column = s.own_column();
        let plain_head = |by, label: &str, width| head(by, label.to_string(), String::new(), width);
        let mut heads =
            row().height(26.0).pads(0.0, 10.0, 0.0, 14.0).gap(6.0).line_above(p.border).line_below(p.border);
        heads = heads
            .child(plain_head(SortBy::Ticker, "Symbol", None))
            .child(plain_head(SortBy::Price, "Last", Some(72.0)))
            .child(plain_head(SortBy::Change, "Chg%", Some(58.0)));
        heads =
            if let Some(rule) = first {
                let label = rule.shown_label(&*self.scripts);
                let hint = format!("{}: the value on the latest bar", rule.describe(&*self.scripts));
                heads.child(head(SortBy::Rule, if label.is_empty() { "Value".into() } else { label }, hint, Some(72.0)))
            } else {
                let hint = "Where the price sits in today’s high–low range";
                let last = own_column.unwrap_or((SortBy::Range, "Range", hint));
                let width = if own_column.is_some() { 60.0 } else { 38.0 };
                heads
                    .child(head(SortBy::Volume, "Vol".into(), "24h volume in US dollars".into(), Some(54.0)))
                    .child(head(last.0, last.1.into(), last.2.into(), Some(width)))
            };
        let (view, palette) = (s.view.clone(), *p);
        let (is_signal, is_price) =
            first.map_or((false, false), |r| (self.is_signal(r), self.scripts.find(&r.id).is_some_and(|d| d.overlay)));
        let values: HashMap<String, String> = if has_rules {
            view.iter().map(|r| (r.id.clone(), self.rule_value(&r.id, is_signal, is_price))).collect()
        } else {
            HashMap::new()
        };
        let shows_exchange = s.is_list() || s.source == Source::Stocks;
        let shows_quote = shows_exchange || s.quote.is_empty();
        let (at, is_stale) = (s.at.clone(), s.link == Link::Closed);
        let make = move |k: usize| {
            let r = &view[k];
            let p = palette;
            let quote = if shows_exchange { r.quote.clone() } else { format!("/{}", r.quote) };
            let quote = shows_quote.then(|| text(quote).size(11.0).color(p.muted).shrink());
            let name = row().gap(if shows_exchange { 6.0 } else { 1.0 }).grow().shrink();
            let name = name.child(text(r.base.clone()).bold()).maybe(quote);
            let change = r.change_percent;
            let sign = if change >= 0.0 { "+" } else { "" };
            let color = if change == 0.0 || change.is_nan() { p.text } else { p.change(change) };
            let share = text(format!("{sign}{}%", fixed(change, 2))).color(color).to_right().width(58.0);
            let price = text(format_price(r.price, price_precision(r.price))).to_right().width(72.0);
            let own = row().height(ROW).pads(0.0, 10.0, 0.0, 14.0).gap(6.0).figures().hover_back(p.hover);
            let own = own.when(at.as_ref() == Some(&r.id), |n| n.back(p.active)).when(is_stale, |n| n.alpha(0.6));
            let own = own.hint(r.name.as_ref().map_or(String::new(), |n| format!("{n} · {}", r.quote)));
            let own = own.child(name).child(price).child(share);
            let own = if has_rules {
                own.child(text(values.get(&r.id).cloned().unwrap_or_default()).to_right().width(72.0))
            } else if let Some((by, ..)) = own_column {
                let words = if by == SortBy::Gap {
                    format!("{}{}%", if r.gap > 0.0 { "+" } else { "" }, fixed(r.gap, 1))
                } else {
                    format!("{}×", fixed(r.times_usual, 1))
                };
                own.child(text(dollars(r.dollar_volume)).color(p.muted).to_right().width(54.0))
                    .child(text(words).to_right().width(60.0))
            } else {
                let share = r.range();
                let mark = drawing(move |c, area, _| {
                    let y = area.y + area.h / 2.0;
                    c.fill_with(p.border);
                    c.rect(area.x, y - 2.0, area.w, 4.0);
                    c.fill_with(if share.is_nan() { p.muted } else { p.accent });
                    c.begin();
                    c.circle(area.x + 4.0 + if share.is_nan() { 0.5 } else { share } * (area.w - 8.0), y, 4.0);
                    c.fill();
                });
                let hint = if share.is_nan() {
                    "No range today".to_string()
                } else {
                    format!("{}% of today’s range", (share * 100.0).round())
                };
                own.child(text(dollars(r.dollar_volume)).color(p.muted).to_right().width(54.0))
                    .child(mark.width(38.0).height(ROW).hint(hint))
            };
            let (pressed, menu, fetched, dragged) = (r.id.clone(), r.id.clone(), r.id.clone(), r.id.clone());
            own.press(act(move |app| app.choose_screened(&pressed)))
                .menu(move |x, y| {
                    let id = menu.clone();
                    act(move |app| {
                        app.screener.at = Some(id.clone());
                        let own = id.clone();
                        let open = item("Open chart", move |app| app.select_symbol(&own));
                        let items = std::iter::once(open.into()).chain(app.watch_items(&id)).collect();
                        app.open_menu(x, y, items);
                    })
                })
                .hover(move |at| {
                    let id = fetched.clone();
                    at.map(|_| act(move |app| app.prefetch_once(Some(&id), None)))
                })
                .drag(move |d| {
                    let id = dragged.clone();
                    Some(act(move |app| app.drag_to_chart(&id, d)))
                })
                .unfocusable()
        };
        let count = s.view.len();
        let at = s.at.as_ref().and_then(|id| s.view.iter().position(|r| r.id == *id)).filter(|_| s.has_keys);
        let rows = scroll("screen:rows", column().child(list(count, ROW, make)));
        let rows = match at {
            Some(k) => rows.reveal(k as f64 * ROW, (k + 1) as f64 * ROW, k as u64 + 1),
            None => rows,
        };
        let (status, color, is_stalled) = self.screen_status();
        let empty = if s.is_list() && s.listed.is_empty() {
            Some("This watchlist is empty.".to_string())
        } else if count == 0 && !s.rows.is_empty() {
            Some(match s.source {
                Source::Stocks => "No stocks match these filters.".to_string(),
                Source::List(_) => "No symbols match these filters.".to_string(),
                _ => "No pairs match these filters.".to_string(),
            })
        } else {
            None
        };
        let empty = empty.map(|words| row().pad_xy(14.0, 16.0).child(text(words).color(p.muted)));
        let dot = row().width(7.0).height(7.0).round(3.5).back(color);
        let told = (!status.is_empty())
            .then(|| row().gap(6.0).size(12.0).color(p.muted).figures().child(dot).child(text(status).shrink()));
        let small = |label: &'static str, hint: &'static str, on: Act| {
            button(p, label, on).height(24.0).size(12.0).ring(p.border).hint(hint)
        };
        let foot = row()
            .gap(8.0)
            .maybe(is_stalled.then(|| small("Retry", "", act(App::screen))))
            .child(small("CSV", "Download the rows shown as a CSV file", act(App::export_screen)))
            .child(small("Charts", "Show the rows as a grid of charts", act(App::open_screen_charts)))
            .child(small("Heatmap", "Tiles for the biggest symbols, coloured by 24h change", act(App::open_heatmap)));
        let foot = column().gap(6.0).pad_xy(14.0, 6.0).line_above(p.border).maybe(told).child(foot);
        column()
            .child(controls)
            .maybe(pills)
            .child(rules)
            .child(heads)
            .maybe(empty)
            .child(rows.grow().shrink())
            .child(foot)
    }

    /// Which market the heatmap opens with.
    pub fn heat_source(&self) -> Source {
        let symbol = self.active().symbol();
        match market_of(symbol) {
            Market::Us => Source::Stocks,
            Market::Crypto if tickr_market::symbol::is_perpetual(&ticker_of(symbol)) => Source::Perpetuals,
            _ => Source::Coins,
        }
    }
}
