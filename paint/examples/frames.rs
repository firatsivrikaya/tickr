//! Times a chart of 20,000 bars and ten indicators from a step of the pointer to finished pixels, and saves the last
//! picture: `frames [width height scale picture.png]`.

use std::io::Write;
use std::sync::Arc;
use std::time::Instant;
use tickr_base::bar::Bar;
use tickr_base::date::MINUTE;
use tickr_base::interval::{Interval, Unit, Zone};
use tickr_chart::chart::Chart;
use tickr_chart::look::Look;
use tickr_marks::Canvas;
use tickr_paint::{Bounds, Fonts, Layer, Pictures, Shown, Spot};
use tickr_study::def::Setup;
use tickr_study::instance::{BuiltIn, Instance};

const STUDIES: [&str; 10] = ["ema", "sma", "bb", "vwap", "supertrend", "rsi", "macd", "atr", "stoch", "dmi"];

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

struct Desk {
    chart: Chart,
    base: Canvas,
    top: Canvas,
    under: Layer,
    over: Layer,
    fonts: Arc<Fonts>,
    pixels: Vec<u32>,
    size: (usize, usize),
    scale: f64,
    shown: Shown,
    /// Milliseconds spent on marks, on pieces, and on pixels.
    spent: [Vec<f64>; 3],
}

impl Desk {
    fn paint(&mut self) {
        let start = Instant::now();
        let is_whole = self.chart.stale() == tickr_chart::chart::Stale::All;
        self.chart.paint(&mut self.base, &mut self.top);
        let marked = Instant::now();
        let bounds = Bounds { left: 0, top: 0, right: self.size.0 as i32, bottom: self.size.1 as i32 };
        let spot = Spot { bounds, x: 0.0, y: 0.0, scale: self.scale };
        if is_whole {
            self.under.set(&self.base, spot, &self.fonts, &Pictures::new());
        }
        self.over.set(&self.top, spot, &self.fonts, &Pictures::new());
        let cut = Instant::now();
        let layers = [&self.under, &self.over];
        self.shown = tickr_paint::paint(&layers, &mut self.pixels, self.size, &self.shown).0;
        let spent = [marked - start, cut - marked, cut.elapsed()];
        self.spent.iter_mut().zip(spent).for_each(|(all, own)| all.push(own.as_secs_f64() * 1000.0));
    }

    fn time(&mut self, name: &str, rounds: usize, mut step: impl FnMut(&mut Chart, usize)) {
        self.spent.iter_mut().for_each(Vec::clear);
        let one = |k| {
            let start = Instant::now();
            step(&mut self.chart, k);
            self.paint();
            start.elapsed().as_secs_f64() * 1000.0
        };
        let mut whole: Vec<f64> = (0..rounds).map(one).collect();
        whole.sort_by(f64::total_cmp);
        let middle = |all: &Vec<f64>| {
            let mut all = all.clone();
            all.sort_by(f64::total_cmp);
            all[all.len() / 2]
        };
        let [marks, pieces, pixels] = [0, 1, 2].map(|k| middle(&self.spent[k]));
        let (median, slow) = (whole[rounds / 2], whole[rounds * 99 / 100]);
        println!(
            "{name}: {median:.3} ms, slowest in a hundred {slow:.3} ms (marks {marks:.3}, pieces {pieces:.3}, pixels {pixels:.3})"
        );
    }
}

fn save(path: &str, pixels: &[u32], (width, height): (usize, usize)) -> std::io::Result<()> {
    let mut out = std::io::BufWriter::new(std::fs::File::create(path)?);
    writeln!(out, "P6 {width} {height} 255")?;
    pixels.iter().try_for_each(|p| out.write_all(&p.to_be_bytes()[1..]))
}

fn main() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let number = |k: usize, usual: f64| args.get(k).and_then(|a| a.parse().ok()).unwrap_or(usual);
    let (width, height, scale) = (number(0, 1100.0), number(1, 800.0), number(2, 1.0));
    let bars = made(20_000);
    let start = Instant::now();
    let fonts = Arc::new(Fonts::new());
    println!("fonts: {:.3} ms", start.elapsed().as_secs_f64() * 1000.0);
    let mut chart = Chart::new(fonts.clone(), Arc::new(BuiltIn), Arc::new(|| {}));
    chart.set_look(args.get(4).is_none(), Look::default());
    chart.set_interval(Interval::new(1, Unit::Minute));
    chart.resize((width / scale).floor(), (height / scale).floor(), scale);
    let size = (width as usize, height as usize);
    let mut desk = Desk {
        chart,
        base: Canvas::new(fonts.clone()),
        top: Canvas::new(fonts.clone()),
        under: Layer::default(),
        over: Layer::default(),
        fonts,
        pixels: vec![0; size.0 * size.1],
        size,
        scale,
        shown: Shown::default(),
        spent: Default::default(),
    };
    let studies = STUDIES.map(|id| Instance { uid: id.into(), id: id.into(), ..Instance::default() });
    let first = Instant::now();
    desk.chart.set_bars(bars.clone(), Setup::new(MINUTE, Zone::Utc));
    desk.chart.set_studies(studies.to_vec());
    desk.chart.finish_studies();
    desk.paint();
    println!("first picture: {:.3} ms", first.elapsed().as_secs_f64() * 1000.0);
    desk.time("open", 30, |chart, _| {
        chart.set_studies(Vec::new());
        chart.set_bars(bars.clone(), Setup::new(MINUTE, Zone::Utc));
        chart.set_studies(studies.to_vec());
        chart.finish_studies();
    });
    desk.time("pan", 600, |chart, k| chart.wheel(0.0, if k / 150 % 2 == 0 { 36.0 } else { -36.0 }, 0.0, false));
    desk.time("crosshair", 600, |chart, k| chart.motion(200.0 + (k % 500) as f64, 200.0 + (k % 97) as f64));
    desk.time("new price", 600, |chart, k| {
        let last = bars[bars.len() - 1];
        let close = last.close + (k % 7) as f64 * 0.01;
        chart.update(Bar { close, high: last.high.max(close), ..last });
    });
    if let Some(path) = args.get(3) {
        save(path, &desk.pixels, size)?;
    }
    println!("{} quads, {} bytes of coverage", desk.under.count(), desk.under.weight());
    Ok(())
}
