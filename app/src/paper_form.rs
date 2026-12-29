//! Trading with the practice account: the ticket, and what is held, waits and was done.

use crate::act::{Act, act};
use crate::app::App;
use crate::books::price_text;
use crate::menu::{Item, item, pick};
use crate::money::{money, precise, quantity, read_decimal, signed_money, tone};
use crate::prompt::Value;
use crate::watch::dollars;
use crate::widgets::{View, button, input, select, sides, stacked, stated, usable, wide};
use tickr_base::color::Color;
use tickr_base::json::Json;
use tickr_base::number::{fixed, number_text, price_precision};
use tickr_base::object;
use tickr_base::zone::{Zone, format_time};
use tickr_market::symbol::ticker_of;
use tickr_shared::paper::{Account, DEFAULT_CASH, Kind, Order, Request, Side};
use tickr_ui::{Palette, column, row, scroll, text};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Type {
    #[default]
    Market,
    Limit,
    Stop,
    Trailing,
}

/// The ticket as it is written.
pub struct PaperForm {
    side: Side,
    kind: Type,
    qty: String,
    price: String,
    trail: String,
    take_profit: String,
    stop_loss: String,
    error: String,
    is_busy: bool,
    /// The symbol it is written for.
    symbol: String,
}

impl Default for PaperForm {
    fn default() -> PaperForm {
        let none = String::new;
        PaperForm {
            side: Side::Buy,
            kind: Type::Market,
            qty: none(),
            price: none(),
            trail: none(),
            take_profit: none(),
            stop_loss: none(),
            error: none(),
            is_busy: false,
            symbol: none(),
        }
    }
}

fn amount(words: &str) -> Option<f64> {
    Some(read_decimal(words)).filter(|v| *v > 0.0)
}

impl PaperForm {
    fn set_kind(&mut self, kind: Type, last: Option<f64>) {
        self.kind = kind;
        let Some(last) = last else { return };
        match kind {
            Type::Limit | Type::Stop if self.price.is_empty() => self.price = number_text(last),
            Type::Trailing if self.trail.is_empty() => {
                let by: f64 = fixed(last * 0.01, price_precision(last)).parse().unwrap_or(0.0);
                self.trail = number_text(by);
            }
            _ => {}
        }
    }

    /// What its quantity is counted at.
    fn at(&self, last: Option<f64>) -> Option<f64> {
        if matches!(self.kind, Type::Market | Type::Trailing) { last } else { amount(&self.price) }
    }

    fn request(&self, symbol: &str) -> Option<Request> {
        // A price that is missing is for the server to refuse, in its words.
        let price = || amount(&self.price).unwrap_or(0.0);
        let kind = match self.kind {
            Type::Market => Kind::Market,
            Type::Limit => Kind::Limit(price()),
            Type::Stop => Kind::Stop(price()),
            Type::Trailing => Kind::Trailing { by: amount(&self.trail).unwrap_or(0.0), level: 0.0 },
        };
        Some(Request {
            symbol: symbol.to_string(),
            side: self.side,
            kind,
            qty: amount(&self.qty)?,
            take_profit: amount(&self.take_profit),
            stop_loss: amount(&self.stop_loss),
            reduce_only: false,
        })
    }
}

/// What an order that waits is, and whether it is there to gain.
fn order_name(o: &Order) -> (String, bool) {
    let r = &o.request;
    let is_limit = matches!(r.kind, Kind::Limit(_));
    let name = match r.kind {
        Kind::Limit(_) => "limit",
        Kind::Stop(_) => "stop",
        Kind::Trailing { .. } => "trailing stop",
        Kind::Market => "market",
    };
    if r.reduce_only {
        let own = match r.kind {
            Kind::Limit(_) => "Take profit",
            Kind::Stop(_) => "Stop loss",
            Kind::Trailing { .. } => "Trailing stop",
            Kind::Market => "Close",
        };
        return (own.to_string(), is_limit);
    }
    let is_buy = r.side == Side::Buy;
    (format!("{} {name}", if is_buy { "Buy" } else { "Sell" }), is_buy)
}

/// A row of the panel's lists: a name, words under it, and what is on the right.
pub fn two_lines(p: &Palette, name: View, below: View, right: Option<View>) -> View {
    let words = column().grow().shrink().child(name).child(below.size(11.0).shrink());
    row().gap(8.0).pad_xy(12.0, 5.0).hover_back(p.hover).child(words).maybe(right)
}

pub fn small_button(p: &Palette, label: &'static str, on: Act) -> View {
    button(p, label, on).height(24.0).size(11.0)
}

/// The name of a section with how many it has.
fn heading(p: &Palette, name: &'static str, count: usize) -> View {
    let badge = (count > 0).then(|| crate::widgets::text_badge(p, count.to_string()));
    row().pads(10.0, 12.0, 4.0, 12.0).gap(6.0).size(12.0).color(p.muted).child(text(name).bold()).maybe(badge)
}

pub fn nothing(p: &Palette, words: &'static str) -> View {
    row().pads(0.0, 12.0, 6.0, 12.0).child(text(words).flows().size(12.0).color(p.muted))
}

fn position_items(symbol: &str) -> Vec<Item> {
    let (reversed, protected) = (symbol.to_string(), symbol.to_string());
    let part = |(part, name): (f64, &str)| {
        let symbol = symbol.to_string();
        pick(name, false, move |app| app.manage_position("/close", &symbol, part))
    };
    let all = [(0.25, "25%"), (0.5, "50%"), (0.75, "75%")].map(part).into();
    vec![
        Item::Choices { caption: "Close".to_string(), all, closes: true },
        item("Reverse", move |app| app.manage_position("/reverse", &reversed, 1.0)).into(),
        Item::Line,
        item("Take profit and stop loss…", move |app| app.ask_exits(&protected)).into(),
    ]
}

const SHARES: [(f64, &str); 4] = [(0.1, "10%"), (0.25, "25%"), (0.5, "50%"), (1.0, "100%")];
const SHOWN_FILLS: usize = 50;

impl App {
    /// The last price of a symbol, as far as it is known here.
    pub fn price_of(&self, symbol: &str) -> Option<f64> {
        let on_chart = || self.panes.iter().find(|pane| pane.settings.symbol == symbol)?.last_price();
        self.panels.quote(symbol).map(|q| q.price).or_else(on_chart)
    }

    /// Another symbol is worked with, so what was written for the one before goes.
    pub fn paper_symbol_changed(&mut self) {
        let symbol = &self.active().settings.symbol;
        if self.paper_form.symbol != *symbol {
            let symbol = symbol.clone();
            let own = &mut self.paper_form;
            own.symbol = symbol;
            (own.qty, own.price, own.trail) = Default::default();
        }
    }

    /// Fills in the ticket for an order at a price, for the person to say how much.
    pub fn draft_order(&mut self, side: Side, is_limit: bool, price: f64) {
        self.open_trade_tab(crate::panels::TradeTab::Paper);
        self.paper_symbol_changed();
        let own = &mut self.paper_form;
        (own.side, own.kind) = (side, if is_limit { Type::Limit } else { Type::Stop });
        own.price = number_text(price);
        self.wants.push(crate::app::Want::Focus("paper:Quantity"));
    }

    /// Asks for something of the practice account and says in the panel what was wrong with it.
    fn tell_paper(&mut self, method: &'static str, path: &str, body: Json) {
        self.paper_form.error.clear();
        self.ask_paper(method, path, body, |app, done| app.paper_form.error = done.err().unwrap_or_default());
    }

    pub fn close_position(&mut self, symbol: &str, then: impl FnOnce(&mut App, Result<(), String>) + Send + 'static) {
        let body = object! { "symbol" => symbol, "quote" => self.price_of(symbol) };
        self.ask_paper("POST", "/close", body, then);
    }

    /// Closes a part of a position at the market, or reverses it.
    fn manage_position(&mut self, path: &str, symbol: &str, part: f64) {
        let body = object! { "symbol" => symbol, "quote" => self.price_of(symbol), "part" => part };
        self.tell_paper("POST", path, body);
    }

    fn ask_exits(&mut self, symbol: &str) {
        let Some(account) = &self.books.paper else { return };
        let own = account.exits_of(symbol);
        let words = |v: Option<f64>| Value::Words(v.map_or(String::new(), number_text));
        let fields = [("Take profit", own.take_profit), ("Stop loss", own.stop_loss)];
        let fields = fields.map(|(name, v)| (name.to_string(), words(v))).to_vec();
        let (title, symbol) = (format!("Close all {} at", ticker_of(symbol)), symbol.to_string());
        self.ask_fields(&title, fields, "Save", "", move |app, all| {
            // What can't be read is for the server to refuse, in its words.
            let price = |k: usize| {
                let words = all[k].words();
                (!words.is_empty()).then(|| amount(words).unwrap_or(0.0))
            };
            let quote = app.price_of(&symbol);
            let mut body = object! { "symbol" => symbol.as_str(), "quote" => quote };
            for (key, v) in [("takeProfit", price(0)), ("stopLoss", price(1))] {
                if let Some(v) = v {
                    body.set(key, v);
                }
            }
            app.tell_paper("POST", "/exits", body);
        });
    }

    fn submit_paper(&mut self) {
        let symbol = self.active().settings.symbol.clone();
        let Some(order) = self.paper_form.request(&symbol).filter(|_| !self.paper_form.is_busy) else { return };
        self.paper_form.is_busy = true;
        self.paper_form.error.clear();
        self.place_order(&order, self.price_of(&symbol), |app, done| {
            let own = &mut app.paper_form;
            own.is_busy = false;
            match done {
                Ok(()) => (own.take_profit, own.stop_loss) = Default::default(),
                Err(e) => own.error = e,
            }
        });
    }

    fn reset_paper(&mut self) {
        let cash = self.books.paper.as_ref().map_or(DEFAULT_CASH, |a| a.initial_cash);
        self.ask_words("Start over with this much cash", &number_text(cash), "Start over", |app, words| {
            let cash: f64 = words.replace(['$', ',', ' '], "").parse().unwrap_or(f64::NAN);
            app.tell_paper("POST", "/reset", object! { "cash" => cash });
        });
    }

    fn take_share(&mut self, share: f64) {
        let symbol = &self.active().settings.symbol;
        let (Some(account), Some(at)) = (&self.books.paper, self.paper_form.at(self.price_of(symbol))) else { return };
        let qty = account.buying_power(&|s| self.price_of(s)) * share / at;
        self.paper_form.qty = number_text(precise(qty, if qty >= 1.0 { 6 } else { 4 }));
    }

    fn paper_field(
        &self,
        label: &'static str,
        words: &str,
        hint: &'static str,
        to: fn(&mut PaperForm) -> &mut String,
    ) -> View {
        let typed = input(&self.palette, &format!("paper:{label}"), words, move |app, words| {
            *to(&mut app.paper_form) = words.to_string();
        });
        stacked(&self.palette, label, typed.placeholder(hint).figures().submit(act(App::submit_paper)))
    }

    fn ticket(&self, account: &Account) -> View {
        let p = &self.palette;
        let own = &self.paper_form;
        let symbol = &self.active().settings.symbol;
        let ticker = ticker_of(symbol);
        let last = self.price_of(symbol);
        let head = row().child(text(ticker.to_string()).bold()).child(row().grow());
        let head = head.child(text(last.map_or(String::new(), price_text)).color(p.muted).figures());
        let kinds =
            [(Type::Market, "Market"), (Type::Limit, "Limit"), (Type::Stop, "Stop"), (Type::Trailing, "Trailing stop")];
        let kinds = kinds.map(|(kind, name)| (kind, name.to_string())).to_vec();
        let kind = select(p, "paper:type", kinds, &own.kind, |app, kind| {
            let last = app.price_of(&app.active().settings.symbol);
            app.paper_form.set_kind(kind, last);
        });
        let pair = || row().gap(8.0);
        let first = pair().child(stacked(p, "Type", kind));
        let first = first.child(self.paper_field("Quantity", &own.qty, "", |f| &mut f.qty));
        let priced = match own.kind {
            Type::Market => None,
            Type::Trailing => Some(self.paper_field("Trail by", &own.trail, "", |f| &mut f.trail)),
            _ => Some(self.paper_field("Price", &own.price, "", |f| &mut f.price)),
        };
        let priced = priced.map(|field| pair().child(field).child(row().grow()));
        let exits = pair()
            .child(self.paper_field("Take profit", &own.take_profit, "Optional", |f| &mut f.take_profit))
            .child(self.paper_field("Stop loss", &own.stop_loss, "Optional", |f| &mut f.stop_loss));
        let share = |(share, name): &(f64, &'static str)| {
            let share = *share;
            let own = row().height(22.0).centered().grow().round(11.0).ring(p.border).color(p.muted);
            own.hover_color(p.text).child(text(*name).size(11.0)).press(act(move |app| app.take_share(share)))
        };
        let request = own.request(symbol);
        let cost = request.as_ref().zip(own.at(last)).map(|(r, at)| format!("≈ {} · ", dollars(r.qty * at)));
        let power = account.buying_power(&|s| self.price_of(s));
        let cost = format!("{}Buying power {}", cost.unwrap_or_default(), dollars(power));
        let is_buy = own.side == Side::Buy;
        let qty = request.as_ref().map_or(String::new(), |r| format!("{} ", quantity(r.qty)));
        let label = format!("{} {qty}{ticker}", if is_buy { "Buy" } else { "Sell" });
        let back = if is_buy { p.up } else { p.down };
        let submit = wide(back, Color::rgb(0xffffff), label, act(App::submit_paper));
        let error = (!own.error.is_empty()).then(|| text(own.error.clone()).flows().size(11.0).color(p.down_text));
        let sided = sides(p, ["Buy", "Sell"], is_buy, |app, is_buy| {
            app.paper_form.side = if is_buy { Side::Buy } else { Side::Sell };
        });
        column()
            .gap(8.0)
            .pad_xy(12.0, 10.0)
            .line_below(p.border)
            .child(head)
            .child(sided)
            .child(column().gap(6.0).child(first).maybe(priced).child(exits))
            .child(row().gap(4.0).children(SHARES.iter().map(share)))
            .child(text(cost).size(11.0).color(p.muted).figures())
            .maybe(error)
            .child(usable(submit, request.is_some() && !own.is_busy))
    }

    fn account_figures(&self, a: &Account) -> View {
        let p = &self.palette;
        let total = a.equity(&|s| self.price_of(s));
        let gain = total - a.initial_cash;
        let share = format!("{}%", fixed(gain / a.initial_cash * 100.0, 2));
        let reset = small_button(p, "Reset…", act(App::reset_paper)).hint("Start over with fresh cash");
        row()
            .gap(8.0)
            .pad_xy(12.0, 10.0)
            .across(tickr_ui::Across::Start)
            .line_below(p.border)
            .child(stated(p, "Equity", money(total), None, String::new()))
            .child(stated(p, "P/L", signed_money(gain), tone(p, gain), share))
            .child(stated(p, "Cash", money(a.cash), None, String::new()))
            .child(row().grow())
            .child(reset)
    }

    pub fn paper_view(&self) -> View {
        let p = &self.palette;
        let Some(account) = &self.books.paper else {
            return column()
                .pad(12.0)
                .child(crate::widgets::note(p, "Paper trading needs the tickr server, which isn’t reachable."));
        };
        let opens = |symbol: &str| {
            let symbol = symbol.to_string();
            act(move |app: &mut App| app.select_symbol(&symbol))
        };
        let name = |symbol: &str| text(ticker_of(symbol).to_string()).bold();
        let position = |own: &tickr_shared::paper::Position| {
            let gain = self.price_of(&own.symbol).map_or(f64::NAN, |last| own.profit(last));
            let way = if own.qty > 0.0 { "Long" } else { "Short" };
            let below = text(format!("{way} {} @ {}", quantity(own.qty), price_text(own.average)));
            let (symbol, more) = (own.symbol.clone(), own.symbol.clone());
            let close = act(move |app: &mut App| app.manage_position("/close", &symbol, 1.0));
            let more = small_button(p, "⋯", act(|_| {})).press_at(move |area| {
                let symbol = more.clone();
                act(move |app: &mut App| app.open_menu(area.x, area.bottom() + 4.0, position_items(&symbol)))
            });
            let more = more.hint("Close part, reverse, take profit and stop loss");
            let gained = text(signed_money(gain)).size(12.0).color(tone(p, gain).unwrap_or(p.text));
            let right = row().gap(8.0).child(gained).child(small_button(p, "Close", close)).child(more);
            let below = below.color(p.change(own.qty));
            two_lines(p, name(&own.symbol), below, Some(right)).press(opens(&own.symbol))
        };
        let order = |own: &Order| {
            let r = &own.request;
            let (kind, is_up) = order_name(own);
            let at = r.kind.price().map_or(String::new(), |v| format!(" @ {}", price_text(v)));
            let trail = match r.kind {
                Kind::Trailing { by, .. } => format!(" · trails {}", price_text(by)),
                _ => String::new(),
            };
            let below = text(format!("{kind} {}{at}{trail}", quantity(r.qty)));
            let below = below.color(p.change(if is_up { 1.0 } else { -1.0 }));
            let id = own.id.clone();
            let cancel = act(move |app: &mut App| app.tell_paper("DELETE", &format!("/orders/{id}"), Json::Null));
            two_lines(p, name(&r.symbol), below, Some(small_button(p, "Cancel", cancel))).press(opens(&r.symbol))
        };
        let zone = Zone::local();
        let fill = |own: &tickr_shared::paper::Fill| {
            let did = if own.side == Side::Buy { "Bought" } else { "Sold" };
            let time = format_time(own.time, "MMM d, HH:mm", &zone);
            let below = text(format!("{did} {} @ {} · {time}", quantity(own.qty), price_text(own.price)));
            let gained = (own.realized != 0.0)
                .then(|| text(signed_money(own.realized)).size(12.0).color(tone(p, own.realized).unwrap_or(p.text)));
            two_lines(p, name(&own.symbol), below, gained).press(opens(&own.symbol))
        };
        let (held, waiting, done) = (&account.positions, &account.orders, &account.fills);
        let empty = |is_empty: bool, words| is_empty.then(|| nothing(p, words));
        let all = column()
            .figures()
            .child(self.account_figures(account))
            .child(self.ticket(account))
            .child(heading(p, "Positions", held.len()))
            .maybe(empty(held.is_empty(), "No open positions."))
            .children(held.iter().map(position))
            .child(heading(p, "Orders", waiting.len()))
            .maybe(empty(waiting.is_empty(), "No open orders."))
            .children(waiting.iter().map(order))
            .child(heading(p, "History", 0))
            .maybe(empty(done.is_empty(), "No trades yet."))
            .children(done.iter().take(SHOWN_FILLS).map(fill));
        scroll("paper", all).grow().shrink()
    }
}
