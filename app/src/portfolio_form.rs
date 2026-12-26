//! Entering a trade that was made, and changing or deleting one.

use crate::act::{Act, act};
use crate::app::App;
use crate::books::price_text;
use crate::calendar::{DateField, date_field, today};
use crate::money::{money, quantity, read_decimal, signed_money};
use crate::portfolio::{FIRST, FORM_AT, Section, day_words};
use crate::trades::new_trade_id;
use crate::widgets::{View, below, input, select, sides, stacked, usable, wide};
use std::time::Duration;
use tickr_base::color::Color;
use tickr_base::date::Time;
use tickr_base::number::number_text;
use tickr_base::zone::Zone;
use tickr_feed::Feed;
use tickr_feed::binance::split_pair;
use tickr_feed::time::now;
use tickr_market::symbol::{Listing, Market, Symbol, pair_of, ticker_of};
use tickr_shared::paper::Side;
use tickr_shared::portfolio::held_before;
use tickr_shared::trades::Trade;
use tickr_ui::{column, row, text};

pub struct TradeForm {
    /// The symbol it is for, when that isn't the chart's.
    pub target: Option<String>,
    /// The trade that is changed, or none for a new one.
    pub editing: Option<Trade>,
    side: Side,
    place: String,
    qty: String,
    price: String,
    fee: String,
    date: DateField,
    /// What the next press of its button deletes.
    confirming: Option<String>,
    suggested: Vec<Listing>,
}

impl Default for TradeForm {
    fn default() -> TradeForm {
        TradeForm {
            target: None,
            editing: None,
            side: Side::Buy,
            place: FIRST.to_string(),
            qty: String::new(),
            price: String::new(),
            fee: String::new(),
            date: DateField::of(today()),
            confirming: None,
            suggested: Vec::new(),
        }
    }
}

const SYMBOL: &str = "portfolio:symbol";
const SUGGESTED: usize = 6;
const DOLLARS: [&str; 9] = ["USDT", "USDC", "FDUSD", "TUSD", "BUSD", "USDP", "USD1", "DAI", "USD"];

/// The money a pair is priced in, when that isn't dollars.
fn foreign_money(symbol: &str) -> Option<String> {
    let Symbol { market, ticker, .. } = Symbol::read(symbol);
    if market != Market::Crypto {
        return None;
    }
    let (_, quote) = split_pair(pair_of(&ticker));
    let named = if quote.is_empty() { "another currency" } else { quote };
    (!DOLLARS.contains(&quote)).then(|| named.to_string())
}

/// What was written, once it is all there.
#[derive(Clone, Copy)]
struct Entered {
    qty: f64,
    price: f64,
    time: Time,
    fee: Option<f64>,
}

impl App {
    /// The symbol a trade is written for.
    fn form_symbol(&self) -> String {
        self.portfolio.form.target.clone().unwrap_or_else(|| self.active().settings.symbol.clone())
    }

    /// Begins a new trade in a symbol, or takes one up to change.
    pub fn edit_trade(&mut self, symbol: Option<String>, trade: Option<Trade>) {
        let place = match &trade {
            Some(own) => self.home_of(own),
            None => self.shown_portfolio().map_or(FIRST.to_string(), |p| p.id),
        };
        let words = |v: Option<f64>| v.map_or(String::new(), number_text);
        let of = trade.as_ref();
        self.portfolio.form = TradeForm {
            target: symbol,
            side: of.map_or(Side::Buy, |t| t.side),
            place,
            qty: words(of.map(|t| t.qty)),
            price: words(of.map(|t| t.price)),
            fee: words(of.and_then(|t| t.fee)),
            date: DateField::of(of.map_or_else(today, |t| Zone::local().clock(t.time).date())),
            editing: trade,
            ..TradeForm::default()
        };
        self.cancel_timer("confirm");
        self.follow_quotes();
        self.form_changed();
    }

    /// Another symbol is on the chart, so a new trade is for that one.
    pub fn portfolio_symbol_changed(&mut self, symbol: &str) {
        if self.portfolio.form.editing.is_none() && self.portfolio.form.target.as_deref() != Some(symbol) {
            self.edit_trade(None, None);
        }
    }

    /// Looks up what a past day closed at, which is the price unless another is written.
    fn form_changed(&mut self) {
        let symbol = self.form_symbol();
        if let Some(day) = self.portfolio.form.date.date().filter(|d| *d < today()) {
            self.close_on(&symbol, day);
        }
    }

    fn usual_price(&self, symbol: &str) -> Option<f64> {
        match self.portfolio.form.date.date() {
            Some(day) if day != today() => self.known_close(symbol, day),
            _ => self.price_of(symbol),
        }
    }

    /// When the trade was made: at noon of a past day, or now. None for a day to come.
    fn entered_time(&self) -> Option<Time> {
        let own = &self.portfolio.form;
        let day = own.date.date()?;
        let zone = Zone::local();
        if let Some(trade) = own.editing.as_ref().filter(|t| zone.clock(t.time).date() == day) {
            return Some(trade.time);
        }
        if day == today() {
            return Some(now());
        }
        Some(zone.moment(day.start() + 12 * 3_600_000)).filter(|t| *t <= now())
    }

    fn entered(&self, symbol: &str) -> Option<Entered> {
        let own = &self.portfolio.form;
        let qty = Some(read_decimal(&own.qty)).filter(|v| *v > 0.0)?;
        let price = if own.price.trim().is_empty() { self.usual_price(symbol) } else { Some(read_decimal(&own.price)) };
        let price = price.filter(|v| *v >= 0.0)?;
        let fee = if own.fee.trim().is_empty() { 0.0 } else { read_decimal(&own.fee) };
        let time = self.entered_time()?;
        (fee >= 0.0).then_some(Entered { qty, price, time, fee: Some(fee).filter(|v| *v > 0.0) })
    }

    fn as_trade(&self, id: &str, symbol: &str, e: Entered) -> Trade {
        let own = &self.portfolio.form;
        let (id, symbol, portfolio) = (id.to_string(), symbol.to_string(), Some(own.place.clone()));
        let held = own.editing.as_ref();
        let (note, tags) = (held.and_then(|t| t.note.clone()), held.and_then(|t| t.tags.clone()));
        Trade {
            id,
            symbol,
            side: own.side,
            qty: e.qty,
            price: e.price,
            time: e.time,
            fee: e.fee,
            portfolio,
            note,
            tags,
        }
    }

    /// A sale that has less to sell after a change than it had before it.
    fn breaks(&self, before: &[Trade], after: &[Trade]) -> Option<Trade> {
        let already = self.ledger_of(before).short;
        let id = self.ledger_of(after).short.into_iter().find(|id| !already.contains(id))?;
        after.iter().find(|t| t.id == id).cloned()
    }

    fn record_trade(&mut self) {
        let symbol = self.form_symbol();
        let Some(entered) = self.entered(&symbol) else { return };
        let mut all = self.books.trades.trades();
        let own = &self.portfolio.form;
        let id = own.editing.as_ref().map_or_else(new_trade_id, |t| t.id.clone());
        let home = own.editing.as_ref().map_or(FIRST.to_string(), |t| self.home_of(t));
        let held = all.iter().position(|t| t.id == id);
        let mut trade = self.as_trade(&id, &symbol, entered);
        if own.place == home {
            // One whose portfolio is gone keeps its name, in case that comes back.
            trade.portfolio = held.and_then(|k| all[k].portfolio.clone());
        }
        match held {
            Some(k) => all[k] = trade,
            None => all.push(trade),
        }
        let target = own.target.clone();
        self.books.trades.save(all);
        self.edit_trade(target, None);
    }

    /// Deletes trades at the second press.
    fn delete_trades(&mut self, what: String, ids: Vec<String>) {
        if self.portfolio.form.confirming.as_ref() != Some(&what) {
            self.portfolio.form.confirming = Some(what);
            self.after("confirm", Duration::from_secs(4), |app| app.portfolio.form.confirming = None);
            return;
        }
        let left = self.books.trades.trades().into_iter().filter(|t| !ids.contains(&t.id)).collect();
        self.books.trades.save(left);
        self.edit_trade(self.portfolio.form.target.clone(), None);
    }

    fn suggest(&mut self, words: &str) {
        self.typed = Some((SYMBOL.to_string(), words.to_string()));
        let words = words.trim().to_string();
        if words.is_empty() {
            self.portfolio.form.suggested.clear();
            return;
        }
        self.after("suggest", Duration::from_millis(150), move |app| {
            let (markets, asked) = (app.markets.clone(), words.clone());
            app.mail.ask(
                move || markets.search(&asked).unwrap_or_default(),
                move |app, mut found| {
                    let is_wanted = app.typed.as_ref().is_some_and(|(id, own)| id == SYMBOL && own.trim() == words);
                    if is_wanted {
                        found.truncate(SUGGESTED);
                        app.portfolio.form.suggested = found;
                    }
                },
            );
        });
    }

    fn pick_suggested(&mut self, k: usize) {
        let Some(symbol) = self.portfolio.form.suggested.get(k).map(|l| l.id.clone()) else { return };
        let own = &mut self.portfolio.form;
        own.suggested.clear();
        (own.target, own.editing) = (Some(symbol), None);
        self.typed = None;
        self.wants.push(crate::app::Want::Focus("portfolio:qty"));
        self.follow_quotes();
        self.form_changed();
    }

    /// What stands under the form: what is wrong, or what the trade comes to.
    fn trade_note(&self, symbol: &str, entered: Option<Entered>, broken: Option<&Trade>, available: f64) -> String {
        let own = &self.portfolio.form;
        if let Some(money) = foreign_money(symbol) {
            return format!(
                "The portfolio counts in dollars, and this pair is priced in {money}. Use its dollar pair."
            );
        }
        let day = own.date.date();
        if day.is_some() && self.entered_time().is_none() {
            return "The date can’t be in the future.".to_string();
        }
        let is_bad = |words: &str| !words.trim().is_empty() && read_decimal(words).is_nan();
        for (words, name) in [(&own.qty, "quantity"), (&own.price, "price"), (&own.fee, "fee")] {
            if is_bad(words) {
                return format!("The {name} isn’t a number.");
            }
        }
        if own.price.trim().is_empty()
            && !own.qty.trim().is_empty()
            && day.is_some_and(|d| d != today())
            && self.usual_price(symbol).is_none()
        {
            return "Looking up that day’s close… or type the price you paid.".to_string();
        }
        let all = self.books.trades.trades();
        let id = own.editing.as_ref().map_or("", |t| t.id.as_str());
        let mut others: Vec<Trade> = all.into_iter().filter(|t| t.id != id).collect();
        let held = |trades: &[Trade]| {
            let ledger = self.ledger_of(&self.trades_within(trades, &own.place));
            ledger.holdings.into_iter().find(|h| h.symbol == symbol)
        };
        let Some(e) = entered else {
            return held(&others).map_or("Not in your portfolio yet.".to_string(), |h| {
                format!("You hold {} @ {}.", quantity(h.qty), price_text(h.cost))
            });
        };
        if let Some(sale) = broken {
            if sale.id == id && own.side == Side::Sell {
                return format!("You held {} then, so you can’t sell more than that.", quantity(available));
            }
            let (qty, day) = (quantity(sale.qty), day_words(sale.time));
            return format!("That would leave your sale of {qty} on {day} short of shares.");
        }
        others.push(self.as_trade("new", symbol, e));
        let (amount, fee) = (e.qty * e.price, e.fee.unwrap_or(0.0));
        if own.side == Side::Sell {
            let gain = self.ledger_of(&others).sales.get("new").map_or(0.0, |s| s.gain);
            return format!("Proceeds {} · {} realised", money(amount - fee), signed_money(gain));
        }
        let after =
            held(&others).map_or(String::new(), |h| format!(" · then {} @ {}", quantity(h.qty), price_text(h.cost)));
        format!("Cost {}{after}", money(amount + fee))
    }

    fn symbol_field(&self, symbol: &str) -> View {
        let p = &self.palette;
        let typed = self.typed.as_ref().filter(|(id, _)| id == SYMBOL).map(|(_, words)| words.clone());
        let is_typing = typed.is_some();
        let words = typed.unwrap_or_else(|| ticker_of(symbol).to_string());
        let field = input(p, SYMBOL, words, |app, words| app.suggest(words));
        let field = field.height(30.0).bold().submit(act(|app| app.pick_suggested(0)));
        let one = |(k, own): (usize, &Listing)| {
            let name = own.name.clone().unwrap_or_else(|| own.exchange.clone());
            column()
                .pad_xy(10.0, 6.0)
                .hover_back(p.hover)
                .when(k == 0, |n| n.back(p.hover))
                .child(text(own.alias.clone().unwrap_or_else(|| own.ticker.clone())).bold())
                .child(text(name).size(11.0).color(p.muted).shrink())
                .press(act(move |app| app.pick_suggested(k)))
                .unfocusable()
        };
        let all = &self.portfolio.form.suggested;
        let list = (is_typing && !all.is_empty()).then(|| {
            let own = column().width(250.0).pad_xy(0.0, 4.0).round(8.0).back(p.back).ring(p.border).floats();
            own.children(all.iter().enumerate().map(one)).place(tickr_ui::Place::Under)
        });
        column().width(180.0).child(field).maybe(list)
    }

    fn written(
        &self,
        label: &'static str,
        id: &str,
        words: &str,
        hint: String,
        to: fn(&mut TradeForm) -> &mut String,
    ) -> View {
        let typed = input(&self.palette, id, words, move |app, words| {
            *to(&mut app.portfolio.form) = words.to_string();
        });
        stacked(&self.palette, label, typed.placeholder(hint).figures().submit(act(App::record_trade)))
    }

    pub fn form_section(&self) -> View {
        let p = &self.palette;
        let own = &self.portfolio.form;
        let symbol = self.form_symbol();
        let ticker = ticker_of(&symbol).to_string();
        let title = if own.editing.is_some() { format!("Edit {ticker} trade") } else { "Record a trade".to_string() };
        let all = self.books.trades.trades();
        let entered = self.entered(&symbol);
        let id = own.editing.as_ref().map_or("", |t| t.id.as_str());
        let others: Vec<Trade> = all.iter().filter(|t| t.id != id).cloned().collect();
        let broken = entered.and_then(|e| {
            let mut after = others.clone();
            after.push(self.as_trade(id, &symbol, e));
            self.breaks(&all, &after)
        });
        let available = entered.map_or(0.0, |e| {
            let shares = self.shares_of(&[self.as_trade("", &symbol, e)])[0].qty / e.qty;
            let here = self.shares_of(&self.trades_within(&others, &own.place));
            held_before(&here, &symbol, e.time, None, &Zone::local()) / shares
        });
        let last = self.price_of(&symbol).map_or(String::new(), price_text);
        let head = row().child(self.symbol_field(&symbol)).child(row().grow());
        let head = head.child(text(last).color(p.muted).figures());
        let is_buy = own.side == Side::Buy;
        let sided = sides(p, ["Bought", "Sold"], is_buy, |app, is_buy| {
            app.portfolio.form.side = if is_buy { Side::Buy } else { Side::Sell };
        });
        let usual = self.usual_price(&symbol).map_or(String::new(), number_text);
        let date = date_field(p, "portfolio:date", &own.date, false, 28.0, |app, change| {
            change(&mut app.portfolio.form.date);
            app.form_changed();
        });
        let date = column().gap(2.0).grow().child(text("Date").size(11.0).color(p.muted)).child(date);
        let pair = || row().gap(8.0).across(tickr_ui::Across::Start);
        let portfolios = self.portfolios();
        let place = (portfolios.len() > 1).then(|| {
            let options = portfolios.into_iter().map(|p| (p.id, p.name)).collect();
            let choose = select(p, "portfolio:place", options, &own.place, |app, id| app.portfolio.form.place = id);
            pair().child(stacked(p, "Portfolio", choose)).child(row().grow())
        });
        let fields = column()
            .gap(6.0)
            .child(
                pair()
                    .child(self.written("Quantity", "portfolio:qty", &own.qty, String::new(), |f| &mut f.qty))
                    .child(self.written("Price", "portfolio:price", &own.price, usual, |f| &mut f.price)),
            )
            .child(
                pair()
                    .child(date)
                    .child(self.written("Fee", "portfolio:fee", &own.fee, "0".to_string(), |f| &mut f.fee)),
            )
            .maybe(place);
        let note = self.trade_note(&symbol, entered, broken.as_ref(), available);
        let label = match (&own.editing, entered) {
            (Some(_), _) => "Save trade".to_string(),
            (None, Some(e)) => {
                let what = if is_buy { "purchase" } else { "sale" };
                format!("Record {what} of {} {ticker}", quantity(e.qty))
            }
            (None, None) => format!("Record {}", if is_buy { "purchase" } else { "sale" }),
        };
        let is_ready = entered.is_some() && broken.is_none() && foreign_money(&symbol).is_none();
        let submit = usable(wide(p.text, p.back, label, act(App::record_trade)), is_ready);
        let body = column()
            .gap(8.0)
            .pad_xy(12.0, 10.0)
            .child(head)
            .child(sided)
            .child(fields)
            .child(text(note).flows().size(11.0).color(p.muted))
            .child(submit)
            .maybe(self.form_links(&symbol, &ticker, &all, &others));
        self.section(Section::Form, title, 0, Vec::new(), Some(body)).id(FORM_AT)
    }

    /// What else can be done with the trade or the symbol.
    fn form_links(&self, symbol: &str, ticker: &str, all: &[Trade], others: &[Trade]) -> Option<View> {
        let p = &self.palette;
        let own = &self.portfolio.form;
        let link = |label: String, on: Act| {
            let own = row().height(30.0).centered().grow().round(6.0).ring(p.border).hover_back(p.hover).size(12.0);
            own.child(text(label)).press(on)
        };
        let remove = |label: String, what: String, ids: Vec<String>| {
            let is_asking = own.confirming.as_ref() == Some(&what);
            let label = if is_asking { "Press again to delete".to_string() } else { label };
            let view = link(label, act(move |app| app.delete_trades(what.clone(), ids.clone())));
            if is_asking {
                view.back(p.down).hover_back(p.down).color(Color::rgb(0xffffff))
            } else {
                view.color(p.down_text)
            }
        };
        let mut links = Vec::new();
        if let Some(trade) = &own.editing {
            let target = own.target.clone();
            links.push(link("Cancel".to_string(), act(move |app| app.edit_trade(target.clone(), None))));
            links.push(if self.breaks(all, others).is_some() {
                usable(remove("Sold later, so it can’t go".to_string(), String::new(), Vec::new()), false).grow()
            } else {
                remove("Delete trade".to_string(), trade.id.clone(), vec![trade.id.clone()])
            });
        } else {
            let on_chart = &self.active().settings.symbol;
            if symbol != on_chart {
                let opened = symbol.to_string();
                links.push(link("Open chart".to_string(), act(move |app| app.select_symbol(&opened))));
            }
            let here = self.portfolio.trades().iter().filter(|t| t.symbol == symbol);
            let ids: Vec<String> = here.map(|t| t.id.clone()).collect();
            if !ids.is_empty() && self.portfolios().len() > 1 {
                let moved = symbol.to_string();
                links.push(link(format!("Move {ticker} to…"), act(|_| {})).press_at(move |area| {
                    let ((x, y), moved) = (below(area), moved.clone());
                    act(move |app| app.open_menu(x, y, app.move_items(&moved)))
                }));
            }
            match ids.len() {
                0 => {}
                1 => links.push(remove(format!("Delete the {ticker} trade"), symbol.to_string(), ids)),
                n => links.push(remove(format!("Delete all {n} {ticker} trades"), symbol.to_string(), ids)),
            }
        }
        let mut out = column().gap(6.0);
        let has_any = !links.is_empty();
        let mut links = links.into_iter();
        while let Some(first) = links.next() {
            out = out.child(row().gap(6.0).child(first).maybe(links.next()));
        }
        has_any.then_some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairs_priced_in_something_else_than_dollars_are_told_apart() {
        assert_eq!(foreign_money("BINANCE:BTCUSDT"), None);
        assert_eq!(foreign_money("BINANCE:ETHUSDC.P"), None);
        assert_eq!(foreign_money("NASDAQ:AAPL"), None);
        assert_eq!(foreign_money("BINANCE:ETHBTC").as_deref(), Some("BTC"));
        assert_eq!(foreign_money("BINANCE:XYZ").as_deref(), Some("another currency"));
    }
}
