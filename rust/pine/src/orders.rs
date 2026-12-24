use crate::broker::{Broker, Exit, Loss, Order, Risk, Side, Trade};
use crate::builtins::{Builtin, Named, plain};
use crate::library::NA;
use crate::runtime::{Made, Runtime};
use crate::value::Value;
use std::sync::Arc;

const NAN: f64 = f64::NAN;

/// The broker, on bars that stay and when the script says so.
fn acting<'a>(rt: &'a mut Runtime, when: &Value) -> Option<&'a mut Broker> {
    let on = rt.commit && (when.is_omitted() || when.is_true());
    rt.broker.as_mut().filter(|_| on)
}

/// Pine v4 passes a bool for long, and a script may write it as 0 or 1.
fn is_short(v: &Value) -> bool {
    match v {
        Value::Text(t) => &***t == "short",
        Value::Bool(b) => !b,
        Value::Number(x) => *x == 0.0,
        _ => false,
    }
}

fn price(v: &Value) -> f64 {
    v.number()
}

fn words(v: &Value) -> Arc<str> {
    if v.is_na() { "".into() } else { v.written(None).into() }
}

fn order(a: &[Value], rt: &mut Runtime, raw: bool) -> Made {
    if let Some(broker) = acting(rt, &a[8]) {
        let short = is_short(&a[1]) || (a[1].is_omitted() && is_short(&a[11]));
        broker.enter(Order {
            id: a[0].written(None).into(),
            side: if short { Side::Short } else { Side::Long },
            qty: price(&a[2]),
            limit: price(&a[3]),
            stop: price(&a[4]),
            comment: words(&a[7]),
            raw,
        });
    }
    NA
}

const ORDER: &[&str] = &[
    "id",
    "direction",
    "qty",
    "limit",
    "stop",
    "oca_name",
    "oca_type",
    "comment",
    "when",
    "alert_message",
    "disable_alert",
    "long",
];

const EXIT: &[&str] = &[
    "id",
    "from_entry",
    "qty",
    "qty_percent",
    "profit",
    "limit",
    "loss",
    "stop",
    "trail_price",
    "trail_points",
    "trail_offset",
    "oca_name",
    "comment",
    "comment_profit",
    "comment_loss",
    "comment_trailing",
    "alert_message",
    "alert_profit",
    "alert_loss",
    "alert_trailing",
    "disable_alert",
    "when",
];

fn exit(a: &[Value], rt: &mut Runtime) -> Made {
    if let Some(broker) = acting(rt, &a[21]) {
        broker.exit(Exit {
            id: a[0].written(None).into(),
            from_entry: words(&a[1]),
            qty_percent: if a[3].is_na() { 100.0 } else { a[3].number() },
            profit: price(&a[4]),
            limit: price(&a[5]),
            loss: price(&a[6]),
            stop: price(&a[7]),
            trail_price: price(&a[8]),
            trail_points: price(&a[9]),
            trail_offset: price(&a[10]),
            comment: words(&a[12]),
        });
    }
    NA
}

macro_rules! rule {
    ($params:expr, $set:expr) => {
        plain($params, |a, rt| {
            if let Some(broker) = acting(rt, &Value::Omitted) {
                let set: fn(&mut Risk, &[Value]) = $set;
                set(&mut broker.risk, a);
            }
            NA
        })
        .needs(1)
    };
}

fn limit(v: &Value) -> f64 {
    if v.is_na() { f64::INFINITY } else { v.number() }
}

fn loss(a: &[Value]) -> Loss {
    Loss { value: limit(&a[0]), percent: a[1].as_text() != Some("cash") }
}

/// A trade by its number, and something of it.
macro_rules! of_trade {
    ($open:expr, $f:expr) => {
        plain(&["trade_num"], |a, rt| {
            let f: fn(&Trade, f64) -> Value = $f;
            let k = a[0].number().trunc();
            let trade =
                rt.broker.as_ref().filter(|_| k >= 0.0).and_then(|b| {
                    if $open { b.open_trades().nth(k as usize) } else { b.closed_trades().get(k as usize) }
                });
            Ok(trade.map_or(Value::Na, |t| f(t, rt.bar.close)))
        })
    };
}

macro_rules! of_exit {
    ($f:expr) => {
        of_trade!(false, |t, _| {
            let f: fn(&crate::broker::Closing) -> Value = $f;
            t.exit.as_ref().map_or(Value::Na, f)
        })
    };
}

fn number(v: usize) -> Value {
    Value::Number(v as f64)
}

fn arc(t: &Arc<str>) -> Value {
    Value::text(&**t)
}

pub const FUNCTIONS: &[(&str, Builtin)] = &[
    ("entry", plain(ORDER, |a, rt| order(a, rt, false)).needs(1)),
    ("order", plain(ORDER, |a, rt| order(a, rt, true)).needs(1)),
    ("exit", plain(EXIT, exit).needs(1)),
    (
        "close",
        plain(
            &["id", "comment", "qty", "qty_percent", "alert_message", "immediately", "disable_alert", "when"],
            |a, rt| {
                if let Some(broker) = acting(rt, &a[7]) {
                    broker.close(Some(a[0].written(None).into()), words(&a[1]));
                }
                NA
            },
        )
        .needs(1),
    ),
    (
        "close_all",
        plain(&["comment", "alert_message", "immediately", "disable_alert", "when"], |a, rt| {
            if let Some(broker) = acting(rt, &a[4]) {
                broker.close(None, words(&a[0]));
            }
            NA
        })
        .needs(0),
    ),
    (
        "cancel",
        plain(&["id", "when"], |a, rt| {
            if let Some(broker) = acting(rt, &a[1]) {
                broker.cancel(Some(&a[0].written(None)));
            }
            NA
        })
        .needs(1),
    ),
    (
        "cancel_all",
        plain(&["when"], |a, rt| {
            if let Some(broker) = acting(rt, &a[0]) {
                broker.cancel(None);
            }
            NA
        })
        .needs(0),
    ),
    (
        "risk.allow_entry_in",
        rule!(&["value"], |r, a| {
            r.allow_entry_in = match a[0].as_text() {
                Some("long") => Some(Side::Long),
                Some("short") => Some(Side::Short),
                _ => None,
            };
        }),
    ),
    ("risk.max_position_size", rule!(&["contracts"], |r, a| r.max_position_size = limit(&a[0]))),
    ("risk.max_drawdown", rule!(&["value", "type", "alert_message"], |r, a| r.max_drawdown = loss(a))),
    ("risk.max_intraday_loss", rule!(&["value", "type", "alert_message"], |r, a| r.max_intraday_loss = loss(a))),
    (
        "risk.max_intraday_filled_orders",
        rule!(&["count", "alert_message"], |r, a| {
            r.max_intraday_filled_orders = limit(&a[0]);
        }),
    ),
    ("risk.max_cons_loss_days", rule!(&["count", "alert_message"], |r, a| r.max_cons_loss_days = limit(&a[0]))),
    ("closedtrades.entry_price", of_trade!(false, |t, _| Value::Number(t.entry_price))),
    ("closedtrades.entry_time", of_trade!(false, |t, _| Value::Number(t.entry_time as f64))),
    ("closedtrades.entry_bar_index", of_trade!(false, |t, _| number(t.entry_bar))),
    ("closedtrades.entry_id", of_trade!(false, |t, _| arc(&t.entry_id))),
    ("closedtrades.entry_comment", of_trade!(false, |t, _| arc(&t.entry_comment))),
    ("closedtrades.size", of_trade!(false, |t, _| Value::Number(t.side.sign() * t.qty))),
    ("closedtrades.commission", of_trade!(false, |t, _| Value::Number(t.commission))),
    ("closedtrades.exit_price", of_exit!(|e| Value::Number(e.price))),
    ("closedtrades.exit_time", of_exit!(|e| Value::Number(e.time as f64))),
    ("closedtrades.exit_bar_index", of_exit!(|e| number(e.bar))),
    ("closedtrades.exit_id", of_exit!(|e| arc(&e.id))),
    ("closedtrades.exit_comment", of_exit!(|e| arc(&e.comment))),
    ("closedtrades.profit", of_exit!(|e| Value::Number(e.profit))),
    ("opentrades.entry_price", of_trade!(true, |t, _| Value::Number(t.entry_price))),
    ("opentrades.entry_time", of_trade!(true, |t, _| Value::Number(t.entry_time as f64))),
    ("opentrades.entry_bar_index", of_trade!(true, |t, _| number(t.entry_bar))),
    ("opentrades.entry_id", of_trade!(true, |t, _| arc(&t.entry_id))),
    ("opentrades.entry_comment", of_trade!(true, |t, _| arc(&t.entry_comment))),
    ("opentrades.size", of_trade!(true, |t, _| Value::Number(t.side.sign() * t.qty))),
    ("opentrades.commission", of_trade!(true, |t, _| Value::Number(t.commission))),
    (
        "opentrades.profit",
        of_trade!(true, |t, close| { Value::Number((close - t.entry_price) * t.qty * t.side.sign()) }),
    ),
];

macro_rules! of_broker {
    ($without:expr, $f:expr) => {
        Named::Read(|rt| {
            let f: fn(&Broker) -> f64 = $f;
            Value::Number(rt.broker.as_ref().map_or($without, f))
        })
    };
}

fn count(b: &Broker, holds: fn(f64) -> bool) -> f64 {
    b.closed_trades().iter().filter(|t| holds(t.profit())).count() as f64
}

pub const NAMED: &[(&str, Named)] = &[
    ("position_size", of_broker!(0.0, Broker::position_size)),
    ("position_avg_price", of_broker!(NAN, Broker::position_average_price)),
    (
        "position_entry_name",
        Named::Read(|rt| {
            let first = rt.broker.as_ref().and_then(|b| b.open_trades().next().map(|t| arc(&t.entry_id)));
            first.unwrap_or_else(|| Value::text(""))
        }),
    ),
    ("equity", of_broker!(NAN, Broker::equity)),
    ("netprofit", of_broker!(0.0, Broker::net_profit)),
    ("openprofit", of_broker!(0.0, Broker::open_profit)),
    ("initial_capital", of_broker!(NAN, |b| b.config.initial_capital)),
    ("grossprofit", of_broker!(0.0, |b| b.closed_trades().iter().map(|t| t.profit().max(0.0)).sum())),
    ("grossloss", of_broker!(0.0, |b| -b.closed_trades().iter().map(|t| t.profit().min(0.0)).sum::<f64>())),
    ("closedtrades", of_broker!(0.0, |b| b.closed_trades().len() as f64)),
    ("opentrades", of_broker!(0.0, |b| b.open_trades().len() as f64)),
    ("wintrades", of_broker!(0.0, |b| count(b, |p| p > 0.0))),
    ("losstrades", of_broker!(0.0, |b| count(b, |p| p < 0.0))),
    ("eventrades", of_broker!(0.0, |b| count(b, |p| p == 0.0))),
];

/// `strategy.long` and the like, which stand for the last part of their name.
pub fn constant(name: &str) -> Option<Value> {
    let known = [
        "long",
        "short",
        "fixed",
        "cash",
        "percent_of_equity",
        "commission.percent",
        "commission.cash_per_contract",
        "commission.cash_per_order",
        "direction.all",
        "direction.long",
        "direction.short",
        "oca.none",
        "oca.cancel",
        "oca.reduce",
    ];
    known.contains(&name).then(|| Value::text(name.rsplit('.').next().unwrap_or(name)))
}
