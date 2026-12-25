use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::{MINUTE, Time};
use tickr_base::interval::{Interval, Zone};
use tickr_base::json::Json;
use tickr_study::catalog::{built_in, find};
use tickr_study::def::*;
use tickr_study::instance::{self, BuiltIn, Frames, Instance, LevelStyle, Source};
use tickr_study::profile::volume_profile;
use tickr_study::rules::{self, Rule};
use tickr_study::runner::{Feed, Placed, Runner, Showing};
use tickr_study::timeframe;

fn n(v: &Json) -> f64 {
    v.number().unwrap_or(f64::NAN)
}

fn list(items: impl IntoIterator<Item = Json>) -> Json {
    Json::List(items.into_iter().collect())
}

fn number(v: f64) -> Json {
    if v.is_nan() { Json::Null } else { v.into() }
}

fn count(v: usize) -> Json {
    (v as f64).into()
}

fn bars(rows: &Json) -> Vec<Bar> {
    let bar = |r: &Json| {
        let v = |k: usize| n(r.at(k));
        Bar { time: v(0) as Time, open: v(1), high: v(2), low: v(3), close: v(4), volume: v(5), bought: v(6) }
    };
    rows.list().iter().map(bar).collect()
}

fn live(c: &Bar) -> Bar {
    Bar { close: c.low, high: c.high + 1.0, ..*c }
}

fn digest(values: &[f64]) -> Json {
    let blanks = values.iter().filter(|v| v.is_nan()).count();
    let sum: f64 = values.iter().enumerate().filter(|(_, v)| !v.is_nan()).map(|(i, v)| v * (i % 7 + 1) as f64).sum();
    list([count(values.len()), count(blanks), sum.into(), number(values.last().copied().unwrap_or(f64::NAN))])
}

struct Warm(Option<Arc<Vec<Bar>>>);

impl Outside for Warm {
    fn history(&self, _interval: Interval) -> Option<Arc<Vec<Bar>>> {
        self.0.clone()
    }
}

fn seen(s: &Showing) -> Json {
    let mark = |m: &Placed| list([count(m.index), m.mark.price.into()]);
    let last = s.marks.len().saturating_sub(5);
    list([
        list(s.series.iter().map(|s| digest(&s.values))),
        list(s.marks[last..].iter().map(mark)),
        count(s.marks.len()),
        list(s.tip_marks.iter().map(mark)),
        list(s.rays.iter().map(|r| list([count(r.index), r.price.into()]))),
    ])
}

fn setup() -> Setup {
    Setup::new(15 * MINUTE, Zone::Utc)
}

fn runner(id: &str) -> Runner {
    let def = find(id).unwrap();
    let mut p = def.defaults();
    if id == "supertrend" {
        p.set("labels", 1.0);
    }
    Runner::new(def.clone(), p, setup(), Texts::default())
}

fn run(id: &str, bars: &[Bar]) -> Json {
    let mut x = runner(id);
    let mut shown = bars[200..600].to_vec();
    let mut told = Vec::new();
    x.reset(&shown);
    told.push(seen(&x.showing));
    for c in &bars[600..640] {
        x.tip(&live(c));
        x.commit(&shown[shown.len() - 1]);
        shown.push(*c);
        x.tip(&live(c));
        x.tip(c);
    }
    told.push(seen(&x.showing));
    let more = [&bars[..200], &shown].concat();
    x.begin(&more, 200);
    told.push(list([x.is_pending().into(), count(x.moved), seen(&x.showing)]));
    // In stretches, as a chart does it to keep drawing.
    while !x.advance(&more, Some(std::time::Instant::now())) {}
    told.push(list([x.is_pending().into(), count(x.moved), seen(&x.showing)]));
    Json::List(told)
}

fn fed(bars: &[Bar]) -> Json {
    let (mut a, mut b) = (runner("rsi"), runner("ema"));
    let line = |a: &Runner| {
        let values = Arc::new(a.showing.series[0].values.clone());
        vec![Some(Feed { values, settled: a.settled().unwrap() })]
    };
    let mut shown = bars[..300].to_vec();
    a.reset(&shown);
    b.feeds = line(&a);
    b.reset(&shown);
    let first = seen(&b.showing);
    for c in &bars[300..330] {
        a.commit(&shown[shown.len() - 1]);
        shown.push(*c);
        a.tip(c);
        b.feeds = line(&a);
        b.follow(&shown);
    }
    list([first, seen(&b.showing)])
}

fn instances() -> Json {
    let mut all = Vec::new();
    for (uid, id) in [("a", "ema"), ("b", "ema"), ("c", "rsi"), ("d", "ema"), ("e", "bb")] {
        instance::add(&mut all, Instance { uid: uid.into(), id: id.into(), ..Instance::default() });
    }
    let reads = |uid: &str, line: usize| vec![Source { input: "source".into(), uid: uid.into(), line }];
    all[0].sources = reads("c", 0);
    all[4].sources = reads("a", 0);
    all[1].timeframe = Interval::parse("1h");
    all[4].params.set("length", 30.0);
    all[3].sources = reads("e", 2);
    let uids = |all: &[Instance]| list(all.iter().map(|i| i.uid.as_str().into()));
    let order: Vec<Instance> = instance::source_order(&all).into_iter().map(|k| all[k].clone()).collect();
    let mut kept: Vec<Instance> = all.iter().filter(|i| i.uid != "a").cloned().collect();
    instance::keep_sourced(&mut kept);
    list([
        list(all.iter().map(|i| i.hue.into())),
        uids(&order),
        list(all.iter().map(|i| instance::label(&BuiltIn, &all, i).into())),
        instance::line_label(&BuiltIn, &all, &all[4], 1).into(),
        list(instance::readable_lines(find("bb").unwrap(), &all[4]).into_iter().map(count)),
        uids(&kept),
    ])
}

fn guides() -> Json {
    let styles =
        [LevelStyle { value: Some(3.0), ..Default::default() }, LevelStyle { hidden: true, ..Default::default() }];
    let first = instance::guides(find("fisher").unwrap(), &styles);
    let all = first.into_iter().chain(instance::guides(find("rsi").unwrap(), &[]));
    list(all.map(|g| list([g.value.into(), g.hidden.into(), g.middle.into(), g.color.is_some().into()])))
}

fn rule(v: &Json, bars: &[Bar]) -> Json {
    let usable = |id: &str| rules::indicators().find(|d| d.id == id).cloned();
    let Some(rule) = Rule::read(v, &usable) else {
        return Json::Null;
    };
    let outcome = |count: usize| {
        let bars = &bars[..count];
        let values = rule.values(&BuiltIn, bars, &setup());
        let told = values.and_then(|values| rule.evaluate(bars, &values));
        told.map_or(Json::Null, |o| list([o.pass.into(), o.value.into()]))
    };
    list([
        rule.json(),
        rule.describe(&BuiltIn).into(),
        rule.shown_label(&BuiltIn).into(),
        count(rule.bars_needed(&BuiltIn)),
        list([880, 700, 641, 333, 251, 2, 1].map(outcome)),
    ])
}

fn longer(q: &[Json], bars: &[Bar], warm: &[Bar]) -> Json {
    let zone = if q[3].text() == Some("utc") { Zone::Utc } else { Zone::NewYork };
    let warm = (q[4] == Json::Bool(true)).then(|| Arc::new(warm.to_vec()));
    let setup = Setup { outside: Arc::new(Warm(warm)), ..Setup::new(15 * MINUTE, zone) };
    let def =
        timeframe::on_timeframe(find(q[1].text().unwrap()).unwrap(), Interval::exact(q[2].text().unwrap()).unwrap());
    let p = def.defaults();
    let mut study = (def.create)(&p, &setup, &Texts::default());
    let mut out = [Vec::new(), Vec::new()];
    let mut shown = Shown::default();
    for c in bars {
        for (k, c) in [live(c), *c].iter().enumerate() {
            shown.clear();
            study.step(c, k == 1, &[], &mut shown);
            out[k].push(shown.values.first().copied().unwrap_or(f64::NAN));
        }
    }
    list([def.title(&p, &Texts::default()).into(), list(out.iter().map(|v| digest(v)))])
}

fn answer(q: &[Json], bars: &[Bar], warm: &[Bar]) -> Json {
    let at = |k: usize| n(&q[k]) as usize;
    let ids = |all: Vec<&str>| Json::from(all);
    match q[0].text().unwrap() {
        "longer" => longer(q, bars, warm),
        "supported" => ids(built_in().iter().filter(|d| timeframe::is_supported(d)).map(|d| d.id.as_str()).collect()),
        "choices" => list(timeframe::choices(at(1) as Time).map(|i| i.to_string().into())),
        "runner" => run(q[1].text().unwrap(), bars),
        "fed" => fed(bars),
        "profile" => volume_profile(&bars[at(1)..=at(2)], at(3), n(&q[4])).map_or(Json::Null, |v| {
            let ends = [v.most, v.value.0, v.value.1].map(count);
            list([v.low.into(), v.step.into(), v.up.into(), v.down.into()].into_iter().chain(ends))
        }),
        "rule" => rule(&q[1], bars),
        "for rules" => ids(rules::indicators().map(|d| d.id.as_str()).collect()),
        "frames" => {
            let end = |k: usize| q[k].text().and_then(Interval::exact);
            let frames = Frames { from: end(1), to: end(2) };
            let on = ["1T", "10T", "1s", "1m", "15m", "1h", "1d", "1M"].map(|i| Interval::exact(i).unwrap());
            list([frames.label().into(), list(on.map(|i| frames.shows(i).into()))])
        }
        "instances" => instances(),
        "guides" => guides(),
        other => panic!("no such question: {other}"),
    }
}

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

#[test]
fn indicators_run_as_today() {
    let all = Json::parse(include_str!("running.json")).unwrap();
    let (bars, warm) = (bars(all.get("bars")), bars(all.get("warm")));
    let cut = |v: &Json| v.to_string().chars().take(900).collect::<String>();
    let mut wrong = Vec::new();
    for row in all.get("rows").list() {
        let (want, asked) = row.list().split_last().unwrap();
        let got = answer(asked, &bars, &warm);
        if !same(&got, want) {
            wrong.push(format!("{}\n  got  {}\n  want {}", cut(&Json::List(asked.to_vec())), cut(&got), cut(want)));
        }
    }
    assert!(all.get("rows").list().len() > 55);
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(9)].join("\n"));
}
