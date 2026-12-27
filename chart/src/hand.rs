//! What a person does on the chart with a pointer or the keyboard.

use crate::chart::{Chart, MenuAt, News, Pane, Region, Spot, TradeLine};
use crate::drawing::{Drawing, Family, Handle, Kind, Pointer, Tool};
use crate::moments::first_at;
use crate::paint::{LEAST_MAIN_SHARE, LEAST_SUB};
use crate::scales::{NARROWEST, clamp};
use crate::sheet::{self, channel_offset};
use crate::studies::styled;
use crate::touch::{Gesture, Phase, Touch};
use std::sync::Mutex;
use std::time::Instant;
use tickr_base::number::round;
use tickr_study::runner::Series;

type Point = (f64, f64);

/// How far the pointer goes before an axis is scaled, and before a fitted scale is let go.
const AXIS_SLOP: f64 = 6.0;
const PAN_SLOP: f64 = 12.0;
/// A press nearer than this to the last one is still the same.
const SAME_SPOT: f64 = 4.0;
const BORDER: f64 = 4.0;
const BORDER_TOUCH: f64 = 12.0;
/// How far above a finger a drawing is put, so that it can be seen.
const ABOVE_FINGER: f64 = 48.0;
const NEAR_LEVEL: f64 = 5.0;
const MAGNET_REACH: f64 = 40.0;

/// The last drawing copied, for any chart to paste.
static COPIED: Mutex<Vec<Drawing>> = Mutex::new(Vec::new());

/// The key held down as the pointer is pressed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Held {
    #[default]
    Nothing,
    /// Measures.
    Shift,
    /// Selects several drawings.
    Ctrl,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    Left,
    Right,
    Up,
    Down,
    Home,
    End,
    Enter,
    Escape,
    Delete,
    Copy,
    Paste,
    Undo,
    Redo,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Cursor {
    #[default]
    Arrow,
    Cross,
    Hidden,
    Hand,
    Grabbing,
    Move,
    ZoomIn,
    /// Along the time axis, along a price axis, and between panes.
    Sideways,
    UpDown,
    Row,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Drag {
    Pan {
        last: Point,
        pane: Pane,
    },
    PriceAxis {
        last: Point,
        pane: Pane,
        is_scaling: bool,
    },
    TimeAxis {
        last: f64,
    },
    Drawings {
        before: Vec<Drawing>,
        ids: Vec<String>,
        handle: Handle,
        index: f64,
        price: f64,
    },
    Alert(usize),
    Trade(usize),
    Pinch {
        anchor: f64,
        spacing: f64,
    },
    Crosshair,
    Zoom {
        from: f64,
        to: f64,
    },
    /// Around what is to be selected.
    Box {
        from: Point,
        to: Point,
    },
    Border {
        sub: usize,
        start: f64,
        above: f64,
        below: f64,
    },
    /// The button at the crosshair, pressed at a price.
    Plus(f64),
}

/// A drawing on its way.
#[derive(Clone, Copy, Debug, Default)]
struct Draft {
    /// Where it was last pressed. None once the pointer may finish it anywhere.
    origin: Option<Point>,
    /// Whether the third point is being placed.
    is_on_third: bool,
    /// Whether it goes away with the next press.
    passes: bool,
}

/// Where the pointer is and what it holds.
#[derive(Debug, Default)]
pub struct Hand {
    pub(crate) tool: Tool,
    pub(crate) pointer: Pointer,
    pub(crate) draft: Option<Drawing>,
    drafting: Draft,
    pub(crate) passing: Option<Drawing>,
    pub(crate) is_magnetic: bool,
    pub(crate) selected: Option<String>,
    /// Drawings selected together, and the one of them they are selected with.
    together: Option<(String, Vec<String>)>,
    pub(crate) hovered: Option<(String, Handle)>,
    pub(crate) hovered_alert: Option<String>,
    pub(crate) selected_alert: Option<String>,
    pub(crate) hovered_trade: Option<String>,
    hint: String,
    /// What is told of the mark the pointer is on.
    tip: Option<Vec<String>>,
    pub(crate) hover: Option<Point>,
    pub(crate) key_index: Option<usize>,
    pub(crate) drag: Option<Drag>,
    pub(crate) is_picking: bool,
    /// Whether it was a finger that moved last.
    pub(crate) is_finger: bool,
    pub(crate) lifts_drawing: bool,
    cursor: Cursor,
    touch: Touch,
}

impl Hand {
    pub(crate) fn is_moving_alert(&self) -> bool {
        matches!(self.drag, Some(Drag::Alert(_)))
    }

    pub(crate) fn is_moving_trade(&self) -> bool {
        matches!(self.drag, Some(Drag::Trade(_)))
    }

    pub(crate) fn is_moving_drawing(&self) -> bool {
        matches!(self.drag, Some(Drag::Drawings { .. }))
    }

    /// Lets go of every drawing.
    pub(crate) fn let_go(&mut self) {
        (self.selected, self.hovered) = (None, None);
        if self.is_moving_drawing() {
            self.drag = None;
        }
    }

    fn drop_draft(&mut self) {
        (self.draft, self.drafting) = (None, Draft::default());
    }

    pub(crate) fn take_up(&mut self, tool: Tool) {
        self.tool = tool;
        if let Tool::Pointer(pointer) = tool {
            self.pointer = pointer;
        }
        self.drop_draft();
        self.cursor = if tool.is_pointer() { Cursor::Arrow } else { Cursor::Cross };
    }

    /// `count` bars came in front.
    pub(crate) fn move_along(&mut self, count: usize) {
        self.key_index = self.key_index.map(|i| i + count);
        if let Some(Drag::Drawings { index, .. }) = &mut self.drag {
            *index += count as f64;
        }
    }
}

fn apart(a: Point, b: Point) -> f64 {
    (a.0 - b.0).hypot(a.1 - b.1)
}

impl Chart {
    pub fn cursor(&self) -> Cursor {
        self.hand.cursor
    }

    /// What to say of what the pointer is on.
    pub fn hint(&self) -> &str {
        &self.hand.hint
    }

    /// The mark the pointer is on, and what there is to tell of it.
    pub fn tip(&self) -> Option<&Spot> {
        let lines = self.hand.tip.as_ref()?;
        self.paper.spots.iter().find(|s| s.lines == *lines)
    }

    pub fn set_magnet(&mut self, is_on: bool) {
        self.hand.is_magnetic = is_on;
    }

    /// Whether drawings are put above the finger rather than under it.
    pub fn set_lifts_drawing(&mut self, is_on: bool) {
        self.hand.lifts_drawing = is_on;
    }

    /// Has the next press pick a bar.
    pub fn pick_bar(&mut self, is_on: bool) {
        self.hand.is_picking = is_on;
        self.hand.cursor = if is_on { Cursor::Cross } else { Cursor::Arrow };
        self.spoil_top();
    }

    pub fn selected_drawings(&self) -> Vec<String> {
        let Some(lead) = &self.hand.selected else {
            return Vec::new();
        };
        let together = self.hand.together.as_ref().filter(|(own, _)| own == lead);
        together.map_or_else(|| vec![lead.clone()], |(_, ids)| ids.clone())
    }

    pub(crate) fn is_selected(&self, id: &str) -> bool {
        let Some(lead) = &self.hand.selected else {
            return false;
        };
        let together = self.hand.together.as_ref().filter(|(own, _)| own == lead);
        lead == id || together.is_some_and(|(_, ids)| ids.iter().any(|own| own == id))
    }

    pub fn select_drawings(&mut self, ids: &[String]) {
        let lead = self.seen_drawings().rev().find(|d| ids.contains(&d.id)).map(|d| d.id.clone());
        self.hand.selected = lead;
        self.hand.together = self.hand.selected.clone().filter(|_| ids.len() > 1).map(|lead| (lead, ids.to_vec()));
        self.spoil();
    }

    fn select_hit(&mut self, id: &str) {
        let is_together = self.is_selected(id);
        self.hand.together = self.hand.together.take().filter(|_| is_together).map(|(_, ids)| (id.to_string(), ids));
        self.hand.selected = Some(id.to_string());
    }

    /// The drawing here, and what of it.
    fn hit(&self, x: f64, y: f64) -> Option<(&Drawing, Handle)> {
        if !self.is_on_prices(x, y) {
            return None;
        }
        let sheet = self.sheet();
        self.seen_drawings().rev().find_map(|d| Some((d, sheet::hit(&sheet, d, (x, y))?)))
    }

    fn hit_bell(&self, x: f64, y: f64) -> Option<String> {
        if self.bells.is_empty() {
            return None;
        }
        let sheet = self.sheet();
        let mut bells = self.bells_at(&sheet);
        bells.find(|(_, bx, by)| apart((x, y), (*bx, *by)) <= 9.0).map(|(d, ..)| d.id.clone())
    }

    fn is_at_level(&self, price: f64, y: f64) -> bool {
        (self.main.y(price) - y).abs() < NEAR_LEVEL
    }

    fn hit_alert(&self, x: f64, y: f64) -> Option<usize> {
        self.alerts.iter().position(|a| self.is_at_level(a.price, y)).filter(|_| self.is_on_prices(x, y))
    }

    fn hit_trade(&self, x: f64, y: f64) -> Option<usize> {
        let is_here = |l: &TradeLine| l.id.is_some() && self.is_at_level(l.price, y);
        self.trades.iter().position(is_here).filter(|_| self.is_on_prices(x, y))
    }

    fn hit_study(&self, x: f64, y: f64, pane: Pane) -> Option<String> {
        let members: &[usize] = match pane {
            Pane::Main => &self.studies.overlays,
            Pane::Sub(k) => &self.studies.subs[k].members[1..],
        };
        let i = round(self.time.index(x));
        let is_near = |k: &&usize| {
            let a = &self.studies.all[**k];
            let scale = a.scale.as_ref().unwrap_or(self.scale(pane));
            let is_line_near = |(k, s): (usize, &Series)| {
                let at = i - f64::from(s.line.offset);
                let value = s.values.get(at as usize).filter(|v| at >= 0.0 && v.is_finite());
                !styled(&a.own, &a.runner, k).hidden && value.is_some_and(|v| (scale.y(*v) - y).abs() < 6.0)
            };
            !a.own.hidden && a.runner.showing.series.iter().enumerate().any(is_line_near)
        };
        members.iter().rev().find(is_near).map(|k| self.studies.all[*k].own.uid.clone())
    }

    fn region(&self, x: f64, y: f64) -> Region {
        if y >= self.paper.plot_h {
            Region::TimeAxis
        } else if x >= self.paper.plot_w {
            Region::PriceAxis(self.pane_at(y))
        } else {
            Region::Plot(self.pane_at(y))
        }
    }

    /// The pane whose upper border is here.
    fn border_at(&self, y: f64, slop: f64) -> Option<usize> {
        let is_open = |k: usize| !self.studies.owner(k).own.hidden;
        let is_here = |k: &usize| (y - self.studies.subs[*k].scale.top).abs() <= slop;
        if y >= self.paper.plot_h {
            return None;
        }
        (0..self.studies.subs.len()).find(|k| is_open(*k) && (*k == 0 || is_open(k - 1)) && is_here(k))
    }

    /// The bar and price nearest to a place.
    fn snap(&self, x: f64, y: f64) -> Point {
        let i = round(self.time.index(x));
        let y = y.min(self.main.bottom());
        let bar = self.bars.get(i as usize).filter(|_| self.hand.is_magnetic && i >= 0.0);
        let away = |price: f64| (self.main.y(price) - y).abs();
        let near = bar.map(|c| {
            let nearer = |a: f64, b: f64| if away(b) < away(a) { b } else { a };
            [c.high, c.low, c.close].into_iter().fold(c.open, nearer)
        });
        (self.time_at(i), near.filter(|p| away(*p) < MAGNET_REACH).unwrap_or_else(|| self.main.price(y)))
    }

    fn screen(&self, p: Point) -> Point {
        (self.time_x(p.0), self.main.y(p.1))
    }

    /// The pointer is pressed at a place on the chart.
    pub fn press(&mut self, x: f64, y: f64, held: Held) {
        self.press_at(x - self.paper.left_w, y, held, false);
    }

    fn press_at(&mut self, x: f64, y: f64, held: Held, is_touch: bool) {
        if self.bars.is_empty() {
            return;
        }
        if let Some(sub) = self.border_at(y, if is_touch { BORDER_TOUCH } else { BORDER }) {
            let above = sub.checked_sub(1).map_or(self.main.height, |k| self.studies.subs[k].scale.height);
            let below = self.studies.subs[sub].scale.height;
            self.hand.drag = Some(Drag::Border { sub, start: y, above, below });
            return;
        }
        let pane = match self.region(x, y) {
            Region::TimeAxis => {
                self.hand.drag = Some(Drag::TimeAxis { last: x });
                return;
            }
            Region::PriceAxis(pane) => {
                self.hand.drag = Some(Drag::PriceAxis { last: (x, y), pane, is_scaling: false });
                return;
            }
            Region::Plot(pane) => pane,
        };
        if !is_touch && self.is_on_plus(x, y) {
            self.hand.drag = Some(Drag::Plus(self.main.price(y)));
            return;
        }
        let is_main = pane == Pane::Main;
        self.hand.passing = None;
        if self.hand.is_picking {
            let last = self.bars.len() as f64 - 1.0;
            let i = clamp(round(self.time.index(x)), 0.0, last) as usize;
            self.pick_bar(false);
            self.news.push(News::BarPicked(i));
            return;
        }
        match self.hand.tool {
            Tool::Zoom => {
                self.hand.drag = Some(Drag::Zoom { from: x, to: x });
                return;
            }
            Tool::Eraser => {
                if let Some(id) = self.hit(x, y).map(|(d, _)| d.id.clone()) {
                    self.delete_drawings(&[id]);
                }
                return;
            }
            _ => {}
        }
        let is_pointing = self.hand.tool.is_pointer();
        if is_main && (!is_pointing || held == Held::Shift || self.hand.draft.is_some()) {
            let y = self.lifted(y, is_touch);
            self.place(x, y, is_pointing);
            return;
        }
        if is_main && is_pointing && self.press_line(x, y) {
            return;
        }
        if is_main && is_pointing && held == Held::Ctrl {
            self.press_to_select(x, y);
            return;
        }
        self.press_drawing(x, y, pane);
    }

    /// Selects the drawing here too, or no longer, or begins a box around several.
    fn press_to_select(&mut self, x: f64, y: f64) {
        let Some(id) = self.hit(x, y).map(|(d, _)| d.id.clone()) else {
            self.hand.drag = Some(Drag::Box { from: (x, y), to: (x, y) });
            return;
        };
        let mut ids = self.selected_drawings();
        if ids.contains(&id) {
            ids.retain(|own| *own != id);
        } else {
            ids.push(id);
        }
        self.select_drawings(&ids);
    }

    fn select_in_box(&mut self, from: Point, to: Point) {
        let sheet = self.sheet();
        let inside = self.seen_drawings().filter(|d| sheet::touches_box(&sheet, d, from, to));
        let mut ids = self.selected_drawings();
        ids.extend(inside.map(|d| d.id.clone()).collect::<Vec<_>>());
        self.select_drawings(&ids);
    }

    /// Takes hold of a bell, an alert or an order, if one is here.
    fn press_line(&mut self, x: f64, y: f64) -> bool {
        if let Some(id) = self.hit_bell(x, y) {
            self.news.push(News::BellPressed(id));
            return true;
        }
        let alert = self.hit_alert(x, y);
        self.hand.selected_alert = alert.map(|k| self.alerts[k].id.clone());
        if let Some(k) = alert {
            (self.hand.selected, self.hand.drag) = (None, Some(Drag::Alert(k)));
            self.spoil();
            return true;
        }
        if let Some(k) = self.hit_trade(x, y) {
            self.hand.drag = Some(Drag::Trade(k));
            return true;
        }
        false
    }

    /// Takes hold of the drawing here, or of the chart itself.
    fn press_drawing(&mut self, x: f64, y: f64, pane: Pane) {
        self.spoil();
        let hit = self.hit(x, y).filter(|_| self.hand.tool.is_pointer());
        let Some((id, is_locked, handle)) = hit.map(|(d, handle)| (d.id.clone(), d.locked, handle)) else {
            self.hand.selected = None;
            self.hand.drag = Some(Drag::Pan { last: (x, y), pane });
            self.hand.cursor = Cursor::Grabbing;
            return;
        };
        self.select_hit(&id);
        if is_locked {
            return;
        }
        let others = self.drawings.iter().filter(|d| d.id != id && !d.locked && self.is_selected(&d.id));
        let mut ids: Vec<String> = others.map(|d| d.id.clone()).collect();
        let handle = if ids.is_empty() { handle } else { Handle::Body };
        ids.push(id);
        let (index, price) = (self.time.index(x), self.main.price(y));
        self.hand.drag = Some(Drag::Drawings { before: self.drawings.clone(), ids, handle, index, price });
    }

    /// The pointer moves over the chart.
    pub fn motion(&mut self, x: f64, y: f64) {
        let x = x - self.paper.left_w;
        self.hand.hover = (x >= 0.0).then_some((x, y));
        self.hand.key_index = None;
        self.move_to(x, y, false);
    }

    fn move_to(&mut self, x: f64, y: f64, is_touch: bool) {
        let count = self.bars.len();
        self.hand.is_finger = is_touch;
        match self.hand.drag.take() {
            None | Some(Drag::Crosshair | Drag::Pinch { .. }) => {
                self.move_free(x, y, is_touch);
                return;
            }
            Some(Drag::Zoom { from, .. }) => {
                self.hand.drag = Some(Drag::Zoom { from, to: clamp(x, 0.0, self.paper.plot_w) });
                self.spoil_top();
                return;
            }
            Some(Drag::Box { from, .. }) => {
                let bottom = self.main.top + self.main.height;
                let to = (clamp(x, 0.0, self.paper.plot_w), clamp(y, self.main.top, bottom));
                self.hand.drag = Some(Drag::Box { from, to });
                self.spoil_top();
                return;
            }
            Some(Drag::Pan { last, pane }) => {
                self.time.pan(x - last.0);
                self.time.constrain(count);
                let scale = self.scale_mut(pane);
                scale.auto &= (y - last.1).abs() < PAN_SLOP;
                let held = if scale.auto { last.1 } else { y };
                if !scale.auto {
                    scale.pan(y - last.1);
                }
                self.hand.drag = Some(Drag::Pan { last: (x, held), pane });
            }
            Some(Drag::TimeAxis { last }) => {
                self.time.zoom(((x - last) * 0.008).exp(), self.paper.plot_w);
                self.time.constrain(count);
                self.hand.drag = Some(Drag::TimeAxis { last: x });
            }
            Some(Drag::PriceAxis { last, pane, is_scaling }) => {
                self.hand.drag = Some(self.drag_price_axis((x, y), last, pane, is_scaling));
            }
            Some(Drag::Border { sub, start, above, below }) => {
                self.drag_border(sub, y - start, above, below);
                self.hand.drag = Some(Drag::Border { sub, start, above, below });
            }
            Some(Drag::Alert(k)) => {
                let price = self.snap(x, y).1;
                self.alerts[k].price = price;
                self.hand.drag = Some(Drag::Alert(k));
            }
            Some(Drag::Trade(k)) => {
                let price = self.snap(x, y).1;
                self.trades[k].price = price;
                self.hand.drag = Some(Drag::Trade(k));
            }
            Some(Drag::Plus(price)) => self.hand.drag = Some(Drag::Plus(price)),
            Some(Drag::Drawings { before, ids, handle, index, price }) => {
                self.drag_drawings(x, y, &before, &ids, handle, (index, price));
                self.hand.drag = Some(Drag::Drawings { before, ids, handle, index, price });
            }
        }
        self.spoil();
    }

    fn drag_price_axis(&mut self, at: Point, last: Point, pane: Pane, is_scaling: bool) -> Drag {
        let (dx, dy) = (at.0 - last.0, at.1 - last.1);
        if !is_scaling && dx.hypot(dy) < AXIS_SLOP {
            return Drag::PriceAxis { last, pane, is_scaling };
        }
        if !is_scaling && dx.abs() > dy.abs() {
            return Drag::Pan { last: at, pane };
        }
        let scale = self.scale_mut(pane);
        scale.auto &= is_scaling;
        scale.scale((dy * 0.006).exp());
        Drag::PriceAxis { last: (last.0, at.1), pane, is_scaling: true }
    }

    fn drag_border(&mut self, sub: usize, dy: f64, above: f64, below: f64) {
        let room = self.paper.room;
        if room <= 0.0 || sub >= self.studies.subs.len() {
            return;
        }
        if sub == 0 {
            let most = (below + above - room * LEAST_MAIN_SHARE).max(LEAST_SUB);
            self.size_pane(sub, clamp(below - dy, LEAST_SUB, most) / room);
        } else {
            let by = clamp(dy, LEAST_SUB - above, below - LEAST_SUB);
            self.size_pane(sub - 1, (above + by) / room);
            self.size_pane(sub, (below - by) / room);
        }
    }

    fn size_pane(&mut self, sub: usize, size: f64) {
        let uid = self.studies.owner(sub).own.uid.clone();
        self.pane_sizes.retain(|(own, _)| *own != uid);
        self.pane_sizes.push((uid, size));
    }

    fn drag_drawings(&mut self, x: f64, y: f64, before: &[Drawing], ids: &[String], handle: Handle, from: Point) {
        let to = self.snap(x, y);
        let (by, price) = (self.time.index(x) - from.0, self.main.price(y) - from.1);
        let mut drawings = std::mem::take(&mut self.drawings);
        for d in drawings.iter_mut().filter(|d| ids.contains(&d.id)) {
            let Some(own) = before.iter().find(|own| own.id == d.id) else {
                continue;
            };
            let is_free = matches!(d.kind, Kind::Brush | Kind::Highlighter);
            let shift = |time: f64| {
                let i = self.index_of(time) + by;
                self.time_at(if is_free { i } else { round(i) })
            };
            d.drag(own, handle, to, shift, price);
        }
        self.drawings = drawings;
    }

    /// The pointer moves without holding anything.
    fn move_free(&mut self, x: f64, y: f64, is_touch: bool) {
        self.spoil_top();
        if self.hand.draft.is_some() {
            let y = self.lifted(y, is_touch);
            if is_touch && self.hand.lifts_drawing {
                self.hand.hover = Some((x, y));
            }
            self.move_draft(x, y);
            self.spoil();
        }
        let is_pointing = self.hand.tool.is_pointer();
        let bell = self.hit_bell(x, y).filter(|_| is_pointing);
        let hint = bell.as_ref().and_then(|id| self.bells.get(id)).map(|b| b.title.clone());
        self.hand.hint = hint.unwrap_or_default();
        let can_point = is_pointing && bell.is_none();
        let spot = self.paper.spots.iter().find(|s| apart((x, y), (s.x, s.y)) <= 10.0);
        self.hand.tip = spot.filter(|_| can_point).map(|s| s.lines.clone());

        let alert = self.hit_alert(x, y).filter(|_| can_point).map(|k| self.alerts[k].id.clone());
        let trade = self.hit_trade(x, y).filter(|_| can_point && alert.is_none());
        let trade = trade.and_then(|k| self.trades[k].id.clone());
        let can_take = (can_point || self.is_erasing()) && alert.is_none() && trade.is_none();
        let hit = if can_take { self.hit(x, y).map(|(d, handle)| (d.id.clone(), handle)) } else { None };
        let hovers = (alert, trade, hit);
        let hand = &mut self.hand;
        let before = (hand.hovered_alert.take(), hand.hovered_trade.take(), hand.hovered.take());
        let is_same = before == hovers;
        (hand.hovered_alert, hand.hovered_trade, hand.hovered) = hovers;
        if !is_same {
            self.spoil();
        }
        self.hand.cursor = if bell.is_some() { Cursor::Hand } else { self.cursor_for(x, y) };
    }

    fn cursor_for(&self, x: f64, y: f64) -> Cursor {
        if self.is_on_plus(x, y) {
            return Cursor::Hand;
        }
        if self.border_at(y, BORDER).is_some() {
            return Cursor::Row;
        }
        match self.region(x, y) {
            Region::TimeAxis => return Cursor::Sideways,
            Region::PriceAxis(_) => return Cursor::UpDown,
            Region::Plot(_) => {}
        }
        let hovered = self.hand.hovered.as_ref();
        match self.hand.tool {
            Tool::Eraser => {
                let goes = hovered.and_then(|(id, _)| self.drawing(id)).is_some_and(|d| !d.locked);
                if goes { Cursor::Hand } else { Cursor::Arrow }
            }
            Tool::Zoom => Cursor::ZoomIn,
            Tool::Draw(_) => Cursor::Cross,
            Tool::Pointer(_) if self.hand.hovered_alert.is_some() || self.hand.hovered_trade.is_some() => {
                Cursor::UpDown
            }
            Tool::Pointer(pointer) => match (hovered, pointer) {
                (Some((_, Handle::Body)), _) => Cursor::Move,
                (Some(_), _) => Cursor::Hand,
                (None, Pointer::Cross) => Cursor::Cross,
                (None, Pointer::Dot) => Cursor::Hidden,
                _ => Cursor::Arrow,
            },
        }
    }

    /// The pointer is let go.
    pub fn release(&mut self, x: f64, y: f64) {
        self.release_at(x - self.paper.left_w, y);
    }

    fn release_at(&mut self, x: f64, y: f64) {
        match self.hand.drag.take() {
            Some(Drag::Drawings { before, .. }) => {
                if before != self.drawings {
                    self.history.record(before);
                }
                self.told_drawings();
            }
            Some(Drag::Alert(k)) => {
                let a = &self.alerts[k];
                self.news.push(News::AlertMoved(a.id.clone(), a.price));
            }
            Some(Drag::Trade(k)) => {
                if let Some(id) = self.trades[k].id.clone() {
                    self.news.push(News::TradeMoved(id, self.trades[k].price));
                }
            }
            Some(Drag::Border { .. }) if !self.pane_sizes.is_empty() => {
                self.news.push(News::PanesSized(self.pane_sizes.clone()));
            }
            Some(Drag::Plus(price)) => self.news.push(News::PricePlus { x: x + self.paper.left_w, y, price }),
            Some(Drag::Box { from, to }) => self.select_in_box(from, to),
            Some(Drag::Zoom { from, to }) => {
                self.zoom_to(from, to);
                self.put_tool_away();
            }
            _ => {}
        }
        let drawn = self.hand.draft.as_ref().filter(|d| matches!(d.kind, Kind::Brush | Kind::Highlighter));
        if let Some(count) = drawn.map(|d| d.points.len()) {
            if count >= 2 {
                self.finish_draft();
            } else {
                self.hand.drop_draft();
            }
        } else if self.hand.draft.is_some() && self.hand.drafting.origin.is_some_and(|o| apart(o, (x, y)) > 6.0) {
            self.advance_draft();
        }
        self.hand.cursor = self.cursor_for(x, y);
        self.spoil();
    }

    fn zoom_to(&mut self, a: f64, b: f64) {
        if (b - a).abs() < 4.0 {
            return;
        }
        let (from, to) = (self.time.index(a.min(b)), self.time.index(a.max(b)));
        self.time.spacing = clamp(self.paper.plot_w / (to - from).max(1.0), NARROWEST, self.time.widest);
        self.center_on((from + to) / 2.0);
        self.main.auto = true;
    }

    /// The pointer leaves the chart.
    pub fn leave(&mut self) {
        self.hand.tip = None;
        if self.hand.drag.is_some() || self.hand.touch.has_crosshair {
            return;
        }
        self.hand.hover = None;
        if self.hand.hovered.take().is_some() {
            self.spoil();
        }
        self.spoil_top();
    }

    /// The wheel is turned, or two fingers slide. `is_fine` is for a pinch on a touchpad.
    pub fn wheel(&mut self, x: f64, dx: f64, dy: f64, is_fine: bool) {
        if self.bars.is_empty() {
            return;
        }
        if dx.abs() > dy.abs() && !is_fine {
            self.time.pan(-dx);
        } else {
            let speed = if is_fine { 0.01 } else { 0.0015 };
            self.time.zoom((-dy * speed).exp(), (x - self.paper.left_w).min(self.paper.plot_w));
        }
        self.time.constrain(self.bars.len());
        self.spoil();
    }

    pub fn double_press(&mut self, x: f64, y: f64) {
        let x = x - self.paper.left_w;
        self.spoil();
        match self.region(x, y) {
            Region::PriceAxis(pane) => self.scale_mut(pane).auto = true,
            Region::TimeAxis => self.reset_view(),
            Region::Plot(_) if self.hand.tool.is_pointer() => {
                if let Some(k) = self.hit_alert(x, y) {
                    self.news.push(News::AlertOpened(self.alerts[k].id.clone()));
                } else if let Some(d) = self.hit(x, y).map(|(d, _)| d.clone()).filter(|d| !d.locked) {
                    self.news.push(if d.kind.is_note() {
                        News::WriteNote(Box::new(d))
                    } else {
                        News::DrawingOpened(d.id)
                    });
                }
            }
            Region::Plot(_) => {}
        }
    }

    /// A menu is asked for.
    pub fn open_menu(&mut self, x: f64, y: f64) {
        if self.bars.is_empty() {
            return;
        }
        let own_x = x - self.paper.left_w;
        let region = self.region(own_x, y);
        let (pane, is_plot) = match region {
            Region::TimeAxis => (None, false),
            Region::PriceAxis(pane) => (Some(pane), false),
            Region::Plot(pane) => (Some(pane), true),
        };
        let drawing = if is_plot { self.hit(own_x, y).map(|(d, _)| d.id.clone()) } else { None };
        if let Some(id) = &drawing {
            self.select_hit(id);
            self.spoil();
        }
        let line = pane.filter(|_| is_plot && drawing.is_none()).and_then(|pane| self.hit_study(own_x, y, pane));
        let owner = match pane {
            Some(Pane::Sub(k)) => Some(self.studies.owner(k).own.uid.clone()),
            _ => None,
        };
        let alert = self.hit_alert(own_x, y).filter(|_| is_plot).map(|k| self.alerts[k].id.clone());
        self.news.push(News::Menu(MenuAt {
            x,
            y,
            region,
            price: pane.map(|pane| self.scale(pane).price(y)),
            precision: self.pane_precision(pane.unwrap_or(Pane::Main)),
            drawing,
            indicator: line.or(owner),
            alert,
        }));
    }

    fn lifted(&self, y: f64, is_touch: bool) -> f64 {
        if is_touch && self.hand.lifts_drawing { (y - ABOVE_FINGER).max(0.0) } else { y }
    }

    /// Puts a point of a drawing here, or begins one.
    fn place(&mut self, x: f64, y: f64, passes: bool) {
        if self.hand.draft.is_some() {
            if self.hand.drafting.origin.is_none_or(|o| apart(o, (x, y)) >= SAME_SPOT) {
                self.move_draft(x, y);
                self.advance_draft();
                self.spoil();
            }
            return;
        }
        let at = self.snap(x, y);
        let kind = match self.hand.tool {
            Tool::Draw(kind) => kind,
            _ => Kind::Measure,
        };
        let count = match kind.family() {
            Family::Note | Family::Callout => {
                self.begin_note(kind, x, y, at);
                return;
            }
            Family::Position => {
                let position = self.new_position(kind, x, at);
                self.add_drawing(position);
                self.put_tool_away();
                return;
            }
            Family::Level => {
                self.add_level(at.1);
                self.put_tool_away();
                return;
            }
            Family::LevelFrom | Family::Moment | Family::Vwap | Family::Shape(1) => {
                let has_price = !matches!(kind, Kind::VLine | Kind::AnchoredVwap);
                let at = (at.0, if has_price { at.1 } else { 0.0 });
                self.add_drawing(self.styled(Drawing::new(kind, vec![at])));
                self.put_tool_away();
                return;
            }
            Family::Brush => 1,
            Family::Three => 3,
            Family::Two | Family::Shape(_) => 2,
        };
        self.hand.draft = Some(self.styled(Drawing::new(kind, vec![at; count])));
        self.hand.drafting = Draft { origin: Some((x, y)), is_on_third: false, passes };
        self.spoil();
    }

    fn begin_note(&mut self, kind: Kind, x: f64, y: f64, at: Point) {
        let mut points = vec![at];
        if kind == Kind::Callout {
            let time = self.time_at(round(self.time.index(x + 40.0)));
            points.push((time, self.main.price((y - 60.0).max(self.main.top + 20.0))));
        }
        let text = match kind {
            Kind::Table => "Header | Header\nCell | Cell",
            Kind::Icon => "⭐",
            _ => "",
        };
        let note = Drawing { text: text.to_string(), ..self.styled(Drawing::new(kind, points)) };
        self.put_tool_away();
        self.news.push(News::WriteNote(Box::new(note)));
    }

    /// A note as it was written. One left empty goes away.
    pub fn put_note(&mut self, note: Drawing) {
        let is_empty = note.text.trim().is_empty();
        let ids = [note.id.clone()];
        match (self.drawing(&note.id).is_some(), is_empty) {
            (true, true) => self.delete_drawings(&ids),
            (true, false) => self.change_drawings(&ids, |d| d.text.clone_from(&note.text)),
            (false, true) => {}
            (false, false) => self.add_drawing(note),
        }
    }

    /// Where the words of a note begin and how large they are.
    pub fn note_place(&self, note: &Drawing) -> ([f64; 4], f64) {
        let [x, y, w, h] = sheet::note_box(&self.sheet(), note).area;
        ([x + self.paper.left_w, y, w, h], sheet::note_font(note).size)
    }

    fn new_position(&self, kind: Kind, x: f64, (time, entry): Point) -> Drawing {
        let at = clamp(round(self.time.index(x)), 0.0, self.bars.len() as f64 - 1.0) as usize;
        let recent = &self.bars[at.saturating_sub(13)..=at];
        let range: f64 = recent.iter().map(|c| c.high - c.low).sum();
        let room = (self.main.max - self.main.min) / 4.0;
        let risk = (2.0 * range / recent.len() as f64).min(room);
        let risk = if risk == 0.0 { entry * 0.01 } else { risk };
        let sign = if kind == Kind::Long { 1.0 } else { -1.0 };
        let (from, to) = self.sight();
        let width = round((to - from) as f64 / 6.0).max(10.0);
        let end = self.time_at(round(self.time.index(x)) + width);
        let points = vec![(time, entry), (end, entry + sign * 2.0 * risk), (time, entry - sign * risk)];
        Drawing::new(kind, points)
    }

    fn move_draft(&mut self, x: f64, y: f64) {
        let Some(mut d) = self.hand.draft.take() else {
            return;
        };
        let at = self.snap(x, y);
        let last = d.points.len() - 1;
        let is_on_third = self.hand.drafting.is_on_third;
        match d.kind {
            Kind::Brush | Kind::Highlighter => {
                if apart((x, y), self.screen(d.points[last])) >= 3.0 {
                    d.points.push((self.time_at(self.time.index(x)), self.main.price(y)));
                }
            }
            Kind::Channel if is_on_third => d.offset = channel_offset(&self.sheet(), &d.points, x, at.1),
            Kind::Triangle | Kind::FibExtension | Kind::Pitchfork if !is_on_third => {
                (d.points[1], d.points[2]) = (at, at);
            }
            _ => d.points[last] = at,
        }
        self.hand.draft = Some(d);
    }

    /// Goes on to the next point of the drawing on its way, or finishes it.
    fn advance_draft(&mut self) {
        let Some(d) = self.hand.draft.as_ref() else {
            return;
        };
        let (n, kind) = (d.points.len(), d.kind);
        let (last, before) = (d.points[n - 1], d.points[n.saturating_sub(2)]);
        self.spoil();
        if let Family::Shape(count) = kind.family() {
            if count == 0 && n > 2 && apart(self.screen(last), self.screen(before)) < SAME_SPOT {
                self.drop_last_point();
                self.finish_draft();
                return;
            }
            if count == 0 || n < count {
                self.hand.draft.iter_mut().for_each(|d| d.points.push(last));
                self.hand.drafting.origin = None;
                return;
            }
        }
        let has_third = matches!(kind, Kind::Channel | Kind::Triangle | Kind::FibExtension | Kind::Pitchfork);
        if has_third && !self.hand.drafting.is_on_third {
            (self.hand.drafting.is_on_third, self.hand.drafting.origin) = (true, None);
            return;
        }
        self.finish_draft();
    }

    fn drop_last_point(&mut self) {
        if let Some(d) = &mut self.hand.draft {
            d.points.pop();
        }
    }

    fn finish_draft(&mut self) {
        let passes = self.hand.drafting.passes;
        let Some(mut d) = self.hand.draft.take() else {
            return;
        };
        self.hand.drop_draft();
        self.spoil();
        if passes {
            self.hand.passing = Some(d);
            return;
        }
        self.put_tool_away();
        match d.kind {
            Kind::Image => self.news.push(News::ChoosePicture(Box::new(d))),
            Kind::BarsPattern => {
                if self.copy_bars(&mut d) {
                    self.add_drawing(d);
                }
            }
            _ => self.add_drawing(d),
        }
    }

    /// Puts a drawing with its picture on the chart. `aspect` is the picture's height over its width.
    pub fn put_picture(&mut self, mut d: Drawing, source: &str, aspect: f64) {
        let (a, b) = (self.screen(d.points[0]), self.screen(d.points[1]));
        let way = if b.1 >= a.1 { 1.0 } else { -1.0 };
        d.points[1].1 = self.main.price(a.1 + way * (b.0 - a.0).abs() * aspect);
        d.picture = Some(source.to_string());
        self.add_drawing(d);
    }

    /// Takes the bars under a pattern into it. False when there are none.
    fn copy_bars(&self, d: &mut Drawing) -> bool {
        let ((t1, price), (t2, _)) = (d.points[0], d.points[1]);
        let from = first_at(&self.bars, t1.min(t2));
        let Some((_, to)) = self.between(t1, t2) else {
            return false;
        };
        let bars = &self.bars[from..=to];
        d.bars = bars.iter().map(|c| [c.open, c.high, c.low, c.close].map(|p| p - price)).collect();
        (d.points[0].0, d.points[1].0) = (self.bars[from].time as f64, self.bars[to].time as f64);
        true
    }

    /// Stops what is being drawn.
    pub fn cancel(&mut self) {
        self.hand.drop_draft();
        self.hand.passing = None;
        if self.hand.is_moving_drawing() {
            self.hand.drag = None;
        }
        self.spoil();
    }

    /// A key is pressed. False when the chart has no use for it.
    pub fn key(&mut self, key: Key, with_shift: bool) -> bool {
        match key {
            Key::Copy => {
                let ids = self.selected_drawings();
                if ids.is_empty() {
                    return false;
                }
                *COPIED.lock().unwrap_or_else(|e| e.into_inner()) = self.drawings_of(&ids);
            }
            Key::Paste => {
                let mut copied = COPIED.lock().unwrap_or_else(|e| e.into_inner());
                if copied.is_empty() {
                    return false;
                }
                *copied = self.copy_drawings(&copied);
            }
            Key::Undo if !with_shift => self.undo(),
            Key::Undo | Key::Redo => self.redo(),
            Key::Enter => return self.finish_open_shape(),
            Key::Escape => self.escape(),
            Key::Delete => return self.delete_selected(),
            Key::Up => return self.zoom_by_key(1.25),
            Key::Down => return self.zoom_by_key(0.8),
            Key::Left | Key::Right | Key::Home | Key::End => return self.walk(key, with_shift),
        }
        true
    }

    /// Finishes a drawing that may have any number of points.
    fn finish_open_shape(&mut self) -> bool {
        let is_open = |d: &&Drawing| d.kind.family() == Family::Shape(0) && d.points.len() >= 3;
        if self.hand.draft.as_ref().filter(is_open).is_none() {
            return false;
        }
        self.drop_last_point();
        self.finish_draft();
        true
    }

    fn escape(&mut self) {
        self.stop_walking();
        (self.hand.selected, self.hand.selected_alert, self.hand.passing) = (None, None, None);
        self.hand.drop_draft();
        if !self.hand.tool.is_pointer() {
            self.put_tool_away();
        }
        self.spoil();
    }

    fn delete_selected(&mut self) -> bool {
        if let Some(id) = self.hand.selected_alert.take() {
            self.news.push(News::AlertDeleted(id));
            return true;
        }
        let selected = self.selected_drawings();
        self.delete_drawings(&selected);
        !selected.is_empty()
    }

    /// Moves the crosshair from bar to bar.
    fn walk(&mut self, key: Key, with_shift: bool) -> bool {
        let Some(last) = self.bars.len().checked_sub(1) else {
            return false;
        };
        let at = self.hand.key_index.unwrap_or(last);
        let step = if with_shift { 10 } else { 1 };
        let i = match key {
            Key::Left => at.saturating_sub(step),
            Key::Right => (at + step).min(last),
            Key::Home => 0,
            _ => last,
        };
        self.hand.key_index = Some(i);
        let margin = (self.paper.plot_w / 4.0).min(4.0 * self.time.spacing);
        let (x, end) = (self.time.x(i as f64), self.paper.plot_w - margin);
        if x < margin {
            self.time.pan(margin - x);
        } else if x > end {
            self.time.pan(end - x);
        }
        self.time.constrain(last + 1);
        self.spoil();
        true
    }

    fn zoom_by_key(&mut self, factor: f64) -> bool {
        if self.bars.is_empty() {
            return false;
        }
        let anchor = self.hand.key_index.map_or(self.paper.plot_w, |i| self.time.x(i as f64));
        self.time.zoom(factor, anchor.min(self.paper.plot_w));
        self.time.constrain(self.bars.len());
        self.spoil();
        true
    }

    /// Takes the crosshair away that was moved by keys.
    pub fn stop_walking(&mut self) {
        if self.hand.key_index.take().is_some() {
            self.hand.hover = None;
            self.spoil_top();
        }
    }

    /// A finger touches the chart, moves on it, or leaves it.
    pub fn touch(&mut self, finger: u64, phase: Phase, x: f64, y: f64, now: Instant) {
        let at = (x - self.paper.left_w, y);
        let (gesture, is_taken) = self.hand.touch.event(finger, phase, at, now);
        if phase == Phase::Down && !is_taken {
            self.hand.hover = None;
            self.press_at(at.0, at.1, Held::Nothing, true);
        }
        let is_crosshair = matches!(self.hand.drag, Some(Drag::Crosshair));
        if phase == Phase::Move && is_crosshair {
            self.hand.hover = Some(at);
            self.spoil_top();
        } else if phase == Phase::Move && !is_taken {
            self.move_to(at.0, at.1, true);
        }
        let was_pinched = matches!(self.hand.drag, Some(Drag::Pinch { .. }));
        if let Some(gesture) = gesture {
            self.gesture(gesture);
        }
        if phase == Phase::Up && !was_pinched && !is_crosshair {
            self.hand.hover = None;
            self.release_at(at.0, at.1);
        }
    }

    /// When a finger that rests has to be looked at again.
    pub fn next_touch(&self) -> Option<Instant> {
        self.hand.touch.due()
    }

    pub fn check_touch(&mut self, now: Instant) {
        if let Some(gesture) = self.hand.touch.check(now) {
            self.gesture(gesture);
        }
    }

    fn gesture(&mut self, gesture: Gesture) {
        match gesture {
            Gesture::Rest(at) => {
                if let Some(Drag::Drawings { before, .. }) = &mut self.hand.drag {
                    self.drawings = std::mem::take(before);
                    self.hand.drag = None;
                }
                if matches!(self.hand.drag, None | Some(Drag::Pan { .. })) {
                    (self.hand.drag, self.hand.hover) = (Some(Drag::Crosshair), Some(at));
                }
            }
            Gesture::RestEnds((x, y)) => {
                if matches!(self.hand.drag, Some(Drag::Crosshair)) {
                    (self.hand.drag, self.hand.hover) = (None, None);
                    self.open_menu(x + self.paper.left_w, y);
                }
            }
            Gesture::Tap(at) => {
                let spot = self.paper.spots.iter().find(|s| apart(at, (s.x, s.y)) <= 10.0);
                self.hand.tip = spot.filter(|_| self.hand.tool.is_pointer()).map(|s| s.lines.clone());
            }
            Gesture::DoubleTap => self.reset_view(),
            Gesture::PinchBegins(x) => {
                self.hand.drag = Some(Drag::Pinch { anchor: self.time.index(x), spacing: self.time.spacing });
                self.hand.hover = None;
            }
            Gesture::Pinch(factor, x) => {
                if let Some(Drag::Pinch { anchor, spacing }) = self.hand.drag {
                    self.time.spacing = clamp(spacing * factor, NARROWEST, self.time.widest);
                    self.time.right = anchor + (self.time.width - x) / self.time.spacing;
                    self.time.constrain(self.bars.len());
                }
            }
            Gesture::PinchEnds(rest) => self.hand.drag = rest.map(|last| Drag::Pan { last, pane: Pane::Main }),
        }
        self.spoil();
    }
}
