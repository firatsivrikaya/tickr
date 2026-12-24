use tickr_base::bar::Bar;
use tickr_base::json::Json;
use tickr_study::kernels::*;

type Ask = Box<dyn FnMut(&Bar, usize, bool) -> f64>;

fn gappy(c: &Bar, i: usize) -> f64 {
    if i < 3 || i % 97 == 50 { f64::NAN } else { c.close }
}

fn x(mut k: impl Kernel + 'static) -> Ask {
    Box::new(move |c, i, commit| k.step(gappy(c, i), commit))
}

fn bar(mut step: impl FnMut(&Bar, bool) -> f64 + 'static) -> Ask {
    Box::new(move |c, _, commit| step(c, commit))
}

fn kernel(name: &str) -> Ask {
    match name {
        "sum" => x(Sum::new(20)),
        "sma" => x(Sma::new(20)),
        "ema" => x(Smooth::ema(20)),
        "rma" => x(Smooth::rma(14)),
        "wma" => x(Wma::new(20)),
        "stdev" => x(Stdev::new(20)),
        "linreg" => x(Linreg::new(20)),
        "linreg_one" => x(Linreg::new(1)),
        "mean_dev" => x(MeanDev::new(20)),
        "highest" => x(Extremum::highest(20)),
        "lowest" => x(Extremum::lowest(20)),
        "since_highest" => x(BarsSinceExtreme::new(20, Side::High)),
        "since_lowest" => x(BarsSinceExtreme::new(20, Side::Low)),
        "lag" => x(Lag::new(9)),
        "no_lag" => x(Lag::new(0)),
        "alma" => x(Alma::new(9, 0.85, 6.0)),
        "prev" => x(Prev::default()),
        "cum" => {
            let mut k = Cum::default();
            bar(move |c, commit| k.step(c.volume, commit))
        }
        "correlation" | "beta" => {
            let mut k = if name == "beta" { Pair::beta(20) } else { Pair::correlation(20) };
            bar(move |c, commit| k.step(c.close, c.volume, commit))
        }
        "cross" => {
            let mut k = Cross::default();
            bar(move |c, commit| k.step(c.close, 100.0 + c.volume / 500.0, commit).into())
        }
        "pivot_high" => x(Pivot::new(4, 3, Side::High)),
        "pivot_low" => x(Pivot::new(4, 3, Side::Low)),
        "fractal_high" => x(Fractal::new(2, Side::High)),
        "fractal_low" => x(Fractal::new(2, Side::Low)),
        "true_range" | "true_range_strict" => {
            let mut k = if name == "true_range" { TrueRange::new() } else { TrueRange::strict() };
            bar(move |c, commit| k.step(c, commit))
        }
        "atr" => {
            let mut k = Atr::new(14);
            bar(move |c, commit| k.step(c, commit))
        }
        "rsi" => x(Rsi::new(14)),
        "stoch" => x(Stoch::new(14)),
        "supertrend_line" => {
            let mut k = SuperTrend::new(10, 3.0);
            bar(move |c, commit| k.step(c, commit).map_or(f64::NAN, |s| s.0))
        }
        "supertrend_dir" => {
            let mut k = SuperTrend::new(10, 3.0);
            bar(move |c, commit| k.step(c, commit).map_or(0.0, |s| if s.1 == Trend::Up { 1.0 } else { -1.0 }))
        }
        "psar" => {
            let mut k = Psar::new(0.02, 0.02, 0.2);
            bar(move |c, commit| k.step(c, commit).0)
        }
        "dmi_plus" | "dmi_minus" | "dmi_adx" => {
            let mut k = Dmi::new(14);
            let name = name.to_string();
            bar(move |c, commit| {
                let v = k.step(c, commit);
                match name.as_str() {
                    "dmi_plus" => v.plus,
                    "dmi_minus" => v.minus,
                    _ => v.adx,
                }
            })
        }
        "kama" => x(Kama::new(10, 2.0, 30.0)),
        "mcginley" => x(McGinley::new(14)),
        "hma" => x(Hma::new(21)),
        "dema" => x(Dema::new(20)),
        "tema" => x(Tema::new(20)),
        "zlema" => x(Zlema::new(20)),
        _ => {
            let kind = name.strip_prefix("pivots_").and_then(|n| n.parse::<usize>().ok()).expect(name);
            let mut k = PeriodPivots::new(PivotKind::ALL[kind]);
            bar(move |c, commit| {
                k.step(c, c.time.div_euclid(3_000_000), commit).map_or(f64::NAN, |levels| {
                    let weighed = levels.iter().enumerate().map(|(j, v)| v * (j + 1) as f64);
                    weighed.filter(|v| !v.is_nan()).sum()
                })
            })
        }
    }
}

fn same(got: f64, want: &Json) -> bool {
    match want.number() {
        Some(want) => (got - want).abs() <= want.abs() * 1e-10 + 1e-10,
        None => got.is_nan(),
    }
}

#[test]
fn kernels_answer_as_today() {
    let answers = Json::parse(include_str!("kernels.json")).unwrap();
    let bars: Vec<Bar> = (0..)
        .zip(answers.get("bars").list())
        .map(|(i, row)| {
            let v = |k: usize| row.at(k).number().unwrap();
            let time = i * 60_000;
            Bar { time, open: v(0), high: v(1), low: v(2), close: v(3), volume: v(4), bought: f64::NAN }
        })
        .collect();
    assert_eq!(bars.len(), 1300);
    let mut wrong = Vec::new();
    for (name, want) in answers.get("kernels").entries() {
        let mut ask = kernel(name);
        let (mut closed, mut live, mut blanks) = (0.0, 0.0, 0);
        for (i, c) in bars.iter().enumerate() {
            let weight = (i % 7 + 1) as f64;
            let l = ask(&Bar { close: c.low, high: c.high + 1.0, ..*c }, i, false);
            let v = ask(c, i, true);
            live += if l.is_nan() { 0.0 } else { l * weight };
            closed += if v.is_nan() { 0.0 } else { v * weight };
            blanks += usize::from(l.is_nan()) + usize::from(v.is_nan());
            if i % 25 == 0 && !same(v, want.get("some").at(i / 25)) {
                wrong.push(format!("{name} at bar {i}: {v}, not {}", want.get("some").at(i / 25)));
            }
        }
        for (what, got) in [("closed", closed), ("live", live), ("blanks", blanks as f64)] {
            if !same(got, want.get(what)) {
                wrong.push(format!("{name}, {what}: {got}, not {}", want.get(what)));
            }
        }
    }
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(30)].join("\n"));
}
