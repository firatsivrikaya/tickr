use crate::color::{BLUE, Color, DOWN, LIGHT_BLUE_FILL, ORANGE, PINE_GREEN, PINE_RED, UP};
use crate::common::{AVERAGES, Average, choice, hl2, hlc3, least, length, number, stepped, titled, toggle};
use crate::def::{Def, Fill, Group, Line, Mark, Params, Place, Setup, Shape, Study, study};
use crate::kernels::*;

const NAN: f64 = f64::NAN;

fn trend(id: &str, name: &str) -> Def {
    Def::new(id, name, Group::Trend).overlay(true)
}

/// Upper, basis and lower.
fn channel(colors: [Color; 3]) -> (Vec<Line>, Vec<Fill>) {
    let lines = ["Upper", "Basis", "Lower"].iter().zip(colors).map(|(name, color)| Line::new(*name, color));
    (lines.collect(), vec![Fill::new(0, 2, LIGHT_BLUE_FILL)])
}

fn supertrend(p: &Params) -> Box<dyn Study> {
    let mut trend = SuperTrend::new(p.len("atr"), p.n("mult"));
    let labels = p.on("labels");
    let mut before = None;
    let mut first = true;
    study(move |c, commit, out| {
        let now = trend.step(c, commit);
        let middle = if first { NAN } else { (c.open + c.close) / 2.0 };
        let (line, side) = now.map_or((NAN, None), |(line, side)| (line, Some(side)));
        let on = |wanted: Trend| if side == Some(wanted) { line } else { NAN };
        out.put(&[on(Trend::Up), on(Trend::Down), middle]);
        if labels && before.is_some() && side != before {
            let (place, color, text) = match side {
                Some(Trend::Up) => (Place::Below, UP, "Buy"),
                _ => (Place::Above, DOWN, "Sell"),
            };
            out.marks.push(Mark { text: Some(text.to_string()), ..Mark::new(line, place, color) });
        }
        if commit {
            before = side;
            first = false;
        }
    })
}

fn ichimoku() -> Def {
    fn middle(period: usize) -> impl FnMut(f64, f64, bool) -> f64 {
        let (mut highest, mut lowest) = (Extremum::highest(period), Extremum::lowest(period));
        move |high, low, commit| (highest.step(high, commit) + lowest.step(low, commit)) / 2.0
    }
    let fill = Fill::new(3, 4, Color::rgb(0x43a047).with_alpha(26));
    trend("ichimoku", "Ichimoku Cloud")
        .inputs(vec![
            number("conversion", "Conversion line", 9.0),
            number("base", "Base line", 26.0),
            number("spanB", "Leading span B", 52.0),
            number("shift", "Displacement", 26.0),
            toggle("lines", "Conversion, base and lagging lines", true),
        ])
        .label(titled("Ichimoku", &["conversion", "base", "spanB", "shift"]))
        .lines_by(|p| {
            let ahead = p.n("shift") as i32 - 1;
            let hidden = !p.on("lines");
            vec![
                Line::new("Conversion", BLUE).hidden(hidden),
                Line::new("Base", Color::rgb(0xb71c1c)).hidden(hidden),
                Line::new("Lagging", Color::rgb(0x43a047)).offset(-ahead).hidden(hidden),
                Line::new("Span A", Color::rgb(0xa5d6a7)).offset(ahead),
                Line::new("Span B", Color::rgb(0xef9a9a)).offset(ahead),
            ]
        })
        .fills(vec![Fill { color_below: Some(Color::rgb(0xf44336).with_alpha(26)), ..fill }])
        .create(|p, _| {
            let mut conversion = middle(p.len("conversion"));
            let mut base = middle(p.len("base"));
            let mut span_b = middle(p.len("spanB"));
            study(move |c, commit, out| {
                let a = conversion(c.high, c.low, commit);
                let b = base(c.high, c.low, commit);
                out.put(&[a, b, c.close, (a + b) / 2.0, span_b(c.high, c.low, commit)]);
            })
        })
}

fn alligator() -> Def {
    const PARTS: [(&str, &str, u32); 3] =
        [("jaw", "Jaw", 0x2962ff), ("teeth", "Teeth", 0xe91e63), ("lips", "Lips", 0x66bb6a)];
    trend("alligator", "Williams Alligator")
        .inputs(vec![
            number("jaw", "Jaw length", 13.0),
            number("teeth", "Teeth length", 8.0),
            number("lips", "Lips length", 5.0),
            least("jawOffset", "Jaw offset", 8.0, 1.0, 0.0),
            least("teethOffset", "Teeth offset", 5.0, 1.0, 0.0),
            least("lipsOffset", "Lips offset", 3.0, 1.0, 0.0),
        ])
        .label(titled("Alligator", &["jaw", "teeth", "lips"]))
        .lines_by(|p| {
            let line = |(key, name, color): &(&str, &str, u32)| {
                Line::new(*name, Color::rgb(*color)).offset(p.n(&format!("{key}Offset")) as i32)
            };
            PARTS.iter().map(line).collect()
        })
        .create(|p, _| {
            let mut lines = PARTS.map(|(key, _, _)| Smooth::rma(p.len(key)));
            study(move |c, commit, out| {
                for k in &mut lines {
                    out.values.push(k.step(hl2(c), commit));
                }
            })
        })
}

const BANDS: [(f64, Color, bool); 3] =
    [(1.0, PINE_GREEN, true), (2.0, Color::rgb(0x808000), false), (3.0, Color::rgb(0x089981), false)];

fn vwap_study(p: &Params, setup: &Setup) -> Box<dyn Study> {
    let setup = setup.clone();
    let percent = p.choice("mode") == 1;
    let mults = [1, 2, 3].map(|n| if p.on(&format!("band{n}")) { p.n(&format!("mult{n}")) } else { NAN });
    let mut session = None;
    let (mut total, mut squares, mut volume) = (0.0, 0.0, 0.0);
    study(move |c, commit, out| {
        let now = Some(setup.session(c.time));
        let (t, s, v) = if now == session { (total, squares, volume) } else { (0.0, 0.0, 0.0) };
        let price = hlc3(c);
        let (t, s, v) = (t + price * c.volume, s + price * price * c.volume, v + c.volume);
        if commit {
            (session, total, squares, volume) = (now, t, s, v);
        }
        let vwap = if v > 0.0 { t / v } else { price };
        let deviation = if v > 0.0 { (s / v - vwap * vwap).max(0.0).sqrt() } else { 0.0 };
        let basis = if percent { vwap * 0.01 } else { deviation };
        out.put(&[vwap]);
        for mult in mults {
            out.put(&[vwap + mult * basis, vwap - mult * basis]);
        }
    })
}

fn vwap() -> Def {
    let mut inputs = vec![choice("mode", "Bands calculation mode", 0, &["Standard deviation", "Percentage"])];
    for (n, _, on) in BANDS {
        inputs.push(toggle(&format!("band{n}"), &format!("Bands #{n}"), on));
        inputs.push(least(&format!("mult{n}"), &format!("Bands multiplier #{n}"), n, 0.5, 0.0));
    }
    let fill = |(k, (_, color, _)): (usize, (f64, Color, bool))| Fill::new(2 * k + 1, 2 * k + 2, color.with_alpha(13));
    trend("vwap", "VWAP (session)")
        .inputs(inputs)
        .label(|_| "VWAP".to_string())
        .lines_by(|p| {
            let mut lines = vec![Line::new("VWAP", BLUE)];
            for (n, color, _) in BANDS {
                let hidden = !p.on(&format!("band{n}"));
                lines.push(Line::new(format!("Upper band #{n}"), color).hidden(hidden));
                lines.push(Line::new(format!("Lower band #{n}"), color).hidden(hidden));
            }
            lines
        })
        .fills(BANDS.into_iter().enumerate().map(fill).collect())
        .create(vwap_study)
}

pub fn all() -> Vec<Def> {
    let (bollinger, bollinger_fill) = channel([PINE_RED, BLUE, Color::rgb(0x089981)]);
    let (keltner, keltner_fill) = channel([BLUE; 3]);
    let (donchian, donchian_fill) = channel([BLUE, ORANGE, BLUE]);
    vec![
        trend("supertrend", "SuperTrend")
            .inputs(vec![
                number("atr", "ATR length", 10.0),
                stepped("mult", "Multiplier", 3.0, 0.1),
                toggle("labels", "Buy and sell labels", false),
            ])
            .label(titled("SuperTrend", &["atr", "mult"]))
            .lines(vec![
                Line::new("Up", PINE_GREEN),
                Line::new("Down", PINE_RED),
                Line::new("Body middle", PINE_GREEN).hidden(true),
            ])
            .fills(vec![Fill::new(2, 0, PINE_GREEN.with_alpha(26)), Fill::new(2, 1, PINE_RED.with_alpha(26))])
            .create(|p, _| supertrend(p)),
        trend("psar", "Parabolic SAR")
            .inputs(vec![
                stepped("start", "Start", 0.02, 0.01),
                stepped("inc", "Increment", 0.02, 0.01),
                stepped("max", "Maximum", 0.2, 0.01),
            ])
            .label(titled("SAR", &["start", "inc", "max"]))
            .lines(vec![Line::new("SAR", BLUE).shape(Shape::Dots)])
            .create(|p, _| {
                let mut sar = Psar::new(p.n("start"), p.n("inc"), p.n("max"));
                study(move |c, commit, out| {
                    let (v, below) = sar.step(c, commit);
                    out.put(&[v]);
                    out.color(if below { UP } else { DOWN });
                })
            }),
        ichimoku(),
        alligator(),
        trend("chandelier", "Chandelier Exit")
            .inputs(vec![length(22.0), number("atr", "ATR length", 22.0), stepped("mult", "ATR multiplier", 3.0, 0.01)])
            .label(titled("Chandelier", &["length", "atr", "mult"]))
            .lines(vec![Line::new("Long exit", BLUE), Line::new("Short exit", ORANGE)])
            .create(|p, _| {
                let (mut atr, mult) = (Atr::new(p.len("atr")), p.n("mult"));
                let (mut highest, mut lowest) = (Extremum::highest(p.len("length")), Extremum::lowest(p.len("length")));
                study(move |c, commit, out| {
                    let a = mult * atr.step(c, commit);
                    out.put(&[highest.step(c.high, commit) - a, lowest.step(c.low, commit) + a]);
                })
            }),
        trend("bb", "Bollinger Bands")
            .priced(0)
            .inputs(vec![
                length(20.0),
                stepped("mult", "StdDev", 2.0, 0.1),
                choice("basis", "Basis MA type", 0, &AVERAGES),
            ])
            .label(titled("BB", &["length", "mult"]))
            .lines(bollinger)
            .fills(bollinger_fill)
            .create(|p, _| {
                let mut basis = Average::new(p.choice("basis"), p.len("length"));
                let (mut deviation, mult) = (Stdev::new(p.len("length")), p.n("mult"));
                study(move |c, commit, out| {
                    let m = basis.step(c.close, c.volume, commit);
                    let d = mult * deviation.step(c.close, commit);
                    out.put(&[m + d, m, m - d]);
                })
            }),
        trend("keltner", "Keltner Channels")
            .inputs(vec![length(20.0), number("atr", "ATR length", 10.0), stepped("mult", "Multiplier", 2.0, 0.1)])
            .label(titled("KC", &["length", "atr", "mult"]))
            .lines(keltner)
            .fills(keltner_fill)
            .create(|p, _| {
                let mut basis = Smooth::ema(p.len("length"));
                let (mut atr, mult) = (Atr::new(p.len("atr")), p.n("mult"));
                study(move |c, commit, out| {
                    let m = basis.step(c.close, commit);
                    let d = mult * atr.step(c, commit);
                    out.put(&[m + d, m, m - d]);
                })
            }),
        trend("donchian", "Donchian Channels")
            .inputs(vec![length(20.0)])
            .label(titled("DC", &["length"]))
            .lines(donchian)
            .fills(donchian_fill)
            .create(|p, _| {
                let (mut highest, mut lowest) = (Extremum::highest(p.len("length")), Extremum::lowest(p.len("length")));
                study(move |c, commit, out| {
                    let (u, l) = (highest.step(c.high, commit), lowest.step(c.low, commit));
                    out.put(&[u, (u + l) / 2.0, l]);
                })
            }),
        vwap(),
    ]
}
