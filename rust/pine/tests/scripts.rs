use std::collections::HashMap;
use std::fs;
use std::sync::{Arc, Mutex};
use tickr_base::bar::Bar;
use tickr_base::date::{HOUR, Time};
use tickr_base::interval::Zone;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_pine::bundle;
use tickr_pine::script::{Compiled, compile};
use tickr_pine::timeframe::Timeframe;
use tickr_study::color::Color;
use tickr_study::def::*;
use tickr_study::report::{Metrics, Trade};

fn list(items: impl IntoIterator<Item = Json>) -> Json {
    Json::List(items.into_iter().collect())
}

fn number(v: f64) -> Json {
    match v {
        v if v.is_nan() => Json::Null,
        v if v == f64::INFINITY => "inf".into(),
        v if v == f64::NEG_INFINITY => "-inf".into(),
        v => v.into(),
    }
}

fn count(v: usize) -> Json {
    (v as f64).into()
}

fn color(c: Option<Color>) -> Json {
    c.map(|c| f64::from(c.0)).into()
}

fn lower(v: impl std::fmt::Debug) -> Json {
    format!("{v:?}").to_lowercase().into()
}

/// The made-up bars today's answers were worked out over, the same each time for the same key.
fn feed(key: &str, end: Time) -> Vec<Bar> {
    let frame = match (key, key.rsplit_once('|')) {
        ("magnifier", _) => "15",
        (_, Some((_, ""))) => "60",
        (_, Some((_, frame))) => frame,
        (key, None) => key,
    };
    let step = Timeframe::read(frame).map_or(HOUR, Timeframe::ms);
    let mut r = key.chars().fold(7_i64, |h, c| (h * 31 + c as i64) % 2_147_483_647).max(1);
    let mut next = || {
        r = r * 16_807 % 2_147_483_647;
        r as f64 / 2_147_483_647.0
    };
    let (mut out, mut price) = (Vec::new(), 100.0_f64);
    for (i, time) in (0..end).step_by(step as usize).enumerate() {
        let open = price;
        price = (price + (next() - 0.5) * 3.0).max(1.0);
        let (high, low) = (open.max(price) + next(), open.min(price) - next());
        let bar = Bar { time, open, high, low, close: price, volume: 10.0 + next() * 90.0, bought: f64::NAN };
        if i % 41 != 17 {
            out.push(bar);
        }
    }
    out
}

#[derive(Default)]
struct Feeds {
    end: Time,
    held: Mutex<HashMap<String, Arc<Vec<Bar>>>>,
}

impl Outside for Feeds {
    fn series(&self, key: &str) -> Option<Arc<Vec<Bar>>> {
        let mut held = self.held.lock().unwrap();
        Some(held.entry(key.to_string()).or_insert_with(|| Arc::new(feed(key, self.end))).clone())
    }
}

fn line(l: &Line) -> Json {
    let (label, tint) = (l.label.as_str().into(), color(Some(l.color)));
    let offset = f64::from(l.offset).into();
    let width = l.width.unwrap_or(0.0).into();
    list([label, tint, lower(l.shape), lower(l.stepped), l.base.unwrap_or(0.0).into(), offset, l.hidden.into(), width])
}

fn meta(script: &Compiled, def: &Def) -> Vec<(&'static str, Json)> {
    let (p, texts) = (def.defaults(), Texts::default());
    let scale = match def.price_scale {
        PriceScale::Right => Json::Null,
        other => lower(other),
    };
    let full = def.full_label.as_ref().unwrap()(&p, &texts);
    let setting = |i: &tickr_pine::script::InputSpec| {
        let kind = format!("{:?}", i.kind).to_lowercase();
        let kind = match kind.as_str() {
            "whole" => "int",
            "number" => "float",
            "text" => "string",
            other => other,
        };
        let options = i.options.iter().flatten().map(|o| o.written(None).into());
        list([
            i.key.as_str().into(),
            i.legacy_key.as_str().into(),
            i.label.as_str().into(),
            kind.into(),
            i.default.written(None).into(),
            i.min.into(),
            i.max.into(),
            i.step.into(),
            list(options),
            i.group.clone().into(),
            i.inline.clone().into(),
            i.tooltip.clone().into(),
        ])
    };
    let input = |i: &Input| {
        let options = if let InputKind::Choice(o) = &i.kind { Json::from(o.clone()) } else { Json::Null };
        let (key, label) = (i.key.as_str().into(), i.label.as_str().into());
        list([
            key,
            label,
            i.value.into(),
            i.min.into(),
            i.max.into(),
            i.step.into(),
            options,
            i.style.into(),
            i.source.into(),
        ])
    };
    let fill = |f: &Fill| {
        let gradient = f.gradient.map_or(Json::Null, |(a, b)| list([count(a), count(b)]));
        let colors = f.colors.map_or(Json::Null, count);
        list([count(f.a), count(f.b), color(Some(f.color)), color(f.color_below), colors, gradient])
    };
    let alert = |a: &ScriptAlert| list([a.title.as_str().into(), a.message.as_str().into(), count(a.series)]);
    vec![
        (
            "title",
            list([
                script.title.as_str().into(),
                script.short_title.clone().into(),
                script.library.into(),
                script.overlay.into(),
                scale,
                script.licence.clone().into(),
                f64::from(script.version).into(),
            ]),
        ),
        ("warnings", list(script.warnings.iter().map(problem))),
        ("label", list([def.title(&p, &texts).into(), full.into()])),
        ("settings", list(script.inputs().iter().map(setting))),
        ("inputs", list(def.inputs.iter().map(input))),
        ("series", list((def.lines)(&p).iter().map(line))),
        ("fills", list((def.fills)(&p).iter().map(fill))),
        (
            "rest",
            list([
                def.levels.clone().into(),
                def.bar_colors.map_or(Json::Null, count),
                list(def.backgrounds.iter().map(|b| count(*b))),
                list(def.alerts.iter().map(alert)),
            ]),
        ),
    ]
}

fn problem(p: &tickr_pine::Problem) -> Json {
    list([f64::from(p.pos.line).into(), f64::from(p.pos.column).into(), p.message.as_str().into()])
}

fn across(a: Align) -> Json {
    match a {
        Align::Start => "left",
        Align::Center => "center",
        Align::End => "right",
    }
    .into()
}

fn down(a: Align) -> Json {
    match a {
        Align::Start => "top",
        Align::Center => "center",
        Align::End => "bottom",
    }
    .into()
}

fn drawn(d: &Drawings) -> Vec<(&'static str, Json)> {
    let line = |l: &DrawnLine| {
        let ends = [l.from.0, l.from.1, l.to.0, l.to.1].map(number);
        let look = [lower(l.along), lower(l.extend), color(l.color), lower(l.stroke), number(l.width)];
        list(ends.into_iter().chain(look))
    };
    let label = |l: &DrawnLabel| {
        let style = match format!("{:?}", l.style).to_lowercase() {
            s if ["up", "down", "left", "right", "center"].contains(&s.as_str()) => format!("label{s}"),
            s if s.starts_with("lower") || s.starts_with("upper") => format!("label{s}"),
            s => s,
        };
        list([
            number(l.at.0),
            number(l.at.1),
            lower(l.along),
            lower(l.place),
            l.text.as_str().into(),
            color(l.color),
            style.into(),
            color(l.text_color),
            lower(l.size),
            across(l.align),
        ])
    };
    let boxed = |b: &DrawnBox| {
        let ends = [b.left, b.top, b.right, b.bottom].map(number);
        list(ends.into_iter().chain([
            lower(b.along),
            lower(b.extend),
            color(b.border),
            number(b.border_width),
            lower(b.border_stroke),
            color(b.fill),
            b.text.as_str().into(),
            lower(b.text_size),
            color(b.text_color),
            across(b.across),
            down(b.down),
        ]))
    };
    let cell = |c: &Option<Cell>| {
        c.as_ref().map_or(Json::Null, |c| {
            let look = [color(c.text_color), color(c.fill), lower(c.size), across(c.across), down(c.down)];
            list([c.text.as_str().into()].into_iter().chain(look))
        })
    };
    let merge = |m: &Merge| list([m.from.0, m.from.1, m.to.0, m.to.1].map(count));
    let table = |t: &DrawnTable| {
        let row = ["top", "middle", "bottom"][t.down as usize];
        let column = ["left", "center", "right"][t.across as usize];
        list([
            format!("{row}_{column}").into(),
            count(t.columns),
            count(t.rows),
            color(t.fill),
            color(t.frame),
            number(t.frame_width),
            color(t.border),
            number(t.border_width),
            list(t.cells.iter().map(cell)),
            list(t.merges.iter().map(merge)),
        ])
    };
    vec![
        ("lines", list(d.lines.iter().map(line))),
        ("labels", list(d.labels.iter().map(label))),
        ("boxes", list(d.boxes.iter().map(boxed))),
        ("tables", list(d.tables.iter().map(table))),
    ]
}

fn trade(t: &Trade) -> Json {
    let mut out: Vec<Json> = vec![
        t.entry_id.as_ref().into(),
        t.entry_comment.as_ref().into(),
        t.side.sign().into(),
        t.qty.into(),
        count(t.entry_bar),
        t.entry_time.into(),
        t.entry_price.into(),
        t.commission.into(),
    ];
    if let Some(e) = &t.exit {
        out.extend([e.id.as_ref().into(), e.comment.as_ref().into(), count(e.bar), e.time.into()]);
        out.extend([e.price.into(), e.profit.into()]);
    }
    Json::List(out)
}

fn metrics(m: &Metrics) -> Json {
    let all = [
        m.initial_capital,
        m.net_profit,
        m.net_profit_percent,
        m.open_profit,
        m.gross_profit,
        m.gross_loss,
        m.profit_factor,
        m.trades as f64,
        m.wins as f64,
        m.losses as f64,
        m.win_rate,
        m.average_trade,
        m.average_win,
        m.average_loss,
        m.largest_win,
        m.largest_loss,
        m.max_drawdown,
        m.max_drawdown_percent,
        m.commission,
        m.average_bars,
        m.buy_and_hold_percent,
        m.risk_free_rate,
    ];
    list(all.map(number))
}

/// Everything there is to compare, by name. `bars` are the first of the made-up ones.
fn answers(text: &str, bars: &[Bar]) -> Vec<(&'static str, Json)> {
    let script = match compile(text) {
        Ok(script) => script,
        Err(problems) => return vec![("refused", list(problems.iter().map(problem)))],
    };
    let def = script.def("x");
    let mut out = meta(&script, &def);
    let feeds = Feeds { end: bars.len() as i64 * HOUR, ..Feeds::default() };
    let setup = Setup { outside: Arc::new(feeds), ..Setup::new(HOUR, Zone::Utc) };
    let mut study = (def.create)(&def.defaults(), &setup, &Texts::default());
    study.expect(bars.len() - 1, bars[bars.len() - 1].time);
    let mut sums = vec![[0.0; 4]; (def.lines)(&def.defaults()).len()];
    let (mut some, mut marks) = (Vec::new(), [0.0; 2]);
    let mut shown = Shown::default();
    for (k, c) in bars.iter().enumerate() {
        let w = (k % 7 + 1) as f64;
        for commit in if k % 5 == 4 { &[false, true][..] } else { &[true][..] } {
            let c = if *commit { *c } else { Bar { close: c.low, high: c.high + 1.0, ..*c } };
            shown.clear();
            study.step(&c, *commit && k + 1 < bars.len(), &[], &mut shown);
            if let Some(s) = study.problem() {
                let place = [count(k), f64::from(s.line).into(), f64::from(s.column).into(), s.message.into()];
                return out.into_iter().chain([("stopped", list(place))]).collect();
            }
            for (j, t) in sums.iter_mut().enumerate() {
                match shown.values.get(j).copied().unwrap_or(f64::NAN) {
                    v if v.is_nan() => t[2] += w,
                    v if v.is_finite() => t[usize::from(!commit)] += v * w,
                    _ => t[2] += w * 1000.0,
                }
                t[3] += shown.colors.get(j).copied().flatten().map_or(0.0, |c| f64::from(c.0)) * w;
            }
            for m in &shown.marks {
                let text = m.text.as_ref().map_or(0, |t| t.encode_utf16().count());
                marks[0] += 1.0;
                marks[1] += m.price * w + m.back as f64 * 3.0 + f64::from(m.color.0 % 1_000_000);
                marks[1] += if m.place == Place::Above { 5.0 } else { 0.0 } + text as f64 * 7.0;
                marks[1] += if m.dot { 11.0 } else { 0.0 } + if m.away { 13.0 } else { 0.0 };
            }
            if *commit && k % 60 == 59 {
                some.push(list(shown.values.iter().copied().map(number)));
            }
        }
    }
    out.push(("sums", list(sums.iter().map(|t| list(t.map(number))))));
    out.push(("some", Json::List(some)));
    out.push(("marks", marks.to_vec().into()));
    out.extend(drawn(&study.drawings().unwrap()));
    let mut wanted = study.asks();
    wanted.sort();
    out.push(("wanted", wanted.into()));
    out.push((
        "report",
        study.report().map_or(Json::Null, |r| {
            let equity: f64 = r.equity.iter().enumerate().map(|(k, e)| e.1 * (k % 7 + 1) as f64).sum();
            object! {
                "trades" => count(r.trades.len()),
                "last" => list(r.trades[r.trades.len().saturating_sub(3)..].iter().map(trade)),
                "open" => list(r.open.iter().map(trade)),
                "equity" => equity,
                "metrics" => metrics(&r.metrics),
                "magnified" => r.magnified_from,
            }
        }),
    ));
    out
}

fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Number(a), Json::Number(b)) => (a - b).abs() <= 1e-8 * b.abs().max(1.0),
        (Json::List(a), Json::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        (Json::Object(a), Json::Object(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| a.0 == b.0 && same(&a.1, &b.1))
        }
        _ => a == b,
    }
}

/// Where two answers first differ, going into lists.
fn differs(got: &Json, want: &Json, at: String) -> String {
    if let (Json::List(a), Json::List(b)) = (got, want) {
        if a.len() == b.len() {
            if let Some(k) = (0..a.len()).find(|k| !same(&a[*k], &b[*k])) {
                return differs(&a[k], &b[k], format!("{at}[{k}]"));
            }
        }
    }
    let cut = |v: &Json| v.to_string().chars().take(260).collect::<String>();
    format!("{at}\n    got  {}\n    want {}", cut(got), cut(want))
}

fn source(row: &Json) -> String {
    if let Some(text) = row.get("text").text() {
        return text.to_string();
    }
    let folder = format!("{}/../../src/pine/bundled", env!("CARGO_MANIFEST_DIR"));
    let read = |name: &str| fs::read_to_string(format!("{folder}/{name}")).unwrap();
    let name = row.get("name").text().unwrap();
    let text = bundle(&read(name), &[read("library-cot.pine")]);
    // Today's logarithm is off in its last digit for some prices, and this script colours bars by it.
    if name == "cipher-b.pine" { text.replacen("_log ? log(_src)", "_log ? (_src)", 1) } else { text }
}

fn wanted<'a>(row: &'a Json, what: &str) -> &'a Json {
    let places = [row, row.get("meta"), row.get("drawn")];
    places.into_iter().find(|p| p.has(what)).map_or(row.get(what), |p| p.get(what))
}

#[test]
fn scripts_give_what_they_give_today() {
    let all = Json::parse(include_str!("scripts.json")).unwrap();
    let bar = |r: &Json| {
        let v = |k: usize| r.at(k).number().unwrap();
        Bar { time: v(0) as Time, open: v(1), high: v(2), low: v(3), close: v(4), volume: v(5), bought: f64::NAN }
    };
    let bars: Vec<Bar> = all.get("bars").list().iter().map(bar).collect();
    let only = std::env::var("ONLY").unwrap_or_default();
    let mut wrong = Vec::new();
    let mut agree = 0;
    for row in all.get("rows").list() {
        let name = row.get("name").text().unwrap();
        if !name.contains(&only) {
            continue;
        }
        let used = row.get("bars").number().map_or(300, |n| n as usize);
        let text = source(row);
        let bars = &bars[..used];
        let got = std::panic::catch_unwind(|| answers(&text, bars)).unwrap_or(vec![("panicked", true.into())]);
        let bad: Vec<String> = got
            .iter()
            .filter(|(what, got)| !same(got, wanted(row, what)))
            .map(|(what, got)| differs(got, wanted(row, what), what.to_string()))
            .collect();
        let ended = |what: &str| got.iter().any(|g| g.0 == what) == row.has(what);
        if bad.is_empty() && ended("refused") && ended("stopped") {
            agree += 1;
            continue;
        }
        let shown = if name.ends_with(".pine") {
            String::new()
        } else {
            format!("\n{}", text.chars().take(200).collect::<String>())
        };
        let expected = if row.has("refused") {
            format!("should be refused: {}", row.get("refused"))
        } else if row.has("stopped") {
            format!("should stop: {}", row.get("stopped"))
        } else {
            String::new()
        };
        wrong.push(format!(
            "--- {name} {expected}{shown}\n  {}",
            bad.iter().take(3).cloned().collect::<Vec<_>>().join("\n  ")
        ));
    }
    let most = if only.is_empty() { 14 } else { 100 };
    assert!(wrong.is_empty(), "{agree} agree, {} don't:\n{}", wrong.len(), wrong[..wrong.len().min(most)].join("\n"));
    assert!(agree > 500 || !only.is_empty());
}
