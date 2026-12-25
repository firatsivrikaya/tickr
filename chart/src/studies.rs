//! Draws what indicators show.

use crate::canvas::{Align, Baseline, Canvas, FONT, Paint, Path};
use crate::look::{Theme, ink_on};
use crate::scales::{PriceScale, TimeScale};
use crate::script;
use std::ops::RangeInclusive;
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::number::round;
use tickr_study::color::Color;
use tickr_study::def::{Def, Fill, Place, Ray, Shape, Stepped};
use tickr_study::instance::{Guide, Instance, guides};
use tickr_study::profile::VolumeProfile;
use tickr_study::runner::{Placed, Runner, Series};

const OVERBOUGHT: Color = Color::rgb(0x4caf50);
const OVERSOLD: Color = Color::rgb(0xf23645);

/// What a study is drawn on.
#[derive(Clone, Copy)]
pub struct View<'a> {
    pub time: &'a TimeScale,
    pub theme: &'a Theme,
    pub bars: &'a [Bar],
    pub interval_ms: Time,
    pub plot_w: f64,
    pub plot_h: f64,
    /// How many bars were put before those a script's drawings were counted on.
    pub shift: f64,
}

/// How a person has a line drawn.
#[derive(Clone, Copy, Debug)]
pub struct Styled {
    pub color: Option<Color>,
    pub width: f64,
    pub hidden: bool,
}

pub fn styled(own: &Instance, runner: &Runner, k: usize) -> Styled {
    let chosen = own.styles.get(k);
    let line = runner.showing.series.get(k).map(|s| &s.line);
    Styled {
        color: chosen.and_then(|s| s.color),
        width: chosen.and_then(|s| s.width).or(line.and_then(|l| l.width)).unwrap_or(1.5),
        hidden: chosen.and_then(|s| s.hidden).unwrap_or(false) || line.is_some_and(|l| l.hidden),
    }
}

pub fn crisp(v: f64) -> f64 {
    round(v) + 0.5
}

/// How wide a candle is, an odd number of pixels so that its wick is in the middle.
pub fn body_width(time: &TimeScale) -> f64 {
    let w = (time.spacing * 0.72).floor().max(1.0);
    if w > 2.0 && w % 2.0 == 0.0 { w - 1.0 } else { w }
}

fn color_at(s: &Series, i: usize) -> Color {
    s.colors.get(i).copied().flatten().unwrap_or(s.line.color)
}

fn is_there(values: &[f64], i: usize) -> bool {
    values.get(i).is_some_and(|v| v.is_finite())
}

/// Whether two lines both go from one bar to the next.
fn spans(a: &[f64], b: &[f64], i: usize) -> bool {
    is_there(a, i) && is_there(a, i + 1) && is_there(b, i) && is_there(b, i + 1)
}

impl View<'_> {
    /// The bars of a series in sight and one more at each end.
    fn range(&self, offset: i32) -> RangeInclusive<usize> {
        let offset = f64::from(offset);
        let from = (self.time.index(0.0).floor() - offset - 1.0).max(0.0);
        let to = (self.bars.len() as f64 - 1.0).min(self.time.right.ceil() - offset + 1.0);
        if to < from {
            #[expect(clippy::reversed_empty_ranges, reason = "nothing is in sight")]
            return 1..=0;
        }
        from as usize..=to as usize
    }

    fn x(&self, i: usize, offset: i32) -> f64 {
        self.time.x(i as f64 + f64::from(offset))
    }
}

pub fn draw(c: &mut Canvas, v: &View, own: &Instance, runner: &Runner, scale: &PriceScale) {
    let def = runner.def();
    let series = &runner.showing.series;
    // Only series a person hid stop a fill: scripts often fill between lines they don't draw themselves.
    let is_hidden = |k: usize| own.styles.get(k).and_then(|s| s.hidden) == Some(true);
    for f in runner.fills.iter().filter(|f| !is_hidden(f.a) && !is_hidden(f.b)) {
        let (Some(a), Some(b)) = (series.get(f.a), series.get(f.b)) else {
            continue;
        };
        if let Some((top, bottom)) = f.gradient {
            if let (Some(top), Some(bottom)) = (series.get(top), series.get(bottom)) {
                gradient_fill(c, v, [a, b, top, bottom], scale);
            }
        } else if let Some(k) = f.colors {
            if let Some(colors) = series.get(k).map(|s| &s.colors).filter(|c| !c.is_empty()) {
                colored_fill(c, v, a, b, colors, scale);
            }
        } else {
            fill_between(c, v, a, b, f, scale);
        }
    }

    let guides = guides(def, &own.levels);
    if !guides.is_empty() {
        zone(c, v, own, runner, &guides, scale);
        c.pen.dash = [4.0, 4.0];
        for g in guides.iter().filter(|g| !g.hidden) {
            c.pen.stroke = g.color.unwrap_or(v.theme.levels);
            c.pen.alpha = if g.middle { 0.5 } else { 1.0 };
            let y = crisp(scale.y(g.value));
            c.line(0.0, y, v.plot_w, y);
        }
        (c.pen.alpha, c.pen.dash) = (1.0, [0.0; 2]);
    }

    for (k, s) in series.iter().enumerate() {
        let style = styled(own, runner, k);
        if style.hidden {
            continue;
        }
        match s.line.shape {
            Shape::Histogram => histogram(c, v, s, scale, style.color),
            Shape::Dots => dots(c, v, s, scale, style),
            Shape::Area => {
                area(c, v, s, scale, style.color);
                line(c, v, s, scale, style);
            }
            Shape::Candles { open } if series.get(open).is_some() => candles(c, v, s, &series[open], scale),
            _ => line(c, v, s, scale, style),
        }
    }
    let sight = v.range(0);
    rays(c, v, &runner.showing.rays, scale, *sight.end());
    marks(c, v, &runner.showing.marks, scale, &sight);
    marks(c, v, &runner.showing.tip_marks, scale, &sight);
    if let Some(drawings) = &runner.showing.drawings {
        script::draw(c, &View { shift: runner.moved as f64, ..*v }, drawings, scale);
    }
}

fn line(c: &mut Canvas, v: &View, s: &Series, scale: &PriceScale, style: Styled) {
    let offset = s.line.offset;
    let sight = v.range(offset);
    (c.pen.width, c.pen.round_joins) = (style.width, true);
    let mut color = style.color.unwrap_or_else(|| color_at(s, *sight.start()));
    c.pen.stroke = color;
    c.begin();
    let mut before: Option<f64> = None;
    for i in sight {
        let Some(value) = s.values.get(i).copied().filter(|v| v.is_finite()) else {
            before = None;
            continue;
        };
        let (x, y) = (v.x(i, offset), scale.y(value));
        let own = style.color.unwrap_or_else(|| color_at(s, i));
        match before {
            Some(_) if own != color => {
                c.line_to(x, y);
                c.stroke();
                (color, c.pen.stroke) = (own, own);
                c.begin();
                c.move_to(x, y);
            }
            Some(last) if s.line.stepped == Stepped::Riser && value != last => {
                let middle = x - v.time.spacing / 2.0;
                c.line_to(middle, scale.y(last));
                c.line_to(middle, y);
                c.line_to(x, y);
            }
            Some(last) if s.line.stepped != Stepped::Gap || value == last => c.line_to(x, y),
            _ => c.move_to(x, y),
        }
        before = Some(value);
    }
    c.stroke();
    c.pen.width = 1.0;
}

fn histogram(c: &mut Canvas, v: &View, s: &Series, scale: &PriceScale, chosen: Option<Color>) {
    let w = (v.time.spacing * 0.6).floor().max(1.0);
    let base = scale.y(s.line.base.unwrap_or(0.0));
    for i in v.range(s.line.offset).filter(|i| is_there(&s.values, *i)) {
        let y = scale.y(s.values[i]);
        c.fill_with(chosen.unwrap_or_else(|| color_at(s, i)));
        c.rect(round(v.x(i, s.line.offset) - w / 2.0), y.min(base), w, (y - base).abs().max(1.0));
    }
}

fn dots(c: &mut Canvas, v: &View, s: &Series, scale: &PriceScale, style: Styled) {
    // A wider line draws a bigger dot, so a script can ring one dot with another.
    let r = if style.width >= 2.0 { style.width + 0.5 } else { (v.time.spacing * 0.2).clamp(1.2, 2.5) };
    let mut color = None;
    for i in v.range(s.line.offset).filter(|i| is_there(&s.values, *i)) {
        let own = style.color.unwrap_or_else(|| color_at(s, i));
        if color != Some(own) {
            if color.is_some() {
                c.fill();
            }
            color = Some(own);
            c.fill_with(own);
            c.begin();
        }
        let (x, y) = (v.x(i, s.line.offset), scale.y(s.values[i]));
        c.move_to(x + r, y);
        c.circle(x, y, r);
    }
    if color.is_some() {
        c.fill();
    }
}

/// Paths by a key, in the order they were begun.
struct Paths<K>(Vec<(K, Path)>);

impl<K: PartialEq> Paths<K> {
    fn get(&mut self, key: K) -> &mut Path {
        let k = self.0.iter().position(|(own, _)| *own == key).unwrap_or_else(|| {
            self.0.push((key, Path::default()));
            self.0.len() - 1
        });
        &mut self.0[k].1
    }
}

/// Calls `run` with every stretch of bars that `key` gives the same for. None is a gap.
fn each_run<K: PartialEq + Copy>(
    sight: RangeInclusive<usize>,
    key: impl Fn(usize) -> Option<K>,
    mut run: impl FnMut(K, usize, usize),
) {
    let (mut start, end) = (*sight.start(), *sight.end());
    let mut current = None;
    for i in sight {
        let own = if i < end { key(i) } else { None };
        if own != current {
            if let Some(current) = current {
                run(current, start, i);
            }
            (current, start) = (own, i);
        }
    }
}

fn area(c: &mut Canvas, v: &View, s: &Series, scale: &PriceScale, chosen: Option<Color>) {
    let base = scale.y(s.line.base.unwrap_or(0.0));
    let mut paths = Paths(Vec::new());
    let key = |i: usize| {
        let goes_on = is_there(&s.values, i) && is_there(&s.values, i + 1);
        goes_on.then(|| chosen.unwrap_or_else(|| color_at(s, i + 1)))
    };
    let x = |i| v.x(i, s.line.offset);
    each_run(v.range(s.line.offset), key, |color, start, end| {
        let path = paths.get(color);
        path.move_to(x(start), base);
        (start..=end).for_each(|i| path.line_to(x(i), scale.y(s.values[i])));
        path.line_to(x(end), base);
        path.close();
    });
    for (color, path) in &paths.0 {
        c.fill_with(*color);
        c.pen.alpha = if color.alpha() < 255 { 1.0 } else { 0.25 };
        c.fill_path(path);
    }
    c.pen.alpha = 1.0;
}

fn candles(c: &mut Canvas, v: &View, close: &Series, open: &Series, scale: &PriceScale) {
    let w = body_width(v.time);
    let offset = close.line.offset;
    for is_up in [true, false] {
        c.fill_with(if is_up { v.theme.up } else { v.theme.down });
        for i in v.range(offset).filter(|i| is_there(&close.values, *i) && is_there(&open.values, *i)) {
            let (o, k) = (open.values[i], close.values[i]);
            if (k >= o) == is_up {
                let (o, k) = (round(scale.y(o)), round(scale.y(k)));
                c.rect(round(v.x(i, offset)) - (w - 1.0) / 2.0, o.min(k), w, (k - o).abs().max(1.0));
            }
        }
    }
}

/// Adds what lies between two lines.
fn band(path: &mut Path, v: &View, a: &Series, b: &Series, (start, end): (usize, usize), scale: &PriceScale) {
    let x = |i| v.x(i, a.line.offset);
    path.move_to(x(start), scale.y(a.values[start]));
    (start + 1..=end).for_each(|i| path.line_to(x(i), scale.y(a.values[i])));
    (start..=end).rev().for_each(|i| path.line_to(x(i), scale.y(b.values[i])));
    path.close();
}

fn fill_between(c: &mut Canvas, v: &View, a: &Series, b: &Series, fill: &Fill, scale: &PriceScale) {
    let (mut above, mut below) = (Path::default(), Path::default());
    let is_below = |i: usize| fill.color_below.is_some() && a.values[i] < b.values[i];
    let key = |i| spans(&a.values, &b.values, i).then(|| is_below(i));
    each_run(v.range(a.line.offset), key, |is_below, start, end| {
        band(if is_below { &mut below } else { &mut above }, v, a, b, (start, end), scale);
    });
    c.fill_with(fill.color);
    c.fill_path(&above);
    if let Some(color) = fill.color_below {
        c.fill_with(color);
        c.fill_path(&below);
    }
}

fn colored_fill(c: &mut Canvas, v: &View, a: &Series, b: &Series, colors: &[Option<Color>], scale: &PriceScale) {
    let mut paths = Paths(Vec::new());
    let key = |i: usize| colors.get(i + 1).copied().flatten().filter(|_| spans(&a.values, &b.values, i));
    each_run(v.range(a.line.offset), key, |color, start, end| {
        band(paths.get(color), v, a, b, (start, end), scale);
    });
    for (color, path) in &paths.0 {
        c.fill_with(*color);
        c.fill_path(path);
    }
}

const GRADIENT_STEPS: usize = 16;

/// The colour part of the way from one to another.
fn between(from: Color, to: Color, share: f64) -> Color {
    let part = |shift: u32| {
        let of = |c: Color| f64::from((c.0 >> shift) as u8);
        (round(of(from) + (of(to) - of(from)) * share) as u32) << shift
    };
    Color(part(24) | part(16) | part(8) | part(0))
}

/// A gradient that follows two moving lines is drawn as steps between them, within the fill: one set of paths for each
/// pair of colours, whatever the number of bars.
fn gradient_fill(c: &mut Canvas, v: &View, [a, b, top, bottom]: [&Series; 4], scale: &PriceScale) {
    if top.colors.is_empty() || bottom.colors.is_empty() {
        return;
    }
    let mut shades: Vec<((Color, Color), Path, Vec<Path>)> = Vec::new();
    let color = |s: &Series, i: usize| s.colors.get(i + 1).copied().flatten();
    let key = |i: usize| {
        let goes_on = spans(&a.values, &b.values, i) && spans(&top.values, &bottom.values, i);
        color(top, i).zip(color(bottom, i)).filter(|_| goes_on)
    };
    let x = |i| v.x(i, a.line.offset);
    let beyond = c.height;
    // The first and last steps run on past their line, as a gradient holds its end colours.
    let edge = |i: usize, at: usize| {
        let (y0, y1) = (scale.y(top.values[i]), scale.y(bottom.values[i]));
        let way = if y1 < y0 { -beyond } else { beyond };
        let reach = match at {
            0 => -way,
            GRADIENT_STEPS => way,
            _ => 0.0,
        };
        y0 + (y1 - y0) * at as f64 / GRADIENT_STEPS as f64 + reach
    };
    each_run(v.range(a.line.offset), key, |colors, start, end| {
        let k = shades.iter().position(|s| s.0 == colors).unwrap_or_else(|| {
            shades.push((colors, Path::default(), vec![Path::default(); GRADIENT_STEPS]));
            shades.len() - 1
        });
        let (_, clip, steps) = &mut shades[k];
        band(clip, v, a, b, (start, end), scale);
        for (k, step) in steps.iter_mut().enumerate() {
            step.move_to(x(start), edge(start, k));
            (start + 1..=end).for_each(|i| step.line_to(x(i), edge(i, k)));
            (start..=end).rev().for_each(|i| step.line_to(x(i), edge(i, k + 1)));
        }
    });
    for ((from, to), clip, steps) in &shades {
        c.save();
        c.clip_path(clip);
        for (k, step) in steps.iter().enumerate() {
            c.fill_with(between(*from, *to, (k as f64 + 0.5) / GRADIENT_STEPS as f64));
            c.fill_path(step);
        }
        c.restore();
    }
}

/// Shades what lies between the levels, and the line's way past them.
fn zone(c: &mut Canvas, v: &View, own: &Instance, runner: &Runner, guides: &[Guide], scale: &PriceScale) {
    let Some(zone) = runner.def().band else {
        return;
    };
    let levels = || guides.iter().filter(|g| !g.middle).map(|g| g.value);
    let (low, high) = (levels().fold(f64::INFINITY, f64::min), levels().fold(f64::NEG_INFINITY, f64::max));
    if high <= low {
        return;
    }
    let (y_low, y_high) = (scale.y(low), scale.y(high));
    if !own.band.hidden {
        c.fill_with(own.band.color.map_or(zone.color, |color| color.faded(0.1)));
        c.rect(0.0, y_high, v.plot_w, y_low - y_high);
    }
    let Some(s) = runner.showing.series.first().filter(|_| zone.gradient && !own.gradient_hidden) else {
        return;
    };
    if styled(own, runner, 0).hidden {
        return;
    }
    let (min, max) = runner.def().range.unwrap_or((scale.min, scale.max));
    let (mut above, mut below) = (Path::default(), Path::default());
    let x = |i| v.x(i, s.line.offset);
    let key = |i| (is_there(&s.values, i) && is_there(&s.values, i + 1)).then_some(());
    each_run(v.range(s.line.offset), key, |(), start, end| {
        for (path, level) in [(&mut above, y_high), (&mut below, y_low)] {
            path.move_to(x(start), level);
            (start..=end).for_each(|i| path.line_to(x(i), scale.y(s.values[i])));
            path.line_to(x(end), level);
        }
    });
    let sides = [(above, y_high, scale.y(max), OVERBOUGHT), (below, y_low, scale.y(min), OVERSOLD)];
    for (path, level, extreme, color) in sides {
        if (extreme - level).abs() < 1.0 {
            continue;
        }
        c.save();
        c.clip_rect(0.0, level.min(extreme), v.plot_w, (extreme - level).abs());
        c.fill_with(Paint::Shade { from: (level, color.faded(0.0)), to: (extreme, color) });
        c.fill_path(&path);
        c.restore();
    }
}

fn rays(c: &mut Canvas, v: &View, rays: &[Ray], scale: &PriceScale, last: usize) {
    c.pen.dash = [6.0, 4.0];
    for r in rays.iter().filter(|r| r.index <= last) {
        c.pen.stroke = r.color;
        let y = crisp(scale.y(r.price));
        c.line(v.time.x(r.index as f64).max(0.0), y, v.plot_w, y);
    }
    c.pen.dash = [0.0; 2];
}

fn marks(c: &mut Canvas, v: &View, marks: &[Placed], scale: &PriceScale, sight: &RangeInclusive<usize>) {
    let size = (v.time.spacing * 0.45).clamp(3.0, 6.0);
    let shows_text = v.time.spacing >= 3.0;
    (c.pen.font, c.pen.align) = (FONT, Align::Center);
    for Placed { index, mark: m } in marks.iter().filter(|m| sight.contains(&m.index)) {
        let x = v.time.x(*index as f64);
        let way = if m.place == Place::Above { -1.0 } else { 1.0 };
        c.fill_with(m.color);
        c.begin();
        if m.dot {
            c.circle(x, scale.y(m.price), size * 0.6);
            c.fill();
            continue;
        }
        let tip = scale.y(m.price) + way * 6.0;
        if let Some(text) = m.text.as_ref().filter(|t| shows_text && !t.is_empty()) {
            let (w, h) = (c.width_of(text) + 10.0, 17.0);
            let top = if way > 0.0 { tip + 4.0 } else { tip - 4.0 - h };
            c.move_to(x, tip);
            c.line_to(x + 4.0, tip + way * 4.0);
            c.line_to(x - 4.0, tip + way * 4.0);
            c.close();
            c.round_rect(x - w / 2.0, top, w, h, 3.0);
            c.fill();
            c.fill_with(ink_on(m.color));
            c.pen.baseline = Baseline::Middle;
            c.write(text, x, top + h / 2.0 + 0.5);
            continue;
        }
        let far = tip + way * size * 1.6;
        let (point, base) = if m.away { (far, tip) } else { (tip, far) };
        c.move_to(x, point);
        c.line_to(x - size, base);
        c.line_to(x + size, base);
        c.close();
        c.fill();
    }
}

/// Where a profile is drawn: from its left edge, or up to its right one.
#[derive(Clone, Copy)]
pub struct ProfileSpan {
    pub left: f64,
    pub right: f64,
    pub width: f64,
    pub from_left: bool,
}

pub fn profile_rows(c: &mut Canvas, theme: &Theme, main: &PriceScale, p: &VolumeProfile, at: ProfileSpan) {
    let ProfileSpan { left, right, width, from_left } = at;
    let most = p.up.iter().zip(&p.down).map(|(up, down)| up + down).fold(0.0, f64::max);
    if most <= 0.0 {
        return;
    }
    for (r, (up, down)) in p.up.iter().zip(&p.down).enumerate() {
        let edge = |r: usize| main.y(p.low + r as f64 * p.step);
        let top = edge(r + 1);
        let height = edge(r) - top;
        let h = if height > 3.0 { height - 1.0 } else { height }.max(1.0);
        let strength = if (p.value.0..=p.value.1).contains(&r) { 0.45 } else { 0.2 };
        let (up_w, down_w) = (width * up / most, width * down / most);
        let x = if from_left { left } else { right - up_w - down_w };
        c.fill_with(theme.up.faded(strength));
        c.rect(x, top, up_w, h);
        c.fill_with(theme.down.faded(strength));
        c.rect(x + up_w, top, down_w, h);
    }
    let y = round(main.y(p.low + (p.most as f64 + 0.5) * p.step));
    (c.pen.stroke, c.pen.width) = (theme.alert, if from_left { 1.0 } else { 2.0 });
    c.line(left, y, right, y);
    c.pen.width = 1.0;
}

/// Whether it needs a pane of its own scale rather than the price's.
pub fn has_levels(def: &Def) -> bool {
    !def.levels.is_empty() || def.midline.is_some()
}
