use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Time};
use tickr_base::json::Json;
use tickr_pine::broker::*;

fn n(v: &Json) -> f64 {
    if v.text() == Some("inf") { f64::INFINITY } else { v.number().unwrap_or(f64::NAN) }
}

fn text(v: &Json) -> Arc<str> {
    v.text().unwrap().into()
}

fn side(v: &Json) -> Side {
    if n(v) > 0.0 { Side::Long } else { Side::Short }
}

fn list(items: impl IntoIterator<Item = Json>) -> Json {
    Json::List(items.into_iter().collect())
}

fn number(v: f64) -> Json {
    if v == f64::INFINITY {
        "inf".into()
    } else if v.is_finite() {
        v.into()
    } else {
        Json::Null
    }
}

fn bar(r: &Json) -> Bar {
    let v = |k: usize| n(r.at(k));
    Bar { time: v(0) as Time, open: v(1), high: v(2), low: v(3), close: v(4), volume: 1.0, bought: f64::NAN }
}

fn config(c: &Json) -> Config {
    let on = |key: &str| c.get(key) == &Json::Bool(true);
    Config {
        initial_capital: n(c.get("initialCapital")),
        quantity: match c.get("qtyType").text().unwrap() {
            "fixed" => Quantity::Fixed,
            "cash" => Quantity::Cash,
            _ => Quantity::PercentOfEquity,
        },
        quantity_value: n(c.get("qtyValue")),
        pyramiding: n(c.get("pyramiding")),
        commission: match c.get("commissionType").text().unwrap() {
            "percent" => Commission::Percent,
            "cash_per_order" => Commission::PerOrder,
            _ => Commission::PerContract,
        },
        commission_value: n(c.get("commissionValue")),
        slippage: n(c.get("slippage")),
        process_on_close: on("processOnClose"),
        magnify: on("magnify"),
        risk_free_rate: n(c.get("riskFreeRate")),
    }
}

fn act(b: &mut Broker, a: &Json) {
    let v = |k: usize| n(a.at(k));
    let id = |k: usize| a.at(k).text().map(Arc::from);
    match a.at(0).text().unwrap() {
        "risk" => {
            let loss = Loss { value: v(2), percent: a.at(3) == &Json::Bool(true) };
            match a.at(1).text().unwrap() {
                "allowEntryIn" => b.risk.allow_entry_in = Some(side(a.at(2))),
                "maxPositionSize" => b.risk.max_position_size = v(2),
                "maxDrawdown" => b.risk.max_drawdown = loss,
                "maxIntradayLoss" => b.risk.max_intraday_loss = loss,
                "maxIntradayFilledOrders" => b.risk.max_intraday_filled_orders = v(2),
                _ => b.risk.max_cons_loss_days = v(2),
            }
        }
        "enter" => b.enter(Order {
            id: text(a.at(1)),
            side: side(a.at(2)),
            qty: v(3),
            limit: v(4),
            stop: v(5),
            comment: text(a.at(6)),
            raw: a.at(7) == &Json::Bool(true),
        }),
        "exit" => b.exit(Exit {
            id: text(a.at(1)),
            from_entry: text(a.at(2)),
            qty_percent: v(3),
            profit: v(4),
            loss: v(5),
            limit: v(6),
            stop: v(7),
            trail_price: v(8),
            trail_points: v(9),
            trail_offset: v(10),
            comment: text(a.at(11)),
        }),
        "close" => b.close(id(1), text(a.at(2))),
        _ => b.cancel(id(1).as_deref()),
    }
}

fn trade(t: &Trade) -> Json {
    let mut out: Vec<Json> = vec![
        t.entry_id.as_ref().into(),
        t.entry_comment.as_ref().into(),
        t.side.sign().into(),
        t.qty.into(),
        (t.entry_bar as f64).into(),
        t.entry_time.into(),
        t.entry_price.into(),
        t.commission.into(),
    ];
    if let Some(e) = &t.exit {
        let ends = [e.id.as_ref().into(), e.comment.as_ref().into(), (e.bar as f64).into(), e.time.into()];
        out.extend(ends);
        out.extend([e.price.into(), e.profit.into()]);
    }
    Json::List(out)
}

fn metrics(m: &Metrics) -> Json {
    list([
        number(m.initial_capital),
        number(m.net_profit),
        number(m.net_profit_percent),
        number(m.open_profit),
        number(m.gross_profit),
        number(m.gross_loss),
        number(m.profit_factor),
        number(m.trades as f64),
        number(m.wins as f64),
        number(m.losses as f64),
        number(m.win_rate),
        number(m.average_trade),
        number(m.average_win),
        number(m.average_loss),
        number(m.largest_win),
        number(m.largest_loss),
        number(m.max_drawdown),
        number(m.max_drawdown_percent),
        number(m.commission),
        number(m.average_bars),
        number(m.buy_and_hold_percent),
        number(m.risk_free_rate),
    ])
}

fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Number(a), Json::Number(b)) => (a - b).abs() <= 1e-9 * b.abs().max(1.0),
        (Json::List(a), Json::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        _ => a == b,
    }
}

fn play(game: &Json) -> Result<(), String> {
    let expect = |what: &str, got: Json, want: &Json| {
        if same(&got, want) { Ok(()) } else { Err(format!("{what}:\n  got  {got}\n  want {want}")) }
    };
    let mut b = Broker::new(config(game.get("config")));
    for (i, row) in game.get("bars").list().iter().enumerate() {
        let c = bar(row.at(0));
        let inner: Vec<Bar> = row.at(1).list().iter().map(bar).collect();
        b.open_bar(&c, i, 0.01, c.time.div_euclid(DAY), &inner);
        expect(&format!("fills before bar {i}"), (b.fills.len() as f64).into(), row.at(4))?;
        for a in row.at(2).list() {
            act(&mut b, a);
        }
        b.close_bar(&c);
        let fill = |f: &Fill| list([number(f.price), f.side.sign().into(), f.text.as_ref().into()]);
        expect(&format!("fills on bar {i}"), list(b.fills.iter().map(fill)), row.at(3))?;
        let standing = [b.position_size(), b.position_average_price(), b.equity(), b.open_profit()];
        expect(&format!("standing on bar {i}"), list(standing.map(number)), row.at(5))?;
    }
    expect("trades", list(b.closed_trades().iter().map(trade)), game.get("trades"))?;
    expect("open trades", list(b.open_trades().map(trade)), game.get("open"))?;
    expect("metrics", metrics(&b.metrics()), game.get("metrics"))?;
    expect("magnified", b.magnified_from().into(), game.get("magnified"))
}

#[test]
fn the_broker_trades_as_today() {
    let games = Json::parse(include_str!("broker.json")).unwrap();
    let results: Vec<_> = games.list().iter().map(play).collect();
    let wrong: Vec<String> =
        results.into_iter().enumerate().filter_map(|(k, r)| r.err().map(|e| format!("game {k}, {e}"))).collect();
    let cut = |t: &String| t.chars().take(700).collect::<String>();
    assert!(
        wrong.is_empty(),
        "{} wrong:\n{}",
        wrong.len(),
        wrong.iter().take(8).map(cut).collect::<Vec<_>>().join("\n")
    );
}
