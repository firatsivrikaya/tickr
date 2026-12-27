//! The app: everything that is open, and what can be done with it. It never touches a window; what it wants of one goes
//! out in `wants`.

use crate::act::{Act, Job, Mail, act};
use crate::alerting::Alerting;
use crate::books::Books;
use crate::layouts::{
    Axis, Cell, Layout, Zone as DropZone, dividers, move_divider, place_cells, plan_close, plan_drop,
};
use crate::menu::Menu;
use crate::objects::Objects;
use crate::pane::{Pane, Reached};
use crate::panels::Panels;
use crate::screener::Screener;
use crate::scripts::Library;
use crate::settings::{PaneSettings, SavedLayout, Settings, Template, load_layouts, load_templates, save_layouts};
use crate::store::{self, Store};
use crate::sync::{SettingsSync, Synced};
use crate::trades::TradeBook;
use crate::watch::Watch;
use crate::widgets::View;
use std::any::Any;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};
use tickr_base::json::Json;
use tickr_chart::chart::News;
use tickr_chart::drawing::{Pointer, Tool, new_id};
use tickr_client::charts::Charts;
use tickr_client::markets::Markets;
use tickr_client::server::Server;
use tickr_feed::time::now;
use tickr_feed::{Feed, Following};
use tickr_market::symbol::{Market, market_of, ticker_of};
use tickr_paint::Fonts;
use tickr_ui::{Key, Mods, Palette, Place, Rect};

/// What is done with the clipboard's words.
pub type OnPaste = Box<dyn FnOnce(&mut App, String)>;

/// Something the window is to do.
pub enum Want {
    Copy(String),
    CopyPicture {
        width: usize,
        height: usize,
        pixels: Vec<u32>,
    },
    /// The clipboard's words, for whoever asked.
    Paste(OnPaste),
    Title(String),
    /// The same, for the field that has the keys.
    PasteHere,
    /// Puts what is typed next after the words there are, instead of in their place.
    CaretToEnd,
    /// Takes the keys away from what is typed in.
    Blur,
    ScrollTo(&'static str, f64),
    /// Further than it is, unless it is at its top.
    ScrollOn(&'static str, f64),
    /// Gives the keys to a field.
    Focus(&'static str),
    /// Puts the caret of a field at a line and a column, both from one.
    CaretTo(&'static str, usize, usize),
    /// Everything has to be painted anew.
    Repaint,
    /// Starts anew with what is in the file, without writing what is remembered now over it.
    Restart,
    Quit,
}

/// A window over the app's own.
pub trait Dialog: Any {
    fn view(&self, app: &App) -> View;

    /// A key no field took. False for one it doesn't care about.
    fn key(&mut self, _app: &mut App, _key: &Key, _mods: Mods) -> bool {
        false
    }

    /// How far down it is. None for the middle.
    fn top(&self) -> Option<f64> {
        Some(72.0)
    }

    /// Where it is, when that isn't the middle.
    fn place(&self) -> Option<Place> {
        None
    }

    fn closed(&mut self, _app: &mut App) {}
}

struct Opened {
    id: u64,
    /// Away while something is done with it.
    dialog: Option<Box<dyn Dialog>>,
}

pub struct Toast {
    pub id: u64,
    pub title: String,
    pub body: String,
    pub on: Option<Act>,
    pub is_undo: bool,
}

struct Timer {
    at: Instant,
    name: &'static str,
    job: Box<dyn FnOnce(&mut App)>,
}

pub struct App {
    pub version: String,
    pub store: Store,
    pub settings: Settings,
    pub fonts: Arc<Fonts>,
    pub palette: Palette,
    pub markets: Arc<Markets>,
    pub charts: Arc<Charts>,
    pub scripts: Arc<Library>,
    pub mail: Mail,
    pub panes: Vec<Pane>,
    pub layouts: Vec<SavedLayout>,
    pub templates: Vec<Template>,
    pub alerting: Alerting,
    pub books: Books,
    pub panels: Panels,
    pub sync: Arc<SettingsSync>,
    pub unsaved: usize,
    pub watch: Watch,
    pub objects: Objects,
    pub screener: Screener,
    pub paper_form: crate::paper_form::PaperForm,
    pub ladder: crate::ladder::Ladder,
    pub info: crate::info::Info,
    pub options: crate::options::OptionsHeld,
    pub yields: crate::yields::YieldsHeld,
    /// The years that were hidden in a symbol's seasonals.
    pub hidden_years: HashMap<String, std::collections::HashSet<i64>>,
    pub portfolio: crate::portfolio::PortfolioPanel,
    pub journal: crate::journal::Journal,
    pub menu: Option<Menu>,
    pub toasts: Vec<Toast>,
    pub wants: Vec<Want>,
    /// How large the window is, and where charts are in it.
    pub size: (f64, f64),
    pub charts_area: Rect,
    /// Whether the chart worked with has all the room.
    pub is_maximized: bool,
    /// Where a line between charts was when it was taken hold of.
    pub split_from: f64,
    /// The words in the field for a number that is being typed in, and its name.
    pub typed: Option<(String, String)>,
    /// What is held down besides the pointer.
    pub mods: Mods,
    /// Where the nodes are that something has to know the place of, by their names.
    pub spots: HashMap<String, Rect>,
    /// The indicator the pointer is on in a chart's legend.
    pub legend_at: Option<(u64, String)>,
    pub writing: Option<crate::chart_view::Writing>,
    /// A symbol on its way to a chart, where it is and what would become of it there.
    pub dropping: Option<(String, u64, DropZone)>,
    dialogs: Vec<Opened>,
    timers: Vec<Timer>,
    jobs: Receiver<Job>,
    next_id: u64,
    _sources: Following,
    /// Goes up when anything may look different.
    pub changes: u64,
}

pub struct Places {
    /// Where the app remembers things.
    pub data: PathBuf,
    /// Where it keeps what can be loaded again.
    pub cache: PathBuf,
    pub server: String,
}

/// How narrow and how low charts can be made.
const LEAST_PANE: (f64, f64) = (160.0, 110.0);
const TOAST: Duration = Duration::from_secs(10);
const UNDO_TOAST: Duration = Duration::from_secs(8);
const SAVE: Duration = Duration::from_millis(400);
const SAVE_BARS: Duration = Duration::from_secs(10);
const LOOK_AT_MARKET: Duration = Duration::from_secs(30);
const WARM_UP: Duration = Duration::from_millis(1500);

impl App {
    pub fn new(places: &Places, fonts: Arc<Fonts>, is_dark: bool, wake: Arc<dyn Fn() + Send + Sync>) -> App {
        let store = Store::open(&places.data.join("settings.json"));
        let settings = Settings::load(&store, is_dark);
        let (sender, jobs) = channel();
        let mail = Mail::new(sender, wake);
        let server = Server::at(&places.server);
        let keeper = store.clone();
        let keep = move |calendar: &Json| {
            keeper.write(store::CALENDAR, calendar);
        };
        let markets = Markets::new(server.clone(), store.read(store::CALENDAR), keep);
        markets.crypto.set_mode(settings.crypto_source);
        let charts = Arc::new(Charts::new(markets.clone(), &places.cache.join("charts")));
        let scripts = Arc::new(Library::new(store.clone()));
        let told = mail.clone();
        let tell = Box::new(move |news| told.post(move |app: &mut App| app.synced(news)));
        let sync = SettingsSync::new(store.clone(), markets.stream.clone(), server.clone(), tell);
        let changed = mail.clone();
        let on_trades = Box::new(move || changed.post(App::trades_changed));
        let trades = TradeBook::new(store.clone(), markets.stream.clone(), server, on_trades);
        let moved = mail.clone();
        let sources = markets.on_source_change(Arc::new(move || moved.post(App::source_changed)));
        fonts.use_system(settings.has_system_font);
        let mut app = App {
            version: format!("tickr {}", crate::update::version()),
            palette: Palette::new(settings.is_dark),
            alerting: Alerting::load(&store),
            books: Books::new(trades, &store),
            panels: Panels::load(&store),
            watch: Watch::load(&store),
            objects: Objects::default(),
            screener: Screener::load(&store, &*scripts),
            paper_form: Default::default(),
            ladder: Default::default(),
            info: crate::info::Info::load(&store),
            hidden_years: HashMap::new(),
            options: Default::default(),
            yields: Default::default(),
            portfolio: crate::portfolio::PortfolioPanel::load(&store),
            journal: crate::journal::Journal::load(&store),
            layouts: load_layouts(&store),
            templates: load_templates(&store),
            store,
            settings,
            fonts,
            markets,
            charts,
            scripts,
            mail,
            panes: Vec::new(),
            sync,
            unsaved: 0,
            menu: None,
            toasts: Vec::new(),
            wants: Vec::new(),
            size: (1280.0, 800.0),
            charts_area: Rect::default(),
            is_maximized: false,
            split_from: 0.0,
            typed: None,
            mods: Mods::default(),
            spots: HashMap::new(),
            legend_at: None,
            writing: None,
            dropping: None,
            dialogs: Vec::new(),
            timers: Vec::new(),
            jobs,
            next_id: 0,
            _sources: sources,
            changes: 0,
        };
        app.build_panes();
        app
    }

    /// Begins to follow what the server knows. Charts have begun already.
    pub fn start(&mut self) {
        tickr_feed::time::apart(Fonts::prepare);
        self.connect_alerts();
        self.connect_paper();
        self.books.trades.sync();
        self.load_splits();
        self.sync.catch_up();
        self.look_at_market();
        self.save_bars();
        self.panel_shown();
        self.follow_quotes();
        self.move_if_due();
    }

    pub fn new_id(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id
    }

    // Time

    /// Does something later.
    pub fn later(&mut self, wait: Duration, job: impl FnOnce(&mut App) + 'static) {
        self.timers.push(Timer { at: Instant::now() + wait, name: "", job: Box::new(job) });
    }

    /// Does something later, in the place of what waits under the same name.
    pub fn after(&mut self, name: &'static str, wait: Duration, job: impl FnOnce(&mut App) + 'static) {
        self.timers.retain(|t| t.name != name);
        self.timers.push(Timer { at: Instant::now() + wait, name, job: Box::new(job) });
    }

    pub fn has_timer(&self, name: &str) -> bool {
        self.timers.iter().any(|t| t.name == name)
    }

    pub fn cancel_timer(&mut self, name: &'static str) {
        self.timers.retain(|t| t.name != name);
    }

    /// When something is due.
    pub fn next_timer(&self) -> Option<Instant> {
        let charts = self.panes.iter().flat_map(|p| [p.chart.next_tip(), p.chart.next_touch()]).flatten();
        self.timers.iter().map(|t| t.at).chain(charts).min()
    }

    /// Does all that has come and all that is due. Whether there was any.
    pub fn work(&mut self) -> bool {
        let mut has_worked = false;
        while let Ok(job) = self.jobs.try_recv() {
            job(self);
            has_worked = true;
        }
        let time = Instant::now();
        while let Some(k) = self.timers.iter().position(|t| t.at <= time) {
            let timer = self.timers.remove(k);
            (timer.job)(self);
            has_worked = true;
        }
        for pane in &mut self.panes {
            if pane.chart.next_tip().is_some_and(|at| at <= time) {
                pane.chart.retip();
                has_worked = true;
            }
            if pane.chart.next_touch().is_some_and(|at| at <= time) {
                pane.chart.check_touch(time);
                has_worked = true;
            }
        }
        has_worked |= self.hear_charts();
        self.changes += u64::from(has_worked);
        has_worked
    }

    // What is remembered

    /// Remembers how everything is now.
    pub fn persist(&mut self) {
        self.settings.desk.panes = self.panes.iter().map(|p| p.settings.clone()).collect();
        self.settings.save(&self.store);
        if let Some(open) = &self.settings.current_layout
            && let Some(saved) = self.layouts.iter_mut().find(|l| l.id == *open)
        {
            saved.updated = now() as f64;
            saved.desk = self.settings.desk.clone();
            save_layouts(&self.store, &self.layouts);
        }
        self.changed_settings();
    }

    /// Something that goes to the person's other devices was written.
    pub fn changed_settings(&mut self) {
        self.sync.touched();
        self.save_soon();
    }

    pub fn save_soon(&mut self) {
        self.after("save", SAVE, App::save_now);
    }

    pub fn save_now(&mut self) {
        let store = self.store.clone();
        if !store.is_stale() {
            return;
        }
        self.mail.ask(
            move || store.save().err().map(|e| e.to_string()),
            |app, failed| {
                if let Some(e) = failed {
                    app.toast("Couldn’t save your change", &format!("{e}. It’s only kept until tickr closes."));
                }
            },
        );
    }

    fn save_bars(&mut self) {
        for (of, bars) in self.panes.iter().filter_map(Pane::open_chart) {
            let (charts, of, bars) = (self.charts.clone(), of.clone(), bars.to_vec());
            tickr_feed::time::apart(move || charts.save(&of, &bars));
        }
        self.after("bars", SAVE_BARS, App::save_bars);
    }

    /// Puts everything away before the app closes.
    pub fn close(&mut self) {
        for (of, bars) in self.panes.iter().filter_map(Pane::open_chart) {
            self.charts.save(of, bars);
        }
        if self.store.is_stale() {
            let _ = self.store.save();
        }
    }

    /// Ends the server too, which goes on when only the window closes.
    pub fn quit(&mut self) {
        let stop = |app: &mut App| {
            app.mail.ask(crate::launch::stop_server, |app, ()| app.wants.push(Want::Quit));
        };
        if self.alerting.alerts.iter().any(|a| a.active) {
            let note = "Your alerts don’t fire until you open tickr again. Close only the window to keep them going.";
            self.ask_sure("Quit tickr?", note, "Quit", stop);
        } else {
            stop(self);
        }
    }

    fn synced(&mut self, news: Synced) {
        match news {
            Synced::Unsaved(count) => self.unsaved = count,
            Synced::Took(keys) => {
                self.reload_settings();
                if keys.iter().any(|k| k == store::SCRIPTS) {
                    self.scripts.reload();
                    self.rebuild_scripts();
                }
                self.save_soon();
            }
        }
    }

    /// Takes over settings that were changed from elsewhere, leaving charts that didn't change as they are.
    pub fn reload_settings(&mut self) {
        let next = Settings::load(&self.store, self.settings.is_dark);
        let is_same_desk = next.desk == self.settings.desk;
        self.settings = next;
        self.layouts = load_layouts(&self.store);
        self.templates = load_templates(&self.store);
        self.watch = std::mem::take(&mut self.watch).with_flags(&self.store);
        self.palette = Palette::new(self.settings.is_dark);
        self.markets.crypto.set_mode(self.settings.crypto_source);
        if !is_same_desk {
            self.rebuild_panes();
        }
        let ids: Vec<(u64, String)> = self.panes.iter().map(|p| (p.id, p.settings.symbol.clone())).collect();
        for (id, symbol) in ids {
            let drawings = crate::settings::load_drawings(&self.store, &symbol);
            if let Some(pane) = self.pane_mut(id).filter(|p| p.chart.drawings() != drawings) {
                pane.chart.set_drawings(drawings);
            }
            self.prepare(id);
        }
        self.follow_quotes();
    }

    // Charts

    pub fn active(&self) -> &Pane {
        &self.panes[self.settings.desk.active.min(self.panes.len() - 1)]
    }

    pub fn active_mut(&mut self) -> &mut Pane {
        let k = self.settings.desk.active.min(self.panes.len() - 1);
        &mut self.panes[k]
    }

    pub fn active_id(&self) -> u64 {
        self.active().id
    }

    fn add_pane(&mut self, settings: PaneSettings) -> Pane {
        let id = self.new_id();
        Pane::new(id, settings, &self.fonts, self.scripts.clone(), &self.mail)
    }

    /// Gives a chart what all of them share.
    pub fn prepare(&mut self, id: u64) {
        let s = self.settings.clone();
        let Some(pane) = self.pane_mut(id) else { return };
        let zone = pane.zone(s.zone);
        pane.chart.set_look(s.is_dark, s.look);
        pane.chart.set_magnet(s.magnet);
        pane.chart.set_lifts_drawing(s.lifts_drawing);
        pane.chart.set_drawing_styles(s.drawing_styles);
        pane.chart.show_drawings(!s.drawings_hidden);
        pane.chart.set_volume_shown(s.volume);
        pane.chart.set_zone(zone);
        pane.count_down(s.countdown);
        pane.chart.now = now();
    }

    /// Makes as many charts as the layout has, keeping those there are.
    fn build_panes(&mut self) {
        let wanted = self.settings.desk.layout.count();
        self.is_maximized = false;
        self.panes.truncate(wanted);
        let mut added = Vec::new();
        while self.panes.len() < wanted {
            let k = self.panes.len();
            let stored = self.settings.desk.panes.get(k).cloned();
            let settings = stored.unwrap_or_else(|| self.active().settings.clone());
            let pane = self.add_pane(settings);
            added.push(pane.id);
            self.panes.push(pane);
        }
        self.settings.desk.active = self.settings.desk.active.min(wanted - 1);
        for id in added {
            self.prepare(id);
            self.load(id, false);
        }
        self.persist();
    }

    /// Makes all charts anew from the settings.
    pub fn rebuild_panes(&mut self) {
        let before = std::mem::take(&mut self.panes);
        drop(before);
        self.build_panes();
        self.symbol_shown(self.active_id());
    }

    pub fn set_layout(&mut self, layout: Layout) {
        if self.settings.desk.layout != layout {
            self.settings.desk.splits = None;
        }
        self.settings.desk.layout = layout;
        self.build_panes();
    }

    pub fn activate(&mut self, id: u64) {
        let Some(k) = self.panes.iter().position(|p| p.id == id) else { return };
        if k == self.settings.desk.active {
            return;
        }
        self.settings.desk.active = k;
        for pane in self.panes.iter_mut().filter(|p| p.id != id) {
            if !pane.chart.tool().is_pointer() {
                pane.chart.set_tool(Tool::Pointer(Pointer::Cross));
            }
        }
        self.persist();
        self.symbol_shown(id);
    }

    /// Puts charts in this order in a layout.
    fn arrange(&mut self, layout: Layout, order: &[u64], active: u64) {
        let mut held = std::mem::take(&mut self.panes);
        for id in order {
            if let Some(k) = held.iter().position(|p| p.id == *id) {
                self.panes.push(held.remove(k));
            }
        }
        self.settings.desk.layout = layout;
        self.settings.desk.splits = None;
        self.is_maximized = false;
        self.settings.desk.active = self.panes.iter().position(|p| p.id == active).unwrap_or(0);
        self.persist();
        self.symbol_shown(active);
    }

    pub fn close_pane(&mut self, id: u64) {
        let Some(k) = self.panes.iter().position(|p| p.id == id) else { return };
        let (layout, splits) = (self.settings.desk.layout, self.settings.desk.splits.clone());
        let Some(plan) = plan_close(layout, k) else { return };
        self.keep_bars(id);
        let before: Vec<u64> = self.panes.iter().map(|p| p.id).collect();
        let closed = self.panes[k].settings.clone();
        let order: Vec<u64> = plan.slots.iter().flatten().map(|k| before[*k]).collect();
        let active = if self.active_id() == id { order[0] } else { self.active_id() };
        self.arrange(plan.layout, &order, active);
        self.undo_toast(&format!("Closed {} chart", ticker_of(&closed.symbol)), move |app| {
            let left: Vec<u64> = app.panes.iter().map(|p| p.id).collect();
            if left.len() + 1 != before.len() || left.iter().any(|own| !before.contains(own)) {
                return;
            }
            let pane = app.add_pane(closed.clone());
            let restored = pane.id;
            app.panes.push(pane);
            let order: Vec<u64> = before.iter().map(|own| if *own == id { restored } else { *own }).collect();
            app.arrange(layout, &order, restored);
            app.settings.desk.splits.clone_from(&splits);
            app.persist();
            app.prepare(restored);
            app.load(restored, false);
        });
    }

    /// Lets go of a symbol over a chart: in its place, or beside it in a new one.
    pub fn drop_symbol(&mut self, symbol: &str, id: u64, zone: DropZone) {
        let Some(k) = self.panes.iter().position(|p| p.id == id) else { return };
        let zone = if self.is_maximized { DropZone::Center } else { zone };
        let Some(plan) = plan_drop(self.settings.desk.layout, k, zone) else {
            self.activate(id);
            self.select_symbol(symbol);
            return;
        };
        let settings = PaneSettings {
            symbol: symbol.to_string(),
            compared: Vec::new(),
            box_size: None,
            ..self.panes[k].settings.clone()
        };
        if self.settings.desk.links.symbol {
            self.settings.desk.links.symbol = false;
            self.toast("Symbol sync turned off", "Each chart now keeps its own symbol.");
        }
        let before: Vec<u64> = self.panes.iter().map(|p| p.id).collect();
        let pane = self.add_pane(settings);
        let added = pane.id;
        self.panes.push(pane);
        let order: Vec<u64> = plan.slots.iter().map(|slot| slot.map_or(added, |k| before[k])).collect();
        self.arrange(plan.layout, &order, added);
        self.prepare(added);
        self.load(added, false);
    }

    /// Where each chart is in the window.
    pub fn pane_areas(&self) -> Vec<(u64, Rect)> {
        let all = self.charts_area;
        if self.is_maximized {
            return vec![(self.active_id(), all)];
        }
        let desk = &self.settings.desk;
        let cells = place_cells(desk.layout, desk.splits.as_deref());
        // A line is left between two of them.
        let edge = |from: f64, size: f64, share: f64| from + (size * share).round();
        let area = |c: &Cell| {
            let (left, top) = (edge(all.x, all.w, c.x), edge(all.y, all.h, c.y));
            let is_last = |end: f64| end > 0.999;
            let right = edge(all.x, all.w, c.x + c.w) - f64::from(u8::from(!is_last(c.x + c.w)));
            let bottom = edge(all.y, all.h, c.y + c.h) - f64::from(u8::from(!is_last(c.y + c.h)));
            Rect { x: left, y: top, w: (right - left).max(0.0), h: (bottom - top).max(0.0) }
        };
        self.panes.iter().zip(&cells).map(|(p, c)| (p.id, area(c))).collect()
    }

    /// Gives one chart all the room, or shows them all again.
    pub fn toggle_maximized(&mut self, id: u64) {
        self.activate(id);
        self.is_maximized = !self.is_maximized && self.panes.len() > 1;
    }

    pub fn move_split(&mut self, i: usize, to: f64) {
        let (room, desk) = (self.charts_area, &mut self.settings.desk);
        let is_sideways = dividers(desk.layout).get(i).is_some_and(|l| l.axis == Axis::X);
        let least = if is_sideways { LEAST_PANE.0 / room.w } else { LEAST_PANE.1 / room.h };
        desk.splits = Some(move_divider(desk.layout, desk.splits.as_deref(), i, to, least));
    }

    pub fn select_symbol(&mut self, symbol: &str) {
        if self.settings.desk.links.symbol {
            let ids: Vec<u64> = self.panes.iter().map(|p| p.id).collect();
            ids.into_iter().for_each(|id| self.set_symbol(id, symbol));
        } else {
            self.set_symbol(self.active_id(), symbol);
        }
    }

    pub fn select_interval(&mut self, interval: tickr_base::interval::Interval) {
        let is_linked = self.settings.desk.links.interval;
        let active = self.active_id();
        let wants = |p: &&Pane| (is_linked || p.id == active) && p.settings.interval != interval;
        let ids: Vec<u64> = self.panes.iter().filter(wants).map(|p| p.id).collect();
        ids.into_iter().for_each(|id| self.set_interval(id, interval));
    }

    /// Something else is on the chart that is worked with, or another one is.
    pub fn symbol_shown(&mut self, id: u64) {
        if self.panes.is_empty() || self.active_id() != id {
            return;
        }
        self.panel_shown();
        let symbol = self.active().settings.symbol.clone();
        self.portfolio_symbol_changed(&symbol);
        self.follow_quotes();
        self.after("warm", WARM_UP, App::warm_up);
    }

    /// Fetches the charts likely to be opened next, so that they show at once.
    fn warm_up(&mut self) {
        let pane = self.active();
        let own = pane.settings.interval;
        let span = |i: &tickr_base::interval::Interval| (i.ms() as f64 / own.ms() as f64).ln().abs();
        let mut nearest = self.settings.favorites.clone();
        nearest.sort_by(|a, b| span(a).total_cmp(&span(b)));
        let mut queue: Vec<_> = nearest.into_iter().map(|i| pane.chart_of(pane.symbol(), i)).collect();
        for symbol in self.settings.watchlists.iter().flat_map(|l| &l.symbols) {
            let of = pane.chart_of(symbol, own);
            if !queue.contains(&of) {
                queue.push(of);
            }
        }
        let shown = pane.of();
        queue.retain(|of| *of != shown);
        queue.reverse();
        self.panels.warm_turn += 1;
        let turn = self.panels.warm_turn;
        let queue = Arc::new(std::sync::Mutex::new(queue));
        for _ in 0..2 {
            self.warm_next(queue.clone(), turn, 0);
        }
    }

    fn warm_next(&mut self, queue: Arc<std::sync::Mutex<Vec<tickr_client::charts::ChartOf>>>, turn: u64, tries: u32) {
        if turn != self.panels.warm_turn {
            return;
        }
        let Some(of) = tickr_feed::lock(&queue).pop() else { return };
        let (charts, stocks) = (self.charts.clone(), self.markets.stocks.clone());
        let next = of.clone();
        self.mail.ask(
            move || {
                let is_stock = market_of(&of.symbol) == Market::Us;
                // Without keys there is nothing to fetch, so it counts as done.
                is_stock && stocks.problem().is_some() || charts.prepare(&of)
            },
            move |app, is_done| {
                if is_done {
                    app.warm_next(queue, turn, 0);
                } else if tries < 20 {
                    tickr_feed::lock(&queue).push(next);
                    app.later(Duration::from_secs(15), move |app| app.warm_next(queue, turn, tries + 1));
                }
            },
        );
    }

    /// Fetches a chart that is likely to be opened now.
    pub fn prefetch(&self, symbol: &str, interval: Option<tickr_base::interval::Interval>) {
        let pane = self.active();
        let of = pane.chart_of(symbol, interval.unwrap_or(pane.settings.interval));
        let charts = self.charts.clone();
        tickr_feed::time::apart(move || {
            charts.prepare(&of);
        });
    }

    /// Takes in what the charts have to tell.
    fn hear_charts(&mut self) -> bool {
        let mut heard = Vec::new();
        for pane in &mut self.panes {
            heard.extend(pane.chart.take_news().into_iter().map(|news| (pane.id, news)));
        }
        let has_any = !heard.is_empty();
        for (id, news) in heard {
            self.hear(id, news);
        }
        has_any
    }

    fn hear(&mut self, id: u64, news: News) {
        let is_active = self.active_id() == id;
        match news {
            News::NeedsHistory => self.load_history(id),
            News::DrawingsChanged => self.drawings_changed(id),
            News::HistoryChanged => self.forget_undo(),
            News::DrawingAdded(_) => {}
            News::ToolChanged(_) => {}
            News::ScaleChanged(mode) => {
                if let Some(pane) = self.pane_mut(id) {
                    pane.settings.mode = mode;
                }
                self.persist();
            }
            News::ScaleFlipped(is_flipped) => {
                if let Some(pane) = self.pane_mut(id) {
                    pane.settings.is_flipped = is_flipped;
                }
                self.persist();
            }
            News::PricePlus { x, y, price } => self.open_price_menu(id, (x, y), price),
            News::PanesSized(sizes) => {
                let Some(pane) = self.pane_mut(id) else { return };
                for (uid, size) in sizes {
                    if let Some(own) = pane.settings.studies.iter_mut().find(|i| i.uid == uid) {
                        own.size = Some(size);
                    }
                }
                let studies = pane.settings.studies.clone();
                pane.chart.set_studies(studies);
                self.persist();
            }
            News::Menu(at) => self.open_chart_menu(id, &at),
            News::AlertMoved(alert, price) => self.move_alert(&alert, price),
            News::TradeMoved(order, price) => self.move_order(id, &order, price),
            News::AlertOpened(alert) => self.edit_alert(&alert),
            News::AlertDeleted(alert) => self.delete_alert(&alert),
            News::BellPressed(drawing) => self.edit_bell(&drawing),
            News::DrawingOpened(drawing) => self.edit_drawing(id, &drawing),
            News::WriteNote(note) => self.write_note(id, *note),
            News::ChoosePicture(drawing) => self.choose_picture(id, *drawing),
            News::Crosshair(time) => {
                if self.settings.desk.links.crosshair {
                    self.panes.iter_mut().filter(|p| p.id != id).for_each(|p| p.chart.set_synced(time));
                }
            }
            News::View(from, to) => {
                if self.settings.desk.links.time && is_active {
                    self.panes.iter_mut().filter(|p| p.id != id).for_each(|p| p.chart.show_range(from, to));
                }
            }
            News::Selected(ids) => {
                if is_active {
                    self.drawings_selected(ids);
                }
            }
            News::StudiesReady => {
                self.watch_inside(id);
                self.report_changed(id);
            }
            News::BarPicked(k) => self.begin_replay(id, k),
        }
    }

    fn source_changed(&mut self) {
        let from_crypto = |p: &&Pane| matches!(market_of(p.symbol()), Market::Crypto | Market::Spread);
        let ids: Vec<(u64, String)> =
            self.panes.iter().filter(from_crypto).map(|p| (p.id, p.settings.symbol.clone())).collect();
        for (id, symbol) in ids {
            self.charts.forget(&symbol);
            self.load(id, false);
        }
    }

    fn look_at_market(&mut self) {
        self.panes.iter_mut().for_each(Pane::note_market);
        self.after("market", LOOK_AT_MARKET, App::look_at_market);
    }

    pub fn date_reached(&mut self, first: tickr_base::date::Time, reached: Reached) {
        let why = match reached {
            Reached::Shown => return,
            Reached::Short => "There is no data before that.",
            Reached::Far => "Pick a longer interval to go further back.",
            Reached::Failed => "Older bars didn’t load. Try again in a moment.",
        };
        let from = tickr_base::zone::format_time(first, "MMM d, yyyy", &tickr_base::zone::Zone::local());
        let title = if reached == Reached::Short {
            format!("This chart starts on {from}")
        } else {
            format!("Loaded back to {from}")
        };
        self.toast(&title, why);
    }

    // Toasts

    fn add_toast(&mut self, title: &str, body: &str, on: Option<Act>, is_undo: bool) {
        let id = self.new_id();
        self.toasts.push(Toast { id, title: title.to_string(), body: body.to_string(), on, is_undo });
        self.later(if is_undo { UNDO_TOAST } else { TOAST }, move |app| app.toasts.retain(|t| t.id != id));
    }

    pub fn toast(&mut self, title: &str, body: &str) {
        self.add_toast(title, body, None, false);
    }

    pub fn toast_opening(&mut self, title: &str, body: &str, on: impl Fn(&mut App) + 'static) {
        self.add_toast(title, body, Some(act(on)), false);
    }

    /// Says what was done and offers to undo it. Ctrl+Z does that too while it shows.
    pub fn undo_toast(&mut self, title: &str, undo: impl Fn(&mut App) + 'static) {
        self.add_toast(title, "", Some(act(undo)), true);
    }

    pub fn press_toast(&mut self, id: u64) {
        let Some(k) = self.toasts.iter().position(|t| t.id == id) else { return };
        if let Some(on) = self.toasts.remove(k).on {
            on.on(self);
        }
    }

    /// Something else can be undone now with the keys.
    fn forget_undo(&mut self) {
        self.toasts.iter_mut().filter(|t| t.is_undo).for_each(|t| t.is_undo = false);
    }

    /// Undoes what the newest toast offers. False when there is none.
    pub fn undo_newest(&mut self) -> bool {
        let newest = self.toasts.iter().rev().find(|t| t.is_undo).map(|t| t.id);
        newest.map(|id| self.press_toast(id)).is_some()
    }

    // Dialogs

    pub fn open(&mut self, dialog: impl Dialog) {
        let id = self.new_id();
        self.menu = None;
        self.dialogs.push(Opened { id, dialog: Some(Box::new(dialog)) });
    }

    pub fn has_dialog(&self) -> bool {
        !self.dialogs.is_empty()
    }

    fn place_of<D: Dialog>(&self) -> Option<usize> {
        let is_one = |o: &Opened| o.dialog.as_deref().is_some_and(|d| (d as &dyn Any).is::<D>());
        self.dialogs.iter().rposition(is_one)
    }

    pub fn is_open<D: Dialog>(&self) -> bool {
        self.place_of::<D>().is_some()
    }

    /// Does something with an open dialog of a kind.
    pub fn with<D: Dialog, T>(&mut self, job: impl FnOnce(&mut D, &mut App) -> T) -> Option<T> {
        let k = self.place_of::<D>()?;
        let id = self.dialogs[k].id;
        let mut dialog = self.dialogs[k].dialog.take()?;
        let done = (&mut *dialog as &mut dyn Any).downcast_mut::<D>().map(|d| job(d, self));
        match self.dialogs.iter_mut().find(|o| o.id == id) {
            Some(own) => own.dialog = Some(dialog),
            // It was closed meanwhile.
            None => dialog.closed(self),
        }
        done
    }

    pub fn close_dialog(&mut self) {
        self.wants.push(Want::Blur);
        if let Some(mut own) = self.dialogs.pop()
            && let Some(dialog) = &mut own.dialog
        {
            dialog.closed(self);
        }
    }

    /// Pressed beside a dialog, which is the same as Escape.
    pub fn shut_dialog(&mut self) {
        self.dialog_key(&Key::Escape, Mods::default());
    }

    pub fn dialog_key(&mut self, key: &Key, mods: Mods) -> bool {
        let Some(own) = self.dialogs.last_mut() else { return false };
        let id = own.id;
        let Some(mut dialog) = own.dialog.take() else { return true };
        let is_taken = dialog.key(self, key, mods);
        if let Some(own) = self.dialogs.iter_mut().find(|o| o.id == id) {
            own.dialog = Some(dialog);
            if !is_taken && *key == Key::Escape {
                self.close_dialog();
            }
        } else {
            dialog.closed(self);
        }
        true
    }

    pub fn dialog_views(&self) -> Vec<View> {
        let placed = |d: &dyn Dialog| {
            let top = d.top().map(|t| t.min(self.size.1 * 0.12));
            d.view(self).place(d.place().unwrap_or(Place::Middle(top)))
        };
        self.dialogs.iter().filter_map(|o| o.dialog.as_deref()).map(placed).collect()
    }
}

/// Does something with an open dialog when pressed.
pub fn on<D: Dialog>(job: impl Fn(&mut D, &mut App) + 'static) -> Act {
    act(move |app| {
        app.with(|d: &mut D, app| job(d, app));
    })
}

/// A saved layout made from how the charts are now.
pub fn layout_of(app: &App, name: &str) -> SavedLayout {
    SavedLayout { id: new_id(), name: name.to_string(), updated: now() as f64, desk: app.settings.desk.clone() }
}
