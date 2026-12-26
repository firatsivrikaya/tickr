//! What a person owns and trades: the trades they noted, and the practice account.

use crate::app::App;
use crate::money::{money, quantity, signed_money};
use crate::store::{SPLITS, Store};
use crate::trades::TradeBook;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use tickr_base::json::Json;
use tickr_base::number::{fixed, format_price, price_precision};
use tickr_base::object;
use tickr_base::zone::{Zone, format_time};
use tickr_chart::chart::{Tone, TradeLine, TradeMark};
use tickr_client::stream::Want;
use tickr_feed::Following;
use tickr_feed::time::now;
use tickr_shared::paper::{Account, Kind, Request, Side};
use tickr_shared::portfolio::{Holding, Ledger, Split, in_known_portfolios, in_order, in_todays_shares};
use tickr_shared::trades::Trade;

pub struct Books {
    pub trades: Arc<TradeBook>,
    pub splits: HashMap<String, Vec<Split>>,
    /// The trades counted in shares of today, with what they come to.
    pub shares: Vec<Trade>,
    pub ledger: Ledger,
    /// The practice account, once the server has told it.
    pub paper: Option<Account>,
    following: Option<Following>,
}

fn read_splits(v: &Json) -> HashMap<String, Vec<Split>> {
    let split = |s: &Json| Some(Split { date: s.get("date").text()?.to_string(), ratio: s.get("ratio").number()? });
    v.entries().iter().map(|(symbol, all)| (symbol.clone(), all.list().iter().filter_map(split).collect())).collect()
}

fn splits_json(all: &HashMap<String, Vec<Split>>) -> Json {
    let split = |s: &Split| object! { "date" => s.date.as_str(), "ratio" => s.ratio };
    let mut out: Vec<(String, Json)> =
        all.iter().map(|(symbol, all)| (symbol.clone(), all.iter().map(split).collect::<Vec<Json>>().into())).collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Json::Object(out)
}

const MARK_NOTE: usize = 80;

/// Bought and sold things as marks on a chart, with what each sale gained.
pub fn trade_marks(trades: &[Trade], ledger: &Ledger, symbol: &str) -> Vec<TradeMark> {
    let zone = Zone::local();
    let mut own: Vec<&Trade> = trades.iter().filter(|t| t.symbol == symbol).collect();
    own.sort_by(|a, b| in_order(a, b, &zone));
    let mark = |t: &Trade| {
        let is_buy = t.side == Side::Buy;
        let verb = if is_buy { "Bought" } else { "Sold" };
        let head = format!("{verb} {} · {}", quantity(t.qty), format_time(t.time, "MMM d, yyyy", &zone));
        let note = t.note.as_ref().filter(|n| !n.is_empty()).map(|n| {
            let short: String = n.chars().take(MARK_NOTE).collect();
            if short.len() < n.len() { short + "…" } else { short }
        });
        let lines = |second: String| [head, second].into_iter().chain(note).collect();
        if is_buy {
            return TradeMark { time: t.time, is_buy, lines: lines(money(t.price)) };
        }
        let gain = ledger.sales.get(&t.id).map_or(0.0, |s| s.gain);
        let cost = t.qty * t.price - gain;
        let share = (gain / cost * 100.0).abs();
        let sign = if gain >= 0.0 { "+" } else { "−" };
        let share = if cost > 0.0 { format!(" ({sign}{}%)", fixed(share, 1)) } else { String::new() };
        let gained = format!("{} · gain {}{share}", money(t.price), signed_money(gain));
        TradeMark { time: t.time, is_buy, lines: lines(gained) }
    };
    own.into_iter().map(mark).collect()
}

fn capital(side: Side) -> &'static str {
    if side == Side::Buy { "Buy" } else { "Sell" }
}

/// An account's positions and orders in a symbol, as lines on its chart.
pub fn account_lines(account: &Account, symbol: &str) -> Vec<TradeLine> {
    let position = |qty: f64, price: f64| TradeLine {
        id: None,
        price,
        label: format!("{} {}", if qty > 0.0 { "Long" } else { "Short" }, quantity(qty)),
        tone: if qty > 0.0 { Tone::Up } else { Tone::Down },
    };
    let held = account.positions.iter().filter(|p| p.symbol == symbol).map(|p| position(p.qty, p.average));
    let order = |o: &tickr_shared::paper::Order| {
        let r = &o.request;
        let price = r.kind.price()?;
        let is_limit = matches!(r.kind, Kind::Limit(_));
        let name = match r.kind {
            Kind::Trailing { .. } if r.reduce_only => "Trailing stop".to_string(),
            Kind::Trailing { .. } => format!("{} trailing stop", capital(r.side)),
            Kind::Limit(_) if r.reduce_only => "Take profit".to_string(),
            _ if r.reduce_only => "Stop loss".to_string(),
            _ => format!("{} {}", capital(r.side), if is_limit { "limit" } else { "stop" }),
        };
        let tone = match (r.reduce_only, is_limit) {
            (true, true) => Tone::Up,
            (true, false) => Tone::Down,
            _ => Tone::Order,
        };
        let id = (!matches!(r.kind, Kind::Trailing { .. })).then(|| o.id.clone());
        Some(TradeLine { id, price, label: format!("{name} {}", quantity(r.qty)), tone })
    };
    let orders = account.orders.iter().filter(|o| o.request.symbol == symbol).filter_map(order);
    held.chain(orders).collect()
}

impl Books {
    pub fn new(trades: Arc<TradeBook>, store: &Store) -> Books {
        let mut books = Books {
            trades,
            splits: read_splits(&store.read(SPLITS)),
            shares: Vec::new(),
            ledger: Ledger::default(),
            paper: None,
            following: None,
        };
        books.count();
        books
    }

    fn count(&mut self) {
        let known = in_known_portfolios(&self.trades.trades(), &self.trades.portfolios());
        self.shares = in_todays_shares(&known, &self.splits);
        self.ledger = Ledger::of(&self.shares, &Zone::local());
    }

    pub fn holding(&self, symbol: &str) -> Option<&Holding> {
        self.ledger.holdings.iter().find(|h| h.symbol == symbol)
    }
}

impl App {
    pub fn trades_changed(&mut self) {
        self.books.count();
        self.show_trades();
        self.load_splits();
        self.save_soon();
        self.follow_quotes();
        self.portfolio_changed();
    }

    /// Asks which of the traded shares were split since.
    pub fn load_splits(&mut self) {
        let symbols: BTreeSet<String> = self.books.trades.trades().into_iter().map(|t| t.symbol).collect();
        if symbols.is_empty() {
            return;
        }
        let markets = self.markets.clone();
        self.mail.ask(
            move || markets.splits(&symbols.into_iter().collect::<Vec<String>>()),
            |app, found| {
                let mut next = app.books.splits.clone();
                for (symbol, all) in found {
                    let all = all.into_iter().map(|s| Split { date: s.date, ratio: s.ratio }).collect();
                    next.insert(symbol, all);
                }
                if app.store.write(SPLITS, &splits_json(&next)) {
                    app.books.splits = next;
                    app.books.count();
                    app.show_trades();
                    app.portfolio_changed();
                    app.save_soon();
                }
            },
        );
    }

    pub fn show_trades(&mut self) {
        let ids: Vec<u64> = self.panes.iter().map(|p| p.id).collect();
        ids.into_iter().for_each(|id| self.show_trades_on(id));
    }

    pub fn show_trades_on(&mut self, id: u64) {
        let Some(pane) = self.panes.iter_mut().find(|p| p.id == id && !p.is_replaying()) else { return };
        let symbol = pane.settings.symbol.clone();
        let mut lines = Vec::new();
        if let Some(held) = self.books.holding(&symbol).filter(|_| self.settings.holding_line) {
            let label = format!("Holding {}", quantity(held.qty));
            lines.push(TradeLine { id: None, price: held.cost, label, tone: Tone::Holding });
        }
        if let Some(account) = &self.books.paper {
            lines.extend(account_lines(account, &symbol));
        }
        pane.chart.set_trades(lines);
        let marks = if self.settings.trade_marks {
            trade_marks(&self.books.trades.trades(), &self.books.ledger, &symbol)
        } else {
            Vec::new()
        };
        pane.chart.set_trade_marks(marks);
    }

    /// Asks the server for the practice account, and follows it from then on.
    pub fn connect_paper(&mut self) {
        let server = self.markets.server.clone();
        self.mail.ask(
            move || server.json("/api/paper").ok().and_then(|v| Account::read(&v, now() as f64)),
            |app, account| {
                let Some(account) = account else {
                    app.later(std::time::Duration::from_secs(15), App::connect_paper);
                    return;
                };
                app.set_paper(account);
                if app.books.following.is_some() {
                    return;
                }
                let mail = app.mail.clone();
                let heard = move |v: &Json| {
                    if let Some(account) = Account::read(v, now() as f64) {
                        mail.post(move |app| app.set_paper(account));
                    }
                };
                let stream = &app.markets.stream;
                app.books.following = Some(stream.listen(vec![Want::Paper], "paper", Arc::new(heard)));
            },
        );
    }

    pub fn set_paper(&mut self, account: Account) {
        self.books.paper = Some(account);
        self.show_trades();
        self.follow_quotes();
    }

    /// Asks for a change to the practice account. `then` hears what was wrong with it, if anything.
    pub fn ask_paper(
        &mut self,
        method: &'static str,
        path: &str,
        body: Json,
        then: impl FnOnce(&mut App, Result<(), String>) + Send + 'static,
    ) {
        let (server, path) = (self.markets.server.clone(), format!("/api/paper{path}"));
        self.mail.ask(
            move || server.send(method, &path, &body),
            |app, answer| match answer {
                Ok(v) => {
                    if let Some(account) = Account::read(&v, now() as f64) {
                        app.set_paper(account);
                    }
                    then(app, Ok(()));
                }
                Err(e) => then(app, Err(e.message)),
            },
        );
    }

    pub fn place_order(
        &mut self,
        order: &Request,
        quote: Option<f64>,
        then: impl FnOnce(&mut App, Result<(), String>) + Send + 'static,
    ) {
        self.ask_paper("POST", "/orders", object! { "order" => order.json(), "quote" => quote }, then);
    }

    pub fn move_order(&mut self, id: u64, order: &str, price: f64) {
        if self.move_replay_order(id, order, price) {
            return;
        }
        let price: f64 = fixed(price, price_precision(price)).parse().unwrap_or(price);
        self.ask_paper("PATCH", &format!("/orders/{order}"), object! { "price" => price }, |app, done| {
            if let Err(e) = done {
                app.toast("Couldn’t move the order", &e);
                app.show_trades();
            }
        });
    }
}

pub fn price_text(price: f64) -> String {
    format_price(price, price_precision(price))
}
