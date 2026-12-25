use crate::color::{BLUE, Color, ORANGE, PURPLE_BAND};
use crate::common::{choice, hlc3, length, number, titled};
use crate::def::{Def, Group, Line, Params, Profile, Setup, Shape, Study, study};
use crate::kernels::*;
use crate::momentum::{macd_inputs, macd_study};
use tickr_base::bar::Bar;

const NAN: f64 = f64::NAN;

fn volume(id: &str, name: &str) -> Def {
    Def::new(id, name, Group::Volume)
}

/// How far up its range a bar closed, from -1 to 1, by its volume.
fn money_flow(c: &Bar) -> f64 {
    let place = if c.high == c.low { 0.0 } else { (c.close - c.low - (c.high - c.close)) / (c.high - c.low) };
    place * c.volume
}

fn delta(p: &Params, setup: &Setup) -> Box<dyn Study> {
    let setup = setup.clone();
    let (line_only, never_resets) = (p.on("style"), p.on("reset"));
    let (mut session, mut total) = (None, 0.0);
    study(move |c, commit, out| {
        let now = Some(if never_resets { 0 } else { setup.session(c.time) });
        let base = if now == session { total } else { 0.0 };
        let known = !c.bought.is_nan();
        let next = if known { base + 2.0 * c.bought - c.volume } else { base };
        if commit {
            (session, total) = (now, next);
        }
        out.put(&[if known { next } else { NAN }]);
        if !line_only {
            out.put(&[if known { base } else { NAN }]);
        }
    })
}

fn profile(id: &str, name: &str, short: &'static str, kind: Profile) -> Def {
    volume(id, name)
        .overlay(true)
        .inputs(vec![
            number("rows", "Rows", 24.0),
            number("valueArea", "Value area %", 70.0),
            number("width", "Width %", 30.0),
        ])
        .label(titled(short, &["rows", "valueArea"]))
        .autoscale(false)
        .profile(kind)
}

pub fn all() -> Vec<Def> {
    vec![
        volume("obv", "On-Balance Volume")
            .smoothed(0)
            .label(titled("OBV", &[]))
            .lines(vec![Line::new("OBV", BLUE)])
            .create(|_, _| {
                let (mut prev, mut total) = (Prev::default(), Cum::default());
                study(move |c, commit, out| {
                    let before = prev.step(c.close, commit);
                    let signed = if c.close > before {
                        c.volume
                    } else if c.close < before {
                        -c.volume
                    } else {
                        0.0
                    };
                    out.put(&[total.step(signed, commit)]);
                })
            }),
        volume("cvd", "Cumulative Volume Delta")
            .smoothed(0)
            .inputs(vec![
                choice("reset", "Reset", 0, &["Each session", "Never"]),
                choice("style", "Style", 0, &["Candles", "Line"]),
            ])
            .label(titled("CVD", &[]))
            .about(
                "Volume bought at the ask minus volume sold at the bid, added up bar by bar. It needs each bar’s buy \
                 and sell split, which crypto pairs have; other markets show nothing.",
            )
            .lines_by(|p| {
                let line = Line::new("CVD", Color::rgb(0x00bcd4));
                if p.on("style") {
                    return vec![line];
                }
                let open = Line { label: "CVD open".to_string(), hidden: true, ..line.clone() };
                vec![line.shape(Shape::Candles { open: 1 }), open]
            })
            .create(delta),
        volume("mfi", "Money Flow Index")
            .smoothed(0)
            .inputs(vec![length(14.0)])
            .label(titled("MFI", &["length"]))
            .lines(vec![Line::new("MFI", Color::rgb(0x7e57c2))])
            .range(0.0, 100.0)
            .levels(&[20.0, 80.0])
            .midline(50.0)
            .band(PURPLE_BAND, false)
            .create(|p, _| {
                let mut prev = Prev::default();
                let (mut ups, mut downs) = (Sum::new(p.len("length")), Sum::new(p.len("length")));
                study(move |c, commit, out| {
                    let price = hlc3(c);
                    let d = price - prev.step(price, commit);
                    let flow = |counts: bool| match (d.is_nan(), counts) {
                        (true, _) => NAN,
                        (_, true) => price * c.volume,
                        _ => 0.0,
                    };
                    let (up, down) = (ups.step(flow(d > 0.0), commit), downs.step(flow(d < 0.0), commit));
                    out.put(&[if down == 0.0 { 100.0 } else { 100.0 - 100.0 / (1.0 + up / down) }]);
                })
            }),
        volume("cmf", "Chaikin Money Flow")
            .inputs(vec![length(20.0)])
            .label(titled("CMF", &["length"]))
            .lines(vec![Line::new("CMF", Color::rgb(0x43a047))])
            .levels(&[0.0])
            .create(|p, _| {
                let (mut flow, mut volumes) = (Sum::new(p.len("length")), Sum::new(p.len("length")));
                study(move |c, commit, out| {
                    out.put(&[flow.step(money_flow(c), commit) / volumes.step(c.volume, commit)]);
                })
            }),
        volume("ad", "Accumulation / Distribution")
            .label(titled("A/D", &[]))
            .lines(vec![Line::new("A/D", Color::rgb(0x999915))])
            .create(|_, _| {
                let mut total = Cum::default();
                study(move |c, commit, out| out.put(&[total.step(money_flow(c), commit)]))
            }),
        volume("pvo", "Percentage Volume Oscillator (PVO)")
            .inputs(macd_inputs())
            .label(titled("PVO", &["fast", "slow", "signal"]))
            .lines(vec![
                Line::new("Histogram", Color::rgb(0x888888)).shape(Shape::Histogram),
                Line::new("PVO", BLUE),
                Line::new("Signal line", ORANGE),
            ])
            .midline(0.0)
            .create(|p, _| macd_study(p, |c| c.volume, true)),
        volume("klinger", "Klinger Oscillator")
            .label(titled("Klinger", &[]))
            .lines(vec![Line::new("Klinger", BLUE), Line::new("Signal", Color::rgb(0x43a047))])
            .create(|_, _| {
                let mut prev = Prev::default();
                let (mut fast, mut slow, mut signal) = (Smooth::ema(34), Smooth::ema(55), Smooth::ema(13));
                study(move |c, commit, out| {
                    let price = hlc3(c);
                    let rose = price - prev.step(price, commit) >= 0.0;
                    let signed = if rose { c.volume } else { -c.volume };
                    let v = fast.step(signed, commit) - slow.step(signed, commit);
                    out.put(&[v, signal.step(v, commit)]);
                })
            }),
        profile("vrvp", "Volume Profile (visible range)", "VRVP", Profile::Visible),
        profile("svp", "Session Volume Profile", "SVP", Profile::Sessions).about(
            "Volume at each price for every trading session, drawn from the session's start; intraday charts only.",
        ),
    ]
}
