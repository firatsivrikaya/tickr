use crate::paper::Side;
use crate::trades::{Portfolio, Trade};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet, VecDeque};
use tickr_base::date::{DAY, Date, Time};
use tickr_base::interval;
use tickr_base::session::new_york_day;
use tickr_base::zone::Zone;

/// Less than this is nothing left.
const DUST: f64 = 1e-9;

#[derive(Clone, Debug, PartialEq)]
pub struct Holding {
    pub symbol: String,
    pub qty: f64,
    /// What one cost on average.
    pub cost: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Lot {
    pub qty: f64,
    pub price: f64,
    pub time: Time,
    /// The trade it was bought with, and what that cost in fees for each.
    pub id: String,
    pub fee: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Quote {
    pub price: Option<f64>,
    pub change: Option<f64>,
    pub time: Option<Time>,
}

/// What a sale brought.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Sale {
    /// How many of what was sold had been held.
    pub qty: f64,
    pub cost: f64,
    pub gain: f64,
    /// Its own, and its share of those paid to buy.
    pub fees: f64,
    /// How long what was sold had been held, on average.
    pub days: f64,
    /// The trades it was bought with.
    pub buys: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Split {
    pub date: String,
    pub ratio: f64,
}

/// What trades come to when they are gone through in order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ledger {
    pub holdings: Vec<Holding>,
    pub lots: Vec<(String, Vec<Lot>)>,
    pub sales: HashMap<String, Sale>,
    /// Sales of more than was held, by their ids.
    pub short: Vec<String>,
}

pub(crate) fn local_day(t: Time, zone: &Zone) -> i64 {
    (t + zone.offset(t)).div_euclid(DAY)
}

/// By day, and within a day buys first: a day's trades are often noted without their times.
pub fn in_order(a: &Trade, b: &Trade, zone: &Zone) -> Ordering {
    let sells = |t: &Trade| t.side == Side::Sell;
    let day = local_day(a.time, zone).cmp(&local_day(b.time, zone));
    day.then(sells(a).cmp(&sells(b))).then(a.time.cmp(&b.time))
}

fn sorted<'a>(trades: &'a [Trade], zone: &Zone) -> Vec<&'a Trade> {
    let mut all: Vec<&Trade> = trades.iter().collect();
    all.sort_by(|a, b| in_order(a, b, zone));
    all
}

/// Trades of a portfolio that is gone belong to the main one.
pub fn in_known_portfolios(trades: &[Trade], portfolios: &[Portfolio]) -> Vec<Trade> {
    let known: HashSet<&str> = portfolios.iter().map(|p| p.id.as_str()).collect();
    let kept = |t: &Trade| t.portfolio.as_ref().is_none_or(|p| p.is_empty() || known.contains(p.as_str()));
    let moved = |t: &Trade| if kept(t) { t.clone() } else { Trade { portfolio: Some(String::new()), ..t.clone() } };
    trades.iter().map(moved).collect()
}

fn twelve_digits(v: f64) -> f64 {
    format!("{v:.11e}").parse().unwrap_or(v)
}

impl Ledger {
    /// Each portfolio sells its own lots, oldest first.
    pub fn of(trades: &[Trade], zone: &Zone) -> Ledger {
        let mut open: Vec<((&str, &str), VecDeque<Lot>)> = Vec::new();
        let mut out = Ledger::default();
        for t in sorted(trades, zone) {
            let key = (t.portfolio.as_deref().unwrap_or(""), t.symbol.as_str());
            let at = open.iter().position(|(k, _)| *k == key).unwrap_or_else(|| {
                open.push((key, VecDeque::new()));
                open.len() - 1
            });
            let lots = &mut open[at].1;
            if t.side == Side::Buy {
                lots.push_back(Lot {
                    qty: t.qty,
                    price: t.price,
                    time: t.time,
                    id: t.id.clone(),
                    fee: t.fee.unwrap_or(0.0) / t.qty,
                });
                continue;
            }
            let mut left = t.qty;
            let mut sale = Sale { fees: t.fee.unwrap_or(0.0), ..Sale::default() };
            while left > DUST {
                let Some(lot) = lots.front_mut() else {
                    break;
                };
                let part = left.min(lot.qty);
                sale.qty += part;
                sale.cost += part * lot.price;
                sale.fees += part * lot.fee;
                sale.days += part * (local_day(t.time, zone) - local_day(lot.time, zone)) as f64;
                sale.buys.push(lot.id.clone());
                lot.qty -= part;
                left -= part;
                if lot.qty <= DUST {
                    lots.pop_front();
                }
            }
            sale.gain = sale.qty * t.price - sale.cost;
            sale.days = if sale.qty > 0.0 { sale.days / sale.qty } else { 0.0 };
            out.sales.insert(t.id.clone(), sale);
            if left > DUST {
                out.short.push(t.id.clone());
            }
        }
        // Accounts in the order they were first traded in, and each one's symbols within it.
        let mut accounts: Vec<&str> = Vec::new();
        open.iter().for_each(|((account, _), _)| {
            if !accounts.contains(account) {
                accounts.push(account)
            }
        });
        for account in accounts {
            for ((_, symbol), lots) in open.iter().filter(|((a, _), _)| *a == account) {
                match out.lots.iter_mut().find(|(s, _)| s == symbol) {
                    Some((_, held)) => held.extend(lots.iter().cloned()),
                    None => out.lots.push((symbol.to_string(), lots.iter().cloned().collect())),
                }
            }
        }
        for (symbol, lots) in &out.lots {
            let qty: f64 = lots.iter().map(|l| l.qty).sum();
            if qty > DUST {
                let cost = lots.iter().map(|l| l.qty * l.price).sum::<f64>() / qty;
                out.holdings.push(Holding { symbol: symbol.clone(), qty: twelve_digits(qty), cost });
            }
        }
        out
    }

    pub fn lots_of(&self, symbol: &str) -> &[Lot] {
        self.lots.iter().find(|(s, _)| s == symbol).map_or(&[], |(_, lots)| lots)
    }
}

/// Trades from before a split, in the shares and prices of today.
pub fn in_todays_shares(trades: &[Trade], splits: &HashMap<String, Vec<Split>>) -> Vec<Trade> {
    let adjusted = |t: &Trade| {
        let day = new_york_day(t.time);
        let since = |s: &&Split| Date::parse(&s.date).is_some_and(|d| day < d.days());
        let ratio: f64 = splits.get(&t.symbol).into_iter().flatten().filter(since).map(|s| s.ratio).product();
        Trade { qty: t.qty * ratio, price: t.price / ratio, ..t.clone() }
    };
    trades.iter().map(adjusted).collect()
}

pub fn fees(trades: &[Trade]) -> f64 {
    trades.iter().filter_map(|t| t.fee).sum()
}

/// How many were held just before a moment, leaving one trade out.
pub fn held_before(trades: &[Trade], symbol: &str, time: Time, except: Option<&str>, zone: &Zone) -> f64 {
    let (id, symbol) = (String::new(), symbol.to_string());
    let (fee, portfolio, note, tags) = (None, None, None, None);
    let sale = Trade { id, symbol, side: Side::Sell, qty: 0.0, price: 0.0, time, fee, portfolio, note, tags };
    let before = |t: &&Trade| {
        t.symbol == sale.symbol && in_order(t, &sale, zone) != Ordering::Greater && Some(t.id.as_str()) != except
    };
    let before: Vec<Trade> = trades.iter().filter(before).cloned().collect();
    Ledger::of(&before, zone).holdings.first().map_or(0.0, |h| h.qty)
}

/// When the trading day of a quote began.
fn session_start(q: &Quote, now: Time) -> Time {
    q.time.map_or(now - DAY, |t| interval::Zone::NewYork.day_start(t))
}

fn day_change(q: &Quote, lots: &[Lot], now: Time) -> f64 {
    let (Some(price), Some(change)) = (q.price, q.change) else {
        return 0.0;
    };
    let start = session_start(q, now);
    // One bought today has moved only since then.
    lots.iter().map(|l| l.qty * if l.time >= start { price - l.price } else { change }).sum()
}

/// What lots gained since a moment, given the price then.
pub fn change_since(lots: &[Lot], price: f64, start: Time, start_price: f64) -> f64 {
    lots.iter().map(|l| l.qty * (price - if l.time >= start { l.price } else { start_price })).sum()
}

#[derive(Clone, Debug, PartialEq)]
pub struct HoldingValue {
    pub holding: Holding,
    pub price: f64,
    pub value: f64,
    pub gain: f64,
    pub gain_percent: f64,
    pub today: f64,
    /// In percent of the whole.
    pub share: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Valuation {
    /// Largest first.
    pub rows: Vec<HoldingValue>,
    pub value: f64,
    pub cost: f64,
    pub gain: f64,
    pub gain_percent: f64,
    pub today: f64,
}

pub fn valuate(ledger: &Ledger, quote: impl Fn(&str) -> Option<Quote>, now: Time) -> Valuation {
    let percent = |part: f64, whole: f64| if whole > 0.0 { (part / whole - 1.0) * 100.0 } else { 0.0 };
    let worth = |h: &Holding| {
        let q = quote(&h.symbol).unwrap_or_default();
        let price = q.price.unwrap_or(h.cost);
        let value = h.qty * price;
        HoldingValue {
            holding: h.clone(),
            price,
            value,
            gain: value - h.qty * h.cost,
            gain_percent: percent(price, h.cost),
            today: day_change(&q, ledger.lots_of(&h.symbol), now),
            share: 0.0,
        }
    };
    let mut rows: Vec<HoldingValue> = ledger.holdings.iter().map(worth).collect();
    let value: f64 = rows.iter().map(|r| r.value).sum();
    let cost: f64 = ledger.holdings.iter().map(|h| h.qty * h.cost).sum();
    if value > 0.0 {
        rows.iter_mut().for_each(|r| r.share = r.value / value * 100.0);
    }
    rows.sort_by(|a, b| b.value.total_cmp(&a.value));
    let today = rows.iter().map(|r| r.today).sum();
    Valuation { rows, value, cost, gain: value - cost, gain_percent: percent(value, cost), today }
}

/// Money that went into a symbol or came out of it.
#[derive(Clone, Debug, PartialEq)]
pub struct Flow {
    pub symbol: String,
    pub side: Side,
    pub amount: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HistoryPoint {
    pub time: Time,
    pub value: f64,
    pub invested: f64,
    /// What the same money in another symbol would be worth.
    pub benchmark: Option<f64>,
    pub flows: Vec<Flow>,
}

/// A bar's time and close.
pub type Close = (Time, f64);

pub struct HistoryAsk<'a> {
    pub closes: &'a HashMap<String, Vec<Close>>,
    pub now: Time,
    pub step: Time,
    pub from: Option<Time>,
    /// Prices right now, for the last point.
    pub live: &'a HashMap<String, f64>,
    pub benchmark: Option<&'a str>,
}

struct Yardstick<'a> {
    bars: &'a [Close],
    seen: usize,
    price: f64,
    units: f64,
}

impl Yardstick<'_> {
    fn go_to(&mut self, through: i64, step: Time) {
        while let Some((_, close)) = self.bars.get(self.seen).filter(|b| b.0.div_euclid(step) <= through) {
            self.price = *close;
            self.seen += 1;
        }
    }
}

/// What a portfolio was worth at each step up to now.
pub fn history(trades: &[Trade], ask: &HistoryAsk, zone: &Zone) -> Vec<HistoryPoint> {
    let ordered = sorted(trades, zone);
    let Some(first) = ordered.first() else {
        return Vec::new();
    };
    let step = ask.step;
    let bars_of = |symbol: &str| ask.closes.get(symbol).map_or(&[][..], Vec::as_slice);
    let first = first.time.div_euclid(step).max(ask.from.map_or(i64::MIN, |t| t.div_euclid(step)));
    let last = ask.now.div_euclid(step);
    let mut yardstick = Yardstick { bars: ask.benchmark.map_or(&[], bars_of), seen: 0, price: f64::NAN, units: 0.0 };
    // Symbol, how many are held, the price last known and how far through its bars that is.
    let mut held: Vec<(&str, f64, f64, usize)> = Vec::new();
    let (mut invested, mut next) = (0.0, 0);
    let mut out = Vec::new();
    for k in first..=last {
        let mut flows = Vec::new();
        while let Some(t) = ordered.get(next).filter(|t| t.time < (k + 1) * step) {
            next += 1;
            let at = held.iter().position(|h| h.0 == t.symbol).unwrap_or_else(|| {
                held.push((&t.symbol, 0.0, 0.0, 0));
                held.len() - 1
            });
            let (sign, moved) = match t.side {
                Side::Buy => (1.0, t.qty),
                Side::Sell => (-1.0, t.qty.min(held[at].1)),
            };
            held[at].1 += sign * moved;
            held[at].2 = t.price;
            let amount = moved * t.price + sign * t.fee.unwrap_or(0.0);
            invested += sign * amount;
            yardstick.go_to(t.time.div_euclid(step), step);
            yardstick.units += sign * amount / yardstick.price;
            if t.time >= k * step {
                flows.push(Flow { symbol: t.symbol.clone(), side: t.side, amount });
            }
        }
        let live = |symbol: &str| ask.live.get(symbol).copied().filter(|_| k == last);
        let mut value = 0.0;
        for (symbol, qty, price, seen) in &mut held {
            let bars = bars_of(symbol);
            while let Some((_, close)) = bars.get(*seen).filter(|b| b.0.div_euclid(step) <= k) {
                *price = *close;
                *seen += 1;
            }
            value += *qty * live(symbol).unwrap_or(*price);
        }
        yardstick.go_to(k, step);
        let worth = yardstick.units * ask.benchmark.and_then(live).unwrap_or(yardstick.price);
        let benchmark = Some(worth).filter(|w| w.is_finite());
        out.push(HistoryPoint { time: k * step, value, invested, benchmark, flows });
    }
    out
}

/// What the market did to a portfolio over a stretch of its history, and what was put in and taken out meanwhile.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RangeResult {
    pub market: f64,
    pub put_in: f64,
    pub taken_out: f64,
}

pub fn range_result(points: &[HistoryPoint]) -> RangeResult {
    let (Some(a), Some(b)) = (points.first(), points.last()) else {
        return RangeResult::default();
    };
    let net: f64 = a.flows.iter().map(|f| f.side.sign() * f.amount).sum();
    let from_nothing = (a.invested - net).abs() < 0.005;
    let counted = &points[usize::from(!from_nothing)..];
    let total = |side: Side| -> f64 {
        counted.iter().flat_map(|p| &p.flows).filter(|f| f.side == side).map(|f| f.amount).sum()
    };
    let before = if from_nothing { 0.0 } else { a.value - a.invested };
    RangeResult { market: b.value - b.invested - before, put_in: total(Side::Buy), taken_out: total(Side::Sell) }
}

/// The last close at or before a moment.
pub fn close_before(bars: &[Close], time: Time) -> Option<f64> {
    bars[..bars.partition_point(|b| b.0 <= time)].last().map(|b| b.1)
}
