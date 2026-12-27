//! Companies side by side: what they report to the SEC, over the years.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::company_history::{History, METRICS, Metric, Point, Span, Unit, YEAR, closest, growth_of, yearly_growth};
use crate::seasonals::color_of;
use crate::store::COMPARE_COMPANIES;
use crate::watch::dollars;
use crate::widgets::{View, button, check, dialog, icons, note, select, small_icon, title};
use std::collections::HashMap;
use std::rc::Rc;
use tickr_base::date::{Date, Time};
use tickr_base::json::Json;
use tickr_base::number::{fixed, grouped, number_text, rounded};
use tickr_base::object;
use tickr_base::zone::{Zone, format_time};
use tickr_chart::scales::price_ticks;
use tickr_feed::time::now;
use tickr_market::symbol::{Market, market_of, ticker_of};
use tickr_marks::{Align, Baseline, Canvas, Font};
use tickr_ui::{Palette, Rect, column, drawing, row, scroll, text};

const SPANS: [(Span, &str, &str); 3] = [
    (Span::Year, "year", "Fiscal years"),
    (Span::LastFour, "ttm", "Last 12 months"),
    (Span::Quarter, "quarter", "Quarters"),
];
const RANGES: [(u32, &str); 3] = [(5, "5 years"), (10, "10 years"), (0, "All years")];
const CHART: &str = "companies:chart";
const HEIGHT: f64 = 340.0;
const LEFT: f64 = 60.0;
const RIGHT: f64 = 12.0;
const TOP: f64 = 10.0;
const BOTTOM: f64 = 24.0;

#[derive(Clone)]
enum Known {
    Loading,
    Nothing,
    Failed,
    Here(Rc<History>),
}

pub struct Companies {
    symbols: Vec<String>,
    metric: usize,
    span: Span,
    /// How many years back. 0 for all there are.
    years: u32,
    is_growth: bool,
    known: HashMap<String, Known>,
    /// Where the pointer is, from the left of the chart.
    at: Option<f64>,
}

fn signed(v: f64, digits: usize) -> String {
    let sign = if v > 0.0 {
        "+"
    } else if v < 0.0 {
        "−"
    } else {
        ""
    };
    format!("{sign}{}%", grouped(&fixed(v.abs(), digits)))
}

fn value_text(unit: Unit, v: f64) -> String {
    let (sign, size) = (if v < 0.0 { "−" } else { "" }, v.abs());
    match unit {
        Unit::Dollars => format!("{sign}{}", dollars(size)),
        Unit::Count => format!("{sign}{}", &dollars(size)[1..]),
        Unit::PerShare => format!("{sign}${}", fixed(size, 2)),
        Unit::Percent => format!("{sign}{}%", fixed(size, 1)),
    }
}

/// A figure beside the chart, without the digits that say nothing.
fn mark_text(unit: Unit, is_growth: bool, v: f64) -> String {
    if unit == Unit::Percent {
        let size: f64 = rounded(v.abs(), 1).parse().unwrap_or(0.0);
        return format!("{}{}%", if v < 0.0 { "−" } else { "" }, number_text(size));
    }
    if v == 0.0 {
        return if is_growth {
            "0%"
        } else if unit == Unit::Count {
            "0"
        } else {
            "$0"
        }
        .to_string();
    }
    if is_growth {
        return signed(v, 0);
    }
    let words = value_text(unit, v);
    let end = words.trim_end_matches(['K', 'M', 'B', 'T']).len();
    let (figure, letter) = words.split_at(end);
    let figure = match figure.split_once('.') {
        Some((whole, rest)) if rest.bytes().all(|b| b == b'0') => whole,
        _ => figure,
    };
    format!("{figure}{letter}")
}

/// What the lines are laid out in: the first and last moment, the lowest and highest value.
struct Frame {
    first: Time,
    last: Time,
    low: f64,
    high: f64,
}

impl Frame {
    fn of(lines: &[Vec<Point>]) -> Option<Frame> {
        let all = || lines.iter().flatten();
        let (first, last) = (all().map(|p| p.0).min()?, all().map(|p| p.0).max()?);
        let (low, high) = all().fold((0.0_f64, 0.0_f64), |(low, high), p| (low.min(p.1), high.max(p.1)));
        let spare = if high > low { high - low } else { 1.0 } * 0.05;
        let (low, high) = (if low < 0.0 { low - spare } else { 0.0 }, if high > 0.0 { high + spare } else { 0.0 });
        Some(Frame { first, last, low, high })
    }

    fn reach(&self) -> f64 {
        ((self.last - self.first) as f64).max(1.0)
    }

    /// The moment of a figure nearest to a place on the chart.
    fn moment(&self, lines: &[Vec<Point>], x: f64, width: f64) -> Option<Time> {
        let share = (x - LEFT) / (width - LEFT - RIGHT);
        let t = self.first + (share * self.reach()) as Time;
        let all: Vec<Point> = lines.iter().flatten().copied().collect();
        closest(&all, t, f64::INFINITY).filter(|_| (0.0..=1.0).contains(&share)).map(|p| p.0)
    }
}

fn within(span: Span) -> f64 {
    if span == Span::Year { YEAR / 2.0 } else { YEAR / 8.0 }
}

impl Companies {
    fn metric(&self) -> &'static Metric {
        &METRICS[self.metric]
    }

    fn shows_growth(&self) -> bool {
        self.is_growth && self.metric().unit != Unit::Percent
    }

    fn lines(&self) -> Vec<Vec<Point>> {
        let from = if self.years == 0 { Time::MIN } else { now() - ((f64::from(self.years) + 0.3) * YEAR) as Time };
        let line = |s: &String| match self.known.get(s) {
            Some(Known::Here(h)) => {
                let mut own = h.points(self.metric(), self.span);
                own.retain(|p| p.0 >= from);
                own
            }
            _ => Vec::new(),
        };
        let all: Vec<Vec<Point>> = self.symbols.iter().map(line).collect();
        if self.shows_growth() { growth_of(&all) } else { all }
    }

    fn json(&self) -> Json {
        let symbols: Vec<Json> = self.symbols.iter().map(|s| s.as_str().into()).collect();
        let span = SPANS.iter().find(|s| s.0 == self.span).map_or("ttm", |s| s.1);
        object! {
            "symbols" => symbols, "metric" => self.metric().id, "span" => span, "years" => f64::from(self.years),
            "growth" => self.is_growth,
        }
    }

    fn chart(&self, p: &Palette, lines: Rc<Vec<Vec<Point>>>, at: Option<Time>) -> Option<View> {
        let frame = Frame::of(&lines)?;
        let (p, unit, is_growth, span) = (*p, self.metric().unit, self.shows_growth(), self.span);
        let draw = move |c: &mut Canvas, area: Rect, _: Option<(f64, f64)>| {
            let (width, height) = (area.w - LEFT - RIGHT, area.h - TOP - BOTTOM);
            let x = |t: Time| area.x + LEFT + (t - frame.first) as f64 / frame.reach() * width;
            let reach = if frame.high > frame.low { frame.high - frame.low } else { 1.0 };
            let y = |v: f64| area.y + TOP + (frame.high - v) / reach * height;
            let (top, bottom) = (area.y + TOP, area.bottom() - BOTTOM);
            c.save();
            c.pen.font = Font::new(11.0);
            (c.pen.align, c.pen.baseline, c.pen.width) = (Align::Right, Baseline::Middle, 1.0);
            c.fill_with(p.muted);
            for v in price_ticks(frame.low, frame.high, height * 0.7).1 {
                c.pen.stroke = if v == 0.0 { p.muted } else { p.border };
                c.line(area.x + LEFT, y(v).round() + 0.5, area.right() - RIGHT, y(v).round() + 0.5);
                c.write(&mark_text(unit, is_growth, v), area.x + LEFT - 8.0, y(v));
            }
            (c.pen.align, c.pen.baseline, c.pen.stroke) = (Align::Center, Baseline::Alphabetic, p.border);
            let (from, to) = (Date::of(frame.first).year + 1, Date::of(frame.last).year);
            let every = (((to - from + 1) as f64 * 44.0 / width).ceil() as usize).max(1);
            for year in (from..=to).step_by(every) {
                let at = x(Date { year, month: 1, day: 1 }.start()).round() + 0.5;
                c.line(at, top, at, bottom);
                c.write(&year.to_string(), at, area.bottom() - 6.0);
            }
            (c.pen.width, c.pen.round_joins) = (2.0, true);
            for (k, line) in lines.iter().enumerate() {
                c.pen.stroke = color_of(k);
                c.begin();
                for (i, (t, v)) in line.iter().enumerate() {
                    if i == 0 { c.move_to(x(*t), y(*v)) } else { c.line_to(x(*t), y(*v)) }
                }
                c.stroke();
            }
            if let Some(at) = at {
                (c.pen.width, c.pen.stroke) = (1.0, p.muted);
                c.line(x(at), top, x(at), bottom);
            }
            for (k, line) in lines.iter().enumerate() {
                let own = if line.len() == 1 { line.first().copied() } else { None };
                if let Some((t, v)) = at.and_then(|at| closest(line, at, within(span))).or(own) {
                    c.fill_with(color_of(k));
                    c.begin();
                    c.circle(x(t), y(v), 3.5);
                    c.fill();
                }
            }
            c.restore();
        };
        let hover = |at: Option<(f64, f64)>| Some(on(move |d: &mut Companies, _| d.at = at.map(|a| a.0)));
        Some(drawing(draw).id(CHART).hover(hover))
    }

    fn line_of(&self, p: &Palette, k: usize, points: &[Point], at: Option<Time>) -> View {
        let symbol = self.symbols[k].clone();
        let (unit, is_growth) = (self.metric().unit, self.shows_growth());
        let shown = at.map_or(points.last().copied(), |at| closest(points, at, within(self.span)));
        let known = self.known.get(&symbol);
        let (name, state) = match known {
            Some(Known::Here(h)) => (h.name.clone(), "–"),
            Some(Known::Nothing) => (String::new(), "No SEC figures"),
            Some(Known::Failed) => (String::new(), "Couldn’t load"),
            _ => (String::new(), "Loading…"),
        };
        let value = |(_, v): Point| if is_growth { signed(v, 0) } else { value_text(unit, v) };
        let grown = if is_growth || unit == Unit::Percent { None } else { yearly_growth(points) };
        let grown = grown.map_or(String::new(), |v| format!("{} a year", signed(v, 1)));
        let names = row().gap(6.0).grow().shrink().child(text(ticker_of(&symbol).to_string()).bold());
        let names = names.child(text(name).color(p.muted).shrink());
        let remove = act(move |app: &mut App| {
            let gone = symbol.clone();
            app.change_companies(move |d| d.symbols.retain(|s| *s != gone));
        });
        row()
            .height(32.0)
            .gap(8.0)
            .child(row().width(10.0).height(10.0).round(5.0).back(color_of(k)))
            .child(names)
            .child(text(shown.map_or(state.to_string(), value)).to_right().width(96.0))
            .child(text(grown).to_right().width(128.0))
            .child(small_icon(p, icons::CLOSE, "Remove", remove))
    }

    fn says(&self, lines: &[Vec<Point>], at: Option<Time>) -> String {
        if self.symbols.is_empty() {
            return "Add US companies to compare what they report to the SEC.".to_string();
        }
        if let Some(at) = at {
            return format!("Around {}", format_time(at, "MMMM yyyy", &Zone::Fixed(0)));
        }
        let is_here = |s: &String| matches!(self.known.get(s), Some(Known::Here(_)));
        if self.shows_growth() && lines.iter().zip(&self.symbols).any(|(l, s)| l.is_empty() && is_here(s)) {
            return "A company that starts with a loss, or has no such figure, has no growth to show.".to_string();
        }
        "From SEC filings, each at the day its period ended.".to_string()
    }
}

impl App {
    /// Goes on with the last comparison, or begins one with the chart's company.
    pub fn open_companies(&mut self) {
        self.compare(false);
    }

    /// Has the chart's company join the last comparison.
    pub fn compare_company(&mut self) {
        self.compare(true);
    }

    fn compare(&mut self, joins: bool) {
        let saved = self.store.read(COMPARE_COMPANIES);
        let word = |key: &str| saved.get(key).text().unwrap_or("").to_string();
        let years = saved.get("years").number().map(|v| v as u32);
        let mut own = Companies {
            symbols: saved.get("symbols").list().iter().filter_map(|s| s.text().map(str::to_string)).collect(),
            metric: METRICS.iter().position(|m| m.id == word("metric")).unwrap_or(0),
            span: SPANS.iter().find(|s| s.1 == word("span")).map_or(Span::LastFour, |s| s.0),
            years: years.filter(|v| RANGES.iter().any(|r| r.0 == *v)).unwrap_or(10),
            is_growth: saved.get("growth").bool() == Some(true),
            known: HashMap::new(),
            at: None,
        };
        let symbol = self.active().symbol().to_string();
        if joins || own.symbols.is_empty() {
            own.add(&symbol);
        }
        self.open(own);
        self.change_companies(|_| {});
    }

    fn change_companies(&mut self, change: impl FnOnce(&mut Companies)) {
        self.with(|own: &mut Companies, app| {
            change(own);
            app.store.write(COMPARE_COMPANIES, &own.json());
            app.save_soon();
            for symbol in own.symbols.clone() {
                if !matches!(own.known.get(&symbol), None | Some(Known::Failed)) {
                    continue;
                }
                own.known.insert(symbol.clone(), Known::Loading);
                let (markets, asked) = (app.markets.clone(), symbol.clone());
                app.mail.ask(
                    move || {
                        let splits = markets.splits(std::slice::from_ref(&asked)).remove(&asked).unwrap_or_default();
                        let found = markets.server.get(&format!("/api/fundamentals/history?symbol={asked}"));
                        (found, splits)
                    },
                    move |app, (found, splits)| {
                        let known = match found {
                            Ok(r) if r.status == 204 => Known::Nothing,
                            Ok(r) if r.is_ok() => {
                                r.json().map_or(Known::Failed, |v| Known::Here(Rc::new(History::read(&v, splits))))
                            }
                            _ => Known::Failed,
                        };
                        app.with(|own: &mut Companies, _| own.known.insert(symbol, known));
                    },
                );
            }
        });
    }
}

impl Companies {
    fn add(&mut self, symbol: &str) {
        if market_of(symbol) == Market::Us && !self.symbols.iter().any(|s| s == symbol) {
            self.symbols.push(symbol.to_string());
        }
    }
}

impl Dialog for Companies {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let width = (app.size.0 - 32.0).min(940.0);
        let small = |view: View| view.height(28.0).size(12.0);
        let metrics = METRICS.iter().enumerate().map(|(k, m)| (k, m.label.to_string())).collect();
        let metric = select(p, "companies:metric", metrics, &self.metric, |app, k| {
            app.change_companies(|d| d.metric = k);
        });
        let spans = SPANS.map(|s| (s.0, s.2.to_string())).to_vec();
        let span = select(p, "companies:span", spans, &self.span, |app, span| {
            app.change_companies(|d| d.span = span);
        });
        let ranges = RANGES.map(|r| (r.0, r.1.to_string())).to_vec();
        let range = select(p, "companies:years", ranges, &self.years, |app, years| {
            app.change_companies(|d| d.years = years);
        });
        let growth = check(p, "Growth", self.is_growth, |app, on| app.change_companies(|d| d.is_growth = on));
        let growth = growth.size(12.0).hint("How much each has grown since the first date they all have");
        let growth = growth.when(self.metric().unit == Unit::Percent, |n| n.alpha(0.5));
        let add = act(|app: &mut App| {
            app.pick_symbol("", |app, s| {
                let symbol = s.to_string();
                app.change_companies(move |d| d.add(&symbol));
            });
        });
        let filters = row().gap(12.0).pads(0.0, 16.0, 8.0, 16.0).child(small(metric)).child(small(span));
        let filters = filters.child(small(range)).child(growth).child(row().grow());
        let filters = filters.child(button(p, "Add company…", add).ring(p.border));
        let lines = Rc::new(self.lines());
        let place = self.at.zip(Frame::of(&lines));
        let at = place.and_then(|(x, frame)| frame.moment(&lines, x, width - 32.0));
        let most = (app.size.1 * 0.88 - 210.0 - 100.0).clamp(160.0, HEIGHT);
        let chart = self.chart(p, lines.clone(), at).map(|c| c.height(most));
        let rows = lines.iter().enumerate().map(|(k, line)| self.line_of(p, k, line, at));
        let list = column().size(12.0).figures().pads(0.0, 12.0, 0.0, 16.0).children(rows);
        let foot = row().gap(8.0).pads(12.0, 16.0, 12.0, 16.0).line_above(p.border);
        let foot = foot.child(note(p, self.says(&lines, at)).grow().shrink());
        dialog(p, width)
            .child(row().pads(14.0, 16.0, 8.0, 16.0).child(title("Compare companies")))
            .child(filters)
            .child(row().pads(0.0, 16.0, 8.0, 16.0).child(chart.unwrap_or_else(|| row().height(most)).grow()))
            .child(scroll("companies:list", list).most_height(200.0).line_above(p.border))
            .child(foot.child(button(p, "Close", act(App::close_dialog)).ring(p.border)))
    }

    fn top(&self) -> Option<f64> {
        Some(48.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tickr_base::date::DAY;

    #[test]
    fn marks_leave_out_digits_that_say_nothing() {
        let of = |unit, v| mark_text(unit, false, v);
        assert_eq!(
            [of(Unit::Dollars, 5e11), of(Unit::Dollars, 2.5e9), of(Unit::Dollars, 0.0)],
            ["$500B", "$2.50B", "$0"]
        );
        assert_eq!([of(Unit::Count, -2e9), of(Unit::PerShare, 5.0), of(Unit::Percent, 20.0)], ["−2B", "$5", "20%"]);
        assert_eq!([mark_text(Unit::Dollars, true, 12_000.0), signed(-1.25, 1)], ["+12,000%", "−1.3%"]);
    }

    #[test]
    fn the_nearest_figure_is_found_from_a_place_on_the_chart() {
        let lines = vec![vec![(0, 1.0), (100 * DAY, 2.0)], vec![(60 * DAY, 3.0)]];
        let frame = Frame::of(&lines).expect("a frame");
        let width = LEFT + RIGHT + 100.0;
        let at = |x: f64| frame.moment(&lines, LEFT + x, width).map(|t| t / DAY);
        assert_eq!([at(10.0), at(55.0), at(99.0), at(-1.0)], [Some(0), Some(60), Some(100), None]);
    }
}
