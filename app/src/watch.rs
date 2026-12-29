//! The watchlists: symbols with their prices, in lists that can be sorted, moved about and flagged.

use crate::act::act;
use crate::app::App;
use crate::menu::{Item, item, sub};
use crate::panels::Tab;
use crate::portfolio::{FORM_AT, TOP_AT, TRADES_AT};
use crate::settings::Watchlist;
use crate::store::{FLAGS, Store, WATCHLIST_FUNDAMENTALS, WATCHLIST_PRICES, WATCHLIST_SORT};
use crate::widgets::{View, icons, pic, small_icon};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant};
use tickr_base::color::Color;
use tickr_base::json::Json;
use tickr_base::number::{fixed, format_price, price_precision};
use tickr_base::object;
use tickr_chart::drawing::new_id;
use tickr_feed::time::now;
use tickr_market::hours::is_us_stock_holiday;
use tickr_market::indices::{Kind, index_info};
use tickr_market::phase::{Extended, Ticker};
use tickr_market::symbol::{Market, Symbol, is_perpetual, pair_of, ticker_of};
use tickr_ui::{Across, Drag, DragPhase, Place, column, row, scroll, text};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Column {
    Price,
    Change,
    ChangePercent,
    Volume,
    Extended,
    Cap,
    Earnings,
    Yield,
}

struct ColumnInfo {
    column: Column,
    name: &'static str,
    label: &'static str,
    width: f64,
    title: &'static str,
    long: &'static str,
}

const fn col(
    column: Column,
    name: &'static str,
    label: &'static str,
    width: f64,
    title: &'static str,
    long: &'static str,
) -> ColumnInfo {
    ColumnInfo { column, name, label, width, title, long }
}

const COLUMNS: [ColumnInfo; 8] = [
    col(Column::Price, "price", "Last", 74.0, "Last price", "Last price"),
    col(Column::Change, "change", "Chg", 56.0, "Change", "Change"),
    col(Column::ChangePercent, "changePct", "Chg%", 56.0, "Change %", "Change %"),
    col(Column::Volume, "volume", "Vol", 52.0, "Volume today, or over 24 hours for crypto", "Volume"),
    col(Column::Extended, "extended", "Ext%", 54.0, "Extended hours change %", "Extended hours %"),
    col(Column::Cap, "cap", "Mkt cap", 56.0, "Market cap at the last price, from SEC filings", "Market cap"),
    col(Column::Earnings, "pe", "P/E", 42.0, "Price over trailing twelve months’ earnings per share", "P/E"),
    col(
        Column::Yield,
        "yield",
        "Div %",
        44.0,
        "Dividends of the last twelve months over the last price",
        "Dividend yield",
    ),
];

impl Column {
    fn info(self) -> &'static ColumnInfo {
        &COLUMNS[self as usize]
    }

    fn is_signed(self) -> bool {
        matches!(self, Column::Change | Column::ChangePercent | Column::Extended)
    }

    fn is_fundamental(self) -> bool {
        matches!(self, Column::Cap | Column::Earnings | Column::Yield)
    }
}

/// What rows are sorted by, None for their names, and whether from the least.
type Sort = (Option<Column>, bool);

/// What a company's filings come to per share.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Summary {
    shares: f64,
    eps: f64,
    dividend: f64,
}

const FLAG_NAMES: [(&str, u32); 7] = [
    ("Red", 0xef4f5f),
    ("Orange", 0xe8833a),
    ("Yellow", 0xe0b12a),
    ("Green", 0x26b67f),
    ("Cyan", 0x2fb3c9),
    ("Blue", 0x2f80ed),
    ("Purple", 0xa26bf2),
];
pub const FLAGGED: &str = "flagged";
const FLAG: &str = r#"<path d="M4 14V2.5M4 3h7.5l-1.8 3 1.8 3H4" />"#;
const FULL_FLAG: &str = r#"<path d="M4 3h7.5l-1.8 3 1.8 3H4z" class="fill" /><path d="M4 14V2.5" />"#;
const ROW: f64 = 32.0;
const HEAD: f64 = 30.0;
/// For how many seconds a price that moved is lit up.
const FLASH: f64 = 0.7;

/// Where something that is dragged would go: into a list, and before which row of it.
#[derive(Clone, Debug, PartialEq)]
struct Target {
    list: String,
    /// None for the whole list.
    at: Option<usize>,
}

/// What is dragged over the lists: a symbol out of one, or a list.
#[derive(Clone, Debug, PartialEq)]
struct Dragged {
    symbol: Option<String>,
    list: String,
    target: Option<Target>,
}

#[derive(Default)]
pub struct Watch {
    sort: Option<Sort>,
    pub flags: BTreeMap<String, usize>,
    last_flag: usize,
    is_flagged_folded: bool,
    summaries: HashMap<String, Summary>,
    asked: HashSet<String>,
    /// Prices from before the app was closed, by symbol.
    saved: HashMap<String, Ticker>,
    /// When a price last moved, and which way.
    flashes: HashMap<String, (Instant, bool)>,
    dragged: Option<Dragged>,
}

pub fn dollars(v: f64) -> String {
    if !v.is_finite() {
        return "—".to_string();
    }
    let (n, unit) = match v.abs() {
        a if a >= 1e12 => (v / 1e12, "T"),
        a if a >= 1e9 => (v / 1e9, "B"),
        a if a >= 1e6 => (v / 1e6, "M"),
        a if a >= 1e3 => (v / 1e3, "K"),
        _ => (v, ""),
    };
    let digits = match n.abs() {
        a if a >= 100.0 => 0,
        a if a >= 10.0 => 1,
        _ => 2,
    };
    format!("${}{unit}", fixed(n, digits))
}

fn read_ticker(symbol: &str, v: &Json) -> Option<Ticker> {
    let number = |key: &str| v.get(key).number();
    Some(Ticker {
        symbol: symbol.to_string(),
        price: number("price")?,
        change: number("change").unwrap_or(f64::NAN),
        change_percent: number("changePct").unwrap_or(f64::NAN),
        volume: number("volume"),
        regular_close: number("regularClose"),
        time: None,
        extended: None,
        delayed: false,
    })
}

fn read_summary(v: &Json) -> Summary {
    let number = |key: &str| v.get(key).number().unwrap_or(f64::NAN);
    Summary { shares: number("shares"), eps: number("eps"), dividend: number("dividendPerShare") }
}

fn sort_name(sort: Sort) -> &'static str {
    sort.0.map_or("symbol", |c| c.info().name)
}

impl Watch {
    pub fn load(store: &Store) -> Watch {
        let sort = store.read(WATCHLIST_SORT);
        let key = sort.get("key").text().unwrap_or("");
        let by =
            if key == "symbol" { Some(None) } else { COLUMNS.iter().find(|c| c.name == key).map(|c| Some(c.column)) };
        let prices = store.read(WATCHLIST_PRICES);
        let prices = prices.entries().iter().filter_map(|(s, v)| Some((s.clone(), read_ticker(s, v)?)));
        let summaries = store.read(WATCHLIST_FUNDAMENTALS);
        Watch {
            sort: by.map(|by| (by, sort.get("dir").number() == Some(1.0))),
            saved: prices.collect(),
            summaries: summaries.entries().iter().map(|(s, v)| (s.clone(), read_summary(v))).collect(),
            ..Watch::default()
        }
        .with_flags(store)
    }

    pub fn with_flags(mut self, store: &Store) -> Watch {
        let flags = store.read(FLAGS);
        let read = |(s, v): &(String, Json)| Some((s.clone(), v.number()? as usize)).filter(|(_, k)| *k < 7);
        self.flags = flags.entries().iter().filter_map(read).collect();
        self
    }

    fn value(&self, column: Column, t: &Ticker) -> f64 {
        let summary = self.summaries.get(&t.symbol).copied().unwrap_or(Summary {
            shares: f64::NAN,
            eps: f64::NAN,
            dividend: f64::NAN,
        });
        match column {
            Column::Price => t.price,
            Column::Change => t.change,
            Column::ChangePercent => t.change_percent,
            Column::Volume => t.volume.unwrap_or(f64::NAN),
            Column::Extended => match (t.extended, t.regular_close) {
                (None, _) => f64::NAN,
                (Some(Extended::Post | Extended::Overnight), Some(close)) => (t.price / close - 1.0) * 100.0,
                _ => t.change_percent,
            },
            Column::Cap => t.price * summary.shares,
            Column::Earnings if summary.eps > 0.0 => t.price / summary.eps,
            Column::Yield if summary.dividend > 0.0 => summary.dividend / t.price * 100.0,
            Column::Earnings | Column::Yield => f64::NAN,
        }
    }
}

fn cell_text(column: Column, v: f64, price: f64) -> String {
    if !v.is_finite() {
        return "—".to_string();
    }
    let sign = if column.is_signed() && v >= 0.0 { "+" } else { "" };
    match column {
        Column::Price => format_price(v, price_precision(v)),
        Column::Change => format!("{sign}{}", format_price(v, price_precision(price))),
        Column::Cap => dollars(v),
        Column::Volume => dollars(v)[1..].to_string(),
        Column::Earnings => fixed(v, 1),
        _ => format!("{sign}{}%", fixed(v, 2)),
    }
}

fn dot_color(extended: Extended) -> Color {
    Color::rgb(match extended {
        Extended::Pre => 0xe0a030,
        Extended::Post => 0x2962ff,
        Extended::Overnight => 0x7e57c2,
    })
}

/// Which of the places dragged things may go to have to be known.
pub fn section_name(list: &str) -> String {
    format!("watch:{list}")
}

impl App {
    /// The names of what something has to know the place of.
    pub fn wanted_spots(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        if self.is_tab_open(Tab::Watch) {
            out.extend(self.settings.watchlists.iter().map(|l| section_name(&l.id)));
            out.push(section_name(FLAGGED));
        } else if self.is_tab_open(Tab::Trade) {
            out.extend([crate::ladder::ROWS, TOP_AT, FORM_AT, TRADES_AT].map(str::to_string));
        }
        if self.is_open::<crate::seasonals::Seasonals>() {
            out.push(crate::seasonals::CHART.to_string());
        }
        out
    }

    /// Which rows of something that scrolls are in sight or nearly so, judged by where it was last.
    pub fn rows_in_sight(&self, name: &str, head: f64, row: f64, count: usize) -> (usize, usize) {
        const SPARE: f64 = 12.0;
        let Some(area) = self.spots.get(name) else { return (0, count.min(60)) };
        let above = (-area.y - head) / row - SPARE;
        let below = (self.size.1 - area.y - head) / row + SPARE;
        let from = (above.max(0.0) as usize).min(count);
        (from, (below.max(0.0) as usize).clamp(from, count))
    }

    /// The last price of a symbol, maybe from before the app was opened.
    pub fn ticker(&self, symbol: &str) -> Option<&Ticker> {
        self.panels.quote(symbol).or_else(|| self.watch.saved.get(symbol))
    }

    fn list_name(&self, id: &str) -> String {
        self.settings.watchlists.iter().find(|l| l.id == id).map_or("Flagged".to_string(), |l| l.name.clone())
    }

    pub fn list_symbols(&self, id: &str) -> Vec<String> {
        if id == FLAGGED {
            let mut all: Vec<(&String, usize)> = self.watch.flags.iter().map(|(s, k)| (s, *k)).collect();
            all.sort_by_key(|(_, k)| *k);
            return all.into_iter().map(|(s, _)| s.clone()).collect();
        }
        self.settings.watchlists.iter().find(|l| l.id == id).map(|l| l.symbols.clone()).unwrap_or_default()
    }

    fn ordered(&self, id: &str) -> Vec<String> {
        let mut symbols = self.list_symbols(id);
        let Some((by, is_up)) = self.watch.sort else { return symbols };
        let way = |o: std::cmp::Ordering| if is_up { o } else { o.reverse() };
        match by {
            None => symbols.sort_by(|a, b| way(ticker_of(a).cmp(&ticker_of(b)))),
            Some(column) => {
                let value = |s: &String| self.ticker(s).map_or(f64::NAN, |t| self.watch.value(column, t));
                symbols.sort_by(|a, b| {
                    let (a, b) = (value(a), value(b));
                    a.is_nan()
                        .cmp(&b.is_nan())
                        .then_with(|| way(a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal)))
                });
            }
        }
        symbols
    }

    /// The lists were changed in some way that is to be remembered.
    fn lists_changed(&mut self) {
        self.persist();
        self.follow_quotes();
        self.follow_lists();
        self.load_summaries();
    }

    fn change_list(&mut self, id: &str, change: impl FnOnce(&mut Watchlist)) {
        if let Some(own) = self.settings.watchlists.iter_mut().find(|l| l.id == id) {
            change(own);
            self.lists_changed();
        }
    }

    pub fn watch_symbol(&mut self, id: &str, symbol: &str) {
        if id == FLAGGED {
            self.set_flag(symbol, Some(self.watch.last_flag));
            return;
        }
        let symbol = symbol.to_string();
        self.change_list(id, |l| {
            if !l.symbols.contains(&symbol) {
                l.symbols.push(symbol);
                l.is_folded = false;
            }
        });
    }

    fn unwatch_symbol(&mut self, id: &str, symbol: &str) {
        let (own, ticker) = (symbol.to_string(), ticker_of(symbol).to_string());
        if id == FLAGGED {
            let Some(color) = self.watch.flags.get(symbol).copied() else { return };
            self.set_flag(symbol, None);
            let title = format!("Removed the flag from {ticker}");
            self.undo_toast(&title, move |app| app.set_flag(&own, Some(color)));
            return;
        }
        let Some(at) = self.list_symbols(id).iter().position(|s| s == symbol) else { return };
        self.change_list(id, |l| {
            l.symbols.remove(at);
        });
        let (list, title) = (id.to_string(), format!("Removed {ticker} from {}", self.list_name(id)));
        self.undo_toast(&title, move |app| {
            app.change_list(&list, |l| {
                if !l.symbols.contains(&own) {
                    l.symbols.insert(at.min(l.symbols.len()), own.clone());
                }
            });
        });
    }

    pub fn set_flag(&mut self, symbol: &str, color: Option<usize>) {
        match color {
            Some(color) => {
                self.watch.flags.insert(symbol.to_string(), color);
                self.watch.last_flag = color;
            }
            None => {
                self.watch.flags.remove(symbol);
            }
        }
        self.flags_changed();
    }

    fn flags_changed(&mut self) {
        let all = self.watch.flags.iter().map(|(s, k)| (s.clone(), (*k as f64).into())).collect();
        self.store.write(FLAGS, &Json::Object(all));
        self.changed_settings();
        self.follow_quotes();
    }

    /// Makes a list, maybe with a symbol in it, which it may be taken from another for.
    fn new_list(&mut self, symbol: Option<String>, from: Option<String>) {
        let title =
            symbol.as_ref().map_or("New watchlist".to_string(), |s| format!("New watchlist with {}", ticker_of(s)));
        self.ask_words(&title, "", "Create", move |app, name| {
            if let (Some(symbol), Some(from)) = (&symbol, &from) {
                app.change_list(from, |l| l.symbols.retain(|s| s != symbol));
            }
            let id = new_id();
            let symbols = symbol.iter().cloned().collect();
            let list = Watchlist { id: id.clone(), name: name.to_string(), symbols, is_folded: false };
            app.settings.watchlists.push(list);
            app.settings.active_list = id;
            app.lists_changed();
            app.wants.push(crate::app::Want::ScrollTo("watch", f64::MAX));
        });
    }

    fn move_list(&mut self, id: &str, by: isize) {
        let all = &mut self.settings.watchlists;
        let Some(at) = all.iter().position(|l| l.id == id) else { return };
        if let Some(to) = at.checked_add_signed(by).filter(|to| *to < all.len()) {
            all.swap(at, to);
            self.lists_changed();
        }
    }

    fn delete_list(&mut self, id: &str) {
        let all = &mut self.settings.watchlists;
        let Some(at) = all.iter().position(|l| l.id == id).filter(|_| all.len() > 1) else { return };
        let removed = all.remove(at);
        if self.settings.active_list == id {
            self.settings.active_list = all[at.min(all.len() - 1)].id.clone();
        }
        self.lists_changed();
        self.undo_toast(&format!("Deleted watchlist {}", removed.name), move |app| {
            let all = &mut app.settings.watchlists;
            if !all.iter().any(|l| l.id == removed.id) {
                all.insert(at.min(all.len()), removed.clone());
                app.lists_changed();
            }
        });
    }

    /// Puts a symbol in another list, or elsewhere in its own.
    fn transfer(&mut self, symbol: &str, from: &str, to: &str, is_copy: bool, at: Option<usize>) {
        if to == FLAGGED {
            let color = self.watch.flags.get(symbol).copied().unwrap_or(self.watch.last_flag);
            self.set_flag(symbol, Some(color));
            return;
        }
        let all = &mut self.settings.watchlists;
        if from != to
            && !is_copy
            && let Some(own) = all.iter_mut().find(|l| l.id == from)
        {
            own.symbols.retain(|s| s != symbol);
        }
        let Some(own) = all.iter_mut().find(|l| l.id == to) else { return };
        let mut at = at.unwrap_or(own.symbols.len());
        if let Some(was) = own.symbols.iter().position(|s| s == symbol) {
            own.symbols.remove(was);
            at -= usize::from(was < at);
        }
        own.symbols.insert(at.min(own.symbols.len()), symbol.to_string());
        own.is_folded = false;
        self.settings.active_list = to.to_string();
        self.lists_changed();
    }

    fn set_sort(&mut self, sort: Option<Sort>) {
        self.watch.sort = sort;
        let saved = sort.map(|s| object! { "key" => sort_name(s), "dir" => if s.1 { 1.0 } else { -1.0 } });
        self.store.write(WATCHLIST_SORT, &saved.unwrap_or_default());
        self.save_soon();
    }

    /// Sorts by a column, then the other way, then not at all.
    fn next_sort(&mut self, by: Option<Column>) {
        let first = by.is_none();
        self.set_sort(match self.watch.sort {
            Some((own, is_up)) if own == by => (is_up == first).then_some((by, !first)),
            _ => Some((by, first)),
        });
    }

    fn chosen_columns(&self) -> Vec<Column> {
        let is_chosen =
            |c: &&ColumnInfo| c.column == Column::Price || self.settings.columns.iter().any(|name| name == c.name);
        COLUMNS.iter().filter(is_chosen).map(|c| c.column).collect()
    }

    /// Those there is room for.
    fn shown_columns(&self) -> Vec<Column> {
        let mut out = self.chosen_columns();
        let width = self.sidebar_width();
        let needed = |out: &Vec<Column>| {
            let symbol = if out.contains(&Column::Change) { 78.0 } else { 48.0 };
            out.iter().map(|c| c.info().width + 6.0).sum::<f64>() + 20.0 + symbol + 6.0 + 16.0
        };
        while out.len() > 2 && needed(&out) > width {
            let at = out.iter().position(|c| *c == Column::Change).unwrap_or(out.len() - 1);
            out.remove(at);
        }
        out
    }

    fn toggle_column(&mut self, name: &'static str) {
        let all = &mut self.settings.columns;
        if all.iter().any(|c| c == name) {
            all.retain(|c| c != name);
        } else {
            all.push(name.to_string());
        }
        let chosen = self.chosen_columns();
        if self.watch.sort.is_some_and(|(by, _)| by.is_some_and(|c| !chosen.contains(&c))) {
            self.set_sort(None);
        }
        self.persist();
        self.load_summaries();
    }

    /// Fetches what companies filed, once a column shows it.
    pub fn load_summaries(&mut self) {
        if !self.chosen_columns().iter().any(|c| c.is_fundamental()) {
            return;
        }
        let is_new = |s: &&String| Symbol::read(s).market == Market::Us && !self.watch.asked.contains(*s);
        let all = self.settings.watchlists.iter().flat_map(|l| &l.symbols);
        let wanted: HashSet<String> = all.filter(is_new).cloned().collect();
        if wanted.is_empty() {
            return;
        }
        self.watch.asked.extend(wanted.iter().cloned());
        let markets = self.markets.clone();
        let wanted: Vec<String> = wanted.into_iter().collect();
        self.mail.ask(
            move || (markets.summaries(&wanted), wanted),
            |app, (found, wanted)| {
                let Ok(found) = found else {
                    wanted.iter().for_each(|s| _ = app.watch.asked.remove(s));
                    return;
                };
                let mut saved = app.store.read(WATCHLIST_FUNDAMENTALS);
                if !matches!(saved, Json::Object(_)) {
                    saved = object! {};
                }
                for (symbol, v) in found.entries() {
                    app.watch.summaries.insert(symbol.clone(), read_summary(v));
                    saved.set(symbol, v.clone());
                }
                app.store.write(WATCHLIST_FUNDAMENTALS, &saved);
                app.save_soon();
            },
        );
    }

    /// Prices came in. Those that moved light up for a moment.
    pub fn watch_quotes(&mut self, moved: Vec<(String, bool)>) {
        if self.is_tab_open(Tab::Watch) && !moved.is_empty() {
            let time = Instant::now();
            self.watch.flashes.extend(moved.into_iter().map(|(symbol, is_up)| (symbol, (time, is_up))));
            self.fade();
        }
        if !self.has_timer("prices") {
            self.after("prices", Duration::from_secs(5), App::save_prices);
        }
    }

    fn fade(&mut self) {
        self.watch.flashes.retain(|_, (at, _)| at.elapsed().as_secs_f64() < FLASH);
        if !self.watch.flashes.is_empty() {
            self.after("fade", Duration::from_millis(40), App::fade);
        }
    }

    fn save_prices(&mut self) {
        let listed: HashSet<&String> = self.settings.watchlists.iter().flat_map(|l| &l.symbols).collect();
        let price = |s: &String| {
            let t = self.ticker(s)?;
            let mut out = object! { "price" => t.price, "change" => t.change, "changePct" => t.change_percent };
            out.set("volume", t.volume);
            out.set("regularClose", t.regular_close);
            Some((s.clone(), out))
        };
        let mut all: Vec<(String, Json)> = listed.into_iter().filter_map(price).collect();
        all.sort_by(|a, b| a.0.cmp(&b.0));
        self.store.write(WATCHLIST_PRICES, &Json::Object(all));
        self.save_soon();
    }

    // Menus

    /// What can be done with a symbol wherever it is shown.
    pub fn watch_items(&self, symbol: &str) -> Vec<Item> {
        let holding: Vec<&Watchlist> =
            self.settings.watchlists.iter().filter(|l| l.symbols.iter().any(|s| s == symbol)).collect();
        let label = match &holding[..] {
            [] => "Add to watchlist".to_string(),
            [one] => format!("In {}", one.name),
            [one, others @ ..] => format!("In {} and {} more", one.name, others.len()),
        };
        let own = symbol.to_string();
        let lists = sub(label, move |app| {
            let one = |l: &Watchlist| -> Item {
                let (has, id, symbol) = (l.symbols.contains(&own), l.id.clone(), own.clone());
                let toggle = move |app: &mut App| {
                    if has { app.unwatch_symbol(&id, &symbol) } else { app.watch_symbol(&id, &symbol) }
                };
                item(l.name.clone(), toggle).checked(has).into()
            };
            let symbol = own.clone();
            let new = item("New list…", move |app| app.new_list(Some(symbol.clone()), None));
            app.settings.watchlists.iter().map(one).chain([Item::Line, new.into()]).collect()
        });
        vec![lists, self.flag_item(symbol)]
    }

    fn flag_item(&self, symbol: &str) -> Item {
        let flag = self.watch.flags.get(symbol).copied();
        let label = flag.map_or("Flag".to_string(), |k| format!("Flagged {}", FLAG_NAMES[k].0.to_lowercase()));
        let own = symbol.to_string();
        sub(label, move |_| {
            let one = |(k, (name, _)): (usize, &(&str, u32))| -> Item {
                let symbol = own.clone();
                item(*name, move |app| app.set_flag(&symbol, Some(k))).checked(flag == Some(k)).into()
            };
            let symbol = own.clone();
            let clear = item("Remove flag", move |app| app.set_flag(&symbol, None)).usable(flag.is_some());
            FLAG_NAMES.iter().enumerate().map(one).chain([Item::Line, clear.into()]).collect()
        })
    }

    fn lists_menu(&self) -> Vec<Item> {
        let shown = self.shown_columns();
        let (chosen, sort) = (self.chosen_columns(), self.watch.sort);
        let picked = chosen.clone();
        let columns = sub("Columns", move |_| {
            let one = |c: &ColumnInfo| -> Item {
                let name = c.name;
                let is_on = picked.contains(&c.column);
                let hint = if is_on && !shown.contains(&c.column) { "Widen the sidebar" } else { "" };
                item(c.long, move |app| app.toggle_column(name)).checked(is_on).hint(hint).into()
            };
            COLUMNS[1..].iter().map(one).collect()
        });
        let sorts = sub("Sort by", move |_| {
            let one = |by: Option<Column>| -> Item {
                let own = sort.filter(|s| s.0 == by);
                let hint = own.map_or("", |s| if s.1 { "Ascending" } else { "Descending" });
                let next = own.map_or(by.is_none(), |s| !s.1);
                let name = by.map_or("Symbol", |c| c.info().long);
                item(name, move |app| app.set_sort(Some((by, next)))).checked(own.is_some()).hint(hint).into()
            };
            let mine = item("My own order", |app| app.set_sort(None)).checked(sort.is_none());
            let all = std::iter::once(None).chain(chosen.iter().map(|c| Some(*c)));
            [mine.into(), Item::Line].into_iter().chain(all.map(one)).collect()
        });
        let has_any = self.settings.watchlists.iter().any(|l| !l.symbols.is_empty());
        vec![
            columns,
            sorts,
            item("Performance…", App::open_performance).into(),
            item("News…", App::open_list_news).into(),
            item("Earnings and dividends…", App::open_stock_calendar).into(),
            Item::Line,
            item("Import from a text file…", App::import_lists).into(),
            item("Export every list", |app| app.export_lists(None)).usable(has_any).into(),
        ]
    }

    fn list_menu(&self, id: &str) -> Vec<Item> {
        if id == FLAGGED {
            let clear = |app: &mut App| {
                let before = std::mem::take(&mut app.watch.flags);
                app.flags_changed();
                app.undo_toast("Removed all flags", move |app| {
                    let since = std::mem::replace(&mut app.watch.flags, before.clone());
                    app.watch.flags.extend(since);
                    app.flags_changed();
                });
            };
            let add = |app: &mut App| {
                app.pick_symbol("", |app, s| app.set_flag(s, Some(app.watch.last_flag)));
            };
            let table = item("Performance…", |app: &mut App| app.open_performance_of(FLAGGED));
            return vec![
                table.into(),
                item("News…", |app: &mut App| app.open_news_of(FLAGGED)).into(),
                item("Flag a symbol…", add).into(),
                item("Remove all flags", clear).danger().into(),
            ];
        }
        let all = &self.settings.watchlists;
        let Some(at) = all.iter().position(|l| l.id == id) else { return Vec::new() };
        let own = &all[at];
        let has_any = !own.symbols.is_empty();
        let of = |job: fn(&mut App, &str)| {
            let id = id.to_string();
            move |app: &mut App| job(app, &id)
        };
        vec![
            item("Add symbol…", of(App::add_to_list)).into(),
            item("Performance…", of(App::open_performance_of)).usable(has_any).into(),
            item("News…", of(App::open_news_of)).usable(has_any).into(),
            item("Alert on this list…", of(|app, id| app.edit_list_alert(id, None))).usable(has_any).into(),
            item("Alert on its earnings and news…", of(App::edit_news_alert_of)).usable(has_any).into(),
            item("Export as a text file", of(|app, id| app.export_lists(Some(id)))).usable(has_any).into(),
            item(
                "Rename…",
                of(|app, id| {
                    let list = id.to_string();
                    app.ask_words("Rename watchlist", &app.list_name(id), "Save", move |app, name| {
                        app.change_list(&list, |l| l.name = name.to_string());
                    });
                }),
            )
            .into(),
            item("Move up", of(|app, id| app.move_list(id, -1))).usable(at > 0).into(),
            item("Move down", of(|app, id| app.move_list(id, 1))).usable(at + 1 < all.len()).into(),
            Item::Line,
            item("New list…", |app| app.new_list(None, None)).into(),
            item(format!("Delete {}", own.name), of(App::delete_list)).danger().usable(all.len() > 1).into(),
        ]
    }

    fn add_to_list(&mut self, id: &str) {
        let list = id.to_string();
        self.pick_symbol("", move |app, symbol| app.watch_symbol(&list, symbol));
    }

    fn row_menu(&self, id: &str, symbol: &str) -> Vec<Item> {
        let is_flagged = id == FLAGGED;
        let (own, list) = (symbol.to_string(), id.to_string());
        let transfer_to = |is_copy: bool| {
            let (symbol, from) = (own.clone(), list.clone());
            sub(if is_copy { "Copy to" } else { "Move to" }, move |app| {
                let others = app.settings.watchlists.iter().filter(|l| l.id != from);
                let one = |l: &Watchlist| -> Item {
                    let (symbol, from, to) = (symbol.clone(), from.clone(), l.id.clone());
                    let has = l.symbols.contains(&symbol);
                    let go = move |app: &mut App| app.transfer(&symbol, &from, &to, is_copy, None);
                    item(l.name.clone(), go).usable(!has).into()
                };
                let mut out: Vec<Item> = others.map(one).collect();
                if !out.is_empty() {
                    out.push(Item::Line);
                }
                let (symbol, from) = (symbol.clone(), (!is_copy).then(|| from.clone()));
                out.push(item("New list…", move |app| app.new_list(Some(symbol.clone()), from.clone())).into());
                out
            })
        };
        let of = |job: fn(&mut App, &str, &str)| {
            let (symbol, list) = (own.clone(), list.clone());
            move |app: &mut App| job(app, &list, &symbol)
        };
        let copy = of(|app, _, s| app.wants.push(crate::app::Want::Copy(ticker_of(s).to_string())));
        let mut out: Vec<Item> = vec![
            item("Open chart", of(|app, _, s| app.select_symbol(s))).into(),
            item("Copy symbol", copy).into(),
            self.flag_item(symbol),
            Item::Line,
        ];
        if !is_flagged {
            out.push(transfer_to(false));
        }
        out.extend([transfer_to(true), Item::Line]);
        let label = if is_flagged { "Remove flag".to_string() } else { format!("Remove from {}", self.list_name(id)) };
        let remove = item(label, of(App::unwatch_symbol)).hint("Del");
        out.push(if is_flagged { remove } else { remove.danger() }.into());
        out
    }

    // Dragging

    fn drag_symbol(&mut self, list: &str, symbol: &str, d: Drag) {
        let at = (d.area.x + d.x, d.area.y + d.y);
        match d.phase {
            DragPhase::Click => {}
            DragPhase::Start => {}
            DragPhase::Move => {
                let target = self.target_at(at, list, false);
                let (symbol, list) = (Some(symbol.to_string()), list.to_string());
                self.dropping = self.pane_under(at).map(|(id, zone)| (symbol.clone().unwrap_or_default(), id, zone));
                self.watch.dragged = Some(Dragged { symbol, list, target });
            }
            DragPhase::End => {
                let dragged = self.watch.dragged.take();
                if let Some((symbol, id, zone)) = self.dropping.take() {
                    self.drop_symbol(&symbol, id, zone);
                } else if let Some(Target { list: to, at }) = dragged.and_then(|d| d.target) {
                    let is_copy = to != list && (self.mods.ctrl || self.mods.alt);
                    self.transfer(symbol, list, &to, is_copy, at);
                }
            }
        }
    }

    /// Drags a symbol from another list, which only charts take.
    pub fn drag_to_chart(&mut self, symbol: &str, d: Drag) {
        let at = (d.area.x + d.x, d.area.y + d.y);
        if d.phase == DragPhase::Move {
            self.dropping = self.pane_under(at).map(|(id, zone)| (symbol.to_string(), id, zone));
        } else if let Some((symbol, id, zone)) = self.dropping.take().filter(|_| d.phase == DragPhase::End) {
            self.drop_symbol(&symbol, id, zone);
        }
    }

    /// The chart at a place, and which part of it.
    fn pane_under(&self, (x, y): (f64, f64)) -> Option<(u64, crate::layouts::Zone)> {
        let (id, area) = self.pane_areas().into_iter().find(|(_, area)| area.holds((x, y)))?;
        let zone = crate::layouts::zone_at((x - area.x) / area.w, (y - area.y) / area.h);
        let is_full = self.panes.len() >= crate::layouts::MOST;
        Some((id, if is_full { crate::layouts::Zone::Center } else { zone }))
    }

    fn target_at(&self, at: (f64, f64), from: &str, is_list: bool) -> Option<Target> {
        let mut lists: Vec<&str> = self.settings.watchlists.iter().map(|l| l.id.as_str()).collect();
        lists.push(FLAGGED);
        let found = lists.into_iter().find_map(|id| {
            let area = self.spots.get(&section_name(id)).filter(|a| a.holds(at))?;
            Some((id, *area))
        });
        let (id, area) = found?;
        let list = id.to_string();
        if is_list {
            let is_after = at.1 > area.y + area.h.min(60.0) / 2.0;
            return (id != from && id != FLAGGED).then_some(Target { list, at: Some(usize::from(is_after)) });
        }
        let row = ((at.1 - area.y - HEAD) / ROW).round();
        let own = self.watch.sort.is_none() && at.1 > area.y + HEAD && id != FLAGGED;
        let spot = own.then_some(row.max(0.0) as usize);
        (id != from || spot.is_some()).then_some(Target { list, at: spot })
    }

    fn drag_list(&mut self, id: &str, d: Drag) {
        let at = (d.area.x + d.x, d.area.y + d.y);
        match d.phase {
            DragPhase::Move => {
                let target = self.target_at(at, id, true);
                self.watch.dragged = Some(Dragged { symbol: None, list: id.to_string(), target });
            }
            DragPhase::End => {
                let Some(Target { list, at }) = self.watch.dragged.take().and_then(|d| d.target) else { return };
                let all = &mut self.settings.watchlists;
                let Some(own) = all.iter().position(|l| l.id == id) else { return };
                let moved = all.remove(own);
                let to = all.iter().position(|l| l.id == list).unwrap_or(all.len()) + at.unwrap_or(0);
                all.insert(to.min(all.len()), moved);
                self.lists_changed();
            }
            _ => {}
        }
    }

    /// Shows the symbol above or below in the list that is worked with. False when the keys are for something else.
    pub fn step_watch(&mut self, by: isize) {
        let id = self.settings.active_list.clone();
        let order = self.ordered(&id);
        let own = self.active().settings.symbol.clone();
        let at = order.iter().position(|s| *s == own);
        let next = at.map_or(0, |k| k.saturating_add_signed(by).min(order.len().saturating_sub(1)));
        if let Some(symbol) = order.get(next).filter(|s| **s != own).cloned() {
            self.select_symbol(&symbol);
        }
        if let Some(after) = next.checked_add_signed(by).and_then(|k| order.get(k)) {
            self.prefetch(after, None);
        }
    }

    // How it looks

    fn watch_row(&self, id: &str, symbol: &str, columns: &[Column], is_marked: Option<bool>) -> View {
        let p = &self.palette;
        let ticker = self.ticker(symbol);
        let is_old = self.panels.quote(symbol).is_none();
        let Symbol { exchange, ticker: name, market } = Symbol::read(symbol);
        let index = index_info(symbol);
        let is_perp = market == Market::Crypto && is_perpetual(&name);
        let label = match index {
            Some(index) => index.alias.to_string(),
            None if is_perp => pair_of(&name).to_string(),
            None => name.to_string(),
        };
        let hint = match index {
            Some(i) if i.perp.is_some() || i.etf.is_some() => {
                let official = match i.kind {
                    Kind::Index | Kind::Crypto => "index",
                    Kind::Fund => "fund price",
                    Kind::Commodity => "benchmark price",
                    Kind::Forex => "interbank rate",
                    Kind::Rate => "Treasury yield",
                    Kind::Economy => "figure",
                };
                format!("{} · {}, not the official {official}", i.name, i.note().to_lowercase())
            }
            Some(i) => {
                let every = if i.monthly { "monthly" } else { "daily" };
                format!("{}: official {every} data from FRED (Federal Reserve Bank of St. Louis)", i.name)
            }
            None if is_perp => format!("{} perpetual futures", pair_of(&name)),
            None => String::new(),
        };
        let extended = ticker.and_then(|t| t.extended);
        let is_holiday = extended.is_none() && market == Market::Us && is_us_stock_holiday(now());
        let dot = match extended {
            Some(own) => Some((
                dot_color(own),
                match own {
                    Extended::Pre => "Pre-market price",
                    Extended::Post => "After-hours price",
                    Extended::Overnight => "Overnight price",
                },
            )),
            None => is_holiday.then_some((p.muted, "US market closed for a holiday")),
        };
        let dot = dot.map(|(color, hint)| {
            let late = if ticker.is_some_and(|t| t.delayed) { ", 15 minutes delayed" } else { "" };
            row().width(6.0).height(6.0).round(3.0).back(color).hint(format!("{hint}{late}"))
        });
        let badge = (market == Market::Us).then(|| {
            let short = if exchange == "NASDAQ" { "NAS" } else { exchange };
            text(short.to_string()).size(11.0).bold().color(p.muted).shrink()
        });
        let perp = is_perp.then(|| text(".P").size(11.0).color(p.muted));
        let own_note = self.note_on(symbol);
        let has_note = !own_note.is_empty();
        let label = row().child(text(label).bold()).maybe(perp);
        let label = label.when(has_note, |n| n.line_below(p.muted).hint(own_note));
        let named = row().gap(6.0).grow().shrink().child(label);
        let named = named.maybe(dot).maybe(badge);
        let cell = |column: &Column| {
            let v = ticker.map_or(f64::NAN, |t| self.watch.value(*column, t));
            let words = if ticker.is_none() && *column != Column::Price {
                String::new()
            } else {
                cell_text(*column, v, ticker.map_or(1.0, |t| t.price))
            };
            let own = text(words).to_right().width(column.info().width);
            let own = own.when(column.is_signed() && v.is_finite(), |n| n.color(p.change(v)));
            let own = own.when(is_old, |n| n.alpha(0.55));
            let flash = self.watch.flashes.get(symbol).filter(|_| *column == Column::Price);
            match flash {
                Some((at, is_up)) => {
                    let left = 1.0 - (at.elapsed().as_secs_f64() / FLASH).min(1.0);
                    let color = if *is_up { p.up } else { p.down };
                    own.back(color.faded(0.28 * left * left)).round(4.0)
                }
                None => own,
            }
        };
        let is_active = self.active().settings.symbol == symbol;
        let flag = self.watch.flags.get(symbol).copied();
        let of = |job: fn(&mut App, &str, &str)| {
            let (list, symbol) = (id.to_string(), symbol.to_string());
            act(move |app| job(app, &list, &symbol))
        };
        let flag_button = row().width(13.0).height(18.0).centered().round(4.0).unfocusable();
        let flag_button = match flag {
            Some(k) => {
                let (name, color) = FLAG_NAMES[k];
                flag_button
                    .color(Color::rgb(color))
                    .child(pic(FULL_FLAG).height(11.0))
                    .hint(format!("Flagged {}. Click to remove.", name.to_lowercase()))
            }
            None => {
                let name = FLAG_NAMES[self.watch.last_flag].0.to_lowercase();
                flag_button.color(p.muted).child(pic(FLAG).height(11.0)).dim_until_hover().hint(format!("Flag {name}"))
            }
        };
        let flag_button = flag_button.press(of(|app, _, s| {
            let next = if app.watch.flags.contains_key(s) { None } else { Some(app.watch.last_flag) };
            app.set_flag(s, next);
        }));
        let flag_button = flag_button.place(Place::Inset([Some(1.0), Some(7.0), None, None]));
        let remove = row().width(16.0).height(18.0).centered().round(4.0).color(p.muted).hover_color(p.text);
        let remove = remove.hover_back(p.border).child(pic(icons::CLOSE).height(14.0)).hint("Remove").dim_until_hover();
        let remove = row().width(16.0).child(remove.press(of(App::unwatch_symbol)).unfocusable());
        let (list, own) = (id.to_string(), symbol.to_string());
        let (menu_list, menu_own, fetched) = (list.clone(), own.clone(), own.clone());
        let view = row().height(ROW).pads(0.0, 6.0, 0.0, 14.0).gap(6.0).figures().hover_back(p.hover).hint(hint);
        let view = view.when(is_active, |n| n.back(p.active).child(row().width(2.0).back(p.accent).place(left_edge())));
        let mark = is_marked.map(|is_after| {
            let line = row().height(2.0).back(p.accent);
            line.place(Place::Inset(if is_after {
                [Some(0.0), None, Some(0.0), Some(0.0)]
            } else {
                [Some(0.0), Some(0.0), Some(0.0), None]
            }))
        });
        view.child(named)
            .children(columns.iter().map(cell))
            .child(remove)
            .child(flag_button)
            .maybe(mark)
            .press(of(|app, list, symbol| {
                if list != FLAGGED && app.settings.active_list != list {
                    app.settings.active_list = list.to_string();
                    app.persist();
                }
                app.panels.has_watch_keys = true;
                app.select_symbol(symbol);
            }))
            .menu(move |x, y| {
                let (list, own) = (menu_list.clone(), menu_own.clone());
                act(move |app| app.open_menu(x, y, app.row_menu(&list, &own)))
            })
            .drag(move |d| {
                let (list, own) = (list.clone(), own.clone());
                Some(act(move |app| app.drag_symbol(&list, &own, d)))
            })
            .hover(move |at| {
                let own = fetched.clone();
                at.map(|_| act(move |app| app.prefetch_once(Some(&own), None)))
            })
            .unfocusable()
    }

    fn watch_section(&self, id: &str, name: &str, is_folded: bool, columns: &[Column]) -> View {
        let p = &self.palette;
        let symbols = self.ordered(id);
        let is_current = self.settings.active_list == id;
        let of = |job: fn(&mut App, &str)| {
            let id = id.to_string();
            act(move |app| job(app, &id))
        };
        let target = self.watch.dragged.as_ref().and_then(|d| Some((d, d.target.as_ref()?)));
        let target = target.filter(|(_, t)| t.list == id);
        let is_into = target.is_some_and(|(d, t)| d.symbol.is_some() && t.at.is_none());
        let toggle = of(|app, id| {
            if id == FLAGGED {
                app.watch.is_flagged_folded = !app.watch.is_flagged_folded;
            } else {
                app.settings.active_list = id.to_string();
                app.change_list(id, |l| l.is_folded = !l.is_folded);
            }
        });
        let chevron = pic(if is_folded { icons::RIGHT } else { icons::FOLD }).height(12.0);
        let title = row().height(26.0).gap(4.0).pad_xy(4.0, 0.0).round(4.0).size(12.0).grow().shrink();
        let title = title.color(if is_current { p.text } else { p.muted }).hover_back(p.hover).child(chevron);
        let title = title.child(text(format!("{name} ({})", symbols.len())).bold()).press(toggle);
        let verb = if is_folded { "Expand" } else { "Collapse" };
        let title = title.hint(format!("{verb} {name}. Drag to reorder lists."));
        let menu = id.to_string();
        let more = small_icon(p, icons::DOTS, format!("{name} actions"), act(|_| {})).press_at(move |area| {
            let menu = menu.clone();
            let place = Place::At(area.x, area.bottom() + 4.0);
            act(move |app| app.open_menu_by("list", place, app.list_menu(&menu)))
        });
        let dragged = id.to_string();
        let head = row().height(HEAD).pads(0.0, 4.0, 0.0, 6.0).gap(2.0).back(p.panel).line_below(p.border);
        let head =
            head.child(title).child(small_icon(p, icons::PLUS, format!("Add symbol to {name}"), of(App::add_to_list)));
        let head = head.child(more).when(is_into, |n| n.thick_ring(p.accent, 2.0));
        let head = if id == FLAGGED {
            head
        } else {
            head.drag(move |d| {
                let id = dragged.clone();
                Some(act(move |app| app.drag_list(&id, d)))
            })
        };
        let mark = target.filter(|(d, _)| d.symbol.is_none()).map(|(_, t)| {
            let line = row().height(2.0).back(p.accent);
            line.place(Place::Inset(if t.at == Some(1) {
                [Some(0.0), None, Some(0.0), Some(0.0)]
            } else {
                [Some(0.0), Some(0.0), Some(0.0), None]
            }))
        });
        let own = column().id(&section_name(id)).pads(HEAD, 0.0, 0.0, 0.0);
        let count = symbols.len();
        let body = if is_folded {
            None
        } else if count == 0 {
            Some(row().pad_xy(14.0, 16.0).child(text("Empty. Drag symbols here or use +.").color(p.muted)))
        } else {
            let marked = target.and_then(|(d, t)| d.symbol.as_ref().and(t.at));
            let (from, to) = self.rows_in_sight(&section_name(id), HEAD, ROW, count);
            let rows = symbols.iter().enumerate().take(to).skip(from).map(|(k, s)| {
                let mark = match marked {
                    Some(at) if at == k => Some(false),
                    Some(at) if at == k + 1 && at == count => Some(true),
                    _ => None,
                };
                self.watch_row(id, s, columns, mark)
            });
            let gap = |rows: usize| (rows > 0).then(|| row().height(rows as f64 * ROW));
            Some(column().maybe(gap(from)).children(rows).maybe(gap(count - to)))
        };
        own.maybe(body).child(head.place(Place::Sticky)).maybe(mark)
    }

    pub fn watch_view(&self) -> View {
        let p = &self.palette;
        let columns = self.shown_columns();
        let new = row().height(26.0).pad_xy(8.0, 0.0).gap(6.0).round(6.0).size(12.0).color(p.muted);
        let new = new.hover_color(p.text).hover_back(p.hover).child(pic(icons::PLUS)).child(text("New list"));
        let new = new.hint("Create a new watchlist").press(act(|app| app.new_list(None, None)));
        let hint = "Columns, sorting, earnings and dividends, import and export";
        let more = crate::widgets::icon_button(p, icons::DOTS, hint, act(|_| {})).press_at(|area| {
            let place = Place::At(area.right() - 200.0, area.bottom() + 4.0);
            act(move |app| app.open_menu_by("lists", place, app.lists_menu()))
        });
        let head = row().pads(6.0, 6.0, 4.0, 14.0).gap(2.0);
        let head = head.child(text("Watchlists").heavy().grow()).child(new).child(more);
        let title = |by: Option<Column>| {
            let (label, title) = by.map_or(("Symbol", "Symbol"), |c| (c.info().label, c.info().title));
            let own = self.watch.sort.filter(|s| s.0 == by);
            let arrow = own.map_or("", |s| if s.1 { " ▲" } else { " ▼" });
            let view = text(format!("{label}{arrow}")).size(11.0).hover_color(p.text);
            let view = view.color(if own.is_some() { p.text } else { p.muted });
            let hint = format!("{title}. Click to sort; a third click brings back your own order.");
            view.hint(hint).press(act(move |app| app.next_sort(by)))
        };
        let heads = row().height(26.0).pads(0.0, 6.0, 0.0, 14.0).gap(6.0).line_below(p.border);
        let heads = heads
            .child(title(None).grow())
            .children(columns.iter().map(|c| title(Some(*c)).to_right().width(c.info().width)))
            .child(row().width(16.0));
        let flagged = (!self.watch.flags.is_empty())
            .then(|| self.watch_section(FLAGGED, "Flagged", self.watch.is_flagged_folded, &columns));
        let lists = self.settings.watchlists.iter();
        let lists = lists.map(|l| self.watch_section(&l.id, &l.name, l.is_folded, &columns));
        let all = column().maybe(flagged).children(lists);
        column().across(Across::Stretch).child(head).child(heads).child(scroll("watch", all).grow().shrink())
    }
}

fn left_edge() -> Place {
    Place::Inset([Some(0.0), Some(0.0), None, Some(0.0)])
}
