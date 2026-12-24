use tickr_base::date::{MINUTE, Time};
use tickr_base::interval;
use tickr_base::json::Json;
use tickr_base::number::fixed;
use tickr_pine::timeframe::{Timeframe, period};
use tickr_pine::zone::{Zone, format_time, in_session, parse_date};
use tickr_pine::{color, format};
use tickr_study::color::Color;
use tickr_study::def::Setup;

fn answer(q: &[Json]) -> Json {
    let text = |i: usize| q[i].text().unwrap();
    let n = |i: usize| q[i].number().unwrap_or(f64::NAN);
    let time = |i: usize| n(i) as Time;
    let tint = |i: usize| Color(n(i) as u32);
    let written = |c: Color| Json::from(f64::from(c.0));
    match text(0) {
        "number" => format::number(n(1), q[2].text()).into(),
        "fixed" => fixed(n(1), n(2) as usize).into(),
        "transparency" => written(color::with_transparency(tint(1), n(2))),
        "palette" => written(color::PALETTE.iter().find(|p| p.0 == text(1)).unwrap().1),
        "gradient" => color::gradient(n(1), n(2), n(3), tint(4), tint(5)).map_or(Json::Null, written),
        "timeframe" => Timeframe::read(text(1)).map(Timeframe::ms).into(),
        "bucket" => {
            let zone = if text(3) == "utc" { interval::Zone::Utc } else { interval::Zone::NewYork };
            let frame = Timeframe::read(text(1)).unwrap();
            let bucket = frame.bucket(time(2), &Setup::new(MINUTE, zone));
            vec![bucket, frame.start(bucket)].into()
        }
        "period" => period(time(1)).into(),
        "offset" => Zone::named(text(1)).offset(time(2)).into(),
        "moment" => Zone::named(text(1)).moment(time(2)).into(),
        "format" => format_time(time(1), text(2), &Zone::named(text(3))).into(),
        "session" => in_session(time(1), text(2), &Zone::named(text(3))).into(),
        "date" => parse_date(text(1)).into(),
        other => panic!("no such question: {other}"),
    }
}

#[test]
fn values_are_as_today() {
    let rows = Json::parse(include_str!("values.json")).unwrap();
    assert!(rows.list().len() > 3000);
    let mut wrong = Vec::new();
    for row in rows.list() {
        let (want, asked) = row.list().split_last().unwrap();
        let got = answer(asked);
        if got != *want {
            wrong.push(format!("{} gave {got}, not {want}", Json::List(asked.to_vec())));
        }
    }
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(40)].join("\n"));
}

#[test]
fn a_zone_name_cannot_leave_its_folder() {
    for name in ["../../../etc/passwd", "/etc/passwd", "Europe/../../x", "", "Europe//London"] {
        assert_eq!(Zone::named(name).offset(1_700_000_000_000), 0, "{name}");
    }
}

/// Today's reads these as if the offset weren't there.
#[test]
fn an_offset_after_gmt_counts() {
    assert_eq!(parse_date("01 Jul 2021 13:30 GMT-5"), parse_date("01 Jul 2021 18:30 UTC"));
    assert_eq!(parse_date("01 Jul 2021 13:30 UTC+3"), parse_date("01 Jul 2021 10:30 UTC"));
}
