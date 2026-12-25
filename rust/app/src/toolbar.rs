//! The bar over the charts, and the drawing tools beside them.

use crate::act::act;
use crate::app::{App, Want, layout_of};
use crate::layouts::Layout;
use crate::menu::{Item, item, pick};
use crate::money::percent;
use crate::pane::Status;
use crate::settings::{SavedLayout, ToolGroup, save_layouts};
use crate::tools::{LONG_ICON, SHORT_ICON, TOOLS, icon_of, info_of};
use crate::widgets::{View, below, icon_button, icons, pic, usable};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use tickr_base::color::Color;
use tickr_base::interval::Interval;
use tickr_base::number::{fixed, format_price, price_precision};
use tickr_chart::drawing::{Kind, Pointer, Tool};
use tickr_chart::format::format_duration;
use tickr_chart::price_bars::Style;
use tickr_feed::Feed;
use tickr_feed::failover::Mode;
use tickr_feed::time::now;
use tickr_market::indices::index_info;
use tickr_market::phase::{Phase, extended_quote, headline, market_state};
use tickr_market::symbol::ticker_of;
use tickr_ui::{Icon, Place, Side, column, row, scroll, scroll_across, text};

pub const RAIL: f64 = 52.0;
pub const TOOLBAR: f64 = 44.0;
/// Narrower than this, buttons go without their words.
const NARROW: f64 = 1400.0;
/// Less wide than this there is no room for when the market closes either.
const TIGHT: f64 = 1200.0;

const INTERVALS: [(&str, &[&str]); 5] = [
    ("Trades", &["10T", "100T", "1000T"]),
    ("Seconds", &["1s", "5s", "10s", "15s", "30s"]),
    ("Minutes", &["1m", "3m", "5m", "10m", "15m", "30m", "45m"]),
    ("Hours", &["1h", "2h", "3h", "4h", "6h", "8h", "12h"]),
    ("Days", &["1d", "2d", "3d", "1w", "2w", "1M", "3M", "6M", "12M"]),
];

const LAYOUTS: [(&str, &[&str]); 3] = [
    ("1 to 3", &["1", "2v", "2h", "3", "3r", "3t", "3b", "3v", "3h"]),
    ("4 to 9", &["4", "5", "6", "7", "8", "9"]),
    ("10 to 16", &["10", "11", "12", "13", "14", "15", "16"]),
];

thread_local! {
    static LAYOUT_ICONS: RefCell<HashMap<String, Rc<Icon>>> = RefCell::default();
}

/// A small drawing of how charts lie in a layout.
fn layout_icon(layout: Layout) -> Rc<Icon> {
    let draw = || {
        let rect = |c: &crate::layouts::Cell| {
            let (x, y) = (1.0 + c.x * 20.0, 1.0 + c.y * 13.0);
            format!(r#"<rect x="{x}" y="{y}" width="{}" height="{}" rx="1" />"#, c.w * 20.0, c.h * 13.0)
        };
        let all: String = layout.def().cells.iter().map(rect).collect();
        Rc::new(Icon::new(&format!(r#"<svg viewBox="0 0 22 15">{all}</svg>"#)))
    };
    LAYOUT_ICONS.with(|all| all.borrow_mut().entry(layout.def().name.clone()).or_insert_with(draw).clone())
}

/// Every interval offered, by kind.
pub fn intervals() -> impl Iterator<Item = (&'static str, Vec<Interval>)> {
    INTERVALS.iter().map(|(name, all)| (*name, all.iter().filter_map(|i| Interval::exact(i)).collect()))
}

pub fn layouts() -> impl Iterator<Item = (&'static str, Vec<Layout>)> {
    LAYOUTS.iter().map(|(name, all)| (*name, all.iter().filter_map(|l| Layout::named(l)).collect()))
}

impl App {
    fn toggle_favorite(&mut self, interval: Interval) {
        let all = &mut self.settings.favorites;
        if all.contains(&interval) {
            all.retain(|i| *i != interval);
        } else {
            all.push(interval);
        }
        self.persist();
    }

    fn favorite_item(&self, interval: Interval) -> Item {
        let (verb, way) = if self.settings.favorites.contains(&interval) { ("Remove", "from") } else { ("Add", "to") };
        let label = format!("{verb} {} {way} toolbar", interval.label());
        item(label, move |app| app.toggle_favorite(interval)).into()
    }

    fn interval_items(&self) -> Vec<Item> {
        let pane = self.active();
        let own = pane.settings.interval;
        let choices = |(caption, all): (&'static str, Vec<Interval>)| {
            let choice = |i: Interval| {
                let supported = self.markets.supports(pane.symbol(), i);
                pick(i.label(), i == own, move |app| app.select_interval(i)).hint(i.name()).usable(supported)
            };
            Item::Choices { caption: caption.to_string(), all: all.into_iter().map(choice).collect(), closes: true }
        };
        let mut out: Vec<Item> = intervals().map(choices).collect();
        out.push(Item::Line);
        out.push(item("Custom interval…", |app| app.ask_interval("")).hint("Type a number").into());
        out.push(self.favorite_item(own));
        out
    }

    fn intervals_view(&self) -> View {
        let p = &self.palette;
        let pane = self.active();
        let own = pane.settings.interval;
        let mut shown = self.settings.favorites.clone();
        if !shown.contains(&own) {
            shown.push(own);
        }
        shown.sort_by_key(|i| (i.ms(), i.count));
        let one = |i: Interval| {
            let is_on = i == own;
            let button = row().height(26.0).pad_xy(8.0, 0.0).round(8.0).centered().figures();
            let button = button.color(if is_on { p.text } else { p.muted }).hover_color(p.text);
            let button = button.when(is_on, |n| n.back(p.active)).child(text(i.label())).hint(i.name());
            if !self.markets.supports(pane.symbol(), i) {
                return button.alpha(0.35);
            }
            button
                .press(act(move |app| app.select_interval(i)))
                .menu(move |x, y| act(move |app| app.open_menu(x, y, vec![app.favorite_item(i)])))
                .hover(move |at| at.map(|_| act(move |app| app.prefetch_once(None, Some(i)))))
        };
        row().pad(2.0).round(10.0).back(p.panel).ring(p.border).children(shown.into_iter().map(one))
    }

    /// Fetches a chart the pointer rests on, once.
    pub fn prefetch_once(&mut self, symbol: Option<&str>, interval: Option<Interval>) {
        let symbol = symbol.map_or_else(|| self.active().settings.symbol.clone(), str::to_string);
        let wanted = Some((symbol.clone(), interval));
        if self.panels.fetched != wanted {
            self.panels.fetched = wanted;
            self.prefetch(&symbol, interval);
        }
    }

    fn market_view(&self) -> Option<View> {
        let p = &self.palette;
        let pane = self.active();
        let sessions = pane.sessions.as_ref()?;
        let time = now();
        let state = market_state(sessions, time);
        let until = |t: i64| format_duration((t - time).max(0));
        let name = match state.phase {
            _ if state.holiday => "Holiday",
            Phase::Open => "Open",
            Phase::Pre => "Pre-market",
            Phase::Post => "After hours",
            Phase::Closed => "Closed",
        };
        let detail = match (state.phase, state.changes_at, state.next_open) {
            // Its place is needed for buttons, and the hint tells it too.
            _ if self.size.0 < TIGHT => String::new(),
            (Phase::Open, Some(at), _) => format!(" · closes in {}", until(at)),
            (_, _, Some(at)) if state.phase != Phase::Open => format!(" · opens in {}", until(at)),
            _ => String::new(),
        };
        let color = match state.phase {
            _ if state.holiday => Color::rgb(0x6cb6ff),
            Phase::Open => p.up,
            Phase::Pre | Phase::Post => Color::rgb(0xe0a030),
            Phase::Closed => p.muted,
        };
        let hint = match (state.phase, state.changes_at) {
            (Phase::Pre, Some(at)) => format!("Extended hours trading. Regular session opens in {}.", until(at)),
            (Phase::Post, Some(at)) => format!("Extended hours trading. Extended hours end in {}.", until(at)),
            (Phase::Open, _) => "US market open".to_string(),
            _ if state.holiday => "US market closed for a holiday".to_string(),
            _ => "US market closed".to_string(),
        };
        let dot = row().width(7.0).height(7.0).round(3.5).back(color);
        let own = row().gap(6.0).size(12.0).color(p.muted).figures();
        let own = own.child(row().gap(6.0).child(dot).child(text(format!("{name}{detail}"))).hint(hint));
        let quote = self.panels.quote(pane.symbol()).and_then(|t| extended_quote(sessions, t, time));
        let extended = quote.map(|q| {
            let delayed = if q.delayed { " (15 min)" } else { "" };
            let price = format_price(q.price, price_precision(q.price));
            let from = if q.label == "Pre-market" { "previous" } else { "regular" };
            let late = if q.delayed { ". IEX had no trade, so this is the full market 15 minutes ago" } else { "" };
            let change = format_price(q.change, price_precision(q.price));
            let sign = if q.change >= 0.0 { "+" } else { "" };
            let share = format!("{sign}{}%", fixed(q.change_percent, 2));
            let hint = format!("{}: {sign}{change} ({share}) from the {from} close{late}", q.label);
            row()
                .gap(4.0)
                .pads(0.0, 0.0, 0.0, 8.0)
                .line_left(p.border)
                .color(p.text)
                .child(text(format!("{}{delayed} {price}", q.label)))
                .child(text(share).bold().color(p.change(q.change)))
                .hint(hint)
        });
        Some(own.maybe(extended))
    }

    fn status_view(&self) -> View {
        let p = &self.palette;
        let pane = self.active();
        let is_closed = |s: &Vec<_>| market_state(s, now()).phase == Phase::Closed;
        let is_idle = pane.status == Status::Open && pane.sessions.as_ref().is_some_and(is_closed);
        let note = self.markets.source_note(pane.symbol());
        let words = match (pane.status, &note) {
            _ if is_idle => "Connected".to_string(),
            (Status::Open, Some(note)) => format!("Live {note}"),
            (Status::Open, None) => "Live".to_string(),
            (Status::Connecting, _) => "Connecting".to_string(),
            (Status::Unavailable, _) => "No data".to_string(),
            (Status::Closed, _) => "Offline".to_string(),
        };
        let hint = match &note {
            _ if is_idle => "Connected. Prices update when trading resumes.".to_string(),
            Some(note) if self.settings.crypto_source == Mode::Backup => {
                format!("Prices come {note}, as chosen in Chart settings.")
            }
            Some(note) => {
                format!("The usual source is unreachable, so prices come {note}, until it answers again.")
            }
            None => "Live data connection".to_string(),
        };
        let color = match pane.status {
            Status::Open if !is_idle => p.up,
            Status::Closed => p.down,
            _ => p.muted,
        };
        let dot = row().width(7.0).height(7.0).round(3.5).back(color);
        let own = row().height(30.0).pad_xy(8.0, 0.0).gap(6.0).round(6.0).size(12.0).color(p.muted);
        own.hover_back(p.hover).hover_color(p.text).child(dot).child(text(words)).hint(hint).press_at(|area| {
            let (x, y) = below(area);
            act(move |app| {
                let items =
                    vec![item("Alpaca keys…", App::open_keys).into(), item("Server health", App::open_health).into()];
                app.open_menu_by("status", Place::At(x, y), items);
            })
        })
    }

    pub fn toolbar(&self) -> View {
        let p = &self.palette;
        let pane = self.active();
        let id = pane.id;
        let is_wide = self.size.0 >= NARROW;
        let line = || row().width(1.0).height(20.0).back(p.border.faded(0.6));
        let spaced = |view: View| row().pad_xy(6.0, 0.0).child(view);
        let named = |markup: &'static str, name: &'static str, hint: &'static str| {
            let own = row().height(30.0).pad_xy(8.0, 0.0).gap(6.0).round(6.0).color(p.muted).hover_color(p.text);
            let words = is_wide.then(|| text(name));
            own.hover_back(p.hover).child(pic(markup)).maybe(words).hint(hint)
        };
        let symbol = index_info(pane.symbol()).map_or_else(|| ticker_of(pane.symbol()).to_string(), |i| i.alias.into());
        let search = row().height(30.0).pad_xy(10.0, 0.0).gap(6.0).round(6.0).ring(p.border).hover_back(p.hover);
        let search = search.child(pic(icons::SEARCH)).child(text(symbol).heavy().most_width(140.0));
        let search = search.hint("Search symbol (start typing anywhere)").press(act(|app| app.search_symbol("")));
        let more = row().width(24.0).height(30.0).centered().round(6.0).color(p.muted).hover_color(p.text);
        let more = more.hover_back(p.hover).child(pic(icons::DOWN)).hint("More intervals (or type a number)");
        let more = more.press_at(|area| {
            let (x, y) = below(area);
            act(move |app| app.open_menu_by("intervals", Place::At(x, y), app.interval_items()))
        });
        let styles = Style::ALL.map(|(style, _, name)| (style, name.to_string())).to_vec();
        let style = crate::widgets::select(p, "chart-type", styles, &pane.settings.style, move |app, style| {
            app.set_style(id, style);
        });
        let style = style.height(30.0).round(6.0).ring(Color(0)).back(Color(0)).hover_back(p.hover);
        let open = self.open_layout();
        let layout_hint = match (self.unsaved, open) {
            (0, Some(open)) => format!("Chart layout: {}", open.name),
            (0, None) => "Chart layout".to_string(),
            _ => "Chart layout · unsaved changes (Ctrl+S saves them)".to_string(),
        };
        let layout = row().height(30.0).pad_xy(8.0, 0.0).gap(6.0).round(6.0).color(p.muted).hover_color(p.text);
        let layout = layout
            .hover_back(p.hover)
            .child(pic(icons::LAYOUT))
            .maybe(open.map(|l| text(l.name.clone()).most_width(140.0)))
            .maybe((self.unsaved > 0).then(|| row().width(6.0).height(6.0).round(3.0).back(p.accent)))
            .hint(layout_hint)
            .press_at(|area| {
                let (x, y) = below(area);
                act(move |app| app.open_menu_by("layout", Place::At(x, y), app.layout_items()))
            });
        let snapshot = icon_button(p, icons::CAMERA, "Snapshot and export (Alt+S saves an image)", act(|_| {}));
        let snapshot = snapshot.press_at(|area| {
            let (x, y) = below(area);
            act(move |app| app.open_menu_by("export", Place::At(x, y), app.export_items()))
        });
        let is_replaying = pane.is_replaying();
        let replay = named(icons::REPLAY, "Replay", "Bar replay").press(act(move |app| app.toggle_replay(id)));
        let compare = named(icons::COMPARE, "Compare", "Compare or add symbol").press(act(App::compare_symbol));
        let heat = named(
            icons::HEATMAP,
            "Heatmap",
            "Market heatmap: the biggest symbols, sized by volume and coloured by change",
        );
        let sidebar = icon_button(p, icons::SIDEBAR, "Toggle watchlist", act(App::toggle_sidebar));
        let left = row()
            .gap(4.0)
            .child(row().pads(0.0, 8.0, 0.0, 0.0).child(text("tickr").size(14.0).heavy().hint(self.version.clone())))
            .child(search)
            .child(spaced(line()))
            .child(self.intervals_view())
            .child(more)
            .child(spaced(line()))
            .child(style)
            .child(named(icons::STUDIES, "Indicators", "Indicators (/)").press(act(|app| app.open_studies(None))))
            .child(snapshot)
            .child(layout)
            .child(replay.when(is_replaying, |n| n.back(p.active).color(p.text)))
            .child(compare)
            .child(heat.press(act(App::open_heatmap)));
        let right = row()
            .gap(4.0)
            .maybe(self.market_view().map(|v| row().pads(0.0, 8.0, 0.0, 0.0).child(v)))
            .child(self.status_view())
            .child(sidebar.when(self.settings.has_sidebar, |n| n.color(p.text)))
            .child(icon_button(p, icons::THEME, "Toggle theme", act(App::toggle_theme)));
        let own = row().height(TOOLBAR).pad_xy(10.0, 0.0).gap(4.0).back(p.back).line_below(p.border);
        own.child(scroll_across("toolbar", left).grow().shrink()).child(right)
    }

    pub fn toggle_theme(&mut self) {
        self.settings.is_dark = !self.settings.is_dark;
        self.palette = tickr_ui::Palette::new(self.settings.is_dark);
        let (is_dark, look) = (self.settings.is_dark, self.settings.look);
        self.panes.iter_mut().for_each(|p| p.chart.set_look(is_dark, look));
        self.persist();
    }

    pub fn open_layout(&self) -> Option<&SavedLayout> {
        self.settings.current_layout.as_ref().and_then(|id| self.layouts.iter().find(|l| l.id == *id))
    }

    fn use_desk(&mut self, desk: crate::settings::Desk, layout: Option<String>) {
        self.settings.current_layout = layout;
        self.settings.desk = desk;
        self.panes.iter().map(|p| p.id).collect::<Vec<u64>>().into_iter().for_each(|id| self.keep_bars(id));
        self.rebuild_panes();
    }

    pub fn use_layout(&mut self, id: &str) {
        if self.settings.current_layout.as_deref() == Some(id) {
            return;
        }
        self.persist();
        let Some(target) = self.layouts.iter().find(|l| l.id == id).cloned() else { return };
        let unsaved = self.open_layout().is_none().then(|| self.settings.desk.clone());
        self.use_desk(target.desk.clone(), Some(target.id.clone()));
        if let Some(unsaved) = unsaved {
            self.undo_toast(&format!("Opened {}", target.name), move |app| {
                if app.settings.current_layout.as_ref() == Some(&target.id) {
                    app.use_desk(unsaved.clone(), None);
                }
            });
        }
    }

    fn save_layout_as(&mut self) {
        let usual = self.open_layout().map_or("My layout".to_string(), |l| format!("{} copy", l.name));
        self.ask_words("Save layout as", &usual, "Save", |app, name| {
            let layout = layout_of(app, name);
            app.settings.current_layout = Some(layout.id.clone());
            app.layouts.push(layout);
            app.persist();
            app.toast(&format!("Saved layout {name}"), "Changes save to it automatically while it is open.");
        });
    }

    fn rename_layout(&mut self, id: String, name: &str) {
        self.ask_words("Rename layout", name, "Save", move |app, name| {
            if let Some(own) = app.layouts.iter_mut().find(|l| l.id == id) {
                own.name = name.to_string();
            }
            app.persist();
        });
    }

    fn delete_layout(&mut self, id: &str) {
        let Some(at) = self.layouts.iter().position(|l| l.id == id) else { return };
        let removed = self.layouts.remove(at);
        if self.settings.current_layout.as_deref() == Some(id) {
            self.settings.current_layout = None;
        }
        save_layouts(&self.store, &self.layouts);
        self.persist();
        self.undo_toast(&format!("Deleted layout {}", removed.name), move |app| {
            if !app.layouts.iter().any(|l| l.id == removed.id) {
                let at = at.min(app.layouts.len());
                app.layouts.insert(at, removed.clone());
                save_layouts(&app.store, &app.layouts);
                app.changed_settings();
            }
        });
    }

    pub fn save_to_devices(&mut self) {
        self.sync.save();
        self.toast("Saved", "Your other devices get these changes.");
    }

    fn layout_items(&self) -> Vec<Item> {
        let own = &self.settings.current_layout;
        let saved = |l: &SavedLayout| {
            let id = l.id.clone();
            let is_open = own.as_ref() == Some(&l.id);
            item(l.name.clone(), move |app| app.use_layout(&id)).checked(is_open).into()
        };
        let mut out: Vec<Item> = self.layouts.iter().map(saved).collect();
        out.push(item("Save layout as…", App::save_layout_as).into());
        if let Some(open) = self.open_layout() {
            let (id, name, gone) = (open.id.clone(), open.name.clone(), open.id.clone());
            let words = format!("Rename {name}…");
            out.push(item(words, move |app| app.rename_layout(id.clone(), &name)).into());
            out.push(item(format!("Delete {}", open.name), move |app| app.delete_layout(&gone)).danger().into());
        }
        if self.sync.is_available() {
            let is_automatic = self.sync.is_automatic();
            let auto = item("Auto-save", move |app| app.sync.set_automatic(!is_automatic)).checked(is_automatic);
            let save = item("Save", App::save_to_devices).hint("Ctrl+S").usable(!is_automatic);
            out.extend([Item::Line, auto.into(), save.into()]);
        }
        out.push(Item::Line);
        for (caption, all) in layouts() {
            let choice = |l: Layout| {
                let is_on = l == self.settings.desk.layout;
                pick("", is_on, move |app| app.set_layout(l)).icon(layout_icon(l)).hint(l.def().title.clone())
            };
            let all = all.into_iter().map(choice).collect();
            out.push(Item::Choices { caption: caption.to_string(), all, closes: true });
        }
        out.push(Item::Line);
        let links = self.settings.desk.links;
        out.push(item("Sync symbol across charts", App::toggle_symbol_link).checked(links.symbol).into());
        out.push(item("Sync crosshair across charts", App::toggle_crosshair_link).checked(links.crosshair).into());
        out.push(item("Sync interval across charts", App::toggle_interval_link).checked(links.interval).into());
        out.push(item("Sync date range across charts", App::toggle_time_link).checked(links.time).into());
        out
    }

    fn toggle_symbol_link(&mut self) {
        self.settings.desk.links.symbol = !self.settings.desk.links.symbol;
        self.persist();
        if self.settings.desk.links.symbol {
            let symbol = self.active().settings.symbol.clone();
            let others: Vec<u64> = self.panes.iter().filter(|p| p.settings.symbol != symbol).map(|p| p.id).collect();
            others.into_iter().for_each(|id| self.set_symbol(id, &symbol));
        }
    }

    fn toggle_crosshair_link(&mut self) {
        self.settings.desk.links.crosshair = !self.settings.desk.links.crosshair;
        self.persist();
        self.panes.iter_mut().for_each(|p| p.chart.set_synced(None));
    }

    fn toggle_interval_link(&mut self) {
        self.settings.desk.links.interval = !self.settings.desk.links.interval;
        self.persist();
        self.select_interval(self.active().settings.interval);
    }

    fn toggle_time_link(&mut self) {
        self.settings.desk.links.time = !self.settings.desk.links.time;
        self.persist();
        if self.settings.desk.links.time {
            let ((from, to), id) = (self.active().chart.view(), self.active_id());
            self.panes.iter_mut().filter(|p| p.id != id).for_each(|p| p.chart.show_range(from, to));
        }
    }

    pub fn export_items(&self) -> Vec<Item> {
        vec![
            item("Download chart image", App::save_picture).hint("Alt+S").into(),
            item("Copy chart image", App::copy_picture).into(),
            item("Export chart data (CSV)", App::export_bars).into(),
            Item::Line,
            item("Back up everything…", App::back_up).into(),
            item("Restore from backup…", App::ask_backup).into(),
            Item::Line,
            item("Quit tickr", App::quit).hint("Alerts stop too").into(),
        ]
    }

    /// Names the window after what is on the active chart.
    pub fn tell_title(&mut self) {
        let pane = self.active();
        let Some(close) = pane.last_price() else { return };
        let (price, change) = headline(close, self.panels.quote(pane.symbol()));
        let arrow = if change >= 0.0 { "▲" } else { "▼" };
        let moved = if change.is_finite() { format!(" {arrow} {}", percent(change)) } else { String::new() };
        let price = format_price(price, price_precision(price));
        let title = format!("{} {price}{moved} · tickr", ticker_of(pane.symbol()));
        if title != self.panels.title {
            self.panels.title.clone_from(&title);
            self.wants.push(Want::Title(title));
        }
    }

    // Drawing tools

    pub fn select_tool(&mut self, tool: Tool) {
        if !tool.is_pointer() && tool != Tool::Zoom && self.settings.drawings_hidden {
            self.show_drawings(true);
        }
        if let Some(info) = info_of(tool).filter(|_| tool != Tool::Zoom) {
            let own = &mut self.settings.tools[info.group as usize];
            if *own != tool {
                *own = tool;
                self.persist();
            }
        }
        self.active_mut().chart.set_tool(tool);
    }

    pub fn show_drawings(&mut self, is_on: bool) {
        self.settings.drawings_hidden = !is_on;
        self.persist();
        self.panes.iter_mut().for_each(|p| p.chart.show_drawings(is_on));
    }

    fn toggle_magnet(&mut self) {
        self.settings.magnet = !self.settings.magnet;
        let is_on = self.settings.magnet;
        self.persist();
        self.panes.iter_mut().for_each(|p| p.chart.set_magnet(is_on));
    }

    pub fn clear_drawings(&mut self, id: u64) {
        let Some(pane) = self.pane_mut(id) else { return };
        let count = pane.chart.removable_drawings();
        if count == 0 {
            return;
        }
        let locked = pane.chart.drawings().len() - count;
        pane.chart.clear_drawings();
        let kept = if locked > 0 { format!(", kept {locked} locked") } else { String::new() };
        let title = format!("Removed {count} drawing{}{kept}", if count == 1 { "" } else { "s" });
        self.undo_toast(&title, move |app| {
            if let Some(pane) = app.pane_mut(id).filter(|p| p.chart.removable_drawings() == 0) {
                pane.chart.undo();
            }
        });
    }

    pub fn rail(&self) -> View {
        let p = &self.palette;
        let chart = &self.active().chart;
        let active = chart.tool();
        let big = |markup: &'static str, is_on: bool| {
            let own = row().width(36.0).height(36.0).centered().round(6.0).hover_color(p.text).hover_back(p.hover);
            let own = own.color(if is_on { p.text } else { p.muted }).when(is_on, |n| n.back(p.active));
            own.child(pic(markup).height(18.0))
        };
        let group = |(k, (group, _, _)): (usize, &(ToolGroup, &str, Tool))| {
            let tool = self.settings.tools[k];
            let Some(info) = info_of(tool) else { return row() };
            let hint = if info.key.is_empty() { info.label.into() } else { format!("{} ({})", info.label, info.key) };
            let own = big(info.icon, tool == active).hint(hint).press(act(move |app| app.select_tool(tool)));
            let more = match group {
                ToolGroup::Cursor => "Cursors, zoom and eraser",
                ToolGroup::Line => "More line tools",
                ToolGroup::Shape => "More shapes",
                ToolGroup::Fib => "More Fibonacci and Gann tools",
                ToolGroup::Pattern => "More patterns",
                ToolGroup::Measure => "More measuring tools",
                ToolGroup::Note => "More text tools",
            };
            let group = *group;
            let corner = row().width(14.0).height(14.0).centered().round(4.0).color(p.muted).hover_color(p.text);
            let corner = corner.hover_back(p.hover).child(pic(icons::CORNER).height(6.0)).hint(more);
            let corner = corner.place(Place::Inset([None, None, Some(0.0), Some(0.0)])).unfocusable();
            let corner = corner.press_at(move |area| {
                act(move |app| {
                    let own = TOOLS.iter().filter(|t| t.group == group);
                    let items = own.flat_map(|t| {
                        let tool = t.tool();
                        let head = (!t.section.is_empty()).then(|| Item::Heading(t.section.to_string()));
                        let entry = item(t.label, move |app| app.select_tool(tool)).hint(t.key).icon(t.icon);
                        head.into_iter().chain([entry.into()])
                    });
                    let items = items.collect();
                    app.open_menu_by(more, Place::Near(area, Side::Right), items);
                })
            });
            column().width(36.0).height(36.0).child(own).child(corner)
        };
        let position = |kind: Kind, markup: &'static str, hint: &'static str| {
            let tool = Tool::Draw(kind);
            big(markup, active == tool).hint(hint).press(act(move |app| app.select_tool(tool)))
        };
        let line = || row().width(22.0).height(1.0).back(p.border);
        let spaced = || column().pad_xy(0.0, 4.0).child(line());
        let is_hidden = self.settings.drawings_hidden;
        let hide = if is_hidden { "Show all drawings" } else { "Hide all drawings" };
        let id = self.active_id();
        let tools = column()
            .gap(2.0)
            .across(tickr_ui::Across::Center)
            .children(ToolGroup::ALL.iter().enumerate().map(group))
            .child(position(Kind::Long, LONG_ICON, "Long position (Alt+L)"))
            .child(position(Kind::Short, SHORT_ICON, "Short position (Alt+K)"))
            .child(spaced())
            .child(
                big(icons::MAGNET, self.settings.magnet)
                    .hint("Magnet: snap to open/high/low/close")
                    .press(act(App::toggle_magnet)),
            )
            .child(big(icons::EYE, is_hidden).hint(hide).press(act(move |app| app.show_drawings(is_hidden))))
            .child(spaced())
            .child(usable(
                big(icons::UNDO, false).hint("Undo (Ctrl+Z)").press(act(|app| app.active_mut().chart.undo())),
                chart.can_undo(),
            ))
            .child(usable(
                big(icons::REDO, false).hint("Redo (Ctrl+Shift+Z)").press(act(|app| app.active_mut().chart.redo())),
                chart.can_redo(),
            ));
        let clear = big(icons::BIN, false).hint("Remove all drawings").press(act(move |app| app.clear_drawings(id)));
        let clear = usable(clear, chart.removable_drawings() > 0);
        let own = column().width(RAIL).pad_xy(0.0, 6.0).back(p.back).line_right(p.border);
        own.child(scroll("rail", tools).grow().shrink()).child(row().centered().child(clear))
    }

    /// Goes back to the plain crosshair.
    pub fn drop_tool(&mut self) {
        self.active_mut().chart.set_tool(Tool::Pointer(Pointer::Cross));
    }
}

/// How a tool looks in lists.
pub fn tool_picture(tool: Tool) -> View {
    pic(icon_of(tool))
}
