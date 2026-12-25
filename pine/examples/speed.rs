//! Times scripts: `speed <bars> <file>…` prints the milliseconds each takes over that many made-up bars, the best of three.
use std::time::Instant;
use tickr_base::bar::Bar;
use tickr_base::date::HOUR;
use tickr_base::interval::Zone;
use tickr_study::def::{Setup, Shown, Texts};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let count: i64 = args[0].parse().expect("a number of bars");
    let (mut s, mut price) = (1_i64, 100.0_f64);
    let mut next = || {
        s = s * 16_807 % 2_147_483_647;
        s as f64 / 2_147_483_647.0
    };
    let bars: Vec<Bar> = (0..count)
        .map(|i| {
            let open = price;
            price = (price + (next() - 0.5) * 4.0).max(1.0);
            let (high, low) = (open.max(price) + next() * 2.0, open.min(price) - next() * 2.0);
            Bar { time: i * HOUR, open, high, low, close: price, volume: 100.0 + next() * 900.0, bought: f64::NAN }
        })
        .collect();
    for file in &args[1..] {
        let Ok(script) = tickr_pine::script::compile(&std::fs::read_to_string(file).expect("a script")) else {
            println!("{file} refused");
            continue;
        };
        let def = script.def("x");
        let once = || {
            let start = Instant::now();
            let setup = Setup::new(HOUR, Zone::Utc);
            let mut study = (def.create)(&def.defaults(), &setup, &Texts::default());
            study.expect(bars.len() - 1, bars[bars.len() - 1].time);
            let mut out = Shown::default();
            for (k, c) in bars.iter().enumerate() {
                out.clear();
                study.step(c, k + 1 < bars.len(), &[], &mut out);
            }
            std::hint::black_box(&out);
            (start.elapsed().as_secs_f64() * 1000.0, study.problem())
        };
        let runs: Vec<_> = (0..3).map(|_| once()).collect();
        let best = runs.iter().map(|r| r.0).fold(f64::INFINITY, f64::min);
        let stopped = runs[0].1.as_ref().map_or(String::new(), |s| format!(" stopped: {}", s.message));
        println!("{file} {best:.1}{stopped}");
    }
}
