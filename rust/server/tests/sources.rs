//! What today's server reads out of other people's files, read here.

use std::collections::{BTreeMap, HashMap};
use tickr_base::bar::Bar;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_server::companies::{Fact, read_company};
use tickr_server::cot::column;
use tickr_server::daily::*;
use tickr_server::funds::{company_key, last_four_quarters, read_report, summarize};
use tickr_server::istanbul::{index_bars, read_bulletin, read_history, read_official};
use tickr_server::treasury::read_curves;
use tickr_server::wire::{bar_json, bars_json, read_bars};

/// Equal, but for the order of an object's fields, fields left out that are null, and the last digits of a power.
fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Number(a), Json::Number(b)) => a == b || (a - b).abs() <= 1e-12 * a.abs().max(b.abs()),
        (Json::List(a), Json::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        (Json::Object(x), Json::Object(y)) => {
            x.iter().all(|(k, v)| same(v, b.get(k))) && y.iter().all(|(k, v)| same(a.get(k), v))
        }
        _ => a == b,
    }
}

/// Where two answers part, to be read.
fn parting(a: &Json, b: &Json, at: &str) -> String {
    if let (Json::Object(x), Json::Object(_)) = (a, b) {
        for (k, v) in x.iter().filter(|(k, v)| !same(v, b.get(k))) {
            return parting(v, b.get(k), &format!("{at}.{k}"));
        }
    }
    if let (Json::List(x), Json::List(y)) = (a, b) {
        for (i, (v, w)) in x.iter().zip(y).enumerate().filter(|(_, (v, w))| !same(v, w)) {
            return parting(v, w, &format!("{at}[{i}]"));
        }
    }
    let short = |j: &Json| j.to_string().chars().take(300).collect::<String>();
    format!("{at}: {} for {}", short(a), short(b))
}

fn row(items: Vec<Json>) -> Json {
    Json::List(items)
}

fn answer(kind: &str, input: &Json) -> Json {
    let text = |v: &Json| v.text().unwrap_or("").to_string();
    let bars = |bars: &[Bar]| bars_json(bars);
    match kind {
        "fred" => bars(&read_fred(&text(input.at(0)), &text(input.at(1)))),
        "vix" => bars(&read_vix(&text(input))),
        "ecb" => bars(&from_euro_rates(&read_euro_rates(&text(input.at(0))), &text(input.at(1)))),
        "cot" => column(&text(input)).map_or(Json::Null, |c| {
            object! { "dataset" => c.dataset, "code" => c.code, "title" => c.title }
        }),
        "bistHistory" => row(read_history(input)
            .into_iter()
            .map(|(t, d)| row(vec![t.into(), d.close.into(), d.rate.into()]))
            .collect()),
        "bistOfficial" => read_official(&text(input)).map_or(Json::Null, |(t, d)| {
            object! { "t" => t, "o" => d.open, "h" => d.high, "l" => d.low, "c" => d.close }
        }),
        "bulletin" => read_bulletin(&text(input), "ZPX30.F").unwrap().as_ref().map(bar_json).into(),
        "curves" => {
            row(read_curves(&text(input)).into_iter().map(|(day, y)| row(vec![day.into(), y.into()])).collect())
        }
        "ounce" => bars(&ounce_prices(&text(input.at(0)), &read_bars(input.at(1)).unwrap()).unwrap()),
        "company" => read_company(&text(input.at(0)), input.at(1), input.at(2)).json,
        "key" => company_key(&text(input)).into(),
        "fund" => {
            let eps = input.at(1).list().iter().map(|e| (text(e.at(0)), e.at(1).number().unwrap()));
            summarize("NYSE:F", "u", &read_report(&text(input.at(0))), &eps.collect::<HashMap<_, _>>())
        }
        "four" => {
            let facts: Vec<Fact> = input.at(0).list().iter().filter_map(Fact::read).collect();
            last_four_quarters(&facts, input.at(1).number().unwrap() as i64 / 86_400_000).into()
        }
        _ => panic!("nothing reads {kind}"),
    }
}

#[test]
fn files_are_read_as_today() {
    let all = Json::parse(include_str!("sources.json")).unwrap();
    let mut wrong = Vec::new();
    for case in all.list() {
        let kind = case.at(0).text().unwrap();
        let got = answer(kind, case.at(1));
        if !same(&got, case.at(2)) {
            wrong.push(format!("{kind}{}", parting(&got, case.at(2), "")));
        }
    }
    assert!(wrong.is_empty(), "{} of {} differ\n{}", wrong.len(), all.list().len(), wrong.join("\n"));
}

#[test]
fn an_index_in_dollars_uses_the_last_rate_known() {
    let day = |close: f64, rate: Option<f64>| tickr_server::istanbul::IndexDay { close, rate, ..Default::default() };
    let days = BTreeMap::from([(1, day(100.0, None)), (2, day(110.0, Some(10.0))), (3, day(120.0, None))]);
    let closes = |bars: Vec<Bar>| bars.iter().map(|b| (b.time, b.open, b.close)).collect::<Vec<_>>();
    assert_eq!(closes(index_bars(&days, false)), [(1, 100.0, 100.0), (2, 100.0, 110.0), (3, 110.0, 120.0)]);
    assert_eq!(closes(index_bars(&days, true)), [(2, 11.0, 11.0), (3, 11.0, 12.0)]);
}

/// Real companies' filings, put in `/tmp/sec` by hand and answered by `./answers.sh sources`.
#[test]
#[ignore = "needs files fetched from the SEC"]
fn real_companies_are_read_as_today() {
    for name in ["aapl", "jpm", "tsla"] {
        let read =
            |end: &str| Json::parse(&std::fs::read_to_string(format!("/tmp/sec/{name}{end}.json")).unwrap()).unwrap();
        let (facts, company, wanted) = (read(""), read(".sub"), read(".answer"));
        let since = std::time::Instant::now();
        let got = read_company(name, &facts, &company).json;
        println!("{name} in {:?}", since.elapsed());
        assert!(same(&got, &wanted), "{name}{}", parting(&got, &wanted, ""));
    }
}
