//! Times a chart of 20,000 bars and ten indicators up to the marks it is drawn with, without painting them.

use std::hint::black_box;
use std::sync::Arc;
use std::time::Instant;
use tickr_base::bar::Bar;
use tickr_base::date::MINUTE;
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_chart::canvas::{Canvas, Font, Measure};
use tickr_chart::chart::Chart;
use tickr_study::def::Setup;
use tickr_study::instance::{BuiltIn, Instance};

const STUDIES: [&str; 10] = ["ema", "sma", "bb", "vwap", "supertrend", "rsi", "macd", "atr", "stoch", "dmi"];

struct Even;

impl Measure for Even {
    fn width(&self, text: &str, _font: Font) -> f64 {
        text.len() as f64 * 6.0
    }
}

fn made(count: usize) -> Vec<Bar> {
    let mut seed = 7_i64;
    let mut random = || {
        seed = seed * 16807 % 2_147_483_647;
        seed as f64 / 2_147_483_647.0
    };
    let mut price = 150.0_f64;
    let bar = |i: usize| {
        let r = [random(), random(), random(), random()];
        let open = price;
        price = (price + (r[0] - 0.5) * 0.6).max(5.0);
        let (high, low) = (open.max(price) + r[1] * 0.2, open.min(price) - r[2] * 0.2);
        let volume = 1000.0 + r[3] * 9000.0;
        Bar { time: 1_767_571_200_000 + i as i64 * MINUTE, open, high, low, close: price, volume, bought: f64::NAN }
    };
    (0..count).map(bar).collect()
}

fn time(name: &str, rounds: usize, mut run: impl FnMut(usize)) {
    let one = |k| {
        let start = Instant::now();
        run(k);
        start.elapsed().as_secs_f64() * 1000.0
    };
    let mut all: Vec<f64> = (0..rounds).map(one).collect();
    all.sort_by(f64::total_cmp);
    println!("{name}: median {:.3} ms, slowest in a hundred {:.3} ms", all[rounds / 2], all[rounds * 99 / 100]);
}

fn main() {
    let count = std::env::args().nth(1).and_then(|n| n.parse().ok()).unwrap_or(20_000);
    let bars = made(count);
    let mut chart = Chart::new(Arc::new(Even), Arc::new(BuiltIn), Arc::new(|| {}));
    let (mut base, mut top) = (Canvas::new(Arc::new(Even)), Canvas::new(Arc::new(Even)));
    chart.set_interval(Interval::new(1, Unit::Minute));
    chart.resize(1100.0, 800.0, 1.0);
    let studies = STUDIES.map(|id| Instance { uid: id.into(), id: id.into(), ..Instance::default() });
    time("open", 30, |_| {
        chart.set_studies(Vec::new());
        chart.set_bars(bars.clone(), Setup::new(MINUTE, Zone::Utc));
        chart.set_studies(studies.to_vec());
        chart.finish_studies();
        chart.paint(&mut base, &mut top);
    });
    time("pan", 2000, |k| {
        let by = if k / 150 % 2 == 0 { 36.0 } else { -36.0 };
        chart.wheel(0.0, by, 0.0, false);
        chart.paint(&mut base, &mut top);
    });
    time("crosshair", 2000, |k| {
        chart.motion(200.0 + (k % 500) as f64, 200.0 + (k % 97) as f64);
        chart.paint(&mut base, &mut top);
    });
    time("legend", 2000, |_| {
        black_box(chart.legend());
    });
    time("table of bars", 200, |_| {
        black_box(chart.bar_figures());
    });
    time("new price", 2000, |k| {
        let last = bars[count - 1];
        let close = last.close + (k % 7) as f64 * 0.01;
        chart.update(Bar { close, high: last.high.max(close), ..last });
    });
    println!("{} marks, {} verbs", base.marks.len(), base.verbs.len());
}
