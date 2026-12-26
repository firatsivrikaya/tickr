//! The panels beside the chart: which is open, and what they share.

use crate::act::act;
use crate::app::App;
use crate::store::{self, Store};
use crate::widgets::{View, tabs, text_badge};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use tickr_base::interval::Interval;
use tickr_base::json::Json;
use tickr_feed::{Feed, Following};
use tickr_market::phase::Ticker;
use tickr_ui::{DragPhase, column, row, scroll_across, text};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Tab {
    #[default]
    Watch,
    Alerts,
    Screen,
    Trade,
    Info,
    Chart,
}

const TABS: [(Tab, &str, &str); 6] = [
    (Tab::Watch, "Watchlist", ""),
    (Tab::Alerts, "Alerts", ""),
    (Tab::Screen, "Screener", ""),
    (Tab::Trade, "Trade", "Your portfolio, and paper trading with a practice account"),
    (Tab::Info, "Info", "What the symbol is, and a company’s figures from its SEC filings"),
    (Tab::Chart, "Chart", "The chart's indicators and drawings, and every value under the crosshair"),
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TradeTab {
    #[default]
    Portfolio,
    Journal,
    Paper,
    Ladder,
}

#[derive(Default)]
pub struct Panels {
    pub tab: Tab,
    pub trade: TradeTab,
    /// Whether the chart's panel shows its values instead of what is on it.
    pub shows_data: bool,
    /// The last quote of everything that is followed.
    pub quotes: HashMap<String, Ticker>,
    followed: BTreeSet<String>,
    following: Following,
    pub warm_turn: u64,
    /// What was last fetched because the pointer was on it.
    pub fetched: Option<(String, Option<Interval>)>,
    /// Whether the arrow keys go through the watchlist, as after something was chosen there.
    pub has_watch_keys: bool,
    /// What the window is called.
    pub title: String,
    /// How wide the panel was when its edge was taken.
    width_from: f64,
}

pub const LEAST_WIDTH: f64 = 280.0;
const LEAST_CHART: f64 = 360.0;

fn word(store: &Store, key: &str) -> String {
    store.read(key).text().unwrap_or("").to_string()
}

impl Panels {
    pub fn load(store: &Store) -> Panels {
        Panels {
            trade: match word(store, store::TRADE_TAB).as_str() {
                "journal" => TradeTab::Journal,
                "paper" => TradeTab::Paper,
                "ladder" => TradeTab::Ladder,
                _ => TradeTab::Portfolio,
            },
            shows_data: word(store, store::CHART_TAB) == "data",
            ..Panels::default()
        }
    }

    pub fn quote(&self, symbol: &str) -> Option<&Ticker> {
        self.quotes.get(symbol)
    }
}

impl App {
    /// Follows the prices of everything that shows one.
    pub fn follow_quotes(&mut self) {
        let mut wanted: BTreeSet<String> =
            self.settings.watchlists.iter().flat_map(|l| l.symbols.iter().cloned()).collect();
        wanted.extend(self.watch.flags.keys().cloned());
        wanted.extend(self.panes.iter().map(|p| p.settings.symbol.clone()));
        wanted.extend(self.books.ledger.holdings.iter().map(|h| h.symbol.clone()));
        wanted.extend(self.books.paper.iter().flat_map(|a| &a.positions).map(|p| p.symbol.clone()));
        wanted.extend(self.portfolio_symbols());
        if wanted == self.panels.followed {
            return;
        }
        let symbols: Vec<String> = wanted.iter().cloned().collect();
        self.panels.followed = wanted;
        let heard = self.mail.gather(|app, all: Vec<Ticker>| {
            let mut moved = Vec::new();
            for ticker in all {
                let (symbol, price) = (ticker.symbol.clone(), ticker.price);
                let before = app.panels.quotes.insert(symbol.clone(), ticker);
                if let Some(before) = before.filter(|b| b.price != price) {
                    moved.push((symbol, price > before.price));
                }
            }
            app.watch_quotes(moved);
            app.quotes_changed();
        });
        let next = self.markets.tickers(&symbols, Arc::new(heard));
        // The old one goes last, so that what both follow is never let go of.
        let before = std::mem::replace(&mut self.panels.following, next);
        drop(before);
    }

    /// Follows them anew, as when their source is another one now.
    pub fn refollow_quotes(&mut self) {
        self.panels.followed.clear();
        self.follow_quotes();
    }

    fn quotes_changed(&mut self) {
        self.tell_title();
    }

    pub fn open_tab(&mut self, tab: Tab) {
        self.panels.tab = tab;
        if !self.settings.has_sidebar {
            self.toggle_sidebar();
        }
        self.panel_shown();
    }

    pub fn open_trade_tab(&mut self, tab: TradeTab) {
        self.panels.trade = tab;
        let name = match tab {
            TradeTab::Portfolio => "portfolio",
            TradeTab::Journal => "journal",
            TradeTab::Paper => "paper",
            TradeTab::Ladder => "ladder",
        };
        self.store.write(store::TRADE_TAB, &Json::from(name));
        self.save_soon();
        self.open_tab(Tab::Trade);
    }

    pub fn open_chart_tab(&mut self, shows_data: bool) {
        self.panels.shows_data = shows_data;
        self.store.write(store::CHART_TAB, &Json::from(if shows_data { "data" } else { "objects" }));
        self.save_soon();
        self.open_tab(Tab::Chart);
    }

    pub fn toggle_sidebar(&mut self) {
        self.settings.has_sidebar = !self.settings.has_sidebar;
        self.persist();
        self.panel_shown();
    }

    pub fn sidebar_width(&self) -> f64 {
        if self.settings.has_sidebar { self.fitting(self.settings.sidebar_width) } else { 0.0 }
    }

    fn fitting(&self, width: f64) -> f64 {
        width.min(self.size.0 - LEAST_CHART).max(LEAST_WIDTH).round()
    }

    pub fn is_tab_open(&self, tab: Tab) -> bool {
        self.settings.has_sidebar && self.panels.tab == tab
    }

    /// Another panel is open, or the open one is of something else now.
    pub fn panel_shown(&mut self) {
        self.keep_screening();
        self.paper_symbol_changed();
        self.follow_ladder();
        self.portfolio_shown();
        self.follow_info();
    }

    pub fn sidebar(&self) -> Option<View> {
        if !self.settings.has_sidebar {
            return None;
        }
        let p = &self.palette;
        let tab = |(tab, name, hint): &(Tab, &'static str, &'static str)| {
            let (tab, is_on) = (*tab, self.panels.tab == *tab);
            let own = row().gap(4.0).pad_xy(6.0, 6.0).height(32.0).color(if is_on { p.text } else { p.muted });
            let own = own.hover_color(p.text).child(text(*name).bold()).hint(*hint);
            let count = self.alerting.count();
            let badge = (tab == Tab::Alerts && count > 0).then(|| text_badge(p, count.to_string()));
            let line = is_on.then(|| row().height(2.0).back(p.text).place(crate::widgets::under()));
            own.maybe(badge).maybe(line).press(act(move |app| app.open_tab(tab)))
        };
        let head = scroll_across("side:tabs", row().pads(6.0, 6.0, 0.0, 6.0).children(TABS.iter().map(tab)));
        let edge = row().width(6.0).place(tickr_ui::Place::Inset([Some(-3.0), Some(0.0), None, Some(0.0)]));
        let edge = edge.hover_back(p.accent.faded(0.45)).cursor(tickr_ui::Cursor::Sideways).drag(|d| {
            let change = move |app: &mut App| match d.phase {
                DragPhase::Start => app.panels.width_from = app.sidebar_width(),
                DragPhase::Move => app.settings.sidebar_width = app.fitting(app.panels.width_from - d.dx),
                DragPhase::End => app.persist(),
                DragPhase::Click => {}
            };
            Some(act(change))
        });
        let reset = act(|app: &mut App| {
            app.settings.sidebar_width = crate::settings::SIDEBAR_WIDTH;
            app.persist();
        });
        let edge = edge.double(reset).hint("Drag to resize, double-click to reset");
        let own = column().width(self.sidebar_width()).back(p.back).line_left(p.border);
        let head = column().line_below(p.border).child(head);
        Some(own.child(head).child(self.open_panel().grow().shrink()).child(edge))
    }

    fn open_panel(&self) -> View {
        let p = &self.palette;
        match self.panels.tab {
            Tab::Trade => {
                let chosen = self.panels.trade as usize;
                let names = ["Portfolio", "Journal", "Paper trading", "Ladder"];
                let all = [TradeTab::Portfolio, TradeTab::Journal, TradeTab::Paper, TradeTab::Ladder];
                let views = tabs(p, &names, chosen, move |app, k| app.open_trade_tab(all[k]));
                let own = column().child(row().pads(4.0, 8.0, 4.0, 4.0).child(views));
                own.child(match self.panels.trade {
                    TradeTab::Portfolio => self.portfolio_view(),
                    TradeTab::Journal => self.journal_view(),
                    TradeTab::Paper => self.paper_view(),
                    TradeTab::Ladder => self.ladder_view(),
                })
            }
            Tab::Watch => self.watch_view(),
            Tab::Alerts => self.alerts_view(),
            Tab::Screen => self.screener_view(),
            Tab::Chart => {
                let chosen = usize::from(self.panels.shows_data);
                let views = tabs(p, &["Objects", "Data window"], chosen, |app, k| app.open_chart_tab(k == 1));
                let own = column().child(row().pads(4.0, 8.0, 4.0, 4.0).child(views));
                own.child(if self.panels.shows_data { self.data_view() } else { self.objects_view() })
            }
            Tab::Info => self.info_view(),
        }
    }
}
