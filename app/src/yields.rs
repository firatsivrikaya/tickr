//! What the US Treasury pays by how long it borrows for, today and on other days.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::calendar::{DateField, date_field, date_words, today};
use crate::widgets::{View, button, check, dialog, icons, note, select, small_icon, title};
use std::collections::{HashMap, HashSet};
use std::time::Instant;
use tickr_base::color::Color;
use tickr_base::date::Date;
use tickr_base::json::Json;
use tickr_base::number::fixed;
use tickr_client::company::day_text;
use tickr_marks::{Align, Baseline, Canvas, Font};
use tickr_shared::spans::months_before;
use tickr_ui::{Palette, Rect, column, drawing, row, text};

const TENORS: [(&str, f64); 14] = [
    ("1M", 1.0 / 12.0),
    ("1.5M", 0.125),
    ("2M", 1.0 / 6.0),
    ("3M", 0.25),
    ("4M", 1.0 / 3.0),
    ("6M", 0.5),
    ("1Y", 1.0),
    ("2Y", 2.0),
    ("3Y", 3.0),
    ("5Y", 5.0),
    ("7Y", 7.0),
    ("10Y", 10.0),
    ("20Y", 20.0),
    ("30Y", 30.0),
];
const FIRST_DAY: Date = Date { year: 1990, month: 1, day: 2 };
const COLORS: [u32; 12] = [
    0x2962ff, 0xff9800, 0x089981, 0xf23645, 0x9c6ade, 0x00bcd4, 0xe91e63, 0x8bc34a, 0x795548, 0x607d8b, 0xffc107,
    0x3f51b5,
];
const AGO: [(i64, &str); 8] = [
    (1, "1 month ago"),
    (3, "3 months ago"),
    (6, "6 months ago"),
    (12, "1 year ago"),
    (24, "2 years ago"),
    (60, "5 years ago"),
    (120, "10 years ago"),
    (240, "20 years ago"),
];
const KEEPS_SECONDS: u64 = 3600;
const LEFT: f64 = 48.0;
const RIGHT: f64 = 20.0;
const TOP: f64 = 16.0;
const BOTTOM: f64 = 28.0;

#[derive(Clone, Debug, PartialEq)]
struct Curve {
    /// The day it was published for, which may be before the one asked for.
    day: Date,
    yields: Vec<Option<f64>>,
}

#[derive(Clone, Debug, PartialEq)]
struct Shown {
    on: Date,
    label: &'static str,
    color: Color,
}

/// Kept while the app runs, so that the curves are there when it is opened again.
#[derive(Default)]
pub struct YieldsHeld {
    /// None for a day there is nothing for.
    curves: HashMap<Date, Option<Curve>>,
    shown: Vec<Shown>,
    read: Option<Instant>,
}

pub struct Yields {
    today: Date,
    is_scaled: bool,
    at: Option<usize>,
    day: DateField,
    said: Option<String>,
}

fn read_curve(v: &Json) -> Option<(Date, Curve)> {
    let day = |key: &str| Date::parse(v.get(key).text()?);
    Some((day("on")?, Curve { day: day("day")?, yields: v.get("yields").list().iter().map(Json::number).collect() }))
}

/// Where a maturity is between the shortest and the longest: evenly, or by the root of how long it is.
fn place_of(k: usize, is_scaled: bool) -> f64 {
    if !is_scaled {
        return k as f64 / (TENORS.len() - 1) as f64;
    }
    let root = |k: usize| TENORS[k].1.sqrt();
    (root(k) - root(0)) / (root(TENORS.len() - 1) - root(0))
}

fn ticks(low: f64, high: f64) -> Vec<f64> {
    let step = [0.05, 0.1, 0.25, 0.5, 1.0, 2.0].into_iter().find(|s| (high - low) / s <= 7.0).unwrap_or(5.0);
    let first = (low / step).floor() as i64;
    let last = ((high / step).ceil() as i64).max(first + 1);
    (first..=last).map(|k| k as f64 * step).collect()
}

fn chart(p: &Palette, curves: Vec<(Color, bool, Curve)>, at: Option<usize>, is_scaled: bool) -> View {
    let p = *p;
    let draw = move |c: &mut Canvas, area: Rect, _: Option<(f64, f64)>| {
        let values = || curves.iter().flat_map(|(_, _, own)| own.yields.iter().flatten().copied());
        let (low, high) = (values().fold(f64::INFINITY, f64::min), values().fold(f64::NEG_INFINITY, f64::max));
        if low > high {
            return;
        }
        let ticks = ticks(low, high);
        let (low, high) = (ticks[0], ticks[ticks.len() - 1]);
        let (top, bottom) = (area.y + TOP, area.bottom() - BOTTOM);
        let x = |k: usize| area.x + LEFT + place_of(k, is_scaled) * (area.w - LEFT - RIGHT);
        let y = |v: f64| top + (high - v) / (high - low) * (bottom - top);
        c.save();
        c.pen.font = Font::new(11.0);
        c.fill_with(p.muted);
        (c.pen.stroke, c.pen.width) = (p.border, 1.0);
        (c.pen.align, c.pen.baseline) = (Align::Right, Baseline::Middle);
        for v in &ticks {
            c.line(area.x + LEFT, y(*v).round() + 0.5, area.right() - RIGHT, y(*v).round() + 0.5);
            c.write(&format!("{}%", fixed(*v, 2)), area.x + LEFT - 6.0, y(*v));
        }
        (c.pen.align, c.pen.baseline) = (Align::Center, Baseline::Alphabetic);
        let mut edge = f64::INFINITY;
        for (k, (name, _)) in TENORS.iter().enumerate().rev() {
            if edge - x(k) >= 30.0 {
                c.write(name, x(k), area.bottom() - 8.0);
                edge = x(k);
            }
        }
        if let Some(k) = at {
            (c.pen.stroke, c.pen.dash) = (p.muted, [3.0, 3.0]);
            c.line(x(k), top, x(k), bottom);
            c.pen.dash = [0.0; 2];
        }
        c.pen.round_joins = true;
        for (color, is_latest, own) in curves.iter().rev() {
            let points: Vec<(f64, f64)> =
                own.yields.iter().enumerate().filter_map(|(k, v)| Some((x(k), y((*v)?)))).collect();
            (c.pen.stroke, c.pen.width) = (*color, if *is_latest { 2.5 } else { 1.5 });
            c.begin();
            for (k, (x, y)) in points.iter().enumerate() {
                if k == 0 { c.move_to(*x, *y) } else { c.line_to(*x, *y) }
            }
            c.stroke();
            c.fill_with(*color);
            for (x, y) in points {
                c.begin();
                c.circle(x, y, 3.0);
                c.fill();
            }
        }
        c.restore();
    };
    drawing(draw)
}

impl Yields {
    /// The curves that are here, in the order they were asked for.
    fn drawn(&self, app: &App) -> Vec<(Shown, Curve)> {
        let held = &app.yields;
        held.shown.iter().filter_map(|s| Some((s.clone(), held.curves.get(&s.on)?.clone()?))).collect()
    }

    fn add(&mut self, app: &mut App, day: Date, label: &'static str) {
        let shown = &mut app.yields.shown;
        if shown.iter().any(|s| s.on == day) {
            return;
        }
        let Some(color) = COLORS.map(Color::rgb).into_iter().find(|c| shown.iter().all(|s| s.color != *c)) else {
            self.said = Some("Remove a curve to add another.".to_string());
            return;
        };
        shown.push(Shown { on: day, label, color });
        self.said = None;
        self.load(app);
    }

    fn add_day(&mut self, app: &mut App) {
        match self.day.date() {
            Some(day) if day >= FIRST_DAY && day <= self.today => self.add(app, day, ""),
            Some(_) => self.said = Some(format!("Curves go from {} to today.", day_text(FIRST_DAY))),
            None => self.said = Some("Pick a day first.".to_string()),
        }
    }

    fn load(&mut self, app: &mut App) {
        let held = &app.yields;
        let missing: Vec<Date> = held.shown.iter().map(|s| s.on).filter(|d| !held.curves.contains_key(d)).collect();
        if missing.is_empty() {
            return;
        }
        self.said = Some("Loading…".to_string());
        let days = missing.iter().map(|d| date_words(*d)).collect::<Vec<String>>().join(",");
        let (server, latest) = (app.markets.server.clone(), self.today);
        let find = move || server.json(&format!("/api/yields?on={days}"));
        app.mail.ask(find, move |app, found| {
            let said = match found {
                Ok(all) => {
                    let found: HashMap<Date, Curve> = all.list().iter().filter_map(read_curve).collect();
                    app.yields.read = Some(Instant::now());
                    app.yields.curves.extend(missing.iter().map(|d| (*d, found.get(d).cloned())));
                    None
                }
                Err(e) => {
                    let known: HashSet<Date> = app.yields.curves.keys().copied().collect();
                    app.yields.shown.retain(|s| s.on == latest || known.contains(&s.on));
                    Some(e.message)
                }
            };
            app.with(|own: &mut Yields, _| own.said = said);
        });
    }

    fn table(&self, p: &Palette, drawn: &[(Shown, Curve)]) -> View {
        let line = |name: View, cells: Vec<String>| {
            let cell = |(k, words): (usize, String)| {
                let own = row().grow().height(24.0).pads(0.0, 6.0, 0.0, 0.0);
                own.when(self.at == Some(k), |n| n.back(p.active)).child(text(words).to_right().grow())
            };
            row().child(name.width(130.0)).children(cells.into_iter().enumerate().map(cell))
        };
        let head = line(row().child(text("Day")), TENORS.map(|t| t.0.to_string()).to_vec()).color(p.muted).bold();
        let rows = drawn.iter().map(|(s, own)| {
            let cells = own.yields.iter().map(|v| v.map_or("—".to_string(), |v| fixed(v, 2))).collect();
            let name = row().gap(8.0).child(swatch(s.color)).child(text(day_text(own.day)).bold());
            line(name, cells)
        });
        column().pads(6.0, 0.0, 0.0, 0.0).line_above(p.border).size(12.0).figures().child(head).children(rows)
    }
}

fn swatch(color: Color) -> View {
    row().width(10.0).height(10.0).round(2.0).back(color)
}

impl Dialog for Yields {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let width = (app.size.0 - 32.0).min(980.0);
        let drawn = self.drawn(app);
        let ago = AGO.iter().map(|(months, name)| (*months, name.to_string()));
        let ago = [(0, "Compare with…".to_string())].into_iter().chain(ago).collect();
        let ago = select(p, "yields:ago", ago, &0, |app, months: i64| {
            app.with(|own: &mut Yields, app| {
                if let Some((_, label)) = AGO.iter().find(|a| a.0 == months) {
                    own.add(app, months_before(own.today, months), label);
                }
            });
        });
        let day = date_field(p, "yields:day", &self.day, false, 28.0, |app, change| {
            app.with(|own: &mut Yields, _| change(&mut own.day));
        });
        let add = button(p, "Add", on(|own: &mut Yields, app| own.add_day(app))).height(28.0).ring(p.border);
        let scaled = check(p, "Space by maturity", self.is_scaled, |app, is_on| {
            app.with(|own: &mut Yields, _| own.is_scaled = is_on);
        });
        let controls = row()
            .gap(10.0)
            .child(ago.height(28.0).size(12.0))
            .child(text("or the day").color(p.muted))
            .child(day.width(140.0))
            .child(add)
            .child(row().grow())
            .child(scaled);
        let key = |(s, own): &(Shown, Curve)| {
            let day = text(day_text(own.day)).color(if s.label.is_empty() { p.text } else { p.muted });
            let label = (!s.label.is_empty()).then(|| text(s.label));
            let gone = s.on;
            let remove = (s.on != self.today).then(|| {
                small_icon(
                    p,
                    icons::CLOSE,
                    format!("Remove {}", day_text(own.day)),
                    on(move |_: &mut Yields, app| {
                        app.yields.shown.retain(|s| s.on != gone);
                    }),
                )
            });
            row().height(24.0).gap(6.0).child(swatch(s.color)).maybe(label).child(day).maybe(remove)
        };
        let legend = row().wraps().gaps(14.0, 4.0).size(12.0).least_height(24.0).children(drawn.iter().map(key));
        let height = if width < 600.0 { 240.0 } else { 340.0 };
        let curves = drawn.iter().map(|(s, own)| (s.color, s.on == self.today, own.clone())).collect();
        let (room, is_scaled) = (width - 32.0, self.is_scaled);
        let picture = chart(p, curves, self.at, is_scaled).height(height).hover(move |at| {
            let share = at.map(|(x, _)| (x - LEFT) / (room - LEFT - RIGHT));
            let far = |k: &usize, share: f64| (place_of(*k, is_scaled) - share).abs();
            let near = share.and_then(|share| (0..TENORS.len()).min_by(|a, b| far(a, share).total_cmp(&far(b, share))));
            Some(on(move |own: &mut Yields, _| own.at = near))
        });
        const ABOUT: &str = "Par yields from the US Treasury’s daily file, published each evening. A day without one shows the last before it.";
        let said = note(p, self.said.clone().unwrap_or(ABOUT.to_string()));
        let close = button(p, "Close", act(App::close_dialog)).ring(p.border);
        dialog(p, width)
            .pad(16.0)
            .gap(8.0)
            .child(title("US Treasury yield curve"))
            .child(controls)
            .child(legend)
            .child(picture)
            .maybe((!drawn.is_empty()).then(|| self.table(p, &drawn)))
            .child(row().gap(8.0).child(column().grow().shrink().child(said)).child(close))
    }

    fn top(&self) -> Option<f64> {
        Some(48.0)
    }
}

impl App {
    pub fn open_yields(&mut self) {
        let today = today();
        let held = &mut self.yields;
        let is_old = held.read.is_none_or(|at| at.elapsed().as_secs() > KEEPS_SECONDS);
        let latest = held.shown.first().map(|s| s.on);
        if is_old || latest != Some(today) {
            if let Some(latest) = latest {
                held.curves.remove(&latest);
            }
            let color = |k: usize| Color::rgb(COLORS[k]);
            let others = if held.shown.len() > 1 {
                held.shown.split_off(1)
            } else {
                vec![
                    Shown { on: months_before(today, 1), label: "1 month ago", color: color(1) },
                    Shown { on: months_before(today, 12), label: "1 year ago", color: color(2) },
                ]
            };
            held.shown = vec![Shown { on: today, label: "Latest", color: color(0) }];
            held.shown.extend(others);
        }
        self.open(Yields { today, is_scaled: false, at: None, day: DateField::default(), said: None });
        self.with(|own: &mut Yields, app| own.load(app));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_axis_covers_the_curves_in_a_few_round_steps() {
        assert_eq!(ticks(4.29, 5.28), [4.25, 4.5, 4.75, 5.0, 5.25, 5.5]);
        assert!(ticks(0.0, 0.0).len() > 1 && ticks(-0.05, 0.3)[0] <= -0.05);
    }

    #[test]
    fn maturities_run_from_the_shortest_to_the_longest_either_way() {
        for is_scaled in [false, true] {
            let all: Vec<f64> = (0..TENORS.len()).map(|k| place_of(k, is_scaled)).collect();
            assert_eq!((all[0], all[TENORS.len() - 1]), (0.0, 1.0));
            assert!(all.windows(2).all(|w| w[0] < w[1]));
        }
    }
}
