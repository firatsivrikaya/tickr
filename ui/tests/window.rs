//! Builds small windows and does to them what a person would.

use std::sync::Arc;
use std::time::Instant;
use tickr_marks::Canvas;
use tickr_paint::Fonts;
use tickr_ui::{
    Along, Button, DragPhase, Edit, Frame, Key, Mods, Node, Palette, Place, Rect, Side, Ui, choice, column, field,
    hole, list, row, scroll, stack, text,
};

#[derive(Clone, Debug, PartialEq)]
enum Did {
    Pressed(&'static str),
    Row(usize),
    Typed(String),
    Sent,
    Moved(f64, bool),
}

type Build = Box<dyn Fn(&str) -> Node<Did>>;

struct Desk {
    ui: Ui<Did>,
    canvas: Canvas,
    frame: Frame<Did>,
    build: Build,
    value: String,
}

const NONE: Mods = Mods { ctrl: false, shift: false, alt: false };
const CTRL: Mods = Mods { ctrl: true, ..NONE };
const SHIFT: Mods = Mods { shift: true, ..NONE };

impl Desk {
    fn new(build: impl Fn(&str) -> Node<Did> + 'static) -> Desk {
        let fonts = Arc::new(Fonts::new());
        let mut ui = Ui::new(fonts.clone(), Palette::new(true));
        let mut canvas = Canvas::new(fonts);
        let frame = ui.frame(build(""), (400.0, 300.0), &mut canvas, Instant::now());
        Desk { ui, canvas, frame, build: Box::new(build), value: String::new() }
    }

    fn then(&mut self, did: Vec<Did>) -> Vec<Did> {
        for d in &did {
            if let Did::Typed(text) = d {
                self.value.clone_from(text);
            }
        }
        self.canvas.clear(300.0);
        self.frame = self.ui.frame((self.build)(&self.value), (400.0, 300.0), &mut self.canvas, Instant::now());
        did
    }

    fn click(&mut self, x: f64, y: f64) -> Vec<Did> {
        let mut out = Vec::new();
        self.ui.motion(&self.frame, x, y, &mut out);
        self.ui.press(&self.frame, x, y, Button::Left, NONE, &mut out);
        self.ui.release(&self.frame, x, y, Button::Left, &mut out);
        self.then(out)
    }

    fn click_on(&mut self, id: &str) -> Vec<Did> {
        let area = self.frame.area(id).expect("a node of that name");
        self.click(area.x + area.w / 2.0, area.y + area.h / 2.0)
    }

    fn key(&mut self, key: Key, mods: Mods) -> Vec<Did> {
        let mut out = Vec::new();
        self.ui.key(&self.frame, &key, mods, &mut out);
        self.then(out)
    }

    fn write(&mut self, words: &str) {
        words.chars().for_each(|c| _ = self.key(Key::Text(c.to_string()), NONE));
    }
}

#[test]
fn rows_and_columns_share_their_room() {
    let desk = Desk::new(|_| {
        let bar = row().height(40.0).pad_xy(10.0, 0.0).gap(5.0);
        let bar = bar.child(row().id("a").width(50.0).height(20.0));
        let bar = bar.child(row().id("b").grow().height(20.0)).child(row().id("c").grow_by(2.0).height(20.0));
        column().child(bar).child(row().id("rest").grow().child(hole(7).grow()).across(tickr_ui::Across::Stretch))
    });
    let at = |id: &str| desk.frame.area(id).expect("a node");
    assert_eq!(at("a"), Rect { x: 10.0, y: 10.0, w: 50.0, h: 20.0 });
    assert_eq!((at("b").x, at("b").w, at("c").w), (65.0, 320.0 / 3.0, 640.0 / 3.0));
    assert_eq!(desk.frame.hole(7), Some(Rect { x: 0.0, y: 40.0, w: 400.0, h: 260.0 }));
}

#[test]
fn what_has_no_room_is_cut_or_goes_on_in_the_next_line() {
    let words = "Several words that are too long for so narrow a row";
    let desk = Desk::new(move |_| {
        let line = text(words).shrink().id("cut");
        let bar = row().width(120.0).along(Along::Between).child(line).child(row().id("kept").width(40.0).height(9.0));
        column().across(tickr_ui::Across::Start).child(bar).child(text(words).flows().width(120.0).id("flows"))
    });
    assert_eq!(desk.frame.area("cut").map(|r| r.w), Some(80.0));
    assert_eq!(desk.frame.area("kept").map(|r| (r.x, r.w)), Some((80.0, 40.0)));
    let lines = desk.frame.area("flows").map_or(0.0, |r| r.h / 18.0);
    assert!((3.0..=5.0).contains(&lines), "{lines} lines");
}

#[test]
fn only_rows_in_sight_are_made_and_the_wheel_moves_them() {
    let mut desk = Desk::new(|_| {
        let rows = list(10_000, 20.0, |k| text(format!("Row {k}")).press(Did::Row(k)));
        column().child(scroll("rows", rows).grow())
    });
    assert_eq!(desk.click(50.0, 45.0), [Did::Row(2)]);
    let mut out = Vec::new();
    assert!(desk.ui.wheel(&desk.frame, 50.0, 45.0, 0.0, 1000.0, &mut out));
    desk.then(out);
    assert_eq!(desk.click(50.0, 45.0), [Did::Row(52)]);
    assert!(desk.canvas.marks.len() < 60, "{} marks for fifteen rows", desk.canvas.marks.len());
    desk.ui.wheel(&desk.frame, 50.0, 45.0, 0.0, 1e9, &mut Vec::new());
    desk.then(Vec::new());
    assert_eq!(desk.click(50.0, 299.0), [Did::Row(9_999)]);
}

#[test]
fn a_dialog_keeps_the_pointer_from_what_is_under_it() {
    let mut desk = Desk::new(|_| {
        let under = row().over().press(Did::Pressed("under"));
        let popup = column().width(100.0).height(50.0).id("over").back(Palette::new(true).panel);
        let popup = popup.press(Did::Pressed("over"));
        stack().child(under).child(popup.place(Place::Near(Rect { x: 380.0, y: 280.0, w: 10.0, h: 10.0 }, Side::Below)))
    });
    let area = desk.frame.area("over").expect("the popup");
    assert_eq!((area.right(), area.bottom()), (396.0, 276.0), "it is kept in the window, above what it hangs from");
    assert_eq!(desk.click_on("over"), [Did::Pressed("over")]);
    assert_eq!(desk.click(10.0, 10.0), [Did::Pressed("under")]);
}

#[test]
fn a_field_is_typed_in() {
    let mut desk = Desk::new(|value| {
        let own = field("name", value, Did::Typed).submit(Did::Sent).focused();
        column().pad(10.0).child(own).child(row().id("ok").height(30.0).press(Did::Pressed("ok")))
    });
    desk.write("one two");
    assert_eq!(desk.value, "one two");
    desk.key(Key::Left, Mods { ctrl: true, shift: true, alt: false });
    desk.key(Key::Text("c".into()), CTRL);
    assert_eq!(desk.ui.take_edits(), [Edit::Copy("two".into())]);
    desk.write("x");
    assert_eq!(desk.value, "one x");
    desk.key(Key::Text("z".into()), CTRL);
    assert_eq!(desk.value, "one two");
    assert_eq!(desk.key(Key::Enter, NONE), [Did::Sent]);
    desk.key(Key::Home, NONE);
    desk.key(Key::End, Mods { ctrl: true, shift: true, alt: false });
    let mut out = Vec::new();
    desk.ui.paste(&desk.frame, " 5\n6 ", &mut out);
    desk.then(out);
    assert_eq!(desk.value, "5 6");
    desk.key(Key::Tab, NONE);
    assert_eq!(desk.key(Key::Enter, NONE), [Did::Pressed("ok")]);
    desk.key(Key::Tab, SHIFT);
    desk.write("!");
    assert_eq!(desk.value, "!", "going to a field with the keys selects what is in it");
}

#[test]
fn a_choice_opens_a_list() {
    let mut desk = Desk::new(|_| {
        let options = ["Close", "Open", "High"].map(|name| (name.to_string(), Did::Typed(name.to_string())));
        column().across(tickr_ui::Across::Start).child(choice("source", options.to_vec(), Some(0)))
    });
    assert_eq!(desk.click_on("source"), []);
    assert_eq!(desk.click(30.0, 85.0), [Did::Typed("Open".into())]);
    assert!(!desk.ui.is_choosing());
    desk.click_on("source");
    assert_eq!(desk.click(390.0, 290.0), [], "a press beside it only closes it");
    desk.click_on("source");
    desk.key(Key::Text("h".into()), NONE);
    assert_eq!(desk.key(Key::Enter, NONE), [Did::Typed("High".into())]);
}

#[test]
fn a_drag_goes_on_outside_of_what_is_dragged() {
    let mut desk = Desk::new(|_| {
        let moved =
            |d: tickr_ui::Drag| (d.phase != DragPhase::Start).then_some(Did::Moved(d.dx, d.phase == DragPhase::End));
        let inner = row().id("inner").width(20.0).height(20.0).press(Did::Pressed("inner"));
        column().child(row().height(20.0).drag(moved).child(inner)).child(row().grow().press(Did::Pressed("under")))
    });
    let mut out = Vec::new();
    desk.ui.press(&desk.frame, 100.0, 10.0, Button::Left, NONE, &mut out);
    desk.ui.motion(&desk.frame, 102.0, 10.0, &mut out);
    desk.ui.motion(&desk.frame, 150.0, 200.0, &mut out);
    desk.ui.release(&desk.frame, 160.0, 200.0, Button::Left, &mut out);
    assert_eq!(out, [Did::Moved(50.0, false), Did::Moved(60.0, true)]);
    assert_eq!(desk.click_on("inner"), [Did::Pressed("inner")]);
}
