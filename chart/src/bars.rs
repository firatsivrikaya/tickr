//! Ways of drawing prices other than candles and lines.

use crate::canvas::{Align, Baseline, Canvas, Cap, FONT, Path};
use crate::look::Theme;
use crate::price_bars::KagiLines;
use crate::scales::{PriceScale, TimeScale};
use tickr_base::bar::Bar;
use tickr_base::number::round;
use tickr_study::color::Color;

/// What the bars are drawn with.
#[derive(Clone, Copy)]
pub struct Plot<'a> {
    pub theme: &'a Theme,
    pub main: &'a PriceScale,
    pub time: &'a TimeScale,
    pub bars: &'a [Bar],
    pub from: usize,
    pub to: usize,
}

impl Plot<'_> {
    pub fn x(&self, i: usize) -> f64 {
        self.time.x(i as f64)
    }

    pub fn close_before(&self, i: usize) -> f64 {
        i.checked_sub(1).map_or(self.bars[i].open, |k| self.bars[k].close)
    }
}

pub fn kagi(c: &mut Canvas, p: &Plot, lines: &KagiLines) {
    let mut segment = |is_thick: bool, x1: f64, y1: f64, x2: f64, y2: f64| {
        c.pen.stroke = if is_thick { p.theme.bar_up } else { p.theme.bar_down };
        c.pen.width = if is_thick { 3.0 } else { 1.25 };
        c.pen.cap = Cap::Square;
        c.line(x1, y1, x2, y2);
    };
    let at = |i: usize| round(p.x(i)) + 0.5;
    for i in p.from.saturating_sub(1)..=p.to {
        let (x, y_open, y_close) = (at(i), p.main.y(p.bars[i].open), p.main.y(p.bars[i].close));
        let (is_thick, change) = lines.0[i];
        if i > 0 {
            segment(is_thick, at(i - 1), y_open, x, y_open);
        }
        match change {
            None => segment(is_thick, x, y_open, x, y_close),
            Some(price) => {
                segment(is_thick, x, y_open, x, p.main.y(price));
                segment(!is_thick, x, p.main.y(price), x, y_close);
            }
        }
    }
    (c.pen.cap, c.pen.width) = (Cap::Butt, 1.0);
}

pub fn point_figure(c: &mut Canvas, p: &Plot, size: f64) {
    let Plot { theme, main, time, bars, from, to } = *p;
    let apart = (main.y(size) - main.y(0.0)).abs();
    let near = bars[from].close;
    let usual = if apart > 0.0 { apart } else { (main.y(near + size) - main.y(near)).abs() };
    let w = (time.spacing * 0.8).max(2.0);
    c.pen.width = 1.5;
    for (i, k) in bars.iter().enumerate().take(to + 1).skip(from) {
        let is_up = k.close > k.open;
        let x = p.x(i);
        let color = if is_up { theme.bar_up } else { theme.bar_down };
        c.pen.stroke = color;
        c.fill_with(color);
        let (low, high) = (round(k.open.min(k.close) / size), round(k.open.max(k.close) / size));
        let own = (main.y((low + 1.0) * size) - main.y(low * size)).abs();
        let h = if own > 0.0 { own } else { usual };
        if h < 5.0 || w < 5.0 {
            let (y, h) = main.between(high * size, low * size);
            c.rect(x - w / 2.0, y, w, h.max(1.0));
            continue;
        }
        c.begin();
        for j in low as i64..high as i64 {
            let (top, h) = main.between(j as f64 * size, (j + 1) as f64 * size);
            let bottom = top + h;
            if bottom < main.top || top > main.bottom() {
                continue;
            }
            let (y, r) = ((top + bottom) / 2.0, w.min(h) * 0.38);
            if is_up {
                c.move_to(x - r, y - r);
                c.line_to(x + r, y + r);
                c.move_to(x + r, y - r);
                c.line_to(x - r, y + r);
            } else {
                c.move_to(x + r, y);
                c.circle(x, y, r);
            }
        }
        c.stroke();
    }
    c.pen.width = 1.0;
}

pub fn hlc_area(c: &mut Canvas, p: &Plot) {
    let Plot { theme, main, bars, from, to, .. } = *p;
    let line = |of: fn(&Bar) -> f64| {
        let mut path = Path::default();
        (from..=to).for_each(|i| path.line_to(p.x(i), main.y(of(&bars[i]))));
        path
    };
    let band = |upper: fn(&Bar) -> f64, lower: fn(&Bar) -> f64| {
        let mut path = line(upper);
        (from..=to).rev().for_each(|i| path.line_to(p.x(i), main.y(lower(&bars[i]))));
        path.close();
        path
    };
    c.fill_with(theme.bar_up.faded(0.28));
    c.fill_path(&band(|b| b.high, |b| b.close));
    c.fill_with(theme.bar_down.faded(0.28));
    c.fill_path(&band(|b| b.close, |b| b.low));
    c.pen.round_joins = true;
    let mut draw = |of: fn(&Bar) -> f64, color: Color, width: f64| {
        (c.pen.stroke, c.pen.width) = (color, width);
        c.stroke_path(&line(of));
    };
    draw(|b| b.high, theme.bar_up, 1.0);
    draw(|b| b.low, theme.bar_down, 1.0);
    draw(|b| b.close, theme.muted, 2.0);
    c.pen.width = 1.0;
}

pub fn high_low(c: &mut Canvas, p: &Plot, body: f64, label: impl Fn(f64) -> String) {
    let Plot { theme, main, time, bars, from, to } = *p;
    c.fill_with(theme.line);
    for (i, b) in bars.iter().enumerate().take(to + 1).skip(from) {
        let (high, low) = (round(main.y(b.high)), round(main.y(b.low)));
        c.rect(round(p.x(i)) - (body - 1.0) / 2.0, high.min(low), body, (low - high).abs().max(1.0));
    }
    (c.pen.font, c.pen.align) = (FONT, Align::Center);
    if c.width_of(&label(bars[to].high)) + 6.0 > time.spacing {
        return;
    }
    for (i, b) in bars.iter().enumerate().take(to + 1).skip(from) {
        let x = round(p.x(i));
        c.pen.baseline = Baseline::Bottom;
        let (upper, lower) = if main.is_flipped { (b.low, b.high) } else { (b.high, b.low) };
        c.write(&label(upper), x, main.y(upper) - 3.0);
        c.pen.baseline = Baseline::Top;
        c.write(&label(lower), x, main.y(lower) + 3.0);
    }
}

pub fn columns(c: &mut Canvas, p: &Plot, body: f64) {
    let Plot { theme, main, bars, from, to, .. } = *p;
    for is_up in [true, false] {
        c.fill_with(if is_up { theme.bar_up } else { theme.bar_down }.faded(0.5));
        for (i, b) in bars.iter().enumerate().take(to + 1).skip(from) {
            if (b.close >= p.close_before(i)) != is_up {
                continue;
            }
            let top = round(main.y(b.close));
            c.rect(round(p.x(i)) - (body - 1.0) / 2.0, top, body, (main.bottom() - top).max(1.0));
        }
    }
}
