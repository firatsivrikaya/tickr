//! What the window is made of.

use crate::field::{Field, FieldKind};
use crate::icon::Icon;
use crate::layout::Rect;
use std::borrow::Cow;
use std::cell::Cell;
use std::rc::Rc;
use tickr_base::color::Color;
use tickr_marks::{Canvas, Face, Font, Weight};

/// Where children go along the way they are put in.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Along {
    #[default]
    Start,
    Center,
    End,
    /// The first and last at the ends, with the same room between all.
    Between,
}

/// Where children go across that way.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Across {
    Start,
    Center,
    End,
    #[default]
    Stretch,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Below,
    Right,
}

/// Where a node is that isn't put in line with its siblings.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Place {
    /// So far from the sides of its parent: left, top, right and bottom. Between two opposite sides it is stretched.
    Inset([Option<f64>; 4]),
    /// In the middle of its parent, and this far down when that is given.
    Middle(Option<f64>),
    /// Beside something, on the other side when there is no room, and always in sight.
    Near(Rect, Side),
    /// With its corner here, if there is room.
    At(f64, f64),
    /// Under its parent, over everything else.
    Under,
    /// Along the top of its parent, or of what is in sight of that when it scrolls.
    Sticky,
}

impl Place {
    /// Whether it may be outside of what it hangs from.
    pub(crate) fn floats(self) -> bool {
        matches!(self, Place::Near(..) | Place::At(..) | Place::Under)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Cursor {
    #[default]
    Arrow,
    Hand,
    Text,
    Cross,
    Grab,
    Grabbing,
    Move,
    Sideways,
    UpDown,
    ZoomIn,
    Hidden,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DragPhase {
    Start,
    Move,
    End,
    /// Let go of without having moved.
    Click,
}

/// The pointer held down on something. Places are measured from the node's corner.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Drag {
    pub phase: DragPhase,
    pub x: f64,
    pub y: f64,
    /// How far it went since it was pressed.
    pub dx: f64,
    pub dy: f64,
    pub area: Rect,
    pub with_shift: bool,
}

#[derive(Clone, Debug)]
pub struct Span {
    pub text: Cow<'static, str>,
    pub color: Option<Color>,
    pub weight: Option<Weight>,
}

impl Span {
    pub fn new(text: impl Into<Cow<'static, str>>) -> Span {
        Span { text: text.into(), color: None, weight: None }
    }

    pub fn color(self, color: Color) -> Span {
        Span { color: Some(color), ..self }
    }

    pub fn bold(self) -> Span {
        Span { weight: Some(Weight::Bold), ..self }
    }
}

pub(crate) type Draw = Rc<dyn Fn(&mut Canvas, Rect, Option<(f64, f64)>)>;

pub(crate) enum Kind<M> {
    Box,
    /// Words, which go on in the next line where there is no room when they may.
    Text(Vec<Span>, bool),
    Icon(Rc<Icon>),
    Field(Field<M>),
    /// A child larger than it, moved up and down, or sideways.
    Scroll {
        is_across: bool,
    },
    /// Rows all as high as one another, made only when they are in sight.
    List {
        count: usize,
        row: f64,
        make: Rc<dyn Fn(usize) -> Node<M>>,
    },
    Draw(Draw),
    /// Room for something that is drawn elsewhere, by its name.
    Hole(u64),
    /// One of several, chosen from a list that opens.
    Choice {
        options: Rc<Vec<(String, M)>>,
        chosen: Option<usize>,
    },
}

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Style {
    pub is_row: bool,
    pub wraps: bool,
    /// Top, right, bottom and left.
    pub pad: [f64; 4],
    pub gap: f64,
    pub gap_across: f64,
    pub along: Along,
    pub across: Across,
    pub grow: f64,
    pub shrinks: bool,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub least: (f64, f64),
    pub most: (Option<f64>, Option<f64>),
    pub place: Option<Place>,
    pub back: Option<Color>,
    pub hover_back: Option<Color>,
    /// Top, right, bottom and left.
    pub lines: [Option<Color>; 4],
    pub ring: Option<(Color, f64)>,
    pub radius: f64,
    pub floats: bool,
    pub alpha: Option<f64>,
    pub color: Option<Color>,
    pub hover_color: Option<Color>,
    pub size: Option<f64>,
    pub weight: Option<Weight>,
    pub face: Option<Face>,
    pub line_height: Option<f64>,
    pub is_right: bool,
    pub is_centered: bool,
    pub is_dimmed_until_hover: bool,
    /// Lets the pointer through to what is under it, unless something in it wants it.
    pub is_open: bool,
}

pub(crate) type OnDrag<M> = Rc<dyn Fn(Drag) -> Option<M>>;
pub(crate) type OnHover<M> = Rc<dyn Fn(Option<(f64, f64)>) -> Option<M>>;
pub(crate) type OnWheel<M> = Rc<dyn Fn(f64, f64, f64) -> M>;

/// What happens when something is done to a node.
pub(crate) struct On<M> {
    pub press: Option<M>,
    pub press_at: Option<Rc<dyn Fn(Rect) -> M>>,
    pub double: Option<M>,
    pub menu: Option<Rc<dyn Fn(f64, f64) -> M>>,
    pub drag: Option<OnDrag<M>>,
    /// The pointer is here, or has left.
    pub hover: Option<OnHover<M>>,
    pub wheel: Option<OnWheel<M>>,
    pub hint: Option<Cow<'static, str>>,
    pub cursor: Option<Cursor>,
    /// Whether it can be reached with the Tab key.
    pub is_focusable: bool,
    /// Whether it is ticked, where it is something to tick.
    pub is_ticked: Option<bool>,
}

impl<M> Default for On<M> {
    fn default() -> On<M> {
        On {
            press: None,
            press_at: None,
            double: None,
            menu: None,
            drag: None,
            hover: None,
            wheel: None,
            hint: None,
            cursor: None,
            is_focusable: false,
            is_ticked: None,
        }
    }
}

pub struct Node<M> {
    pub(crate) kind: Kind<M>,
    pub(crate) style: Style,
    pub(crate) on: Option<Box<On<M>>>,
    pub(crate) id: Option<u64>,
    /// The row to bring in sight whenever the second number changes.
    pub(crate) reveal: Option<(f64, f64, u64)>,
    pub(crate) children: Vec<Node<M>>,
    pub(crate) area: Rect,
    /// How large it is for the width it was last measured for.
    pub(crate) measured: Cell<Option<(f64, (f64, f64))>>,
}

fn node<M>(kind: Kind<M>) -> Node<M> {
    let (style, area) = (Style::default(), Rect::default());
    Node { kind, style, on: None, id: None, reveal: None, children: Vec::new(), area, measured: Cell::new(None) }
}

/// Children side by side, in the middle of its height.
pub fn row<M>() -> Node<M> {
    let mut node = node(Kind::Box);
    (node.style.is_row, node.style.across) = (true, Across::Center);
    node
}

/// Children under one another, as wide as it.
pub fn column<M>() -> Node<M> {
    node(Kind::Box)
}

/// Children over one another, each where its place says.
pub fn stack<M>() -> Node<M> {
    let mut node = node(Kind::Box);
    node.style.grow = 1.0;
    node
}

/// One line, cut off with a dot or three where there is no room.
pub fn text<M>(words: impl Into<Cow<'static, str>>) -> Node<M> {
    node(Kind::Text(vec![Span::new(words)], false))
}

pub fn spans<M>(spans: Vec<Span>) -> Node<M> {
    node(Kind::Text(spans, false))
}

pub fn icon<M>(icon: &Rc<Icon>) -> Node<M> {
    let mut node = node(Kind::Icon(icon.clone()));
    node.style.height = Some(16.0);
    node
}

pub fn scroll<M>(id: &str, child: Node<M>) -> Node<M> {
    let mut node = node(Kind::Scroll { is_across: false }).id(id).child(child);
    node.style.shrinks = true;
    node
}

pub fn scroll_across<M>(id: &str, child: Node<M>) -> Node<M> {
    let mut node = node(Kind::Scroll { is_across: true }).id(id).child(child);
    node.style.shrinks = true;
    node
}

/// Rows of one height in something that scrolls. Only those in sight are made.
pub fn list<M>(count: usize, row: f64, make: impl Fn(usize) -> Node<M> + 'static) -> Node<M> {
    node(Kind::List { count, row, make: Rc::new(make) })
}

/// Something drawn by hand, told where the pointer is while it is on it.
pub fn drawing<M>(draw: impl Fn(&mut Canvas, Rect, Option<(f64, f64)>) + 'static) -> Node<M> {
    node(Kind::Draw(Rc::new(draw)))
}

pub fn hole<M>(name: u64) -> Node<M> {
    node(Kind::Hole(name))
}

pub fn field<M>(id: &str, value: impl Into<String>, change: impl Fn(String) -> M + 'static) -> Node<M> {
    node(Kind::Field(Field::new(value.into(), Rc::new(change)))).id(id)
}

/// One of several, chosen from a list that opens under it.
pub fn choice<M>(id: &str, options: Vec<(String, M)>, chosen: Option<usize>) -> Node<M> {
    node(Kind::Choice { options: Rc::new(options), chosen }).id(id)
}

pub(crate) fn id_of(text: &str) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

/// Setters that only fill in a part of the style.
macro_rules! styled {
    ($($name:ident($($arg:ident: $kind:ty),*) $body:expr),* $(,)?) => {
        impl<M> Node<M> {
            $(pub fn $name(mut self, $($arg: $kind),*) -> Node<M> {
                let set: fn(&mut Style, $($kind),*) = $body;
                set(&mut self.style, $($arg),*);
                self
            })*
        }
    };
}

styled! {
    pad(all: f64) |s, all| s.pad = [all; 4],
    pad_xy(x: f64, y: f64) |s, x, y| s.pad = [y, x, y, x],
    pads(top: f64, right: f64, bottom: f64, left: f64) |s, a, b, c, d| s.pad = [a, b, c, d],
    gap(gap: f64) |s, gap| (s.gap, s.gap_across) = (gap, gap),
    gaps(along: f64, across: f64) |s, along, across| (s.gap, s.gap_across) = (along, across),
    along(along: Along) |s, along| s.along = along,
    across(across: Across) |s, across| s.across = across,
    centered() |s| (s.along, s.across) = (Along::Center, Across::Center),
    wraps() |s| s.wraps = true,
    grow() |s| s.grow = 1.0,
    grow_by(share: f64) |s, share| s.grow = share,
    shrink() |s| s.shrinks = true,
    width(width: f64) |s, width| s.width = Some(width),
    height(height: f64) |s, height| s.height = Some(height),
    least_width(width: f64) |s, width| s.least.0 = width,
    least_height(height: f64) |s, height| s.least.1 = height,
    most_width(width: f64) |s, width| s.most.0 = Some(width),
    most_height(height: f64) |s, height| s.most.1 = Some(height),
    place(place: Place) |s, place| s.place = Some(place),
    back(color: Color) |s, color| s.back = Some(color),
    hover_back(color: Color) |s, color| s.hover_back = Some(color),
    ring(color: Color) |s, color| s.ring = Some((color, 1.0)),
    thick_ring(color: Color, width: f64) |s, color, width| s.ring = Some((color, width)),
    line_above(color: Color) |s, color| s.lines[0] = Some(color),
    line_right(color: Color) |s, color| s.lines[1] = Some(color),
    line_below(color: Color) |s, color| s.lines[2] = Some(color),
    line_left(color: Color) |s, color| s.lines[3] = Some(color),
    round(radius: f64) |s, radius| s.radius = radius,
    floats() |s| s.floats = true,
    alpha(alpha: f64) |s, alpha| s.alpha = Some(alpha),
    color(color: Color) |s, color| s.color = Some(color),
    hover_color(color: Color) |s, color| s.hover_color = Some(color),
    size(size: f64) |s, size| s.size = Some(size),
    bold() |s| s.weight = Some(Weight::Bold),
    heavy() |s| s.weight = Some(Weight::Heavy),
    regular() |s| s.weight = Some(Weight::Regular),
    figures() |s| s.face = Some(Face::Figures),
    code() |s| s.face = Some(Face::Code),
    line_height(height: f64) |s, height| s.line_height = Some(height),
    to_right() |s| s.is_right = true,
    to_middle() |s| s.is_centered = true,
    dim_until_hover() |s| s.is_dimmed_until_hover = true,
    lets_through() |s| s.is_open = true,
}

impl<M> Node<M> {
    pub fn child(mut self, child: Node<M>) -> Node<M> {
        self.children.push(child);
        self
    }

    pub fn children(mut self, children: impl IntoIterator<Item = Node<M>>) -> Node<M> {
        self.children.extend(children);
        self
    }

    /// Fills all of the node it is in, over what else is there.
    pub fn over(self) -> Node<M> {
        self.place(Place::Inset([Some(0.0); 4]))
    }

    pub fn maybe(self, child: Option<Node<M>>) -> Node<M> {
        self.children(child)
    }

    /// Does something more to it when that is so.
    pub fn when(self, is_so: bool, change: impl FnOnce(Node<M>) -> Node<M>) -> Node<M> {
        if is_so { change(self) } else { self }
    }

    /// Names it, for what is remembered of it from one picture to the next.
    pub fn id(mut self, id: &str) -> Node<M> {
        self.id = Some(id_of(id));
        self
    }

    /// Lets words go on in the next line.
    pub fn flows(mut self) -> Node<M> {
        if let Kind::Text(_, flows) = &mut self.kind {
            *flows = true;
        }
        self
    }

    /// Brings a row that begins and ends at these heights in sight whenever `turn` changes.
    pub fn reveal(mut self, from: f64, to: f64, turn: u64) -> Node<M> {
        self.reveal = Some((from, to, turn));
        self
    }

    fn with(mut self, set: impl FnOnce(&mut On<M>)) -> Node<M> {
        set(self.on.get_or_insert_default());
        self
    }

    pub fn press(self, message: M) -> Node<M> {
        self.with(|on| (on.press, on.is_focusable) = (Some(message), true))
    }

    /// Pressed, and told where it is, for something that opens beside it.
    pub fn press_at(self, message: impl Fn(Rect) -> M + 'static) -> Node<M> {
        self.with(|on| {
            on.press_at = Some(Rc::new(message));
            on.is_focusable = true;
        })
    }

    /// Keeps a node that can be pressed out of the way of the Tab key.
    pub fn unfocusable(self) -> Node<M> {
        self.with(|on| on.is_focusable = false)
    }

    pub fn double(self, message: M) -> Node<M> {
        self.with(|on| on.double = Some(message))
    }

    pub fn menu(self, message: impl Fn(f64, f64) -> M + 'static) -> Node<M> {
        self.with(|on| on.menu = Some(Rc::new(message)))
    }

    pub fn drag(self, message: impl Fn(Drag) -> Option<M> + 'static) -> Node<M> {
        self.with(|on| on.drag = Some(Rc::new(message)))
    }

    pub fn hover(self, message: impl Fn(Option<(f64, f64)>) -> Option<M> + 'static) -> Node<M> {
        self.with(|on| on.hover = Some(Rc::new(message)))
    }

    /// Turned the wheel at a place across it: how far across and down.
    pub fn wheel(self, message: impl Fn(f64, f64, f64) -> M + 'static) -> Node<M> {
        self.with(|on| on.wheel = Some(Rc::new(message)))
    }

    pub fn hint(self, hint: impl Into<Cow<'static, str>>) -> Node<M> {
        self.with(|on| on.hint = Some(hint.into()))
    }

    pub fn ticked(self, is_on: bool) -> Node<M> {
        self.with(|on| on.is_ticked = Some(is_on))
    }

    pub fn cursor(self, cursor: Cursor) -> Node<M> {
        self.with(|on| on.cursor = Some(cursor))
    }

    fn with_field(mut self, set: impl FnOnce(&mut Field<M>)) -> Node<M> {
        if let Kind::Field(field) = &mut self.kind {
            set(field);
        }
        self
    }

    pub fn placeholder(self, words: impl Into<Cow<'static, str>>) -> Node<M> {
        self.with_field(|f| f.placeholder = words.into())
    }

    /// Enter was pressed in a field.
    pub fn submit(self, message: M) -> Node<M> {
        self.with_field(|f| f.submit = Some(message))
    }

    /// Hides what is typed.
    pub fn secret(self) -> Node<M> {
        self.with_field(|f| f.kind = FieldKind::Secret)
    }

    /// Takes the keys as soon as it is there, with all of it selected.
    pub fn focused(self) -> Node<M> {
        self.with_field(|f| f.takes_focus = true)
    }

    /// Whether a field is written in several lines.
    pub fn lines(self) -> Node<M> {
        self.with_field(|f| f.kind = FieldKind::Lines)
    }

    pub(crate) fn font(&self, above: Font) -> Font {
        let s = &self.style;
        Font {
            size: s.size.unwrap_or(above.size),
            weight: s.weight.unwrap_or(above.weight),
            face: s.face.unwrap_or(above.face),
        }
    }
}
