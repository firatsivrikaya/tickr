//! What the person owns: their portfolios, what each holding is worth, and how that went.

use crate::act::{Act, act};
use crate::app::{App, Want};
use crate::books::price_text;
use crate::calendar::{DateField, date_field, today};
use crate::menu::{Item, item};
use crate::money::{money, quantity, signed_money, tone};
use crate::panels::{Tab, TradeTab};
use crate::paper_form::{nothing, small_button, two_lines};
use crate::pictures::csv;
use crate::portfolio_chart::{Manner, PortfolioChart, RANGES, Range};
use crate::portfolio_form::TradeForm;
use crate::statement::{Statement, periods, statement};
use crate::store::{self, Store};
use crate::trades::new_trade_id;
use crate::widgets::{View, below, icons, pic, select, small_icon, stated, tabs, text_badge};
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::rc::Rc;
use std::time::Duration;
use tickr_base::date::{DAY, Date, Time};
use tickr_base::interval::{Interval, Unit};
use tickr_base::json::Json;
use tickr_base::number::{fixed, number_text};
use tickr_base::object;
use tickr_base::zone::{Zone, format_time};
use tickr_feed::time::now;
use tickr_feed::{Ask, Feed};
use tickr_market::symbol::ticker_of;
use tickr_shared::paper::Side;
use tickr_shared::portfolio::{
    Close, Flow, HistoryAsk, HistoryPoint, HoldingValue, Ledger, Quote, change_since, close_before, fees, history,
    in_known_portfolios, in_todays_shares, valuate,
};
use tickr_shared::trades::{Portfolio, Trade};
use tickr_ui::{DragPhase, Place, column, row, scroll, text};

/// The portfolio there is before any was made. Its trades name none.
pub const FIRST: &str = "";
const ALL: &str = "all";
const MOST_NAME: usize = 128;
const MOST_DAYS: i64 = 1000;
const WEEK: Time = 7 * DAY;
const AGAIN: Duration = Duration::from_secs(60);
const PANEL: &str = "portfolio";
pub const TRADES_AT: &str = "portfolio:trades";
pub const FORM_AT: &str = "portfolio:form";
pub const TOP_AT: &str = "portfolio:top";

const BENCHMARKS: [(&str, &str); 2] = [("NASDAQ:QQQ", "Nasdaq 100"), ("ARCA:SPY", "S&P 500")];

/// What the figure beside a holding is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GainView {
    All,
    Day,
    Week,
    Qty,
}

const GAIN_VIEWS: [(GainView, &str, &str, &str); 4] = [
    (GainView::All, "all", "All", "Gain since you bought"),
    (GainView::Day, "day", "Day", "Change over the latest session, or the last 24 hours for crypto"),
    (GainView::Week, "week", "Week", "Change over the last 7 days"),
    (GainView::Qty, "qty", "Qty", "How many you hold, at what price"),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Order {
    Value,
    Gain,
    GainPercent,
    Symbol,
    Manual,
}

const ORDERS: [(Order, &str, &str); 5] = [
    (Order::Value, "value", "Value"),
    (Order::Gain, "gain", "Gain"),
    (Order::GainPercent, "gainPct", "Gain %"),
    (Order::Symbol, "symbol", "Symbol"),
    (Order::Manual, "manual", "Your order"),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Section {
    Holdings,
    Form,
    Trades,
    Statement,
}

const SECTIONS: [(Section, &str); 4] = [
    (Section::Holdings, "holdings"),
    (Section::Form, "form"),
    (Section::Trades, "trades"),
    (Section::Statement, "statement"),
];

/// The sizes of bars a history is drawn from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Grain {
    Minutes,
    Hours,
    Days,
}

impl Grain {
    fn interval(self) -> Interval {
        match self {
            Grain::Minutes => Interval::new(5, Unit::Minute),
            Grain::Hours => Interval::new(1, Unit::Hour),
            Grain::Days => Interval::new(1, Unit::Day),
        }
    }

    fn count(self, days: i64) -> i64 {
        match self {
            Grain::Minutes => 300,
            Grain::Hours => 200,
            Grain::Days => days,
        }
    }

    /// How long loaded bars will do.
    fn keeps(self) -> Time {
        if self == Grain::Days { 30 * 60_000 } else { 60_000 }
    }

    fn of(range: Range) -> Grain {
        match range {
            Range::Day => Grain::Minutes,
            Range::Week => Grain::Hours,
            _ => Grain::Days,
        }
    }
}

#[derive(Default)]
struct Closes {
    at: Time,
    count: i64,
    bars: Vec<Close>,
    is_loading: bool,
    has_failed: bool,
}

/// The trades that are shown and what they come to, counted once for as long as they stay.
#[derive(Default)]
struct Counted {
    trades: Vec<Trade>,
    shares: Vec<Trade>,
    ledger: Ledger,
}

pub struct PortfolioPanel {
    pub chart: PortfolioChart,
    pub form: TradeForm,
    /// Which portfolio is shown.
    view: String,
    range: Range,
    is_gain: bool,
    benchmark: Option<usize>,
    period: [DateField; 2],
    gain_view: GainView,
    order: (Order, bool),
    own_order: Vec<String>,
    folded: [bool; 4],
    statement_period: String,
    /// The symbol whose trades are shown alone.
    only: Option<String>,
    counted: Counted,
    closes: HashMap<(Grain, String), Closes>,
    is_loading: bool,
    dragged: Option<(String, usize)>,
}

fn one_of<T: Copy>(all: &[(T, &'static str)], name: &str) -> Option<T> {
    all.iter().find(|(_, own)| *own == name).map(|(own, _)| *own)
}

impl PortfolioPanel {
    pub fn load(store: &Store) -> PortfolioPanel {
        let word = |key: &str| store.read(key).text().unwrap_or("").to_string();
        let gain_view = word(store::GAIN_VIEW);
        let benchmark = word(store::PORTFOLIO_BENCHMARK);
        let sort = store.read(store::HOLDINGS_SORT);
        let order = ORDERS.iter().find(|(_, name, _)| sort.get("key").text() == Some(name)).map(|(own, ..)| *own);
        let folded = store.read(store::PORTFOLIO_COLLAPSED);
        let is_folded = |(section, name): (Section, &str)| {
            let usual = matches!(section, Section::Trades | Section::Statement);
            folded.get(name).bool().unwrap_or(usual)
        };
        let period = store.read(store::PORTFOLIO_PERIOD);
        let day = |key: &str, usual: Date| match period.get(key).text() {
            Some(words) => DateField::new(words),
            None => DateField::of(usual),
        };
        let shown = store.read(store::PORTFOLIO_SHOWN).text().map_or(ALL.to_string(), str::to_string);
        let own_order = store.read(store::HOLDINGS_ORDER);
        PortfolioPanel {
            chart: PortfolioChart::default(),
            form: TradeForm::default(),
            view: shown,
            range: one_of(&RANGES, &word(store::PORTFOLIO_RANGE)).unwrap_or(Range::Quarter),
            is_gain: word(store::PORTFOLIO_CHART) == "gain",
            benchmark: BENCHMARKS.iter().position(|(symbol, _)| *symbol == benchmark),
            period: [day("from", Date::from_days(today().days() - 182)), day("to", today())],
            gain_view: GAIN_VIEWS.iter().find(|v| v.1 == gain_view).map_or(GainView::All, |v| v.0),
            order: order.map_or((Order::Value, false), |own| (own, sort.get("dir").number() == Some(1.0))),
            own_order: own_order.list().iter().filter_map(|s| Some(s.text()?.to_string())).collect(),
            folded: SECTIONS.map(is_folded),
            statement_period: word(store::STATEMENT),
            only: None,
            counted: Counted::default(),
            closes: HashMap::new(),
            is_loading: false,
            dragged: None,
        }
    }

    pub fn shares(&self) -> &[Trade] {
        &self.counted.shares
    }

    pub fn trades(&self) -> &[Trade] {
        &self.counted.trades
    }
}

fn percent(v: f64) -> String {
    percent_words(v, 2)
}

pub fn percent_words(v: f64, digits: usize) -> String {
    let sign = if v > 0.0 {
        "+"
    } else if v < 0.0 {
        "−"
    } else {
        ""
    };
    format!("{sign}{}%", fixed(v.abs(), digits))
}

/// The day a trade was made on, as a heading.
pub fn day_words(t: Time) -> String {
    let zone = Zone::local();
    let is_this_year = zone.clock(t).date().year == today().year;
    format_time(t, if is_this_year { "EEE, MMM d" } else { "EEE, MMM d, yyyy" }, &zone)
}

fn period_words(period: &str) -> String {
    let first = Date::parse(&format!("{period}-01")).map(Date::start);
    first.map_or(period.to_string(), |t| format_time(t, "MMM yyyy", &Zone::Fixed(0)))
}

/// When the week a holding's change is counted over begins, as its bars have it.
fn week_open(from: Time, step: Time) -> Time {
    ((from - step).div_euclid(step) + i64::from((from - step).rem_euclid(step) > 0) + 1) * step
}

fn points_json(all: &[HistoryPoint]) -> Json {
    let flow = |f: &Flow| object! { "s" => f.symbol.as_str(), "b" => f.side == Side::Buy, "a" => f.amount };
    let point = |p: &HistoryPoint| {
        let mut out = object! { "t" => p.time as f64, "v" => p.value, "i" => p.invested };
        if let Some(benchmark) = p.benchmark {
            out.set("m", benchmark);
        }
        if !p.flows.is_empty() {
            out.set("f", p.flows.iter().map(flow).collect::<Vec<Json>>());
        }
        out
    };
    all.iter().map(point).collect::<Vec<Json>>().into()
}

fn read_points(v: &Json) -> Option<Vec<HistoryPoint>> {
    let flow = |v: &Json| {
        let side = if v.get("b").bool()? { Side::Buy } else { Side::Sell };
        Some(Flow { symbol: v.get("s").text()?.to_string(), side, amount: v.get("a").number()? })
    };
    let point = |v: &Json| {
        Some(HistoryPoint {
            time: v.get("t").number()? as Time,
            value: v.get("v").number()?,
            invested: v.get("i").number()?,
            benchmark: v.get("m").number(),
            flows: v.get("f").list().iter().filter_map(flow).collect(),
        })
    };
    v.list().iter().map(point).collect()
}

impl App {
    fn is_portfolio_open(&self) -> bool {
        self.is_tab_open(Tab::Trade) && self.panels.trade == TradeTab::Portfolio
    }

    /// The first portfolio, then those that were made.
    pub fn portfolios(&self) -> Vec<Portfolio> {
        let mut stored = self.books.trades.portfolios();
        let first = match stored.iter().position(|p| p.id == FIRST) {
            Some(at) => stored.remove(at),
            None => Portfolio { id: FIRST.to_string(), name: "My portfolio".to_string() },
        };
        std::iter::once(first).chain(stored).collect()
    }

    /// The one that is shown, or none when that is all of them.
    pub fn shown_portfolio(&self) -> Option<Portfolio> {
        let mut all = self.portfolios();
        let at = if all.len() == 1 { Some(0) } else { all.iter().position(|p| p.id == self.portfolio.view) };
        at.map(|at| all.swap_remove(at))
    }

    pub fn trades_within(&self, trades: &[Trade], portfolio: &str) -> Vec<Trade> {
        let known = in_known_portfolios(trades, &self.books.trades.portfolios());
        let is_here = |t: &&Trade| t.portfolio.as_deref().unwrap_or(FIRST) == portfolio;
        let ids: HashSet<&str> = known.iter().filter(is_here).map(|t| t.id.as_str()).collect();
        trades.iter().filter(|t| ids.contains(t.id.as_str())).cloned().collect()
    }

    pub fn home_of(&self, trade: &Trade) -> String {
        let own = trade.portfolio.as_deref().unwrap_or(FIRST);
        if self.portfolios().iter().any(|p| p.id == own) { own.to_string() } else { FIRST.to_string() }
    }

    /// Trades as shares of today, each in a portfolio there is.
    pub fn shares_of(&self, trades: &[Trade]) -> Vec<Trade> {
        in_todays_shares(&in_known_portfolios(trades, &self.books.trades.portfolios()), &self.books.splits)
    }

    pub fn ledger_of(&self, trades: &[Trade]) -> Ledger {
        Ledger::of(&self.shares_of(trades), &Zone::local())
    }

    pub fn portfolio_quote(&self, symbol: &str) -> Option<Quote> {
        match self.panels.quote(symbol) {
            Some(q) => Some(Quote { price: Some(q.price), change: Some(q.change), time: q.time }),
            None => self.price_of(symbol).map(|price| Quote { price: Some(price), ..Quote::default() }),
        }
    }

    /// The symbols whose prices the panel needs beside those of the holdings.
    pub fn portfolio_symbols(&self) -> Vec<String> {
        if !self.is_portfolio_open() {
            return Vec::new();
        }
        let benchmark = self.portfolio.benchmark.map(|k| BENCHMARKS[k].0.to_string());
        self.portfolio.form.target.clone().into_iter().chain(benchmark).collect()
    }

    /// The trades, the portfolios or which of them is shown changed.
    pub fn portfolio_changed(&mut self) {
        let all = self.books.trades.trades();
        let trades = match self.shown_portfolio() {
            Some(own) => self.trades_within(&all, &own.id),
            None => all,
        };
        let shares = self.shares_of(&trades);
        let ledger = Ledger::of(&shares, &Zone::local());
        let own = &mut self.portfolio;
        if own.only.as_ref().is_some_and(|only| !trades.iter().any(|t| t.symbol == *only)) {
            own.only = None;
        }
        own.counted = Counted { trades, shares, ledger };
        self.draw_history();
        self.journal_changed();
    }

    pub fn portfolio_shown(&mut self) {
        if self.is_portfolio_open() {
            self.portfolio_changed();
        } else {
            self.cancel_timer("portfolio");
            self.journal_changed();
        }
    }

    fn benchmark(&self) -> Option<(&'static str, &'static str)> {
        self.portfolio.benchmark.map(|k| BENCHMARKS[k])
    }

    fn history_signature(&self) -> String {
        let mut hasher = DefaultHasher::new();
        for t in &self.portfolio.counted.shares {
            t.json().to_string().hash(&mut hasher);
        }
        self.portfolio.benchmark.hash(&mut hasher);
        hasher.finish().to_string()
    }

    fn manner(&self) -> Manner {
        let own = &self.portfolio;
        let [from, to] = own.period.each_ref().map(|d| d.date().unwrap_or_else(today).start());
        let step = Grain::of(own.range).interval().ms();
        let benchmark = self.benchmark().map_or("", |b| b.1);
        Manner { range: own.range, is_gain: own.is_gain, period: Some((from.min(to), from.max(to))), step, benchmark }
    }

    /// Draws the history from the bars there are, and asks for those that are missing or old.
    fn draw_history(&mut self) {
        if !self.is_portfolio_open() || self.portfolio.counted.shares.is_empty() {
            return;
        }
        self.after("portfolio", AGAIN, App::draw_history);
        let time = now();
        let own = &self.portfolio;
        let shares = &own.counted.shares;
        let first = shares.iter().map(|t| t.time).min().unwrap_or(time);
        let days = ((time - first) / DAY + 4).min(MOST_DAYS);
        let benchmark = self.benchmark().map(|b| b.0);
        let mut symbols: Vec<String> = Vec::new();
        for symbol in shares.iter().map(|t| t.symbol.as_str()).chain(benchmark) {
            if !symbols.iter().any(|s| s == symbol) {
                symbols.push(symbol.to_string());
            }
        }
        let grain = Grain::of(own.range);
        let held: Vec<String> = own.counted.ledger.holdings.iter().map(|h| h.symbol.clone()).collect();
        let needs_week = own.gain_view == GainView::Week && grain != Grain::Hours;
        self.load_closes(Grain::Days, &symbols, days);
        if grain != Grain::Days {
            self.load_closes(grain, &symbols, days);
        }
        if needs_week {
            self.load_closes(Grain::Hours, &held, days);
        }
        let own = &self.portfolio;
        let bars_of = |grain: Grain, symbol: &String| own.closes.get(&(grain, symbol.clone())).filter(|c| c.at > 0);
        let is_whole = symbols.iter().all(|s| bars_of(grain, s).is_some());
        let is_known = grain != Grain::Days || symbols.iter().all(|s| bars_of(Grain::Days, s).is_some());
        let manner = self.manner();
        let signature = self.history_signature();
        self.portfolio.is_loading = !is_whole;
        if !is_known {
            let saved = self.store.read(store::PORTFOLIO_HISTORY);
            if saved.get("signature").text() == Some(&signature)
                && let Some(points) = read_points(saved.get("points"))
            {
                self.portfolio.chart.set(points, manner);
                self.portfolio.is_loading = false;
            }
            return;
        }
        let own = &self.portfolio;
        let bars = |symbol: &String| -> Vec<Close> {
            let of = |grain: Grain| own.closes.get(&(grain, symbol.clone())).map_or(&[][..], |c| &c.bars[..]);
            if grain == Grain::Days {
                return of(Grain::Days).to_vec();
            }
            let fine = of(grain);
            let start = fine.first().map_or(Time::MAX, |b| b.0);
            of(Grain::Days).iter().filter(|b| b.0 + DAY <= start).chain(fine).copied().collect()
        };
        let closes: HashMap<String, Vec<Close>> = symbols.iter().map(|s| (s.clone(), bars(s))).collect();
        let live = symbols.iter().filter_map(|s| Some((s.clone(), self.price_of(s)?))).collect();
        let from = if grain == Grain::Days { None } else { own.range.start(time).map(|t| t - manner.step) };
        let ask = HistoryAsk { closes: &closes, now: time, step: manner.step, from, live: &live, benchmark };
        let points = history(&own.counted.shares, &ask, &Zone::local());
        if grain == Grain::Days {
            let saved = object! { "signature" => signature.as_str(), "points" => points_json(&points) };
            self.store.write(store::PORTFOLIO_HISTORY, &saved);
            self.save_soon();
        }
        self.portfolio.chart.set(points, manner);
    }

    /// Asks for the bars of these symbols that aren't here or are old.
    fn load_closes(&mut self, grain: Grain, symbols: &[String], days: i64) {
        let time = now();
        let count = grain.count(days);
        for symbol in symbols {
            let own = self.portfolio.closes.entry((grain, symbol.clone())).or_default();
            let is_fresh = time - own.at <= if own.has_failed { AGAIN.as_millis() as Time } else { grain.keeps() };
            if own.is_loading || is_fresh && own.count >= count {
                continue;
            }
            own.is_loading = true;
            let (markets, symbol, asked) = (self.markets.clone(), symbol.clone(), symbol.clone());
            self.mail.ask(
                move || {
                    let ask = Ask { batch: true, ..Ask::latest(count as usize) };
                    let bars = markets.bars(&asked, grain.interval(), &ask).ok()?;
                    Some(bars.iter().map(|b| (b.time, b.close)).collect::<Vec<Close>>())
                },
                move |app, found| {
                    let own = app.portfolio.closes.entry((grain, symbol)).or_default();
                    (own.is_loading, own.at, own.count, own.has_failed) = (false, now(), count, found.is_none());
                    if let Some(bars) = found {
                        own.bars = bars;
                    }
                    let is_waiting = app.portfolio.closes.values().any(|c| c.is_loading);
                    if !is_waiting {
                        app.draw_history();
                    }
                },
            );
        }
    }

    /// The last close of a symbol on a day or before it. None while it is being asked for.
    pub fn close_on(&mut self, symbol: &str, day: Date) -> Option<f64> {
        let days = (now().div_euclid(DAY) - day.days() + 7).clamp(7, MOST_DAYS);
        self.load_closes(Grain::Days, &[symbol.to_string()], days);
        self.known_close(symbol, day)
    }

    pub fn known_close(&self, symbol: &str, day: Date) -> Option<f64> {
        let own = self.portfolio.closes.get(&(Grain::Days, symbol.to_string()))?;
        close_before(&own.bars, day.start() + DAY - 1)
    }

    // What is chosen

    pub fn write_word(&mut self, key: &str, word: &str) {
        self.store.write(key, &Json::from(word));
        self.save_soon();
    }

    fn show_portfolio(&mut self, id: &str) {
        self.portfolio.view = id.to_string();
        self.write_word(store::PORTFOLIO_SHOWN, id);
        self.portfolio.only = None;
        self.edit_trade(None, None);
        self.portfolio_changed();
    }

    fn put_portfolio(&mut self, portfolio: Portfolio) {
        let mut all = self.books.trades.portfolios();
        match all.iter_mut().find(|p| p.id == portfolio.id) {
            Some(own) => *own = portfolio,
            None => all.push(portfolio),
        }
        self.books.trades.save_portfolios(all);
    }

    fn delete_portfolio(&mut self, gone: Portfolio) {
        let count = self.trades_within(&self.books.trades.trades(), &gone.id).len();
        let left = self.books.trades.portfolios().into_iter().filter(|p| p.id != gone.id).collect();
        self.books.trades.save_portfolios(left);
        self.edit_trade(None, None);
        let to = self.portfolios()[0].name.clone();
        let moved = match count {
            0 => String::new(),
            1 => format!(". Its trade is in {to}"),
            _ => format!(". Its {count} trades are in {to}"),
        };
        self.undo_toast(&format!("Deleted {}{moved}", gone.name), move |app| app.put_portfolio(gone.clone()));
    }

    fn portfolio_items(&self) -> Vec<Item> {
        let all = self.portfolios();
        let shown = self.shown_portfolio();
        let trades = self.books.trades.trades();
        let worth =
            |trades: &[Trade]| money(valuate(&self.ledger_of(trades), |s| self.portfolio_quote(s), now()).value);
        let one = |p: &Portfolio| -> Item {
            let id = p.id.clone();
            let is_on = shown.as_ref().is_some_and(|own| own.id == p.id);
            let worth = worth(&self.trades_within(&trades, &p.id));
            item(p.name.clone(), move |app| app.show_portfolio(&id)).hint(worth).checked(is_on).into()
        };
        let mut out: Vec<Item> = Vec::new();
        if all.len() > 1 {
            let every = item("All portfolios", |app| app.show_portfolio(ALL));
            out.push(every.hint(worth(&trades)).checked(shown.is_none()).into());
        }
        out.extend(all.iter().map(one));
        out.push(Item::Line);
        let named = |name: &str| name.chars().take(MOST_NAME).collect::<String>();
        let create = move |app: &mut App| {
            app.ask_words("Name the new portfolio", "", "Create", move |app, name| {
                let id = new_trade_id();
                app.put_portfolio(Portfolio { id: id.clone(), name: named(name) });
                app.show_portfolio(&id);
            });
        };
        out.push(item("New portfolio…", create).into());
        if let Some(own) = shown {
            let (renamed, gone) = (own.clone(), own.clone());
            let rename = move |app: &mut App| {
                let id = renamed.id.clone();
                app.ask_words("Rename the portfolio", &renamed.name, "Save", move |app, name| {
                    app.put_portfolio(Portfolio { id: id.clone(), name: named(name) });
                });
            };
            out.push(item(format!("Rename {}…", own.name), rename).into());
            if own.id != FIRST {
                let delete = move |app: &mut App| app.delete_portfolio(gone.clone());
                out.push(item(format!("Delete {}", own.name), delete).danger().into());
            }
        }
        out
    }

    /// The portfolios the trades of a symbol can go to.
    pub fn move_items(&self, symbol: &str) -> Vec<Item> {
        let shown = self.shown_portfolio().map(|p| p.id);
        let mut out = vec![Item::Heading(format!("Move {} to", ticker_of(symbol)))];
        for to in self.portfolios().into_iter().filter(|p| shown.as_ref() != Some(&p.id)) {
            let symbol = symbol.to_string();
            out.push(item(to.name.clone(), move |app| app.move_trades(&symbol, &to)).into());
        }
        out
    }

    fn move_trades(&mut self, symbol: &str, to: &Portfolio) {
        let is_moved = |t: &&Trade| t.symbol == symbol && self.home_of(t) != to.id;
        let shown = &self.portfolio.counted.trades;
        let from: HashMap<String, String> =
            shown.iter().filter(is_moved).map(|t| (t.id.clone(), self.home_of(t))).collect();
        if from.is_empty() {
            return;
        }
        let put = |app: &mut App, home: &dyn Fn(&str) -> Option<String>| {
            let mut all = app.books.trades.trades();
            for t in &mut all {
                if let Some(home) = home(&t.id) {
                    t.portfolio = Some(home);
                }
            }
            app.books.trades.save(all);
        };
        put(self, &|id| from.contains_key(id).then(|| to.id.clone()));
        let count = if from.len() == 1 { "a".to_string() } else { from.len().to_string() };
        let plural = if from.len() == 1 { "" } else { "s" };
        let title = format!("Moved {count} {} trade{plural} to {}", ticker_of(symbol), to.name);
        self.undo_toast(&title, move |app| put(app, &|id| from.get(id).cloned()));
    }

    pub fn fold_section(&mut self, section: Section, is_folded: bool) {
        self.portfolio.folded[section as usize] = is_folded;
        let all = SECTIONS.iter().map(|(own, name)| (name.to_string(), self.portfolio.folded[*own as usize].into()));
        self.store.write(store::PORTFOLIO_COLLAPSED, &Json::Object(all.collect()));
        self.save_soon();
    }

    /// Unfolds a section and brings it in sight.
    pub fn bring_section(&mut self, section: Section, name: &str) {
        self.fold_section(section, false);
        let (Some(at), Some(top)) = (self.spots.get(name), self.spots.get(TOP_AT)) else { return };
        self.wants.push(Want::ScrollTo(PANEL, at.y - top.y));
    }

    fn pick_holding(&mut self, symbol: &str) {
        self.edit_trade(Some(symbol.to_string()), None);
        let symbol = symbol.to_string();
        // A second press opens the chart instead, and the list moves once the trades show.
        self.after("holding", Duration::from_millis(350), move |app| {
            app.portfolio.only = Some(symbol);
            app.bring_section(Section::Trades, TRADES_AT);
        });
    }

    fn ordered_holdings(&self, mut rows: Vec<HoldingValue>) -> Vec<HoldingValue> {
        let own = &self.portfolio;
        let (order, is_up) = own.order;
        let ticker = |r: &HoldingValue| ticker_of(&r.holding.symbol).to_string();
        if order == Order::Manual {
            let at = |r: &HoldingValue| own.own_order.iter().position(|s| *s == r.holding.symbol).unwrap_or(usize::MAX);
            rows.sort_by(|a, b| at(a).cmp(&at(b)).then(b.value.total_cmp(&a.value)));
            return rows;
        }
        rows.sort_by(|a, b| {
            let own = match order {
                Order::Value => a.value.total_cmp(&b.value),
                Order::Gain => a.gain.total_cmp(&b.gain),
                Order::GainPercent => a.gain_percent.total_cmp(&b.gain_percent),
                _ => ticker(a).cmp(&ticker(b)),
            };
            (if is_up { own } else { own.reverse() }).then_with(|| ticker(a).cmp(&ticker(b)))
        });
        rows
    }

    fn save_order(&mut self, order: (Order, bool)) {
        self.portfolio.order = order;
        let name = ORDERS.iter().find(|o| o.0 == order.0).map_or("", |o| o.1);
        let way = if order.1 { 1.0 } else { -1.0 };
        self.store.write(store::HOLDINGS_SORT, &object! { "key" => name, "dir" => way });
        self.save_soon();
    }

    fn order_items(&self) -> Vec<Item> {
        let (chosen, is_up) = self.portfolio.order;
        let mut out = vec![Item::Heading("Order holdings by".to_string())];
        for (order, _, label) in ORDERS {
            if order == Order::Manual && self.portfolio.own_order.is_empty() {
                continue;
            }
            let is_on = order == chosen;
            let arrow = if !is_on || order == Order::Manual {
                ""
            } else if is_up {
                " ↑"
            } else {
                " ↓"
            };
            let next = if is_on { !is_up } else { matches!(order, Order::Symbol | Order::Manual) };
            let pick = item(format!("{label}{arrow}"), move |app| app.save_order((order, next)));
            out.push(pick.checked(is_on).into());
        }
        out
    }

    fn drag_holding(&mut self, symbol: &str, at: usize, d: tickr_ui::Drag, shown: &Rc<Vec<String>>) {
        let to = (at as f64 + (d.y / d.area.h).floor()).clamp(0.0, shown.len().saturating_sub(1) as f64) as usize;
        match d.phase {
            DragPhase::Move => self.portfolio.dragged = Some((symbol.to_string(), to)),
            DragPhase::End => {
                self.portfolio.dragged = None;
                if to != at {
                    let mut all = shown.to_vec();
                    let own = all.remove(at);
                    all.insert(to, own);
                    self.store.write(
                        store::HOLDINGS_ORDER,
                        &all.iter().map(|s| s.as_str().into()).collect::<Vec<Json>>().into(),
                    );
                    self.portfolio.own_order = all;
                    self.save_order((Order::Manual, true));
                    self.changed_settings();
                }
            }
            _ => {}
        }
    }

    fn change_view(&mut self, change: impl FnOnce(&mut PortfolioPanel)) {
        change(&mut self.portfolio);
        let own = &self.portfolio;
        let words = [
            (store::PORTFOLIO_RANGE, own.range.name()),
            (store::PORTFOLIO_CHART, if own.is_gain { "gain" } else { "value" }),
            (store::PORTFOLIO_BENCHMARK, own.benchmark.map_or("", |k| BENCHMARKS[k].0)),
            (store::GAIN_VIEW, GAIN_VIEWS.iter().find(|v| v.0 == own.gain_view).map_or("all", |v| v.1)),
        ];
        let period = object! { "from" => own.period[0].words.as_str(), "to" => own.period[1].words.as_str() };
        for (key, word) in words {
            self.store.write(key, &Json::from(word));
        }
        self.store.write(store::PORTFOLIO_PERIOD, &period);
        self.save_soon();
        self.follow_quotes();
        self.draw_history();
    }

    // What is shown

    fn current_statement(&self) -> Option<(Vec<String>, String, Statement)> {
        let own = &self.portfolio.counted;
        let zone = Zone::local();
        let all = periods(&own.trades, &zone);
        let chosen = &self.portfolio.statement_period;
        let period = if all.contains(chosen) { chosen.clone() } else { all.first()?.clone() };
        let found = statement(&own.trades, &own.ledger.sales, &period, &zone);
        Some((all, period, found))
    }

    fn save_statement(&mut self) {
        let Some((_, period, found)) = self.current_statement() else { return };
        let header = ["Date", "Symbol", "Side", "Quantity", "Price", "Amount", "Cost", "Gain", "Fee"];
        let zone = Zone::local();
        let line = |l: &crate::statement::Line| {
            let t = &l.trade;
            let of_sale = |of: fn(&tickr_shared::portfolio::Sale) -> f64| {
                l.sale.as_ref().map_or(String::new(), |s| fixed(of(s), 2))
            };
            vec![
                format_time(t.time, "yyyy-MM-dd", &zone),
                ticker_of(&t.symbol).to_string(),
                t.side.text().to_string(),
                number_text(t.qty),
                number_text(t.price),
                fixed(l.amount, 2),
                of_sale(|s| s.cost),
                of_sale(|s| s.gain),
                fixed(t.fee.unwrap_or(0.0), 2),
            ]
        };
        let rows: Vec<Vec<String>> = found.lines.iter().map(line).collect();
        let text = csv(&header.map(str::to_string), &rows);
        self.save_file(&format!("tickr-statement-{period}.csv"), text.into_bytes());
    }

    /// What the chosen figure of a holding is. None within when it isn't an amount, and none at all while it isn't known.
    fn gain_of(&self, r: &HoldingValue) -> Option<Option<f64>> {
        let own = &self.portfolio;
        match own.gain_view {
            GainView::All => Some(Some(r.gain)),
            GainView::Day => Some(Some(r.today)),
            GainView::Qty => Some(None),
            GainView::Week => {
                let symbol = &r.holding.symbol;
                let step = Grain::Hours.interval().ms();
                let open = week_open(now() - WEEK, step);
                let close = |grain| close_before(&own.closes.get(&(grain, symbol.clone()))?.bars, open - 1);
                own.closes.get(&(Grain::Hours, symbol.clone())).filter(|c| c.at > 0)?;
                let base = close(Grain::Hours).or_else(|| close(Grain::Days))?;
                Some(Some(change_since(own.counted.ledger.lots_of(symbol), r.price, open, base)))
            }
        }
    }

    pub fn section(&self, section: Section, title: String, count: usize, more: Vec<View>, body: Option<View>) -> View {
        let p = &self.palette;
        let is_folded = self.portfolio.folded[section as usize];
        let chevron = pic(if is_folded { icons::RIGHT } else { icons::FOLD }).height(12.0);
        let badge = (count > 0).then(|| text_badge(p, count.to_string()));
        let head = row().height(30.0).gap(6.0).pad_xy(4.0, 0.0).round(4.0).size(12.0).hover_back(p.hover);
        let head = head.child(chevron).child(text(title).bold().shrink()).maybe(badge).shrink();
        let head = head.press(act(move |app| app.fold_section(section, !is_folded)));
        let bar = row().height(34.0).pad_xy(6.0, 0.0).gap(2.0).back(p.panel).line_above(p.border);
        let bar = bar.child(head).child(row().grow()).children(more);
        let body = if is_folded { None } else { body };
        column().pads(34.0, 0.0, 0.0, 0.0).maybe(body).child(bar.place(Place::Sticky))
    }

    fn figures(&self, v: &tickr_shared::portfolio::Valuation) -> View {
        let p = &self.palette;
        let own = &self.portfolio.counted;
        let realised: f64 = own.ledger.sales.values().map(|s| s.gain).sum();
        let paid = fees(&own.trades);
        let before = v.value - v.today;
        let day = if before > 0.0 { percent(v.today / before * 100.0) } else { String::new() };
        let gained = |label, hint: &'static str, amount: f64, below: String| {
            stated(p, label, signed_money(amount), tone(p, amount), below).hint(hint).grow()
        };
        let worth = stated(p, "Value", money(v.value), None, String::new());
        let paid = if paid > 0.0 { format!("fees {}", money(paid)) } else { String::new() };
        let realised_view = stated(p, "Realised", signed_money(realised), tone(p, realised), String::new());
        let paid = (!paid.is_empty()).then(|| text(paid).size(11.0).color(p.muted));
        const HELD: &str = "On what you still hold: its value against what you paid";
        const DAY_HINT: &str = "Your holdings’ change over the latest session, or the last 24 hours for crypto";
        let pair = || row().gap(12.0).across(tickr_ui::Across::Start);
        column()
            .gap(10.0)
            .pad_xy(12.0, 10.0)
            .line_below(p.border)
            .child(pair().child(worth.hint("What your holdings are worth now").grow()).child(gained(
                "Open gain",
                HELD,
                v.gain,
                percent(v.gain_percent),
            )))
            .child(
                pair()
                    .child(
                        realised_view.maybe(paid).hint("Gains and losses locked in by your sales, before fees").grow(),
                    )
                    .child(gained("Day", DAY_HINT, v.today, day)),
            )
    }

    pub fn history_view(&self, is_full: bool) -> View {
        let p = &self.palette;
        let own = &self.portfolio;
        let small =
            |names: &[&'static str], chosen: usize, on: fn(&mut App, usize)| tabs(p, names, chosen, on).size(11.0);
        let ranges = small(
            &RANGES.map(|(_, name)| name),
            RANGES.iter().position(|(r, _)| *r == own.range).unwrap_or(0),
            |app, k| app.change_view(|own| own.range = RANGES[k].0),
        );
        let kinds =
            small(&["Value", "Gain"], usize::from(own.is_gain), |app, k| app.change_view(|own| own.is_gain = k == 1));
        let expand: Act = if is_full { act(App::close_dialog) } else { act(|app| app.open(FullHistory)) };
        let hint = if is_full { "Leave full screen (Esc)" } else { "Full screen (Esc to leave)" };
        let expand = small_icon(p, if is_full { SHRINK } else { EXPAND }, hint, expand);
        let versus = small(&["vs Nasdaq 100", "vs S&P 500"], own.benchmark.unwrap_or(usize::MAX), |app, k| {
            app.change_view(|own| own.benchmark = if own.benchmark == Some(k) { None } else { Some(k) });
        });
        let versus = versus.hint("What the same money would be worth in it, bought and sold on the days you traded");
        let bar = row().wraps().gaps(6.0, 2.0).child(ranges).child(row().child(kinds).child(expand)).child(versus);
        let day = |k: usize, label: &'static str, id: &str| {
            let field = date_field(p, id, &own.period[k], false, 28.0, move |app, change| {
                app.change_view(|own| change(&mut own.period[k]));
            });
            column().gap(2.0).grow().child(text(label).size(11.0).color(p.muted)).child(field)
        };
        let period = (own.range == Range::Custom).then(|| {
            let both = row().gap(8.0).pads(8.0, 0.0, 0.0, 0.0);
            both.child(day(0, "From", "portfolio:from")).child(day(1, "To", "portfolio:to"))
        });
        let loading = own.is_loading.then(|| {
            row()
                .over()
                .centered()
                .back(p.back.faded(0.55))
                .lets_through()
                .child(text("Loading prices…").size(12.0).color(p.muted))
        });
        let plot =
            column().child(if is_full { own.chart.picture(p).grow() } else { own.chart.picture(p).height(150.0) });
        let plot = if is_full { plot.grow() } else { plot }.maybe(loading);
        let readout = column().pads(6.0, 0.0, 2.0, 0.0).child(own.chart.readout(p, if is_full { 14.0 } else { 13.0 }));
        column().child(bar).maybe(period).child(readout).child(plot).child(own.chart.legend(p))
    }

    fn holdings_view(&self, rows: &[HoldingValue]) -> View {
        let p = &self.palette;
        let own = &self.portfolio;
        let working = own.form.target.clone().unwrap_or_else(|| self.active().settings.symbol.clone());
        let shown: Rc<Vec<String>> = Rc::new(rows.iter().map(|r| r.holding.symbol.clone()).collect());
        let line = |(k, r): (usize, &HoldingValue)| {
            let h = &r.holding;
            let below = format!("{} @ {} · {}%", quantity(h.qty), price_text(h.cost), fixed(r.share, 1));
            let (words, color) = match self.gain_of(r) {
                None => ("—".to_string(), None),
                Some(None) => (format!("{} × {}", quantity(h.qty), price_text(r.price)), None),
                Some(Some(gain)) => {
                    let before = r.value - gain;
                    let share = percent(if before > 0.0 { gain / before * 100.0 } else { 0.0 });
                    (format!("{} · {share}", signed_money(gain)), tone(p, gain))
                }
            };
            let right = column()
                .across(tickr_ui::Across::End)
                .child(text(money(r.value)).size(12.0))
                .child(text(words).size(11.0).color(color.unwrap_or(p.text)));
            let name = text(ticker_of(&h.symbol).to_string()).bold();
            let is_target = own.dragged.as_ref().is_some_and(|(_, to)| *to == k);
            let is_dragged = own.dragged.as_ref().is_some_and(|(symbol, _)| *symbol == h.symbol);
            let (picked, opened, dragged) = (h.symbol.clone(), h.symbol.clone(), h.symbol.clone());
            let shown = shown.clone();
            two_lines(p, name, text(below), Some(right))
                .when(h.symbol == working, |n| n.back(p.active))
                .when(is_target, |n| n.ring(p.accent))
                .when(is_dragged, |n| n.back(p.accent.faded(0.14)))
                .press(act(move |app| app.pick_holding(&picked)))
                .double(act(move |app| {
                    app.cancel_timer("holding");
                    app.select_symbol(&opened);
                }))
                .drag(move |d| {
                    let (symbol, shown) = (dragged.clone(), shown.clone());
                    Some(act(move |app| app.drag_holding(&symbol, k, d, &shown)))
                })
        };
        let none =
            rows.is_empty().then(|| nothing(p, "Nothing yet. Enter a purchase below, with the day you made it."));
        column().pads(0.0, 0.0, 6.0, 0.0).figures().maybe(none).children(rows.iter().enumerate().map(line))
    }

    fn holdings_section(&self, rows: Vec<HoldingValue>) -> View {
        let p = &self.palette;
        let own = &self.portfolio;
        let view = GAIN_VIEWS.iter().position(|v| v.0 == own.gain_view).unwrap_or(0);
        let known: Vec<f64> = rows.iter().filter_map(|r| self.gain_of(r).flatten()).collect();
        let total: f64 = known.iter().sum();
        let mut more = Vec::new();
        if !rows.is_empty() {
            let sum = (!known.is_empty())
                .then(|| text(signed_money(total)).bold().figures().color(tone(p, total).unwrap_or(p.text)));
            let next = act(move |app| app.change_view(|own| own.gain_view = GAIN_VIEWS[(view + 1) % 4].0));
            let own = row().height(26.0).pad_xy(8.0, 0.0).gap(6.0).round(6.0).size(12.0).hover_back(p.hover);
            let own = own.maybe(sum).child(text(GAIN_VIEWS[view].2)).child(pic(SWAP).height(12.0));
            more.push(own.hint(format!("{}. Click for the next view.", GAIN_VIEWS[view].3)).press(next));
        }
        if rows.len() > 1 {
            let (order, is_up) = own.order;
            let label = ORDERS.iter().find(|o| o.0 == order).map_or("", |o| o.2);
            let (words, hint) = if order == Order::Manual {
                (label.to_string(), "Holdings in the order you dragged them into".to_string())
            } else {
                let first = if is_up { "lowest" } else { "highest" };
                let by = label.to_lowercase();
                (
                    format!("{label} {}", if is_up { "↑" } else { "↓" }),
                    format!("Holdings ordered by {by}, {first} first. Drag one to order them yourself."),
                )
            };
            let own = row().height(26.0).pad_xy(8.0, 0.0).round(6.0).size(12.0).hover_back(p.hover);
            more.push(own.child(text(words)).hint(hint).press_at(|area| {
                let (x, y) = below(area);
                act(move |app| app.open_menu(x, y, app.order_items()))
            }));
        }
        more.push(small_icon(p, icons::BELL, "Alert on the portfolio…", act(App::edit_portfolio_alert)));
        let body = self.holdings_view(&rows);
        self.section(Section::Holdings, "Holdings".to_string(), rows.len(), more, Some(body))
    }

    /// Opens a trade to change it.
    fn open_trade(&mut self, id: &str) {
        let Some(trade) = self.books.trades.trades().into_iter().find(|t| t.id == id) else { return };
        self.edit_trade(Some(trade.symbol.clone()), Some(trade));
        self.bring_section(Section::Form, FORM_AT);
    }

    fn trade_row(&self, t: &Trade, below: String, amount: f64, gain: Option<f64>, hint: Option<String>) -> View {
        let p = &self.palette;
        let is_buy = t.side == Side::Buy;
        let side = text(if is_buy { "Bought" } else { "Sold" }).size(11.0).bold();
        let name = text(ticker_of(&t.symbol).to_string()).bold();
        let name = row().gap(6.0).child(name).child(side.color(p.change(if is_buy { 1.0 } else { -1.0 })));
        let gain = gain.map(|v| text(signed_money(v)).size(11.0).color(tone(p, v).unwrap_or(p.text)));
        let right = column().across(tickr_ui::Across::End).child(text(money(amount)).size(12.0)).maybe(gain);
        let is_open = self.portfolio.form.editing.as_ref().is_some_and(|own| own.id == t.id);
        let id = t.id.clone();
        let own = two_lines(p, name, text(below), Some(right)).when(is_open, |n| n.back(p.active));
        let own = own.press(act(move |app| app.open_trade(&id)));
        own.when(hint.is_some(), |n| n.hint(hint.unwrap_or_default()))
    }

    fn trades_section(&self) -> View {
        let p = &self.palette;
        let own = &self.portfolio;
        let is_shown = |t: &&Trade| own.only.as_ref().is_none_or(|only| t.symbol == *only);
        let mut shown: Vec<&Trade> = own.counted.trades.iter().filter(is_shown).collect();
        shown.sort_by_key(|t| -t.time);
        let count = shown.len();
        let title = own.only.as_ref().map_or("Trades".to_string(), |s| format!("{} trades", ticker_of(s)));
        let every = own.only.as_ref().map(|_| small_button(p, "All trades", act(|app| app.portfolio.only = None)));
        let names = if self.shown_portfolio().is_some() { Vec::new() } else { self.portfolios() };
        let is_folded = own.folded[Section::Trades as usize];
        let body = (!is_folded).then(|| {
            let mut all = column().pads(0.0, 0.0, 6.0, 0.0).figures();
            let mut day = String::new();
            for t in shown {
                let heading = day_words(t.time);
                if heading != day {
                    let own = text(heading.clone()).size(11.0).bold().color(p.muted);
                    all = all.child(row().pads(10.0, 12.0, 2.0, 12.0).child(own));
                    day = heading;
                }
                let fee = t.fee.map_or(String::new(), |fee| format!(" · fee {}", money(fee)));
                let home = self.home_of(t);
                let place = names.iter().find(|p| p.id == home).map_or(String::new(), |p| format!(" · {}", p.name));
                let below = format!("{} × {}{fee}{place}", quantity(t.qty), price_text(t.price));
                let amount = t.qty * t.price + t.side.sign() * t.fee.unwrap_or(0.0);
                let gain = (t.side == Side::Sell).then(|| own.counted.ledger.sales.get(&t.id).map_or(0.0, |s| s.gain));
                all = all.child(self.trade_row(t, below, amount, gain, None));
            }
            const NONE: &str = "Every purchase and sale you enter, with its date. Press one to change it.";
            if count == 0 { all.child(nothing(p, NONE)) } else { all }
        });
        self.section(Section::Trades, title, count, every.into_iter().collect(), body).id(TRADES_AT)
    }

    fn statement_section(&self) -> Option<View> {
        let p = &self.palette;
        if self.portfolio.counted.trades.is_empty() {
            return None;
        }
        if self.portfolio.folded[Section::Statement as usize] {
            return Some(self.section(Section::Statement, "Statement".to_string(), 0, Vec::new(), None));
        }
        let (all, period, found) = self.current_statement()?;
        let options = all.into_iter().map(|own| (own.clone(), period_words(&own))).collect();
        let choose = select(p, "portfolio:statement", options, &period, |app, period: String| {
            app.write_word(store::STATEMENT, &period);
            app.portfolio.statement_period = period;
        });
        let save = small_button(p, "CSV", act(App::save_statement));
        let sum = |label, amount: f64| stated(p, label, signed_money(amount), tone(p, amount), String::new()).grow();
        let zone = Zone::local();
        let line = |l: &crate::statement::Line| {
            let t = &l.trade;
            let fee = t.fee.map_or(String::new(), |fee| format!(" · fee {}", money(fee)));
            let day = format_time(t.time, "MMM d", &zone);
            let below = format!("{day} · {} × {}{fee}", quantity(t.qty), price_text(t.price));
            let cost = l.sale.as_ref().map(|s| format!("Cost {}", money(s.cost)));
            self.trade_row(t, below, l.amount, l.sale.as_ref().map(|s| s.gain), cost)
        };
        let sums = row()
            .gap(12.0)
            .pad_xy(12.0, 10.0)
            .line_below(p.border)
            .child(sum("Realised", found.realised))
            .child(stated(p, "Fees", money(found.fees), None, String::new()).grow())
            .child(sum("Net", found.net));
        let note = text("Dividends and interest aren’t included.").size(11.0).color(p.muted);
        let body = column()
            .figures()
            .child(sums)
            .children(found.lines.iter().map(line))
            .child(row().pad_xy(12.0, 8.0).child(note));
        let more = vec![choose.height(24.0).size(11.0), save];
        Some(self.section(Section::Statement, "Statement".to_string(), 0, more, Some(body)))
    }

    /// Says so when more was sold than was held.
    fn short_note(&self) -> Option<View> {
        let p = &self.palette;
        let own = &self.portfolio.counted;
        let sale = own.shares.iter().find(|t| Some(&t.id) == own.ledger.short.first())?;
        let home = self.home_of(sale);
        let name = self.portfolios().into_iter().find(|p| p.id == home)?.name;
        let words = format!(
            "{name} held less than the {} {} sold on {}, so only what it held counts in the gains. Press to change it.",
            quantity(sale.qty),
            ticker_of(&sale.symbol),
            day_words(sale.time)
        );
        let id = sale.id.clone();
        let own = row().pad_xy(12.0, 8.0).line_below(p.border).hover_back(p.hover);
        let words = text(words).flows().size(12.0).color(p.down_text).shrink();
        Some(own.child(words).press(act(move |app| app.open_trade(&id))))
    }

    pub fn portfolio_view(&self) -> View {
        let p = &self.palette;
        let own = &self.portfolio.counted;
        let v = valuate(&own.ledger, |s| self.portfolio_quote(s), now());
        let has_trades = !own.trades.is_empty();
        let figures = has_trades.then(|| self.figures(&v));
        let name = self.shown_portfolio().map_or("All portfolios".to_string(), |own| own.name);
        let choose = row().height(28.0).pad_xy(6.0, 0.0).gap(4.0).round(6.0).hover_back(p.hover);
        let choose = choose.child(text(name).bold().shrink()).child(pic(icons::FOLD).height(14.0));
        let choose = choose.hint("Portfolios").press_at(|area| {
            let (x, y) = below(area);
            act(move |app| app.open_menu(x, y, app.portfolio_items()))
        });
        let chart = has_trades.then(|| {
            let is_full = self.is_open::<FullHistory>();
            let own = column().pads(8.0, 12.0, 4.0, 12.0).line_below(p.border);
            // There is one chart, and it is in the window over this one now.
            if is_full { own.height(150.0) } else { own.child(self.history_view(false)) }
        });
        let rows = self.ordered_holdings(v.rows);
        let all = column()
            .id(TOP_AT)
            .child(row().pads(4.0, 12.0, 0.0, 6.0).child(choose))
            .maybe(figures)
            .maybe(self.short_note())
            .maybe(chart)
            .child(self.holdings_section(rows))
            .child(self.form_section())
            .child(self.trades_section())
            .maybe(self.statement_section());
        scroll(PANEL, all).grow().shrink()
    }
}

/// The history over the whole window.
struct FullHistory;

impl crate::app::Dialog for FullHistory {
    fn view(&self, app: &App) -> View {
        let own = column().over().back(app.palette.back).pad_xy(16.0, 12.0);
        own.child(app.history_view(true).grow())
    }

    fn place(&self) -> Option<Place> {
        Some(Place::Inset([Some(0.0); 4]))
    }
}

const EXPAND: &str = r#"<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />"#;
const SHRINK: &str = r#"<path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5" />"#;
const SWAP: &str = r#"<path d="M2.5 5.5h10M10 3l2.5 2.5L10 8M13.5 10.5h-10M6 8l-2.5 2.5L6 13" />"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_history_is_the_same_after_being_kept() {
        let flow = Flow { symbol: "NASDAQ:AAPL".into(), side: Side::Sell, amount: 12.5 };
        let point = |time, benchmark, flows| HistoryPoint { time, value: 10.0, invested: 8.5, benchmark, flows };
        let all = vec![point(DAY, None, vec![flow]), point(2 * DAY, Some(9.0), Vec::new())];
        let text = points_json(&all).to_string();
        assert_eq!(read_points(&Json::parse(&text).expect("JSON")), Some(all));
    }

    #[test]
    fn a_week_begins_at_the_first_whole_bar_in_it() {
        const HOUR: Time = 3_600_000;
        assert_eq!((week_open(10 * HOUR, HOUR), week_open(10 * HOUR + 1, HOUR)), (10 * HOUR, 11 * HOUR));
        assert_eq!((period_words("2026-03"), period_words("2026")), ("Mar 2026".into(), "2026".into()));
    }
}
