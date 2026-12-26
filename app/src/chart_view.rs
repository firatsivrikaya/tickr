//! What lies over a chart: its legend, what went wrong with it, how its strategy does, and the note being written.

use crate::act::{Act, act};
use crate::app::App;
use crate::menu::{Item, item};
use crate::money::{percent, plain, tone};
use crate::pane::{Pane, Remedy, Waiting};
use crate::store::STRATEGY_FOLDED;
use crate::widgets::{View, button, icons, pic, picture, primary, select};
use std::sync::Arc;
use tickr_base::color::Color;
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::number::fixed;
use tickr_chart::drawing::{Drawing, Kind};
use tickr_chart::format::{Clock, format_moment};
use tickr_chart::scales::Mode;
use tickr_chart::tell::{LegendRow, RowOf, Word};
use tickr_market::symbol::ticker_of;
use tickr_marks::Canvas;
use tickr_paint::Fonts;
use tickr_study::instance::{self, Instance};
use tickr_study::report::Metrics;
use tickr_ui::{Along, Cursor, Node, Palette, Place, Rect, Span, column, field, hole, mixed, row, scroll, spans, text};

/// A note being written over a chart.
pub struct Writing {
    pub pane: u64,
    pub note: Drawing,
    words: String,
}

/// A strategy's figures, in the order they are told.
pub fn summary(p: &Palette, m: &Metrics) -> Vec<(&'static str, String, Option<Color>)> {
    let sign = if m.net_profit > 0.0 { "+" } else { "" };
    let factor = match m.profit_factor {
        f if f.is_finite() => fixed(f, 2),
        f if f > 0.0 => "∞".to_string(),
        _ => "—".to_string(),
    };
    let share = |v: f64, digits: usize| if v.is_finite() { fixed(v, digits) + "%" } else { "—".to_string() };
    let net = format!("{sign}{} ({})", plain(m.net_profit), percent(m.net_profit_percent));
    vec![
        ("Net P/L", net, tone(p, m.net_profit)),
        ("Trades", m.trades.to_string(), None),
        ("Win rate", share(m.win_rate, 1), None),
        ("Profit factor", factor, None),
        ("Max drawdown", share(m.max_drawdown_percent, 2), (m.max_drawdown > 0.0).then_some(p.down_text)),
    ]
}

/// The legend of a chart as marks, for a picture of it.
pub fn legend_marks(pane: &Pane, fonts: &Arc<Fonts>, p: &Palette) -> Canvas {
    let mut c = Canvas::new(fonts.clone());
    let mut ui: tickr_ui::Ui<Act> = tickr_ui::Ui::new(fonts.clone(), *p);
    let (w, h, _) = pane.chart.size();
    c.clear(h);
    ui.frame(legend(p, pane, None), (w, h), &mut c, std::time::Instant::now());
    c
}

fn words(all: Vec<Word>) -> impl Iterator<Item = View> {
    all.into_iter().map(|w| text(w.text).color(w.color))
}

fn legend_row(p: &Palette, id: u64, own: LegendRow, is_hovered: bool) -> View {
    let name = match &own.of {
        RowOf::Study(uid) => uid.clone(),
        RowOf::Comparison(symbol) => format!("cmp:{symbol}"),
    };
    let is_study = matches!(own.of, RowOf::Study(_));
    let label = text(own.label).color(if own.hidden { p.muted.faded(0.55) } else { p.muted });
    let mut view = row().height(22.0).pads(0.0, 10.0, 0.0, 6.0).gap(12.0).round(4.0).child(label);
    if !own.hidden {
        view = view.child(row().gap(10.0).children(words(own.values)));
    }
    if is_hovered || own.hidden {
        let small = |markup: &'static str, hint: &'static str, on: Act| {
            let button = row().width(20.0).height(18.0).centered().round(4.0).color(p.muted).hover_color(p.text);
            button.hover_back(p.hover).child(pic(markup).height(13.0)).hint(hint).press(on).unfocusable()
        };
        let does = |job: fn(&mut App, u64, &str)| {
            let name = name.clone();
            act(move |app| job(app, id, &name))
        };
        let (eye, hint) = if own.hidden { (icons::EYE_OFF, "Show") } else { (icons::EYE, "Hide") };
        let mut buttons = row().gap(1.0).child(small(eye, hint, does(App::toggle_legend)));
        if is_hovered {
            if is_study {
                buttons = buttons.child(small(icons::SETTINGS, "Settings", does(App::open_legend)));
            }
            let more = name.clone();
            buttons = buttons.child(small(icons::CLOSE, "Remove", does(App::remove_legend))).child(
                small(icons::DOTS, "More", act(|_| {})).press_at(move |area| {
                    let more = more.clone();
                    act(move |app| app.open_legend_menu(id, &more, area.x, area.bottom() + 4.0))
                }),
            );
        }
        view = view.child(buttons);
    }
    let view = if is_hovered { view.back(mixed(p.back, p.back.faded(0.0), 0.15)).ring(p.border) } else { view };
    let (over, menu, double) = (name.clone(), name.clone(), name);
    let full = own.full_name;
    view.hint(full)
        .cursor(Cursor::Arrow)
        .hover(move |at| {
            let over = over.clone();
            let is_in = at.is_some();
            Some(act(move |app| {
                if is_in {
                    app.legend_at = Some((id, over.clone()));
                } else if app.legend_at.as_ref().is_some_and(|(_, own)| *own == over) {
                    app.legend_at = None;
                }
            }))
        })
        .menu(move |x, y| {
            let menu = menu.clone();
            act(move |app| app.open_legend_menu(id, &menu, x, y))
        })
        .double(act(move |app| app.open_legend(id, &double)))
}

fn legend(p: &Palette, pane: &Pane, hovered: Option<&str>) -> View {
    let id = pane.id;
    let told = pane.chart.legend();
    let mut header = words(told.header);
    let head = row().wraps().gaps(6.0, 4.0).pads(8.0, 90.0, 2.0, 10.0).lets_through();
    let head = match header.next() {
        Some(first) => head.child(row().pads(0.0, 8.0, 0.0, 0.0).lets_through().child(first.size(12.0).bold())),
        None => head,
    };
    let head = head.children(header.map(Node::lets_through));
    let count = told.rows.len();
    let is_folded = pane.settings.legend_folded;
    let is_on = |own: &LegendRow| {
        hovered.is_some_and(|name| match &own.of {
            RowOf::Study(uid) => uid == name,
            RowOf::Comparison(symbol) => name.strip_prefix("cmp:") == Some(symbol),
        })
    };
    let (placed, stacked): (Vec<LegendRow>, Vec<LegendRow>) = told.rows.into_iter().partition(|r| r.top.is_some());
    let line = |own: LegendRow| {
        let is_on = is_on(&own);
        row().lets_through().child(legend_row(p, id, own, is_on))
    };
    let stack = column().pad_xy(6.0, 0.0).gap(1.0).lets_through();
    let mut out = column().over().size(11.0).figures().color(p.text).lets_through().child(head);
    if !is_folded {
        out = out.child(stack.children(stacked.into_iter().map(line)));
    }
    if count > 0 {
        let (markup, hint) = if is_folded {
            (icons::FOLD, format!("Show indicators ({count})"))
        } else {
            (icons::UNFOLD, "Hide indicators".to_string())
        };
        let own = row().height(20.0).pad_xy(6.0, 0.0).gap(3.0).round(4.0).color(p.muted).hover_color(p.text);
        let own = own.child(pic(markup).height(12.0)).maybe(is_folded.then(|| text(count.to_string())));
        let own = own.hover_back(p.hover).hint(hint).press(act(move |app| app.fold_legend(id))).unfocusable();
        let own = if is_folded { own.ring(p.border) } else { own.alpha(0.7) };
        out = out.child(row().pads(1.0, 0.0, 0.0, 6.0).lets_through().child(own));
    }
    if !is_folded {
        for own in placed {
            let top = own.top;
            out = out.child(line(own).place(Place::Inset([Some(6.0), top, None, None])));
        }
    }
    let left = pane.chart.paper().left_w;
    if left > 0.0 { out.place(Place::Inset([Some(left), Some(0.0), Some(0.0), Some(0.0)])) } else { out }
}

impl App {
    pub fn time_text(&self, pane: &Pane, t: Time) -> String {
        format_moment(t, pane.settings.interval.ms(), &Clock::new(pane.zone(self.settings.zone)))
    }

    fn fold_legend(&mut self, id: u64) {
        if let Some(pane) = self.pane_mut(id) {
            pane.settings.legend_folded = !pane.settings.legend_folded;
            let is_folded = pane.settings.legend_folded;
            pane.chart.fold_legend(is_folded);
        }
        self.persist();
    }

    fn toggle_legend(&mut self, id: u64, name: &str) {
        match name.strip_prefix("cmp:") {
            Some(symbol) => self.toggle_comparison(id, symbol),
            None => self.change_study(id, name, |i| i.hidden = !i.hidden),
        }
    }

    fn open_legend(&mut self, id: u64, name: &str) {
        if !name.starts_with("cmp:") {
            self.open_study_settings(id, name);
        }
    }

    fn remove_legend(&mut self, id: u64, name: &str) {
        self.legend_at = None;
        match name.strip_prefix("cmp:") {
            Some(symbol) => self.drop_comparison(id, symbol),
            None => self.remove_studies(id, &[name.to_string()]),
        }
    }

    fn drop_comparison(&mut self, id: u64, symbol: &str) {
        self.remove_comparison(id, symbol);
        let own = symbol.to_string();
        self.undo_toast(&format!("Removed {} comparison", ticker_of(symbol)), move |app| app.add_comparison(id, &own));
    }

    pub fn open_legend_menu(&mut self, id: u64, name: &str, x: f64, y: f64) {
        self.activate(id);
        let mut items: Vec<Item> =
            vec![item("Reset chart view", move |app| app.reset_view(id)).hint("Alt+R").into(), Item::Line];
        match name.strip_prefix("cmp:") {
            Some(symbol) => {
                let own = symbol.to_string();
                items.push(item("Remove comparison", move |app| app.drop_comparison(id, &own)).danger().into());
            }
            None => items.extend(self.study_items(id, name)),
        }
        self.open_menu(x, y, items);
    }

    /// What an indicator is called, with its settings.
    pub fn study_label(&self, all: &[Instance], one: &Instance) -> String {
        instance::label(&*self.scripts, all, one)
    }

    fn strategy_view(&self, pane: &Pane) -> Option<View> {
        let p = &self.palette;
        let shown = pane.shown_strategy()?;
        let report = shown.runner.showing.report.clone()?;
        let id = pane.id;
        let named = pane.chart.running().all.iter().filter(|a| a.runner.showing.report.is_some());
        let all: Vec<(String, String)> = named.map(|a| (a.own.uid.clone(), a.label())).collect();
        let is_folded = self.store.read(STRATEGY_FOLDED).bool() == Some(true);
        let name = if all.len() > 1 {
            let own = shown.own.uid.clone();
            select(p, "strategy", all, &own, move |app, uid| {
                if let Some(pane) = app.pane_mut(id) {
                    pane.strategy = Some(uid);
                }
                app.report_changed(id);
            })
            .height(24.0)
            .most_width(180.0)
        } else {
            text(shown.label()).bold().most_width(220.0)
        };
        let figure = |(label, value, color): (&'static str, String, Option<Color>)| {
            spans(vec![Span::new(format!("{label} ")), Span::new(value).bold().color(color.unwrap_or(p.text))])
        };
        let figures = row().gap(12.0).color(p.muted).figures();
        let figures = figures.children(summary(p, &report.metrics).into_iter().map(figure));
        let (markup, hint) = if is_folded { (icons::RIGHT, "Unfold") } else { (icons::LEFT, "Fold") };
        let fold = row().width(20.0).height(24.0).centered().round(4.0).color(p.muted).hover_back(p.hover);
        let fold = fold.child(pic(markup).height(12.0)).hint(hint).press(act(move |app| {
            app.store.write(STRATEGY_FOLDED, &Json::Bool(!is_folded));
            app.save_soon();
        }));
        let own = row().gap(8.0).pads(4.0, 4.0, 4.0, 10.0).round(10.0).back(p.panel).ring(p.border).size(12.0);
        let own = own.child(name).when(!is_folded, |n| n.child(figures));
        let report = button(p, "Report", act(move |app| app.open_report(id))).height(24.0);
        let left = pane.chart.paper().left_w + 8.0;
        Some(own.child(report).child(fold).place(Place::Inset([Some(left), None, None, Some(36.0)])))
    }

    fn failure_view(&self, pane: &Pane) -> Option<View> {
        let p = &self.palette;
        let id = pane.id;
        let shell = || column().most_width(460.0).back(p.panel).ring(p.border).round(10.0).place(Place::Middle(None));
        if let Some(failure) = &pane.failure {
            let is_setup = failure.remedy == Remedy::ConnectStocks;
            let main = match &failure.remedy {
                Remedy::ConnectStocks => primary(p, "Connect US stocks…", act(App::open_keys)),
                Remedy::Retry => primary(p, "Retry now", act(move |app| app.retry(id))),
                Remedy::Search(words) => {
                    let words = words.clone();
                    primary(p, "Search symbols", act(move |app| app.search_symbol(&words)))
                }
            };
            let other =
                is_setup.then(|| button(p, "Show the S&P 500", act(move |app| app.set_symbol(id, "INDEX:SPX"))));
            let own = shell().pad_xy(18.0, 16.0).gap(6.0).to_middle();
            let head = text(failure.title.clone()).bold().color(if is_setup { p.text } else { p.down_text });
            let detail = text(failure.detail.clone()).flows().to_middle();
            let buttons = row().along(Along::Center).gap(8.0).pads(4.0, 0.0, 0.0, 0.0).child(main).maybe(other);
            return Some(own.child(head.to_middle()).child(detail).child(buttons));
        }
        let words = match pane.waiting {
            Waiting::No => return None,
            Waiting::Yet => "Still waiting for market data…",
            Waiting::Slow => "The data source is slow to respond. tickr is still waiting, or you can retry now.",
        };
        let line = row().gap(12.0).pad_xy(16.0, 12.0).color(p.muted).child(text(words).flows().shrink());
        Some(shell().child(line.child(button(p, "Retry", act(move |app| app.load(id, true))).color(p.text))))
    }

    // Notes

    /// Lets a note be written where it is on the chart.
    pub fn write_note(&mut self, id: u64, note: Drawing) {
        self.finish_note();
        let words = note.text.clone();
        self.writing = Some(Writing { pane: id, note, words });
    }

    /// Keeps the note as it was written.
    pub fn finish_note(&mut self) {
        let Some(Writing { pane, mut note, words }) = self.writing.take() else { return };
        note.text = words;
        if let Some(pane) = self.pane_mut(pane) {
            pane.chart.put_note(note);
        }
        self.wants.push(crate::app::Want::Blur);
    }

    fn note_view(&self, pane: &Pane) -> Option<View> {
        let p = &self.palette;
        let own = self.writing.as_ref().filter(|w| w.pane == pane.id)?;
        let shown = Drawing { text: own.words.clone(), ..own.note.clone() };
        let ([x, y, w, h], size) = pane.chart.note_place(&shown);
        let is_table = own.note.kind == Kind::Table;
        let typed = field(&format!("note:{}", own.note.id), &own.words, |words| {
            act(move |app| {
                if let Some(own) = &mut app.writing {
                    own.words.clone_from(&words);
                }
            })
        });
        let typed = typed.lines().focused().size(size).submit(act(App::finish_note));
        let hint = if is_table { "Rows on lines, cells between bars" } else { "Text" };
        let typed = typed.placeholder(hint).back(mixed(p.back, p.panel, 0.5)).ring(p.accent).round(4.0);
        let (w, h) = (w.max(120.0) + 24.0, h.max(size * 1.6) + 10.0);
        Some(typed.width(w).height(h).place(Place::Inset([Some(x - 6.0), Some(y - 4.0), None, None])))
    }

    fn tip_view(&self, pane: &Pane, area: Rect) -> Option<View> {
        let p = &self.palette;
        let tip = pane.chart.tip()?;
        let mut lines = tip.lines.iter().map(|l| text(l.clone()).flows());
        let own = column().most_width(240.0).pad_xy(9.0, 6.0).round(6.0).back(p.panel).ring(p.border).size(12.0);
        let own = own.maybe(lines.next().map(Node::bold)).children(lines);
        let spot = Rect { x: area.x + tip.x - 8.0, y: area.y + tip.y - 8.0, w: 16.0, h: 16.0 };
        Some(own.lets_through().place(Place::Near(spot, tickr_ui::Side::Right)))
    }

    /// How the price scale is, in the corner where the scales meet.
    fn scale_view(&self, pane: &Pane) -> View {
        let p = &self.palette;
        let id = pane.id;
        let paper = pane.chart.paper();
        let one = |name: &'static str, hint: &'static str, is_on: bool, job: fn(&mut App, u64)| {
            let own = row().height(24.0).least_width(24.0).pad_xy(4.0, 0.0).centered().round(4.0).size(11.0);
            let own = own.color(if is_on { p.text } else { p.muted }).hover_color(p.text).hover_back(p.hover);
            own.child(text(name)).hint(hint).press(act(move |app| job(app, id))).unfocusable()
        };
        let mode = pane.chart.mode();
        let extended = pane.has_extended_hours().then(|| {
            const HINT: &str = "Extended hours: show pre-market and after-hours trading";
            one("ext", HINT, pane.settings.extended_hours, |app, id| {
                let is_on = app.pane(id).is_some_and(|p| p.settings.extended_hours);
                app.set_extended_hours(id, !is_on);
            })
        });
        let own = row().centered().gap(2.0).least_width(paper.axis_w).height(paper.height - paper.plot_h).back(p.back);
        own.maybe(extended)
            .child(one("auto", "Auto-fit the price scale", pane.chart.is_auto(), |app, id| {
                if let Some(pane) = app.pane_mut(id) {
                    pane.chart.auto_scale(None);
                }
            }))
            .child(one("log", "Logarithmic scale", mode == Mode::Log, |app, id| app.toggle_mode(id, Mode::Log)))
            .child(one("%", "Percent scale", mode == Mode::Percent, |app, id| app.toggle_mode(id, Mode::Percent)))
            .place(Place::Inset([None, None, Some(0.0), Some(0.0)]))
    }

    pub fn toggle_mode(&mut self, id: u64, mode: Mode) {
        if let Some(pane) = self.pane_mut(id) {
            let next = if pane.chart.mode() == mode { Mode::Linear } else { mode };
            pane.chart.set_mode(next);
        }
    }

    /// A chart and all that lies over it.
    pub fn chart_view(&self, pane: &Pane, area: Rect) -> View {
        let p = &self.palette;
        let id = pane.id;
        let hovered = self.legend_at.as_ref().filter(|(own, _)| *own == id).map(|(_, name)| name.as_str());
        let has_many = self.panes.len() > 1;
        let corner = |icon: &'static str, hint: &'static str, right: f64, job: fn(&mut App, u64)| {
            let own = row().width(24.0).height(24.0).centered().round(6.0).back(p.panel).ring(p.border).color(p.muted);
            let own = own.hover_color(p.text).child(tickr_ui::icon(&picture(icon))).hint(hint);
            let own = own.press(act(move |app| job(app, id))).unfocusable().dim_until_hover();
            own.place(Place::Inset([None, Some(4.0), Some(right), None]))
        };
        let close = has_many.then(|| corner(icons::CLOSE, "Close chart", 4.0, App::close_pane));
        let hint = if self.is_maximized { "Show all charts (Alt+Enter)" } else { "Maximize chart (Alt+Enter)" };
        let maximize = has_many.then(|| corner(icons::MAXIMIZE, hint, 32.0, App::toggle_maximized));
        let frame = (has_many && !self.is_maximized && self.active_id() == id)
            .then(|| column().over().ring(p.accent).lets_through());
        let hint = pane.chart.hint();
        let sheet = hole(id).over().when(!hint.is_empty(), |n| n.hint(hint.to_string()));
        let replay = self.replay_view(pane).map(|view| {
            let is_picking = pane.replay.as_ref().is_some_and(crate::replay::Replay::is_picking);
            if is_picking {
                row().along(Along::Center).child(view).lets_through().place(Place::Inset([
                    Some(0.0),
                    None,
                    Some(0.0),
                    Some(44.0),
                ]))
            } else {
                view.place(crate::widgets::under())
            }
        });
        let dropping = self.dropping.as_ref().filter(|(_, own, _)| *own == id).map(|(symbol, _, zone)| {
            let (part, _) = crate::layouts::halves(crate::layouts::Cell { x: 0.0, y: 0.0, w: 1.0, h: 1.0 }, *zone);
            let ticker = ticker_of(symbol);
            let words = if *zone == crate::layouts::Zone::Center {
                format!("Show {ticker} here")
            } else {
                format!("New {ticker} chart")
            };
            let own = row().centered().round(6.0).thick_ring(p.accent, 2.0).back(p.accent.faded(0.16));
            let inset =
                [part.x * area.w, part.y * area.h, (1.0 - part.x - part.w) * area.w, (1.0 - part.y - part.h) * area.h];
            own.child(text(words).bold()).lets_through().place(Place::Inset(inset.map(Some)))
        });
        column()
            .place(Place::Inset([
                Some(area.x),
                Some(area.y),
                Some(self.size.0 - area.right()),
                Some(self.size.1 - area.bottom()),
            ]))
            .hover(|_| None)
            .cursor(Cursor::Arrow)
            .child(sheet)
            .child(legend(p, pane, hovered))
            .child(self.scale_view(pane))
            .maybe(self.strategy_view(pane))
            .maybe(replay)
            .maybe(self.failure_view(pane))
            .maybe(self.note_view(pane))
            .maybe(self.tip_view(pane, area))
            .maybe(maximize)
            .maybe(close)
            .maybe(frame)
            .maybe(dropping)
    }

    pub fn reset_view(&mut self, id: u64) {
        if let Some(pane) = self.pane_mut(id) {
            pane.chart.reset_view();
        }
    }
}

/// A list under a heading that scrolls when it is long.
pub fn scrolled(id: &str, child: View, most: f64) -> View {
    column().most_height(most).child(scroll(id, child))
}
