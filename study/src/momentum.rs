use crate::color::{BLUE, BLUE_BAND, Color, DOWN, ORANGE, PURPLE_BAND, UP};
use crate::common::{choice, hl2, hlc3, length, length_named, number, stepped, titled};
use crate::def::{Def, Group, Input, Line, Params, Setup, Shape, Study, study};
use crate::kernels::*;
use tickr_base::bar::Bar;
use tickr_base::number::{larger, smaller};

const NAN: f64 = f64::NAN;

fn oscillator(
    id: &str,
    name: &str,
    inputs: Vec<Input>,
    label: impl Fn(&Params) -> String + Send + Sync + 'static,
    lines: Vec<Line>,
    create: impl Fn(&Params, &Setup) -> Box<dyn Study> + Send + Sync + 'static,
) -> Def {
    Def::new(id, name, Group::Momentum).inputs(inputs).label(label).lines(lines).create(create)
}

pub fn macd_inputs() -> Vec<Input> {
    vec![
        number("fast", "Fast length", 12.0),
        number("slow", "Slow length", 26.0),
        number("signal", "Signal length", 9.0),
        choice("oscType", "Oscillator MA type", 0, &["EMA", "SMA"]),
        choice("signalType", "Signal line MA type", 0, &["EMA", "SMA"]),
    ]
}

pub fn macd_study(p: &Params, value: fn(&Bar) -> f64, percent: bool) -> Box<dyn Study> {
    let average = |plain: bool, period: usize| -> Box<dyn Kernel + Send> {
        if plain { Box::new(Sma::new(period)) } else { Box::new(Smooth::ema(period)) }
    };
    let mut fast = average(p.on("oscType"), p.len("fast"));
    let mut slow = average(p.on("oscType"), p.len("slow"));
    let mut signal = average(p.on("signalType"), p.len("signal"));
    let mut prev = Prev::default();
    study(move |c, commit, out| {
        let x = value(c);
        let (f, s) = (fast.step(x, commit), slow.step(x, commit));
        let line = if percent { (100.0 * (f - s)) / s } else { f - s };
        let sig = signal.step(line, commit);
        let hist = line - sig;
        let rising = hist >= prev.step(hist, commit);
        out.put(&[hist, line, sig]);
        out.color(Color::rgb(match (hist >= 0.0, rising) {
            (true, true) => 0x26a69a,
            (true, false) => 0xb2dfdb,
            (false, true) => 0xffcdd2,
            (false, false) => 0xff5252,
        }));
    })
}

fn ups_and_downs(d: f64) -> (f64, f64) {
    (larger(d, 0.0), larger(-d, 0.0))
}

fn ultimate(p: &Params) -> Box<dyn Study> {
    let mut prev = Prev::default();
    let mut sums = ["fast", "mid", "slow"].map(|key| (Sum::new(p.len(key)), Sum::new(p.len(key))));
    study(move |c, commit, out| {
        let before = prev.step(c.close, commit);
        let low = smaller(c.low, before);
        let range = larger(c.high, before) - low;
        let pressure = c.close - low;
        let mut weighed = 0.0;
        for ((bought, ranges), weight) in sums.iter_mut().zip([4.0, 2.0, 1.0]) {
            weighed += weight * (bought.step(pressure, commit) / ranges.step(range, commit));
        }
        out.put(&[(100.0 * weighed) / 7.0]);
    })
}

fn fisher(p: &Params) -> Box<dyn Study> {
    let (mut highest, mut lowest) = (Extremum::highest(p.len("length")), Extremum::lowest(p.len("length")));
    let (mut value, mut fish) = (0.0, NAN);
    study(move |c, commit, out| {
        let mid = hl2(c);
        let (h, l) = (highest.step(mid, commit), lowest.step(mid, commit));
        if h.is_nan() {
            out.put(&[NAN, NAN]);
            return;
        }
        let place = if h == l { 0.0 } else { (mid - l) / (h - l) - 0.5 };
        let raw = 0.66 * place + 0.67 * value;
        let v: f64 = if raw > 0.99 {
            0.999
        } else if raw < -0.99 {
            -0.999
        } else {
            raw
        };
        let f = 0.5 * ((1.0 + v) / (1.0 - v)).ln() + 0.5 * if fish.is_nan() { 0.0 } else { fish };
        out.put(&[f, fish]);
        if commit {
            (value, fish) = (v, f);
        }
    })
}

fn squeeze(p: &Params) -> Box<dyn Study> {
    let (bb, kc) = (p.len("bb"), p.len("kc"));
    let (bb_mult, kc_mult) = (p.n("bbMult"), p.n("kcMult"));
    let (mut bb_mid, mut bb_dev) = (Sma::new(bb), Stdev::new(bb));
    let (mut kc_mid, mut kc_range, mut range) = (Sma::new(kc), Sma::new(kc), TrueRange::new());
    let (mut highest, mut lowest) = (Extremum::highest(kc), Extremum::lowest(kc));
    let (mut slope, mut prev) = (Linreg::new(kc), Prev::default());
    study(move |c, commit, out| {
        let bm = bb_mid.step(c.close, commit);
        let bd = bb_mult * bb_dev.step(c.close, commit);
        let km = kc_mid.step(c.close, commit);
        let kr = kc_mult * kc_range.step(range.step(c, commit), commit);
        let on = bm - bd > km - kr && bm + bd < km + kr;
        let off = bm - bd < km - kr && bm + bd > km + kr;
        let center = ((highest.step(c.high, commit) + lowest.step(c.low, commit)) / 2.0 + km) / 2.0;
        let v = slope.step(c.close - center, commit);
        let before = prev.step(v, commit);
        let dot = match (on, off) {
            (true, _) => 0xf0b429,
            (_, true) => 0x6b7383,
            _ => 0x5b8def,
        };
        out.put(&[v, if kr.is_nan() { NAN } else { 0.0 }]);
        out.color(if v > 0.0 {
            if v > before { UP } else { Color::rgb(0x1e7a56) }
        } else if v < before {
            DOWN
        } else {
            Color::rgb(0x8a2f39)
        });
        out.colors.push((!kr.is_nan()).then_some(Color::rgb(dot)));
    })
}

fn wavetrend(p: &Params) -> Box<dyn Study> {
    let (mut price, mut spread) = (Smooth::ema(p.len("channel")), Smooth::ema(p.len("channel")));
    let (mut index, mut signal) = (Smooth::ema(p.len("average")), Sma::new(4));
    study(move |c, commit, out| {
        let x = hlc3(c);
        let e = price.step(x, commit);
        let d = spread.step((x - e).abs(), commit);
        let one = index.step(if d == 0.0 { 0.0 } else { (x - e) / (0.015 * d) }, commit);
        let two = signal.step(one, commit);
        out.put(&[one - two, one, two]);
    })
}

fn vortex(p: &Params) -> Box<dyn Study> {
    let n = p.len("length");
    let (mut high, mut low, mut range) = (Prev::default(), Prev::default(), TrueRange::strict());
    let (mut plus, mut minus, mut ranges) = (Sum::new(n), Sum::new(n), Sum::new(n));
    study(move |c, commit, out| {
        let (ph, pl) = (high.step(c.high, commit), low.step(c.low, commit));
        let r = ranges.step(range.step(c, commit), commit);
        out.put(&[plus.step((c.high - pl).abs(), commit) / r, minus.step((c.low - ph).abs(), commit) / r]);
    })
}

fn change_since(lag: &mut Lag, x: f64, commit: bool) -> f64 {
    let before = lag.step(x, commit);
    (100.0 * (x - before)) / before
}

fn know_sure_thing() -> Def {
    let lengths = [10.0, 15.0, 20.0, 30.0].into_iter().zip(1..);
    let averages = [10.0, 10.0, 10.0, 15.0].into_iter().zip(1..);
    let inputs = lengths
        .map(|(n, k)| number(&format!("roc{k}"), &format!("ROC length #{k}"), n))
        .chain(averages.map(|(n, k)| number(&format!("sma{k}"), &format!("SMA length #{k}"), n)))
        .chain([number("signal", "Signal line length", 9.0)]);
    let keys = &["roc1", "roc2", "roc3", "roc4", "sma1", "sma2", "sma3", "sma4", "signal"];
    let lines = vec![Line::new("KST", Color::rgb(0x009688)), Line::new("Signal", Color::rgb(0xf44336))];
    oscillator("kst", "Know Sure Thing", inputs.collect(), titled("KST", keys), lines, |p, _| {
        let mut legs = [1, 2, 3, 4].map(|k| (Lag::new(p.len(&format!("roc{k}"))), Sma::new(p.len(&format!("sma{k}")))));
        let mut signal = Sma::new(p.len("signal"));
        study(move |c, commit, out| {
            let mut sum = 0.0;
            for ((lag, average), weight) in legs.iter_mut().zip([1.0, 2.0, 3.0, 4.0]) {
                sum += weight * average.step(change_since(lag, c.close, commit), commit);
            }
            out.put(&[sum, signal.step(sum, commit)]);
        })
    })
    .priced(0)
    .levels(&[0.0])
}

pub fn all() -> Vec<Def> {
    let purple = Color::rgb(0x7e57c2);
    let red = Color::rgb(0xf44336);
    let teal = Color::rgb(0x009688);
    let len = |v: f64| vec![length(v)];
    let two = |a: &str, b: &str| vec![Line::new(a, BLUE), Line::new(b, ORANGE)];
    vec![
        oscillator(
            "rsi",
            "Relative Strength Index (RSI)",
            len(14.0),
            titled("RSI", &["length"]),
            vec![Line::new("RSI", purple)],
            |p, _| {
                let mut k = Rsi::new(p.len("length"));
                study(move |c, commit, out| out.put(&[k.step(c.close, commit)]))
            },
        )
        .priced(0)
        .smoothed(1)
        .range(0.0, 100.0)
        .levels(&[30.0, 70.0])
        .midline(50.0)
        .band(PURPLE_BAND, true),
        oscillator(
            "macd",
            "MACD",
            macd_inputs(),
            titled("MACD", &["fast", "slow", "signal"]),
            vec![
                Line::new("Hist", Color::rgb(0x888888)).shape(Shape::Histogram),
                Line::new("MACD", BLUE),
                Line::new("Signal", ORANGE),
            ],
            |p, _| macd_study(p, |c| c.close, false),
        )
        .priced(0)
        .midline(0.0),
        oscillator(
            "stoch",
            "Stochastic",
            vec![
                length_named(14.0, "%K length"),
                number("smoothK", "%K smoothing", 1.0),
                number("smoothD", "%D smoothing", 3.0),
            ],
            titled("Stoch", &["length", "smoothK", "smoothD"]),
            two("%K", "%D"),
            |p, _| {
                let mut st = Stoch::new(p.len("length"));
                let (mut k, mut d) = (Sma::new(p.len("smoothK")), Sma::new(p.len("smoothD")));
                study(move |c, commit, out| {
                    let v = k.step(st.step_bar(c.close, c.high, c.low, commit), commit);
                    out.put(&[v, d.step(v, commit)]);
                })
            },
        )
        .range(0.0, 100.0)
        .levels(&[20.0, 80.0])
        .midline(50.0)
        .band(BLUE_BAND, false),
        oscillator(
            "stochrsi",
            "Stochastic RSI",
            vec![
                number("rsi", "RSI length", 14.0),
                number("stoch", "Stochastic length", 14.0),
                number("smoothK", "K", 3.0),
                number("smoothD", "D", 3.0),
            ],
            titled("Stoch RSI", &["rsi", "stoch", "smoothK", "smoothD"]),
            two("K", "D"),
            |p, _| {
                let (mut rsi, mut st) = (Rsi::new(p.len("rsi")), Stoch::new(p.len("stoch")));
                let (mut k, mut d) = (Sma::new(p.len("smoothK")), Sma::new(p.len("smoothD")));
                study(move |c, commit, out| {
                    let v = k.step(st.step(rsi.step(c.close, commit), commit), commit);
                    out.put(&[v, d.step(v, commit)]);
                })
            },
        )
        .priced(0)
        .range(0.0, 100.0)
        .levels(&[20.0, 80.0])
        .midline(50.0)
        .band(BLUE_BAND, false),
        oscillator(
            "cci",
            "Commodity Channel Index (CCI)",
            len(20.0),
            titled("CCI", &["length"]),
            vec![Line::new("CCI", BLUE)],
            |p, _| {
                let (mut mean, mut spread) = (Sma::new(p.len("length")), MeanDev::new(p.len("length")));
                study(move |c, commit, out| {
                    let (m, d) = (mean.step(c.close, commit), spread.step(c.close, commit));
                    out.put(&[if d == 0.0 { 0.0 } else { (c.close - m) / (0.015 * d) }]);
                })
            },
        )
        .priced(5)
        .smoothed(1)
        .levels(&[-100.0, 100.0])
        .midline(0.0)
        .band(BLUE_BAND, false),
        oscillator(
            "willr",
            "Williams %R",
            len(14.0),
            titled("%R", &["length"]),
            vec![Line::new("%R", purple)],
            |p, _| {
                let mut st = Stoch::new(p.len("length"));
                study(move |c, commit, out| out.put(&[st.step_bar(c.close, c.high, c.low, commit) - 100.0]))
            },
        )
        .range(-100.0, 0.0)
        .levels(&[-80.0, -20.0])
        .midline(-50.0)
        .band(PURPLE_BAND, false),
        oscillator(
            "ao",
            "Awesome Oscillator",
            vec![],
            titled("AO", &[]),
            vec![Line::new("AO", teal).shape(Shape::Histogram)],
            move |_, _| {
                let (mut fast, mut slow, mut prev) = (Sma::new(5), Sma::new(34), Prev::default());
                study(move |c, commit, out| {
                    let v = fast.step(hl2(c), commit) - slow.step(hl2(c), commit);
                    out.put(&[v]);
                    out.color(if v >= prev.step(v, commit) { teal } else { red });
                })
            },
        ),
        oscillator("mom", "Momentum", len(10.0), titled("Mom", &["length"]), vec![Line::new("Mom", BLUE)], |p, _| {
            let mut lag = Lag::new(p.len("length"));
            study(move |c, commit, out| out.put(&[c.close - lag.step(c.close, commit)]))
        })
        .priced(0)
        .smoothed(0),
        oscillator(
            "roc",
            "Rate of Change",
            len(9.0),
            titled("ROC", &["length"]),
            vec![Line::new("ROC", BLUE)],
            |p, _| {
                let mut lag = Lag::new(p.len("length"));
                study(move |c, commit, out| out.put(&[change_since(&mut lag, c.close, commit)]))
            },
        )
        .priced(0)
        .smoothed(0)
        .levels(&[0.0]),
        oscillator("trix", "TRIX", len(18.0), titled("TRIX", &["length"]), vec![Line::new("TRIX", red)], |p, _| {
            let mut averages = [1, 2, 3].map(|_| Smooth::ema(p.len("length")));
            let mut prev = Prev::default();
            study(move |c, commit, out| {
                let v = averages.iter_mut().fold(c.close.ln(), |x, k| k.step(x, commit));
                out.put(&[10_000.0 * (v - prev.step(v, commit))]);
            })
        })
        .priced(0)
        .levels(&[0.0]),
        oscillator(
            "cmo",
            "Chande Momentum Oscillator",
            len(9.0),
            titled("CMO", &["length"]),
            vec![Line::new("CMO", BLUE)],
            |p, _| {
                let mut prev = Prev::default();
                let (mut ups, mut downs) = (Sum::new(p.len("length")), Sum::new(p.len("length")));
                study(move |c, commit, out| {
                    let (up, down) = ups_and_downs(c.close - prev.step(c.close, commit));
                    let (u, d) = (ups.step(up, commit), downs.step(down, commit));
                    out.put(&[if u + d == 0.0 { 0.0 } else { (100.0 * (u - d)) / (u + d) }]);
                })
            },
        )
        .priced(0)
        .smoothed(0)
        .range(-100.0, 100.0)
        .levels(&[0.0]),
        oscillator(
            "uo",
            "Ultimate Oscillator",
            vec![number("fast", "Fast", 7.0), number("mid", "Middle", 14.0), number("slow", "Slow", 28.0)],
            titled("UO", &["fast", "mid", "slow"]),
            vec![Line::new("UO", red)],
            |p, _| ultimate(p),
        )
        .range(0.0, 100.0),
        Def {
            level_colors: [0xe91e63, 0x787b86, 0xe91e63, 0x787b86, 0xe91e63].map(Color::rgb).to_vec(),
            ..oscillator(
                "fisher",
                "Fisher Transform",
                len(9.0),
                titled("Fisher", &["length"]),
                two("Fisher", "Trigger"),
                |p, _| fisher(p),
            )
            .levels(&[-1.5, -0.75, 0.0, 0.75, 1.5])
        },
        oscillator(
            "squeeze",
            "Squeeze Momentum (BB inside KC)",
            vec![
                number("bb", "BB length", 20.0),
                stepped("bbMult", "BB mult", 2.0, 0.1),
                number("kc", "KC length", 20.0),
                stepped("kcMult", "KC mult", 1.5, 0.1),
            ],
            titled("Squeeze", &["bb", "bbMult", "kc", "kcMult"]),
            vec![
                Line::new("Momentum", UP).shape(Shape::Histogram),
                Line::new("Squeeze", Color::rgb(0x6b7383)).shape(Shape::Dots),
            ],
            |p, _| squeeze(p),
        )
        .levels(&[0.0]),
        oscillator(
            "wavetrend",
            "WaveTrend Oscillator",
            vec![number("channel", "Channel length", 10.0), number("average", "Average length", 21.0)],
            titled("WaveTrend", &["channel", "average"]),
            vec![
                Line::new("Diff", Color::rgb(0x5b8def).with_alpha(115)).shape(Shape::Histogram),
                Line::new("WT1", UP),
                Line::new("WT2", DOWN),
            ],
            |p, _| wavetrend(p),
        )
        .levels(&[-60.0, -53.0, 0.0, 53.0, 60.0]),
        oscillator(
            "dmi",
            "ADX / DMI",
            len(14.0),
            titled("DMI", &["length"]),
            vec![Line::new("ADX", Color::rgb(0xf50057)), Line::new("+DI", BLUE), Line::new("−DI", ORANGE)],
            |p, _| {
                let mut k = Dmi::new(p.len("length"));
                study(move |c, commit, out| {
                    let v = k.step(c, commit);
                    out.put(&[v.adx, v.plus, v.minus]);
                })
            },
        ),
        oscillator(
            "aroon",
            "Aroon",
            len(14.0),
            titled("Aroon", &["length"]),
            vec![Line::new("Up", Color::rgb(0xfb8c00)), Line::new("Down", BLUE)],
            |p, _| {
                let (period, n) = (p.len("length") + 1, p.n("length"));
                let mut high = BarsSinceExtreme::new(period, Side::High);
                let mut low = BarsSinceExtreme::new(period, Side::Low);
                study(move |c, commit, out| {
                    let share = |since: f64| (100.0 * (n - since)) / n;
                    out.put(&[share(high.step(c.high, commit)), share(low.step(c.low, commit))]);
                })
            },
        )
        .range(0.0, 100.0),
        oscillator(
            "vortex",
            "Vortex Indicator",
            len(14.0),
            titled("VI", &["length"]),
            vec![Line::new("VI+", BLUE), Line::new("VI−", Color::rgb(0xe91e63))],
            |p, _| vortex(p),
        ),
        oscillator(
            "coppock",
            "Coppock Curve",
            vec![
                number("wma", "WMA length", 10.0),
                number("longRoc", "Long ROC", 14.0),
                number("shortRoc", "Short ROC", 11.0),
            ],
            titled("Coppock", &["wma", "longRoc", "shortRoc"]),
            vec![Line::new("Coppock", BLUE)],
            |p, _| {
                let (mut long, mut short) = (Lag::new(p.len("longRoc")), Lag::new(p.len("shortRoc")));
                let mut average = Wma::new(p.len("wma"));
                study(move |c, commit, out| {
                    let both = change_since(&mut long, c.close, commit) + change_since(&mut short, c.close, commit);
                    out.put(&[average.step(both, commit)]);
                })
            },
        )
        .priced(0),
        know_sure_thing(),
    ]
}
