use tickr_base::interval::{Interval, Zone};
use tickr_base::json::Json;
use tickr_base::number::number_text;
use tickr_base::session::{new_york_offset, new_york_time};

fn exact(value: &Json) -> Interval {
    Interval::exact(value.text().unwrap()).unwrap()
}

fn answer(row: &[Json]) -> Json {
    let text = |i: usize| row[i].text().unwrap();
    let time = |i: usize| row[i].number().unwrap() as i64;
    let written = |i: Option<Interval>| Json::from(i.map(|i| i.to_string()));
    match text(0) {
        "start" => {
            let zone = if text(3) == "utc" { Zone::Utc } else { Zone::NewYork };
            exact(&row[1]).start(time(2), zone).into()
        }
        "offset" => new_york_offset(time(1)).into(),
        "clock" => new_york_time(text(1), text(2)).into(),
        "parse" => written(Interval::parse(text(1))),
        "pine" => written(Interval::pine(text(1))),
        "label" => exact(&row[1]).label().into(),
        "name" => exact(&row[1]).name().into(),
        "ms" => exact(&row[1]).ms().into(),
        "base" => written(exact(&row[1]).base(&row[2].list().iter().map(exact).collect::<Vec<_>>())),
        "number" => number_text(row[1].number().unwrap()).into(),
        other => panic!("no such question: {other}"),
    }
}

#[test]
fn times_are_as_today() {
    let rows = Json::parse(include_str!("times.json")).unwrap();
    assert!(rows.list().len() > 2000);
    let wrong: Vec<String> = rows
        .list()
        .iter()
        .filter_map(|row| {
            let (want, asked) = row.list().split_last().unwrap();
            let got = answer(row.list());
            (got != *want).then(|| format!("{} gave {got}, not {want}", Json::List(asked.to_vec())))
        })
        .collect();
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(20)].join("\n"));
}


#[test]
fn json_survives_a_round_trip() {
    let text = r#"{"a":[1,-2.5,1e+300,true,null],"b":"line\nquote\" \\ é 😀","c":{}}"#;
    assert_eq!(Json::parse(text).unwrap().to_string(), text);
    assert_eq!(Json::parse(r#""\ud83d\ude00\u0041""#).unwrap(), Json::from("😀A"));
    for bad in ["", "{", "[1,]", "01", "1.", "\"\n\"", "tru", "[1] x", "\"\\u12\"", "{\"a\" 1}", "\"\\ud83d\\u12"] {
        assert!(Json::parse(bad).is_err(), "{bad}");
    }
    assert!(Json::parse(&"[".repeat(100_000)).is_err());
}
