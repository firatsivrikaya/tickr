use crate::builtins::{Builtin, plain};
use crate::color::PALETTE;
use crate::heap::{Handle, Object, Record};
use crate::library::NA;
use crate::runtime::{BOXES, Fail, LABELS, LINES, Made, Runtime, TABLES, fail};
use crate::value::Value;
use tickr_study::color::Color;
use tickr_study::def::*;

const BLUE: Color = PALETTE[2].1;
const BLACK: Color = PALETTE[1].1;

/// Chart points are the first of every script's types.
pub const POINT_KIND: usize = 0;
pub const POINT_FIELDS: [&str; 3] = ["time", "index", "price"];

/// The part of a constant's name after what it starts with, as `solid` of `line.style_solid`.
fn named<'a>(v: &'a Value, prefix: &str) -> &'a str {
    v.as_text().and_then(|t| t.strip_prefix(prefix)).unwrap_or("")
}

fn along(v: &Value) -> Along {
    if v.as_text() == Some("xloc.bar_time") { Along::Time } else { Along::Bar }
}

fn extend(v: &Value) -> Extend {
    match named(v, "extend.") {
        "left" => Extend::Left,
        "right" => Extend::Right,
        "both" => Extend::Both,
        _ => Extend::None,
    }
}

fn stroke(v: &Value) -> Stroke {
    match named(v, "line.style_") {
        "dashed" => Stroke::Dashed,
        "dotted" => Stroke::Dotted,
        "arrow_left" => Stroke::ArrowLeft,
        "arrow_right" => Stroke::ArrowRight,
        "arrow_both" => Stroke::ArrowBoth,
        _ => Stroke::Solid,
    }
}

fn size(v: &Value) -> TextSize {
    match named(v, "size.") {
        "auto" => TextSize::Auto,
        "tiny" => TextSize::Tiny,
        "small" => TextSize::Small,
        "large" => TextSize::Large,
        "huge" => TextSize::Huge,
        _ => TextSize::Normal,
    }
}

fn across(v: &Value) -> Align {
    match named(v, "text.align_") {
        "left" => Align::Start,
        "right" => Align::End,
        _ => Align::Center,
    }
}

fn down(v: &Value) -> Align {
    match named(v, "text.align_") {
        "top" => Align::Start,
        "bottom" => Align::End,
        _ => Align::Center,
    }
}

fn label_style(v: &Value) -> LabelStyle {
    match named(v, "label.style_") {
        "none" => LabelStyle::None,
        "xcross" => LabelStyle::XCross,
        "cross" => LabelStyle::Cross,
        "triangleup" => LabelStyle::TriangleUp,
        "triangledown" => LabelStyle::TriangleDown,
        "flag" => LabelStyle::Flag,
        "circle" => LabelStyle::Circle,
        "arrowup" => LabelStyle::ArrowUp,
        "arrowdown" => LabelStyle::ArrowDown,
        "label_up" => LabelStyle::Up,
        "label_left" => LabelStyle::Left,
        "label_right" => LabelStyle::Right,
        "label_lower_left" => LabelStyle::LowerLeft,
        "label_lower_right" => LabelStyle::LowerRight,
        "label_upper_left" => LabelStyle::UpperLeft,
        "label_upper_right" => LabelStyle::UpperRight,
        "label_center" => LabelStyle::Center,
        "square" => LabelStyle::Square,
        "diamond" => LabelStyle::Diamond,
        "text_outline" => LabelStyle::TextOutline,
        _ => LabelStyle::Down,
    }
}

fn label_place(v: &Value) -> LabelPlace {
    match named(v, "yloc.") {
        "abovebar" => LabelPlace::AboveBar,
        "belowbar" => LabelPlace::BelowBar,
        _ => LabelPlace::Price,
    }
}

fn color(v: &Value, other: Option<Color>) -> Option<Color> {
    if v.is_omitted() { other } else { v.as_color() }
}

fn number(v: &Value, other: f64) -> f64 {
    if v.is_omitted() { other } else { v.number() }
}

fn words(v: &Value) -> String {
    if v.is_na() { String::new() } else { v.written(None) }
}

fn point(v: &Value, along: Along, rt: &Runtime) -> Option<(f64, f64)> {
    match v.handle().and_then(|h| rt.heap.get(h)) {
        Some(Object::Record(Record { kind: POINT_KIND, fields })) => {
            let x = &fields[usize::from(along == Along::Bar)];
            Some((x.number(), fields[2].number()))
        }
        _ => None,
    }
}

/// Keeps a new drawing. Like Pine, a script keeps its newest up to its limit, dropping the oldest.
fn add(rt: &mut Runtime, list: usize, drawing: Object) -> Made {
    rt.toil(1)?;
    let handle = rt.heap.add(drawing);
    let limit = rt.drawing_limits[list];
    let all = rt.drawings[list];
    let size = rt.heap.array(all).map_or(0, |a| a.items().len());
    rt.heap.push(all, handle.into());
    if size + 1 > limit
        && let Some(a) = rt.heap.array_mut(all)
    {
        a.items_mut().drain(..size + 1 - limit);
    }
    Ok(handle.into())
}

fn is_kind(list: usize, object: &Object) -> bool {
    matches!(
        (list, object),
        (LINES, Object::Line(_)) | (LABELS, Object::Label(_)) | (BOXES, Object::Box(_)) | (TABLES, Object::Table(_))
    )
}

/// The drawing a value stands for. None for na, a failure for anything else.
fn drawing(v: &Value, list: usize, rt: &Runtime) -> Result<Option<Handle>, Fail> {
    if v.is_na() {
        return Ok(None);
    }
    match v.handle().filter(|h| rt.heap.get(*h).is_some_and(|o| is_kind(list, o))) {
        Some(h) => Ok(Some(h)),
        None => fail(["Expected a line", "Expected a label", "Expected a box", "Expected a table"][list]),
    }
}

fn delete(a: &[Value], rt: &mut Runtime, list: usize) -> Made {
    let Some(h) = drawing(&a[0], list, rt)? else {
        return NA;
    };
    let all = rt.drawings[list];
    let at = rt.heap.array(all).and_then(|a| a.items().iter().position(|v| v.handle() == Some(h)));
    if let (Some(at), Some(a)) = (at, rt.heap.array_mut(all)) {
        a.items_mut().remove(at);
    }
    NA
}

fn copy(a: &[Value], rt: &mut Runtime, list: usize) -> Made {
    let object = drawing(&a[0], list, rt)?.and_then(|h| rt.heap.get(h).cloned());
    object.map_or(NA, |object| add(rt, list, object))
}

/// Changes a drawing. The arguments after the drawing itself come as `$a`.
macro_rules! set {
    ($list:expr, $kind:ident, $params:expr, |$s:ident, $a:ident| $does:expr) => {
        plain($params, |all, rt| {
            if let Some(h) = drawing(&all[0], $list, rt)? {
                if let Some(Object::$kind($s)) = rt.heap.get_mut(h) {
                    let $a = &all[1..];
                    $does;
                }
            }
            NA
        })
    };
}

macro_rules! set_point {
    ($list:expr, $kind:ident, |$s:ident, $p:ident| $does:expr) => {
        plain(&["id", "point"], |all, rt| {
            let Some(h) = drawing(&all[0], $list, rt)? else {
                return NA;
            };
            let Some(Object::$kind(now)) = rt.heap.get(h) else {
                return NA;
            };
            let Some($p) = point(&all[1], now.along, rt) else {
                return NA;
            };
            if let Some(Object::$kind($s)) = rt.heap.get_mut(h) {
                $does;
            }
            NA
        })
    };
}

macro_rules! get {
    ($list:expr, $kind:ident, |$s:ident| $of:expr) => {
        plain(&["id"], |all, rt| {
            let h = drawing(&all[0], $list, rt)?;
            Ok(match h.and_then(|h| rt.heap.get(h)) {
                Some(Object::$kind($s)) => $of.into(),
                _ => Value::Na,
            })
        })
    };
}

fn new_line(a: &[Value], rt: &mut Runtime) -> Made {
    let along = along(&a[4]);
    let points = point(&a[0], along, rt).zip(point(&a[1], along, rt));
    let (from, to) = points.unwrap_or(((a[0].number(), a[1].number()), (a[2].number(), a[3].number())));
    add(
        rt,
        LINES,
        Object::Line(DrawnLine {
            from,
            to,
            along,
            extend: extend(&a[5]),
            color: color(&a[6], Some(BLUE)),
            stroke: stroke(&a[7]),
            width: number(&a[8], 1.0),
        }),
    )
}

/// Puts the arguments of a form that takes points where the form that takes numbers has them.
fn from_points(a: &[Value], given: usize, skipped: usize) -> Vec<Value> {
    let gap = std::iter::repeat_n(Value::Omitted, skipped);
    a[..given].iter().cloned().chain(gap).chain(a[given..].iter().cloned()).collect()
}

pub const LINE: &[(&str, Builtin)] = &[
    (
        "new",
        plain(&["x1", "y1", "x2", "y2", "xloc", "extend", "color", "style", "width", "force_overlay"], new_line)
            .needs(2),
    ),
    (
        "new_from_points",
        plain(
            &["first_point", "second_point", "xloc", "extend", "color", "style", "width", "force_overlay"],
            |a, rt| new_line(&from_points(a, 2, 2), rt),
        )
        .needs(1),
    ),
    ("delete", plain(&["id"], |a, rt| delete(a, rt, LINES))),
    ("copy", plain(&["id"], |a, rt| copy(a, rt, LINES))),
    ("set_first_point", set_point!(LINES, Line, |s, p| s.from = p)),
    ("set_second_point", set_point!(LINES, Line, |s, p| s.to = p)),
    ("set_x1", set!(LINES, Line, &["id", "x"], |s, a| s.from.0 = a[0].number())),
    ("set_y1", set!(LINES, Line, &["id", "y"], |s, a| s.from.1 = a[0].number())),
    ("set_x2", set!(LINES, Line, &["id", "x"], |s, a| s.to.0 = a[0].number())),
    ("set_y2", set!(LINES, Line, &["id", "y"], |s, a| s.to.1 = a[0].number())),
    ("set_xy1", set!(LINES, Line, &["id", "x", "y"], |s, a| s.from = (a[0].number(), a[1].number()))),
    ("set_xy2", set!(LINES, Line, &["id", "x", "y"], |s, a| s.to = (a[0].number(), a[1].number()))),
    (
        "set_xloc",
        set!(LINES, Line, &["id", "x1", "x2", "xloc"], |s, a| {
            (s.from.0, s.to.0, s.along) = (a[0].number(), a[1].number(), along(&a[2]));
        }),
    ),
    ("set_extend", set!(LINES, Line, &["id", "extend"], |s, a| s.extend = extend(&a[0]))),
    ("set_color", set!(LINES, Line, &["id", "color"], |s, a| s.color = a[0].as_color())),
    ("set_style", set!(LINES, Line, &["id", "style"], |s, a| s.stroke = stroke(&a[0]))),
    ("set_width", set!(LINES, Line, &["id", "width"], |s, a| s.width = a[0].number())),
    ("get_x1", get!(LINES, Line, |s| s.from.0)),
    ("get_y1", get!(LINES, Line, |s| s.from.1)),
    ("get_x2", get!(LINES, Line, |s| s.to.0)),
    ("get_y2", get!(LINES, Line, |s| s.to.1)),
    (
        "get_price",
        plain(&["id", "x"], |a, rt| {
            let h = drawing(&a[0], LINES, rt)?;
            let Some(Object::Line(DrawnLine { from, to, .. })) = h.and_then(|h| rt.heap.get(h)) else {
                return NA;
            };
            let rise = (to.1 - from.1) * (a[1].number() - from.0) / (to.0 - from.0);
            Ok(Value::Number(if from.0 == to.0 { from.1 } else { from.1 + rise }))
        }),
    ),
];

fn new_label(a: &[Value], rt: &mut Runtime) -> Made {
    let along = along(&a[3]);
    let at = point(&a[0], along, rt);
    // After a point the text may come second.
    let text = if at.is_some() && a[2].is_na() { &a[1] } else { &a[2] };
    add(
        rt,
        LABELS,
        Object::Label(DrawnLabel {
            at: at.unwrap_or((a[0].number(), a[1].number())),
            along,
            place: label_place(&a[4]),
            text: words(text),
            color: color(&a[5], Some(BLUE)),
            style: label_style(&a[6]),
            text_color: color(&a[7], Some(BLACK)),
            size: size(&a[8]),
            align: across(&a[9]),
        }),
    )
}

pub const LABEL: &[(&str, Builtin)] = &[
    (
        "new",
        plain(
            &[
                "x",
                "y",
                "text",
                "xloc",
                "yloc",
                "color",
                "style",
                "textcolor",
                "size",
                "textalign",
                "tooltip",
                "text_font_family",
                "force_overlay",
            ],
            new_label,
        )
        .needs(1),
    ),
    (
        "new_from_point",
        plain(
            &[
                "point",
                "text",
                "xloc",
                "yloc",
                "color",
                "style",
                "textcolor",
                "size",
                "textalign",
                "tooltip",
                "text_font_family",
                "force_overlay",
            ],
            |a, rt| new_label(&from_points(a, 1, 1), rt),
        )
        .needs(1),
    ),
    ("delete", plain(&["id"], |a, rt| delete(a, rt, LABELS))),
    ("copy", plain(&["id"], |a, rt| copy(a, rt, LABELS))),
    ("set_point", set_point!(LABELS, Label, |s, p| s.at = p)),
    ("set_x", set!(LABELS, Label, &["id", "x"], |s, a| s.at.0 = a[0].number())),
    ("set_y", set!(LABELS, Label, &["id", "y"], |s, a| s.at.1 = a[0].number())),
    ("set_xy", set!(LABELS, Label, &["id", "x", "y"], |s, a| s.at = (a[0].number(), a[1].number()))),
    (
        "set_xloc",
        set!(LABELS, Label, &["id", "x", "xloc"], |s, a| {
            (s.at.0, s.along) = (a[0].number(), along(&a[1]));
        }),
    ),
    ("set_yloc", set!(LABELS, Label, &["id", "yloc"], |s, a| s.place = label_place(&a[0]))),
    ("set_text", set!(LABELS, Label, &["id", "text"], |s, a| s.text = words(&a[0]))),
    ("set_color", set!(LABELS, Label, &["id", "color"], |s, a| s.color = a[0].as_color())),
    ("set_style", set!(LABELS, Label, &["id", "style"], |s, a| s.style = label_style(&a[0]))),
    ("set_textcolor", set!(LABELS, Label, &["id", "textcolor"], |s, a| s.text_color = a[0].as_color())),
    ("set_size", set!(LABELS, Label, &["id", "size"], |s, a| s.size = size(&a[0]))),
    ("set_textalign", set!(LABELS, Label, &["id", "textalign"], |s, a| s.align = across(&a[0]))),
    ("set_tooltip", plain(&["id", "tooltip"], |a, rt| drawing(&a[0], LABELS, rt).and(NA))),
    ("get_x", get!(LABELS, Label, |s| s.at.0)),
    ("get_y", get!(LABELS, Label, |s| s.at.1)),
    ("get_text", get!(LABELS, Label, |s| Value::text(s.text.as_str()))),
];

fn new_box(a: &[Value], rt: &mut Runtime) -> Made {
    let along = along(&a[8]);
    let points = point(&a[0], along, rt).zip(point(&a[1], along, rt));
    let ((left, top), (right, bottom)) =
        points.unwrap_or(((a[0].number(), a[1].number()), (a[2].number(), a[3].number())));
    add(
        rt,
        BOXES,
        Object::Box(DrawnBox {
            left,
            top,
            right,
            bottom,
            along,
            extend: extend(&a[7]),
            border: color(&a[4], Some(BLUE)),
            border_width: number(&a[5], 1.0),
            border_stroke: stroke(&a[6]),
            fill: color(&a[9], Some(BLUE)),
            text: words(&a[10]),
            text_size: size(&a[11]),
            text_color: color(&a[12], Some(BLACK)),
            across: across(&a[13]),
            down: down(&a[14]),
        }),
    )
}

pub const BOX: &[(&str, Builtin)] = &[
    (
        "new",
        plain(
            &[
                "left",
                "top",
                "right",
                "bottom",
                "border_color",
                "border_width",
                "border_style",
                "extend",
                "xloc",
                "bgcolor",
                "text",
                "text_size",
                "text_color",
                "text_halign",
                "text_valign",
                "text_wrap",
                "text_font_family",
                "force_overlay",
            ],
            new_box,
        )
        .needs(2),
    ),
    (
        "new_from_points",
        plain(
            &[
                "top_left",
                "bottom_right",
                "border_color",
                "border_width",
                "border_style",
                "extend",
                "xloc",
                "bgcolor",
                "text",
                "text_size",
                "text_color",
                "text_halign",
                "text_valign",
                "text_wrap",
                "text_font_family",
                "force_overlay",
            ],
            |a, rt| new_box(&from_points(a, 2, 2), rt),
        )
        .needs(1),
    ),
    ("delete", plain(&["id"], |a, rt| delete(a, rt, BOXES))),
    ("copy", plain(&["id"], |a, rt| copy(a, rt, BOXES))),
    ("set_top_left_point", set_point!(BOXES, Box, |s, p| (s.left, s.top) = p)),
    ("set_bottom_right_point", set_point!(BOXES, Box, |s, p| (s.right, s.bottom) = p)),
    ("set_left", set!(BOXES, Box, &["id", "left"], |s, a| s.left = a[0].number())),
    ("set_top", set!(BOXES, Box, &["id", "top"], |s, a| s.top = a[0].number())),
    ("set_right", set!(BOXES, Box, &["id", "right"], |s, a| s.right = a[0].number())),
    ("set_bottom", set!(BOXES, Box, &["id", "bottom"], |s, a| s.bottom = a[0].number())),
    (
        "set_lefttop",
        set!(BOXES, Box, &["id", "left", "top"], |s, a| {
            (s.left, s.top) = (a[0].number(), a[1].number());
        }),
    ),
    (
        "set_rightbottom",
        set!(BOXES, Box, &["id", "right", "bottom"], |s, a| {
            (s.right, s.bottom) = (a[0].number(), a[1].number());
        }),
    ),
    ("set_border_color", set!(BOXES, Box, &["id", "color"], |s, a| s.border = a[0].as_color())),
    ("set_border_width", set!(BOXES, Box, &["id", "width"], |s, a| s.border_width = a[0].number())),
    ("set_border_style", set!(BOXES, Box, &["id", "style"], |s, a| s.border_stroke = stroke(&a[0]))),
    ("set_extend", set!(BOXES, Box, &["id", "extend"], |s, a| s.extend = extend(&a[0]))),
    ("set_bgcolor", set!(BOXES, Box, &["id", "color"], |s, a| s.fill = a[0].as_color())),
    ("set_text", set!(BOXES, Box, &["id", "text"], |s, a| s.text = words(&a[0]))),
    ("set_text_color", set!(BOXES, Box, &["id", "color"], |s, a| s.text_color = a[0].as_color())),
    ("set_text_size", set!(BOXES, Box, &["id", "size"], |s, a| s.text_size = size(&a[0]))),
    ("set_text_halign", set!(BOXES, Box, &["id", "align"], |s, a| s.across = across(&a[0]))),
    ("set_text_valign", set!(BOXES, Box, &["id", "align"], |s, a| s.down = down(&a[0]))),
    ("get_left", get!(BOXES, Box, |s| s.left)),
    ("get_top", get!(BOXES, Box, |s| s.top)),
    ("get_right", get!(BOXES, Box, |s| s.right)),
    ("get_bottom", get!(BOXES, Box, |s| s.bottom)),
];

/// How far down and across the chart a table goes.
fn position(v: &Value) -> (Align, Align) {
    let (row, column) = named(v, "position.").split_once('_').unwrap_or(("top", "right"));
    let row = match row {
        "middle" => Align::Center,
        "bottom" => Align::End,
        _ => Align::Start,
    };
    let column = match column {
        "left" => Align::Start,
        "center" => Align::Center,
        _ => Align::End,
    };
    (row, column)
}

fn new_table(a: &[Value], rt: &mut Runtime) -> Made {
    let count = |v: &Value| if v.is_na() { 1 } else { v.number().trunc().clamp(1.0, 1e5) as usize };
    let (columns, rows) = (count(&a[1]), count(&a[2]));
    rt.room(0, columns * rows)?;
    let (down, across) = position(&a[0]);
    let table = DrawnTable {
        down,
        across,
        columns,
        rows,
        fill: color(&a[3], None),
        frame: color(&a[4], None),
        frame_width: number(&a[5], 0.0),
        border: color(&a[6], None),
        border_width: number(&a[7], 0.0),
        cells: vec![None; columns * rows],
        merges: Vec::new(),
    };
    let handle = rt.heap.add(Object::Table(table));
    // A new table takes the place of one in the same corner.
    let same_corner = |v: &Value| match v.handle().and_then(|h| rt.heap.get(h)) {
        Some(Object::Table(t)) => (t.down, t.across) == (down, across),
        _ => false,
    };
    let all = rt.drawings[TABLES];
    let at = rt.heap.array(all).and_then(|a| a.items().iter().position(same_corner));
    if let Some(a) = rt.heap.array_mut(all) {
        if let Some(at) = at {
            a.items_mut().remove(at);
        }
        a.items_mut().push(handle.into());
    }
    Ok(handle.into())
}

fn write_cell(a: &[Value], rt: &mut Runtime, write: impl FnOnce(&mut Cell)) -> Made {
    let Some(h) = drawing(&a[0], TABLES, rt)? else {
        return NA;
    };
    let Some(Object::Table(t)) = rt.heap.get_mut(h) else {
        return NA;
    };
    let (c, r) = (a[1].number().trunc(), a[2].number().trunc());
    if !(c >= 0.0 && c < t.columns as f64 && r >= 0.0 && r < t.rows as f64) {
        let shown = |v: f64| tickr_base::number::number_text(v);
        return fail(format!("Cell ({}, {}) is outside the {}×{} table", shown(c), shown(r), t.columns, t.rows));
    }
    let cell = t.cells[r as usize * t.columns + c as usize].get_or_insert_with(|| Cell {
        text: String::new(),
        text_color: Some(BLACK),
        fill: None,
        size: TextSize::Normal,
        across: Align::Center,
        down: Align::Center,
    });
    write(cell);
    NA
}

fn clear(a: &[Value], rt: &mut Runtime) -> Made {
    let Some(h) = drawing(&a[0], TABLES, rt)? else {
        return NA;
    };
    let Some(Object::Table(t)) = rt.heap.get_mut(h) else {
        return NA;
    };
    // With only the table given, as v6 allows, the whole table clears.
    let whole = a[1].is_omitted() && a[2].is_omitted();
    let at = |v: &Value, other: f64| if v.is_omitted() { other } else { v.number().trunc() };
    let (c0, r0) = if whole { (0.0, 0.0) } else { (at(&a[1], 0.0), at(&a[2], 0.0)) };
    let (c1, r1) = if whole { (t.columns as f64 - 1.0, t.rows as f64 - 1.0) } else { (at(&a[3], c0), at(&a[4], r0)) };
    for (k, cell) in t.cells.iter_mut().enumerate() {
        let (c, r) = ((k % t.columns) as f64, (k / t.columns) as f64);
        if c >= c0 && c <= c1 && r >= r0 && r <= r1 {
            *cell = None;
        }
    }
    NA
}

const CELL: &[&str] = &["table_id", "column", "row", "value"];
const TABLE_VALUE: &[&str] = &["table_id", "value"];
const IGNORED: Builtin = plain(CELL, |_, _| NA);

pub const TABLE: &[(&str, Builtin)] = &[
    (
        "new",
        plain(
            &[
                "position",
                "columns",
                "rows",
                "bgcolor",
                "frame_color",
                "frame_width",
                "border_color",
                "border_width",
                "force_overlay",
            ],
            new_table,
        )
        .needs(3),
    ),
    (
        "cell",
        plain(
            &[
                "table_id",
                "column",
                "row",
                "text",
                "width",
                "height",
                "text_color",
                "text_halign",
                "text_valign",
                "text_size",
                "bgcolor",
                "tooltip",
                "text_font_family",
                "text_formatting",
            ],
            |a, rt| {
                write_cell(a, rt, |cell| {
                    cell.text = words(&a[3]);
                    cell.text_color = color(&a[6], cell.text_color);
                    cell.fill = color(&a[10], cell.fill);
                    if !a[7].is_omitted() {
                        cell.across = across(&a[7]);
                    }
                    if !a[8].is_omitted() {
                        cell.down = down(&a[8]);
                    }
                    if !a[9].is_omitted() {
                        cell.size = size(&a[9]);
                    }
                })
            },
        )
        .needs(3),
    ),
    ("clear", plain(&["table_id", "start_column", "start_row", "end_column", "end_row"], clear).needs(1)),
    ("delete", plain(&["table_id"], |a, rt| delete(a, rt, TABLES))),
    (
        "merge_cells",
        plain(&["table_id", "start_column", "start_row", "end_column", "end_row"], |a, rt| {
            if let Some(Object::Table(t)) = drawing(&a[0], TABLES, rt)?.and_then(|h| rt.heap.get_mut(h)) {
                let at = |v: &Value| v.number().max(0.0) as usize;
                t.merges.push(Merge { from: (at(&a[1]), at(&a[2])), to: (at(&a[3]), at(&a[4])) });
            }
            NA
        }),
    ),
    ("set_position", set!(TABLES, Table, TABLE_VALUE, |s, a| (s.down, s.across) = position(&a[0]))),
    ("set_bgcolor", set!(TABLES, Table, TABLE_VALUE, |s, a| s.fill = a[0].as_color())),
    ("set_border_color", set!(TABLES, Table, TABLE_VALUE, |s, a| s.border = a[0].as_color())),
    ("set_border_width", set!(TABLES, Table, TABLE_VALUE, |s, a| s.border_width = a[0].number())),
    ("set_frame_color", set!(TABLES, Table, TABLE_VALUE, |s, a| s.frame = a[0].as_color())),
    ("set_frame_width", set!(TABLES, Table, TABLE_VALUE, |s, a| s.frame_width = a[0].number())),
    (
        "cell_set_text",
        plain(&["table_id", "column", "row", "text"], |a, rt| write_cell(a, rt, |cell| cell.text = words(&a[3]))),
    ),
    ("cell_set_text_color", plain(CELL, |a, rt| write_cell(a, rt, |cell| cell.text_color = a[3].as_color()))),
    ("cell_set_text_size", plain(CELL, |a, rt| write_cell(a, rt, |cell| cell.size = size(&a[3])))),
    ("cell_set_text_halign", plain(CELL, |a, rt| write_cell(a, rt, |cell| cell.across = across(&a[3])))),
    ("cell_set_text_valign", plain(CELL, |a, rt| write_cell(a, rt, |cell| cell.down = down(&a[3])))),
    ("cell_set_bgcolor", plain(CELL, |a, rt| write_cell(a, rt, |cell| cell.fill = a[3].as_color()))),
    ("cell_set_width", IGNORED),
    ("cell_set_height", IGNORED),
    ("cell_set_tooltip", IGNORED),
    ("cell_set_text_font_family", IGNORED),
    ("cell_set_text_formatting", IGNORED),
];

fn new_point(rt: &mut Runtime, time: &Value, index: &Value, price: &Value) -> Made {
    let fields = [time, index, price].map(|v| Value::Number(v.number())).to_vec();
    Ok(rt.heap.add(Object::Record(Record { kind: POINT_KIND, fields })).into())
}

pub const POINT: &[(&str, Builtin)] = &[
    ("new", plain(&["time", "index", "price"], |a, rt| new_point(rt, &a[0], &a[1], &a[2]))),
    ("from_index", plain(&["index", "price"], |a, rt| new_point(rt, &Value::Na, &a[0], &a[1]))),
    ("from_time", plain(&["time", "price"], |a, rt| new_point(rt, &a[0], &Value::Na, &a[1]))),
    (
        "now",
        plain(&["price"], |a, rt| {
            let price = if a[0].is_omitted() { Value::Number(rt.bar.close) } else { a[0].clone() };
            let (time, index) = (Value::Number(rt.bar.time as f64), Value::Number(rt.bar_index as f64));
            new_point(rt, &time, &index, &price)
        })
        .needs(0),
    ),
    (
        "copy",
        plain(&["id"], |a, rt| {
            let fields = match a[0].handle().and_then(|h| rt.heap.get(h)) {
                Some(Object::Record(Record { kind: POINT_KIND, fields })) => fields.clone(),
                _ => return NA,
            };
            Ok(rt.heap.add(Object::Record(Record { kind: POINT_KIND, fields })).into())
        }),
    ),
];
