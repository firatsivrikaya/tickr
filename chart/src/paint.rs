//! Lays the chart out and draws it, in two parts: all that moves with the bars, and what follows the pointer.

use crate::bars::{self, Plot};
use crate::candles::{self, Tint};
use crate::canvas::{Align, Baseline, Canvas, FONT, FONT_BOLD, FONT_SMALL, Font, MARK_FONT};
use crate::chart::{Chart, EventKind, Funding, Kept, News, Pane, ProfileKey, Spot, Stale, Tone, TradeLine};
use crate::drawing::{Drawing, Kind, Pointer, Tool};
use crate::format::{Step, format_duration, format_moment, step_precision};
use crate::hand::Drag;
use crate::layers::{self, FOOTPRINT_LEAST, Footprint, TPO_BLOCK};
use crate::look::{Dash, text_on};
use crate::moments::{Vwap, extended_runs, first_at, trade_bar};
use crate::price_bars::Style;
use crate::running::Active;
use crate::scales::{Mode, PriceScale, log_ticks, price_ticks};
use crate::shapes::WHITE;
use crate::sheet::{self, Curve, Ground, Hit, Sheet, State, Trend};
use crate::studies::{self, ProfileSpan, View, body_width, crisp, styled};
use crate::tags::{COUNTDOWN_HEIGHT, TAG_HEIGHT, Tag, spread};
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, MINUTE, Time};
use tickr_base::number::{format_price, price_precision, round};
use tickr_market::phase::Extended;
use tickr_study::color::Color;
use tickr_study::def::{PriceScale as Beside, Profile, Shape};
use tickr_study::profile::{VolumeProfile, volume_profile};
use tickr_study::runner::Series;

const NARROW: f64 = 600.0;
const SHORT: f64 = 500.0;
pub const TIME_AXIS: f64 = 28.0;
const FOLDED: f64 = 24.0;
const FOLDED_COMPACT: f64 = 32.0;
pub(crate) const LEAST_SUB: f64 = 40.0;
pub(crate) const LEAST_MAIN_SHARE: f64 = 0.25;
const LEGEND_ROW: f64 = 26.0;
const LEGEND_ROW_COMPACT: f64 = 34.0;
const MARGIN_OVER_VOLUME: f64 = 0.22;
const MARGIN: f64 = 0.1;
/// History is asked for when fewer bars than this are left of what is in sight.
const HISTORY_LEFT: f64 = 40.0;
const LEAST_SESSION_PROFILE: f64 = 24.0;
const MOST_KEPT: usize = 512;
/// How large the button at the crosshair is.
const PLUS: f64 = 18.0;
const SPLIT: Color = Color::rgb(0xe8833a);
const DIVIDEND: Color = Color::rgb(0x26b67f);
const EARNINGS: Color = Color::rgb(0x2f80ed);

/// How the prices beside a scale are written.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Written {
    Digits(usize),
    /// In percent from this price.
    Percent(f64, usize),
    Indexed(f64, usize),
    /// As many digits as each price needs.
    Own,
}

impl Written {
    fn text(self, price: f64) -> String {
        match self {
            Written::Digits(digits) => format_price(price, digits),
            Written::Percent(base, digits) => format_price((price / base - 1.0) * 100.0, digits) + "%",
            Written::Indexed(base, digits) => format_price(price / base * 100.0, digits),
            Written::Own => format_price(price, if price >= 1.0 { 0 } else { step_precision(price / 10.0) }),
        }
    }
}

#[derive(Clone, Debug)]
struct AxisTicks {
    scale: PriceScale,
    prices: Vec<f64>,
    written: Written,
}

/// How large the chart is and how it was laid out when it was last drawn.
#[derive(Clone, Debug)]
pub struct Paper {
    pub width: f64,
    pub height: f64,
    /// How many of the display's pixels go in one of the chart's.
    ratio: f64,
    pub axis_w: f64,
    pub left_w: f64,
    pub plot_w: f64,
    pub plot_h: f64,
    pub is_compact: bool,
    is_narrow: bool,
    /// The indicator whose scale is on the left.
    left: Option<usize>,
    /// How much height panes share.
    pub(crate) room: f64,
    time_ticks: Vec<(f64, String)>,
    price_ticks: Vec<AxisTicks>,
    left_ticks: Option<AxisTicks>,
    shows_countdown: bool,
    pub spots: Vec<Spot>,
    pub(crate) marks: Vec<crate::marks::Mark>,
    /// Whether the list of indicators is folded, which takes hidden panes with it.
    pub is_legend_folded: bool,
    pub(crate) told_view: Option<(f64, f64)>,
    pub(crate) told_crosshair: Option<f64>,
    told_selected: Vec<String>,
}

impl Default for Paper {
    fn default() -> Paper {
        Paper {
            width: 0.0,
            height: 0.0,
            ratio: 1.0,
            axis_w: 64.0,
            left_w: 0.0,
            plot_w: 0.0,
            plot_h: 0.0,
            is_compact: false,
            is_narrow: false,
            left: None,
            room: 0.0,
            time_ticks: Vec::new(),
            price_ticks: Vec::new(),
            left_ticks: None,
            shows_countdown: false,
            spots: Vec::new(),
            marks: Vec::new(),
            is_legend_folded: false,
            told_view: None,
            told_crosshair: None,
            told_selected: Vec::new(),
        }
    }
}

impl Paper {
    fn axis_font(&self) -> Font {
        if self.is_narrow { FONT_SMALL } else { FONT }
    }

    fn axis_pad(&self) -> f64 {
        if self.is_narrow { 6.0 } else { 8.0 }
    }
}

/// The dashes of the crosshair.
fn cross_dash(dash: Dash) -> [f64; 2] {
    match dash {
        Dash::Solid => [0.0; 2],
        Dash::Dashed => [4.0, 4.0],
        Dash::Dotted => [1.0, 3.0],
    }
}

fn last_finite(values: &[f64]) -> Option<f64> {
    values.iter().rev().copied().find(|v| v.is_finite())
}

/// Widens a range to take in a series between two bars.
fn take_in(s: &Series, from: usize, to: usize, range: &mut (f64, f64)) {
    let (offset, count) = (i64::from(s.line.offset), s.values.len() as i64);
    let start = (from as i64 - offset).clamp(0, count) as usize;
    let end = (to as i64 - offset + 1).clamp(start as i64, count) as usize;
    for v in s.values[start..end].iter().filter(|v| v.is_finite()) {
        *range = (range.0.min(*v), range.1.max(*v));
    }
}

const FAR_FROM_PRICE: f64 = 0.4;

/// The bar from which a line counts for the price's scale. Some scripts start an average at 0, so it climbs to the price
/// over its first bars, and fitting that climb would flatten the candles: such a line counts from the bar where it first
/// meets the price. None when it never does.
pub fn reaches_price(values: &[f64], offset: i32, bars: &[Bar]) -> Option<usize> {
    let offset = i64::from(offset);
    let Some(first) = values.iter().position(|v| v.is_finite()) else {
        return Some(0);
    };
    let at = |i: usize| (i as i64 + offset).clamp(0, bars.len() as i64 - 1) as usize;
    let (value, close) = (values[first], bars[at(first)].close);
    if (value - close).abs() <= FAR_FROM_PRICE * close.abs() {
        return Some(0);
    }
    let start = first.max((-offset).max(0) as usize);
    let meets = |i: &usize| {
        let bar = &bars[(*i as i64 + offset) as usize];
        if value < close { values[*i] >= bar.low } else { values[*i] <= bar.high }
    };
    let end = values.len().min((bars.len() as i64 - offset).max(0) as usize);
    (start..end).find(meets).map(|i| (i as i64 + offset) as usize)
}

impl Chart {
    pub fn paper(&self) -> &Paper {
        &self.paper
    }

    pub fn resize(&mut self, width: f64, height: f64, ratio: f64) {
        if (width, height, ratio) != (self.paper.width, self.paper.height, self.paper.ratio) {
            (self.paper.width, self.paper.height, self.paper.ratio) = (width, height, ratio);
            self.lay_out();
            self.spoil();
        }
    }

    /// How wide and high it is, and how many of the display's pixels go in one of its own.
    pub fn size(&self) -> (f64, f64, f64) {
        (self.paper.width, self.paper.height, self.paper.ratio)
    }

    pub fn fold_legend(&mut self, is_folded: bool) {
        self.paper.is_legend_folded = is_folded;
        self.spoil();
    }

    /// Draws what is stale. The first canvas has all that moves with the bars, the second goes over it.
    pub fn paint(&mut self, base: &mut Canvas, top: &mut Canvas) {
        let stale = std::mem::take(&mut self.stale);
        if stale == Stale::All {
            self.paint_base(base);
        }
        if stale != Stale::Nothing {
            self.paint_top(top);
            self.tell();
        }
    }

    /// Tells what changed since the last time the chart was drawn.
    fn tell(&mut self) {
        let selected = self.selected_drawings();
        if selected != self.paper.told_selected {
            self.paper.told_selected.clone_from(&selected);
            self.news.push(News::Selected(selected));
        }
        if self.bars.is_empty() || self.time.width == 0.0 {
            return;
        }
        let view = self.view();
        if self.paper.told_view != Some(view) {
            self.paper.told_view = Some(view);
            self.news.push(News::View(view.0, view.1));
        }
        let crosshair = self.pointed_time();
        if crosshair != self.paper.told_crosshair {
            self.paper.told_crosshair = crosshair;
            self.news.push(News::Crosshair(crosshair));
        }
    }

    /// The time of the bar the pointer is at.
    fn pointed_time(&self) -> Option<f64> {
        self.pointed().map(|(x, _)| self.time_at(round(self.time.index(x))))
    }

    /// Where the pointer is, while it is on the bars or a pane.
    pub(crate) fn pointed(&self) -> Option<(f64, f64)> {
        self.hand.hover.filter(|(x, y)| *x < self.paper.plot_w && *y < self.paper.plot_h)
    }

    /// The first and last bar in sight. Only for a chart that has bars.
    pub(crate) fn sight(&self) -> (usize, usize) {
        let last = self.bars.len() as i64 - 1;
        let (from, to) = self.time.visible(self.bars.len());
        let from = from.clamp(0, last);
        (from as usize, to.clamp(from, last) as usize)
    }

    fn lay_out(&mut self) {
        let paper = &mut self.paper;
        let is_narrow = paper.width < NARROW;
        paper.is_narrow = is_narrow;
        let font = paper.axis_font();
        let axis = |v: f64, precision: usize| {
            let text = format_price(v * if is_narrow { 1.1 } else { 1.5 }, precision);
            (self.measure.width(&text, font).max(44.0) + if is_narrow { 10.0 } else { 20.0 }).ceil()
        };
        let last = self.raw_last().map_or(1000.0, |c| c.close);
        let on_left = |k: &&usize| {
            let a = &self.studies.all[**k];
            a.runner.def().price_scale == Beside::Left && !a.own.hidden
        };
        let left = self.studies.overlays.iter().find(on_left).copied();
        let series = |k: usize| self.studies.all[k].runner.showing.series.first();
        let value = left.and_then(|k| Some((k, last_finite(&series(k)?.values)?)));
        let axis_w = axis(last, self.precision);
        let left_w = value.map_or(0.0, |(_, v)| axis(v, price_precision(v)));
        let paper = &mut self.paper;
        (paper.left, paper.left_w, paper.axis_w) = (value.map(|(k, _)| k), left_w, axis_w);
        paper.plot_w = (paper.width - left_w - axis_w).max(0.0);
        paper.plot_h = (paper.height - TIME_AXIS).max(0.0);
        if self.time.width != paper.plot_w {
            self.time.width = paper.plot_w;
            self.time.constrain(self.bars.len());
        }
        self.lay_out_panes();
    }

    fn lay_out_panes(&mut self) {
        let is_compact = self.paper.is_narrow || self.paper.height < SHORT;
        self.paper.is_compact = is_compact;
        let folded = match (self.paper.is_legend_folded, is_compact) {
            (true, _) => 0.0,
            (_, true) => FOLDED_COMPACT,
            _ => FOLDED,
        };
        let is_folded: Vec<bool> = self.studies.subs.iter().map(|s| self.studies.is_folded(s)).collect();
        let shown = is_folded.iter().filter(|f| !**f).count();
        let room = (self.paper.plot_h - (is_folded.len() - shown) as f64 * folded).max(0.0);
        self.paper.room = room;
        let (most, share) = if is_compact { (110.0, 0.13) } else { (160.0_f64, 0.2) };
        let usual = most.min((room * share).floor()).min((room * 0.5 / shown.max(1) as f64).floor());
        let height = |k: usize| {
            let own = &self.studies.owner(k).own;
            let size = self.pane_sizes.iter().find(|(uid, _)| *uid == own.uid).map(|s| s.1).or(own.size);
            size.map_or(usual, |size| round(size * room).max(LEAST_SUB))
        };
        let mut heights: Vec<f64> =
            is_folded.iter().enumerate().map(|(k, f)| if *f { folded } else { height(k) }).collect();
        let unfolded = || heights.iter().zip(&is_folded).filter(|(_, f)| !**f).map(|(h, _)| h);
        let fit = (room * (1.0 - LEAST_MAIN_SHARE) / unfolded().sum::<f64>().max(1.0)).min(1.0);
        let mut top = room;
        for (h, _) in heights.iter_mut().zip(&is_folded).filter(|(_, f)| !**f) {
            *h = (*h * fit).floor();
            top -= *h;
        }
        (self.main.top, self.main.height) = (0.0, top);
        for (s, height) in self.studies.subs.iter_mut().zip(heights) {
            (s.scale.top, s.scale.height) = (top, height);
            s.scale.clear_top = if is_compact { LEGEND_ROW_COMPACT } else { LEGEND_ROW };
            top += height;
        }
    }

    fn fit_scales(&mut self, from: usize, to: usize) {
        let has_volume = self.shows_volume && !self.shows_footprint();
        self.main.margin_bottom = if has_volume { MARGIN_OVER_VOLUME } else { MARGIN };
        if self.main.auto {
            let (low, high) = self.price_range(from, to);
            self.main.fit(low, high);
        }
        let shown = |a: &Active, start: usize, range: &mut (f64, f64)| {
            for (k, s) in a.runner.showing.series.iter().enumerate() {
                if !styled(&a.own, &a.runner, k).hidden {
                    take_in(s, from.max(start), to, range);
                }
            }
        };
        let nothing = (f64::INFINITY, f64::NEG_INFINITY);
        for k in &self.studies.overlays {
            let mut range = nothing;
            shown(&self.studies.all[*k], 0, &mut range);
            if let Some(scale) = &mut self.studies.all[*k].scale {
                (scale.top, scale.height) = (self.main.top, self.main.height);
                scale.fit(range.0, range.1);
            }
        }
        for s in self.studies.subs.iter_mut().filter(|s| s.scale.auto) {
            let fixed = self.studies.all[s.members[0]].runner.def().range;
            let mut range = fixed.unwrap_or(nothing);
            for (k, a) in s.members.iter().map(|k| &self.studies.all[*k]).enumerate() {
                if if k == 0 { fixed.is_some() } else { a.own.hidden } {
                    continue;
                }
                let is_columns =
                    |(k, s): (usize, &Series)| s.line.shape == Shape::Histogram && !styled(&a.own, &a.runner, k).hidden;
                if a.runner.showing.series.iter().enumerate().any(is_columns) {
                    range = (range.0.min(0.0), range.1.max(0.0));
                }
                shown(a, 0, &mut range);
            }
            s.scale.fit(range.0, range.1);
        }
    }

    /// The lowest and highest of all that shares the price's scale.
    fn price_range(&self, from: usize, to: usize) -> (f64, f64) {
        let mut range = (f64::INFINITY, f64::NEG_INFINITY);
        let is_close_only = self.style.is_close_only();
        for c in &self.shown_bars()[from..=to] {
            let (low, high) = if is_close_only { (c.close, c.close) } else { (c.low, c.high) };
            range = (range.0.min(low), range.1.max(high));
        }
        for own in self.comparisons.iter().filter(|c| !c.hidden) {
            let Some(base) = own.base(from) else {
                continue;
            };
            for v in own.closes[from..=to].iter().map(|v| self.main.base * v / base).filter(|v| v.is_finite()) {
                range = (range.0.min(v), range.1.max(v));
            }
        }
        if let Some(options) = &self.options {
            range = options.extend(range, self.time_at(self.time.right), &self.options_ground());
        }
        for a in self.studies.overlays.iter().map(|k| &self.studies.all[*k]) {
            if !a.runner.def().autoscale || a.scale.is_some() || a.own.hidden {
                continue;
            }
            for (k, s) in a.runner.showing.series.iter().enumerate() {
                if styled(&a.own, &a.runner, k).hidden {
                    continue;
                }
                if let Some(start) = a.reached(k, self.shown_bars()) {
                    take_in(s, from.max(start), to, &mut range);
                }
            }
        }
        range
    }

    fn raw_last(&self) -> Option<&Bar> {
        self.bars().last()
    }

    fn paint_base(&mut self, c: &mut Canvas) {
        let Paper { width, height, ratio, .. } = self.paper;
        c.clear(height * ratio);
        c.fill_with(self.theme.background);
        c.rect(0.0, 0.0, width, height);
        if width == 0.0 || height == 0.0 {
            return;
        }
        self.lay_out();
        let Paper { left_w, plot_w, plot_h, .. } = self.paper;
        c.move_by(left_w, 0.0);
        if self.bars.is_empty() {
            c.fill_with(self.theme.muted);
            (c.pen.font, c.pen.align) = (FONT_BOLD, Align::Center);
            c.write("Loading…", plot_w / 2.0, plot_h / 2.0);
            c.pen.align = Align::Left;
            return;
        }
        let (from, to) = self.sight();
        self.main.base = self.shown_bars()[from].close;
        self.align_comparisons();
        self.fit_scales(from, to);
        self.count_days();
        self.paper.marks = self.find_marks(from, to);

        self.draw_extended_hours(c, from, to);
        self.paper.time_ticks = self.time_ticks(from, to);
        c.pen.width = 1.0;
        if self.look.vertical_grid {
            c.pen.stroke = self.theme.vertical_grid;
            c.begin();
            for (x, _) in &self.paper.time_ticks {
                c.move_to(crisp(*x), 0.0);
                c.line_to(crisp(*x), plot_h);
            }
            c.stroke();
        }
        let ticks = self.main_ticks();
        self.draw_grid(c, &ticks);
        c.save();
        c.clip_rect(0.0, self.main.top, plot_w, self.main.height);
        self.draw_main(c, from, to);
        c.restore();

        let mut price_ticks = vec![ticks];
        for s in &self.studies.subs {
            let mut ticks = AxisTicks { scale: s.scale, prices: Vec::new(), written: Written::Digits(0) };
            if !self.studies.is_folded(s) {
                ticks = own_ticks(s.scale);
                self.draw_grid(c, &ticks);
                c.save();
                c.clip_rect(0.0, s.scale.top, plot_w, s.scale.height);
                for a in self.studies.members(s) {
                    self.draw_backgrounds(c, a, &s.scale, from, to);
                    self.draw_study(c, a, &s.scale);
                }
                c.restore();
            }
            price_ticks.push(ticks);
        }
        self.paper.price_ticks = price_ticks;
        self.paper.left_ticks = self.paper.left.and_then(|k| self.studies.all[k].scale).map(own_ticks);
        self.draw_borders(c);
        if self.time.index(0.0) < HISTORY_LEFT {
            self.news.push(News::NeedsHistory);
        }
    }

    fn draw_borders(&self, c: &mut Canvas) {
        let Paper { width, left_w, plot_w, plot_h, .. } = self.paper;
        c.pen.stroke = self.theme.border;
        c.begin();
        for s in &self.studies.subs {
            c.move_to(-left_w, crisp(s.scale.top));
            c.line_to(width, crisp(s.scale.top));
        }
        c.move_to(crisp(plot_w), 0.0);
        c.line_to(crisp(plot_w), plot_h);
        if left_w > 0.0 {
            c.move_to(-0.5, 0.0);
            c.line_to(-0.5, plot_h);
        }
        c.move_to(-left_w, crisp(plot_h));
        c.line_to(width, crisp(plot_h));
        c.stroke();
    }

    fn draw_grid(&self, c: &mut Canvas, ticks: &AxisTicks) {
        if !self.look.horizontal_grid {
            return;
        }
        c.pen.stroke = self.theme.horizontal_grid;
        c.begin();
        for p in &ticks.prices {
            let y = crisp(ticks.scale.y(*p));
            c.move_to(0.0, y);
            c.line_to(self.paper.plot_w, y);
        }
        c.stroke();
    }

    fn plot<'a>(&'a self, bars: &'a [Bar], from: usize, to: usize) -> Plot<'a> {
        Plot { theme: &self.theme, main: &self.main, time: &self.time, bars, from, to }
    }

    /// Draws all that is over the price.
    fn draw_main(&mut self, c: &mut Canvas, from: usize, to: usize) {
        let is_built = self.style.is_built();
        let plot_w = self.paper.plot_w;
        let overlays = || self.studies.overlays.iter().map(|k| &self.studies.all[*k]);
        let plot = self.plot(&self.bars, from, to);
        overlays().for_each(|a| self.draw_backgrounds(c, a, &self.main, from, to));
        if let Some(heat) = self.book_heat.as_ref().filter(|_| !is_built) {
            layers::book_heat(c, heat, &plot, plot_w);
        }
        if self.shows_volume && !self.shows_footprint() {
            candles::volume(c, &plot);
        }
        if let Some(options) = &self.options {
            options.draw(c, &self.sheet(), &self.options_ground());
        }
        self.draw_prices(c, from, to);
        self.draw_comparisons(c, from, to);
        overlays().for_each(|a| self.draw_study(c, a, a.scale.as_ref().unwrap_or(&self.main)));
        self.draw_marks(c);
        self.draw_price_lines(c);
        self.draw_alerts(c);
        self.draw_trades(c);
        let mut spots = Vec::new();
        if !is_built {
            self.draw_events(c, from, to, &mut spots);
            self.draw_trade_marks(c, from, to, &mut spots);
            self.draw_source_change(c, from, to, &mut spots);
            if let Some(all) = &self.liquidations {
                layers::liquidations(c, all, &plot);
            }
        }
        self.draw_drawings(c);
        self.paper.spots = spots;
    }

    fn draw_prices(&self, c: &mut Canvas, from: usize, to: usize) {
        let plot = self.plot(self.shown_bars(), from, to);
        let (style, ratio) = (self.style, self.paper.ratio);
        let body = body_width(&self.time);
        match style {
            Style::Kagi => bars::kagi(c, &plot, &self.kagi),
            Style::PointFigure if self.box_size() > 0.0 => bars::point_figure(c, &plot, self.box_size()),
            Style::HlcArea => bars::hlc_area(c, &plot),
            Style::HighLow => bars::high_low(c, &plot, body, |p| format_price(p, self.precision)),
            Style::Columns => bars::columns(c, &plot, body),
            Style::Hollow => candles::hollow(c, &plot, ratio, self.tint()),
            Style::Footprint => self.draw_footprint(c, &plot),
            Style::Tpo if self.setup.interval_ms >= DAY => {
                candles::candles(c, &plot, style, ratio, self.tint(), None);
                self.write_note(c, "TPO needs an intraday interval");
            }
            Style::Tpo => self.draw_tpo(c, from, to),
            style if style.is_close_line() => candles::close_line(c, &plot, style, self.paper.plot_w),
            _ => candles::candles(c, &plot, style, ratio, self.tint(), None),
        }
    }

    /// The colours an indicator gives the bars.
    fn tint(&self) -> Tint<'_> {
        let colors = |a: &'_ Active| -> Option<usize> { a.runner.def().bar_colors.filter(|_| !a.own.hidden) };
        self.studies.listed().rev().find_map(|a| {
            let s = a.runner.showing.series.get(colors(a)?)?;
            Some(s.colors.as_slice()).filter(|c| !c.is_empty())
        })
    }

    /// Writes a line in the lower left corner of the price's pane.
    fn write_note(&self, c: &mut Canvas, note: &str) {
        c.pen.font = FONT;
        c.fill_with(self.theme.muted);
        (c.pen.align, c.pen.baseline) = (Align::Left, Baseline::Bottom);
        c.write(note, 8.0, self.main.bottom() - 6.0);
    }

    pub(crate) fn shows_footprint(&self) -> bool {
        let is_there = self.footprint.as_ref().is_some_and(|f| f.step > 0.0);
        self.style == Style::Footprint && is_there && self.time.spacing >= FOOTPRINT_LEAST
    }

    fn draw_footprint(&self, c: &mut Canvas, plot: &Plot) {
        let shown = self.footprint.as_ref().filter(|_| self.shows_footprint());
        if let Some(own) = shown {
            layers::footprints(c, own, plot);
        }
        let tint = self.tint().filter(|_| shown.is_none());
        candles::candles(c, plot, self.style, self.paper.ratio, tint, shown);
        let note = match (shown, &self.footprint) {
            _ if !self.footprint_note.is_empty() => self.footprint_note.clone(),
            (Some(own), _) => self.footprint_reach(own, plot.from),
            (None, Some(_)) => "Zoom in to see the volume at each price".to_string(),
            (None, None) => String::new(),
        };
        self.write_note(c, &note);
    }

    /// Says how far back trades go when bars before that are in sight.
    fn footprint_reach(&self, own: &Footprint, from: usize) -> String {
        if self.bars[from].time > own.from || own.start == f64::NEG_INFINITY {
            return String::new();
        }
        let start = format_moment(own.start as Time, MINUTE, &self.clock);
        match (own.loading, own.start.is_finite()) {
            (true, true) => format!("Loading trades · back to {start}"),
            (true, false) => "Loading trades…".to_string(),
            _ => format!("Trades from {start} · earlier bars show candles"),
        }
    }

    fn draw_tpo(&self, c: &mut Canvas, from: usize, to: usize) {
        let interval = self.setup.interval_ms;
        let block = TPO_BLOCK.max(interval);
        let step = layers::tpo_row_size(&self.bars, to, 10_f64.powi(-(self.precision as i32)));
        let cell = self.time.spacing * block as f64 / interval as f64;
        for (start, end) in self.sessions_in(from, to) {
            let session = &self.bars[start..=end];
            let mut kept = self.kept.borrow_mut();
            make_room(&mut kept.tpo);
            let key = (ProfileKey::new(session, step, 0.0), block);
            let own = kept.tpo.entry(key).or_insert_with(|| layers::tpo_profile(session, step, block));
            if let Some(own) = own {
                let left = self.time.x(start as f64) - self.time.spacing / 2.0;
                layers::tpo(c, &self.theme, &self.main, own, step, left, cell);
            }
        }
    }

    /// Works out the trading day of every bar there is no day for yet.
    fn count_days(&self) {
        let days = &mut self.kept.borrow_mut().days;
        days.truncate(self.bars.len());
        let known = days.len();
        days.extend(self.bars[known..].iter().map(|c| self.setup.session(c.time)));
    }

    /// The first and last bar of the trading day a bar is of.
    fn session_of(&self, i: usize) -> (usize, usize) {
        let days = &self.kept.borrow().days;
        let is_same = |k: &usize| days[*k] == days[i];
        let before = (0..i).rev().take_while(is_same).last().unwrap_or(i);
        (before, (i + 1..days.len()).take_while(is_same).last().unwrap_or(i))
    }

    /// Every trading day with a bar in sight.
    fn sessions_in(&self, from: usize, to: usize) -> impl Iterator<Item = (usize, usize)> + '_ {
        let after = move |(_, end): &(usize, usize)| (*end < to).then(|| self.session_of(end + 1));
        std::iter::successors(Some(self.session_of(from)), after)
    }

    fn draw_backgrounds(&self, c: &mut Canvas, a: &Active, scale: &PriceScale, from: usize, to: usize) {
        if a.own.hidden {
            return;
        }
        let w = self.time.spacing;
        for k in &a.runner.def().backgrounds {
            let is_hidden = a.own.styles.get(*k).and_then(|s| s.hidden) == Some(true);
            let Some(s) = a.runner.showing.series.get(*k).filter(|_| !is_hidden) else {
                continue;
            };
            for (i, color) in s.colors.iter().enumerate().take(to + 1).skip(from) {
                if let Some(color) = color {
                    c.fill_with(*color);
                    c.rect(self.time.x(i as f64) - w / 2.0, scale.top, w, scale.height);
                }
            }
        }
    }

    fn draw_study(&self, c: &mut Canvas, a: &Active, scale: &PriceScale) {
        if a.own.hidden {
            return;
        }
        let plot_w = self.paper.plot_w;
        let share = a.runner.params().get("width").unwrap_or(0.0) / 100.0;
        match a.runner.def().profile {
            Profile::Sessions => self.draw_session_profiles(c, a, share),
            Profile::Visible => {
                if let Some(p) = self.visible_profile(a) {
                    let at = ProfileSpan { left: 0.0, right: plot_w, width: plot_w * share, from_left: false };
                    studies::profile_rows(c, &self.theme, &self.main, &p, at);
                }
            }
            Profile::No => {
                let view = View {
                    time: &self.time,
                    theme: &self.theme,
                    bars: &self.bars,
                    interval_ms: self.setup.interval_ms,
                    plot_w,
                    plot_h: self.paper.plot_h,
                    shift: 0.0,
                };
                studies::draw(c, &view, &a.own, &a.runner, scale);
            }
        }
    }

    /// The volume at each price of the bars in sight.
    pub(crate) fn visible_profile(&self, a: &Active) -> Option<VolumeProfile> {
        let (from, to) = self.sight();
        let (rows, area) = profile_params(a);
        let key = ProfileKey::new(&self.bars[from..=to], rows, area);
        let mut kept = self.kept.borrow_mut();
        if let Some((_, own)) = kept.visible.get(&a.own.uid).filter(|(own, _)| *own == key) {
            return own.clone();
        }
        let own = volume_profile(&self.bars[from..=to], rows as usize, area);
        kept.visible.insert(a.own.uid.clone(), (key, own.clone()));
        own
    }

    /// The volume at each price of the trading day that bar `i` is of.
    pub(crate) fn session_profile(&self, a: &Active, i: usize) -> Option<VolumeProfile> {
        if self.setup.interval_ms >= DAY {
            return None;
        }
        let (start, end) = self.session_of(i);
        self.profile_of(start, end, profile_params(a), |kept| &mut kept.sessions)
    }

    fn profile_of(
        &self,
        start: usize,
        end: usize,
        (rows, area): (f64, f64),
        of: impl Fn(&mut Kept) -> &mut std::collections::HashMap<ProfileKey, Option<VolumeProfile>>,
    ) -> Option<VolumeProfile> {
        let bars = &self.bars[start..=end];
        let mut kept = self.kept.borrow_mut();
        let all = of(&mut kept);
        make_room(all);
        let work_out = || volume_profile(bars, rows as usize, area);
        all.entry(ProfileKey::new(bars, rows, area)).or_insert_with(work_out).clone()
    }

    fn draw_session_profiles(&self, c: &mut Canvas, a: &Active, share: f64) {
        if self.setup.interval_ms >= DAY {
            return;
        }
        let half = self.time.spacing / 2.0;
        let (from, to) = self.sight();
        for (start, end) in self.sessions_in(from, to) {
            let (left, right) = (self.time.x(start as f64) - half, self.time.x(end as f64) + half);
            if right - left < LEAST_SESSION_PROFILE {
                continue;
            }
            if let Some(p) = self.session_profile(a, start) {
                let at = ProfileSpan { left, right, width: (right - left) * share, from_left: true };
                studies::profile_rows(c, &self.theme, &self.main, &p, at);
            }
        }
    }

    fn draw_comparisons(&self, c: &mut Canvas, from: usize, to: usize) {
        (c.pen.width, c.pen.round_joins) = (1.5, true);
        for own in self.comparisons.iter().filter(|own| !own.hidden) {
            let Some(base) = own.base(from) else {
                continue;
            };
            c.pen.stroke = own.color;
            c.begin();
            let sight = own.closes.iter().enumerate().take(to + 2).skip(from.saturating_sub(1));
            for (i, v) in sight.filter(|(_, v)| v.is_finite()) {
                c.line_to(self.time.x(i as f64), self.main.y(self.main.base * v / base));
            }
            c.stroke();
        }
        c.pen.width = 1.0;
    }

    fn level(&self, c: &mut Canvas, price: f64, color: Color) {
        c.pen.stroke = color;
        let y = crisp(self.main.y(price));
        c.line(0.0, y, self.paper.plot_w, y);
    }

    fn draw_price_lines(&self, c: &mut Canvas) {
        let Some(last) = self.raw_last() else {
            return;
        };
        c.pen.dash = [2.0, 3.0];
        if self.look.price_line {
            self.level(c, last.close, self.last_color(last));
        }
        if let Some(own) = self.extended {
            self.level(c, own.price, self.phase_color(own.phase));
        }
        c.pen.dash = [0.0; 2];
    }

    fn last_color(&self, last: &Bar) -> Color {
        if last.close >= last.open { self.theme.bar_up } else { self.theme.bar_down }
    }

    fn phase_color(&self, phase: Extended) -> Color {
        match phase {
            Extended::Pre => self.theme.pre_market,
            Extended::Post => self.theme.post_market,
            Extended::Overnight => self.theme.overnight,
        }
    }

    fn draw_alerts(&self, c: &mut Canvas) {
        for a in &self.alerts {
            let is_own = |id: &Option<String>| id.as_ref() == Some(&a.id);
            let is_marked = is_own(&self.hand.hovered_alert) || is_own(&self.hand.selected_alert);
            (c.pen.width, c.pen.dash) = (if is_marked { 2.0 } else { 1.0 }, [6.0, 4.0]);
            self.level(c, a.price, if a.is_active { self.theme.alert } else { self.theme.levels });
        }
        (c.pen.width, c.pen.dash) = (1.0, [0.0; 2]);
    }

    fn trade_color(&self, line: &TradeLine) -> Color {
        match line.tone {
            Tone::Holding => self.theme.holding,
            Tone::Up => self.theme.up,
            Tone::Down => self.theme.down,
            Tone::Order => self.theme.drawing,
        }
    }

    fn draw_trades(&self, c: &mut Canvas) {
        if self.trades.is_empty() {
            return;
        }
        let plot_w = self.paper.plot_w;
        (c.pen.font, c.pen.align, c.pen.baseline) = (FONT, Align::Left, Baseline::Middle);
        for (k, l) in self.trades.iter().enumerate() {
            let is_marked =
                l.id.is_some() && (l.id == self.hand.hovered_trade || self.hand.drag == Some(Drag::Trade(k)));
            let color = self.trade_color(l);
            (c.pen.width, c.pen.dash) = (if is_marked { 2.0 } else { 1.0 }, [4.0, 3.0]);
            self.level(c, l.price, if l.tone == Tone::Holding { self.theme.holding_line } else { color });
            c.pen.dash = [0.0; 2];
            let y = crisp(self.main.y(l.price));
            let w = c.width_of(&l.label) + 12.0;
            c.fill_with(color);
            c.begin();
            c.round_rect(plot_w - w - 70.0, round(y - 9.0), w, 18.0, 3.0);
            c.fill();
            c.fill_with(text_on(color));
            c.write(&l.label, plot_w - w - 64.0, crisp(y));
        }
        c.pen.width = 1.0;
    }

    fn draw_events(&self, c: &mut Canvas, from: usize, to: usize, spots: &mut Vec<Spot>) {
        if self.events.is_empty() {
            return;
        }
        (c.pen.font, c.pen.align, c.pen.baseline) = (MARK_FONT, Align::Center, Baseline::Middle);
        let (mut before, mut stack) = (None, 0.0);
        for e in &self.events {
            let i = (self.index_of(e.time as f64) + 1e-9).floor();
            if i < from as f64 || i > to as f64 {
                continue;
            }
            stack = if before == Some(i) { stack + 1.0 } else { 0.0 };
            before = Some(i);
            let (x, y) = (self.time.x(i), self.main.bottom() - 10.0 - stack * 16.0);
            let (letter, color) = match e.kind {
                EventKind::Earnings => ("E", EARNINGS),
                EventKind::Dividend => ("D", DIVIDEND),
                EventKind::Split => ("S", SPLIT),
            };
            badge(c, letter, x, y, color, WHITE);
            spots.push(Spot { x, y, lines: e.lines.clone() });
        }
    }

    fn draw_trade_marks(&self, c: &mut Canvas, from: usize, to: usize, spots: &mut Vec<Spot>) {
        if self.trade_marks.is_empty() {
            return;
        }
        (c.pen.font, c.pen.align, c.pen.baseline) = (MARK_FONT, Align::Center, Baseline::Middle);
        let mut before = None;
        // How many buys and sells are at one bar already.
        let mut stacked = [0.0; 2];
        for m in &self.trade_marks {
            let at = (self.index_of(m.time as f64) + 1e-9).floor() as i64;
            let i = trade_bar(&self.bars, at, m.time);
            if i < from as i64 || i > to as i64 {
                continue;
            }
            if before != Some(i) {
                (before, stacked) = (Some(i), [0.0; 2]);
            }
            let bar = &self.bars[i as usize];
            let (way, price, color, letter) =
                if m.is_buy { (1.0, bar.low, self.theme.up, "B") } else { (-1.0, bar.high, self.theme.down, "S") };
            let way = if self.main.is_flipped { -way } else { way };
            let stack = &mut stacked[usize::from(m.is_buy)];
            let (x, tip) = (self.time.x(i as f64), self.main.y(price) + way * (5.0 + 22.0 * *stack));
            *stack += 1.0;
            c.fill_with(color);
            c.begin();
            c.move_to(x, tip);
            c.line_to(x - 5.0, tip + way * 7.0);
            c.line_to(x + 5.0, tip + way * 7.0);
            c.fill();
            c.write(letter, x, tip + way * 13.0);
            spots.push(Spot { x, y: tip + way * 8.0, lines: m.lines.clone() });
        }
    }

    fn draw_source_change(&self, c: &mut Canvas, from: usize, to: usize, spots: &mut Vec<Spot>) {
        let Some(change) = &self.source_change else {
            return;
        };
        let i = (self.index_of(change.time as f64) - 1e-9).ceil();
        if i < from as f64 || i > to as f64 {
            return;
        }
        let (x, y) = (self.time.x(i) - self.time.spacing / 2.0, self.main.bottom() - 10.0);
        (c.pen.stroke, c.pen.dash) = (self.theme.muted, [3.0; 2]);
        c.line(x, self.main.top, x, self.main.bottom());
        c.pen.dash = [0.0; 2];
        (c.pen.font, c.pen.align, c.pen.baseline) = (MARK_FONT, Align::Center, Baseline::Middle);
        badge(c, "?", x, y, self.theme.muted, self.theme.background);
        spots.push(Spot { x, y, lines: change.lines.clone() });
    }

    pub(crate) fn sheet(&self) -> Sheet<'_> {
        Sheet {
            ground: self,
            measure: &*self.measure,
            theme: &self.theme,
            width: self.paper.plot_w,
            top: self.main.top,
            bottom: self.main.bottom(),
            last_time: self.bars.last().map(|c| c.time as f64),
            spacing: self.time.spacing,
        }
    }

    /// The drawings that show, from the lowest up.
    pub(crate) fn seen_drawings(&self) -> impl DoubleEndedIterator<Item = &Drawing> {
        self.drawings.iter().filter(|d| self.shows_drawings && !self.is_unseen(d))
    }

    fn draw_drawings(&self, c: &mut Canvas) {
        let sheet = self.sheet();
        for d in self.seen_drawings() {
            let state = if self.is_selected(&d.id) {
                State::Active
            } else if self.hand.hovered.as_ref().is_some_and(|(id, _)| *id == d.id) {
                State::Hovered
            } else {
                State::Normal
            };
            sheet::draw(c, &sheet, d, state);
        }
        if let Some(d) = &self.hand.passing {
            sheet::draw(c, &sheet, d, State::Normal);
        }
        if let Some(d) = &self.hand.draft {
            sheet::draw(c, &sheet, d, State::Active);
        }
        if self.shows_drawings {
            for (d, x, y) in self.bells_at(&sheet) {
                let is_active = self.bells.get(&d.id).is_some_and(|b| b.is_active);
                let color = if is_active { self.theme.alert } else { self.theme.muted };
                if y >= self.main.top && y <= self.main.bottom() {
                    sheet::draw_bell(c, x, y, color, self.theme.background);
                }
            }
        }
    }

    /// Where the bell of each drawing with an alert is.
    pub(crate) fn bells_at<'a>(&'a self, sheet: &'a Sheet) -> impl Iterator<Item = (&'a Drawing, f64, f64)> {
        let with_bell = |d: &'a Drawing| Some((d, self.bells.get(&d.id)?));
        self.seen_drawings().filter_map(with_bell).filter_map(|(d, bell)| {
            let (x, y) = sheet::bell_at(sheet, d)?;
            Some((d, x, bell.price.map_or(y, |price| self.main.y(price) - 12.0)))
        })
    }

    fn draw_extended_hours(&self, c: &mut Canvas, from: usize, to: usize) {
        let ms = self.setup.interval_ms;
        if self.sessions.is_empty() || ms >= DAY {
            return;
        }
        let half = self.time.spacing / 2.0;
        extended_runs(&self.bars, (from, to), ms, &self.sessions, |first, last, part| {
            let left = (self.time.x(first as f64) - half).max(0.0);
            c.fill_with(match part {
                Extended::Pre => self.theme.pre_market_back,
                Extended::Post => self.theme.post_market_back,
                Extended::Overnight => self.theme.overnight_back,
            });
            let right = (self.time.x(last as f64) + half).min(self.paper.plot_w);
            c.rect(left, 0.0, right - left, self.paper.plot_h);
        });
    }

    fn time_ticks(&self, from: usize, to: usize) -> Vec<(f64, String)> {
        let step = Step::choose(self.time.spacing, self.setup.interval_ms);
        let day = |t: Time| self.clock.wall(t).div_euclid(DAY);
        let before = from.checked_sub(1).map(|i| self.bars[i].time);
        let mut bucket = before.map(|t| step.bucket(t, &self.clock));
        let mut last_day = before.map(day);
        let mut last_x = f64::NEG_INFINITY;
        let mut out = Vec::new();
        for (i, c) in self.bars.iter().enumerate().take(to + 1).skip(from) {
            let own = Some(step.bucket(c.time, &self.clock));
            if std::mem::replace(&mut bucket, own) == own {
                continue;
            }
            let x = self.time.x(i as f64);
            if x - last_x >= 60.0 && x > 20.0 && x < self.paper.plot_w - 20.0 {
                let is_new_day = last_day.is_some_and(|last| last != day(c.time));
                out.push((x, step.label(c.time, &self.clock, is_new_day)));
                (last_day, last_x) = (Some(day(c.time)), x);
            }
        }
        out
    }

    fn main_ticks(&self) -> AxisTicks {
        let scale = self.main;
        let PriceScale { min, max, height, mode, base, .. } = scale;
        if matches!(mode, Mode::Percent | Mode::Indexed) {
            let (zero, written): (f64, fn(f64, usize) -> Written) =
                if mode == Mode::Percent { (100.0, Written::Percent) } else { (0.0, Written::Indexed) };
            let (step, ticks) = price_ticks(min / base * 100.0 - zero, max / base * 100.0 - zero, height);
            let prices = ticks.iter().map(|v| base * (v + zero) / 100.0).collect();
            return AxisTicks { scale, prices, written: written(base, step_precision(step)) };
        }
        if let Some(prices) = log_ticks(min, max, height).filter(|_| mode == Mode::Log) {
            return AxisTicks { scale, prices, written: Written::Own };
        }
        let mut ticks = own_ticks(scale);
        if scale.positive {
            ticks.prices.retain(|p| *p >= 0.0);
        }
        ticks
    }

    /// A price as it is written beside the scale.
    pub(crate) fn main_label(&self, price: f64) -> String {
        match self.main.mode {
            Mode::Percent => Written::Percent(self.main.base, 2).text(price),
            Mode::Indexed => Written::Indexed(self.main.base, 2).text(price),
            Mode::Linear | Mode::Log => format_price(price, self.precision),
        }
    }

    fn paint_top(&mut self, c: &mut Canvas) {
        let Paper { width, height, ratio, left_w, .. } = self.paper;
        c.clear(height * ratio);
        if width == 0.0 || height == 0.0 || self.bars.is_empty() {
            return;
        }
        c.move_by(left_w, 0.0);
        if let Some(i) = self.hand.key_index {
            let i = i.min(self.bars.len() - 1);
            self.hand.hover = Some((self.time.x(i as f64), self.main.y(self.shown_bars()[i].close)));
        }
        self.draw_axes(c);
        self.draw_pick_shade(c);
        self.draw_synced(c);
        if let Some(Drag::Zoom { from, to }) = self.hand.drag {
            c.fill_with(self.theme.drawing.faded(0.15));
            c.rect(from.min(to), 0.0, (to - from).abs(), self.paper.plot_h);
        }
        if let Some(Drag::Box { from, to }) = self.hand.drag {
            c.fill_with(self.theme.drawing.faded(0.15));
            c.rect(from.0.min(to.0), from.1.min(to.1), (to.0 - from.0).abs(), (to.1 - from.1).abs());
        }
        self.draw_crosshair(c);
    }

    fn draw_axes(&mut self, c: &mut Canvas) {
        let last = self.raw_last().copied();
        let left = last.and_then(|last| self.countdown(&last));
        for (k, ticks) in self.paper.price_ticks.iter().enumerate() {
            self.write_prices(c, ticks, k == 0, false);
        }
        if let Some(ticks) = &self.paper.left_ticks {
            self.write_prices(c, ticks, false, true);
        }
        c.fill_with(self.theme.text);
        (c.pen.font, c.pen.align, c.pen.baseline) = (FONT, Align::Center, Baseline::Middle);
        let tag = self.crosshair_tag(c);
        for (x, text) in &self.paper.time_ticks {
            if tag.as_ref().is_none_or(|(at, _, w)| (x - at).abs() >= w / 2.0 + 24.0) {
                c.write(text, *x, self.paper.plot_h + TIME_AXIS / 2.0);
            }
        }
        self.paper.shows_countdown = left.is_some();
        self.draw_tags(c, last.as_ref(), left);
    }

    /// Writes prices beside a scale, but not where a tag goes.
    fn write_prices(&self, c: &mut Canvas, ticks: &AxisTicks, is_main: bool, is_left: bool) {
        let paper = &self.paper;
        let mut taken: Vec<(f64, f64)> = Vec::new();
        let mut take = |y: f64, below: f64| taken.push((y - 14.0, y + 14.0 + below));
        if let Some(last) = self.raw_last().filter(|_| is_main) {
            take(self.main.y(last.close), if paper.shows_countdown { COUNTDOWN_HEIGHT } else { 0.0 });
        }
        if let Some(own) = self.extended.filter(|_| is_main) {
            take(self.main.y(own.price), 0.0);
        }
        if let Some((_, y)) = self.pointed() {
            take(y, 0.0);
        }
        c.fill_with(self.theme.text);
        (c.pen.font, c.pen.baseline) = (paper.axis_font(), Baseline::Middle);
        c.pen.align = if is_left { Align::Right } else { Align::Left };
        let x = if is_left { -paper.axis_pad() } else { paper.plot_w + paper.axis_pad() };
        for p in &ticks.prices {
            let y = ticks.scale.y(*p);
            let is_inside = y >= ticks.scale.top + 8.0 && y <= ticks.scale.bottom() - 8.0;
            if is_inside && !taken.iter().any(|(low, high)| y > *low && y < *high) {
                c.write(&ticks.written.text(*p), x, y);
            }
        }
    }

    /// How long until the last bar closes.
    fn countdown(&self, last: &Bar) -> Option<String> {
        let end = self.bar_close.as_ref().filter(|_| !self.style.is_built())?(last.time)?;
        let left = end - self.now;
        if left <= 0 || left > end - last.time {
            return None;
        }
        let s = (left + 999) / 1000;
        let (d, h, m, s) = (s / 86_400, s / 3600 % 24, s / 60 % 60, s % 60);
        Some(match (d, h) {
            (0, 0) => format!("{m:02}:{s:02}"),
            (0, _) => format!("{h:02}:{m:02}:{s:02}"),
            _ => format!("{d}d {h}h"),
        })
    }

    /// Whether there is something counting down in sight, which has to be drawn again every second.
    pub fn is_counting(&self) -> bool {
        self.paper.shows_countdown
    }

    pub fn tick(&mut self, now: Time) {
        self.now = now;
        if self.is_counting() {
            self.spoil_top();
        }
    }

    fn draw_tags(&self, c: &mut Canvas, last: Option<&Bar>, left: Option<String>) {
        let theme = &self.theme;
        let mut tags: Vec<Tag> = Vec::new();
        let mut put = |price: f64, back: Color, sub: Option<String>, side: Option<String>| {
            let y = self.main.y(price);
            let is_seen = y >= self.main.top && y <= self.main.bottom();
            if is_seen {
                tags.push(Tag { text: self.main_label(price), y, back, sub, side });
            }
            is_seen
        };
        for d in self.seen_drawings() {
            match d.kind {
                Kind::VLine => self.time_tag(c, d.points[0].0, d.color(theme)),
                Kind::HLine | Kind::HRay => {
                    put(d.points[0].1, d.color(theme), None, None);
                }
                _ => {}
            }
        }
        for a in &self.alerts {
            put(a.price, if a.is_active { theme.alert } else { theme.label_back }, None, None);
        }
        for l in &self.trades {
            put(l.price, self.trade_color(l), None, None);
        }
        for (price, color) in self.options.iter().flat_map(|o| o.tags(&self.options_ground())) {
            put(price, color, None, None);
        }
        for m in &self.paper.marks {
            put(m.price, theme.border, None, Some(m.name.to_string()));
        }
        let symbol = Some(self.symbol_label.clone()).filter(|s| self.look.symbol_label && !s.is_empty());
        let is_seen = last.is_some_and(|last| put(last.close, self.last_color(last), left, symbol));
        if let Some(own) = self.extended {
            let name = match own.phase {
                Extended::Pre => "Pre",
                Extended::Post => "Post",
                Extended::Overnight => "Overnight",
            };
            let side = format!("{name}{}", if own.is_delayed { " · 15m" } else { "" });
            let is_extended_seen = put(own.price, self.phase_color(own.phase), None, Some(side));
            let pinned = is_seen.then(|| tags.len() - 1 - usize::from(is_extended_seen));
            spread(&mut tags, pinned, self.main.top, self.main.bottom());
        } else {
            let pinned = is_seen.then(|| tags.len() - 1);
            spread(&mut tags, pinned, self.main.top, self.main.bottom());
        }
        for t in &tags {
            self.axis_tag(c, &t.text, t.y, t.back, text_on(t.back), t.sub.as_deref());
            if let Some(side) = &t.side {
                self.side_tag(c, side, t.y, t.back);
            }
        }
    }

    fn axis_tag(&self, c: &mut Canvas, text: &str, y: f64, back: Color, color: Color, sub: Option<&str>) {
        let Paper { plot_w, axis_w, .. } = self.paper;
        let x = plot_w + self.paper.axis_pad();
        let top = round(y - TAG_HEIGHT / 2.0);
        c.fill_with(back);
        let below = if sub.is_some() { COUNTDOWN_HEIGHT } else { 0.0 };
        c.rect(plot_w + 1.0, top, axis_w - 1.0, TAG_HEIGHT + below);
        c.fill_with(color);
        (c.pen.font, c.pen.align, c.pen.baseline) = (self.paper.axis_font(), Align::Left, Baseline::Middle);
        c.write(text, x, top + TAG_HEIGHT / 2.0 + 0.5);
        if let Some(sub) = sub {
            c.write(sub, x, top + TAG_HEIGHT + COUNTDOWN_HEIGHT / 2.0 - 1.5);
        }
    }

    fn side_tag(&self, c: &mut Canvas, text: &str, y: f64, color: Color) {
        let plot_w = self.paper.plot_w;
        c.pen.font = FONT;
        let w = c.width_of(text) + 10.0;
        c.fill_with(color);
        c.begin();
        c.round_rect(plot_w - w - 4.0, round(y - 8.0), w, 16.0, 3.0);
        c.fill();
        c.fill_with(text_on(color));
        (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Middle);
        c.write(text, plot_w - 4.0 - w / 2.0, crisp(y));
    }

    /// Writes a moment under the time it is at.
    fn time_tag(&self, c: &mut Canvas, time: f64, back: Color) {
        let x = self.time_x(time);
        if x < 0.0 || x > self.paper.plot_w {
            return;
        }
        let text = format_moment(time as Time, self.setup.interval_ms, &self.clock);
        c.pen.font = FONT;
        let w = c.width_of(&text) + 16.0;
        self.bottom_tag(c, &text, x, w, back, text_on(back));
    }

    fn bottom_tag(&self, c: &mut Canvas, text: &str, x: f64, w: f64, back: Color, color: Color) {
        let Paper { plot_w, plot_h, .. } = self.paper;
        let left = (x - w / 2.0).min(plot_w - w).max(0.0);
        c.fill_with(back);
        c.rect(left, plot_h + 1.0, w, TIME_AXIS - 1.0);
        c.fill_with(color);
        (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Middle);
        c.write(text, left + w / 2.0, plot_h + TIME_AXIS / 2.0);
    }

    /// Dims what comes after the bar that is about to be picked.
    fn draw_pick_shade(&self, c: &mut Canvas) {
        if let Some((x, _)) = self.pointed().filter(|_| self.hand.is_picking) {
            let x = self.time.x(round(self.time.index(x))) + self.time.spacing / 2.0;
            c.fill_with(self.theme.background.faded(0.65));
            c.rect(x, 0.0, self.paper.plot_w - x, self.paper.plot_h);
        }
    }

    fn draw_synced(&self, c: &mut Canvas) {
        let Some(time) = self.synced.filter(|_| self.hand.hover.is_none()) else {
            return;
        };
        let x = crisp(self.time.x(round(self.index_of(time))));
        if x >= 0.0 && x <= self.paper.plot_w {
            (c.pen.stroke, c.pen.dash) = (self.theme.crosshair, cross_dash(self.look.crosshair));
            c.line(x, 0.0, x, self.paper.plot_h);
            c.pen.dash = [0.0; 2];
        }
    }

    /// Where the crosshair's time is written: its middle, the time, and how wide it is.
    fn crosshair_tag(&self, c: &mut Canvas) -> Option<(f64, String, f64)> {
        let (x, _) = self.pointed().filter(|_| !self.hand.is_moving_drawing())?;
        let i = round(self.time.index(x));
        let text = format_moment(self.time_at(i) as Time, self.setup.interval_ms, &self.clock);
        c.pen.font = FONT;
        let w = c.width_of(&text) + 16.0;
        Some((self.time.x(i), text, w))
    }

    fn draw_crosshair(&self, c: &mut Canvas) {
        let Some((px, py)) = self.pointed().filter(|_| !self.hand.is_moving_drawing()) else {
            return;
        };
        let theme = &self.theme;
        let Paper { plot_w, plot_h, left_w, .. } = self.paper;
        let x = crisp(self.time.x(round(self.time.index(px))));
        let mut disc = |color: Color, r: f64| {
            c.fill_with(color);
            c.begin();
            c.circle(px, py, r);
            c.fill();
        };
        match self.hand.pointer {
            Pointer::Dot if self.hand.tool.is_pointer() => disc(theme.text, 3.0),
            Pointer::Demo if self.hand.tool.is_pointer() => {
                let is_pressed = self.hand.drag.is_some();
                let (strength, r) = if is_pressed { (0.35, 22.0) } else { (0.2, 16.0) };
                disc(theme.drawing.faded(strength), r);
            }
            Pointer::Arrow if self.hand.tool.is_pointer() => {}
            _ => {
                (c.pen.stroke, c.pen.dash) = (theme.crosshair, cross_dash(self.look.crosshair));
                c.begin();
                c.move_to(x, 0.0);
                c.line_to(x, plot_h);
                c.move_to(0.0, crisp(py));
                c.line_to(plot_w, crisp(py));
                c.stroke();
                c.pen.dash = [0.0; 2];
            }
        }
        let pane = self.pane_at(py);
        let price = self.scale(pane).price(py);
        let is_folded = matches!(pane, Pane::Sub(k) if self.studies.is_folded(&self.studies.subs[k]));
        if !is_folded {
            let text = match pane {
                Pane::Main => self.main_label(price),
                Pane::Sub(_) => format_price(price, self.pane_precision(pane)),
            };
            self.axis_tag(c, &text, py, theme.label_back, theme.label_text, None);
        }
        if pane == Pane::Main && self.shows_plus() {
            self.draw_plus(c, py, self.is_on_plus(px, py));
        }
        if let Some(left) = self.paper.left_ticks.as_ref().filter(|_| pane == Pane::Main) {
            let text = format_price(left.scale.price(py), price_precision(left.scale.max.abs()));
            let top = round(py - TAG_HEIGHT / 2.0);
            c.fill_with(theme.label_back);
            c.rect(-left_w, top, left_w - 1.0, TAG_HEIGHT);
            c.fill_with(theme.label_text);
            (c.pen.font, c.pen.align, c.pen.baseline) = (self.paper.axis_font(), Align::Right, Baseline::Middle);
            c.write(&text, -self.paper.axis_pad(), top + TAG_HEIGHT / 2.0 + 0.5);
        }
        if let Some((_, text, w)) = self.crosshair_tag(c) {
            self.bottom_tag(c, &text, x, w, theme.label_back, theme.label_text);
        }
    }

    /// Whether there is a button at the crosshair to do something at its price.
    fn shows_plus(&self) -> bool {
        let hand = &self.hand;
        let is_free = hand.drag.is_none() && !hand.is_picking && hand.key_index.is_none() && hand.tool.is_pointer();
        self.look.plus_button && is_free && !hand.is_finger && !self.bars.is_empty()
    }

    pub(crate) fn is_on_plus(&self, x: f64, y: f64) -> bool {
        let Paper { plot_w, plot_h, .. } = self.paper;
        let is_there = x >= plot_w - PLUS - 1.0 && x < plot_w && y < plot_h;
        is_there && self.pane_at(y) == Pane::Main && self.shows_plus()
    }

    fn draw_plus(&self, c: &mut Canvas, y: f64, is_pointed: bool) {
        let (left, top) = (self.paper.plot_w - PLUS - 1.0, round(y - PLUS / 2.0));
        c.fill_with(self.theme.label_back);
        c.begin();
        c.round_rect(left, top, PLUS, PLUS, 3.0);
        c.fill();
        c.fill_with(self.theme.label_text);
        let (x, y, arm) = (left + PLUS / 2.0, top + PLUS / 2.0, if is_pointed { 5.0 } else { 4.0 });
        c.rect(x - arm, y - 0.5, arm * 2.0, 1.0);
        c.rect(x - 0.5, y - arm, 1.0, arm * 2.0);
    }

    pub(crate) fn scale(&self, pane: Pane) -> &PriceScale {
        match pane {
            Pane::Main => &self.main,
            Pane::Sub(k) => &self.studies.subs[k].scale,
        }
    }

    pub(crate) fn scale_mut(&mut self, pane: Pane) -> &mut PriceScale {
        match pane {
            Pane::Main => &mut self.main,
            Pane::Sub(k) => &mut self.studies.subs[k].scale,
        }
    }

    /// How many digits prices of a pane are written with.
    pub(crate) fn pane_precision(&self, pane: Pane) -> usize {
        match pane {
            Pane::Main => self.precision,
            Pane::Sub(_) => price_precision(self.scale(pane).min.abs().max(self.scale(pane).max.abs())),
        }
    }

    pub(crate) fn pane_at(&self, y: f64) -> Pane {
        let last = self.studies.subs.iter().rposition(|s| y >= s.scale.top);
        last.map_or(Pane::Main, Pane::Sub)
    }

    /// What there is to say of funding: its rate, and how long until it is paid.
    pub(crate) fn funding_left(&self) -> Option<(f64, Option<String>)> {
        let Funding { rate, next } = self.funding.filter(|f| f.rate.is_finite())?;
        Some((rate, (next > self.now).then(|| format_duration(next - self.now))))
    }

    /// Whether a drawing can be put on or taken hold of here.
    pub(crate) fn is_on_prices(&self, x: f64, y: f64) -> bool {
        x < self.paper.plot_w && y < self.main.bottom()
    }

    pub(crate) fn is_erasing(&self) -> bool {
        self.hand.tool == Tool::Eraser
    }
}

fn profile_params(a: &Active) -> (f64, f64) {
    (a.runner.params().n("rows"), a.runner.params().n("valueArea"))
}

/// Starts over once there are too many things kept.
fn make_room<K, V>(kept: &mut std::collections::HashMap<K, V>) {
    if kept.len() > MOST_KEPT {
        kept.clear();
    }
}

fn own_ticks(scale: PriceScale) -> AxisTicks {
    let (step, prices) = price_ticks(scale.min, scale.max, scale.height);
    AxisTicks { scale, prices, written: Written::Digits(step_precision(step)) }
}

fn badge(c: &mut Canvas, letter: &str, x: f64, y: f64, back: Color, color: Color) {
    c.fill_with(back);
    c.begin();
    c.circle(x, y, 7.0);
    c.fill();
    c.fill_with(color);
    c.write(letter, x, y + 0.5);
}

impl Ground for Chart {
    fn x(&self, time: f64) -> f64 {
        self.time_x(time)
    }

    fn y(&self, price: f64) -> f64 {
        self.main.y(price)
    }

    fn price(&self, price: f64) -> String {
        format_price(price, self.precision)
    }

    fn ticks(&self, change: f64) -> String {
        format_price(round(change * 10_f64.powi(self.precision as i32)), 0)
    }

    fn span(&self, from: f64, to: f64) -> String {
        let bars = round(self.index_of(to) - self.index_of(from));
        format!("{bars} bars, {}", format_duration((to - from).abs() as Time))
    }

    fn outcome(&self, kind: Kind, points: &[(f64, f64)]) -> Option<(Hit, f64)> {
        let (start, end) = (points[0].0, points[1].0);
        let (target, stop) = (points[1].1, points[2].1);
        let is_long = kind == Kind::Long;
        let held = self.bars[first_at(&self.bars, start)..].iter().take_while(|c| c.time as f64 <= end);
        held.into_iter().find_map(|c| {
            let is_stopped = if is_long { c.low <= stop } else { c.high >= stop };
            let is_won = if is_long { c.high >= target } else { c.low <= target };
            let hit = if is_stopped { Some(Hit::Stop) } else { is_won.then_some(Hit::Target) };
            hit.map(|hit| (hit, c.time as f64))
        })
    }

    fn vwap(&self, time: f64) -> Option<Curve> {
        let start = first_at(&self.bars, time);
        if start >= self.bars.len() {
            return None;
        }
        let vwaps = &mut self.kept.borrow_mut().vwaps;
        if vwaps.len() > self.drawings.len() + 8 {
            vwaps.clear();
        }
        let own = vwaps.entry(time.to_bits()).or_insert_with(|| Vwap::new(start));
        if !own.is_of(&self.bars, start) {
            *own = Vwap::new(start);
        }
        own.update(&self.bars);
        let at = |i: usize| (self.time.x(i as f64), self.main.y(own.at(i)));
        let (from, to) = self.sight();
        Some(Curve { start: at(start), points: (from.max(start)..=to).map(at).collect() })
    }

    fn profile(&self, from: f64, to: f64) -> Option<VolumeProfile> {
        let (from, to) = self.between(from, to)?;
        self.profile_of(from, to, (24.0, 70.0), |kept| &mut kept.ranges)
    }

    fn regression(&self, from: f64, to: f64) -> Option<Trend> {
        let (from, to) = self.between(from, to).filter(|(from, to)| to > from)?;
        let closes = || self.bars[from..=to].iter().enumerate().map(|(i, c)| (i as f64, c.close));
        let n = (to - from + 1) as f64;
        let sum = |of: fn((f64, f64)) -> f64| closes().map(of).fold(0.0, |a, b| a + b);
        let (sx, sy) = (sum(|(x, _)| x), sum(|(_, y)| y));
        let slope = (n * sum(|(x, y)| x * y) - sx * sy) / (n * sum(|(x, _)| x * x) - sx * sx);
        let base = (sy - slope * sx) / n;
        let squares = closes().map(|(x, y)| (y - (base + slope * x)).powi(2)).fold(0.0, |a, b| a + b);
        Some(Trend {
            from: (self.bars[from].time as f64, base),
            to: (self.bars[to].time as f64, base + slope * (n - 1.0)),
            deviation: (squares / n).sqrt(),
        })
    }

    fn has_picture(&self, source: &str) -> bool {
        self.pictures.iter().any(|p| p == source)
    }
}
