use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::Time;

const NAN: f64 = f64::NAN;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Long,
    Short,
}

impl Side {
    pub fn sign(self) -> f64 {
        if self == Side::Long { 1.0 } else { -1.0 }
    }

    fn other(self) -> Side {
        if self == Side::Long { Side::Short } else { Side::Long }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Quantity {
    Fixed,
    PercentOfEquity,
    Cash,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Commission {
    Percent,
    PerContract,
    PerOrder,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Config {
    pub initial_capital: f64,
    pub quantity: Quantity,
    pub quantity_value: f64,
    pub pyramiding: f64,
    pub commission: Commission,
    pub commission_value: f64,
    pub slippage: f64,
    pub process_on_close: bool,
    pub magnify: bool,
    pub risk_free_rate: f64,
}

impl Default for Config {
    fn default() -> Config {
        Config {
            initial_capital: 1_000_000.0,
            quantity: Quantity::Fixed,
            quantity_value: 1.0,
            pyramiding: 0.0,
            commission: Commission::Percent,
            commission_value: 0.0,
            slippage: 0.0,
            process_on_close: false,
            magnify: false,
            risk_free_rate: 2.0,
        }
    }
}

/// An order to open or add to a position. Prices that weren't given are NaN.
#[derive(Clone, Debug)]
pub struct Order {
    pub id: Arc<str>,
    pub side: Side,
    pub qty: f64,
    pub limit: f64,
    pub stop: f64,
    pub comment: Arc<str>,
    /// `strategy.order()` nets against the position without `strategy.entry()`'s pyramiding and reversal rules.
    pub raw: bool,
}

#[derive(Clone, Debug)]
pub struct Exit {
    pub id: Arc<str>,
    /// Empty for every entry.
    pub from_entry: Arc<str>,
    pub qty_percent: f64,
    pub profit: f64,
    pub loss: f64,
    pub limit: f64,
    pub stop: f64,
    pub trail_price: f64,
    pub trail_points: f64,
    pub trail_offset: f64,
    pub comment: Arc<str>,
}

#[derive(Clone, Copy, Debug)]
pub struct Loss {
    pub value: f64,
    pub percent: bool,
}

const NO_LOSS_LIMIT: Loss = Loss { value: f64::INFINITY, percent: false };

impl Loss {
    fn reached(self, from: f64, to: f64) -> bool {
        from - to >= if self.percent { from * self.value / 100.0 } else { self.value }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Risk {
    pub allow_entry_in: Option<Side>,
    pub max_position_size: f64,
    pub max_drawdown: Loss,
    pub max_intraday_loss: Loss,
    pub max_intraday_filled_orders: f64,
    pub max_cons_loss_days: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Closing {
    pub id: Arc<str>,
    pub comment: Arc<str>,
    pub bar: usize,
    pub time: Time,
    pub price: f64,
    pub profit: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Trade {
    pub entry_id: Arc<str>,
    pub entry_comment: Arc<str>,
    pub side: Side,
    pub qty: f64,
    pub entry_bar: usize,
    pub entry_time: Time,
    pub entry_price: f64,
    pub commission: f64,
    /// None while it is open.
    pub exit: Option<Closing>,
}

impl Trade {
    pub fn profit(&self) -> f64 {
        self.exit.as_ref().map_or(0.0, |e| e.profit)
    }
}

/// A trailing stop once the price has gone far enough: the best price since.
#[derive(Clone, Debug)]
struct Trail {
    exit: Arc<str>,
    best: Option<f64>,
}

#[derive(Clone, Debug)]
struct Open {
    key: u64,
    trade: Trade,
    trails: Vec<Trail>,
}

/// An order that was filled, to be marked on the chart.
#[derive(Clone, Debug, PartialEq)]
pub struct Fill {
    pub price: f64,
    pub side: Side,
    pub text: Arc<str>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Metrics {
    pub initial_capital: f64,
    pub net_profit: f64,
    pub net_profit_percent: f64,
    pub open_profit: f64,
    pub gross_profit: f64,
    pub gross_loss: f64,
    pub profit_factor: f64,
    pub trades: usize,
    pub wins: usize,
    pub losses: usize,
    pub win_rate: f64,
    pub average_trade: f64,
    pub average_win: f64,
    pub average_loss: f64,
    pub largest_win: f64,
    pub largest_loss: f64,
    pub max_drawdown: f64,
    pub max_drawdown_percent: f64,
    pub commission: f64,
    pub average_bars: f64,
    pub buy_and_hold_percent: f64,
    pub risk_free_rate: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Halt {
    Day,
    All,
}

/// Where along a bar's path a price is met: how far the price has travelled by then, and the price it is met at.
type Hit = (f64, f64);

/// The way a price is taken to go when only the bar is known: open to the nearer extreme, then the other, then the close.
fn path(b: &Bar) -> [f64; 4] {
    let (first, second) = if b.high - b.open <= b.open - b.low { (b.high, b.low) } else { (b.low, b.high) };
    [b.open, first, second, b.close]
}

fn reach(path: &[f64; 4], level: f64, up: bool) -> Option<Hit> {
    if !level.is_finite() {
        return None;
    }
    if if up { path[0] >= level } else { path[0] <= level } {
        return Some((0.0, path[0]));
    }
    let mut travelled = 0.0;
    for w in path.windows(2) {
        let (a, b) = (w[0], w[1]);
        if if up { a < level && b >= level } else { a > level && b <= level } {
            return Some((travelled + (level - a).abs(), level));
        }
        travelled += (b - a).abs();
    }
    None
}

#[derive(Clone, Copy, Debug)]
enum Doing {
    /// Fills the order with this key.
    Enter(u64),
    /// Closes the trade with this key by the exit in this place.
    Leave(u64, usize),
}

pub struct Broker {
    pub config: Config,
    pub risk: Risk,
    /// Filled on the bar at hand.
    pub fills: Vec<Fill>,
    keys: u64,
    pending: Vec<(u64, Order)>,
    exits: Vec<Exit>,
    /// Entries to close at the next chance. None closes everything.
    closing: Vec<(Option<Arc<str>>, Arc<str>)>,
    open: Vec<Open>,
    closed: Vec<Trade>,
    equity_curve: Vec<(Time, f64)>,
    net_profit: f64,
    commission: f64,
    last_close: f64,
    first_open: f64,
    mintick: f64,
    bar: usize,
    time: Time,
    halted: Option<Halt>,
    day: Option<i64>,
    day_equity: f64,
    day_orders: f64,
    loss_days: f64,
    peak: f64,
    magnified_from: Option<Time>,
}

impl Broker {
    pub fn new(config: Config) -> Broker {
        let risk = Risk {
            allow_entry_in: None,
            max_position_size: f64::INFINITY,
            max_drawdown: NO_LOSS_LIMIT,
            max_intraday_loss: NO_LOSS_LIMIT,
            max_intraday_filled_orders: f64::INFINITY,
            max_cons_loss_days: f64::INFINITY,
        };
        Broker {
            config,
            risk,
            fills: Vec::new(),
            keys: 0,
            pending: Vec::new(),
            exits: Vec::new(),
            closing: Vec::new(),
            open: Vec::new(),
            closed: Vec::new(),
            equity_curve: Vec::new(),
            net_profit: 0.0,
            commission: 0.0,
            last_close: NAN,
            first_open: NAN,
            mintick: 0.01,
            bar: 0,
            time: 0,
            halted: None,
            day: None,
            day_equity: NAN,
            day_orders: 0.0,
            loss_days: 0.0,
            peak: config.initial_capital,
            magnified_from: None,
        }
    }

    pub fn open_trades(&self) -> impl ExactSizeIterator<Item = &Trade> {
        self.open.iter().map(|o| &o.trade)
    }

    pub fn closed_trades(&self) -> &[Trade] {
        &self.closed
    }

    pub fn equity_curve(&self) -> &[(Time, f64)] {
        &self.equity_curve
    }

    pub fn magnified_from(&self) -> Option<Time> {
        self.magnified_from
    }

    pub fn position_size(&self) -> f64 {
        self.open_trades().map(|t| t.side.sign() * t.qty).sum()
    }

    pub fn position_average_price(&self) -> f64 {
        let qty: f64 = self.open_trades().map(|t| t.qty).sum();
        if qty == 0.0 { NAN } else { self.open_trades().map(|t| t.entry_price * t.qty).sum::<f64>() / qty }
    }

    pub fn open_profit(&self) -> f64 {
        self.open_trades().map(|t| (self.last_close - t.entry_price) * t.qty * t.side.sign()).sum()
    }

    pub fn net_profit(&self) -> f64 {
        self.net_profit
    }

    pub fn equity(&self) -> f64 {
        let open = if self.last_close.is_finite() { self.open_profit() } else { 0.0 };
        self.config.initial_capital + self.net_profit + open
    }

    /// An order with the id of one still waiting takes its place.
    pub fn enter(&mut self, order: Order) {
        if self.halted.is_none() {
            self.pending.retain(|(_, o)| o.id != order.id);
            self.keys += 1;
            self.pending.push((self.keys, order));
        }
    }

    pub fn exit(&mut self, exit: Exit) {
        if self.halted.is_none() {
            self.exits.retain(|x| x.id != exit.id);
            self.exits.push(exit);
        }
    }

    /// Closes what an entry opened, or everything.
    pub fn close(&mut self, id: Option<Arc<str>>, comment: Arc<str>) {
        self.closing.push((id, comment));
    }

    /// Drops an order that waits, or all of them.
    pub fn cancel(&mut self, id: Option<&str>) {
        self.pending.retain(|(_, o)| id.is_some_and(|id| *o.id != *id));
        self.exits.retain(|x| id.is_some_and(|id| *x.id != *id));
    }

    /// Fills what waits along a bar that has closed, before the script sees it.
    pub fn open_bar(&mut self, b: &Bar, index: usize, mintick: f64, day: i64, intrabars: &[Bar]) {
        self.fills.clear();
        (self.bar, self.time, self.mintick) = (index, b.time, mintick);
        if !self.first_open.is_finite() {
            self.first_open = b.open;
        }
        if self.day != Some(day) {
            self.new_day(day, b.open);
        }
        self.market_fills(b.open);
        self.intrabar_fills(b, intrabars);
    }

    pub fn close_bar(&mut self, b: &Bar) {
        if self.config.process_on_close {
            self.market_fills(b.close);
        }
        self.last_close = b.close;
        self.check_losses(b.close);
        self.equity_curve.push((b.time, self.equity()));
    }

    fn new_day(&mut self, day: i64, price: f64) {
        let equity = self.equity();
        if self.day.is_some() {
            self.loss_days = if equity < self.day_equity { self.loss_days + 1.0 } else { 0.0 };
        }
        (self.day, self.day_equity, self.day_orders) = (Some(day), equity, 0.0);
        if self.halted == Some(Halt::Day) {
            self.halted = None;
        }
        if self.loss_days >= self.risk.max_cons_loss_days {
            self.halt(Halt::All, price, "Max consecutive loss days");
        }
    }

    fn check_losses(&mut self, price: f64) {
        let equity = self.equity();
        self.peak = self.peak.max(equity);
        if self.risk.max_drawdown.reached(self.peak, equity) {
            self.halt(Halt::All, price, "Max drawdown");
        } else if self.risk.max_intraday_loss.reached(self.day_equity, equity) {
            self.halt(Halt::Day, price, "Max intraday loss");
        }
    }

    fn count(&mut self, price: f64) {
        self.day_orders += 1.0;
        if self.day_orders >= self.risk.max_intraday_filled_orders {
            self.halt(Halt::Day, price, "Max intraday filled orders");
        }
    }

    fn halt(&mut self, until: Halt, price: f64, reason: &str) {
        if self.halted != Some(Halt::All) {
            self.halted = Some(until);
        }
        self.pending.clear();
        self.exits.clear();
        self.closing.clear();
        self.close_trades(None, price, &reason.into(), &"".into());
    }

    fn market_fills(&mut self, price: f64) {
        // A halt on the way forgets the rest of what was asked to close, having closed everything itself.
        for (id, comment) in std::mem::take(&mut self.closing) {
            let exit = id.clone().unwrap_or_else(|| "Close all".into());
            if self.close_trades(id.as_deref(), price, &exit, &comment) {
                self.count(price);
            }
        }
        let (market, waiting) = std::mem::take(&mut self.pending)
            .into_iter()
            .partition(|(_, o)| !o.limit.is_finite() && !o.stop.is_finite());
        self.pending = waiting;
        let market: Vec<(u64, Order)> = market;
        for (_, order) in market {
            let slipped = price + order.side.sign() * self.config.slippage * self.mintick;
            self.fill(&order, slipped);
        }
    }

    /// Goes along the smaller bars where there are any, and then over whatever part of the bar they don't show.
    fn intrabar_fills(&mut self, b: &Bar, intrabars: &[Bar]) {
        let within = |p: f64| p.max(b.low).min(b.high);
        let (mut at, mut high, mut low) = (b.open, b.open, b.open);
        if !intrabars.is_empty() && self.magnified_from.is_none() {
            self.magnified_from = Some(b.time);
        }
        for c in intrabars {
            let (open, close) = (within(c.open), within(c.close));
            let part = Bar { open, high: within(c.high), low: within(c.low), close, ..*c };
            self.price_fills(&part);
            (high, low, at) = (high.max(part.high), low.min(part.low), part.close);
        }
        if intrabars.is_empty() || high < b.high || low > b.low || at != b.close {
            let high = if high < b.high { b.high } else { at.max(b.close) };
            let low = if low > b.low { b.low } else { at.min(b.close) };
            self.price_fills(&Bar { open: at, high, low, ..*b });
        }
    }

    /// Everything the bar's path meets, in the order it meets it.
    fn price_fills(&mut self, b: &Bar) {
        if self.pending.is_empty() && (self.exits.is_empty() || self.open.is_empty()) {
            return;
        }
        let path = path(b);
        let mut events: Vec<(Hit, Doing)> = Vec::new();
        for (key, o) in &self.pending {
            let (level, up) =
                if o.stop.is_finite() { (o.stop, o.side == Side::Long) } else { (o.limit, o.side == Side::Short) };
            events.extend(reach(&path, level, up).map(|hit| (hit, Doing::Enter(*key))));
        }
        for open in &mut self.open {
            for (k, x) in self.exits.iter().enumerate() {
                if !x.from_entry.is_empty() && x.from_entry != open.trade.entry_id {
                    continue;
                }
                let long = open.trade.side == Side::Long;
                let from = |ticks: f64| open.trade.entry_price + open.trade.side.sign() * ticks * self.mintick;
                let target = if x.limit.is_finite() { x.limit } else { from(x.profit) };
                let stop = if x.stop.is_finite() { x.stop } else { from(-x.loss) };
                let trailed = trail(open, x, &path, self.mintick);
                let hits = [trailed, reach(&path, target, long), reach(&path, stop, !long)];
                events.extend(hits.into_iter().flatten().map(|hit| (hit, Doing::Leave(open.key, k))));
            }
        }
        events.sort_by(|a, b| a.0.0.total_cmp(&b.0.0));
        // A halt clears the exits while the events that came from them are still being gone through.
        let exits = self.exits.clone();
        for ((_, price), doing) in events {
            match doing {
                Doing::Enter(key) => {
                    if let Some(at) = self.pending.iter().position(|(k, _)| *k == key) {
                        let (_, order) = self.pending.remove(at);
                        self.fill(&order, price);
                    }
                }
                Doing::Leave(key, k) => {
                    let Some(open) = self.open.iter().find(|o| o.key == key) else {
                        continue;
                    };
                    let part = open.trade.qty * exits[k].qty_percent / 100.0;
                    self.close_trade(key, part, price, &exits[k].id, &exits[k].comment);
                    self.count(price);
                }
            }
        }
    }

    fn quantity(&self, order: &Order, price: f64) -> f64 {
        if order.qty.is_finite() {
            return order.qty;
        }
        let value = self.config.quantity_value;
        let cash = match self.config.quantity {
            Quantity::Fixed => return value,
            Quantity::Cash => value,
            Quantity::PercentOfEquity => self.equity() * value / 100.0,
        };
        if price > 0.0 { cash / price } else { 0.0 }
    }

    fn fee(&self, qty: f64, price: f64) -> f64 {
        let value = self.config.commission_value;
        match self.config.commission {
            Commission::Percent => qty * price * value / 100.0,
            Commission::PerContract => qty * value,
            Commission::PerOrder => value,
        }
    }

    fn fill(&mut self, order: &Order, price: f64) {
        let qty = self.quantity(order, price);
        if qty.is_nan() || qty <= 0.0 || self.halted.is_some() {
            return;
        }
        let against: Vec<(u64, f64)> =
            self.open.iter().filter(|o| o.trade.side != order.side).map(|o| (o.key, o.trade.qty)).collect();
        if order.raw {
            let mut left = qty;
            for (key, held) in against {
                if left <= 0.0 {
                    break;
                }
                let part = left.min(held);
                self.close_trade(key, part, price, &order.id, &order.comment);
                left -= part;
            }
            if left > 0.0 {
                self.open_trade(order, left, price);
            }
            self.count(price);
            return;
        }
        let reverses = !against.is_empty();
        if reverses {
            self.close_trades(None, price, &order.id, &order.comment);
        } else if self.open.len() as f64 >= self.config.pyramiding.max(1.0) {
            return;
        }
        let room = self.risk.max_position_size - self.position_size().abs();
        let allowed = self.risk.allow_entry_in.is_none_or(|side| side == order.side);
        if allowed && room > 0.0 {
            self.open_trade(order, qty.min(room), price);
        } else if !reverses {
            return;
        }
        self.count(price);
    }

    fn open_trade(&mut self, order: &Order, qty: f64, price: f64) {
        let commission = self.fee(qty, price);
        self.commission += commission;
        self.keys += 1;
        let trade = Trade {
            entry_id: order.id.clone(),
            entry_comment: order.comment.clone(),
            side: order.side,
            qty,
            entry_bar: self.bar,
            entry_time: self.time,
            entry_price: price,
            commission,
            exit: None,
        };
        self.open.push(Open { key: self.keys, trade, trails: Vec::new() });
        let text = if order.comment.is_empty() { &order.id } else { &order.comment };
        self.fills.push(Fill { price, side: order.side, text: text.clone() });
    }

    /// Whether there was anything to close.
    fn close_trades(&mut self, id: Option<&str>, price: f64, exit: &Arc<str>, comment: &Arc<str>) -> bool {
        let wanted = |o: &&Open| id.is_none_or(|id| *o.trade.entry_id == *id);
        let trades: Vec<(u64, f64)> = self.open.iter().filter(wanted).map(|o| (o.key, o.trade.qty)).collect();
        for (key, qty) in &trades {
            self.close_trade(*key, *qty, price, exit, comment);
        }
        !trades.is_empty()
    }

    fn close_trade(&mut self, key: u64, qty: f64, price: f64, exit: &Arc<str>, comment: &Arc<str>) {
        let Some(at) = self.open.iter().position(|o| o.key == key) else {
            return;
        };
        let trade = self.open[at].trade.clone();
        let part = qty.min(trade.qty);
        if part.is_nan() || part <= 0.0 {
            return;
        }
        let entry_fee = trade.commission * (part / trade.qty);
        let exit_fee = self.fee(part, price);
        self.commission += exit_fee;
        let profit = (price - trade.entry_price) * part * trade.side.sign() - entry_fee - exit_fee;
        self.net_profit += profit;
        if part >= trade.qty {
            self.open.remove(at);
        } else {
            let rest = &mut self.open[at].trade;
            rest.qty -= part;
            rest.commission -= entry_fee;
        }
        let text = if comment.is_empty() { exit } else { comment };
        self.fills.push(Fill { price, side: trade.side.other(), text: text.clone() });
        let (id, comment) = (exit.clone(), comment.clone());
        let closing = Closing { id, comment, bar: self.bar, time: self.time, price, profit };
        self.closed.push(Trade { qty: part, commission: entry_fee + exit_fee, exit: Some(closing), ..trade });
    }

    pub fn metrics(&self) -> Metrics {
        let initial = self.config.initial_capital;
        let profits = || self.closed.iter().map(Trade::profit);
        let (wins, losses) = (profits().filter(|p| *p > 0.0).count(), profits().filter(|p| *p < 0.0).count());
        let gross_profit: f64 = profits().filter(|p| *p > 0.0).sum();
        let gross_loss = -profits().filter(|p| *p < 0.0).sum::<f64>();
        let (mut peak, mut drawdown, mut drawdown_percent) = (initial, 0.0, 0.0);
        for (_, equity) in &self.equity_curve {
            peak = equity.max(peak);
            if peak - equity > drawdown {
                drawdown = peak - equity;
                drawdown_percent = 100.0 * drawdown / peak;
            }
        }
        let held: usize = self.closed.iter().map(|t| t.exit.as_ref().map_or(0, |e| e.bar - t.entry_bar)).sum();
        let each = |total: f64, count: usize| if count == 0 { NAN } else { total / count as f64 };
        let trades = self.closed.len();
        Metrics {
            initial_capital: initial,
            net_profit: self.net_profit,
            net_profit_percent: 100.0 * self.net_profit / initial,
            open_profit: if self.last_close.is_finite() { self.open_profit() } else { 0.0 },
            gross_profit,
            gross_loss,
            profit_factor: match (gross_profit > 0.0, gross_loss > 0.0) {
                (_, true) => gross_profit / gross_loss,
                (true, false) => f64::INFINITY,
                (false, false) => NAN,
            },
            trades,
            wins,
            losses,
            win_rate: each(100.0 * wins as f64, trades),
            average_trade: each(self.net_profit, trades),
            average_win: each(gross_profit, wins),
            average_loss: each(gross_loss, losses),
            largest_win: if wins > 0 { profits().fold(0.0, f64::max) } else { NAN },
            largest_loss: if losses > 0 { profits().fold(0.0, f64::min) } else { NAN },
            max_drawdown: drawdown,
            max_drawdown_percent: drawdown_percent,
            commission: self.commission,
            average_bars: each(held as f64, trades),
            buy_and_hold_percent: if self.first_open > 0.0 {
                (self.last_close / self.first_open - 1.0) * 100.0
            } else {
                NAN
            },
            risk_free_rate: self.config.risk_free_rate,
        }
    }
}

/// Moves a trailing stop along the bar's path, and says where the path meets it.
fn trail(open: &mut Open, x: &Exit, path: &[f64; 4], mintick: f64) -> Option<Hit> {
    if !x.trail_offset.is_finite() || !(x.trail_points.is_finite() || x.trail_price.is_finite()) {
        return None;
    }
    let d = open.trade.side.sign();
    let starts =
        if x.trail_price.is_finite() { x.trail_price } else { open.trade.entry_price + d * x.trail_points * mintick };
    let offset = x.trail_offset * mintick;
    let at = open.trails.iter().position(|t| t.exit == x.id).unwrap_or_else(|| {
        open.trails.push(Trail { exit: x.id.clone(), best: None });
        open.trails.len() - 1
    });
    let best = &mut open.trails[at].best;
    if best.is_some_and(|best| d * (path[0] - (best - d * offset)) <= 0.0) {
        return Some((0.0, path[0]));
    }
    let mut travelled = 0.0;
    for w in path.windows(2) {
        let (a, b) = (w[0], w[1]);
        if d * (b - a) > 0.0 {
            *best = match *best {
                Some(best) => Some(if d > 0.0 { best.max(b) } else { best.min(b) }),
                None => (d * (b - starts) >= 0.0).then_some(b),
            };
        } else if let Some(best) = *best {
            let stop = best - d * offset;
            if d * (b - stop) <= 0.0 {
                return Some((travelled + (a - stop).abs(), stop));
            }
        }
        travelled += (b - a).abs();
    }
    None
}
