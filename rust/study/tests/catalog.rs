use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::{HOUR, Time};
use tickr_base::interval::Zone;
use tickr_base::json::Json;
use tickr_study::catalog;
use tickr_study::color::Color;
use tickr_study::def::*;

struct Made {
    points: Arc<Vec<Point>>,
    facts: Arc<Vec<Fundamentals>>,
    other: Arc<Vec<Bar>>,
}

impl Outside for Made {
    fn derivatives(&self, _kind: Derivative) -> Arc<Vec<Point>> {
        self.points.clone()
    }
    fn fundamentals(&self) -> Arc<Vec<Fundamentals>> {
        self.facts.clone()
    }
    fn series(&self, _key: &str) -> Option<Arc<Vec<Bar>>> {
        Some(self.other.clone())
    }
}

fn n(v: &Json) -> f64 {
    v.number().unwrap_or(f64::NAN)
}

fn bars(rows: &Json) -> Vec<Bar> {
    let bar = |r: &Json| Bar {
        time: n(r.at(0)) as Time,
        open: n(r.at(1)),
        high: n(r.at(2)),
        low: n(r.at(3)),
        close: n(r.at(4)),
        volume: n(r.at(5)),
        bought: n(r.at(6)),
    };
    rows.list().iter().map(bar).collect()
}

fn list(items: impl IntoIterator<Item = Json>) -> Json {
    Json::List(items.into_iter().collect())
}

fn color(c: Option<Color>) -> Json {
    c.map(|c| f64::from(c.0)).into()
}

fn lower(v: impl std::fmt::Debug) -> Json {
    format!("{v:?}").to_lowercase().into()
}

fn place(p: Place) -> Json {
    lower(p)
}

fn extend(e: Extend) -> Json {
    lower(e)
}

fn drawn(d: &Drawings) -> Json {
    let line = |l: &DrawnLine| {
        list([
            l.from.0.into(),
            l.from.1.into(),
            l.to.0.into(),
            l.to.1.into(),
            extend(l.extend),
            color(l.color),
            lower(l.stroke),
            l.width.into(),
        ])
    };
    let label = |l: &DrawnLabel| {
        let style = match l.style {
            LabelStyle::None => "none".to_string(),
            other => format!("label_{}", format!("{other:?}").to_lowercase()),
        };
        let align = match l.align {
            Align::Start => "left",
            Align::Center => "center",
            Align::End => "right",
        };
        list([
            l.at.0.into(),
            l.at.1.into(),
            lower(l.place),
            l.text.clone().into(),
            color(l.color),
            style.into(),
            color(l.text_color),
            lower(l.size),
            align.into(),
        ])
    };
    let boxed = |b: &DrawnBox| {
        list([b.left.into(), b.top.into(), b.right.into(), b.bottom.into(), extend(b.extend), color(b.fill)])
    };
    tickr_base::object! {
        "lines" => list(d.lines.iter().map(line)),
        "labels" => list(d.labels.iter().map(label)),
        "boxes" => list(d.boxes.iter().map(boxed)),
    }
}

fn described(d: &Def, p: &Params, with_inputs: bool) -> Vec<(&'static str, Json)> {
    let texts = Texts::default();
    let input = |i: &Input| {
        let options = if let InputKind::Choice(o) = &i.kind { Json::from(o.clone()) } else { Json::Null };
        list([
            i.key.clone().into(),
            i.label.clone().into(),
            i.value.into(),
            i.min.into(),
            i.max.into(),
            i.step.into(),
            options,
        ])
    };
    let line = |l: &Line| {
        let shape = if let Shape::Candles { .. } = l.shape { "candles".into() } else { lower(l.shape) };
        list([
            l.label.clone().into(),
            color(Some(l.color)),
            shape,
            lower(l.stepped),
            f64::from(l.offset).into(),
            l.hidden.into(),
            l.width.unwrap_or(0.0).into(),
        ])
    };
    let fill = |f: &Fill| list([(f.a as f64).into(), (f.b as f64).into(), color(Some(f.color)), color(f.color_below)]);
    let guides = list([
        d.range.map(|(a, b)| vec![a, b]).into(),
        d.levels.clone().into(),
        d.midline.into(),
        d.band.map_or(Json::Null, |b| list([color(Some(b.color)), b.gradient.into()])),
        d.autoscale.into(),
    ]);
    vec![
        ("label", d.title(p, &texts).into()),
        ("full", d.full_name(p, &texts).into()),
        ("group", d.group.name().into()),
        ("overlay", d.overlay.into()),
        ("about", d.about.clone().into()),
        ("inputs", if with_inputs { list(d.inputs.iter().map(input)) } else { Json::Null }),
        ("lines", list((d.lines)(p).iter().map(line))),
        ("fills", list((d.fills)(p).iter().map(fill))),
        ("guides", guides),
    ]
}

fn shown(d: &Def, p: &Params, bars: &[Bar], setup: &Setup) -> Vec<(&'static str, Json)> {
    let mut study = (d.create)(p, setup, &Texts::default());
    let mut sums = vec![[0.0; 4]; (d.lines)(p).len()];
    let mut marks = Vec::new();
    let mut out = Shown::default();
    for (i, c) in bars.iter().enumerate() {
        let weight = (i % 7 + 1) as f64;
        for commit in [false, true] {
            let c = if commit { *c } else { Bar { close: c.low, high: c.high + 1.0, ..*c } };
            out.clear();
            study.step(&c, commit, &[], &mut out);
            for (k, s) in sums.iter_mut().enumerate() {
                let v = out.values.get(k).copied().unwrap_or(f64::NAN);
                if v.is_nan() {
                    s[2] += 1.0;
                } else if v.is_finite() {
                    s[usize::from(!commit)] += v * weight;
                }
                s[3] += out.colors.get(k).copied().flatten().map_or(0.0, |c| f64::from(c.0)) * weight;
            }
            for m in &out.marks {
                marks.push(list([
                    (i as f64).into(),
                    commit.into(),
                    (m.back as f64).into(),
                    m.price.into(),
                    place(m.place),
                    color(Some(m.color)),
                    m.text.clone().into(),
                    m.away.into(),
                ]));
            }
        }
    }
    let ray = |r: &Ray| list([(r.index as f64).into(), r.price.into(), color(Some(r.color))]);
    vec![
        ("sums", list(sums.iter().map(|s| Json::from(s.to_vec())))),
        ("marks", (marks.len() as f64).into()),
        ("some", list(marks.into_iter().step_by(9).take(12))),
        ("rays", list(study.rays().iter().map(ray))),
        ("drawn", study.drawings().map_or(Json::Null, |d| drawn(&d))),
    ]
}

/// Equal but for the last digits of numbers.
fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Number(a), Json::Number(b)) => (a - b).abs() <= 1e-9 * b.abs().max(1.0),
        (Json::List(a), Json::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        (Json::Object(a), Json::Object(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| a.0 == b.0 && same(&a.1, &b.1))
        }
        _ => a == b,
    }
}

fn cut(v: &Json) -> String {
    v.to_string().chars().take(300).collect()
}

#[test]
fn the_catalog_is_as_today() {
    let answers = Json::parse(include_str!("catalog.json")).unwrap();
    let chart = bars(answers.get("bars"));
    let point = |r: &Json| Point { time: n(r.at(0)) as Time, value: n(r.at(1)) };
    let fact = |r: &Json| Fundamentals {
        time: n(r.at(0)) as Time,
        revenue: n(r.at(1)),
        net_income: n(r.at(2)),
        eps: n(r.at(3)),
        shares: n(r.at(4)),
        equity: n(r.at(5)),
    };
    let made = Made {
        points: Arc::new(answers.get("points").list().iter().map(point).collect()),
        facts: Arc::new(answers.get("facts").list().iter().map(fact).collect()),
        other: Arc::new(bars(answers.get("other"))),
    };
    let setup = Setup { outside: Arc::new(made), ..Setup::new(HOUR, Zone::Utc) };
    let mut wrong = Vec::new();
    let mut checked = 0;
    for row in answers.get("rows").list() {
        let id = row.get("id").text().unwrap();
        let d = catalog::find(id).unwrap_or_else(|| panic!("no {id}"));
        let mut p = d.defaults();
        for (key, value) in row.get("change").entries() {
            p.set(key, n(value));
        }
        let got = described(d, &p, !row.get("inputs").is_null());
        for (what, got) in got.into_iter().chain(shown(d, &p, &chart, &setup)) {
            checked += 1;
            if !same(&got, row.get(what)) {
                wrong.push(format!(
                    "{id} {} {what}:\n  got  {}\n  want {}",
                    row.get("change"),
                    cut(&got),
                    cut(row.get(what))
                ));
            }
        }
    }
    let ids: Vec<&str> = catalog::built_in().iter().map(|d| d.id.as_str()).collect();
    let mut wanted: Vec<&str> = answers.get("rows").list().iter().map(|r| r.get("id").text().unwrap()).collect();
    wanted.dedup();
    assert_eq!(ids, wanted);
    assert!(wrong.is_empty(), "{} of {checked} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(25)].join("\n"));
    assert!(checked > 3000, "only {checked}");
}

#[test]
fn colours_turn_as_today() {
    let answers = Json::parse(include_str!("catalog.json")).unwrap();
    for row in answers.get("hues").list() {
        assert_eq!(Color(n(row.at(0)) as u32).turned(n(row.at(1))), Color(n(row.at(2)) as u32), "{row}");
    }
}
