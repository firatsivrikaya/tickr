//! Playing past bars again one by one, and trading them with made-up money.

use crate::act::act;
use crate::app::App;
use crate::books::{account_lines, price_text};
use crate::money::{cents, plain, precise, quantity, read_decimal, tone};
use crate::pane::Pane;
use crate::widgets::{View, button, icon_button, icons, input, select};
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::number::{fixed, grouped, number_text, price_precision};
use tickr_chart::chart::TradeMark;
use tickr_shared::paper::{Account, Fill, Kind, Request, Side};
use tickr_ui::{Palette, column, row, text};

const SYMBOL: &str = "REPLAY:X";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum OrderKind {
    #[default]
    Market,
    Limit,
    Stop,
}

/// What is written in the order form.
#[derive(Default)]
struct Ticket {
    kind: OrderKind,
    quantity: String,
    price: String,
    take_profit: String,
    stop_loss: String,
}

pub struct Replay {
    all: Vec<Bar>,
    /// The last bar shown. None until one is picked to begin at.
    at: Option<usize>,
    is_playing: bool,
    speed: u32,
    turn: u64,
    account: Account,
    ticket: Ticket,
    fills: Vec<Fill>,
    last_id: usize,
    error: String,
}

/// The way a price is taken to go within a bar: to the nearer end first, then the other, then to its close.
fn bar_path(b: &Bar) -> [f64; 4] {
    if b.high - b.open <= b.open - b.low { [b.open, b.high, b.low, b.close] } else { [b.open, b.low, b.high, b.close] }
}

/// Fills what a bar reaches, at each order's own price on the way.
pub fn fill_along(account: &mut Account, bar: &Bar, last_id: &mut usize) -> Vec<Fill> {
    let mut fills = Vec::new();
    let mut tick = |account: &mut Account, price: f64| {
        let new_id = || {
            *last_id += 1;
            format!("replay-{last_id}")
        };
        fills.extend(account.on_price(SYMBOL, price, bar.time, new_id).0);
    };
    let [open, rest @ ..] = bar_path(bar);
    let mut at = open;
    tick(account, open);
    for to in rest {
        loop {
            let prices = account.orders.iter().filter_map(|o| o.request.kind.price());
            let between = prices.filter(|p| (p - at) * (to - p) > 0.0);
            let next = between.reduce(|a, b| if (to > at) == (a < b) { a } else { b });
            let Some(next) = next else { break };
            tick(account, next);
            at = next;
        }
        tick(account, to);
        at = to;
    }
    fills
}

/// An amount with its sign, and nothing before one that rounds to zero.
fn signed(v: f64) -> String {
    let c = cents(v);
    let sign = if c > 0.0 {
        "+"
    } else if c < 0.0 {
        "−"
    } else {
        ""
    };
    format!("{sign}{}", plain(c.abs()))
}

impl Replay {
    /// Whether the bar to begin at is still to be picked.
    pub fn is_picking(&self) -> bool {
        self.at.is_none()
    }

    fn last(&self) -> Option<&Bar> {
        self.all.get(self.at?)
    }

    fn result(&self) -> f64 {
        let price = self.last().map(|c| c.close);
        self.account.equity(&|_| price) - self.account.initial_cash
    }

    fn request(&self, side: Side) -> Result<Request, String> {
        let t = &self.ticket;
        let read = |text: &str, name: &str| {
            if text.trim().is_empty() {
                return Ok(None);
            }
            let v = read_decimal(text);
            if v > 0.0 { Ok(Some(v)) } else { Err(format!("Enter a {name} above zero.")) }
        };
        let price = read(&t.price, "price")?;
        let kind = match (t.kind, price) {
            (OrderKind::Market, _) => Kind::Market,
            (OrderKind::Limit, Some(price)) => Kind::Limit(price),
            (OrderKind::Stop, Some(price)) => Kind::Stop(price),
            _ => return Err("Enter a price above zero.".to_string()),
        };
        Ok(Request {
            symbol: SYMBOL.to_string(),
            side,
            kind,
            qty: read(&t.quantity, "quantity")?.ok_or("Enter a quantity above zero.")?,
            take_profit: read(&t.take_profit, "take profit")?,
            stop_loss: read(&t.stop_loss, "stop loss")?,
            reduce_only: false,
        })
    }

    fn place(&mut self, request: Result<Request, String>) -> Result<(), String> {
        let Some(last) = self.last().copied() else { return Ok(()) };
        self.last_id += 1;
        let id = format!("replay-{}", self.last_id);
        self.account.place(request?, id, last.time as f64, &|_| Some(last.close))?;
        self.settle(&last);
        Ok(())
    }

    fn settle(&mut self, last: &Bar) {
        let last_id = &mut self.last_id;
        let new_id = || {
            *last_id += 1;
            format!("replay-{last_id}")
        };
        let (fills, _) = self.account.on_price(SYMBOL, last.close, last.time, new_id);
        self.fills.extend(fills);
    }

    fn marks(&self) -> Vec<TradeMark> {
        let mark = |f: &Fill| {
            let is_buy = f.side == Side::Buy;
            let verb = if is_buy { "Bought" } else { "Sold" };
            let mut lines = vec![format!("{verb} {} at {}", quantity(f.qty), price_text(f.price))];
            if f.realized != 0.0 {
                lines.push(format!("Realized {}", signed(f.realized)));
            }
            TradeMark { time: f.time, is_buy, lines }
        };
        self.fills.iter().map(mark).collect()
    }
}

fn show(pane: &mut Pane) {
    let Some(replay) = &pane.replay else { return };
    let (lines, marks) = (account_lines(&replay.account, SYMBOL), replay.marks());
    pane.chart.set_trades(lines);
    pane.chart.set_trade_marks(marks);
}

impl App {
    pub fn toggle_replay(&mut self, id: u64) {
        let Some(pane) = self.pane_mut(id) else { return };
        if pane.replay.is_some() {
            self.stop_replay(id);
            return;
        }
        let all = pane.chart.bars().to_vec();
        if all.len() < 2 {
            return;
        }
        pane.replay = Some(Replay {
            all,
            at: None,
            is_playing: false,
            speed: 1,
            turn: 0,
            account: Account::new(tickr_shared::paper::DEFAULT_CASH, 0.0),
            ticket: Ticket::default(),
            fills: Vec::new(),
            last_id: 0,
            error: String::new(),
        });
        pane.count_down(false);
        pane.chart.pick_bar(true);
    }

    fn stop_replay(&mut self, id: u64) {
        let Some(pane) = self.pane_mut(id) else { return };
        pane.chart.pick_bar(false);
        let Some(replay) = pane.replay.take() else { return };
        self.replay_result(&replay);
        self.load(id, false);
    }

    fn replay_result(&mut self, replay: &Replay) {
        if replay.fills.is_empty() {
            return;
        }
        let result = replay.result();
        let (cash, count) = (replay.account.initial_cash, replay.fills.len());
        let share = signed(result / cash * 100.0);
        let fills = if count == 1 { "fill" } else { "fills" };
        let detail = format!("{share}% on {}, over {count} {fills}", grouped(&number_text(cash)));
        self.toast(&format!("Replay result: {}", signed(result)), &detail);
    }

    /// Starts from the bar that was picked.
    pub fn begin_replay(&mut self, id: u64, k: usize) {
        let Some(pane) = self.pane_mut(id) else { return };
        let Some(replay) = &mut pane.replay else { return };
        let at = k.min(replay.all.len() - 2);
        replay.at = Some(at);
        let shown = replay.all[..=at].to_vec();
        let close = shown[at].close;
        let cash = replay.account.cash;
        let few = precise(cash / 10.0 / close, 1);
        replay.ticket.quantity = number_text(if close <= cash { 1.0 } else { few });
        let setup = pane.setup();
        pane.chart.set_bars(shown, setup);
        show(pane);
    }

    pub fn step_replay(&mut self, id: u64) {
        if let Some(replay) = self.pane_mut(id).and_then(|p| p.replay.as_mut()) {
            replay.is_playing = false;
        }
        self.next_bar(id);
    }

    fn next_bar(&mut self, id: u64) {
        let Some(pane) = self.pane_mut(id) else { return };
        let Some(replay) = &mut pane.replay else { return };
        let Some(at) = replay.at else { return };
        let Some(bar) = replay.all.get(at + 1).copied() else {
            replay.is_playing = false;
            return;
        };
        replay.at = Some(at + 1);
        let fills = fill_along(&mut replay.account, &bar, &mut replay.last_id);
        replay.fills.extend(fills);
        pane.chart.update(bar);
        show(pane);
    }

    fn play(&mut self, id: u64, is_on: bool) {
        let Some(replay) = self.pane_mut(id).and_then(|p| p.replay.as_mut()) else { return };
        replay.is_playing = is_on;
        replay.turn += 1;
        if is_on {
            let turn = replay.turn;
            self.play_on(id, turn);
        }
    }

    fn play_on(&mut self, id: u64, turn: u64) {
        let playing = move |app: &App| {
            app.pane(id).and_then(|p| p.replay.as_ref()).filter(|r| r.is_playing && r.turn == turn).map(|r| r.speed)
        };
        let Some(speed) = playing(self) else { return };
        self.later(Duration::from_millis(u64::from(1000 / speed)), move |app| {
            if playing(app).is_some() {
                app.next_bar(id);
                app.play_on(id, turn);
            }
        });
    }

    fn trade_replay(&mut self, id: u64, job: impl FnOnce(&mut Replay) -> Result<(), String>) {
        let Some(pane) = self.pane_mut(id) else { return };
        if let Some(replay) = &mut pane.replay {
            replay.error = job(replay).err().unwrap_or_default();
        }
        show(pane);
    }

    /// False when the order isn't one of a replay.
    pub fn move_replay_order(&mut self, id: u64, order: &str, price: f64) -> bool {
        if self.pane(id).is_none_or(|p| p.replay.is_none()) {
            return false;
        }
        self.trade_replay(id, |r| {
            let Some(last) = r.last().copied() else { return Ok(()) };
            let price = fixed(price, price_precision(price)).parse().unwrap_or(price);
            r.account.modify(order, price, &|_| Some(last.close))?;
            r.settle(&last);
            Ok(())
        });
        true
    }

    fn change_ticket(&mut self, id: u64, change: impl FnOnce(&mut Ticket, Option<f64>)) {
        if let Some(replay) = self.pane_mut(id).and_then(|p| p.replay.as_mut()) {
            let last = replay.last().map(|c| c.close);
            change(&mut replay.ticket, last);
        }
    }

    pub fn replay_view(&self, pane: &Pane) -> Option<View> {
        let p = &self.palette;
        let replay = pane.replay.as_ref()?;
        let id = pane.id;
        let shell = column().gap(6.0).pads(6.0, 8.0, 6.0, 14.0).back(p.panel);
        let exit = button(p, "Exit replay", act(move |app| app.stop_replay(id)));
        let Some(at) = replay.at else {
            let hint = text("Click a bar to start the replay from there");
            let bar = row().gap(8.0).child(hint).child(exit);
            return Some(shell.round(10.0).ring(p.border).floats().child(bar));
        };
        let (markup, hint) = if replay.is_playing { (icons::PAUSE, "Pause") } else { (icons::PLAY, "Play") };
        let is_on = !replay.is_playing;
        let speeds = [1, 3, 10, 30].map(|s| (s, format!("{s}×"))).to_vec();
        let speed = select(p, "replay:speed", speeds, &replay.speed, move |app, speed| {
            let Some(replay) = app.pane_mut(id).and_then(|p| p.replay.as_mut()) else { return };
            replay.speed = speed;
            if replay.is_playing {
                app.play(id, true);
            }
        });
        let when = if at + 1 >= replay.all.len() {
            "Caught up to the present".to_string()
        } else {
            self.time_text(pane, replay.all[at].time)
        };
        let bar = row()
            .gap(8.0)
            .child(icon_button(p, markup, hint, act(move |app| app.play(id, is_on))))
            .child(icon_button(p, icons::STEP, "Next bar (Shift+→)", act(move |app| app.step_replay(id))))
            .child(speed.width(70.0).height(30.0))
            .child(text(when).size(12.0).color(p.muted).least_width(150.0))
            .child(row().grow())
            .child(exit);
        Some(shell.line_above(p.border).child(bar).child(self.replay_ticket(p, id, replay)))
    }

    fn replay_ticket(&self, p: &Palette, id: u64, replay: &Replay) -> View {
        type Set = fn(&mut Ticket) -> &mut String;
        let field = |name: &'static str, label: &'static str, value: &str, width: f64, hint: &'static str, set: Set| {
            let typed = input(p, &format!("replay:{name}"), value, move |app, words| {
                app.change_ticket(id, |t, _| *set(t) = words.to_string());
            });
            let typed = typed.placeholder(hint).width(width).height(26.0).figures();
            row().gap(4.0).child(text(label).color(p.muted)).child(typed)
        };
        let t = &replay.ticket;
        let kinds = [(OrderKind::Market, "Market"), (OrderKind::Limit, "Limit"), (OrderKind::Stop, "Stop")];
        let kinds = kinds.map(|(kind, name)| (kind, name.to_string())).to_vec();
        let kind = select(p, "replay:kind", kinds, &t.kind, move |app, kind| {
            app.change_ticket(id, |t, last| {
                t.kind = kind;
                if let Some(last) = last.filter(|_| t.price.is_empty()) {
                    t.price = number_text(last);
                }
            });
        });
        let trade = move |side: Side| {
            act(move |app| {
                app.trade_replay(id, |r| {
                    let request = r.request(side);
                    r.place(request)
                });
            })
        };
        let position = replay.account.position(SYMBOL);
        let last = replay.last().map_or(f64::NAN, |c| c.close);
        let open = position.map_or(0.0, |p| p.profit(last));
        let told = |label: &str, v: f64| {
            let color = tone(p, v).unwrap_or(p.text);
            row().gap(4.0).child(text(label.to_string())).child(text(signed(v)).bold().color(color))
        };
        let state = row().gap(12.0).color(p.muted).figures();
        let state = match position {
            Some(own) => {
                let way = if own.qty > 0.0 { "Long" } else { "Short" };
                let held = format!("{way} {} at {}", quantity(own.qty), price_text(own.average));
                state.child(text(held)).child(told("Open", open))
            }
            None => state.child(text("No position")),
        };
        let has_realized = replay.fills.iter().any(|f| f.realized != 0.0);
        let state = state.maybe(has_realized.then(|| told("Realized", replay.result() - open)));
        let close = position.map(|_| {
            button(
                p,
                "Close position",
                act(move |app| {
                    app.trade_replay(id, |r| {
                        let request = r.account.closing(SYMBOL, 1.0);
                        r.place(request)
                    });
                }),
            )
        });
        let cancel = (!replay.account.orders.is_empty()).then(|| {
            button(
                p,
                "Cancel orders",
                act(move |app| {
                    app.trade_replay(id, |r| {
                        r.account.orders.clear();
                        Ok(())
                    });
                }),
            )
        });
        let fields = row()
            .wraps()
            .gaps(8.0, 6.0)
            .size(12.0)
            .child(field("qty", "Qty", &t.quantity, 64.0, "", |t| &mut t.quantity))
            .child(kind.width(92.0).height(26.0))
            .maybe((t.kind != OrderKind::Market).then(|| field("price", "Price", &t.price, 84.0, "", |t| &mut t.price)))
            .child(field("gain", "Take profit", &t.take_profit, 84.0, "None", |t| &mut t.take_profit))
            .child(field("loss", "Stop loss", &t.stop_loss, 84.0, "None", |t| &mut t.stop_loss))
            .child(button(p, "Buy", trade(Side::Buy)).color(p.up_text))
            .child(button(p, "Sell", trade(Side::Sell)).color(p.down_text))
            .child(state)
            .maybe(close)
            .maybe(cancel);
        let error = (!replay.error.is_empty()).then(|| text(replay.error.clone()).size(12.0).color(p.down_text));
        column().gap(4.0).pads(6.0, 0.0, 0.0, 0.0).line_above(p.border).child(fields).maybe(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bar_fills_orders_at_their_own_prices_on_its_way() {
        let mut account = Account::new(100_000.0, 0.0);
        let entry = Request {
            symbol: SYMBOL.to_string(),
            side: Side::Buy,
            kind: Kind::Limit(98.0),
            qty: 10.0,
            take_profit: Some(103.0),
            stop_loss: Some(90.0),
            reduce_only: false,
        };
        account.place(entry, "a".to_string(), 0.0, &|_| Some(100.0)).expect("an order");
        // Opens at 100, first falls to 97 and then rises to 104.
        let bar = Bar { time: 5, open: 100.0, high: 104.0, low: 97.0, close: 101.0, volume: 1.0, bought: f64::NAN };
        let mut ids = 0;
        let fills = fill_along(&mut account, &bar, &mut ids);
        let told: Vec<(Side, f64)> = fills.iter().map(|f| (f.side, f.price)).collect();
        assert_eq!(told, [(Side::Buy, 98.0), (Side::Sell, 103.0)]);
        assert_eq!(fills[1].realized, 50.0);
        assert!(account.positions.is_empty() && account.orders.is_empty());
    }
}
