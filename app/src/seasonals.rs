//! A symbol's years laid over each other, and how its months went.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::prompt::of_hue;
use crate::seasonal_stats::{MONTHS_FROM, Span, Stats, Year, average, closest, stats, years_of};
use crate::widgets::{View, button, dialog, note, tabs, title};
use std::collections::HashSet;
use std::rc::Rc;
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::color::Color;
use tickr_base::date::{DAY, Date};
use tickr_base::interval::{Interval, Unit};
use tickr_base::number::{fixed, round};
use tickr_base::zone::{Zone, format_time};
use tickr_feed::{Ask, Feed};
use tickr_market::indices::index_info;
use tickr_market::symbol::ticker_of;
use tickr_marks::{Align, Baseline, Canvas, Font};
use tickr_ui::{Cursor, Drag, DragPhase, Palette, Rect, column, drawing, row, scroll, spans, text};

const ROUND: usize = 3000;
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const COLORS: [u32; 8] = [0x2962ff, 0xff9800, 0x089981, 0xf23645, 0x9c6ade, 0x00bcd4, 0xe91e63, 0x8bc34a];
/// Which years of the four an American president serves these are.
const CYCLES: [(&str, Option<i64>, &str); 3] = [
    ("All years", None, ""),
    ("Election", Some(0), "US presidential election year"),
    ("Midterm", Some(2), "US midterm election year"),
];
const LAST: [usize; 4] = [0, 5, 10, 20];
pub const CHART: &str = "seasonals:chart";
const LEFT: f64 = 44.0;
const RIGHT: f64 = 12.0;
const TOP: f64 = 12.0;
const BOTTOM: f64 = 24.0;

pub struct Seasonals {
    symbol: String,
    all: Vec<Year>,
    /// Those that are shown or can be, oldest first.
    years: Rc<Vec<Year>>,
    cycle: usize,
    last: usize,
    hidden: HashSet<i64>,
    has_average: bool,
    average: Rc<Vec<f64>>,
    months: Vec<Option<Stats>>,
    closest: Option<(i64, f64)>,
    span: Option<Span>,
    dragged_from: Option<i64>,
    /// The day the pointer is on.
    at: Option<i64>,
    is_loading: bool,
    problem: Option<String>,
}

fn is_in_cycle(year: i64, cycle: usize) -> bool {
    CYCLES[cycle].1.is_none_or(|phase| year % 4 == phase)
}

/// The years of a cycle and the one that isn't over.
fn years_in(years: &[Year], cycle: usize, last: usize) -> Vec<Year> {
    let count = years.len();
    let own = years.iter().enumerate().filter(|(k, y)| k + 1 == count || is_in_cycle(y.year, cycle));
    let own: Vec<Year> = own.map(|(_, y)| y.clone()).collect();
    let skipped = if last == 0 { 0 } else { own.len().saturating_sub(last + 1) };
    own[skipped..].to_vec()
}

/// One of many colors, all told apart.
pub fn color_of(from_newest: usize) -> Color {
    let hue = (from_newest as f64 * 137.5) % 360.0;
    COLORS.get(from_newest).map_or_else(|| of_hue(hue, 0.538, 0.7525), |c| Color::rgb(*c))
}

fn percent(v: f64) -> String {
    format!("{}{}%", if v >= 0.0 { "+" } else { "" }, fixed(v * 100.0, 1))
}

fn day_words(day: i64) -> String {
    let first = Date { year: 2001, month: 1, day: 1 }.start();
    format_time(first + day * DAY, "MMM d", &Zone::Fixed(0))
}

impl Seasonals {
    fn is_shown(&self, year: &Year) -> bool {
        !self.hidden.contains(&year.year)
    }

    fn choose(&mut self) {
        self.years = Rc::new(years_in(&self.all, self.cycle, self.last));
        self.measure();
    }

    fn measure(&mut self) {
        let shown: Vec<&Year> = self.years.iter().filter(|y| self.is_shown(y)).collect();
        let latest = self.years.last();
        let past: Vec<&Year> = shown.iter().copied().filter(|y| latest.is_none_or(|l| l.year != y.year)).collect();
        let month = |k: usize| stats(shown.iter().copied(), Span { from: MONTHS_FROM[k], until: MONTHS_FROM[k + 1] });
        let months = (0..12).map(month).collect();
        let (mean, near) = (average(&past), latest.and_then(|latest| closest(&past, latest)));
        (self.average, self.closest, self.months) = (Rc::new(mean), near, months);
    }

    fn drag(&mut self, d: Drag) {
        let day = |x: f64| (round((x - LEFT) / (d.area.w - LEFT - RIGHT) * 365.0) as i64).clamp(0, 364);
        match d.phase {
            DragPhase::Start => (self.dragged_from, self.span) = (Some(day(d.x)), None),
            DragPhase::Move => {
                let to = day(d.x);
                self.at = Some(to);
                if let Some(from) = self.dragged_from.filter(|from| *from != to) {
                    self.span = Some(Span { from: from.min(to), until: from.max(to) + 1 });
                }
            }
            _ => self.dragged_from = None,
        }
    }

    fn chart(&self, p: &Palette) -> View {
        let (years, mean, hidden) = (self.years.clone(), self.average.clone(), self.hidden.clone());
        let (span, at, has_average, p) = (self.span, self.at, self.has_average, *p);
        let draw = move |c: &mut Canvas, area: Rect, _: Option<(f64, f64)>| {
            let shown = || years.iter().enumerate().filter(|(_, y)| !hidden.contains(&y.year));
            let values = || shown().flat_map(|(_, y)| y.points.iter().map(|p| p.1));
            let (low, high) = (values().fold(0.0, f64::min), values().fold(0.0, f64::max));
            let reach = if high > low { high - low } else { 1.0 };
            let (width, height) = (area.w - LEFT - RIGHT, area.h - TOP - BOTTOM);
            let x = |day: i64| area.x + LEFT + day as f64 / 365.0 * width;
            let y = |v: f64| area.y + TOP + (high - v) / reach * height;
            let (top, bottom) = (area.y + TOP, area.bottom() - BOTTOM);
            c.save();
            c.pen.font = Font::new(11.0);
            if let Some(span) = span {
                c.fill_with(p.hover);
                c.rect(x(span.from), top, x(span.until) - x(span.from), height);
            }
            let step = match reach {
                r if r > 2.0 => 0.5,
                r if r > 0.8 => 0.2,
                r if r > 0.3 => 0.1,
                _ => 0.05,
            };
            (c.pen.align, c.pen.baseline) = (Align::Right, Baseline::Middle);
            c.fill_with(p.muted);
            for k in ((low / step).ceil() as i64)..=(((high + 1e-9) / step).floor() as i64) {
                let v = k as f64 * step;
                (c.pen.stroke, c.pen.width) = (if k == 0 { p.muted } else { p.border }, 1.0);
                c.pen.dash = if k == 0 { [3.0, 3.0] } else { [0.0; 2] };
                c.line(area.x + LEFT, y(v).round() + 0.5, area.right() - RIGHT, y(v).round() + 0.5);
                c.write(&format!("{}%", round(v * 100.0)), area.x + LEFT - 6.0, y(v));
            }
            c.pen.dash = [0.0; 2];
            (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Alphabetic);
            let every = if width / 12.0 < 30.0 { 2 } else { 1 };
            for (k, name) in MONTHS.iter().enumerate().step_by(every) {
                c.write(name, x(MONTHS_FROM[k] + 15), area.bottom() - 6.0);
            }
            let trace = |c: &mut Canvas, points: &mut dyn Iterator<Item = (i64, f64)>| {
                c.begin();
                for (k, (day, v)) in points.enumerate() {
                    if k == 0 { c.move_to(x(day), y(v)) } else { c.line_to(x(day), y(v)) }
                }
                c.stroke();
            };
            let faint = if shown().count() > 12 { 0.45 } else { 0.75 };
            c.pen.round_joins = true;
            for (k, own) in shown() {
                let newest = years.len() - 1 - k;
                let (width, alpha) = if newest == 0 { (2.5, 1.0) } else { (1.2, faint) };
                (c.pen.stroke, c.pen.width) = (color_of(newest).faded(alpha), width);
                trace(c, &mut own.points.iter().copied());
            }
            if has_average {
                (c.pen.stroke, c.pen.width, c.pen.dash) = (p.text, 2.0, [6.0, 4.0]);
                trace(c, &mut mean.iter().enumerate().map(|(day, v)| (day as i64, *v)));
                c.pen.dash = [0.0; 2];
            }
            if let Some(day) = at {
                (c.pen.stroke, c.pen.width) = (p.muted, 1.0);
                c.line(x(day), top, x(day), bottom);
            }
            c.restore();
        };
        drawing(draw)
            .id(CHART)
            .cursor(Cursor::Cross)
            .hover(|at| {
                Some(act(move |app| {
                    let width = app.spots.get(CHART).map_or(1.0, |a| a.w);
                    app.with(|d: &mut Seasonals, _| {
                        let day = at.map(|(x, _)| round((x - LEFT) / (width - LEFT - RIGHT) * 365.0) as i64);
                        d.at = day.filter(|day| (0..=365).contains(day));
                    });
                }))
            })
            .drag(|d| Some(on(move |own: &mut Seasonals, _| own.drag(d))))
    }

    fn legend(&self, p: &Palette) -> View {
        let day = self.at;
        let value = |v: Option<f64>| {
            let words = v.map_or("—".to_string(), percent);
            text(words).color(v.map_or(p.text, |v| p.change(v)))
        };
        let swatch = |color: Color| row().width(10.0).height(10.0).back(color);
        let line = |is_on: bool| {
            let own = row().height(22.0).pad_xy(6.0, 0.0).gap(6.0).round(4.0).hover_back(p.hover);
            if is_on { own } else { own.alpha(0.4) }
        };
        let mean = self.average.get(day.unwrap_or(364).clamp(0, 364) as usize).map(|v| {
            let own = line(self.has_average).child(swatch(p.text)).child(text("Average")).child(row().grow());
            let own = own.child(value(Some(*v))).hint("Show or hide the average of the full years shown");
            own.press(on(|d: &mut Seasonals, _| d.has_average = !d.has_average))
        });
        let latest = self.years.last().map_or(0, |y| y.year);
        let tag = |words: &'static str, color: Color| {
            row().pad_xy(4.0, 0.0).round(4.0).ring(color).child(text(words).size(11.0).color(color))
        };
        let year = |(k, y): (usize, &Year)| {
            let own = y.year;
            let phase = CYCLES.iter().enumerate().find(|(_, c)| c.1 == Some(own % 4));
            let phase = phase.filter(|(k, _)| *k != self.cycle).map(|(_, c)| tag(c.0, p.muted).hint(c.2));
            let like = self.closest.filter(|(year, _)| *year == own).map(|(_, r)| {
                let hint =
                    format!("Moved most like {latest} over its last 60 trading days (correlation {})", fixed(r, 2));
                tag("Closest", p.text).hint(hint)
            });
            let v = match day {
                Some(day) => y.known_at(day),
                None => y.points.last().map(|p| p.1),
            };
            line(self.is_shown(y))
                .child(swatch(color_of(self.years.len() - 1 - k)))
                .child(text(own.to_string()))
                .maybe(phase)
                .maybe(like)
                .child(row().grow())
                .child(value(v))
                .hint(format!("Show or hide {own}"))
                .press(on(move |d: &mut Seasonals, _| {
                    if !d.hidden.remove(&own) {
                        d.hidden.insert(own);
                    }
                    d.measure();
                }))
        };
        let rows = column().gap(2.0).maybe(mean).children(self.years.iter().enumerate().rev().map(year));
        scroll("seasonals:years", rows.size(12.0).figures()).width(208.0)
    }

    fn told(&self, p: &Palette) -> View {
        let Some(span) = self.span else {
            return note(p, "Drag across the chart, or pick a month, to see how often that period rose.");
        };
        let word = |words: String| tickr_ui::Span::new(words);
        let change = |v: f64| word(percent(v)).bold().color(p.change(v));
        let name = word(format!("{} to {} ", day_words(span.from), day_words(span.until - 1))).bold();
        let shown = self.years.iter().filter(|y| self.is_shown(y));
        let all = match stats(shown, span) {
            None => vec![name, word("No year here covers it.".to_string())],
            Some(s) => {
                let share = round(s.up as f64 / s.count as f64 * 100.0);
                vec![
                    name,
                    word(format!("Rose in {} of {} years ({share}%). Average ", s.up, s.count)),
                    change(s.average),
                    word(", best ".to_string()),
                    change(s.best.1),
                    word(format!(" in {}, worst ", s.best.0)),
                    change(s.worst.1),
                    word(format!(" in {}.", s.worst.0)),
                ]
            }
        };
        spans(all).flows().line_height(18.0).figures()
    }

    fn month_buttons(&self, p: &Palette) -> View {
        let month = |(k, s): (usize, &Option<Stats>)| {
            let span = Span { from: MONTHS_FROM[k], until: MONTHS_FROM[k + 1] };
            let is_on = self.span == Some(span);
            let average = s.as_ref().map_or("—".to_string(), |s| percent(s.average));
            let color = s.as_ref().map_or(p.text, |s| p.change(s.average));
            let below = s.as_ref().map_or("no data".to_string(), |s| format!("{} of {} up", s.up, s.count));
            let own =
                column().grow().gap(2.0).pad_xy(2.0, 6.0).round(4.0).size(11.0).color(p.muted).hover_back(p.hover);
            own.ring(if is_on { p.text } else { p.border })
                .when(is_on, |n| n.back(p.hover))
                .child(text(MONTHS[k]).to_middle())
                .child(text(average).size(12.0).bold().color(color).to_middle())
                .child(text(below).to_middle())
                .press(on(move |d: &mut Seasonals, _| d.span = if is_on { None } else { Some(span) }))
        };
        let all: Vec<View> = self.months.iter().enumerate().map(month).collect();
        row().gap(4.0).figures().children(all)
    }

    fn status(&self) -> String {
        if let Some(problem) = &self.problem {
            let is_part = !self.years.is_empty();
            return if is_part { format!("Older years didn’t load: {problem}") } else { problem.clone() };
        }
        let Some(latest) = self.years.last() else {
            let words = if self.is_loading { "Loading daily history…" } else { "No daily history for this symbol." };
            return words.to_string();
        };
        let peers = self.years.iter().filter(|y| is_in_cycle(y.year, self.cycle)).count();
        let which = if self.cycle == 0 {
            format!("{peers} years")
        } else {
            let own = CYCLES[self.cycle].0.to_lowercase();
            let is_peer = is_in_cycle(latest.year, self.cycle);
            let rest = if is_peer { String::new() } else { format!(" and {} so far", latest.year) };
            format!("{peers} {own} years{rest}")
        };
        let end = if self.is_loading { ", loading older ones…" } else { "." };
        format!("Each year’s change from the previous year’s last close, {which}{end}")
    }
}

impl Dialog for Seasonals {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let width = (app.size.0 - 32.0).min(980.0);
        let name =
            index_info(&self.symbol).map_or_else(|| ticker_of(&self.symbol).to_string(), |i| i.alias.to_string());
        let cycles = tabs(p, &CYCLES.map(|c| c.0), self.cycle, |app, k| {
            app.with(|d: &mut Seasonals, _| {
                d.cycle = k;
                d.choose();
            });
        });
        let last = LAST.iter().position(|n| *n == self.last).unwrap_or(0);
        let last = tabs(p, &["Full history", "Last 5", "Last 10", "Last 20"], last, |app, k| {
            app.with(|d: &mut Seasonals, _| {
                d.last = LAST[k];
                d.choose();
            });
        });
        let body = (!self.years.is_empty()).then(|| {
            let height = (width - 32.0 - 220.0) * 360.0 / 760.0;
            let chart = self.chart(p).height(height).grow();
            column()
                .gap(8.0)
                .child(
                    row()
                        .gap(12.0)
                        .height(height)
                        .across(tickr_ui::Across::Start)
                        .child(chart)
                        .child(self.legend(p).height(height)),
                )
                .child(column().least_height(36.0).child(self.told(p)))
                .child(self.month_buttons(p))
        });
        let close = button(p, "Close", act(App::close_dialog)).ring(p.border);
        let foot = row().gap(8.0).child(column().grow().shrink().child(note(p, self.status()))).child(close);
        dialog(p, width)
            .pad(16.0)
            .gap(8.0)
            .child(title(format!("{name} seasonals")))
            .child(row().child(cycles).child(row().grow()).child(last))
            .maybe(body)
            .child(foot)
    }

    fn top(&self) -> Option<f64> {
        Some(32.0)
    }

    fn closed(&mut self, app: &mut App) {
        app.hidden_years.insert(self.symbol.clone(), std::mem::take(&mut self.hidden));
    }
}

impl App {
    pub fn open_seasonals(&mut self, id: u64) {
        let Some(symbol) = self.pane(id).map(|p| p.settings.symbol.clone()) else { return };
        self.open(Seasonals {
            hidden: self.hidden_years.get(&symbol).cloned().unwrap_or_default(),
            symbol: symbol.clone(),
            all: Vec::new(),
            years: Rc::default(),
            cycle: 0,
            last: 0,
            has_average: true,
            average: Rc::default(),
            months: Vec::new(),
            closest: None,
            span: None,
            dragged_from: None,
            at: None,
            is_loading: true,
            problem: None,
        });
        self.load_years(symbol, Arc::default());
    }

    /// Goes back through a symbol's days a round at a time, showing the years as they come.
    fn load_years(&mut self, symbol: String, held: Arc<Vec<Bar>>) {
        let (markets, asked, known) = (self.markets.clone(), symbol.clone(), held.clone());
        let find = move || {
            let end = known.first().map(|b| b.time - 1);
            let older = markets.bars(&asked, Interval::new(1, Unit::Day), &Ask { end, ..Ask::latest(ROUND) })?;
            let has_more = older.len() >= ROUND;
            let first = known.first().map_or(i64::MAX, |b| b.time);
            let all: Vec<Bar> = older.into_iter().filter(|b| b.time < first).chain(known.iter().copied()).collect();
            Ok((years_of(&all), Arc::new(all), has_more))
        };
        self.mail.ask(find, move |app, found: Result<_, tickr_feed::FeedError>| {
            let is_open = app.with(|d: &mut Seasonals, _| {
                if d.symbol != symbol {
                    return None;
                }
                match found {
                    Err(e) => (d.is_loading, d.problem) = (false, Some(e.message)),
                    Ok((years, bars, has_more)) => {
                        (d.all, d.is_loading) = (years, has_more);
                        d.choose();
                        return has_more.then_some(bars);
                    }
                }
                None
            });
            if let Some(bars) = is_open.flatten() {
                app.load_years(symbol, bars);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cycle_keeps_its_years_and_the_one_that_isnt_over() {
        let all: Vec<Year> = (1987..2027).map(|year| Year { year, ..Year::default() }).collect();
        let of = |cycle, last| years_in(&all, cycle, last).iter().map(|y| y.year).collect::<Vec<i64>>();
        assert_eq!(of(0, 0).len(), 40);
        assert_eq!(of(1, 0), [1988, 1992, 1996, 2000, 2004, 2008, 2012, 2016, 2020, 2024, 2026]);
        assert_eq!(of(2, 3), [2014, 2018, 2022, 2026]);
        assert_eq!(day_words(59), "Mar 1");
    }
}
