use crate::color::{BLUE, Color, DOWN, ORANGE, UP};
use crate::common::{AVERAGES, Average, choice, least, length, length_named, number, stepped, text, titled, toggle};
use crate::def::{Def, Group, Line, Params, Shape, Study, study};
use crate::kernels::*;

const NAN: f64 = f64::NAN;

fn of_close(mut k: impl Kernel + Send + 'static) -> Box<dyn Study> {
    study(move |c, commit, out| out.put(&[k.step(c.close, commit)]))
}

fn average<K: Kernel + Send + 'static>(
    id: &str,
    name: &str,
    short: &'static str,
    color: Color,
    period: f64,
    make: impl Fn(usize) -> K + Send + Sync + 'static,
) -> Def {
    Def::new(id, name, Group::MovingAverages)
        .overlay(true)
        .inputs(vec![length(period)])
        .label(titled(short, &["length"]))
        .lines(vec![Line::new(short, color)])
        .priced(0)
        .create(move |p, _| of_close(make(p.len("length"))))
}

fn hull(p: &Params) -> Box<dyn Study> {
    let mut k = Hma::new(p.len("length"));
    let mut prev = Prev::default();
    study(move |c, commit, out| {
        let v = k.step(c.close, commit);
        let before = prev.step(v, commit);
        out.put(&[v]);
        out.color(if v >= before { UP } else { DOWN });
    })
}

const RIBBON: [(f64, u32); 4] = [(20.0, 0xf6c309), (50.0, 0xfb9800), (100.0, 0xfb6500), (200.0, 0xf60c0c)];

fn ribbon() -> Def {
    let inputs = RIBBON.iter().zip(1..).flat_map(|((length, _), k)| {
        [
            toggle(&format!("show{k}"), &format!("MA #{k}"), true),
            choice(&format!("type{k}"), &format!("MA #{k} type"), 0, &AVERAGES),
            number(&format!("length{k}"), &format!("MA #{k} length"), *length),
        ]
    });
    Def::new("ribbon", "MA Ribbon", Group::MovingAverages)
        .overlay(true)
        .inputs(inputs.collect())
        .lines_by(|p| {
            let line = |((_, color), k): (&(f64, u32), usize)| {
                Line::new(format!("MA #{k}"), Color::rgb(*color)).hidden(!p.on(&format!("show{k}")))
            };
            RIBBON.iter().zip(1..).map(line).collect()
        })
        .create(|p, _| {
            let made = |k: usize| {
                let average = Average::new(p.choice(&format!("type{k}")), p.len(&format!("length{k}")));
                p.on(&format!("show{k}")).then_some(average)
            };
            let mut averages: Vec<Option<Average>> = (1..=RIBBON.len()).map(made).collect();
            study(move |c, commit, out| {
                for average in &mut averages {
                    out.values.push(average.as_mut().map_or(NAN, |a| a.step(c.close, c.volume, commit)));
                }
            })
        })
}

pub fn all() -> Vec<Def> {
    let blue = Color::rgb(0x2196f3);
    vec![
        average("sma", "Simple Moving Average", "SMA", blue, 9.0, Sma::new),
        average("ema", "Exponential Moving Average", "EMA", blue, 9.0, Smooth::ema),
        average("wma", "Weighted Moving Average", "WMA", blue, 9.0, Wma::new),
        average("hma", "Hull Moving Average", "HMA", UP, 9.0, Hma::new).create(|p, _| hull(p)),
        average("dema", "Double EMA (DEMA)", "DEMA", Color::rgb(0x43a047), 9.0, Dema::new),
        average("tema", "Triple EMA (TEMA)", "TEMA", BLUE, 9.0, Tema::new),
        average("rma", "Smoothed Moving Average (RMA / SMMA)", "RMA", Color::rgb(0x673ab7), 7.0, Smooth::rma),
        average("zlema", "Zero-Lag EMA", "ZLEMA", Color::rgb(0xc56cf0), 20.0, Zlema::new),
        average("lsma", "Least Squares Moving Average (LSMA)", "LSMA", BLUE, 25.0, Linreg::new),
        average("mcginley", "McGinley Dynamic", "McGinley", BLUE, 14.0, McGinley::new),
        Def::new("vwma", "Volume-Weighted Moving Average", Group::MovingAverages)
            .priced(0)
            .overlay(true)
            .inputs(vec![length(20.0)])
            .label(titled("VWMA", &["length"]))
            .lines(vec![Line::new("VWMA", BLUE)])
            .create(|p, _| {
                let mut average = Average::new(4, p.len("length"));
                study(move |c, commit, out| out.put(&[average.step(c.close, c.volume, commit)]))
            }),
        Def::new("kama", "Kaufman Adaptive Moving Average (KAMA)", Group::MovingAverages)
            .priced(0)
            .overlay(true)
            .inputs(vec![
                length_named(10.0, "Efficiency length"),
                number("fast", "Fast length", 2.0),
                number("slow", "Slow length", 30.0),
            ])
            .label(titled("KAMA", &["length", "fast", "slow"]))
            .lines(vec![Line::new("KAMA", BLUE)])
            .create(|p, _| of_close(Kama::new(p.len("length"), p.n("fast"), p.n("slow")))),
        Def::new("alma", "Arnaud Legoux Moving Average (ALMA)", Group::MovingAverages)
            .priced(0)
            .overlay(true)
            .inputs(vec![length(9.0), least("offset", "Offset", 0.85, 0.01, 0.0), stepped("sigma", "Sigma", 6.0, 0.1)])
            .label(titled("ALMA", &["length", "offset", "sigma"]))
            .lines(vec![Line::new("ALMA", BLUE)])
            .create(|p, _| of_close(Alma::new(p.len("length"), p.n("offset"), p.n("sigma")))),
        Def::new("macross", "MA Cross", Group::MovingAverages)
            .priced(0)
            .overlay(true)
            .inputs(vec![number("fast", "Short MA length", 9.0), number("slow", "Long MA length", 21.0)])
            .label(|p| format!("MA Cross {} {}", text(p.n("fast")), text(p.n("slow"))))
            .lines(vec![
                Line::new("Short MA", ORANGE),
                Line::new("Long MA", Color::rgb(0x43a047)),
                Line { width: Some(4.0), ..Line::new("Cross", BLUE).shape(Shape::Dots) },
            ])
            .create(|p, _| {
                let (mut fast, mut slow) = (Sma::new(p.len("fast")), Sma::new(p.len("slow")));
                let mut cross = Cross::default();
                study(move |c, commit, out| {
                    let (f, s) = (fast.step(c.close, commit), slow.step(c.close, commit));
                    out.put(&[f, s, if cross.step(f, s, commit) == 0 { NAN } else { f }]);
                })
            }),
        ribbon(),
    ]
}
