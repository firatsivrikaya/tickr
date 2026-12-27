use std::collections::HashMap;
use tickr_base::date::{DAY, Time};
use tickr_base::json::Json;
use tickr_base::zone::Zone;
use tickr_shared::alerts::*;
use tickr_shared::paper::{Account, Fill, Request};
use tickr_shared::portfolio::*;
use tickr_shared::portfolio_alert::{PortfolioAlert, dollars, signed_dollars};
use tickr_shared::settings::{SettingsChange, SettingsCopy};
use tickr_shared::trades::{self, Trade, TradeChange, TradeCopy};
use tickr_shared::{hash_script, journal, paper, strategy};

fn n(v: &Json) -> f64 {
    v.number().unwrap_or(f64::NAN)
}

fn time(v: &Json) -> Time {
    n(v) as Time
}

fn list(items: impl IntoIterator<Item = Json>) -> Json {
    Json::List(items.into_iter().collect())
}

fn number(v: f64) -> Json {
    if v.is_nan() { Json::Null } else { v.into() }
}

fn refused(reason: String) -> Json {
    Json::Object(vec![("refused".to_string(), reason.into())])
}

/// Equal but for the order of keys and the last digits of numbers. What is written may leave out a `false`.
fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Number(a), Json::Number(b)) => (a - b).abs() <= 1e-9 * b.abs().max(1.0),
        (Json::List(a), Json::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        (Json::Object(x), Json::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| b.has(k) && same(v, b.get(k)))
        }
        _ => a == b,
    }
}

fn alerts(v: &Json) -> Vec<Alert> {
    v.list().iter().map(|a| Alert::read(a).unwrap()).collect()
}

fn a_line(v: &Json) -> AlertLine {
    let term = Json::parse(&format!(
        r#"{{"id":"x","symbol":"A:B","condition":"cross","price":1,"repeat":false,"active":true,"created":0,"line":{v}}}"#
    ));
    Alert::read(&term.unwrap()).unwrap().terms[0].line().unwrap().clone()
}

fn clock(v: &Json) -> Clock {
    match v {
        Json::Bool(daily) => Clock::of(vec![(100, 200), (300, 350), (600, 700)], *daily),
        _ => Clock::Continuous,
    }
}

fn watch(all: &Json, prices: &Json) -> Json {
    let mut all = alerts(all);
    let mut watch = PriceWatch::default();
    list(prices.list().iter().map(|step| {
        let (price, now) = (n(step.at(0)), time(step.at(1)));
        let fired = watch.check(&all, "NASDAQ:AAPL", price, now, |_| Some(Clock::Continuous));
        let told = fired.iter().map(|f| {
            all[f.alert].fire(price, now, "", "");
            list([all[f.alert].id.as_str().into(), f.level.into()])
        });
        let told = list(told.collect::<Vec<_>>());
        list([step.at(0).clone(), step.at(1).clone(), told])
    }))
}

/// Plays the steps, giving them back with this code's answers.
fn play(steps: &Json) -> Json {
    let mut account = Account::new(100_000.0, 1.0);
    let mut last: HashMap<String, f64> = HashMap::new();
    let mut made = 0;
    let mut clock = -1.0;
    let mut now = Vec::new();
    // The steps don't say which turn they were, but orders are named by it.
    for step in steps.list() {
        if let Some(id) = step.at(2).text().and_then(|t| t.strip_prefix('o')) {
            clock = id.parse().unwrap();
        }
        now.push(clock);
    }
    list(steps.list().iter().zip(now).map(|(step, turn)| {
        let text = |k: usize| step.at(k).text().unwrap();
        let answer = match text(0) {
            "price" => {
                last.insert(text(1).to_string(), n(step.at(2)));
                let when = step.at(3).at(0).at(0).get("time").number().map_or(0, |t| t as Time);
                let (fills, moved) = account.on_price(text(1), n(step.at(2)), when, || {
                    made += 1;
                    format!("n{made}")
                });
                list([list(fills.iter().map(Fill::json)), moved.into()])
            }
            "place" => {
                let prices = |s: &str| last.get(s).copied();
                let placed = Request::read(step.at(1))
                    .and_then(|r| account.place(r, text(2).to_string(), turn, &prices).map(paper::Order::json));
                placed.unwrap_or_else(refused)
            }
            "move" => {
                let prices = |s: &str| last.get(s).copied();
                account.modify(text(1), n(step.at(2)), &prices).map(paper::Order::json).unwrap_or_else(refused)
            }
            "cancel" => account.cancel(text(1)).map_or_else(refused, |()| Json::Null),
            "standing" => {
                let prices = |s: &str| last.get(s).copied();
                list([account.equity(&prices).into(), account.buying_power(&prices).into()])
            }
            _ => account.json(),
        };
        let asked = step.list().len() - 1;
        list(step.list()[..asked].iter().cloned().chain([answer]))
    }))
}

struct Market {
    now: Time,
    start: Time,
    closes: HashMap<String, Vec<Close>>,
    splits: HashMap<String, Vec<Split>>,
    trades: Vec<Trade>,
}

fn market(rows: &Json) -> Market {
    let row = rows.list().iter().find(|r| r.at(0).text() == Some("trades")).unwrap();
    let more = row.at(3);
    let closes = |v: &Json| v.list().iter().map(|b| (time(b.at(0)), n(b.at(1)))).collect();
    let split = |v: &Json| Split { date: v.get("date").text().unwrap().to_string(), ratio: n(v.get("ratio")) };
    Market {
        now: time(more.get("now")),
        start: time(more.get("t0")),
        closes: more.get("closes").entries().iter().map(|(s, v)| (s.clone(), closes(v))).collect(),
        splits: more
            .get("splits")
            .entries()
            .iter()
            .map(|(s, v)| (s.clone(), v.list().iter().map(split).collect()))
            .collect(),
        trades: row.at(1).list().iter().map(|t| Trade::read(t).unwrap()).collect(),
    }
}

fn summary(m: &Market, zone: &Zone) -> Json {
    let trades = &m.trades;
    let ledger = Ledger::of(trades, zone);
    let quote = |s: &str| {
        let known = Quote { price: Some(111.0), change: Some(2.0), time: Some(m.now - DAY) };
        (s != "NYSE:KO").then_some(known)
    };
    let v = valuate(&ledger, quote, m.now);
    let mut sales: Vec<(&String, &Sale)> = ledger.sales.iter().collect();
    sales.sort_by_key(|s| s.0);
    let known = [trades::Portfolio { id: "p1".into(), name: "x".into() }];
    let row = |r: &HoldingValue| {
        let numbers = [r.price, r.value, r.gain, r.gain_percent, r.today, r.share];
        list([r.holding.symbol.as_str().into()].into_iter().chain(numbers.map(Json::from)))
    };
    let before = [10, 40, 80].map(|d| held_before(trades, "NYSE:KO", m.start + d * DAY, Some("t3"), zone).into());
    tickr_base::object! {
        "holdings" => list(ledger.holdings.iter().map(|h| list([h.symbol.as_str().into(), h.qty.into(), h.cost.into()]))),
        "sales" => list(sales.iter().map(|(id, s)| list([id.as_str().into(), s.qty.into(), s.cost.into(), s.gain.into(), s.fees.into(), s.days.into(), s.buys.clone().into()]))),
        "short" => ledger.short.clone(),
        "fees" => fees(trades),
        "value" => vec![v.value, v.cost, v.gain, v.gain_percent, v.today],
        "rows" => list(v.rows.iter().map(row)),
        "before" => list(before),
        "splits" => list(in_todays_shares(trades, &m.splits).iter().map(|t| vec![t.qty, t.price].into())),
        "known" => list(in_known_portfolios(trades, &known).into_iter().map(|t| t.portfolio.into())),
    }
}

fn told_history(q: &[Json], m: &Market, zone: &Zone) -> Json {
    let live = q[3].entries().iter().map(|(s, p)| (s.clone(), n(p))).collect();
    let from = q[2].number().map(|t| t as Time);
    let ask =
        HistoryAsk { closes: &m.closes, now: m.now, step: time(&q[1]), from, live: &live, benchmark: q[4].text() };
    let points = history(&m.trades, &ask, zone);
    let flow = |f: &Flow| list([f.symbol.as_str().into(), f.side.text().into(), f.amount.into()]);
    let point = |p: &HistoryPoint| {
        let flows = list(p.flows.iter().map(flow));
        list([p.time.into(), p.value.into(), p.invested.into(), p.benchmark.into(), flows])
    };
    let some = points.iter().enumerate().filter(|(i, _)| i % 10 == 0 || i + 1 == points.len()).map(|(_, p)| point(p));
    let z = range_result(&points);
    list([(points.len() as f64).into(), list(some), vec![z.market, z.put_in, z.taken_out].into()])
}

fn told_journal(trades: &Json, period: Option<&str>, zone: &Zone) -> Json {
    let trades: Vec<Trade> = trades.list().iter().map(|t| Trade::read(t).unwrap()).collect();
    let ledger = Ledger::of(&trades, zone);
    let exits = journal::exits(&trades, &ledger, period, zone);
    let exit = |e: &journal::Exit| {
        let buys = list(e.buys.iter().map(|b| b.id.as_str().into()));
        list([e.trade.id.as_str().into(), e.net.into(), e.percent.into(), e.tags.clone().into(), buys])
    };
    let figures = |r: &journal::Results| {
        let own =
            [r.net, r.win_rate, r.average, r.average_win, r.average_loss, r.profit_factor, r.days_won, r.days_lost];
        list(
            [Json::from(r.count as f64)]
                .into_iter()
                .chain(own.map(|v| if v.is_finite() { v.into() } else { Json::Null })),
        )
    };
    let grouped = |(by, ..): &(journal::By, &str, &str)| {
        let mut all = journal::groups(&exits, *by, zone);
        all.sort_by(|a, b| a.0.cmp(&b.0));
        list(all.iter().map(|(name, own)| list([name.as_str().into(), figures(own)])))
    };
    list([
        list(exits.iter().map(exit)),
        figures(&journal::results(&exits)),
        list(journal::GROUPINGS.iter().map(grouped)),
        journal::lesson(&exits).into(),
        list(journal::open_buys(&trades, &ledger).iter().map(|t| t.id.as_str().into())),
    ])
}

fn told_strategy(q: &[Json]) -> Json {
    use strategy::*;
    let strikes: Vec<f64> = (0..41).map(|i| 60.0 + f64::from(i) * 2.5).collect();
    let (spot, now) = (n(&q[2]), time(&q[5]));
    let own = PRESETS.iter().find(|p| Some(p.id) == q[1].text()).unwrap();
    let made = preset_legs(own, &strikes, "2026-10-16", spot, n(&q[3]));
    let priced = |v: &Json| {
        let leg = Leg::read(v).unwrap();
        let ends = v.get("ends").number().map_or(Time::MAX, |t| t as Time);
        let (price, iv) = (leg.price.unwrap(), n(v.get("iv")));
        Priced { kind: leg.kind, qty: leg.qty, strike: leg.strike, price, iv, ends }
    };
    let legs: Vec<Priced> = q[4].list().iter().map(priced).collect();
    let left = |ends: Time, at: Time| (ends - at).max(0);
    let s = summary(&legs, spot, now, &left).unwrap();
    let figures = [s.chance, s.delta, s.gamma, s.theta, s.vega].map(Json::from);
    let first = [s.cost.into(), s.most.into(), s.least.into(), s.breakevens.into()];
    let later = [0.8, 1.0, 1.3].map(|k| profit(&legs, spot * k, now + 10 * DAY, &left).into());
    list([list(made.iter().map(Leg::json)), list(first.into_iter().chain(figures)), list(later)])
}

fn answer(q: &[Json], m: &Market, zone: &Zone) -> Json {
    let text = |k: usize| q[k].text().unwrap();
    match text(0) {
        "alert" => Alert::read(&q[1]).map_or(Json::Null, |a| a.json()),
        "describe" => Alert::read(&q[1]).unwrap().describe("AAPL", text(2)).into(),
        "study text" => study_text(text(1), "Alert").into(),
        "hash" => hash_script(text(1)).into(),
        "level" => number(a_line(&q[1]).level(time(&q[3]), &clock(&q[2]), 3.0)),
        "bars" => {
            let mut whole =
                Json::parse(r#"{"id":"x","symbol":"A:B","repeat":false,"active":true,"created":0}"#).unwrap();
            q[1].entries().iter().for_each(|(k, v)| whole.set(k, v.clone()));
            let bar = |v: &Json| BarClose { time: time(v.get("time")), close: n(v.get("close")) };
            Alert::read(&whole).unwrap().terms[0].is_met_by_bars(bar(&q[2]), bar(&q[3]), &Clock::Continuous).into()
        }
        "account" => Account::read(&q[1], 1.0).map_or(Json::Null, |a| a.json()),
        "order" => Request::read(&q[1]).unwrap_err().into(),
        "history" => told_history(q, m, zone),
        "journal" => told_journal(&q[1], q[2].text(), zone),
        "strategy" => told_strategy(q),
        "legs" => list(strategy::read_legs(&q[1]).iter().map(|l| l.json())),
        "tags" => {
            let known: Vec<String> = q[2].list().iter().filter_map(|t| Some(t.text()?.to_string())).collect();
            journal::read_tags(text(1), &known).into()
        }
        "readable" => TradeChange::read(&q[1]).is_some().into(),
        "portfolio alert" => PortfolioAlert::read(&q[1]).map_or(Json::Null, |a| list([a.json(), a.describe().into()])),
        "dollars" => list([dollars(n(&q[1])).into(), signed_dollars(n(&q[1])).into()]),
        other => panic!("no such question: {other}"),
    }
}

fn changed(start: &Json, steps: &Json) -> Json {
    let mut copy = TradeCopy::read(start).unwrap();
    list(steps.list().iter().map(|step| {
        copy.apply(TradeChange::read(step.at(0)).unwrap());
        list([step.at(0).clone(), copy.json()])
    }))
}

fn settled(steps: &Json) -> Json {
    let first = Json::parse(r#"{"version":1,"entries":{"tickr:a":"1","tickr:b":"2"}}"#).unwrap();
    let mut copy = SettingsCopy::read(&first).unwrap();
    list(steps.list().iter().map(|step| {
        let told = match SettingsChange::read(step.at(0)) {
            None => "refused".into(),
            Some(change) => {
                if copy.apply(change) {
                    copy.json()
                } else {
                    "stale".into()
                }
            }
        };
        list([step.at(0).clone(), told])
    }))
}

/// Where two answers first differ.
fn differs(got: &Json, want: &Json, at: String) -> String {
    if let (Json::List(a), Json::List(b)) = (got, want)
        && let Some(k) = (0..a.len().min(b.len())).find(|k| !same(&a[*k], &b[*k]))
    {
        return differs(&a[k], &b[k], format!("{at}[{k}]"));
    }
    if let Json::Object(a) = got
        && let Some((k, v)) = a.iter().find(|(k, v)| !same(v, want.get(k)))
    {
        return differs(v, want.get(k), format!("{at}.{k}"));
    }
    let cut = |v: &Json| v.to_string().chars().take(300).collect::<String>();
    format!("{at}\n    got  {}\n    want {}", cut(got), cut(want))
}

#[test]
fn shared_rules_are_as_today() {
    let rows = Json::parse(include_str!("shared.json")).unwrap();
    // A day is a person's own, so answers.sh works them all out in one place.
    let zone = Zone::named("Europe/Istanbul");
    let m = market(&rows);
    let mut wrong = Vec::new();
    for row in rows.list() {
        let all = row.list();
        let (got, want, asked) = match row.at(0).text().unwrap() {
            "watch" => (watch(&all[1], &all[2]), &all[2], &all[..1]),
            "paper" => (play(&all[1]), &all[1], &all[..1]),
            "changes" => (changed(&all[1], &all[2]), &all[2], &all[..1]),
            "settings" => (settled(&all[1]), &all[1], &all[..1]),
            "trades" => (summary(&m, &zone), &all[2], &all[..1]),
            _ => (answer(&all[..all.len() - 1], &m, &zone), &all[all.len() - 1], &all[..all.len() - 1]),
        };
        if !same(&got, want) {
            let asked: String = Json::List(asked.to_vec()).to_string().chars().take(300).collect();
            wrong.push(format!("{asked}\n  {}", differs(&got, want, String::new())));
        }
    }
    assert!(rows.list().len() > 300);
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(16)].join("\n"));
}
