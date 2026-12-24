//! The order book as a ladder of prices, with the practice account's orders beside it. Pressing a price trades there.

use crate::act::act;
use crate::app::App;
use crate::menu::item;
use crate::money::{quantity, read_decimal, signed_money, tone};
use crate::panels::{Tab, TradeTab};
use crate::paper_form::small_button;
use crate::widgets::{View, input, note, select, usable, wide};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tickr_base::color::Color;
use tickr_base::number::{format_price, price_precision, round};
use tickr_chart::format::{format_volume, step_precision};
use tickr_feed::Following;
use tickr_feed::depth::{Depth, DepthNews, follow_depth};
use tickr_market::symbol::{Market, market_of, ticker_of};
use tickr_marks::{Align, Baseline, Canvas, Font, Weight};
use tickr_shared::paper::{Kind, Order, Request, Side};
use tickr_ui::{Cursor, DragPhase, Rect, column, drawing, row, text};

/// Binance's prices have at most 8 decimals.
const UNITS: f64 = 1e8;
/// Keeps a price on its own row although steps aren't exact.
const DUST: f64 = 1e-6;
/// A step this small a part of the price has more rows than anyone reads.
const READABLE_STEPS: f64 = 20_000.0;

fn clean(v: f64) -> f64 {
    format!("{v:.11e}").parse().unwrap_or(v)
}

/// The least step between prices of a book.
fn tick_of(book: &Depth) -> f64 {
    let mut tick = 0;
    for (price, _) in book.bids.levels().chain(book.asks.levels()) {
        let mut rest = (price * UNITS).round() as u64;
        while rest > 0 {
            (tick, rest) = (rest, tick % rest);
        }
    }
    tick as f64 / UNITS
}

/// The steps a ladder can have.
fn steps_for(tick: f64, price: f64) -> Vec<f64> {
    let mut out: Vec<f64> = Vec::new();
    let mut scale = 1.0;
    while out.len() < 40 {
        for n in [1.0, 2.0, 5.0] {
            let step = clean(tick * n * scale);
            if !out.is_empty() && step > price / 100.0 {
                return out;
            }
            out.push(step);
        }
        scale *= 10.0;
    }
    out
}

fn starting_step(steps: &[f64], price: f64) -> f64 {
    steps.iter().copied().find(|s| *s >= price / READABLE_STEPS).or(steps.last().copied()).unwrap_or(1.0)
}

/// The row of a price, counted in steps from nothing: at or under it for a bid, at or over it for an ask.
fn level_of(side: Side, price: f64, step: f64) -> i64 {
    if side == Side::Buy { (price / step + DUST).floor() as i64 } else { (price / step - DUST).ceil() as i64 }
}

fn price_at(level: i64, step: f64) -> f64 {
    clean(level as f64 * step)
}

/// How much waits at each row from the top one down. NaN where that isn't known.
fn fill_rows(side: Side, book: &Depth, step: f64, top: i64, count: usize) -> Vec<f64> {
    let is_known = |k: usize| {
        let price = (top - k as i64) as f64 * step;
        if side == Side::Buy { price >= book.low - step * DUST } else { price <= book.high + step * DUST }
    };
    let mut out: Vec<f64> = (0..count).map(|k| if is_known(k) { 0.0 } else { f64::NAN }).collect();
    let levels = if side == Side::Buy { &book.bids } else { &book.asks };
    for (price, qty) in levels.levels() {
        let k = top - level_of(side, price, step);
        if let Some(own) = usize::try_from(k).ok().and_then(|k| out.get_mut(k)) {
            *own += qty;
        }
    }
    out
}

fn middle_of(book: &Depth) -> Option<f64> {
    Some((book.bids.highest()? + book.asks.lowest()?) / 2.0)
}

const ROW: f64 = 20.0;
const RECENTER: Duration = Duration::from_secs(5);
const WHEEL_ROWS: i64 = 3;
pub const ROWS: &str = "ladder:rows";
/// How the width is shared: orders to buy, bids, prices, asks, orders to sell.
const SHARES: [f64; 5] = [1.0, 1.0, 1.15, 1.0, 1.0];

#[derive(Default)]
pub struct Ladder {
    symbol: String,
    following: Following,
    has_book: bool,
    book: Option<Depth>,
    /// The book isn't coming in now.
    is_lost: bool,
    turn: u64,
    steps: Vec<f64>,
    /// None until the book tells what steps there are.
    step: Option<f64>,
    chosen: HashMap<String, f64>,
    /// The level of the first row. None puts the last price in the middle.
    top: Option<i64>,
    count: usize,
    touched: Option<Instant>,
    /// Where the pointer is, down from the first row.
    at: Option<(f64, f64)>,
    qty: String,
    qty_symbol: String,
    is_stop: bool,
    error: String,
}

impl Ladder {
    fn center(&mut self, last: f64, step: f64) {
        let level = round(last / step) as i64;
        let is_seen = self.top.is_some_and(|top| level <= top && level > top - self.count as i64);
        if is_seen || self.at.is_some() {
            self.touched = Some(Instant::now());
        }
        if self.top.is_none() || self.touched.is_none_or(|at| at.elapsed() > RECENTER) {
            self.top = Some(level + self.count as i64 / 2);
        }
    }

    fn scroll(&mut self, rows: i64) {
        if let Some(top) = &mut self.top {
            *top -= rows;
            self.touched = Some(Instant::now());
        }
    }
}

/// The columns' left edges, and the right one of the last.
fn edges(area: Rect) -> [f64; 6] {
    let whole: f64 = SHARES.iter().sum();
    let mut out = [area.x; 6];
    for (k, share) in SHARES.iter().enumerate() {
        out[k + 1] = out[k] + area.w * share / whole;
    }
    out
}

/// What the pointer is on: a row, and which side's orders are there and whether they are the person's own.
#[derive(Clone, Copy, PartialEq)]
struct Spot {
    row: usize,
    side: Side,
    is_own: bool,
}

fn spot_at(x: f64, y: f64, area: Rect, count: usize) -> Option<Spot> {
    let edges = edges(Rect { x: 0.0, y: 0.0, ..area });
    let column = edges.windows(2).position(|e| x >= e[0] && x < e[1])?;
    let row = (y / ROW).floor();
    let is_there = row >= 0.0 && (row as usize) < count && column != 2;
    let side = if column < 2 { Side::Buy } else { Side::Sell };
    is_there.then_some(Spot { row: row as usize, side, is_own: column == 0 || column == 4 })
}

fn words(o: &Order) -> String {
    let r = &o.request;
    let name = match r.kind {
        Kind::Limit(_) => "limit",
        Kind::Stop(_) => "stop",
        Kind::Trailing { .. } => "trailing stop",
        Kind::Market => "market",
    };
    let at = r.kind.price().map_or(String::new(), |v| format!(" @ {}", tickr_base::number::number_text(v)));
    format!("{} {name} {}{at}", if r.side == Side::Buy { "Buy" } else { "Sell" }, quantity(r.qty))
}

impl App {
    fn last_on_ladder(&self) -> Option<f64> {
        let own = &self.ladder;
        self.price_of(&own.symbol).or_else(|| own.book.as_ref().and_then(middle_of))
    }

    /// Follows the book of what is on the chart while the ladder is open.
    pub fn follow_ladder(&mut self) {
        let is_open = self.is_tab_open(Tab::Trade) && self.panels.trade == TradeTab::Ladder;
        let symbol = if is_open { self.active().settings.symbol.clone() } else { String::new() };
        if symbol == self.ladder.symbol {
            return;
        }
        let own = &mut self.ladder;
        let before = std::mem::take(&mut own.following);
        own.turn += 1;
        own.symbol = symbol.clone();
        (own.book, own.is_lost, own.top, own.step, own.at) = (None, false, None, None, None);
        own.error.clear();
        if !symbol.is_empty() && symbol != own.qty_symbol {
            own.qty_symbol = symbol.clone();
            own.qty.clear();
        }
        own.has_book = is_open && market_of(&symbol) == Market::Crypto;
        let (turn, has_book) = (own.turn, own.has_book);
        drop(before);
        if !has_book {
            return;
        }
        let heard = self.mail.gather(move |app, mut all: Vec<Option<Depth>>| {
            let own = &mut app.ladder;
            if own.turn != turn {
                return;
            }
            own.is_lost = matches!(all.last(), Some(None));
            if let Some(book) = all.iter_mut().rev().find_map(Option::take) {
                own.book = Some(book);
            }
        });
        let on = move |news: DepthNews| {
            heard(match news {
                DepthNews::Book(book) => Some(book.clone()),
                DepthNews::Lost => None,
            });
        };
        self.ladder.following = follow_depth(&symbol, true, Arc::new(on));
    }

    /// Fits the rows to the room there is and keeps the last price among them.
    pub fn lay_out_ladder(&mut self) {
        let Some(last) = self.last_on_ladder() else { return };
        let height = self.spots.get(ROWS).map_or(0.0, |area| area.h);
        let own = &mut self.ladder;
        let Some(book) = &own.book else { return };
        let step = *own.step.get_or_insert_with(|| {
            own.steps = steps_for(tick_of(book), last);
            own.chosen.get(&own.symbol).copied().unwrap_or_else(|| starting_step(&own.steps, last))
        });
        let count = ((height / ROW) as usize).max(1);
        if count != own.count {
            own.top = own.top.map(|top| top + (count as i64 - own.count as i64) / 2);
            own.count = count;
        }
        own.center(last, step);
    }

    fn orders_here(&self) -> Vec<&Order> {
        let all = self.books.paper.as_ref().map_or(&[][..], |a| &a.orders);
        all.iter().filter(|o| o.request.symbol == self.ladder.symbol).collect()
    }

    /// The person's orders that wait at a row.
    fn orders_at(&self, at: Spot) -> Vec<&Order> {
        let own = &self.ladder;
        let (Some(step), Some(top)) = (own.step, own.top) else { return Vec::new() };
        let level = top - at.row as i64;
        let is_here = |o: &&Order| {
            let side = o.request.side;
            side == at.side && o.request.kind.price().is_some_and(|price| level_of(side, price, step) == level)
        };
        self.orders_here().into_iter().filter(is_here).collect()
    }

    fn ladder_failed(&mut self, done: Result<(), String>) {
        self.ladder.error = done.err().unwrap_or_default();
    }

    fn place_on_ladder(&mut self, side: Side, kind: Kind) {
        let qty = read_decimal(&self.ladder.qty);
        self.ladder.error.clear();
        if qty.is_nan() || qty <= 0.0 {
            self.ladder.error = "Enter a quantity first.".to_string();
            return;
        }
        let symbol = self.ladder.symbol.clone();
        let (take_profit, stop_loss, reduce_only) = (None, None, false);
        let order = Request { symbol, side, kind, qty, take_profit, stop_loss, reduce_only };
        self.place_order(&order, self.last_on_ladder(), App::ladder_failed);
    }

    fn cancel_on_ladder(&mut self, ids: Vec<String>) {
        self.ladder.error.clear();
        for id in ids {
            self.ask_paper("DELETE", &format!("/orders/{id}"), tickr_base::json::Json::Null, App::ladder_failed);
        }
    }

    fn press_ladder(&mut self, x: f64, y: f64, area: Rect) {
        let Some(at) = spot_at(x, y, area, self.ladder.count) else { return };
        if at.is_own {
            let ids: Vec<String> = self.orders_at(at).iter().map(|o| o.id.clone()).collect();
            if !ids.is_empty() {
                return self.cancel_on_ladder(ids);
            }
        }
        let own = &self.ladder;
        let (Some(step), Some(top), true) = (own.step, own.top, self.books.paper.is_some()) else { return };
        let price = price_at(top - at.row as i64, step);
        let is_stop = own.is_stop || self.mods.ctrl;
        self.place_on_ladder(at.side, if is_stop { Kind::Stop(price) } else { Kind::Limit(price) });
    }

    fn open_ladder_menu(&mut self, x: f64, y: f64) {
        let Some(area) = self.spots.get(ROWS).copied() else { return };
        let own = &self.ladder;
        let (Some(step), Some(top), true) = (own.step, own.top, self.books.paper.is_some()) else { return };
        let Some(Spot { row, side, .. }) = spot_at(x - area.x, y - area.y, area, own.count) else { return };
        let price = price_at(top - row as i64, step);
        let verb = if side == Side::Buy { "Buy" } else { "Sell" };
        let at = format_price(price, step_precision(step));
        let place = |label: String, kind: Kind| item(label, move |app| app.place_on_ladder(side, kind)).into();
        let items = vec![
            place(format!("{verb} limit at {at}"), Kind::Limit(price)),
            place(format!("{verb} stop at {at}"), Kind::Stop(price)),
            place(format!("{verb} at the market"), Kind::Market),
        ];
        self.open_menu(x, y, items);
    }

    fn ladder_note(&self) -> Option<&'static str> {
        let own = &self.ladder;
        if !own.has_book {
            return Some(if market_of(&own.symbol) == Market::Us {
                "There is no price ladder for US stocks. Alpaca’s free feed has only the best bid and ask, not the sizes waiting at every other price. Open a crypto pair to use the ladder."
            } else {
                "No order book is available for this symbol. The ladder works on Binance’s pairs and perpetuals."
            });
        }
        if own.is_lost {
            return Some("Binance’s order book isn’t answering. Reconnecting…");
        }
        own.book.is_none().then_some("Loading the order book…")
    }

    fn ladder_rows(&self, book: &Depth) -> View {
        let p = self.palette;
        let own = &self.ladder;
        let shown = own.step.zip(own.top);
        let (step, top) = shown.unwrap_or((1.0, 0));
        let count = if shown.is_some() { own.count } else { 0 };
        let bids = fill_rows(Side::Buy, book, step, top, count);
        let asks = fill_rows(Side::Sell, book, step, top, count);
        let most = bids.iter().chain(&asks).copied().fold(0.0, f64::max);
        let row_of = |price: f64| top - round(price / step) as i64;
        let last = self.last_on_ladder().map(row_of);
        let entry = self.books.paper.as_ref().and_then(|a| a.position(&own.symbol)).map(|held| row_of(held.average));
        let digits = step_precision(step);
        let prices: Vec<String> = (0..count).map(|k| format_price(price_at(top - k as i64, step), digits)).collect();
        // Row, side, whether one of them is no limit order, and how many are to be traded.
        let mut chips: Vec<(i64, Side, bool, f64)> = Vec::new();
        for o in self.orders_here() {
            let (Some(price), side) = (o.request.kind.price(), o.request.side) else { continue };
            let k = top - level_of(side, price, step);
            let is_stop = !matches!(o.request.kind, Kind::Limit(_));
            match chips.iter_mut().find(|c| (c.0, c.1) == (k, side)) {
                Some(chip) => (chip.2, chip.3) = (chip.2 || is_stop, chip.3 + o.request.qty),
                None => chips.push((k, side, is_stop, o.request.qty)),
            }
        }
        let area = self.spots.get(ROWS).copied();
        let pointed = own.at.zip(area).and_then(|((x, y), area)| spot_at(x, y, area, count));
        let hint = pointed.and_then(|at| {
            let all: Vec<String> = self.orders_at(at).into_iter().map(words).collect();
            if at.is_own {
                return (!all.is_empty()).then(|| format!("{}\nClick to cancel", all.join("\n")));
            }
            let sizes = if at.side == Side::Buy { &bids } else { &asks };
            sizes[at.row].is_nan().then(|| "Binance’s snapshot doesn’t reach this price".to_string())
        });
        let is_lost = own.is_lost;
        let draw = move |c: &mut Canvas, area: Rect, pointer: Option<(f64, f64)>| {
            c.save();
            c.pen.alpha = if is_lost { 0.4 } else { 1.0 };
            let x = edges(area);
            let y = |k: usize| area.y + k as f64 * ROW;
            let height = count as f64 * ROW;
            c.fill_with(p.hover);
            c.rect(x[2], area.y, x[3] - x[2], height);
            if let Some(at) = pointer.and_then(|(px, py)| spot_at(px - area.x, py - area.y, area, count)) {
                let column = match (at.side, at.is_own) {
                    (Side::Buy, true) => 0,
                    (Side::Buy, false) => 1,
                    (Side::Sell, false) => 3,
                    (Side::Sell, true) => 4,
                };
                c.fill_with(p.active);
                c.rect(x[column], y(at.row), x[column + 1] - x[column], ROW);
            }
            c.fill_with(p.up.faded(0.3));
            for (k, size) in bids.iter().enumerate().filter(|(_, size)| **size > 0.0) {
                let w = (size / most * (x[2] - x[1])).round();
                c.rect(x[2] - w, y(k), w, ROW);
            }
            c.fill_with(p.down.faded(0.3));
            for (k, size) in asks.iter().enumerate().filter(|(_, size)| **size > 0.0) {
                c.rect(x[3], y(k), (size / most * (x[4] - x[3])).round(), ROW);
            }
            let is_row = |k: Option<i64>| k.and_then(|k| usize::try_from(k).ok()).filter(|k| *k < count);
            if let Some(k) = is_row(entry) {
                c.fill_with(p.accent);
                c.rect(x[2], y(k), 3.0, ROW);
            }
            let last = is_row(last);
            if let Some(k) = last {
                c.fill_with(p.text);
                c.rect(x[2], y(k), x[3] - x[2], ROW);
            }
            c.pen.baseline = Baseline::Middle;
            c.pen.font = Font { face: tickr_marks::Face::Figures, ..Font::new(11.0) };
            let line = |k: usize| y(k) + ROW / 2.0;
            let words = |size: f64| if size.is_nan() { "·".to_string() } else { format_volume(size) };
            c.fill_with(p.text);
            c.pen.align = Align::Right;
            for (k, size) in bids.iter().enumerate().filter(|(_, size)| **size != 0.0) {
                c.write(&words(*size), x[2] - 4.0, line(k));
            }
            c.pen.align = Align::Left;
            for (k, size) in asks.iter().enumerate().filter(|(_, size)| **size != 0.0) {
                c.write(&words(*size), x[3] + 4.0, line(k));
            }
            c.pen.align = Align::Center;
            c.fill_with(p.muted);
            let middle = (x[2] + x[3]) / 2.0;
            for (k, price) in prices.iter().enumerate().filter(|(k, _)| Some(*k) != last) {
                c.write(price, middle, line(k));
            }
            for (k, side, is_stop, qty) in &chips {
                let Some(k) = is_row(Some(*k)) else { continue };
                let column = if *side == Side::Buy { 0 } else { 4 };
                let (left, width) = (x[column] + 2.0, x[column + 1] - x[column] - 4.0);
                c.fill_with(if *is_stop { p.down } else { p.up });
                c.begin();
                c.round_rect(left, y(k) + 1.0, width, ROW - 2.0, 4.0);
                c.fill();
                c.save();
                c.clip_rect(left, y(k), width, ROW);
                c.fill_with(Color::rgb(0xffffff));
                c.write(&format!("× {}", quantity(*qty)), left + width / 2.0, line(k));
                c.restore();
            }
            c.pen.font.weight = Weight::Bold;
            if let Some(k) = last {
                c.fill_with(p.back);
                c.write(&prices[k], middle, line(k));
            }
            c.restore();
        };
        let own = drawing(draw).grow().id(ROWS).line_above(p.border).line_below(p.border);
        own.when(hint.is_some(), |n| n.hint(hint.unwrap_or_default()))
            .cursor(Cursor::Hand)
            .hover(|at| Some(act(move |app| app.ladder.at = at)))
            .wheel(|_, _, dy| act(move |app| app.ladder.scroll(dy.signum() as i64 * WHEEL_ROWS)))
            .menu(|x, y| act(move |app| app.open_ladder_menu(x, y)))
            .drag(|d| (d.phase == DragPhase::Click).then(|| act(move |app| app.press_ladder(d.x, d.y, d.area))))
    }

    fn ladder_ticket(&self) -> Option<View> {
        let p = &self.palette;
        let account = self.books.paper.as_ref()?;
        let own = &self.ladder;
        let position = account.position(&own.symbol);
        let held = position.map_or("No position".to_string(), |held| {
            let way = if held.qty > 0.0 { "Long" } else { "Short" };
            let price = format_price(held.average, price_precision(held.average));
            format!("{way} {} @ {price}", quantity(held.qty))
        });
        let held = text(held).color(position.map_or(p.text, |held| p.change(held.qty)));
        let gain = position.zip(self.last_on_ladder()).map(|(held, last)| held.profit(last));
        let gain = gain.map(|v| text(signed_money(v)).color(tone(p, v).unwrap_or(p.text)));
        let kind = |is_stop: bool| {
            let is_on = own.is_stop == is_stop;
            let (name, hint) = if is_stop {
                ("Stop", "Clicking a price places a stop order, as Ctrl+click does")
            } else {
                ("Limit", "Clicking a price places a limit order")
            };
            let own = row().height(28.0).pad_xy(8.0, 0.0).centered().round(6.0).ring(p.border).size(12.0);
            let own = if is_on { own.back(p.active) } else { own.color(p.muted).hover_back(p.hover) };
            own.child(text(name)).hint(hint).press(act(move |app| app.ladder.is_stop = is_stop))
        };
        let qty = input(p, "ladder:qty", &own.qty, |app, words| app.ladder.qty = words.to_string());
        let ticket = row()
            .gap(6.0)
            .child(text("Quantity").size(11.0).color(p.muted))
            .child(qty.height(28.0).size(12.0).grow().shrink())
            .child(kind(false))
            .child(kind(true));
        let white = Color::rgb(0xffffff);
        let market = |label, side: Side, back| {
            wide(back, white, label, act(move |app| app.place_on_ladder(side, Kind::Market))).height(28.0).grow()
        };
        let plain = |label, hint, on| {
            row().grow().child(small_button(p, label, on).height(28.0).size(12.0).ring(p.border).hint(hint).grow())
        };
        let flatten = act(|app| {
            app.ladder.error.clear();
            let symbol = app.ladder.symbol.clone();
            app.close_position(&symbol, App::ladder_failed);
        });
        let cancel = act(|app| {
            let ids = app.orders_here().iter().map(|o| o.id.clone()).collect();
            app.cancel_on_ladder(ids);
        });
        let flatten = plain("Flatten", "Close the position at the market", flatten);
        let cancel = plain("Cancel all", "Cancel every order on this symbol", cancel);
        let error = (!own.error.is_empty()).then(|| text(own.error.clone()).flows().size(12.0).color(p.down_text));
        let view = column()
            .gap(6.0)
            .pad_xy(12.0, 8.0)
            .size(12.0)
            .figures()
            .maybe(error)
            .child(row().child(held).child(row().grow()).maybe(gain))
            .child(ticket)
            .child(row().gap(6.0).child(market("Buy market", Side::Buy, p.up)).child(market(
                "Sell market",
                Side::Sell,
                p.down,
            )))
            .child(
                row()
                    .gap(6.0)
                    .child(usable(flatten, position.is_some()).grow())
                    .child(usable(cancel, !self.orders_here().is_empty()).grow()),
            );
        Some(view)
    }

    pub fn ladder_view(&self) -> View {
        let p = &self.palette;
        let own = &self.ladder;
        let step = own.step.map(|step| {
            let all = own.steps.iter().map(|s| (*s, format_price(*s, step_precision(*s)))).collect();
            let set = |app: &mut App, step: f64| {
                let own = &mut app.ladder;
                own.chosen.insert(own.symbol.clone(), step);
                (own.step, own.top) = (Some(step), None);
            };
            select(p, "ladder:step", all, &step, set).height(28.0).size(12.0).hint("Price step")
        });
        let center = small_button(p, "Center", act(|app| app.ladder.top = None)).height(28.0).size(12.0).ring(p.border);
        let bar = own.has_book.then(|| {
            let name = text(ticker_of(&own.symbol).to_string()).bold().grow().shrink();
            row().gap(6.0).pad_xy(12.0, 6.0).child(name).maybe(step).child(center.hint("Center on the last price"))
        });
        let said = self.ladder_note().map(|words| row().pad(12.0).child(note(p, words)));
        let rows = own.book.as_ref().map(|book| self.ladder_rows(book));
        let has_rows = rows.is_some();
        let ticket = if own.has_book { self.ladder_ticket() } else { None };
        column().grow().maybe(bar).maybe(said).maybe(rows).when(!has_rows, |n| n.child(row().grow())).maybe(ticket)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(bids: &[(f64, f64)], asks: &[(f64, f64)], low: f64, high: f64) -> Depth {
        Depth { bids: bids.iter().copied().collect(), asks: asks.iter().copied().collect(), time: 0, low, high }
    }

    const ALL: (f64, f64) = (f64::NEG_INFINITY, f64::INFINITY);

    #[test]
    fn the_step_between_prices_comes_from_the_book() {
        let own = book(&[(45376.8, 1.0), (45376.75, 1.0)], &[(45377.1, 1.0)], ALL.0, ALL.1);
        assert_eq!(tick_of(&own), 0.05);
        assert_eq!(tick_of(&book(&[(0.00001234, 1.0)], &[(0.00001235, 1.0)], ALL.0, ALL.1)), 0.00000001);
        assert_eq!((middle_of(&own), middle_of(&book(&[(99.0, 1.0)], &[], ALL.0, ALL.1))), (Some(45376.95), None));
    }

    #[test]
    fn it_starts_on_a_step_whose_rows_can_be_read() {
        let steps = steps_for(0.01, 45_000.0);
        assert_eq!((&steps[..5], steps.last()), (&[0.01, 0.02, 0.05, 0.1, 0.2][..], Some(&200.0)));
        assert_eq!(starting_step(&steps, 45_000.0), 5.0);
        assert_eq!(starting_step(&steps_for(0.01, 56.0), 56.0), 0.01);
    }

    #[test]
    fn bids_go_down_to_a_row_and_asks_up() {
        let own = book(
            &[(100.4, 1.0), (100.0, 2.0), (99.9, 4.0)],
            &[(100.6, 8.0), (101.0, 16.0), (101.1, 32.0)],
            ALL.0,
            ALL.1,
        );
        assert_eq!(fill_rows(Side::Buy, &own, 1.0, 102, 4), [0.0, 0.0, 3.0, 4.0]);
        assert_eq!(fill_rows(Side::Sell, &own, 1.0, 102, 4), [32.0, 24.0, 0.0, 0.0]);
        let own = book(&[(99.0, 1.0)], &[(101.0, 1.0)], 98.5, 101.5);
        let known = |side| fill_rows(side, &own, 1.0, 102, 5).iter().map(|v| !v.is_nan()).collect::<Vec<bool>>();
        assert_eq!(known(Side::Buy), [true, true, true, true, false]);
        assert_eq!(known(Side::Sell), [false, true, true, true, true]);
    }

    #[test]
    fn a_price_stays_on_its_own_row() {
        for k in 1..2000 {
            let price: f64 = format!("{:.2}", f64::from(k) * 0.07).parse().expect("a price");
            for side in [Side::Buy, Side::Sell] {
                assert_eq!(price_at(level_of(side, price, 0.01), 0.01), price);
            }
        }
    }
}
