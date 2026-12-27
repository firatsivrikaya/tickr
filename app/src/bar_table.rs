//! Every bar of a chart in a table, with what its indicators show at it.

use crate::act::act;
use crate::app::{App, Dialog, Want};
use crate::widgets::{View, button, dialog, note, title};
use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;
use tickr_base::number::grouped;
use tickr_chart::tell::{BarFigures, Column, Told};
use tickr_market::symbol::ticker_of;
use tickr_ui::{column, list, row, scroll, scroll_across, text};

const ROW: f64 = 28.0;
const ROWS: &str = "bars:rows";
const REFRESH: Duration = Duration::from_millis(250);
/// How many bars tell how wide a column is.
const SAMPLES: usize = 60;
const PAD: f64 = 10.0;

pub struct BarTable {
    pane: u64,
    /// The column it is sorted by. None by time.
    sort: Option<usize>,
    is_up: bool,
    figures: Rc<BarFigures>,
    order: Rc<Vec<u32>>,
    /// Of the time, and then of each column.
    widths: Vec<f64>,
    /// Set as the oldest bar comes into sight.
    is_at_end: Rc<Cell<bool>>,
}

fn columns(f: &BarFigures) -> impl Iterator<Item = &Column> {
    f.bar.iter().chain(f.groups.iter().flat_map(|g| &g.columns))
}

/// The bars in the order they are listed, those without a value last.
fn order_of(count: usize, values: Option<&[f64]>, is_up: bool) -> Vec<u32> {
    let mut all: Vec<u32> = (0..count as u32).rev().collect();
    match values {
        None if is_up => all.reverse(),
        None => {}
        Some(values) => all.sort_by(|a, b| {
            let (x, y) = (values[*a as usize], values[*b as usize]);
            let known = x.is_finite().cmp(&y.is_finite()).reverse();
            known.then_with(|| {
                if !x.is_finite() || x == y {
                    std::cmp::Ordering::Equal
                } else if is_up {
                    x.total_cmp(&y)
                } else {
                    y.total_cmp(&x)
                }
            })
        }),
    }
    all
}

fn widths_of(f: &BarFigures, moment: &dyn Fn(i64) -> String) -> Vec<f64> {
    let step = (f.times.len() / SAMPLES).max(1);
    let wide = |label: &str, text: &dyn Fn(usize) -> String| {
        let longest = (0..f.times.len()).rev().step_by(step).map(|i| text(i).chars().count()).max().unwrap_or(0);
        (longest.max(label.len() + 2) * 7) as f64 + 2.0 * PAD
    };
    let mut out = vec![wide("Time", &|i| moment(f.times[i])) + 8.0];
    for (k, own) in std::iter::once(&f.bar).chain(f.groups.iter().map(|g| &g.columns)).enumerate() {
        let own: Vec<f64> = own.iter().map(|c| wide(&c.label, &|i| c.told.text(c.values[i]))).collect();
        let name = k.checked_sub(1).map_or(0, |k| f.groups[k].label.chars().count());
        let lacking = (name as f64 * 6.5 + 2.0 * PAD - own.iter().sum::<f64>()).max(0.0);
        out.extend(own.iter().map(|w| w + lacking / own.len() as f64));
    }
    out
}

impl BarTable {
    fn arrange(&mut self) {
        let values = self.sort.and_then(|k| columns(&self.figures).nth(k)).map(|c| c.values.as_slice());
        self.order = Rc::new(order_of(self.figures.times.len(), values, self.is_up));
    }

    /// Takes the chart's figures as they are now.
    fn take(&mut self, app: &mut App) {
        let Some(chart) = app.pane(self.pane).map(|p| &p.chart) else { return };
        let figures = chart.bar_figures();
        let labels = |f: &BarFigures| -> Vec<String> {
            let groups = f.groups.iter().map(|g| &g.label);
            columns(f).map(|c| &c.label).chain(groups).cloned().collect()
        };
        let is_same = labels(&figures) == labels(&self.figures) && !self.figures.times.is_empty();
        if !is_same {
            self.widths = widths_of(&figures, &|t| chart.moment_text(t));
            self.sort = self.sort.filter(|k| *k < self.widths.len() - 1);
        }
        let newest = self.figures.times.last().copied();
        let added = newest.map_or(0, |newest| figures.times.iter().rev().take_while(|t| **t > newest).count());
        let has_moved = figures.times != self.figures.times;
        self.figures = Rc::new(figures);
        if has_moved || !is_same {
            self.arrange();
            if self.sort.is_none() && !self.is_up && added > 0 && added < self.order.len() {
                app.wants.push(Want::ScrollOn(ROWS, added as f64 * ROW));
            }
        }
    }
}

impl App {
    pub fn open_bar_table(&mut self, pane: u64) {
        self.open(BarTable {
            pane,
            sort: None,
            is_up: false,
            figures: Rc::default(),
            order: Rc::default(),
            widths: Vec::new(),
            is_at_end: Rc::default(),
        });
        self.wants.push(Want::ScrollTo(ROWS, 0.0));
        self.follow_bar_table();
    }

    fn follow_bar_table(&mut self) {
        let is_open = self.with(|d: &mut BarTable, app| {
            d.take(app);
            if d.is_at_end.take() && d.sort.is_none() && !d.is_up {
                app.load_history(d.pane);
            }
        });
        if is_open.is_some() {
            self.after("bar table", REFRESH, App::follow_bar_table);
        }
    }

    fn sort_bar_table(&mut self, by: Option<usize>) {
        self.with(|d: &mut BarTable, app| {
            d.is_up = d.sort == by && !d.is_up;
            d.sort = by;
            d.arrange();
            app.wants.push(Want::ScrollTo(ROWS, 0.0));
        });
    }
}

impl Dialog for BarTable {
    fn view(&self, app: &App) -> View {
        let p = app.palette;
        let Some(pane) = app.pane(self.pane) else { return dialog(&p, 640.0) };
        let needed: f64 = self.widths.iter().sum();
        let width = needed.clamp(640.0, 1280.0).min(app.size.0 - 32.0);
        let stretch = if needed > 0.0 { (width / needed).max(1.0) } else { 1.0 };
        let widths: Rc<Vec<f64>> = Rc::new(self.widths.iter().map(|w| w * stretch).collect());
        let time_width = widths.first().copied().unwrap_or(width);
        let head = |by: Option<usize>, label: &str| {
            let arrow = match (self.sort == by, self.is_up) {
                (false, _) => "",
                (true, true) => " ▲",
                (true, false) => " ▼",
            };
            let own = text(format!("{label}{arrow}")).size(11.0).hover_color(p.text);
            own.color(if self.sort == by { p.text } else { p.muted }).press(act(move |app| app.sort_bar_table(by)))
        };
        // With a gap of the same between them.
        let cell = |view: View, width: f64| view.to_right().width(width - PAD).height(ROW);
        let has_groups = !self.figures.groups.is_empty();
        let groups = has_groups.then(|| {
            let mut at = 1 + self.figures.bar.len();
            let before: f64 = widths[1..at].iter().sum();
            let name = |g: &tickr_chart::tell::ColumnGroup| {
                let own: f64 = widths[at..at + g.columns.len()].iter().sum();
                at += g.columns.len();
                let own_name = text(g.label.clone()).size(11.0).bold().to_right().height(ROW).line_below(p.border);
                row().width(own).pads(0.0, PAD, 0.0, PAD).child(own_name.grow().shrink())
            };
            let names: Vec<View> = self.figures.groups.iter().map(name).collect();
            row().height(ROW).child(row().width(before)).children(names)
        });
        let heads = columns(&self.figures).enumerate().map(|(k, c)| cell(head(Some(k), &c.label), widths[k + 1]));
        let heads = row().height(ROW).gap(PAD).children(heads.collect::<Vec<_>>());
        let count = self.order.len();
        let id = self.pane;
        let go = move |time: i64| {
            act(move |app| {
                app.close_dialog();
                if let Some(pane) = app.pane_mut(id) {
                    pane.chart.show_moment(time as f64);
                }
            })
        };
        let moments = pane.chart.moments();
        let (figures, order, is_at_end) = (self.figures.clone(), self.order.clone(), self.is_at_end.clone());
        let time_of = figures.clone();
        let places = order.clone();
        let time = move |k: usize| {
            if k + 1 == count {
                is_at_end.set(true);
            }
            let time = time_of.times[places[k] as usize];
            let own = row().height(ROW).pads(0.0, 0.0, 0.0, 16.0).width(time_width);
            own.child(text(moments(time))).press(go(time)).hover_back(p.hover)
        };
        let own_widths = widths.clone();
        let line = move |k: usize| {
            let i = order[k] as usize;
            let cells = columns(&figures).zip(&own_widths[1..]).map(|(c, width)| {
                let v = c.values[i];
                let is_change = matches!(c.told, Told::Change(_) | Told::ChangePercent) && v != 0.0;
                let color = match v.is_finite() {
                    false => p.muted,
                    true if is_change => p.change(v),
                    true => p.text,
                };
                cell(text(if v.is_finite() { c.told.text(v) } else { "–".to_string() }).color(color), *width)
            });
            let own = row().height(ROW).gap(PAD).children(cells.collect::<Vec<_>>());
            own.press(go(figures.times[i])).hover_back(p.hover)
        };
        let most = (app.size.1 * 0.84 - if has_groups { 178.0 } else { 150.0 }).max(120.0);
        let rows = |make: View| scroll(ROWS, column().child(make)).most_height(most).line_above(p.border);
        let time_head = column().pads(if has_groups { ROW } else { 0.0 }, 0.0, 0.0, 16.0).width(time_width);
        let time_head = time_head.child(row().height(ROW).child(head(None, "Time")));
        let heads = column().width(needed * stretch - time_width).maybe(groups).child(heads);
        let table = if needed <= width {
            let whole = move |k: usize| row().height(ROW).hover_back(p.hover).child(time(k)).child(line(k));
            column().child(row().child(time_head).child(heads)).child(rows(list(count, ROW, whole)))
        } else {
            // The times stay in sight while the rest moves across.
            let times = column().width(time_width).child(time_head).child(rows(list(count, ROW, time)));
            let rest = heads.child(rows(list(count, ROW, line)));
            row().child(times).child(scroll_across("bars:across", rest).width(width - time_width))
        };
        let table = table.size(12.0).figures().line_above(p.border).line_below(p.border);
        let says = match self.figures.times.first() {
            Some(first) => format!("{} bars since {}", grouped(&count.to_string()), pane.chart.moment_text(*first)),
            None => "No bars yet.".to_string(),
        };
        let more =
            pane.has_older().then(|| button(&p, "Load more", act(move |app| app.load_history(id))).ring(p.border));
        let save = button(&p, "Save as CSV", act(App::export_bars)).ring(p.border);
        let close = button(&p, "Close", act(App::close_dialog)).ring(p.border);
        let foot = row().gap(6.0).pads(12.0, 16.0, 12.0, 16.0).child(note(&p, says)).maybe(more).child(row().grow());
        let name = format!("{}, {} bars", ticker_of(pane.symbol()), pane.settings.interval.label());
        dialog(&p, width)
            .child(row().pads(14.0, 16.0, 10.0, 16.0).child(title(name)))
            .child(table)
            .child(foot.child(save).child(close))
    }

    fn top(&self) -> Option<f64> {
        Some(48.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_newest_bars_come_first_and_those_without_a_value_last() {
        let values = [3.0, f64::NAN, 9.0, 3.0];
        assert_eq!(order_of(4, None, false), [3, 2, 1, 0]);
        assert_eq!(order_of(4, None, true), [0, 1, 2, 3]);
        assert_eq!(order_of(4, Some(&values), false), [2, 3, 0, 1]);
        assert_eq!(order_of(4, Some(&values), true), [3, 0, 2, 1]);
    }
}
