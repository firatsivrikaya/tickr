//! Draws candles, bars, and lines through the closes.

use crate::bars::Plot;
use crate::canvas::{Canvas, Paint, Path};
use crate::layers::Footprint;
use crate::look::Candle;
use crate::price_bars::Style;
use crate::studies::{body_width, crisp};
use tickr_base::bar::Bar;
use tickr_base::number::round;
use tickr_study::color::Color;

/// Colours an indicator gives bars.
pub type Tint<'a> = Option<&'a [Option<Color>]>;

/// Whole pixels of the display, which on one scaled by a fraction (125%, 150%) are not the chart's own: thin wicks
/// between two would blur.
#[derive(Clone, Copy)]
struct Pixels {
    ratio: f64,
    /// How wide a wick is.
    one: f64,
    spacing: f64,
}

impl Pixels {
    fn new(ratio: f64, spacing: f64) -> Pixels {
        Pixels { ratio, one: round(ratio).max(1.0) / ratio, spacing }
    }

    fn at(&self, v: f64) -> f64 {
        round(v * self.ratio) / self.ratio
    }

    /// A width that leaves the same on both sides of a wick.
    fn centered(&self, width: f64) -> f64 {
        let wick = round(self.one * self.ratio);
        let mut w = round(width * self.ratio).max(wick);
        if (w - wick) % 2.0 != 0.0 {
            w += if w + 1.0 < self.spacing * self.ratio { 1.0 } else { -1.0 };
        }
        w / self.ratio
    }
}

fn each_tinted(c: &mut Canvas, tint: Tint, (from, to): (usize, usize), mut draw: impl FnMut(&mut Canvas, usize)) {
    for i in from..=to {
        if let Some(color) = tint.and_then(|t| t.get(i).copied().flatten()) {
            c.fill_with(color);
            draw(c, i);
        }
    }
}

fn has_own(tint: Tint, i: usize) -> bool {
    tint.is_some_and(|t| t.get(i).is_some_and(Option::is_some))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Piece {
    Whole,
    Wick,
    Border,
    Body,
}

/// `under` holds the volume at each price, which takes the place of the candles it has.
pub fn candles(c: &mut Canvas, p: &Plot, style: Style, ratio: f64, tint: Tint, under: Option<&Footprint>) {
    let Plot { theme, main, time, bars, from, to } = *p;
    let pixels = Pixels::new(ratio, time.spacing);
    let one = pixels.one;
    let body = body_width(time);
    let count = (to - from + 1) as f64;
    let volumes = bars[from..=to].iter().map(|b| b.volume / count);
    let usual = if style == Style::VolumeCandles { volumes.sum() } else { 0.0 };
    let widest = body.max((time.spacing - 1.0).min(body * 2.0));
    let tick = pixels.at((time.spacing * 0.35).floor().max(1.0));
    let tint = tint.filter(|_| under.is_none());
    let draw = |c: &mut Canvas, i: usize, piece: Piece| {
        let k = &bars[i];
        let x = pixels.at(time.x(i as f64));
        let [high, low, open, close] = [k.high, k.low, k.open, k.close].map(|price| pixels.at(main.y(price)));
        if matches!(piece, Piece::Whole | Piece::Wick) {
            c.rect(x, high.min(low), one, (low - high).abs().max(one));
        }
        if piece == Piece::Wick {
            return;
        }
        if style == Style::Bars {
            c.rect(x - tick, open, tick, one);
            c.rect(x + one, close, tick, one);
            return;
        }
        let share = if usual > 0.0 { k.volume / usual } else { 1.0 };
        let w = pixels.centered(round((body * share.max(0.25)).min(widest)).max(1.0));
        let h = (close - open).abs().max(one);
        let rim = if piece == Piece::Body { one } else { 0.0 };
        if w > 2.0 * rim && h > 2.0 * rim && w > one {
            c.rect(x - (w - one) / 2.0 + rim, open.min(close) + rim, w - 2.0 * rim, h - 2.0 * rim);
        }
    };
    let is_under = |b: &Bar| under.is_some_and(|f| b.time >= f.from && f.bars.contains_key(&b.time));
    let pass = |c: &mut Canvas, is_up: bool, color: Color, piece: Piece| {
        c.fill_with(color);
        for (i, b) in bars.iter().enumerate().take(to + 1).skip(from) {
            if (b.close >= b.open) == is_up && !has_own(tint, i) && !is_under(b) {
                draw(c, i, piece);
            }
        }
    };
    for is_up in [true, false] {
        let Candle { body: inner, border, wick } = if is_up { theme.candle_up } else { theme.candle_down };
        if style == Style::Bars || pixels.centered(body) < 3.0 * one {
            pass(c, is_up, if is_up { theme.bar_up } else { theme.bar_down }, Piece::Whole);
        } else if inner == border && inner == wick {
            pass(c, is_up, inner, Piece::Whole);
        } else {
            pass(c, is_up, wick, Piece::Wick);
            pass(c, is_up, border, Piece::Border);
            pass(c, is_up, inner, Piece::Body);
        }
    }
    each_tinted(c, tint, (from, to), |c, i| draw(c, i, Piece::Whole));
}

pub fn hollow(c: &mut Canvas, p: &Plot, ratio: f64, tint: Tint) {
    let Plot { theme, main, time, bars, from, to } = *p;
    let pixels = Pixels::new(ratio, time.spacing);
    let one = pixels.one;
    let w = pixels.centered(body_width(time));
    let draw = |c: &mut Canvas, i: usize| {
        let k = &bars[i];
        let x = pixels.at(time.x(i as f64));
        let [open, close, high, low] = [k.open, k.close, k.high, k.low].map(|price| main.y(price));
        let top = pixels.at(open.min(close));
        let bottom = pixels.at(open.max(close)).max(top + one);
        let upper = pixels.at(high.min(low));
        c.rect(x, upper, one, (top - upper).max(0.0));
        c.rect(x, bottom, one, (pixels.at(high.max(low)) - bottom).max(0.0));
        let left = x - (w - one) / 2.0;
        if k.close < k.open || w < 3.0 * one {
            c.rect(left, top, w, bottom - top);
        } else {
            c.rect(left, top, w, one);
            c.rect(left, bottom - one, w, one);
            c.rect(left, top, one, bottom - top);
            c.rect(left + w - one, top, one, bottom - top);
        }
    };
    for is_up in [true, false] {
        c.fill_with(if is_up { theme.bar_up } else { theme.bar_down });
        for (i, b) in bars.iter().enumerate().take(to + 1).skip(from) {
            if (b.close >= p.close_before(i)) == is_up && !has_own(tint, i) {
                draw(c, i);
            }
        }
    }
    each_tinted(c, tint, (from, to), draw);
}

pub fn close_line(c: &mut Canvas, p: &Plot, style: Style, plot_w: f64) {
    let Plot { theme, main, time, bars, from, to } = *p;
    let bottom = main.bottom();
    let mut line = Path::default();
    for i in from..=to {
        let (x, y) = (p.x(i), main.y(bars[i].close));
        if i > from && style == Style::StepLine {
            line.line_to(x, main.y(bars[i - 1].close));
        }
        line.line_to(x, y);
    }
    let down_to = |y: f64| {
        let mut area = line.clone();
        area.line_to(p.x(to), y);
        area.line_to(p.x(from), y);
        area.close();
        area
    };
    (c.pen.width, c.pen.round_joins) = (2.0, true);
    if style == Style::Baseline {
        let base = main.y(bars[from].close);
        let area = down_to(base);
        for (top, height, color) in [(main.top, base - main.top, theme.up), (base, bottom - base, theme.down)] {
            c.save();
            c.clip_rect(0.0, top, plot_w, height);
            c.fill_with(color.faded(0.15));
            c.fill_path(&area);
            c.pen.stroke = color;
            c.stroke_path(&line);
            c.restore();
        }
        (c.pen.width, c.pen.stroke, c.pen.dash) = (1.0, theme.levels, [4.0; 2]);
        c.line(0.0, crisp(base), plot_w, crisp(base));
        c.pen.dash = [0.0; 2];
        return;
    }
    if style == Style::Area {
        c.fill_with(Paint::Shade { from: (main.top, theme.area_top), to: (bottom, theme.area_bottom) });
        c.fill_path(&down_to(bottom));
    }
    c.pen.stroke = theme.line;
    c.stroke_path(&line);
    c.pen.width = 1.0;
    if style == Style::LineMarkers {
        let r = (time.spacing * 0.4).clamp(2.5, 4.0);
        let mut dots = Path::default();
        for (i, b) in bars.iter().enumerate().take(to + 1).skip(from) {
            let (x, y) = (p.x(i), main.y(b.close));
            dots.move_to(x + r, y);
            dots.circle(x, y, r);
        }
        c.fill_with(theme.line);
        c.fill_path(&dots);
    }
}

pub fn volume(c: &mut Canvas, p: &Plot) {
    let Plot { theme, main, time, bars, from, to } = *p;
    let most = bars[from..=to].iter().map(|b| b.volume).fold(0.0, f64::max);
    if most <= 0.0 {
        return;
    }
    let (bottom, room) = (main.bottom(), main.height * 0.18);
    let w = (time.spacing * 0.7).floor().max(1.0);
    for is_up in [true, false] {
        c.fill_with(if is_up { theme.up_volume } else { theme.down_volume });
        for (i, b) in bars.iter().enumerate().take(to + 1).skip(from).filter(|(_, b)| (b.close >= b.open) == is_up) {
            let h = (b.volume / most * room).max(1.0);
            c.rect(round(p.x(i) - w / 2.0), round(bottom - h), w, h.ceil());
        }
    }
}
