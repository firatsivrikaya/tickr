//! What can be laid over the bars: who bought and sold at each price, resting orders, forced sales, and time spent at
//! each price.

use crate::bars::Plot;
use crate::canvas::{Align, Baseline, Canvas, Font, Path};
use crate::look::Theme;
use crate::scales::{PriceScale, TimeScale};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::{MINUTE, Time};
use tickr_base::interval::{Interval, Zone};
use tickr_base::number::{fixed, round};
use tickr_study::color::Color;

/// Bought and sold at each level of a bar.
pub type Levels = BTreeMap<i64, (f64, f64)>;

/// What was bought and sold in each bar, by price level.
#[derive(Clone, Debug, Default)]
pub struct Footprint {
    /// How far apart levels are.
    pub step: f64,
    /// Bought and sold at each level, by the bar's time.
    pub bars: HashMap<Time, Arc<Levels>>,
    /// The first bar there are trades for, and the moment they begin, infinite while that isn't known.
    pub from: Time,
    pub start: f64,
    pub loading: bool,
}

pub const FOOTPRINT_LEAST: f64 = 64.0;
const LEAST_ROW: f64 = 13.0;
const MOST_ROWS: usize = 512;
const IMBALANCE: f64 = 3.0;
const STRIP: f64 = 7.0;

pub fn short_volume(v: f64) -> String {
    match v {
        v if v >= 1e6 => fixed(v / 1e6, 1) + "M",
        v if v >= 1e4 => fixed(v / 1e3, 0) + "K",
        v if v >= 1e3 => fixed(v / 1e3, 1) + "K",
        v if v >= 100.0 => fixed(v, 0),
        v if v >= 10.0 => fixed(v, 1),
        0.0 => "0".to_string(),
        v if v >= 0.01 => fixed(v, 2),
        _ => "<.01".to_string(),
    }
}

/// How many levels to put in a row for it to be high enough to read.
pub fn row_multiple(step: f64, main: &PriceScale, price: f64) -> f64 {
    let steps = (0..12).flat_map(|e| [1.0, 2.0, 5.0].map(|m| m * 10_f64.powi(e)));
    let is_enough = |m: &f64| (main.y(price) - main.y(price + step * m)).abs() >= LEAST_ROW;
    steps.into_iter().find(is_enough).unwrap_or(1e12)
}

pub fn footprints(c: &mut Canvas, fp: &Footprint, p: &Plot) {
    let Plot { theme, main, time, bars, from, to } = *p;
    let Some(last) = bars.get(to) else {
        return;
    };
    let multiple = row_multiple(fp.step, main, last.close);
    let half = time.spacing * 0.46;
    c.pen.font = Font::new(10.0);
    c.pen.baseline = Baseline::Middle;
    let mut rows: Vec<(f64, f64)> = Vec::new();
    for (i, bar) in bars.iter().enumerate().take(to + 1).skip(from) {
        let Some(levels) = fp.bars.get(&bar.time).filter(|_| bar.time >= fp.from) else {
            continue;
        };
        let is_partial = bar.time == fp.from && fp.start > bar.time as f64;
        let (low, high) = if is_partial {
            // Trades begin in the middle of this bar, so its own range would leave empty rows.
            match (levels.first_key_value(), levels.last_key_value()) {
                (Some((low, _)), Some((high, _))) => (*low as f64, *high as f64),
                _ => continue,
            }
        } else {
            (round(bar.low / fp.step), round(bar.high / fp.step))
        };
        let lowest = (low / multiple).floor();
        let count = (((high / multiple).floor() - lowest) as usize + 1).min(MOST_ROWS);
        rows.clear();
        rows.resize(count, (0.0, 0.0));
        for (level, (bought, sold)) in levels.iter() {
            let row = ((*level as f64 / multiple).floor() - lowest).clamp(0.0, count as f64 - 1.0) as usize;
            rows[row].0 += bought;
            rows[row].1 += sold;
        }
        // The edge between a row and the one above it in price.
        let row_edge = |r: i64| round(main.y(((lowest + r as f64 + 1.0) * multiple - 0.5) * fp.step));
        let most = rows.iter().fold(0.0_f64, |most, (b, s)| most.max(*b).max(*s));
        let delta: f64 = rows.iter().fold(0.0, |sum, (b, s)| sum + (b - s));
        let busiest = (0..count).rev().max_by(|a, b| (rows[*a].0 + rows[*a].1).total_cmp(&(rows[*b].0 + rows[*b].1)));
        let busiest = busiest.unwrap_or(0) as i64;
        let x = round(time.x(i as f64));
        let (left, right) = (round(x - half), round(x + half));
        let cells = left + STRIP;
        let middle = round((cells + right) / 2.0);

        let strength = |v: f64| if most > 0.0 { 0.08 + 0.5 * (v / most) } else { 0.08 };
        for (r, (bought, sold)) in rows.iter().enumerate() {
            let (a, b) = (row_edge(r as i64), row_edge(r as i64 - 1));
            let (top, h) = (a.min(b), ((b - a).abs() - 1.0).max(1.0));
            c.fill_with(theme.down);
            c.pen.alpha = strength(*sold);
            c.rect(cells, top, middle - cells - 1.0, h);
            c.fill_with(theme.up);
            c.pen.alpha = strength(*bought);
            c.rect(middle, top, right - middle, h);
        }
        c.pen.alpha = 1.0;

        for (r, (bought, sold)) in rows.iter().enumerate() {
            let y = (row_edge(r as i64) + row_edge(r as i64 - 1)) / 2.0;
            // Against what the other side did one level on, where the two met.
            let is_sold_into = r + 1 < count && *sold > 0.0 && *sold >= IMBALANCE * rows[r + 1].0;
            let is_bought_into = r > 0 && *bought > 0.0 && *bought >= IMBALANCE * rows[r - 1].1;
            c.pen.align = Align::Right;
            c.fill_with(if is_sold_into { theme.down } else { theme.text });
            c.write(&short_volume(*sold), middle - 4.0, y);
            c.pen.align = Align::Left;
            c.fill_with(if is_bought_into { theme.up } else { theme.text });
            c.write(&short_volume(*bought), middle + 3.0, y);
        }

        (c.pen.stroke, c.pen.width) = (theme.text, 1.0);
        let (a, b) = (row_edge(busiest), row_edge(busiest - 1));
        c.stroke_rect(cells + 0.5, a.min(b) + 0.5, right - cells - 1.0, (b - a).abs() - 2.0);

        c.fill_with(if bar.close >= bar.open { theme.up } else { theme.down });
        let [high, low, open, close] = [bar.high, bar.low, bar.open, bar.close].map(|p| round(main.y(p)));
        c.rect(left + 2.0, high.min(low), 1.0, (low - high).abs().max(1.0));
        c.rect(left, open.min(close), 5.0, (close - open).abs().max(1.0));

        c.pen.align = Align::Center;
        c.fill_with(if delta >= 0.0 { theme.up } else { theme.down });
        let sign = if delta >= 0.0 { '+' } else { '−' };
        c.write(
            &format!("{sign}{}", short_volume(delta.abs())),
            (cells + right) / 2.0,
            row_edge(-1).max(row_edge(count as i64 - 1)) + 9.0,
        );
    }
    c.pen.align = Align::Left;
}

pub const TPO_BLOCK: Time = 30 * MINUTE;
const VALUE_AREA: f64 = 0.7;
const TPO_ROWS: f64 = 80.0;
const TPO_SAMPLE: usize = 300;
const OPENING_BLOCKS: i64 = 2;
const TPO_COLORS: [Color; 4] = [Color::rgb(0x4c8dff), Color::rgb(0x26b67f), Color::rgb(0xf0b429), Color::rgb(0xef4f5f)];

/// How long prices were traded at in a session, in blocks of time.
#[derive(Clone, Debug, PartialEq)]
pub struct Tpo {
    base: f64,
    counts: Vec<i32>,
    /// For each block, the rows it touched and how many had touched them before.
    blocks: Vec<Vec<(usize, i32)>>,
    busiest: usize,
    value: (usize, usize),
    /// The rows of the first hour, if any.
    opening: Option<(usize, usize)>,
}

/// How high a row is: the last 300 bars' range over the 80 rows that should fit, rounded to a multiple of 5, 50, 500…
/// ticks by its size.
pub fn tpo_row_size(bars: &[Bar], last: usize, tick: f64) -> f64 {
    let sample = &bars[(last + 1).saturating_sub(TPO_SAMPLE)..=last];
    let high = sample.iter().map(|c| c.high).fold(f64::NEG_INFINITY, f64::max);
    let low = sample.iter().map(|c| c.low).fold(f64::INFINITY, f64::min);
    let ticks = (high - low) / tick / TPO_ROWS;
    if ticks.is_nan() || ticks <= 0.0 {
        return tick;
    }
    let unit = 5.0 * 10_f64.powi((ticks.log10().floor() as i32 - 1).max(0));
    (round(ticks / unit) * unit).max(1.0) * tick
}

pub fn tpo_profile(bars: &[Bar], step: f64, block: Time) -> Option<Tpo> {
    let high = bars.iter().map(|c| c.high).fold(f64::NEG_INFINITY, f64::max);
    let low = bars.iter().map(|c| c.low).fold(f64::INFINITY, f64::min);
    if high < low || step.is_nan() || step <= 0.0 || bars.is_empty() {
        return None;
    }
    let level = |price: f64| (price / step + 1e-9).floor();
    let base = level(low);
    let row = |price: f64| (level(price) - base) as usize;
    let mut counts = vec![0; row(high) + 1];
    let first = bars[0].time.div_euclid(block);
    let count = bars[bars.len() - 1].time.div_euclid(block) - first + 1;
    let mut blocks = Vec::with_capacity(count as usize);
    let mut opening: Option<(usize, usize)> = None;
    let mut rest = bars;
    for b in 0..count {
        let n = rest.iter().take_while(|c| c.time.div_euclid(block) - first == b).count();
        let (own, later) = rest.split_at(n);
        rest = later;
        if own.is_empty() {
            blocks.push(Vec::new());
            continue;
        }
        let bottom = row(own.iter().map(|c| c.low).fold(f64::INFINITY, f64::min));
        let top = row(own.iter().map(|c| c.high).fold(f64::NEG_INFINITY, f64::max));
        let touch = |r: usize| {
            counts[r] += 1;
            (r, counts[r] - 1)
        };
        blocks.push((bottom..=top).map(touch).collect());
        if b < OPENING_BLOCKS {
            opening = Some(opening.map_or((bottom, top), |(low, high)| (low.min(bottom), high.max(top))));
        }
    }
    let (busiest, value) = value_area(&counts);
    Some(Tpo { base, counts, blocks, busiest, value, opening })
}

/// The row touched most, the one nearest the middle where several were, and the rows around it that hold most of the
/// time.
fn value_area(counts: &[i32]) -> (usize, (usize, usize)) {
    let n = counts.len();
    let away = |r: usize| (r as f64 - (n as f64 - 1.0) / 2.0).abs();
    let mut busiest = 0;
    for r in 0..n {
        if counts[r] > counts[busiest] || (counts[r] == counts[busiest] && away(r) < away(busiest)) {
            busiest = r;
        }
    }
    let target = f64::from(counts.iter().sum::<i32>()) * VALUE_AREA;
    let (mut low, mut high, mut sum) = (busiest, busiest, counts[busiest]);
    while f64::from(sum) < target && (low > 0 || high + 1 < n) {
        let above = counts.get(high + 1).copied().unwrap_or(-1);
        let below = if low > 0 { counts[low - 1] } else { -1 };
        let is_nearer = low == 0 || high + 1 - busiest <= busiest - (low - 1);
        if above > below || (above == below && is_nearer) {
            high += 1;
            sum += counts[high];
        } else {
            low -= 1;
            sum += counts[low];
        }
    }
    (busiest, (low, high))
}

fn tpo_letter(block: usize) -> char {
    let k = (block % 52) as u8;
    char::from(if k < 26 { b'A' + k } else { b'a' + k - 26 })
}

fn tpo_color(block: usize) -> Color {
    let k = block % 52;
    let (a, b, t) = if k < 26 {
        (TPO_COLORS[0], TPO_COLORS[1], k as f64 / 25.0)
    } else {
        (TPO_COLORS[2], TPO_COLORS[3], (k - 26) as f64 / 25.0)
    };
    mix(a, b, t)
}

fn mix(a: Color, b: Color, t: f64) -> Color {
    let part = |shift: u32| {
        let of = |c: Color| f64::from((c.0 >> shift) as u8);
        (round(of(a) * (1.0 - t) + of(b) * t) as u32) << shift
    };
    Color(part(24) | part(16) | part(8) | 0xff)
}

pub fn tpo(c: &mut Canvas, theme: &Theme, main: &PriceScale, p: &Tpo, step: f64, left: f64, cell: f64) {
    let row_height = (main.y(p.base * step) - main.y((p.base + 1.0) * step)).abs();
    let has_letters = cell >= 7.0 && row_height >= 8.0;
    let top = |r: usize| main.between((p.base + r as f64) * step, (p.base + r as f64 + 1.0) * step).0;
    if has_letters {
        c.pen.font = Font::new(row_height.min(cell * 1.4) * 0.85);
        (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Middle);
    }
    let gap = if row_height > 3.0 { 1.0 } else { 0.0 };
    let w = (cell - if cell > 3.0 { 1.0 } else { 0.0 }).max(1.0);
    let mut buffer = [0; 4];
    for (b, cells) in p.blocks.iter().enumerate() {
        let letter = tpo_letter(b).encode_utf8(&mut buffer);
        for is_inside in [true, false] {
            let color = tpo_color(b);
            c.fill_with(if is_inside { color } else { color.faded(0.4) });
            for (r, before) in cells.iter().filter(|(r, _)| (p.value.0..=p.value.1).contains(r) == is_inside) {
                let x = left + f64::from(*before) * cell;
                if has_letters {
                    c.write(letter, x + cell / 2.0, top(*r) + row_height / 2.0);
                } else {
                    c.rect(x, top(*r), w, (row_height - gap).max(1.0));
                }
            }
        }
    }
    (c.pen.stroke, c.pen.width) = (theme.text, 1.0);
    c.begin();
    let y = round(top(p.busiest) + row_height / 2.0) + 0.5;
    c.move_to(left, y);
    c.line_to(left + f64::from(p.counts[p.busiest]) * cell, y);
    if let Some((low, high)) = p.opening {
        let x = round(left - 2.0) + 0.5;
        c.move_to(x, top(high).min(top(low)));
        c.line_to(x, top(high).max(top(low)) + row_height);
    }
    c.stroke();
}

/// Positions closed by force in a bar, in dollars, and the same times their price.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Forced {
    pub long: f64,
    pub short: f64,
    long_prices: f64,
    short_prices: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Liquidation {
    pub time: Time,
    pub price: f64,
    pub quantity: f64,
    pub is_long: bool,
}

pub type Liquidations = HashMap<Time, Forced>;

pub fn add_liquidation(bars: &mut Liquidations, l: &Liquidation, interval: Interval) {
    let own = bars.entry(interval.start(l.time, Zone::Utc)).or_default();
    let worth = l.price * l.quantity;
    let (sum, prices) =
        if l.is_long { (&mut own.long, &mut own.long_prices) } else { (&mut own.short, &mut own.short_prices) };
    *sum += worth;
    *prices += worth * l.price;
}

pub fn liquidations(c: &mut Canvas, all: &Liquidations, p: &Plot) {
    for is_long in [true, false] {
        let color = if is_long { p.theme.down } else { p.theme.up };
        c.fill_with(color.faded(0.3));
        (c.pen.stroke, c.pen.width) = (color, 1.0);
        c.begin();
        for (i, bar) in p.bars.iter().enumerate().take(p.to + 1).skip(p.from) {
            let Some(own) = all.get(&bar.time) else {
                continue;
            };
            let (worth, prices) = if is_long { (own.long, own.long_prices) } else { (own.short, own.short_prices) };
            if worth == 0.0 {
                continue;
            }
            let (x, y) = (p.time.x(i as f64), p.main.y(prices / worth));
            let r = (worth.sqrt() / 30.0).clamp(2.5, 14.0);
            c.move_to(x + r, y);
            c.circle(x, y, r);
        }
        c.fill();
        c.stroke();
    }
}

/// Orders waiting at each price, as they were over time.
#[derive(Clone, Debug, Default)]
pub struct BookHeat {
    /// How high a row is. Zero before the first look at the book.
    step: f64,
    /// For each bar, the sizes seen in each row added up, and how many times it was looked at.
    columns: BTreeMap<Time, (BTreeMap<i64, f64>, f64)>,
    latest: BTreeMap<i64, f64>,
    scale: f64,
}

/// The orders waiting to buy and to sell, each a price and a size.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct OrderBook {
    pub time: Time,
    pub bids: Vec<(f64, f64)>,
    pub asks: Vec<(f64, f64)>,
}

const MOST_COLUMNS: usize = 2000;
const BANDS: usize = 6;
const HEAT: Color = Color::rgb(0xf0b429);
const SCALE_SHARE: f64 = 0.95;

fn heat_step(price: f64) -> f64 {
    let target = price * 1e-4;
    let power = 10_f64.powi(target.log10().floor() as i32);
    let n = target / power;
    power
        * if n >= 5.0 {
            5.0
        } else if n >= 2.0 {
            2.0
        } else {
            1.0
        }
}

impl BookHeat {
    pub fn add(&mut self, book: &OrderBook, interval: Interval) {
        let bid = book.bids.iter().map(|(p, _)| *p).fold(f64::NEG_INFINITY, f64::max);
        let ask = book.asks.iter().map(|(p, _)| *p).fold(f64::INFINITY, f64::min);
        if !bid.is_finite() || !ask.is_finite() {
            return;
        }
        if self.step == 0.0 {
            self.step = heat_step((bid + ask) / 2.0);
        }
        let mut rows: BTreeMap<i64, f64> = BTreeMap::new();
        for (price, size) in book.bids.iter().chain(&book.asks) {
            *rows.entry(round(price / self.step) as i64).or_default() += size;
        }
        let mut sizes: Vec<f64> = rows.values().copied().collect();
        sizes.sort_by(f64::total_cmp);
        self.scale = sizes[((sizes.len() - 1) as f64 * SCALE_SHARE) as usize];
        let (sums, times) = self.columns.entry(interval.start(book.time, Zone::Utc)).or_default();
        *times += 1.0;
        for (row, size) in &rows {
            *sums.entry(*row).or_default() += size;
        }
        self.latest = rows;
        if self.columns.len() > MOST_COLUMNS {
            self.columns.pop_first();
        }
    }
}

pub fn book_heat(c: &mut Canvas, heat: &BookHeat, p: &Plot, right: f64) {
    if heat.step == 0.0 || p.bars.is_empty() || heat.scale <= 0.0 {
        return;
    }
    let mut bands: [Path; BANDS] = Default::default();
    let TimeScale { spacing, .. } = *p.time;
    let mut add = |row: i64, size: f64, left: f64, width: f64| {
        let share = size / heat.scale;
        let band = ((share.min(1.0).sqrt() * BANDS as f64) as usize).min(BANDS - 1);
        if band > 0 || share >= 0.01 {
            let (top, height) = p.main.between((row as f64 - 0.5) * heat.step, (row as f64 + 0.5) * heat.step);
            bands[band].rect(left, top, width, height);
        }
    };
    for (i, bar) in p.bars.iter().enumerate().take(p.to + 1).skip(p.from) {
        if let Some((sums, times)) = heat.columns.get(&bar.time) {
            let left = p.time.x(i as f64) - spacing / 2.0;
            sums.iter().for_each(|(row, sum)| add(*row, sum / times, left, spacing));
        }
    }
    // From the last bar on, the book as it is now.
    let now = p.time.x(p.bars.len() as f64 - 1.0) + spacing / 2.0;
    if now < right {
        heat.latest.iter().for_each(|(row, size)| add(*row, *size, now, right - now));
    }
    for (b, path) in bands.iter().enumerate() {
        c.fill_with(HEAT.faded(0.08 + 0.62 * b as f64 / (BANDS as f64 - 1.0)));
        c.fill_path(path);
    }
}
