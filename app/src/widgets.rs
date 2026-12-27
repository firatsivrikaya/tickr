//! What windows of the app are put together from.

use crate::act::{Act, act};
use crate::app::App;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use tickr_base::color::Color;
use tickr_ui::{Icon, Node, Palette, Rect, choice, column, field, icon, row, text};

pub type View = Node<Act>;

thread_local! {
    static ICONS: RefCell<HashMap<&'static str, Rc<Icon>>> = RefCell::default();
}

/// An icon from the shapes it is made of, read only once.
pub fn picture(markup: &'static str) -> Rc<Icon> {
    ICONS.with(|all| all.borrow_mut().entry(markup).or_insert_with(|| Rc::new(Icon::new(markup))).clone())
}

pub fn pic(markup: &'static str) -> View {
    icon(&picture(markup))
}

pub mod icons {
    pub const SEARCH: &str = r#"<circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" />"#;
    pub const DOWN: &str = r#"<path d="M5 7l3 3 3-3" />"#;
    pub const FOLD: &str = r#"<path d="M4 6l4 4 4-4" />"#;
    pub const UNFOLD: &str = r#"<path d="M4 10l4-4 4 4" />"#;
    pub const RIGHT: &str = r#"<path d="M6 4l4 4-4 4" />"#;
    pub const LEFT: &str = r#"<path d="M10 4l-4 4 4 4" />"#;
    pub const STUDIES: &str = r#"<path d="M1 12 5 7l3 3 6-7" />"#;
    pub const CAMERA: &str = r#"<path d="M2 5.5A1.5 1.5 0 0 1 3.5 4h1.6l1-1.5h3.8l1 1.5h1.6A1.5 1.5 0 0 1 14 5.5v6A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5z" /><circle cx="8" cy="8.5" r="2.4" />"#;
    pub const LAYOUT: &str =
        r#"<rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><path d="M8 2.5v11M8 8h6.5" />"#;
    pub const REPLAY: &str =
        r#"<path d="M2.5 8a5.5 5.5 0 1 0 1.8-4.1M2.5 2.5v3h3" /><path d="M7 6v4l3-2z" class="fill" />"#;
    pub const COMPARE: &str =
        r#"<path d="M1.5 12l4-5 3 3 6-7" /><path d="M1.5 14l4-3 3 1 6-4" stroke-dasharray="1.6 1.6" />"#;
    pub const HEATMAP: &str = r#"<rect x="1.5" y="2.5" width="7" height="11" rx="1" /><rect x="9.5" y="2.5" width="5" height="6" rx="1" /><rect x="9.5" y="9.5" width="5" height="4" rx="1" />"#;
    pub const SIDEBAR: &str = r#"<rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><path d="M10 2.5v11" />"#;
    pub const THEME: &str = r#"<circle cx="8" cy="8" r="5.5" /><path d="M8 2.5a5.5 5.5 0 0 0 0 11z" class="fill" />"#;
    pub const CORNER: &str = r#"<path d="M3 13h10V3z" class="fill" />"#;
    pub const MAGNET: &str =
        r#"<path d="M3.5 2.5v5a4.5 4.5 0 0 0 9 0v-5M3.5 5h3M9.5 5h3M6.5 2.5v5a1.5 1.5 0 0 0 3 0v-5" />"#;
    pub const EYE: &str = r#"<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" /><circle cx="8" cy="8" r="2" />"#;
    pub const EYE_OFF: &str = r#"<path d="M2 2l12 12M6.4 3.7A6.7 6.7 0 0 1 8 3.5C12.1 3.5 14.5 8 14.5 8a11 11 0 0 1-1.8 2.4M4.1 5A11 11 0 0 0 1.5 8S3.9 12.5 8 12.5a6.6 6.6 0 0 0 3-.7"/>"#;
    pub const UNDO: &str = r#"<path d="M5.5 3 2.5 6l3 3" /><path d="M2.5 6h7a4 4 0 0 1 0 8H7" />"#;
    pub const REDO: &str = r#"<path d="M10.5 3l3 3-3 3" /><path d="M13.5 6h-7a4 4 0 0 0 0 8H9" />"#;
    pub const BIN: &str = r#"<path d="M3 4h10M6 4V2.5h4V4M4.5 4l.7 9.5h5.6l.7-9.5" />"#;
    pub const MAXIMIZE: &str = r#"<path d="M9.5 3.5h3v3M6.5 12.5h-3v-3M12.5 3.5l-3.5 3.5M3.5 12.5l3.5-3.5" />"#;
    pub const CLOSE: &str = r#"<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />"#;
    pub const PLUS: &str = r#"<path d="M8 3v10M3 8h10" />"#;
    pub const DOTS: &str = r#"<circle cx="3.5" cy="8" r=".9" class="fill" /><circle cx="8" cy="8" r=".9" class="fill" /><circle cx="12.5" cy="8" r=".9" class="fill" />"#;
    pub const SETTINGS: &str = r#"<circle cx="8" cy="8" r="2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>"#;
    pub const EDIT: &str = r#"<path d="M10.5 2.5l3 3-8 8H2.5v-3z" />"#;
    pub const PAUSE: &str = r#"<path d="M5.5 3.5v9M10.5 3.5v9" />"#;
    pub const PLAY: &str = r#"<path d="M5 3.5v9l7-4.5z" />"#;
    pub const STEP: &str = r#"<path d="M3.5 3.5v9l6-4.5zM12 3.5v9" />"#;
    pub const BELL: &str = r#"<path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1H3zM6.5 14h3" />"#;
    pub const CHECK: &str = r#"<path d="M3 8.5l3.5 3.5L13 4.5" />"#;
    pub const LOCK: &str =
        r#"<rect x="3.5" y="7" width="9" height="6.5" rx="1.2" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />"#;
    pub const EXPAND: &str = r#"<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-5 5M2.5 13.5l5-5" />"#;
    pub const FOLDER: &str = r#"<path d="M1.5 12.5v-9h4l1.5 2h7.5v7z" />"#;
    pub const STAR: &str = r#"<path d="M8 2l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z" />"#;
}

/// A button with words on it.
pub fn button(p: &Palette, label: impl Into<String>, on: Act) -> View {
    let own =
        row().height(30.0).pad_xy(8.0, 0.0).gap(6.0).round(6.0).hover_back(p.hover).along(tickr_ui::Along::Center);
    own.child(text(label.into())).press(on)
}

/// The one button of a dialog that does what it is for.
pub fn primary(p: &Palette, label: impl Into<String>, on: Act) -> View {
    let own = row().height(30.0).pad_xy(14.0, 0.0).round(6.0).back(p.text).color(p.back).along(tickr_ui::Along::Center);
    own.child(text(label.into()).bold()).press(on)
}

pub fn danger(p: &Palette, label: impl Into<String>, on: Act) -> View {
    button(p, label, on).color(p.down_text)
}

pub fn icon_button(p: &Palette, markup: &'static str, hint: impl Into<String>, on: Act) -> View {
    let own = row().width(30.0).height(30.0).centered().round(6.0).color(p.muted).hover_color(p.text);
    own.hover_back(p.hover).child(pic(markup)).hint(hint.into()).press(on)
}

/// The smaller one in rows of lists.
pub fn small_icon(p: &Palette, markup: &'static str, hint: impl Into<String>, on: Act) -> View {
    let own = row().width(24.0).height(24.0).centered().round(6.0).color(p.muted).hover_color(p.text);
    own.hover_back(p.hover).child(pic(markup).height(13.0)).hint(hint.into()).press(on)
}

/// A button that can't be pressed now.
pub fn disabled(view: View) -> View {
    column()
        .alpha(0.35)
        .child(view)
        .child(row().over().press(act(|_| {})).unfocusable().cursor(tickr_ui::Cursor::Arrow))
}

pub fn usable(view: View, is_usable: bool) -> View {
    if is_usable { view } else { disabled(view) }
}

/// Words one of which is chosen, underlined.
pub fn tabs(p: &Palette, names: &[&str], chosen: usize, on: impl Fn(&mut App, usize) + Clone + 'static) -> View {
    let tab = |(k, name): (usize, &&str)| {
        let on = on.clone();
        let is_on = k == chosen;
        let own = column().pad_xy(8.0, 6.0).color(if is_on { p.text } else { p.muted }).hover_color(p.text);
        let own = own.child(text(name.to_string()).bold()).press(act(move |app| on(app, k)));
        own.when(is_on, |n| n.child(row().height(2.0).back(p.text).place(under())))
    };
    row().children(names.iter().enumerate().map(tab))
}

/// Along the lower side of what it is in.
pub fn under() -> tickr_ui::Place {
    tickr_ui::Place::Inset([Some(0.0), None, Some(0.0), Some(0.0)])
}

/// A few choices side by side in a well.
pub fn segments(
    p: &Palette,
    names: &[&str],
    chosen: Option<usize>,
    on: impl Fn(&mut App, usize) + Clone + 'static,
) -> View {
    let one = |(k, name): (usize, &&str)| {
        let on = on.clone();
        let is_on = chosen == Some(k);
        let own = row().height(26.0).pad_xy(8.0, 0.0).round(8.0).centered().hover_color(p.text);
        let own = own.color(if is_on { p.text } else { p.muted }).when(is_on, |n| n.back(p.active));
        own.child(text(name.to_string())).press(act(move |app| on(app, k)))
    };
    row().pad(2.0).round(10.0).back(p.panel).ring(p.border).children(names.iter().enumerate().map(one))
}

/// A field to type in, with its border.
pub fn input(p: &Palette, id: &str, value: impl Into<String>, change: impl Fn(&mut App, &str) + 'static) -> View {
    let change = Rc::new(change);
    let typed = move |words: String| {
        let change = change.clone();
        act(move |app| change(app, &words))
    };
    field(id, value, typed).height(32.0).round(6.0).back(p.back).ring(p.field)
}

/// One of several, chosen from a list.
pub fn select<T: Clone + PartialEq + 'static>(
    p: &Palette,
    id: &str,
    options: Vec<(T, String)>,
    chosen: &T,
    on: impl Fn(&mut App, T) + 'static,
) -> View {
    let at = options.iter().position(|(own, _)| own == chosen);
    let on = Rc::new(on);
    let option = |(own, label): (T, String)| {
        let on = on.clone();
        (label, act(move |app| on(app, own.clone())))
    };
    let all = options.into_iter().map(option).collect();
    choice(id, all, at).height(32.0).round(6.0).back(p.back).ring(p.field)
}

/// A box to tick, with words beside it.
pub fn check(p: &Palette, label: impl Into<String>, is_on: bool, on: impl Fn(&mut App, bool) + 'static) -> View {
    let own = row().width(15.0).height(15.0).round(4.0).centered();
    let own =
        if is_on { own.back(p.accent).color(p.back).child(pic(icons::CHECK).height(12.0)) } else { own.ring(p.field) };
    let label: String = label.into();
    let words = (!label.is_empty()).then(|| text(label));
    row().gap(8.0).child(own).maybe(words).ticked(is_on).press(act(move |app| on(app, !is_on)))
}

/// Something with its name in front of it.
pub fn labelled(p: &Palette, label: &str, width: f64, view: View) -> View {
    let name = text(label.to_string()).size(12.0).color(p.muted).width(width);
    row().child(name).child(view.grow().shrink())
}

/// A choice with its name in front of it.
pub fn named(p: &Palette, name: &'static str, view: View) -> View {
    row().gap(6.0).child(text(name).size(12.0).color(p.muted)).child(view.height(28.0).size(12.0))
}

pub fn separator(p: &Palette) -> View {
    row().height(1.0).back(p.border)
}

pub fn note(p: &Palette, words: impl Into<String>) -> View {
    text(words.into()).flows().size(12.0).color(p.muted).line_height(17.0)
}

/// A dialog's own box: its title, what is in it, and its buttons.
pub fn dialog(p: &Palette, width: f64) -> View {
    column().width(width).back(p.panel).round(12.0).ring(p.border).floats()
}

/// The buttons at the foot of a dialog.
pub fn foot(left: Option<View>, right: Vec<View>) -> View {
    row().pads(10.0, 0.0, 0.0, 0.0).gap(8.0).maybe(left).child(row().grow()).children(right)
}

pub fn title(words: impl Into<String>) -> View {
    text(words.into()).size(14.0).heavy()
}

/// Where a menu opens: under what was pressed.
pub fn below(area: Rect) -> (f64, f64) {
    (area.x, area.bottom() + 4.0)
}

pub fn change_color(p: &Palette, by: f64) -> Color {
    if by.is_finite() { p.change(by) } else { p.muted }
}

/// A small number beside a name.
pub fn text_badge(p: &Palette, words: impl Into<String>) -> View {
    row().pad_xy(5.0, 1.0).round(8.0).back(p.hover).child(text(words.into()).size(11.0))
}

/// A field for a number. What is typed stays as it is written while it is being typed.
pub fn number_input(app: &App, id: &str, value: f64, set: impl Fn(&mut App, f64) + 'static) -> View {
    let usual = tickr_base::number::number_text(value);
    let words = app.typed.as_ref().filter(|(own, _)| own == id).map_or(usual, |(_, words)| words.clone());
    let name = id.to_string();
    let typed = input(&app.palette, id, words, move |app, words| {
        app.typed = Some((name.clone(), words.to_string()));
        if let Ok(v) = words.trim().replace(',', ".").parse::<f64>()
            && v.is_finite()
        {
            set(app, v);
        }
    });
    typed.height(28.0).figures()
}

/// A field with its name above it, as forms in the panels have them.
pub fn stacked(p: &Palette, label: &'static str, view: View) -> View {
    column().gap(2.0).grow().child(text(label).size(11.0).color(p.muted)).child(view.height(28.0).size(12.0))
}

/// Buying or selling, side by side in a well.
pub fn sides(
    p: &Palette,
    names: [&'static str; 2],
    is_buy: bool,
    on: impl Fn(&mut App, bool) + Clone + 'static,
) -> View {
    let side = |k: usize| {
        let (on, buys) = (on.clone(), k == 0);
        let color = if is_buy != buys { p.muted } else { p.change(if buys { 1.0 } else { -1.0 }) };
        let own = row().height(28.0).centered().round(6.0).grow().color(color);
        let own = if is_buy == buys { own.back(p.active) } else { own.hover_color(p.text) };
        own.child(text(names[k]).bold()).press(act(move |app| on(app, buys)))
    };
    row().gap(2.0).pad(2.0).round(10.0).back(p.panel).ring(p.border).child(side(0)).child(side(1))
}

/// The button a form in a panel is for.
pub fn wide(back: Color, front: Color, label: impl Into<String>, on: Act) -> View {
    let own = row().height(32.0).centered().round(6.0).back(back).color(front);
    own.child(text(label.into()).bold()).press(on)
}

/// A figure with what it is above it and maybe more to it below.
pub fn stated(p: &Palette, label: &'static str, amount: String, color: Option<Color>, below: String) -> View {
    let small = |words: String| text(words).size(11.0);
    let more = (!below.is_empty()).then(|| small(below).color(color.unwrap_or(p.muted)));
    let amount = text(amount).size(14.0).bold().color(color.unwrap_or(p.text));
    column().figures().child(small(label.to_string()).color(p.muted)).child(amount).maybe(more)
}
