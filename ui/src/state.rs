//! What is remembered from one picture of the window to the next: what is scrolled, typed in, held and hovered. It turns what
//! the pointer and keys do into the messages nodes were given.

use crate::field::{Field, FieldKind, Move, Typing, byte_at};
use crate::layout::{Rect, Room, Scrolled};
use crate::node::{Cursor, Drag, DragPhase, Kind, Node, OnDrag, OnHover, Place, Side, column, scroll, text};
use crate::palette::Palette;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tickr_marks::{Canvas, Face, Font};
use tickr_paint::Fonts;

/// How long the pointer rests on something before its hint shows, and how long after one the next shows at once.
const HINT_AFTER: Duration = Duration::from_millis(450);
const HINT_AGAIN: Duration = Duration::from_millis(300);
const DOUBLE: Duration = Duration::from_millis(400);
/// How far the pointer goes before something is dragged.
const SLOP: f64 = 4.0;
const OPTION: f64 = 30.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mods {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Button {
    Left,
    Right,
    Middle,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Key {
    /// What was typed.
    Text(String),
    Enter,
    Escape,
    Tab,
    Backspace,
    Delete,
    Left,
    Right,
    Up,
    Down,
    Home,
    End,
    PageUp,
    PageDown,
}

/// What a field wants from the clipboard.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Edit {
    Copy(String),
    Paste,
}

/// Which children lead to a node, from the window down.
pub(crate) type Path = Vec<u32>;

#[derive(Clone, Debug, PartialEq, Eq)]
enum Focus {
    Field(u64),
    Node(Path),
}

struct Held<M> {
    path: Path,
    from: (f64, f64),
    drag: Option<(OnDrag<M>, Rect)>,
    has_moved: bool,
    selects: Option<u64>,
    with_shift: bool,
    /// The bar of something that scrolls, and how far it goes for each step of the pointer.
    bar: Option<(u64, f64, f64)>,
}

/// A list of choices that is open: whose, and which one the keys are at.
struct Opened {
    id: u64,
    at: Option<usize>,
}

pub struct Ui<M> {
    pub fonts: Arc<Fonts>,
    pub palette: Palette,
    pub(crate) scrolled: HashMap<u64, Scrolled>,
    focus: Option<Focus>,
    /// Whether what has focus was reached with the keys, which shows a ring around it.
    by_key: bool,
    pub(crate) typing: Option<(u64, Typing)>,
    pointer: Option<(f64, f64)>,
    hovered: Path,
    held: Option<Held<M>>,
    opened: Option<Opened>,
    seen_fields: HashSet<u64>,
    /// The field that is to have the keys once it is there.
    wants_focus: Option<u64>,
    resting: Option<(Path, Instant)>,
    hint_until: Option<Instant>,
    last_press: Option<(Instant, (f64, f64), u32)>,
    edits: Vec<Edit>,
    /// What opened under something, to be drawn once the rest of its layer is.
    /// What an input method is still making, shown where it will go.
    pub(crate) composing: String,
    /// Where the caret was drawn, for the input method's own window.
    pub(crate) caret_area: std::cell::Cell<Option<Rect>>,
    pub(crate) late: std::cell::RefCell<Vec<(Path, crate::draw::Above)>>,
}

/// The window as it is shown: what was built, laid out.
pub struct Frame<M> {
    /// The window's own nodes, then what lies over them.
    pub(crate) roots: Vec<Node<M>>,
    pub(crate) window: Rect,
}

pub(crate) const BASE_FONT: Font = Font::new(13.0).face(Face::Text);

impl<M: Clone + 'static> Ui<M> {
    pub fn new(fonts: Arc<Fonts>, palette: Palette) -> Ui<M> {
        Ui {
            fonts,
            palette,
            scrolled: HashMap::new(),
            focus: None,
            by_key: false,
            typing: None,
            pointer: None,
            hovered: Path::new(),
            held: None,
            opened: None,
            seen_fields: HashSet::new(),
            wants_focus: None,
            resting: None,
            hint_until: None,
            last_press: None,
            edits: Vec::new(),
            composing: String::new(),
            caret_area: std::cell::Cell::default(),
            late: std::cell::RefCell::default(),
        }
    }

    /// Lays a window out and draws it.
    pub fn frame(&mut self, root: Node<M>, (w, h): (f64, f64), c: &mut Canvas, now: Instant) -> Frame<M> {
        let window = Rect { x: 0.0, y: 0.0, w, h };
        let mut frame = Frame { roots: vec![root], window };
        self.arrange(&mut frame, 0);
        self.keep_fields(&frame);
        if let Some(over) = self.opened_list(&frame) {
            frame.roots.push(column().child(over));
            self.arrange(&mut frame, 1);
        }
        self.hovered = self.pointer.map_or(Path::new(), |p| frame.path_at(p));
        if self.held.is_none()
            && let Some(over) = self.hint(&frame, now)
        {
            let k = frame.roots.len();
            frame.roots.push(column().child(over));
            self.arrange(&mut frame, k);
        }
        self.draw(&frame, c);
        frame
    }

    fn arrange(&mut self, frame: &mut Frame<M>, k: usize) {
        let window = frame.window;
        let fonts = self.fonts.clone();
        let mut room = Room { fonts: &fonts, window, scrolled: &mut self.scrolled };
        frame.roots[k].arrange(&mut room, BASE_FONT, window, window);
    }

    /// Gives the keys to a field that asks for them when it first shows, and forgets those that are gone.
    fn keep_fields(&mut self, frame: &Frame<M>) {
        let mut now = HashSet::new();
        let asked = self.wants_focus.take();
        let mut wanted = None;
        let mut value = None;
        frame.roots[0].each_field(&mut |id, f| {
            now.insert(id);
            if f.takes_focus && !self.seen_fields.contains(&id) || asked == Some(id) {
                wanted = Some((id, f.value.clone()));
            }
            if self.typing.as_ref().is_some_and(|(own, _)| *own == id) {
                value = Some(f.value.clone());
            }
        });
        self.seen_fields = now;
        if let Some((id, value)) = wanted {
            self.focus = Some(Focus::Field(id));
            self.typing = Some((id, Typing::new(&value, true)));
            return;
        }
        match (&mut self.typing, value) {
            (Some((_, typing)), Some(value)) => typing.set(&value),
            (Some((id, _)), None) => {
                if self.focus == Some(Focus::Field(*id)) {
                    self.focus = None;
                }
                self.typing = None;
            }
            _ => {}
        }
    }

    fn opened_list(&mut self, frame: &Frame<M>) -> Option<Node<M>> {
        let opened = self.opened.as_ref()?;
        let Some(own) = frame.roots[0].find(opened.id) else {
            self.opened = None;
            return None;
        };
        let Kind::Choice { options, chosen } = &own.kind else {
            return None;
        };
        let p = self.palette;
        let option = |(k, (label, message)): (usize, &(String, M))| {
            let is_chosen = *chosen == Some(k);
            let own = crate::node::row().height(OPTION).pad_xy(10.0, 0.0).round(6.0).hover_back(p.hover);
            own.child(text(label.clone()).shrink())
                .when(is_chosen, Node::bold)
                .when(opened.at == Some(k), |n| n.back(p.hover))
                .press(message.clone())
        };
        let at = opened.at.or(*chosen).unwrap_or(0) as f64;
        let rows = column().children(options.iter().enumerate().map(option));
        let list = scroll("ui:choice", rows).reveal(at * OPTION, (at + 1.0) * OPTION, at as u64 + 1);
        let popup = column().pad(5.0).round(10.0).back(p.panel).ring(p.border).floats().child(list);
        Some(popup.least_width(own.area.w).most_height(360.0).place(Place::Near(own.area, Side::Below)))
    }

    /// The words that tell what the pointer rests on.
    fn hint(&mut self, frame: &Frame<M>, now: Instant) -> Option<Node<M>> {
        let (_, on, area) = frame.with_hint(&self.hovered)?;
        let rests = self.resting.as_ref().filter(|(path, _)| *path == self.hovered).map(|r| r.1);
        let since = rests.unwrap_or(now);
        self.resting = Some((self.hovered.clone(), since));
        let is_quick = self.hint_until.is_some_and(|until| now < until);
        if !is_quick && now < since + HINT_AFTER {
            return None;
        }
        self.hint_until = Some(now + HINT_AGAIN);
        let p = self.palette;
        let words = text(on).flows().size(12.0);
        let tip = column().pad_xy(8.0, 5.0).round(6.0).back(p.text).color(p.back).most_width(320.0).child(words);
        Some(tip.place(Place::Near(area, Side::Below)))
    }

    /// When the window has to be drawn again although nothing happens.
    pub fn next(&self, frame: &Frame<M>) -> Option<Instant> {
        frame.with_hint(&self.hovered)?;
        let (path, since) = self.resting.as_ref()?;
        (*path == self.hovered && self.hint_until.is_none_or(|until| until < *since + HINT_AFTER))
            .then_some(*since + HINT_AFTER)
            .filter(|at| *at > Instant::now())
    }

    /// Whether what the pointer rests on is to tell of itself now, and doesn't yet.
    pub fn is_hint_due(&self, frame: &Frame<M>) -> bool {
        let is_shown = frame.roots.len() > 1 + usize::from(self.opened.is_some());
        let rests =
            self.resting.as_ref().is_some_and(|(path, since)| *path == self.hovered && since.elapsed() >= HINT_AFTER);
        self.held.is_none() && !is_shown && rests && frame.with_hint(&self.hovered).is_some()
    }

    pub fn pointer(&self) -> Option<(f64, f64)> {
        self.pointer
    }

    /// Whether the pointer is on what is drawn elsewhere, and on which.
    pub fn hole_at(&self, frame: &Frame<M>, at: (f64, f64)) -> Option<u64> {
        match frame.node(&frame.path_at(at))?.kind {
            Kind::Hole(name) => Some(name),
            _ => None,
        }
    }

    pub fn cursor(&self, frame: &Frame<M>) -> Cursor {
        if let Some(held) = &self.held
            && let Some(node) = frame.node(&held.path)
        {
            return node.on.as_ref().and_then(|on| on.cursor).unwrap_or_default();
        }
        for n in (0..=self.hovered.len()).rev() {
            let Some(node) = frame.node(&self.hovered[..n]) else {
                continue;
            };
            if let Some(cursor) = node.on.as_ref().and_then(|on| on.cursor) {
                return cursor;
            }
            if matches!(node.kind, Kind::Field(_)) {
                return Cursor::Text;
            }
            let is_pressed = node.on.as_ref().is_some_and(|on| on.press.is_some() || on.press_at.is_some());
            if is_pressed || matches!(node.kind, Kind::Choice { .. }) {
                return Cursor::Hand;
            }
        }
        Cursor::Arrow
    }

    /// Whether a field has the keys.
    pub fn is_typing(&self) -> bool {
        self.typing.is_some()
    }

    pub fn is_typing_in(&self, id: &str) -> bool {
        self.typing.as_ref().is_some_and(|(own, _)| *own == crate::node::id_of(id))
    }

    /// Gives the keys to a field, with all that is in it selected.
    pub fn focus(&mut self, id: &str) {
        self.wants_focus = Some(crate::node::id_of(id));
    }

    /// Whether a list of choices is open.
    pub fn is_choosing(&self) -> bool {
        self.opened.is_some()
    }

    /// Has what is typed next go after what the field shows.
    pub fn caret_to_end(&mut self) {
        if let Some((_, typing)) = &mut self.typing {
            typing.go(Move::End, false);
        }
    }

    /// Puts the caret of the field that has the keys at a line and a column of it, both from one.
    pub fn caret_to(&mut self, id: &str, line: usize, column: usize) {
        let id = crate::node::id_of(id);
        let Some((_, typing)) = self.typing.as_mut().filter(|(own, _)| *own == id) else {
            return;
        };
        let before: usize = typing.text.split('\n').take(line.saturating_sub(1)).map(|l| l.len() + 1).sum();
        let own = typing.text.split('\n').nth(line.saturating_sub(1)).unwrap_or("");
        let within = own.char_indices().nth(column.saturating_sub(1)).map_or(own.len(), |(k, _)| k);
        typing.caret = (before + within).min(typing.text.len());
        typing.anchor = typing.caret;
    }

    /// Gives the keys back to the window.
    pub fn blur(&mut self) {
        (self.focus, self.typing, self.opened) = (None, None, None);
        self.composing.clear();
    }

    pub fn take_edits(&mut self) -> Vec<Edit> {
        std::mem::take(&mut self.edits)
    }

    /// Moves something that scrolls to a place.
    pub fn scroll_to(&mut self, id: &str, at: f64) {
        self.scrolled.entry(crate::node::id_of(id)).or_default().at = at;
    }

    pub fn scrolled(&self, id: &str) -> f64 {
        self.scrolled.get(&crate::node::id_of(id)).map_or(0.0, |s| s.at)
    }

    pub(crate) fn has_focus(&self, node: &Node<M>, path: &[u32]) -> bool {
        match &self.focus {
            Some(Focus::Field(id)) => node.id == Some(*id) && matches!(node.kind, Kind::Field(_)),
            Some(Focus::Node(own)) => self.by_key && own == path,
            None => false,
        }
    }

    pub(crate) fn is_hovered(&self, path: &[u32]) -> bool {
        self.hovered.starts_with(path) && !self.hovered.is_empty()
    }

    /// The pointer moved. Tells whether something looks different for it.
    pub fn motion(&mut self, frame: &Frame<M>, x: f64, y: f64, out: &mut Vec<M>) -> bool {
        self.pointer = Some((x, y));
        if let Some(held) = &mut self.held {
            held.has_moved |= (x - held.from.0).hypot(y - held.from.1) > SLOP;
            if let Some((id, start, share)) = held.bar {
                let own = self.scrolled.entry(id).or_default();
                own.at = (start + (y - held.from.1) * share).clamp(0.0, own.most);
                return true;
            }
            if let Some(id) = held.selects {
                self.select_to(frame, id, (x, y));
                return true;
            }
            if let Some((drag, area)) = held.drag.clone().filter(|_| held.has_moved) {
                let own = drag_at(held, area, (x, y), DragPhase::Move);
                out.extend(drag(own));
                return true;
            }
            return false;
        }
        let before = std::mem::replace(&mut self.hovered, frame.path_at((x, y)));
        for n in 0..=before.len() {
            let has_left = !self.hovered.starts_with(&before[..n]);
            if let Some(hover) = frame.hover(&before[..n]).filter(|_| has_left) {
                out.extend(hover(None));
            }
        }
        for n in 0..=self.hovered.len() {
            if let Some(node) = frame.node(&self.hovered[..n])
                && let Some(hover) = frame.hover(&self.hovered[..n])
            {
                out.extend(hover(Some((x - node.area.x, y - node.area.y))));
            }
        }
        let draws = frame.node(&self.hovered).is_some_and(|n| matches!(n.kind, Kind::Draw(_)));
        before != self.hovered || draws
    }

    pub fn leave(&mut self, frame: &Frame<M>, out: &mut Vec<M>) {
        for n in 0..=self.hovered.len() {
            if let Some(hover) = frame.hover(&self.hovered[..n]) {
                out.extend(hover(None));
            }
        }
        (self.pointer, self.hovered) = (None, Path::new());
    }

    pub fn press(&mut self, frame: &Frame<M>, x: f64, y: f64, button: Button, mods: Mods, out: &mut Vec<M>) {
        self.pointer = Some((x, y));
        let path = frame.path_at((x, y));
        self.hovered = path.clone();
        self.resting = None;
        self.hint_until = None;
        if self.opened.is_some() && path.first() != Some(&1) {
            // Pressed beside the open list, which only closes it.
            self.opened = None;
            return;
        }
        if button == Button::Right {
            let menu = (0..=path.len()).rev().find_map(|n| frame.node(&path[..n])?.on.as_ref()?.menu.clone());
            out.extend(menu.map(|menu| menu(x, y)));
            return;
        }
        if button != Button::Left {
            return;
        }
        let presses = match self.last_press {
            Some((at, from, count)) if at.elapsed() < DOUBLE && (x - from.0).hypot(y - from.1) < SLOP => count + 1,
            _ => 1,
        };
        self.last_press = Some((Instant::now(), (x, y), presses));
        let mut held = Held {
            path: path.clone(),
            from: (x, y),
            drag: None,
            has_moved: false,
            selects: None,
            with_shift: mods.shift,
            bar: None,
        };
        self.by_key = false;
        if let Some(bar) = self.bar_at(frame, &path, (x, y)) {
            held.bar = Some(bar);
            self.held = Some(held);
            return;
        }
        let node = frame.node(&path);
        if let Some(node) = node
            && let (Kind::Field(field), Some(id)) = (&node.kind, node.id)
        {
            self.press_field(node, field, id, (x, y), presses, mods);
            held.selects = Some(id);
            self.held = Some(held);
            return;
        }
        // What opened under a field belongs to it, and would go with its keys.
        let is_under = |n: usize| frame.node(&path[..n]).is_some_and(|n| n.style.place == Some(Place::Under));
        if !(1..=path.len()).any(is_under) {
            (self.focus, self.typing) = (None, None);
        }
        let drag = (0..=path.len()).rev().find_map(|n| {
            let node = frame.node(&path[..n])?;
            // What is pressed inside something that is dragged is still pressed.
            let is_button = node.on.as_ref().is_some_and(|on| on.press.is_some() || on.press_at.is_some());
            let drag = node.on.as_ref().and_then(|on| on.drag.clone());
            match drag {
                Some(drag) => Some(Some((drag, node.area))),
                None => is_button.then_some(None),
            }
        });
        if let Some((drag, area)) = drag.flatten() {
            let own = drag_at(&held, area, (x, y), DragPhase::Start);
            out.extend(drag(own));
            held.drag = Some((drag, area));
        }
        self.held = Some(held);
    }

    pub fn release(&mut self, frame: &Frame<M>, x: f64, y: f64, button: Button, out: &mut Vec<M>) {
        if button != Button::Left {
            return;
        }
        let Some(held) = self.held.take() else {
            return;
        };
        if let Some((drag, area)) = &held.drag {
            let phase = if held.has_moved { DragPhase::End } else { DragPhase::Click };
            out.extend(drag(drag_at(&held, *area, (x, y), phase)));
            if held.has_moved {
                return;
            }
        }
        if held.bar.is_some() || held.selects.is_some() {
            return;
        }
        let path = frame.path_at((x, y));
        let presses = self.last_press.map_or(1, |p| p.2);
        for n in (0..=path.len()).rev().filter(|n| held.path.starts_with(&path[..*n])) {
            let Some(node) = frame.node(&path[..n]) else {
                continue;
            };
            if let (Kind::Choice { .. }, Some(id)) = (&node.kind, node.id) {
                self.opened = Some(Opened { id, at: None });
                return;
            }
            let Some(on) = &node.on else {
                continue;
            };
            if let Some(double) = on.double.clone().filter(|_| presses == 2) {
                out.push(double);
                return;
            }
            if let Some(message) = on.press_at.as_ref().map(|press| press(node.area)).or_else(|| on.press.clone()) {
                self.opened = None;
                out.push(message);
                return;
            }
        }
    }

    /// The wheel was turned, or two fingers moved. Tells whether something of the window's own took it.
    pub fn wheel(&mut self, frame: &Frame<M>, x: f64, y: f64, dx: f64, dy: f64, out: &mut Vec<M>) -> bool {
        let path = frame.path_at((x, y));
        for n in (0..=path.len()).rev() {
            let Some(node) = frame.node(&path[..n]) else {
                continue;
            };
            if let Some(wheel) = node.on.as_ref().and_then(|on| on.wheel.as_ref()) {
                out.push(wheel(x - node.area.x, dx, dy));
                return true;
            }
            if let (Kind::Scroll { is_across }, Some(id)) = (&node.kind, node.id) {
                let own = self.scrolled.entry(id).or_default();
                let by = if *is_across && dx.abs() <= dy.abs() {
                    dy
                } else if *is_across {
                    dx
                } else {
                    dy
                };
                if own.most > 0.0 && by != 0.0 {
                    own.at = (own.at + by).clamp(0.0, own.most);
                    return true;
                }
            }
        }
        false
    }

    /// The scroll bar under the pointer: whose, how far it is scrolled, and how far a step of the pointer goes.
    fn bar_at(&self, frame: &Frame<M>, path: &[u32], (x, y): (f64, f64)) -> Option<(u64, f64, f64)> {
        (0..=path.len()).rev().find_map(|n| {
            let node = frame.node(&path[..n])?;
            let Kind::Scroll { is_across: false } = node.kind else {
                return None;
            };
            let own = self.scrolled.get(&node.id?)?;
            let bar = bar(node.area, own)?;
            let is_on = x >= node.area.right() - 10.0 && y >= bar.y - 2.0 && y <= bar.bottom() + 2.0;
            is_on.then(|| (node.id.unwrap_or(0), own.at, own.most / (node.area.h - bar.h - 4.0).max(1.0)))
        })
    }

    fn press_field(&mut self, node: &Node<M>, field: &Field<M>, id: u64, at: (f64, f64), presses: u32, mods: Mods) {
        if self.typing.as_ref().is_none_or(|(own, _)| *own != id) {
            self.typing = Some((id, Typing::new(&field.value, false)));
        }
        self.focus = Some(Focus::Field(id));
        let byte = self.byte_in(node, field, at);
        if let Some((_, typing)) = &mut self.typing {
            match presses {
                1 => {
                    typing.caret = byte;
                    if !mods.shift {
                        typing.anchor = byte;
                    }
                }
                2 => typing.select_word(byte),
                _ => typing.select_all(),
            }
        }
    }

    fn byte_in(&self, node: &Node<M>, field: &Field<M>, (x, y): (f64, f64)) -> usize {
        let Some((_, typing)) = &self.typing else {
            return 0;
        };
        let font = node.font(BASE_FONT);
        let [top, _, _, left] = crate::draw::field_pads(node, field, font);
        let at = (x - node.area.x - left + typing.scrolled.0, y - node.area.y - top + typing.scrolled.1);
        byte_at(&self.fonts, font, field.kind, &typing.text, at)
    }

    fn select_to(&mut self, frame: &Frame<M>, id: u64, at: (f64, f64)) {
        let node = frame.roots.iter().find_map(|r| r.find(id));
        if let Some(node) = node
            && let Kind::Field(field) = &node.kind
        {
            let byte = self.byte_in(node, field, at);
            if let Some((_, typing)) = &mut self.typing {
                typing.caret = byte;
            }
        }
    }

    /// A key was pressed. False when nothing here has a use for it.
    pub fn key(&mut self, frame: &Frame<M>, key: &Key, mods: Mods, out: &mut Vec<M>) -> bool {
        if self.opened.is_some() {
            self.key_in_list(frame, key, out);
            return true;
        }
        if *key == Key::Tab {
            return self.next_focus(frame, mods.shift);
        }
        match self.focus.clone() {
            Some(Focus::Field(id)) => {
                let node = frame.roots.iter().find_map(|r| r.find(id));
                let Some(Kind::Field(field)) = node.map(|n| &n.kind) else {
                    return false;
                };
                self.key_in_field(field, key, mods, out)
            }
            Some(Focus::Node(path)) if self.by_key => {
                let is_press = *key == Key::Enter || *key == Key::Text(" ".to_string());
                let Some(node) = frame.node(&path).filter(|_| is_press) else {
                    return false;
                };
                if let (Kind::Choice { .. }, Some(id)) = (&node.kind, node.id) {
                    self.opened = Some(Opened { id, at: None });
                    return true;
                }
                let Some(on) = &node.on else {
                    return false;
                };
                out.extend(on.press_at.as_ref().map(|press| press(node.area)).or_else(|| on.press.clone()));
                true
            }
            _ => false,
        }
    }

    fn key_in_list(&mut self, frame: &Frame<M>, key: &Key, out: &mut Vec<M>) {
        let Some(opened) = &mut self.opened else {
            return;
        };
        let Some(Kind::Choice { options, chosen }) = frame.roots[0].find(opened.id).map(|n| &n.kind) else {
            return;
        };
        let last = options.len().saturating_sub(1);
        let at = opened.at.or(*chosen).unwrap_or(0);
        match key {
            Key::Down => opened.at = Some((at + 1).min(last)),
            Key::Up => opened.at = Some(at.saturating_sub(1)),
            Key::Home => opened.at = Some(0),
            Key::End => opened.at = Some(last),
            Key::Enter => {
                out.extend(options.get(at).map(|o| o.1.clone()));
                self.opened = None;
            }
            Key::Escape | Key::Tab => self.opened = None,
            Key::Text(letter) => {
                let begins = |k: &usize| options[*k].0.to_lowercase().starts_with(&letter.to_lowercase());
                opened.at = (at + 1..=last).chain(0..=at.min(last)).find(begins).or(opened.at);
            }
            _ => {}
        }
    }

    fn key_in_field(&mut self, field: &Field<M>, key: &Key, mods: Mods, out: &mut Vec<M>) -> bool {
        let Some((_, typing)) = &mut self.typing else {
            return false;
        };
        let before = typing.text.clone();
        let by_word = mods.ctrl;
        let is_lines = field.kind == FieldKind::Lines;
        match key {
            Key::Text(letters) if mods.ctrl => match letters.to_lowercase().as_str() {
                "a" => typing.select_all(),
                "c" | "x" => {
                    if !typing.selected().is_empty() && field.kind != FieldKind::Secret {
                        self.edits.push(Edit::Copy(typing.selected().to_string()));
                    }
                    if letters.eq_ignore_ascii_case("x") && !typing.selected().is_empty() {
                        typing.erase(Move::Left);
                    }
                }
                "v" => self.edits.push(Edit::Paste),
                "z" if mods.shift => typing.redo(),
                "z" => typing.undo(),
                "y" => typing.redo(),
                _ => return false,
            },
            Key::Text(_) if mods.alt => return false,
            Key::Text(letters) => typing.insert(letters),
            Key::Backspace => typing.erase(if by_word { Move::WordLeft } else { Move::Left }),
            Key::Delete => typing.erase(if by_word { Move::WordRight } else { Move::Right }),
            Key::Left => typing.go(if by_word { Move::WordLeft } else { Move::Left }, mods.shift),
            Key::Right => typing.go(if by_word { Move::WordRight } else { Move::Right }, mods.shift),
            Key::Home => typing.go(if by_word { Move::Start } else { Move::LineStart }, mods.shift),
            Key::End => typing.go(if by_word { Move::End } else { Move::LineEnd }, mods.shift),
            Key::Up if is_lines => typing.go(Move::Up, mods.shift),
            Key::Down if is_lines => typing.go(Move::Down, mods.shift),
            // One that is sent with this key goes on in the next line with Shift.
            Key::Enter if is_lines && !mods.ctrl && (mods.shift || field.submit.is_none()) => {
                // The next line begins as far in as this one.
                let start = typing.text[..typing.caret].rfind('\n').map_or(0, |k| k + 1);
                let line = &typing.text[start..typing.caret];
                let room: String = line.chars().take_while(|c| *c == ' ' || *c == '\t').collect();
                typing.insert(&format!("\n{room}"));
            }
            Key::Enter => {
                out.extend(field.submit.clone());
                return field.submit.is_some();
            }
            _ => return false,
        }
        if typing.text != before {
            out.push((field.change)(typing.text.clone()));
        }
        true
    }

    /// Puts text from the clipboard, or an input method, in the field that has the keys.
    /// What an input method is making and hasn't finished.
    pub fn compose(&mut self, words: &str) {
        self.composing = if self.typing.is_some() { words.to_string() } else { String::new() };
    }

    /// Where the caret of the field that has the keys is.
    pub fn caret_area(&self) -> Option<Rect> {
        self.caret_area.get()
    }

    /// Takes what an input method made, exactly as it is: a space may be all of it.
    pub fn commit(&mut self, frame: &Frame<M>, words: &str, out: &mut Vec<M>) {
        self.composing.clear();
        let Some((id, typing)) = &mut self.typing else {
            return;
        };
        if let Some(Kind::Field(field)) = frame.roots.iter().find_map(|r| r.find(*id)).map(|n| &n.kind) {
            typing.insert(words);
            out.push((field.change)(typing.text.clone()));
        }
    }

    pub fn paste(&mut self, frame: &Frame<M>, words: &str, out: &mut Vec<M>) {
        let Some((id, typing)) = &mut self.typing else {
            return;
        };
        let node = frame.roots.iter().find_map(|r| r.find(*id));
        if let Some(Kind::Field(field)) = node.map(|n| &n.kind) {
            let clean = words.replace("\r\n", "\n");
            let clean = if field.kind == FieldKind::Lines { clean } else { clean.trim().replace('\n', " ") };
            typing.insert(&clean);
            out.push((field.change)(typing.text.clone()));
        }
    }

    /// Gives the keys to the next thing that takes them, within the dialog that is open if one is.
    fn next_focus(&mut self, frame: &Frame<M>, is_back: bool) -> bool {
        let mut all: Vec<(Path, Option<u64>)> = Vec::new();
        let within = frame.top();
        if let Some(node) = frame.node(&within) {
            node.each_focusable(&mut within.clone(), &mut all);
        }
        if all.is_empty() {
            return false;
        }
        let is_own = |(path, id): &(Path, Option<u64>)| match &self.focus {
            Some(Focus::Field(own)) => *id == Some(*own),
            Some(Focus::Node(own)) => own == path,
            None => false,
        };
        let next = match (all.iter().position(is_own), is_back) {
            (Some(k), false) => (k + 1) % all.len(),
            (Some(k), true) => (k + all.len() - 1) % all.len(),
            (None, false) => 0,
            (None, true) => all.len() - 1,
        };
        let (path, id) = all.swap_remove(next);
        self.by_key = true;
        self.typing = None;
        self.focus = Some(match (id, frame.node(&path).map(|n| &n.kind)) {
            (Some(id), Some(Kind::Field(field))) => {
                self.typing = Some((id, Typing::new(&field.value, true)));
                Focus::Field(id)
            }
            _ => Focus::Node(path),
        });
        true
    }
}

fn drag_at<M>(held: &Held<M>, area: Rect, (x, y): (f64, f64), phase: DragPhase) -> Drag {
    let (dx, dy) = (x - held.from.0, y - held.from.1);
    Drag { phase, x: x - area.x, y: y - area.y, dx, dy, area, with_shift: held.with_shift }
}

/// Where the bar of something that scrolls is. None when all of it is in sight.
pub(crate) fn bar(area: Rect, own: &Scrolled) -> Option<Rect> {
    if own.most <= 0.5 || area.h < 40.0 {
        return None;
    }
    let h = (area.h * area.h / (area.h + own.most)).max(28.0).min(area.h - 4.0);
    let y = area.y + 2.0 + (area.h - h - 4.0) * own.at / own.most;
    Some(Rect { x: area.right() - 7.0, y, w: 5.0, h })
}

impl<M> Frame<M> {
    /// Where something that is drawn elsewhere goes.
    pub fn hole(&self, name: u64) -> Option<Rect> {
        fn find<M>(node: &Node<M>, name: u64) -> Option<Rect> {
            match node.kind {
                Kind::Hole(own) if own == name => Some(node.area),
                _ => node.children.iter().find_map(|c| find(c, name)),
            }
        }
        self.roots.iter().find_map(|r| find(r, name))
    }

    /// Where a named node is.
    pub fn area(&self, id: &str) -> Option<Rect> {
        let id = crate::node::id_of(id);
        self.roots.iter().find_map(|r| r.find(id)).map(|n| n.area)
    }

    pub(crate) fn node(&self, path: &[u32]) -> Option<&Node<M>> {
        let (first, rest) = path.split_first()?;
        rest.iter().try_fold(self.roots.get(*first as usize)?, |node, k| node.children.get(*k as usize))
    }

    fn hover(&self, path: &[u32]) -> Option<&OnHover<M>> {
        self.node(path)?.on.as_ref()?.hover.as_ref()
    }

    /// Where the first node is that shows these words.
    pub fn find_words(&self, words: &str) -> Option<Rect> {
        fn find<M>(node: &Node<M>, words: &str) -> Option<Rect> {
            if let Kind::Text(spans, _) = &node.kind
                && spans.iter().map(|s| s.text.as_ref()).collect::<String>() == words
            {
                return Some(node.area);
            }
            node.children.iter().find_map(|c| find(c, words))
        }
        self.roots.iter().rev().find_map(|r| find(r, words))
    }

    /// What leads to the uppermost node at a place.
    fn path_at(&self, at: (f64, f64)) -> Path {
        for (k, root) in self.roots.iter().enumerate().rev() {
            let mut path = vec![k as u32];
            if root.path_at(at, &mut path) {
                return path;
            }
        }
        Path::new()
    }

    /// The deepest node on the way that has something to say, what it says, and where it is.
    fn with_hint(&self, path: &[u32]) -> Option<(usize, String, Rect)> {
        (1..=path.len()).rev().find_map(|n| {
            let node = self.node(&path[..n])?;
            let hint = node.on.as_ref()?.hint.as_ref().filter(|h| !h.is_empty())?;
            Some((n, hint.to_string(), node.area))
        })
    }

    /// The uppermost layer that takes the keys: a dialog if one is open, or else the whole window.
    fn top(&self) -> Path {
        let layers = self.roots[0].children.iter().rposition(|c| c.style.place.is_some());
        layers.map_or_else(|| vec![0], |k| vec![0, k as u32])
    }
}

impl<M> Node<M> {
    /// Whether the pointer stops here rather than going on to what is under it.
    fn catches(&self) -> bool {
        self.on.is_some() || !self.style.is_open && (self.style.back.is_some() || !matches!(self.kind, Kind::Box))
    }

    fn path_at(&self, at: (f64, f64), path: &mut Path) -> bool {
        // What floats may be outside of what it hangs from, and nothing else shows there.
        let is_in = self.area.holds(at);
        for (k, c) in self.children.iter().enumerate().rev() {
            path.push(k as u32);
            if path.len() == 2 && c.under_at(at, path) {
                return true;
            }
            path.pop();
            let floats = c.style.place.is_some_and(Place::floats);
            if is_in || floats || matches!(self.kind, Kind::Box) {
                path.push(k as u32);
                if c.path_at(at, path) {
                    return true;
                }
                path.pop();
            }
        }
        is_in && self.catches()
    }

    /// What opened under something in this layer is over the rest of it.
    fn under_at(&self, at: (f64, f64), path: &mut Path) -> bool {
        self.children.iter().enumerate().rev().any(|(k, c)| {
            path.push(k as u32);
            let is_there = c.style.place == Some(Place::Under) && c.path_at(at, path) || c.under_at(at, path);
            if !is_there {
                path.pop();
            }
            is_there
        })
    }

    pub(crate) fn find(&self, id: u64) -> Option<&Node<M>> {
        if self.id == Some(id) && !matches!(self.kind, Kind::Box) {
            return Some(self);
        }
        self.children.iter().find_map(|c| c.find(id)).or_else(|| (self.id == Some(id)).then_some(self))
    }

    fn each_field(&self, see: &mut dyn FnMut(u64, &Field<M>)) {
        if let (Kind::Field(field), Some(id)) = (&self.kind, self.id) {
            see(id, field);
        }
        self.children.iter().for_each(|c| c.each_field(see));
    }

    fn each_focusable(&self, path: &mut Path, out: &mut Vec<(Path, Option<u64>)>) {
        let is_own = matches!(self.kind, Kind::Field(_) | Kind::Choice { .. });
        if is_own || self.on.as_ref().is_some_and(|on| on.is_focusable) {
            out.push((path.clone(), self.id));
        }
        for (k, c) in self.children.iter().enumerate() {
            path.push(k as u32);
            c.each_focusable(path, out);
            path.pop();
        }
    }
}
