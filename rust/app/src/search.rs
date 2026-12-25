//! Finding a symbol.

use crate::act::act;
use crate::app::{App, Dialog, Want, on};
use crate::widgets::{View, button, primary};
use std::rc::Rc;
use std::time::Duration;
use tickr_client::stocks::Problem;
use tickr_feed::{Feed, FeedError};
use tickr_market::indices::{INDICES, index_info};
use tickr_market::symbol::{Listing, Market, Symbol};
use tickr_ui::{Key, Mods, Palette, Rect, column, list, row, scroll, text};

type Pick = Rc<dyn Fn(&mut App, &str)>;

pub struct Search {
    words: String,
    market: Option<Market>,
    found: Vec<Listing>,
    /// Nothing could be asked.
    is_offline: bool,
    is_searching: bool,
    /// Enter was pressed before what was typed was found.
    is_enter_due: bool,
    at: usize,
    turn: u64,
    problem: Option<Problem>,
    pick: Pick,
}

const ROW: f64 = 36.0;
const PAUSE: Duration = Duration::from_millis(120);

/// What is known of a symbol without asking anyone.
pub fn listing_of(id: &str) -> Listing {
    if let Some(index) = index_info(id) {
        return index.listing();
    }
    let Symbol { exchange, ticker, market } = Symbol::read(id);
    let (ticker, exchange) = (ticker.to_string(), exchange.to_string());
    Listing { id: id.to_string(), ticker, exchange, market, name: None, alias: None, note: None }
}

/// The buttons shaped like pills that narrow a list down.
pub fn pills(p: &Palette, names: &[&'static str], at: usize, on: impl Fn(&mut App, usize) + Clone + 'static) -> View {
    let pill = |(k, name): (usize, &&'static str)| {
        let on = on.clone();
        let own = row().height(26.0).pad_xy(10.0, 0.0).round(13.0).size(12.0).centered().child(text(*name));
        let own = if k == at { own.back(p.active) } else { own.ring(p.border).hover_back(p.hover) };
        own.press(act(move |app| on(app, k)))
    };
    row().gap(4.0).children(names.iter().enumerate().map(pill))
}

impl Search {
    fn shown(&self) -> Vec<&Listing> {
        self.found.iter().filter(|l| self.market.is_none_or(|m| l.market == m)).collect()
    }

    fn take(&mut self, app: &mut App, found: Result<Vec<Listing>, FeedError>) {
        self.is_searching = false;
        self.is_offline = found.is_err();
        self.found = found.unwrap_or_default();
        self.go(app, 0);
        if std::mem::take(&mut self.is_enter_due) {
            self.choose(app, 0);
        }
    }

    fn choose(&mut self, app: &mut App, k: usize) {
        let Some(id) = self.shown().get(k).map(|l| l.id.clone()) else { return };
        app.close_dialog();
        (self.pick.clone())(app, &id);
    }

    fn go(&mut self, app: &mut App, to: usize) {
        self.at = to;
        if let Some(id) = self.shown().get(to).map(|l| l.id.clone()) {
            app.after("search:prefetch", Duration::from_millis(100), move |app| app.prefetch_once(Some(&id), None));
        }
    }
}

const MARKETS: [Option<Market>; 4] = [None, Some(Market::Crypto), Some(Market::Us), Some(Market::Index)];

impl Dialog for Search {
    fn view(&self, app: &App) -> View {
        let p = app.palette;
        let shown: Vec<Listing> = self.shown().into_iter().cloned().collect();
        let field = tickr_ui::field("search", self.words.clone(), |words| act(move |app| app.search_for(&words)));
        let field = field.placeholder("Symbol or company, e.g. AAPL, Nvidia, BTCUSDT, US100");
        let field = field.focused().height(48.0).size(15.0).pad_xy(16.0, 0.0).line_below(p.border);
        let chosen = MARKETS.iter().position(|m| *m == self.market).unwrap_or(0);
        let markets = pills(&p, &["All", "Crypto", "US stocks", "Indices & macro"], chosen, |app, k| {
            app.with(|d: &mut Search, app| {
                d.market = MARKETS[k];
                d.go(app, 0);
            });
        });
        let status = if self.is_searching && shown.is_empty() {
            Some("Searching…")
        } else if self.is_offline {
            Some("Search is offline. Check your connection.")
        } else if shown.is_empty() && !self.is_searching {
            Some("No matches")
        } else {
            None
        };
        let status = status.map(|words| {
            let retry = self.is_offline.then(|| {
                let words = self.words.clone();
                button(&p, "Retry", act(move |app| app.search_for(&words))).ring(p.border)
            });
            row().gap(8.0).pads(10.0, 16.0, 6.0, 16.0).child(text(words).color(p.muted)).maybe(retry)
        });
        let (at, count) = (self.at, shown.len());
        let line = move |k: usize| {
            let own = &shown[k];
            let ticker = text(own.alias.clone().unwrap_or_else(|| own.ticker.clone())).bold().least_width(76.0);
            let usual = if own.market == Market::Crypto { "Crypto" } else { "" };
            let name = text(own.name.clone().unwrap_or_else(|| usual.to_string())).color(p.muted).grow().shrink();
            let badge = own.note.clone().unwrap_or_else(|| own.exchange.clone());
            let badge = text(badge).size(11.0).bold().color(p.muted);
            let id = own.id.clone();
            let line = row().height(ROW).pad_xy(10.0, 0.0).gap(10.0).round(6.0).hover_back(p.active);
            line.when(k == at, |n| n.back(p.active))
                .child(ticker)
                .child(name)
                .child(badge)
                .press(on(move |d: &mut Search, app| d.choose(app, k)))
                .unfocusable()
                .hover(move |at| {
                    let id = id.clone();
                    at.map(|_| act(move |app| app.prefetch_once(Some(&id), None)))
                })
        };
        let from = at as f64 * ROW;
        let rows = scroll("search:list", column().pad(6.0).child(list(count, ROW, line)));
        let rows = rows.reveal(from, from + ROW + 12.0, at as u64 + 1);
        let problem = self.problem.as_ref().map(|problem| {
            let connect = problem.needs_keys.then(|| {
                primary(
                    &p,
                    "Connect US stocks…",
                    act(|app| {
                        app.close_dialog();
                        app.open_keys();
                    }),
                )
            });
            let words = text(problem.message.clone()).flows().size(12.0).color(p.muted);
            let own = column().gap(8.0).pads(8.0, 16.0, 12.0, 16.0).line_above(p.border).child(words);
            own.maybe(connect.map(|b| row().child(b)))
        });
        crate::widgets::dialog(&p, 440.0)
            .child(field)
            .child(row().pads(8.0, 10.0, 0.0, 10.0).child(markets))
            .maybe(status)
            .child(column().most_height((app.size.1 * 0.5).max(160.0)).child(rows))
            .maybe(problem)
    }

    fn key(&mut self, app: &mut App, key: &Key, _mods: Mods) -> bool {
        let last = self.shown().len().saturating_sub(1);
        match key {
            Key::Down => self.go(app, (self.at + 1).min(last)),
            Key::Up => self.go(app, self.at.saturating_sub(1)),
            Key::Enter if self.is_searching => {
                self.is_enter_due = true;
                if app.has_timer("search") {
                    app.cancel_timer("search");
                    app.ask_search(self.words.clone(), self.turn);
                }
            }
            Key::Enter => self.choose(app, self.at),
            _ => return false,
        }
        true
    }
}

impl App {
    /// Opens the search for a symbol to show on the active chart.
    pub fn search_symbol(&mut self, words: &str) {
        self.pick_symbol(words, |app, id| app.select_symbol(id));
        if !words.is_empty() {
            self.wants.push(Want::CaretToEnd);
        }
    }

    pub fn compare_symbol(&mut self) {
        self.pick_symbol("", |app, id| {
            let pane = app.active_id();
            app.add_comparison(pane, id);
        });
    }

    pub fn pick_symbol(&mut self, words: &str, pick: impl Fn(&mut App, &str) + 'static) {
        self.open(Search {
            words: String::new(),
            market: None,
            found: Vec::new(),
            is_offline: false,
            is_searching: false,
            is_enter_due: false,
            at: 0,
            turn: 0,
            problem: None,
            pick: Rc::new(pick),
        });
        self.search_for(words);
        let stocks = self.markets.stocks.clone();
        self.mail.ask(
            move || stocks.problem(),
            |app, problem| {
                app.with(|d: &mut Search, _| d.problem = problem);
            },
        );
    }

    /// What is offered before anything is typed: what the person watches, then the indices.
    fn suggestions(&self) -> Vec<Listing> {
        let (own, others): (Vec<_>, Vec<_>) =
            self.settings.watchlists.iter().partition(|l| l.id == self.settings.active_list);
        let watched = own.into_iter().chain(others).flat_map(|l| l.symbols.iter().cloned());
        let mut ids: Vec<String> = Vec::new();
        for id in watched.chain(INDICES.iter().map(|i| i.id())) {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        ids.iter().map(|id| listing_of(id)).collect()
    }

    pub fn search_for(&mut self, words: &str) {
        let suggestions = words.trim().is_empty().then(|| self.suggestions());
        let turn = self.with(|d: &mut Search, _| {
            d.words = words.to_string();
            d.turn += 1;
            (d.at, d.is_offline, d.is_enter_due) = (0, false, false);
            d.is_searching = suggestions.is_none();
            if let Some(all) = suggestions {
                d.found = all;
                return None;
            }
            Some(d.turn)
        });
        self.wants.push(Want::ScrollTo("search:list", 0.0));
        let Some(Some(turn)) = turn else { return };
        let words = words.to_string();
        self.after("search", PAUSE, move |app| app.ask_search(words, turn));
    }

    fn ask_search(&mut self, words: String, turn: u64) {
        let feed = self.markets.clone();
        self.mail.ask(
            move || feed.search(&words),
            move |app, found: Result<Vec<Listing>, FeedError>| {
                app.with(|d: &mut Search, app| {
                    if d.turn == turn {
                        d.take(app, found);
                    }
                });
            },
        );
    }
}

/// Where a list under a field goes.
pub fn under(area: Rect) -> tickr_ui::Place {
    tickr_ui::Place::Near(area, tickr_ui::Side::Below)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::Places;
    use std::cell::RefCell;
    use std::sync::Arc;
    use tickr_ui::Mods;

    #[test]
    fn enter_waits_for_what_was_typed() {
        let home = std::env::temp_dir().join(format!("tickr-search-{}", std::process::id()));
        let places = Places { data: home.join("d"), cache: home.join("c"), server: "http://127.0.0.1:1".to_string() };
        let mut app = App::new(&places, Arc::new(tickr_paint::Fonts::new()), true, Arc::new(|| {}));
        let picked: Rc<RefCell<Vec<String>>> = Rc::default();
        let into = picked.clone();
        app.pick_symbol("", move |_, id| into.borrow_mut().push(id.to_string()));
        let found = || Ok(vec![listing_of("NASDAQ:MSFT")]);
        let enter = |app: &mut App| app.dialog_key(&Key::Enter, Mods::default());

        app.search_for("msft");
        enter(&mut app);
        assert!(picked.borrow().is_empty(), "what was found before isn't what was typed");
        app.search_for("msftx");
        app.with(|d: &mut Search, app| d.take(app, found()));
        assert!(picked.borrow().is_empty(), "more was typed since");
        app.search_for("msft");
        enter(&mut app);
        app.with(|d: &mut Search, app| d.take(app, found()));
        assert_eq!(*picked.borrow(), ["NASDAQ:MSFT"]);
        assert!(!app.has_dialog());
        let _ = std::fs::remove_dir_all(home);
    }
}
