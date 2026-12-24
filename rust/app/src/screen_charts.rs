//! The screener's rows as a grid of small charts.

use crate::act::act;
use crate::app::{App, Dialog};
use crate::store::SCREENER_CHARTS;
use crate::widgets::{View, button, dialog, select, title};
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;
use tickr_base::bar::Bar;
use tickr_base::interval::Interval;
use tickr_base::json::Json;
use tickr_base::number::{fixed, format_price, grouped, price_precision};
use tickr_base::object;
use tickr_feed::screen::Row;
use tickr_feed::{Ask, Feed, Trouble};
use tickr_marks::Canvas;
use tickr_ui::{Palette, Rect, column, drawing, list, row, scroll, text};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Look {
    #[default]
    Candles,
    Bars,
    Line,
}

const LOOKS: [(Look, &str, &str); 3] =
    [(Look::Candles, "candles", "Candles"), (Look::Bars, "bars", "Bars"), (Look::Line, "line", "Line")];
const INTERVALS: [&str; 6] = ["5m", "1h", "4h", "1d", "1w", "1M"];
const BARS: usize = 90;
const CARD: (f64, f64) = (230.0, 160.0);
const GAP: f64 = 8.0;

type Shared = Rc<std::cell::RefCell<HashMap<String, Option<Arc<Vec<Bar>>>>>>;

pub struct ScreenCharts {
    rows: Rc<Vec<Row>>,
    interval: Interval,
    look: Look,
    /// Bars by symbol: None while they are on their way.
    bars: Shared,
    turn: u64,
}

/// Draws bars small, with nothing else around them.
fn draw_bars(c: &mut Canvas, area: Rect, bars: &[Bar], look: Look, p: &Palette) {
    let (low, high) = bars.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), c| (a.min(c.low), b.max(c.high)));
    let span = if high > low { high - low } else { 1.0 };
    let y = |v: f64| area.y + 4.0 + (high - v) / span * (area.h - 8.0);
    let step = area.w / BARS as f64;
    let left = area.right() - bars.len() as f64 * step;
    let x = |k: usize| left + (k as f64 + 0.5) * step;
    if look == Look::Line {
        (c.pen.stroke, c.pen.width, c.pen.round_joins) = (p.accent, 1.5, true);
        c.begin();
        for (k, own) in bars.iter().enumerate() {
            if k == 0 { c.move_to(x(k), y(own.close)) } else { c.line_to(x(k), y(own.close)) }
        }
        c.stroke();
        return;
    }
    let body = (step * 0.7).max(1.0);
    for is_up in [true, false] {
        c.fill_with(if is_up { p.up } else { p.down });
        for (k, own) in bars.iter().enumerate().filter(|(_, b)| (b.close >= b.open) == is_up) {
            c.rect(x(k) - 0.5, y(own.high), 1.0, (y(own.low) - y(own.high)).max(1.0));
            if look == Look::Candles {
                let top = y(own.open.max(own.close));
                c.rect(x(k) - body / 2.0, top, body, (y(own.open.min(own.close)) - top).max(1.0));
            } else {
                c.rect(x(k) - body / 2.0, y(own.open), body / 2.0, 1.0);
                c.rect(x(k), y(own.close), body / 2.0, 1.0);
            }
        }
    }
}

fn card(p: &Palette, r: &Row, bars: Option<Arc<Vec<Bar>>>, look: Look, width: f64) -> View {
    let palette = *p;
    let is_own = r.quote.is_empty() || r.id.starts_with(&r.quote);
    let name = if is_own { r.base.clone() } else { format!("{}/{}", r.base, r.quote) };
    let sign = if r.change_percent >= 0.0 { "+" } else { "" };
    let head = row()
        .gap(8.0)
        .size(12.0)
        .figures()
        .child(text(name).bold().grow().shrink())
        .child(text(format_price(r.price, price_precision(r.price))))
        .child(text(format!("{sign}{}%", fixed(r.change_percent, 2))).color(p.change(r.change_percent)));
    let body = match bars {
        Some(bars) if !bars.is_empty() => drawing(move |c, area, _| draw_bars(c, area, &bars, look, &palette)).grow(),
        Some(_) => row().centered().grow().child(text("No bars").size(12.0).color(p.muted)),
        None => row().centered().grow().child(text("Loading…").size(12.0).color(p.muted)),
    };
    let own = column().width(width).height(CARD.1).pad_xy(8.0, 6.0).round(6.0).ring(p.border).hover_back(p.hover);
    let id = r.id.clone();
    own.hint(r.name.clone().unwrap_or_else(|| r.ticker.clone())).child(head).child(body).press(act(move |app| {
        app.close_dialog();
        app.select_symbol(&id);
    }))
}

impl Dialog for ScreenCharts {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let width = (app.size.0 - 32.0).min(1100.0);
        let room = width - 32.0 - 8.0;
        let across = ((room + GAP) / (CARD.0 + GAP)).floor().max(1.0);
        let each = (room - (across - 1.0) * GAP) / across;
        let across = across as usize;
        let count = self.rows.len();
        let (rows, bars, look, palette) = (self.rows.clone(), self.bars.clone(), self.look, *p);
        let mail = app.mail.clone();
        let line = move |k: usize| {
            let own = rows[k * across..((k + 1) * across).min(rows.len())].iter();
            let one = |r: &Row| {
                // A chart is asked for once its row comes in sight.
                let known = bars.borrow().get(&r.id).cloned();
                if known.is_none() {
                    bars.borrow_mut().insert(r.id.clone(), None);
                    let id = r.id.clone();
                    mail.post(move |app| app.load_screen_chart(id));
                }
                card(&palette, r, known.flatten(), look, each)
            };
            row().gap(GAP).pads(0.0, 0.0, GAP, 0.0).children(own.map(one))
        };
        let intervals = INTERVALS.iter().filter_map(|i| Interval::exact(i)).map(|i| (i, i.label())).collect();
        let interval = select(p, "charts:interval", intervals, &self.interval, |app, interval| {
            app.with(|d: &mut ScreenCharts, app| {
                d.interval = interval;
                d.turn += 1;
                d.bars.borrow_mut().clear();
                d.save(app);
            });
        });
        let looks = LOOKS.map(|(look, _, name)| (look, name.to_string())).to_vec();
        let look = select(p, "charts:look", looks, &self.look, |app, look| {
            app.with(|d: &mut ScreenCharts, app| {
                d.look = look;
                d.save(app);
            });
        });
        let note = match count {
            0 => "Nothing matches the screener’s filters.".to_string(),
            1 => "1 symbol".to_string(),
            n => format!("{} symbols", grouped(&n.to_string())),
        };
        let grid = scroll("charts", list(count.div_ceil(across), CARD.1 + GAP, line));
        let foot = row()
            .gap(8.0)
            .child(interval.height(28.0).size(12.0))
            .child(look.height(28.0).size(12.0))
            .child(text(note).size(12.0).color(p.muted).grow())
            .child(button(p, "Close", act(App::close_dialog)).ring(p.border));
        dialog(p, width)
            .pad(16.0)
            .gap(10.0)
            .child(title("Screener charts"))
            .child(column().height((app.size.1 * 0.92 - 130.0).min(620.0)).child(grid))
            .child(foot)
    }

    fn top(&self) -> Option<f64> {
        Some(32.0)
    }
}

impl ScreenCharts {
    fn save(&self, app: &mut App) {
        let look = LOOKS.iter().find(|(l, ..)| *l == self.look).map_or("", |(_, name, _)| *name);
        app.store.write(SCREENER_CHARTS, &object! { "interval" => self.interval.to_string(), "style" => look });
        app.save_soon();
    }
}

impl App {
    pub fn open_screen_charts(&mut self) {
        let saved: Json = self.store.read(SCREENER_CHARTS);
        let interval = saved.get("interval").text().filter(|i| INTERVALS.contains(i)).unwrap_or("1d");
        let Some(interval) = Interval::exact(interval) else { return };
        let look = LOOKS.iter().find(|(_, name, _)| Some(*name) == saved.get("style").text());
        let look = look.map_or(Look::default(), |(look, ..)| *look);
        let rows = self.screener.view.clone();
        self.open(ScreenCharts { rows, interval, look, bars: Rc::default(), turn: 0 });
    }

    /// The screener shows other rows now. They are put in their new order only now and then.
    pub fn charts_screened(&mut self) {
        if self.is_open::<ScreenCharts>() && !self.has_timer("charts") {
            self.after("charts", Duration::from_secs(2), |app| {
                let rows = app.screener.view.clone();
                app.with(|d: &mut ScreenCharts, _| d.rows = rows);
            });
        }
    }

    fn load_screen_chart(&mut self, id: String) {
        let Some((interval, turn, bars)) = self.with(|d: &mut ScreenCharts, _| (d.interval, d.turn, d.bars.clone()))
        else {
            return;
        };
        if let Some(known) = self.screener.recent(&id, interval) {
            bars.borrow_mut().insert(id, Some(known));
            return;
        }
        let feed = self.markets.clone();
        self.mail.ask(
            move || {
                let ask = Ask { batch: true, ..Ask::latest(BARS) };
                (feed.bars(&id, interval, &ask), id)
            },
            move |app, (found, id)| {
                let is_later = matches!(&found, Err(e) if matches!(e.kind, Trouble::Busy | Trouble::Network));
                let is_same = app.with(|d: &mut ScreenCharts, _| {
                    if d.turn != turn {
                        return false;
                    }
                    if !is_later {
                        d.bars.borrow_mut().insert(id.clone(), Some(Arc::new(found.unwrap_or_default())));
                    }
                    true
                });
                if is_later && is_same == Some(true) {
                    app.later(Duration::from_secs(5), move |app| app.load_screen_chart(id));
                }
            },
        );
    }
}
