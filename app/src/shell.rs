//! The window without a window: it lays the app out, paints it into pixels, and turns what the pointer and the keys do
//! into what the app does. Whoever has a real window, or a test, feeds it.

use crate::act::Act;
use crate::app::{App, Want};
use crate::views;
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::Instant;
use tickr_chart::chart::Stale;
use tickr_chart::hand::{self, Cursor as ChartCursor, Held};
use tickr_chart::touch::Phase;
use tickr_feed::time::now;
use tickr_marks::{Canvas, Mark, Shape};
use tickr_paint::{Bounds, Fonts, Layer, Pictures, Shown, Spot, paint};
use tickr_ui::{Button, Cursor, Edit, Frame, Key, Mods, Rect, Ui};

/// A chart's marks as pixels, and where they are.
#[derive(Default)]
struct Drawn {
    under: Layer,
    over: Layer,
    area: Option<(Rect, u64)>,
}

/// How many pictures back pixels may be from.
const MOST_BEHIND: usize = 4;

pub struct Shell {
    pub app: App,
    ui: Ui<Act>,
    frame: Option<Frame<Act>>,
    ground: Canvas,
    canvas: Canvas,
    back: Layer,
    front: Layer,
    drawn: HashMap<u64, Drawn>,
    pictures: Pictures,
    /// What the last pictures were made of, newest first.
    shown: VecDeque<Shown>,
    size: (usize, usize),
    scale: f64,
    /// Whether the app's own nodes have to be built again.
    is_stale: bool,
    /// The chart the pointer was pressed on, until it is let go of.
    held: Option<u64>,
    /// The chart the pointer is on.
    over: Option<u64>,
    mods: Mods,
    presses: Option<(Instant, (f64, f64))>,
    ticked: i64,
    /// Whether what is typed next goes after what a field shows.
    wants_end: bool,
}

impl Shell {
    pub fn new(app: App) -> Shell {
        let fonts: Arc<Fonts> = app.fonts.clone();
        Shell {
            ui: Ui::new(fonts.clone(), app.palette),
            app,
            frame: None,
            ground: Canvas::new(fonts.clone()),
            canvas: Canvas::new(fonts),
            back: Layer::default(),
            front: Layer::default(),
            drawn: HashMap::new(),
            pictures: Pictures::default(),
            shown: VecDeque::new(),
            size: (0, 0),
            scale: 1.0,
            is_stale: true,
            held: None,
            over: None,
            mods: Mods::default(),
            presses: None,
            ticked: 0,
            wants_end: false,
        }
    }

    /// The window has another size: so many pixels, and so many of them to each of the app's.
    pub fn resize(&mut self, size: (usize, usize), scale: f64) {
        if (size, scale) == (self.size, self.scale) {
            return;
        }
        (self.size, self.scale) = (size, scale);
        self.app.size = (size.0 as f64 / scale, size.1 as f64 / scale);
        self.shown.clear();
        self.is_stale = true;
    }

    /// The pixels can't be trusted to be what was painted.
    pub fn forget_pixels(&mut self) {
        self.shown.clear();
    }

    /// Does what has come and what is due. Whether the window has to be painted.
    pub fn work(&mut self) -> bool {
        let has_worked = self.app.work();
        self.is_stale |= has_worked;
        let time = now();
        if time / 1000 != self.ticked {
            self.ticked = time / 1000;
            self.app.panes.iter_mut().for_each(|p| p.chart.tick(time));
        }
        self.wants_paint()
    }

    fn wants_paint(&self) -> bool {
        let hint = self.frame.as_ref().is_some_and(|f| self.ui.is_hint_due(f));
        self.is_stale || hint || self.app.panes.iter().any(|p| p.chart.stale() != Stale::Nothing)
    }

    /// When something has to be done although nothing happens.
    pub fn next(&self) -> Option<Instant> {
        let is_counting = self.app.panes.iter().any(|p| p.chart.is_counting());
        let second = is_counting.then(|| {
            let left = 1000 - now().rem_euclid(1000) as u64;
            Instant::now() + std::time::Duration::from_millis(left)
        });
        let hint = self.frame.as_ref().and_then(|f| self.ui.next(f));
        [self.app.next_timer(), second, hint].into_iter().flatten().min()
    }

    fn edges(&self, area: Rect) -> Bounds {
        let at = |v: f64| (v * self.scale).round() as i32;
        let whole = Bounds { left: 0, top: 0, right: self.size.0 as i32, bottom: self.size.1 as i32 };
        Bounds { left: at(area.x), top: at(area.y), right: at(area.right()), bottom: at(area.bottom()) }.within(whole)
    }

    fn draw_charts(&mut self) {
        let areas = self.app.pane_areas();
        self.drawn.retain(|id, _| areas.iter().any(|(own, _)| own == id));
        for (id, area) in areas {
            let bounds = self.edges(area);
            let (scale, fonts) = (self.scale, self.app.fonts.clone());
            let Some(pane) = self.app.panes.iter_mut().find(|p| p.id == id) else { continue };
            // What is left of the display's pixels, so that its lines are sharp.
            let (w, h) = (f64::from(bounds.right - bounds.left) / scale, f64::from(bounds.bottom - bounds.top) / scale);
            pane.chart.resize(w, h, scale);
            let stale = pane.chart.stale();
            pane.chart.paint(&mut pane.base, &mut pane.top);
            let drawn = self.drawn.entry(id).or_default();
            let place = (area, scale.to_bits());
            let has_moved = drawn.area.replace(place) != Some(place);
            let spot = Spot { bounds, x: f64::from(bounds.left), y: f64::from(bounds.top), scale };
            if stale == Stale::All || has_moved {
                drawn.under.set(&pane.base, spot, &fonts, &self.pictures);
            }
            if stale != Stale::Nothing || has_moved {
                drawn.over.set(&pane.top, spot, &fonts, &self.pictures);
            }
        }
    }

    fn draw_nodes(&mut self) {
        let (w, h) = self.app.size;
        self.ui.palette = self.app.palette;
        if self.app.typed.as_ref().is_some_and(|(id, _)| !self.ui.is_typing_in(id)) {
            self.app.typed = None;
        }
        let before = self.frame.take();
        let area_of = |id: &str| before.as_ref().and_then(|f| f.area(id));
        let root = views::window(&self.app, &area_of);
        self.canvas.clear(h);
        self.frame = Some(self.ui.frame(root, (w, h), &mut self.canvas, Instant::now()));
        if let Some(frame) = &self.frame {
            let names = self.app.wanted_spots();
            let spots = names.into_iter().filter_map(|name| Some((name.clone(), frame.area(&name)?))).collect();
            // What was built for where things were has to be built again for where they are.
            self.is_stale = self.app.spots != spots;
            self.app.spots = spots;
        }
        if std::mem::take(&mut self.wants_end) {
            self.ui.caret_to_end();
        }
        let bounds = Bounds { left: 0, top: 0, right: self.size.0 as i32, bottom: self.size.1 as i32 };
        let spot = Spot { bounds, x: 0.0, y: 0.0, scale: self.scale };
        let fonts = self.app.fonts.clone();
        self.front.set(&self.canvas, spot, &fonts, &self.pictures);
        self.ground.clear(h);
        self.ground.fill_with(self.app.palette.back);
        self.ground.rect(0.0, 0.0, w, h);
        let charts = self.app.charts_area;
        self.ground.fill_with(self.app.palette.border);
        self.ground.rect(charts.x, charts.y, charts.w, charts.h);
        self.back.set(&self.ground, spot, &fonts, &self.pictures);
    }

    /// Paints what changed over pixels as they were left so many pictures ago, or nothing of them is known when that is
    /// none. Tells which areas aren't as in the last picture.
    pub fn paint(&mut self, pixels: &mut [u32], age: usize) -> Vec<Bounds> {
        self.app.lay_out();
        self.learn_pictures();
        self.draw_charts();
        // Charts may have told something only now that they are drawn.
        self.app.work();
        self.is_stale = false;
        self.do_own_wants();
        self.draw_nodes();
        self.draw_charts();
        let mut layers = vec![&self.back];
        for (id, _) in self.app.pane_areas() {
            if let Some(drawn) = self.drawn.get(&id) {
                layers.extend([&drawn.under, &drawn.over]);
            }
        }
        layers.push(&self.front);
        let nothing = Shown::default();
        let before = age.checked_sub(1).and_then(|k| self.shown.get(k)).unwrap_or(&nothing);
        let (shown, _) = paint(&layers, pixels, self.size, before);
        let changed = shown.since(self.shown.front().unwrap_or(&nothing));
        self.shown.push_front(shown);
        self.shown.truncate(MOST_BEHIND);
        changed
    }

    /// Reads the pictures on the charts that aren't known yet.
    fn learn_pictures(&mut self) {
        for pane in &mut self.app.panes {
            let sources = pane.chart.drawings().iter().filter_map(|d| d.picture.as_ref());
            let missing: Vec<String> = sources.filter(|s| !self.pictures.contains_key(*s)).cloned().collect();
            if missing.is_empty() {
                continue;
            }
            for source in missing {
                let picture = crate::pictures::read_source(&source).unwrap_or_default();
                self.pictures.insert(source, picture);
            }
            let known = self.pictures.iter().filter(|(_, p)| p.width > 0).map(|(s, _)| s.clone()).collect();
            pane.chart.set_pictures(known);
        }
    }

    fn act(&mut self, all: Vec<Act>) {
        for own in all {
            own.on(&mut self.app);
            self.is_stale = true;
        }
        self.app.work();
    }

    /// The chart at a place, and that place on it.
    fn chart_at(&self, x: f64, y: f64) -> Option<(u64, f64, f64)> {
        let id = self.ui.hole_at(self.frame.as_ref()?, (x, y))?;
        self.on_chart(id, x, y)
    }

    fn on_chart(&self, id: u64, x: f64, y: f64) -> Option<(u64, f64, f64)> {
        let (_, area) = self.app.pane_areas().into_iter().find(|(own, _)| *own == id)?;
        Some((id, x - area.x, y - area.y))
    }

    pub fn motion(&mut self, x: f64, y: f64) {
        if let Some((id, cx, cy)) = self.held.and_then(|id| self.on_chart(id, x, y)) {
            if let Some(pane) = self.app.pane_mut(id) {
                pane.chart.motion(cx, cy);
            }
            self.is_stale = true;
            return;
        }
        let Some(frame) = &self.frame else { return };
        let mut out = Vec::new();
        let is_other = self.ui.motion(frame, x, y, &mut out);
        self.is_stale |= is_other;
        self.act(out);
        let over = self.chart_at(x, y);
        if let Some(before) = self.over.filter(|id| over.is_none_or(|(own, ..)| own != *id))
            && let Some(pane) = self.app.pane_mut(before)
        {
            pane.chart.leave();
            self.is_stale = true;
        }
        self.over = over.map(|(id, ..)| id);
        if let Some((id, cx, cy)) = over
            && let Some(pane) = self.app.pane_mut(id)
        {
            pane.chart.motion(cx, cy);
            // The legend tells of the bar the pointer is at.
            self.is_stale = true;
        }
    }

    pub fn leave(&mut self) {
        if self.held.is_some() {
            return;
        }
        if let Some(frame) = &self.frame {
            let mut out = Vec::new();
            self.ui.leave(frame, &mut out);
            self.act(out);
        }
        if let Some(pane) = self.over.take().and_then(|id| self.app.pane_mut(id)) {
            pane.chart.leave();
        }
        self.is_stale = true;
    }

    pub fn press(&mut self, x: f64, y: f64, button: Button) {
        let Some(frame) = &self.frame else { return };
        let mut out = Vec::new();
        self.ui.press(frame, x, y, button, self.mods, &mut out);
        self.is_stale = true;
        let has_own = !out.is_empty();
        self.act(out);
        let on_chart = self.chart_at(x, y).filter(|_| !has_own && self.app.menu.is_none());
        let Some((id, cx, cy)) = on_chart else { return };
        self.app.activate(id);
        self.app.finish_note();
        self.app.leave_lists();
        let held = match self.mods {
            Mods { shift: true, .. } => Held::Shift,
            Mods { ctrl: true, .. } => Held::Ctrl,
            _ => Held::Nothing,
        };
        let Some(pane) = self.app.pane_mut(id) else { return };
        match button {
            Button::Left => {
                self.held = Some(id);
                let is_near = |from: (f64, f64)| (x - from.0).hypot(y - from.1) < 5.0;
                let again = self.presses.take().filter(|(at, from)| at.elapsed().as_millis() < 400 && is_near(*from));
                pane.chart.press(cx, cy, held);
                if again.is_some() {
                    pane.chart.double_press(cx, cy);
                } else {
                    self.presses = Some((Instant::now(), (x, y)));
                }
            }
            Button::Right => pane.chart.open_menu(cx, cy),
            Button::Middle => {}
        }
        self.app.work();
    }

    pub fn release(&mut self, x: f64, y: f64, button: Button) {
        self.is_stale = true;
        if button == Button::Left
            && let Some((id, cx, cy)) = self.held.take().and_then(|id| self.on_chart(id, x, y))
        {
            if let Some(pane) = self.app.pane_mut(id) {
                pane.chart.release(cx, cy);
            }
            let _ = self.frame.as_ref().map(|f| self.ui.release(f, x, y, button, &mut Vec::new()));
            self.app.work();
            return;
        }
        let Some(frame) = &self.frame else { return };
        let mut out = Vec::new();
        self.ui.release(frame, x, y, button, &mut out);
        self.act(out);
    }

    /// The wheel was turned, so many of the app's pixels across and down.
    pub fn wheel(&mut self, x: f64, y: f64, dx: f64, dy: f64) {
        if let Some((id, cx, _)) = self.chart_at(x, y) {
            let is_fine = self.mods.ctrl;
            if let Some(pane) = self.app.pane_mut(id) {
                pane.chart.wheel(cx, dx, dy, is_fine);
            }
            self.is_stale = true;
            self.app.work();
            return;
        }
        let Some(frame) = &self.frame else { return };
        let mut out = Vec::new();
        self.is_stale |= self.ui.wheel(frame, x, y, dx, dy, &mut out);
        self.act(out);
    }

    /// A finger on the display. One on a chart moves the chart, and one elsewhere is a pointer.
    pub fn touch(&mut self, finger: u64, phase: Phase, x: f64, y: f64) {
        let chart = match phase {
            Phase::Down => self.chart_at(x, y).filter(|_| self.app.menu.is_none()),
            _ => self.held.and_then(|id| self.on_chart(id, x, y)),
        };
        if let Some((id, cx, cy)) = chart {
            self.app.activate(id);
            self.held = Some(id);
            if let Some(pane) = self.app.pane_mut(id) {
                pane.chart.touch(finger, phase, cx, cy, Instant::now());
            }
            if phase == Phase::Up {
                self.held = None;
            }
            self.is_stale = true;
            self.app.work();
            return;
        }
        match phase {
            Phase::Down => {
                self.motion(x, y);
                self.press(x, y, Button::Left);
            }
            Phase::Move => self.motion(x, y),
            Phase::Up => {
                self.release(x, y, Button::Left);
                self.leave();
            }
        }
    }

    pub fn mods(&self) -> Mods {
        self.mods
    }

    pub fn is_typing(&self) -> bool {
        self.ui.is_typing()
    }

    pub fn set_mods(&mut self, mods: Mods) {
        self.mods = mods;
        self.app.mods = mods;
    }

    pub fn key(&mut self, key: &Key) {
        self.is_stale = true;
        let mods = self.mods;
        if self.app.menu.is_some() {
            self.app.menu_key(key);
            self.app.work();
            return;
        }
        let Some(frame) = &self.frame else { return };
        let mut out = Vec::new();
        let is_escape = *key == Key::Escape;
        if self.ui.key(frame, key, mods, &mut out) {
            self.act(out);
            return;
        }
        if is_escape && self.ui.is_typing() && !self.app.has_dialog() {
            self.ui.blur();
            self.app.finish_note();
            self.app.work();
            return;
        }
        if !self.app.dialog_key(key, mods) {
            self.app.key(key, mods, self.ui.is_typing());
        }
        self.app.work();
    }

    /// What an input method is making, shown in the field until it is sure.
    pub fn compose(&mut self, words: &str) {
        self.ui.compose(words);
        self.is_stale = true;
    }

    /// What an input method made.
    pub fn commit(&mut self, words: &str) {
        let Some(frame) = &self.frame else { return };
        let mut out = Vec::new();
        self.ui.commit(frame, words, &mut out);
        self.is_stale = true;
        self.act(out);
    }

    pub fn caret_area(&self) -> Option<Rect> {
        self.ui.caret_area()
    }

    /// Words from the clipboard.
    pub fn paste(&mut self, words: &str) {
        let Some(frame) = &self.frame else { return };
        let mut out = Vec::new();
        self.ui.paste(frame, words, &mut out);
        self.is_stale = true;
        self.act(out);
    }

    pub fn cursor(&self) -> Cursor {
        let chart = self.held.or(self.over).and_then(|id| self.app.pane(id));
        if let Some(pane) = chart {
            return match pane.chart.cursor() {
                ChartCursor::Arrow => Cursor::Arrow,
                ChartCursor::Cross => Cursor::Cross,
                ChartCursor::Hidden => Cursor::Hidden,
                ChartCursor::Hand => Cursor::Hand,
                ChartCursor::Grabbing => Cursor::Grabbing,
                ChartCursor::Move => Cursor::Move,
                ChartCursor::ZoomIn => Cursor::ZoomIn,
                ChartCursor::Sideways => Cursor::Sideways,
                ChartCursor::UpDown | ChartCursor::Row => Cursor::UpDown,
            };
        }
        self.frame.as_ref().map_or(Cursor::Arrow, |f| self.ui.cursor(f))
    }

    /// Does what the app wants of the nodes, and leaves what it wants of the window.
    fn do_own_wants(&mut self) {
        for want in std::mem::take(&mut self.app.wants) {
            match want {
                Want::Blur => self.ui.blur(),
                Want::CaretTo(id, line, column) => self.ui.caret_to(id, line, column),
                Want::Repaint => self.forget_pixels(),
                // A field that has just come takes the keys with the next picture.
                Want::CaretToEnd => self.wants_end = true,
                Want::Focus(id) => self.ui.focus(id),
                Want::ScrollTo(id, at) => self.ui.scroll_to(id, at),
                Want::ScrollOn(id, by) => {
                    let at = self.ui.scrolled(id);
                    if at > 0.0 {
                        self.ui.scroll_to(id, at + by);
                    }
                }
                other => self.app.wants.push(other),
            }
        }
    }

    /// What the app wants of the window.
    pub fn take_wants(&mut self) -> Vec<Want> {
        self.do_own_wants();
        let edits = self.ui.take_edits().into_iter().map(|edit| match edit {
            Edit::Copy(words) => Want::Copy(words),
            Edit::Paste => Want::PasteHere,
        });
        std::mem::take(&mut self.app.wants).into_iter().chain(edits).collect()
    }

    pub fn area(&self, id: &str) -> Option<Rect> {
        self.frame.as_ref().and_then(|f| f.area(id))
    }

    /// Every piece of text that is drawn beside the charts, for a comparison with today's app.
    pub fn words(&self) -> Vec<String> {
        let c = &self.canvas;
        let word = |m: &Mark| {
            let Shape::Text { text, letters } = &m.shape else { return None };
            let [left, top, right, bottom] =
                c.clips[m.clip].bounds.unwrap_or([0.0, 0.0, self.app.size.0, self.app.size.1]);
            let is_in = letters.x >= left - 1.0 && letters.x <= right + 1.0 && letters.y >= top && letters.y <= bottom;
            is_in.then(|| c.text[text.clone()].to_string())
        };
        c.marks.iter().filter_map(word).collect()
    }

    /// Where the words are that a node shows, for a test that presses them.
    pub fn find_words(&self, words: &str) -> Option<Rect> {
        self.frame.as_ref().and_then(|f| f.find_words(words))
    }
}

/// The chart's keys among all of them.
pub fn chart_key(key: &Key, mods: Mods) -> Option<hand::Key> {
    Some(match key {
        Key::Left => hand::Key::Left,
        Key::Right => hand::Key::Right,
        Key::Up => hand::Key::Up,
        Key::Down => hand::Key::Down,
        Key::Home => hand::Key::Home,
        Key::End => hand::Key::End,
        Key::Enter => hand::Key::Enter,
        Key::Escape => hand::Key::Escape,
        Key::Delete | Key::Backspace => hand::Key::Delete,
        Key::Text(t) if mods.ctrl => match t.to_lowercase().as_str() {
            "c" => hand::Key::Copy,
            "v" => hand::Key::Paste,
            "z" => hand::Key::Undo,
            "y" => hand::Key::Redo,
            _ => return None,
        },
        _ => return None,
    })
}
