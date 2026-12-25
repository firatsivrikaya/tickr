use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, Time};
use tickr_base::interval::{Interval, Zone};
use tickr_base::json::Json;
use tickr_base::session::Session;
use tickr_market::bars::*;
use tickr_market::formula::Formula;
use tickr_market::hours::*;
use tickr_market::indices::*;
use tickr_market::phase::*;
use tickr_market::pine_symbol::pine_symbol;
use tickr_market::symbol::*;
use tickr_market::trades::*;

fn n(v: &Json) -> f64 {
    v.number().unwrap_or(f64::NAN)
}

fn time(v: &Json) -> Time {
    n(v) as Time
}

fn list(items: impl IntoIterator<Item = Json>) -> Json {
    Json::List(items.into_iter().collect())
}

fn read_bar(r: &Json) -> Bar {
    let v = |k: usize| n(r.at(k));
    Bar { time: time(r.at(0)), open: v(1), high: v(2), low: v(3), close: v(4), volume: v(5), bought: v(6) }
}

fn number(v: f64) -> Json {
    if v.is_nan() { Json::Null } else { v.into() }
}

fn row(c: &Bar) -> Json {
    list([
        c.time.into(),
        number(c.open),
        number(c.high),
        number(c.low),
        number(c.close),
        number(c.volume),
        number(c.bought),
    ])
}

fn interval(v: &Json) -> Interval {
    Interval::exact(v.text().unwrap()).unwrap()
}

fn zone(v: &Json) -> Zone {
    if v.text() == Some("utc") { Zone::Utc } else { Zone::NewYork }
}

fn lower(v: impl std::fmt::Debug) -> Json {
    format!("{v:?}").to_lowercase().into()
}

fn hours(v: &Json) -> Hours {
    match v.text().unwrap() {
        "futures" => FUTURES,
        "forex" => FOREX,
        "equity" => EQUITY_FUTURES,
        _ => BRENT,
    }
}

fn ticker(extended: &Json) -> Ticker {
    Ticker {
        symbol: "NASDAQ:AAPL".into(),
        price: 105.0,
        change: 5.0,
        change_percent: 5.0,
        volume: None,
        regular_close: Some(103.0),
        time: None,
        extended: match extended.text() {
            Some("pre") => Some(Extended::Pre),
            Some("post") => Some(Extended::Post),
            Some("overnight") => Some(Extended::Overnight),
            _ => None,
        },
        delayed: false,
    }
}

fn parts(s: &Session) -> [Time; 5] {
    [s.night_open, s.pre_open, s.open, s.close, s.post_close]
}

fn year(hours: Hours, year: i64) -> Json {
    let start = |month: i64, day: i64| Date { year, month, day }.start();
    let sessions = hours.sessions(start(1, 1), start(12, 31));
    let mut out = vec![Json::from(sessions.len() as i64)];
    for k in 0..5 {
        out.push(sessions.iter().zip(0..).map(|(s, i)| parts(s)[k] % 1_000_000_000 * (i % 5 + 1)).sum::<i64>().into());
    }
    Json::List(out)
}

/// Plays the steps, giving back the row with what this code answered in place of today's answers.
fn play_trades(row_: &[Json]) -> Json {
    let mut maker = Aggregator::new(interval(&row_[1]), Some(read_bar(&row_[2])));
    list(row_[3].list().iter().map(|step| {
        if step.at(0).text() == Some("resume") {
            maker.resume(read_bar(step.at(1)));
            return step.clone();
        }
        let made = maker.add(n(step.at(1)), n(step.at(2)), time(step.at(3)));
        list(step.list()[..4].iter().cloned().chain([made.map_or(Json::Null, |b| row(&b))]))
    }))
}

fn play_forming(steps: &Json) -> Json {
    let mut forming = Forming::default();
    list(steps.list().iter().map(|step| {
        let shown: Vec<Bar> = if step.at(0).text() == Some("push") {
            let (closes, counted) = (time(step.at(2)), time(step.at(3)));
            let (bar, next) = forming.push(read_bar(step.at(1)), closes, counted, step.at(4) == &Json::Bool(true));
            [bar].into_iter().chain(next).collect()
        } else {
            let changed = forming.trade(n(step.at(1)), time(step.at(2)), time(step.at(3)));
            forming.shown().filter(|_| changed).into_iter().collect()
        };
        let asked = step.list().len() - 1;
        list(step.list()[..asked].iter().cloned().chain([list(shown.iter().map(row))]))
    }))
}

fn answer(q: &[Json], days: &[Session], bars: &[Bar]) -> Json {
    let text = |i: usize| q[i].text().unwrap();
    match text(0) {
        "symbol" => {
            let s = Symbol::read(text(1));
            list([s.exchange.into(), s.ticker.as_ref().into(), lower(s.market), qualify(text(1)).as_ref().into()])
        }
        "index" => {
            let zone = if market_zone(text(1)) == Zone::Utc { "utc" } else { "new-york" };
            list([
                daily_series(text(1)).into(),
                cftc_code(text(1)).into(),
                index_source(text(1)).into(),
                zone.into(),
                index_hours(text(1)).is_some().into(),
            ])
        }
        "day" => market_day(text(1), time(&q[2])).into(),
        "search" => list(
            search_indices(text(1))
                .into_iter()
                .map(|s| list([s.id.into(), s.alias.into(), s.name.into(), s.note.into()])),
        ),
        "formula" => Formula::read(text(1)).map_or(Json::Null, |f| {
            let legs: Vec<f64> = (2..).map(f64::from).take(f.legs.len()).collect();
            list([f.text().into(), f.root.worth(&legs).into(), f.legs.clone().into()])
        }),
        "pine" => pine_symbol(text(1)).into(),
        "sessions" => year(hours(&q[1]), time(&q[2])),
        "trading" => {
            let (h, t) = (hours(&q[1]), time(&q[2]));
            list([h.session_day(t).into(), h.trading_day(t).into()])
        }
        "stocks" => {
            let day = |year: i64| Date { year, month: 1, day: 1 }.days();
            list((day(1997)..day(2035)).filter(|d| !us_stocks_trade(d * DAY)).map(Json::from))
        }
        "holiday" => is_us_stock_holiday(time(&q[1])).into(),
        "state" => {
            let s = market_state(days, time(&q[1]));
            list([lower(s.phase), s.changes_at.into(), s.next_open.into(), s.holiday.into()])
        }
        "after" => extended_quote(days, &ticker(&q[2]), time(&q[1]))
            .map_or(Json::Null, |e| list([e.label.into(), e.price.into(), e.change.into(), e.change_percent.into()])),
        "headline" => {
            let t = ticker(&q[1]);
            let (price, change) = headline(104.0, (!q[1].is_null()).then_some(&t));
            list([price.into(), number(change)])
        }
        "resample" => list(resample(bars, interval(&q[1]), zone(&q[2])).iter().map(row)),
        "regular" => list(resample_regular(bars, time(&q[1]), days).iter().map(|c| list(row(c).list()[..6].to_vec()))),
        "regular base" => {
            let natives: Vec<Interval> = q[2].list().iter().map(interval).collect();
            let base = regular_base(interval(&q[1]), &natives, time(&q[3]), time(&q[4]));
            base.map(|i| i.to_string()).into()
        }
        "trades" => play_trades(q),
        "forming" => play_forming(&q[1]),
        other => panic!("no such question: {other}"),
    }
}

fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Number(a), Json::Number(b)) => (a - b).abs() <= 1e-9 * b.abs().max(1.0),
        (Json::List(a), Json::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        _ => a == b,
    }
}

#[test]
fn markets_are_as_today() {
    let answers = Json::parse(include_str!("market.json")).unwrap();
    let session = |r: &Json| Session {
        night_open: time(r.at(0)),
        pre_open: time(r.at(1)),
        open: time(r.at(2)),
        close: time(r.at(3)),
        post_close: time(r.at(4)),
    };
    let days: Vec<Session> = answers.get("days").list().iter().map(session).collect();
    let bars: Vec<Bar> = answers.get("bars").list().iter().map(read_bar).collect();
    let mut wrong = Vec::new();
    for r in answers.get("rows").list() {
        // Steps are played as a whole, so their answers stay among what is asked.
        let played = matches!(r.at(0).text(), Some("trades" | "forming"));
        let asked = if played { r.list() } else { &r.list()[..r.list().len() - 1] };
        let want = &r.list()[r.list().len() - 1];
        let got = answer(asked, &days, &bars);
        if !same(&got, want) {
            let cut = |v: &Json| v.to_string().chars().take(300).collect::<String>();
            let question = if played { &asked[..2] } else { asked };
            wrong.push(format!("{}\n  got  {}\n  want {}", cut(&Json::List(question.to_vec())), cut(&got), cut(want)));
        }
    }
    assert!(answers.get("rows").list().len() > 400);
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(25)].join("\n"));
}
