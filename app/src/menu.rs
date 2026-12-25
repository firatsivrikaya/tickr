//! Menus: what they list, how they look, and moving through them with the keys.

use crate::act::{Act, act};
use crate::app::App;
use crate::widgets::{View, icons, picture};
use std::rc::Rc;
use tickr_base::color::Color;
use tickr_ui::{Key, Place, Side, column, drawing, icon, row, scroll, text};

pub type Items = Rc<dyn Fn(&App) -> Vec<Item>>;

/// One of a row of choices.
#[derive(Clone)]
pub struct Choice {
    pub label: String,
    pub hint: String,
    pub color: Option<Color>,
    pub icon: Option<Rc<tickr_ui::Icon>>,
    pub is_on: bool,
    pub is_usable: bool,
    pub on: Act,
}

#[derive(Clone)]
pub struct Entry {
    pub label: String,
    pub hint: String,
    pub icon: Option<&'static str>,
    pub checked: Option<bool>,
    pub is_danger: bool,
    pub is_usable: bool,
    pub on: Act,
}

#[derive(Clone)]
pub enum Item {
    Entry(Entry),
    Heading(String),
    Choices {
        caption: String,
        all: Vec<Choice>,
        /// Whether choosing one closes the menu.
        closes: bool,
    },
    Sub(String, Items),
    Line,
}

pub fn item(label: impl Into<String>, on: impl Fn(&mut App) + 'static) -> Entry {
    Entry {
        label: label.into(),
        hint: String::new(),
        icon: None,
        checked: None,
        is_danger: false,
        is_usable: true,
        on: act(on),
    }
}

impl Entry {
    pub fn hint(self, hint: impl Into<String>) -> Entry {
        Entry { hint: hint.into(), ..self }
    }

    pub fn icon(self, icon: &'static str) -> Entry {
        Entry { icon: Some(icon), ..self }
    }

    pub fn checked(self, is_on: bool) -> Entry {
        Entry { checked: Some(is_on), ..self }
    }

    pub fn danger(self) -> Entry {
        Entry { is_danger: true, ..self }
    }

    pub fn usable(self, is_usable: bool) -> Entry {
        Entry { is_usable, ..self }
    }
}

impl From<Entry> for Item {
    fn from(entry: Entry) -> Item {
        Item::Entry(entry)
    }
}

pub fn sub(label: impl Into<String>, items: impl Fn(&App) -> Vec<Item> + 'static) -> Item {
    Item::Sub(label.into(), Rc::new(items))
}

pub fn pick(label: impl Into<String>, is_on: bool, on: impl Fn(&mut App) + 'static) -> Choice {
    let (label, on) = (label.into(), act(on));
    Choice { hint: label.clone(), label, color: None, icon: None, is_on, is_usable: true, on }
}

impl Choice {
    pub fn hint(self, hint: impl Into<String>) -> Choice {
        Choice { hint: hint.into(), ..self }
    }

    pub fn color(self, color: Color) -> Choice {
        Choice { color: Some(color), ..self }
    }

    pub fn icon(self, icon: Rc<tickr_ui::Icon>) -> Choice {
        Choice { icon: Some(icon), ..self }
    }

    pub fn usable(self, is_usable: bool) -> Choice {
        Choice { is_usable, ..self }
    }
}

/// Which menu is open.
pub struct Menu {
    pub place: Place,
    pub items: Vec<Item>,
    /// The item the keys are at.
    pub at: Option<usize>,
    /// The item whose own menu is open, that menu, and where the keys are in it.
    pub sub: Option<(usize, Vec<Item>, Option<usize>)>,
    /// What opened it, so that pressing that again closes it.
    pub owner: &'static str,
}

const SWATCHES: [u32; 6] = [0xef4f5f, 0xf0b429, 0x26b67f, 0x3fb6c6, 0x4c8dff, 0xa78bfa];

/// A round field of all colours, for choosing any.
pub fn any_color(size: f64) -> View {
    let draw = move |c: &mut tickr_marks::Canvas, area: tickr_ui::Rect, _: Option<(f64, f64)>| {
        let (x, y, r) = (area.x + area.w / 2.0, area.y + area.h / 2.0, size / 2.0);
        let turn = std::f64::consts::TAU / SWATCHES.len() as f64;
        for (k, color) in SWATCHES.iter().enumerate() {
            c.fill_with(Color::rgb(*color));
            c.begin();
            c.move_to(x, y);
            c.arc(x, y, r, k as f64 * turn - 1.57, (k + 1) as f64 * turn - 1.57, false);
            c.close();
            c.fill();
        }
    };
    drawing(draw).width(size).height(size)
}

fn is_reachable(item: &Item) -> bool {
    match item {
        Item::Entry(entry) => entry.is_usable,
        Item::Sub(..) => true,
        _ => false,
    }
}

/// The next item the keys can be at.
fn step(items: &[Item], at: Option<usize>, by: isize) -> Option<usize> {
    let count = items.len() as isize;
    let start = at.map_or(if by > 0 { -1 } else { count }, |k| k as isize);
    (1..=count).map(|k| (start + by * k).rem_euclid(count) as usize).find(|k| is_reachable(&items[*k]))
}

impl App {
    pub fn open_menu(&mut self, x: f64, y: f64, items: Vec<Item>) {
        self.menu = Some(Menu { place: Place::At(x, y), items, at: None, sub: None, owner: "" });
    }

    /// Opens a menu under or beside a button, or closes it if it was that button's.
    pub fn open_menu_by(&mut self, owner: &'static str, place: Place, items: Vec<Item>) {
        if self.menu.as_ref().is_some_and(|m| m.owner == owner) {
            self.menu = None;
            return;
        }
        self.menu = Some(Menu { place, items, at: None, sub: None, owner });
    }

    fn open_sub(&mut self, k: usize, by_key: bool) {
        let items = match self.menu.as_ref().and_then(|m| m.items.get(k)) {
            Some(Item::Sub(_, items)) => items.clone()(self),
            _ => return,
        };
        let at = if by_key { step(&items, None, 1) } else { None };
        if let Some(menu) = &mut self.menu {
            menu.at = Some(k);
            menu.sub = Some((k, items, at));
        }
    }

    /// Keys while a menu is open. They all stay in it.
    pub fn menu_key(&mut self, key: &Key) {
        let Some(menu) = &mut self.menu else { return };
        let in_sub = menu.sub.as_ref().is_some_and(|s| s.2.is_some());
        match key {
            Key::Escape | Key::Left if in_sub => menu.sub = None,
            Key::Escape => self.menu = None,
            Key::Up | Key::Down => {
                let by = if *key == Key::Down { 1 } else { -1 };
                match &mut menu.sub {
                    Some((_, items, at)) if at.is_some() => *at = step(items, *at, by),
                    _ => menu.at = step(&menu.items, menu.at, by),
                }
            }
            Key::Right if !in_sub => {
                if let Some(k) = menu.at {
                    self.open_sub(k, true);
                }
            }
            Key::Enter => {
                let chosen = match &menu.sub {
                    Some((_, items, Some(at))) => items.get(*at).cloned(),
                    _ => menu.at.and_then(|k| menu.items.get(k).cloned()),
                };
                match chosen {
                    Some(Item::Entry(entry)) => {
                        self.menu = None;
                        entry.on.on(self);
                    }
                    Some(Item::Sub(..)) => {
                        let at = menu.at.unwrap_or(0);
                        self.open_sub(at, true);
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    fn menu_items(&self, items: &[Item], at: Option<usize>, is_sub: bool, open: Option<usize>) -> View {
        let p = &self.palette;
        let has_checks = items.iter().any(|i| matches!(i, Item::Entry(e) if e.checked.is_some()));
        let line = |(k, own): (usize, &Item)| match own {
            Item::Line => row().height(1.0).back(p.border),
            Item::Heading(words) => {
                column().pads(8.0, 10.0, 4.0, 10.0).child(text(words.clone()).size(12.0).bold().color(p.muted))
            }
            Item::Entry(entry) => {
                let is_on = entry.checked == Some(true);
                let mark = has_checks.then(|| {
                    let tick = is_on.then(|| icon(&picture(icons::CHECK)).height(12.0).color(p.accent));
                    row().width(20.0).maybe(tick)
                });
                let pic = entry.icon.map(|i| row().pads(0.0, 10.0, 0.0, 0.0).child(icon(&picture(i)).height(18.0)));
                let words = row().maybe(mark).maybe(pic).child(text(entry.label.clone()));
                let hint = text(entry.hint.clone()).size(11.0).color(p.muted);
                let own = row().height(32.0).pad_xy(10.0, 0.0).gap(24.0).round(6.0);
                let own = own.child(words).child(row().grow()).child(hint);
                if !entry.is_usable {
                    return own.color(p.muted).back(p.panel);
                }
                let on = entry.on.clone();
                let own = own.when(entry.is_danger, |n| n.color(p.down_text)).hover_back(p.hover);
                let own = own.when(at == Some(k), |n| n.back(p.hover)).unfocusable();
                let own = own.press(act(move |app| {
                    app.menu = None;
                    on.on(app);
                }));
                own.when(!is_sub, |n| n.hover(|at| at.map(|_| act(|app| app.leave_sub()))))
            }
            Item::Sub(label, _) => {
                let words = row().when(has_checks, |n| n.child(row().width(20.0))).child(text(label.clone()));
                let own = row().height(32.0).pad_xy(10.0, 0.0).gap(24.0).round(6.0).hover_back(p.hover);
                let own = own.child(words).child(row().grow()).child(text("›").color(p.muted));
                let own = own.when(at == Some(k) || open == Some(k), |n| n.back(p.hover)).id(&format!("menu:{k}"));
                own.press(act(move |app| app.open_sub(k, false)))
                    .hover(move |at| at.map(|_| act(move |app| app.enter_sub(k))))
                    .unfocusable()
            }
            Item::Choices { caption, all, closes } => {
                let name = text(caption.clone()).size(12.0).color(p.muted);
                let own = row().pad_xy(10.0, 4.0).gap(24.0).child(name).child(row().grow());
                own.child(row().gap(3.0).children(all.iter().map(|c| self.menu_choice(c, *closes))))
            }
        };
        let spaced = |(k, own): (usize, &Item)| {
            let view = line((k, own));
            if matches!(own, Item::Line) { column().pad_xy(2.0, 4.0).child(view) } else { view }
        };
        let rows = column().pad(5.0).children(items.iter().enumerate().map(spaced));
        let id = if is_sub { "menu:sub" } else { "menu:main" };
        let most = self.size.1 - 8.0;
        let least = if is_sub { 190.0 } else { 230.0 };
        column()
            .round(10.0)
            .back(p.panel)
            .ring(p.border)
            .floats()
            .least_width(least)
            .most_height(most)
            .child(scroll(id, rows))
    }

    fn menu_choice(&self, c: &Choice, closes: bool) -> View {
        let p = &self.palette;
        let on = c.on.clone();
        let own = if let Some(color) = c.color {
            let ring = if c.is_on { p.text } else { p.panel };
            row()
                .width(22.0)
                .height(22.0)
                .centered()
                .round(11.0)
                .thick_ring(ring, 1.0)
                .child(row().width(16.0).height(16.0).round(8.0).back(color).ring(p.text.faded(0.12)))
        } else if c.icon.is_none() && c.label.is_empty() {
            let ring = if c.is_on { p.text } else { p.panel };
            row().width(22.0).height(22.0).centered().round(11.0).thick_ring(ring, 1.0).child(any_color(16.0))
        } else {
            let own = row().height(24.0).least_width(26.0).round(4.0).centered().ring(p.border).size(12.0);
            let own = own.when(c.is_on, |n| n.back(p.active)).hover_back(p.hover);
            match &c.icon {
                Some(i) => own.pad_xy(3.0, 0.0).child(icon(i).height(15.0)),
                None => own.pad_xy(6.0, 0.0).child(text(c.label.clone())),
            }
        };
        let own = own.hint(c.hint.clone());
        if !c.is_usable {
            return own.alpha(0.4);
        }
        own.unfocusable().press(act(move |app| {
            if closes {
                app.menu = None;
            }
            on.on(app);
        }))
    }

    fn enter_sub(&mut self, k: usize) {
        if self.menu.as_ref().is_some_and(|m| m.sub.as_ref().is_none_or(|s| s.0 != k)) {
            self.open_sub(k, false);
        }
    }

    fn leave_sub(&mut self) {
        if let Some(menu) = &mut self.menu {
            menu.sub = None;
        }
    }

    pub fn menu_view(&self, area_of: impl Fn(&str) -> Option<tickr_ui::Rect>) -> Vec<View> {
        let Some(menu) = &self.menu else { return Vec::new() };
        let shut = row().over().press(act(|app| app.menu = None)).unfocusable().cursor(tickr_ui::Cursor::Arrow);
        let shut = shut.menu(|_, _| act(|app| app.menu = None));
        let open = menu.sub.as_ref().map(|s| s.0);
        let mut out = vec![shut, self.menu_items(&menu.items, menu.at, false, open).place(menu.place)];
        if let Some((k, items, at)) = &menu.sub
            && let Some(area) = area_of(&format!("menu:{k}"))
        {
            let place = Place::Near(tickr_ui::Rect { y: area.y - 5.0, ..area }, Side::Right);
            out.push(self.menu_items(items, *at, true, None).place(place));
        }
        out
    }
}
