use crate::read::{is_symbol_id, number, object, optional, short_text};
use tickr_base::date::Time;
use tickr_base::json::Json;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Buy,
    Sell,
}

impl Side {
    pub fn sign(self) -> f64 {
        if self == Side::Buy { 1.0 } else { -1.0 }
    }

    pub fn other(self) -> Side {
        if self == Side::Buy { Side::Sell } else { Side::Buy }
    }

    pub fn text(self) -> &'static str {
        if self == Side::Buy { "buy" } else { "sell" }
    }

    pub fn read(v: &Json) -> Option<Side> {
        match v.text()? {
            "buy" => Some(Side::Buy),
            "sell" => Some(Side::Sell),
            _ => None,
        }
    }
}

/// How an order waits. Each has just the prices it needs.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Market,
    Limit(f64),
    Stop(f64),
    /// How far it stays behind the price, and where it is now.
    Trailing {
        by: f64,
        level: f64,
    },
}

impl Kind {
    fn text(self) -> &'static str {
        match self {
            Kind::Market => "market",
            Kind::Limit(_) => "limit",
            Kind::Stop(_) => "stop",
            Kind::Trailing { .. } => "trailing",
        }
    }

    pub fn price(self) -> Option<f64> {
        match self {
            Kind::Market => None,
            Kind::Limit(price) | Kind::Stop(price) | Kind::Trailing { level: price, .. } => Some(price),
        }
    }
}

/// What a person asks for.
#[derive(Clone, Debug, PartialEq)]
pub struct Request {
    pub symbol: String,
    pub side: Side,
    pub kind: Kind,
    pub qty: f64,
    pub take_profit: Option<f64>,
    pub stop_loss: Option<f64>,
    pub reduce_only: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Order {
    pub id: String,
    pub request: Request,
    /// The order that is dropped when this one fills.
    pub other: Option<String>,
    pub created: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Position {
    pub symbol: String,
    pub qty: f64,
    pub average: f64,
}

impl Position {
    pub fn profit(&self, price: f64) -> f64 {
        (price - self.average) * self.qty
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Fill {
    pub id: String,
    pub order: String,
    pub symbol: String,
    pub side: Side,
    pub qty: f64,
    pub price: f64,
    pub time: Time,
    pub realized: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Account {
    pub initial_cash: f64,
    pub cash: f64,
    pub positions: Vec<Position>,
    pub orders: Vec<Order>,
    /// Newest first.
    pub fills: Vec<Fill>,
    pub created: f64,
}

pub const DEFAULT_CASH: f64 = 100_000.0;
const FILL_HISTORY: usize = 500;
const MAX_OPEN_ORDERS: usize = 500;
/// How little rounding may put an order over what there is to spend.
const SLACK: f64 = 1e-9;

/// Why an order can't be taken, in words for the person who placed it.
pub type Refused = String;

const NO_PRICE: &str = "No price for this symbol yet. Try again in a moment.";

fn round(v: f64) -> f64 {
    format!("{v:.11e}").parse().unwrap_or(v)
}

fn refuse<T>(message: impl Into<String>) -> Result<T, Refused> {
    Err(message.into())
}

impl Request {
    pub fn read(v: &Json) -> Result<Request, Refused> {
        let positive = |key: &str| number(v.get(key)).filter(|n| *n > 0.0);
        let Some(symbol) = v.get("symbol").text().filter(|s| is_symbol_id(s)) else {
            return refuse("Unknown symbol.");
        };
        let Some(side) = Side::read(v.get("side")) else {
            return refuse("Choose buy or sell.");
        };
        let kind = v.get("type").text().unwrap_or("");
        if !matches!(kind, "market" | "limit" | "stop" | "trailing") {
            return refuse("Choose market, limit, stop or trailing stop.");
        }
        let Some(qty) = positive("qty") else {
            return refuse("The quantity must be more than 0.");
        };
        let kind = match (kind, positive("trail"), positive("price")) {
            ("market", _, _) => Kind::Market,
            ("trailing", Some(by), _) => Kind::Trailing { by, level: f64::NAN },
            ("trailing", None, _) => return refuse("A trailing stop needs a distance to trail by."),
            ("limit", _, Some(price)) => Kind::Limit(price),
            ("stop", _, Some(price)) => Kind::Stop(price),
            (kind, _, None) => return refuse(format!("A {kind} order needs a price.")),
            _ => Kind::Market,
        };
        let bracket = |key: &str| optional(v, key, |v| number(v).filter(|n| *n > 0.0));
        let (Some(take_profit), Some(stop_loss)) = (bracket("takeProfit"), bracket("stopLoss")) else {
            return refuse("Take-profit and stop-loss must be prices.");
        };
        let reduce_only = v.get("reduceOnly") == &Json::Bool(true);
        Ok(Request { symbol: symbol.to_string(), side, kind, qty: round(qty), take_profit, stop_loss, reduce_only })
    }

    pub fn json(&self) -> Json {
        let trail = if let Kind::Trailing { by, .. } = self.kind { Some(by.into()) } else { None };
        object(vec![
            ("symbol", Some(self.symbol.as_str().into())),
            ("side", Some(self.side.text().into())),
            ("type", Some(self.kind.text().into())),
            ("qty", Some(self.qty.into())),
            ("price", self.kind.price().filter(|p| p.is_finite()).map(Json::from)),
            ("trail", trail),
            ("takeProfit", self.take_profit.map(Json::from)),
            ("stopLoss", self.stop_loss.map(Json::from)),
            ("reduceOnly", self.reduce_only.then(|| true.into())),
        ])
    }

    fn is_exit(&self, symbol: &str) -> bool {
        self.symbol == symbol && self.reduce_only && matches!(self.kind, Kind::Limit(_) | Kind::Stop(_))
    }

    fn check_bracket(&self, entry: f64) -> Result<(), Refused> {
        let (gain, loss) = if self.side == Side::Buy { ("above", "below") } else { ("below", "above") };
        if self.take_profit.is_some_and(|p| (p - entry) * self.side.sign() <= 0.0) {
            return refuse(format!("The take-profit must be {gain} the entry."));
        }
        if self.stop_loss.is_some_and(|p| (p - entry) * self.side.sign() >= 0.0) {
            return refuse(format!("The stop-loss must be {loss} the entry."));
        }
        Ok(())
    }
}

impl Order {
    /// The price it fills at now, if it does.
    fn fills_at(&self, price: f64) -> Option<f64> {
        let Request { side, kind, .. } = self.request;
        let reached = match kind {
            Kind::Market => true,
            Kind::Limit(limit) => (limit - price) * side.sign() >= 0.0,
            Kind::Stop(level) | Kind::Trailing { level, .. } => (price - level) * side.sign() >= 0.0,
        };
        reached.then_some(price)
    }

    pub fn json(&self) -> Json {
        let mut out = self.request.json();
        out.set("id", self.id.as_str());
        if let Some(other) = &self.other {
            out.set("oco", other.as_str());
        }
        out.set("created", self.created);
        out
    }

    fn read(v: &Json) -> Option<Order> {
        let mut request = Request::read(v).ok()?;
        if let Kind::Trailing { level, .. } = &mut request.kind {
            *level = number(v.get("price")).filter(|n| *n > 0.0)?;
        }
        Some(Order {
            id: id(v.get("id"))?,
            request,
            other: id(v.get("oco")),
            created: number(v.get("created")).unwrap_or(0.0),
        })
    }
}

fn id(v: &Json) -> Option<String> {
    short_text(v, 64).filter(|t| !t.is_empty())
}

impl Fill {
    fn read(v: &Json) -> Option<Fill> {
        Some(Fill {
            id: id(v.get("id"))?,
            order: v.get("orderId").text().unwrap_or("").to_string(),
            symbol: v.get("symbol").text().filter(|s| is_symbol_id(s))?.to_string(),
            side: Side::read(v.get("side"))?,
            qty: number(v.get("qty"))?,
            price: number(v.get("price"))?,
            time: number(v.get("time"))? as Time,
            realized: number(v.get("realized"))?,
        })
    }

    pub fn json(&self) -> Json {
        object(vec![
            ("id", Some(self.id.as_str().into())),
            ("orderId", Some(self.order.as_str().into())),
            ("symbol", Some(self.symbol.as_str().into())),
            ("side", Some(self.side.text().into())),
            ("qty", Some(self.qty.into())),
            ("price", Some(self.price.into())),
            ("time", Some(self.time.into())),
            ("realized", Some(self.realized.into())),
        ])
    }
}

fn is_same_way(qty: f64, side: Side) -> bool {
    qty * side.sign() > 0.0
}

type Prices<'a> = &'a dyn Fn(&str) -> Option<f64>;

fn closing_side(held: f64) -> Side {
    if held > 0.0 { Side::Sell } else { Side::Buy }
}

fn at_market(symbol: &str, side: Side, qty: f64) -> Request {
    Request {
        symbol: symbol.to_string(),
        side,
        kind: Kind::Market,
        qty: round(qty),
        take_profit: None,
        stop_loss: None,
        reduce_only: false,
    }
}

/// Where a position is closed by itself.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Exits {
    pub take_profit: Option<f64>,
    pub stop_loss: Option<f64>,
}

impl Exits {
    /// An order for each, the one taking the other along when it fills.
    fn orders(self, symbol: &str, side: Side, qty: f64, now: f64, new_id: &mut impl FnMut() -> String) -> Vec<Order> {
        let mut exit = |kind: Kind| Order {
            id: new_id(),
            request: Request { kind, reduce_only: true, ..at_market(symbol, side, qty) },
            other: None,
            created: now,
        };
        let gain = self.take_profit.map(|p| exit(Kind::Limit(p)));
        let loss = self.stop_loss.map(|p| exit(Kind::Stop(p)));
        let mut out: Vec<Order> = gain.into_iter().chain(loss).collect();
        if let [gain, loss] = &mut out[..] {
            (gain.other, loss.other) = (Some(loss.id.clone()), Some(gain.id.clone()));
        }
        out
    }
}

impl Account {
    pub fn new(cash: f64, now: f64) -> Account {
        let (positions, orders, fills) = (Vec::new(), Vec::new(), Vec::new());
        Account { initial_cash: cash, cash, positions, orders, fills, created: now }
    }

    pub fn position(&self, symbol: &str) -> Option<&Position> {
        self.positions.iter().find(|p| p.symbol == symbol)
    }

    fn held(&self, symbol: &str) -> f64 {
        self.position(symbol).map_or(0.0, |p| p.qty)
    }

    pub fn equity(&self, prices: Prices) -> f64 {
        let worth = |p: &Position| p.qty * prices(&p.symbol).unwrap_or(p.average);
        self.positions.iter().fold(self.cash, |total, p| total + worth(p))
    }

    /// What the open orders would add to the positions, at their prices.
    fn reserved(&self, prices: Prices) -> f64 {
        let mut held: Vec<(&str, f64)> = self.positions.iter().map(|p| (p.symbol.as_str(), p.qty)).collect();
        let mut total = 0.0;
        for o in self.orders.iter().map(|o| &o.request).filter(|r| !r.reduce_only) {
            let at = held.iter().position(|h| h.0 == o.symbol).unwrap_or_else(|| {
                held.push((&o.symbol, 0.0));
                held.len() - 1
            });
            let before = held[at].1;
            let after = before + o.side.sign() * o.qty;
            let price = o.kind.price().or_else(|| prices(&o.symbol)).unwrap_or(0.0);
            total += (after.abs() - before.abs()).max(0.0) * price;
            held[at].1 = after;
        }
        total
    }

    fn headroom(&self, prices: Prices) -> f64 {
        let worth = |p: &Position| p.qty.abs() * prices(&p.symbol).unwrap_or(p.average);
        let gross = self.positions.iter().fold(self.reserved(prices), |total, p| total + worth(p));
        self.equity(prices) - gross
    }

    pub fn buying_power(&self, prices: Prices) -> f64 {
        self.headroom(prices).max(0.0)
    }

    pub fn place(&mut self, mut r: Request, id: String, now: f64, prices: Prices) -> Result<&Order, Refused> {
        if self.orders.len() >= MAX_OPEN_ORDERS {
            return refuse(format!("Up to {MAX_OPEN_ORDERS} open orders."));
        }
        let entry = match r.kind {
            Kind::Limit(price) | Kind::Stop(price) => Some(price),
            _ => prices(&r.symbol),
        };
        let Some(entry) = entry else {
            return refuse(NO_PRICE);
        };
        if let Kind::Trailing { by, level } = &mut r.kind {
            *level = round(entry + r.side.sign() * *by);
            if *level <= 0.0 {
                return refuse("The distance must be less than the price.");
            }
        }
        r.check_bracket(entry)?;
        let held = self.held(&r.symbol);
        if r.reduce_only {
            if held == 0.0 || is_same_way(held, r.side) {
                return refuse("There is no position for this to reduce.");
            }
        } else {
            let after = held + r.side.sign() * r.qty;
            if (after.abs() - held.abs()).max(0.0) * entry > self.buying_power(prices) + SLACK {
                return refuse("Not enough buying power for this order.");
            }
        }
        self.orders.push(Order { id, request: r, other: None, created: now });
        Ok(&self.orders[self.orders.len() - 1])
    }

    pub fn modify(&mut self, id: &str, price: f64, prices: Prices) -> Result<&Order, Refused> {
        let Some(at) = self.orders.iter().position(|o| o.id == id) else {
            return refuse("That order is no longer open.");
        };
        let request = self.orders[at].request.clone();
        let moved = match request.kind {
            Kind::Market => return refuse("A market order has no price to move."),
            Kind::Trailing { .. } => return refuse("A trailing stop moves by itself."),
            _ if !price.is_finite() || price <= 0.0 => return refuse("The price must be more than 0."),
            Kind::Limit(_) => Kind::Limit(price),
            Kind::Stop(_) => Kind::Stop(price),
        };
        if !request.reduce_only {
            request.check_bracket(price)?;
        }
        self.orders[at].request.kind = moved;
        let dearer = request.kind.price().is_some_and(|before| price > before);
        if !request.reduce_only && dearer && self.headroom(prices) < -SLACK {
            self.orders[at].request.kind = request.kind;
            return refuse("Not enough buying power for this order.");
        }
        Ok(&self.orders[at])
    }

    pub fn cancel(&mut self, id: &str) -> Result<(), Refused> {
        let before = self.orders.len();
        self.orders.retain(|o| o.id != id);
        if self.orders.len() == before { refuse("That order is no longer open.") } else { Ok(()) }
    }

    fn fill(&mut self, order: &Order, qty: f64, price: f64, id: String, now: Time) -> Fill {
        let Request { symbol, side, .. } = &order.request;
        let held = self.held(symbol);
        let after = round(held + side.sign() * qty);
        self.cash = round(self.cash - side.sign() * qty * price);
        let mut realized = 0.0;
        let at = self.positions.iter().position(|p| p.symbol == *symbol);
        if let Some(p) = at.map(|at| &mut self.positions[at]) {
            if held * side.sign() < 0.0 {
                realized = round((price - p.average) * held.abs().min(qty) * held.signum());
            }
            if after * held < 0.0 {
                p.average = price;
            } else if after.abs() > held.abs() {
                p.average = round((p.average * held.abs() + price * qty) / after.abs());
            }
            p.qty = after;
        } else {
            self.positions.push(Position { symbol: symbol.clone(), qty: after, average: price });
        }
        self.positions.retain(|p| p.qty != 0.0);
        let (order, symbol, side) = (order.id.clone(), symbol.clone(), *side);
        let fill = Fill { id, order, symbol, side, qty, price, time: now, realized };
        self.fills.insert(0, fill.clone());
        self.fills.truncate(FILL_HISTORY);
        fill
    }

    /// Orders that only reduce a position never outlast it, nor ask for more than it is.
    fn tidy_exits(&mut self, symbol: &str) {
        let held = self.held(symbol);
        self.orders.retain_mut(|o| {
            let r = &mut o.request;
            if r.symbol != symbol || !r.reduce_only {
                return true;
            }
            r.qty = r.qty.min(held.abs());
            held != 0.0 && !is_same_way(held, r.side)
        });
    }

    /// Fills what a new price reaches, and says whether a trailing stop moved.
    pub fn on_price(
        &mut self,
        symbol: &str,
        price: f64,
        now: Time,
        mut new_id: impl FnMut() -> String,
    ) -> (Vec<Fill>, bool) {
        let (mut fills, mut moved, mut tidied) = (Vec::new(), false, false);
        let waiting: Vec<String> =
            self.orders.iter().filter(|o| o.request.symbol == symbol).map(|o| o.id.clone()).collect();
        for id in waiting {
            // One filled before it may have taken it along.
            let Some(at) = self.orders.iter().position(|o| o.id == id) else {
                continue;
            };
            // Once a price has filled something, orders that only reduce the position wait for the next one.
            if self.orders[at].request.reduce_only && tidied {
                continue;
            }
            let Some(at_price) = self.orders[at].fills_at(price) else {
                let Request { side, kind, .. } = &mut self.orders[at].request;
                if let Kind::Trailing { by, level } = kind {
                    let nearer = round(price + side.sign() * *by);
                    if (nearer - *level) * side.sign() < 0.0 {
                        *level = nearer;
                        moved = true;
                    }
                }
                continue;
            };
            let order = self.orders.remove(at);
            self.orders.retain(|o| Some(&o.id) != order.other.as_ref());
            let r = &order.request;
            let qty = if r.reduce_only { r.qty.min(self.held(symbol).abs()) } else { r.qty };
            if qty > 0.0 {
                fills.push(self.fill(&order, qty, at_price, new_id(), now));
                let exits = Exits { take_profit: r.take_profit, stop_loss: r.stop_loss };
                self.orders.extend(exits.orders(symbol, r.side.other(), qty, now as f64, &mut new_id));
            }
            self.tidy_exits(symbol);
            tidied = true;
        }
        (fills, moved)
    }

    fn held_in(&self, symbol: &str) -> Result<f64, Refused> {
        self.position(symbol).map_or_else(|| refuse("There is no position in this symbol."), |p| Ok(p.qty))
    }

    /// The order that closes a part of a position, or with 1 all of it.
    pub fn closing(&self, symbol: &str, part: f64) -> Result<Request, Refused> {
        let held = self.held_in(symbol)?;
        if !(part > 0.0 && part <= 1.0) {
            return refuse("Close more than nothing and at most all of it.");
        }
        Ok(Request { reduce_only: true, ..at_market(symbol, closing_side(held), held.abs() * part) })
    }

    /// The order that turns a position the other way round.
    pub fn reversing(&self, symbol: &str) -> Result<Request, Refused> {
        let held = self.held_in(symbol)?;
        Ok(at_market(symbol, closing_side(held), held.abs() * 2.0))
    }

    pub fn exits_of(&self, symbol: &str) -> Exits {
        let mut out = Exits::default();
        for o in self.orders.iter().rev().filter(|o| o.request.is_exit(symbol)) {
            match o.request.kind {
                Kind::Limit(price) => out.take_profit = Some(price),
                Kind::Stop(price) => out.stop_loss = Some(price),
                _ => {}
            }
        }
        out
    }

    /// Puts a take-profit and a stop-loss on the whole position in place of those it has. Without either they go.
    pub fn protect(
        &mut self,
        symbol: &str,
        exits: Exits,
        last: Option<f64>,
        now: f64,
        mut new_id: impl FnMut() -> String,
    ) -> Result<(), Refused> {
        let held = self.held_in(symbol)?;
        let (gain, loss) = if held > 0.0 { ("above", "below") } else { ("below", "above") };
        for (price, name, side, way) in
            [(exits.take_profit, "take-profit", gain, 1.0), (exits.stop_loss, "stop-loss", loss, -1.0)]
        {
            let Some(price) = price else { continue };
            if !(price.is_finite() && price > 0.0) {
                return refuse("Take-profit and stop-loss must be prices.");
            }
            let Some(last) = last else { return refuse(NO_PRICE) };
            if (price - last) * held.signum() * way <= 0.0 {
                return refuse(format!("The {name} must be {side} the price now."));
            }
        }
        let kept = self.orders.iter().filter(|o| !o.request.is_exit(symbol)).count();
        if kept + 2 > MAX_OPEN_ORDERS {
            return refuse(format!("Up to {MAX_OPEN_ORDERS} open orders."));
        }
        self.orders.retain(|o| !o.request.is_exit(symbol));
        self.orders.extend(exits.orders(symbol, closing_side(held), held.abs(), now, &mut new_id));
        Ok(())
    }

    /// Reads a saved account, leaving out the parts of it that can't be right. None when it isn't one at all.
    pub fn read(v: &Json, now: f64) -> Option<Account> {
        let position = |v: &Json| {
            Some(Position {
                symbol: v.get("symbol").text().filter(|s| is_symbol_id(s))?.to_string(),
                qty: number(v.get("qty")).filter(|n| *n != 0.0)?,
                average: number(v.get("avgPrice"))?,
            })
        };
        let whole = ["positions", "orders", "fills"].iter().all(|key| matches!(v.get(key), Json::List(_)));
        if v.get("version") != &Json::Number(1.0) || !whole {
            return None;
        }
        Some(Account {
            initial_cash: number(v.get("initialCash"))?,
            cash: number(v.get("cash"))?,
            positions: v.get("positions").list().iter().filter_map(position).collect(),
            orders: v.get("orders").list().iter().filter_map(Order::read).take(MAX_OPEN_ORDERS).collect(),
            fills: v.get("fills").list().iter().filter_map(Fill::read).take(FILL_HISTORY).collect(),
            created: number(v.get("created")).unwrap_or(now),
        })
    }

    pub fn json(&self) -> Json {
        let position = |p: &Position| {
            object(vec![
                ("symbol", Some(p.symbol.as_str().into())),
                ("qty", Some(p.qty.into())),
                ("avgPrice", Some(p.average.into())),
            ])
        };
        object(vec![
            ("version", Some(1.0.into())),
            ("initialCash", Some(self.initial_cash.into())),
            ("cash", Some(self.cash.into())),
            ("positions", Some(Json::List(self.positions.iter().map(position).collect()))),
            ("orders", Some(Json::List(self.orders.iter().map(Order::json).collect()))),
            ("fills", Some(Json::List(self.fills.iter().map(Fill::json).collect()))),
            ("created", Some(self.created.into())),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: &str = "BINANCE:BTCUSDT";

    fn ids() -> impl FnMut() -> String {
        let mut n = 0;
        move || {
            n += 1;
            format!("id{n}")
        }
    }

    fn fill(a: &mut Account, r: Request, price: f64) {
        a.place(r, format!("o{price}"), 0.0, &|_| Some(price)).expect("placed");
        a.on_price(S, price, 0, ids());
    }

    fn held(qty: f64) -> Account {
        let mut a = Account::new(1000.0, 0.0);
        fill(&mut a, at_market(S, if qty > 0.0 { Side::Buy } else { Side::Sell }, qty.abs()), 100.0);
        a
    }

    fn exits(take_profit: Option<f64>, stop_loss: Option<f64>) -> Exits {
        Exits { take_profit, stop_loss }
    }

    #[test]
    fn a_part_is_closed_and_its_exits_shrink_with_it() {
        let mut a = held(4.0);
        a.protect(S, exits(Some(120.0), Some(90.0)), Some(100.0), 0.0, ids()).expect("protected");
        let part = a.closing(S, 0.25).expect("a part");
        fill(&mut a, part, 110.0);
        assert_eq!((a.held(S), a.fills[0].realized), (3.0, 10.0));
        assert_eq!(a.orders.iter().map(|o| o.request.qty).collect::<Vec<f64>>(), [3.0, 3.0]);
        assert!(a.closing(S, 1.5).is_err() && a.closing(S, 0.0).is_err());
    }

    #[test]
    fn a_position_is_reversed_with_all_the_cash_in_use() {
        let mut a = held(10.0);
        a.protect(S, exits(None, Some(90.0)), Some(100.0), 0.0, ids()).expect("protected");
        let other = a.reversing(S).expect("an order");
        fill(&mut a, other, 105.0);
        assert_eq!((a.held(S), a.fills[0].realized, a.orders.len()), (-10.0, 50.0, 0));
    }

    #[test]
    fn exits_are_put_on_replaced_and_taken_off() {
        let mut a = held(-2.0);
        a.protect(S, exits(Some(80.0), Some(110.0)), Some(100.0), 0.0, ids()).expect("protected");
        a.protect(S, exits(Some(85.0), Some(105.0)), Some(100.0), 0.0, ids()).expect("replaced");
        assert_eq!((a.orders.len(), a.exits_of(S)), (2, exits(Some(85.0), Some(105.0))));
        assert!(a.protect(S, exits(Some(101.0), None), Some(100.0), 0.0, ids()).is_err());
        assert!(a.protect(S, exits(None, Some(99.0)), Some(100.0), 0.0, ids()).is_err());
        assert_eq!(a.exits_of(S), exits(Some(85.0), Some(105.0)));
        a.on_price(S, 84.0, 0, ids());
        assert!(a.positions.is_empty() && a.orders.is_empty());
        let mut a = held(1.0);
        a.protect(S, exits(None, Some(90.0)), Some(100.0), 0.0, ids()).expect("protected");
        a.protect(S, Exits::default(), Some(100.0), 0.0, ids()).expect("taken off");
        assert!(a.orders.is_empty());
    }
}
