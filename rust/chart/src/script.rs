//! Draws the lines, labels, boxes and tables that scripts make.

use crate::canvas::{self, Baseline, Canvas, Cap, Font};
use crate::scales::PriceScale;
use crate::studies::View;
use std::f64::consts::PI;
use tickr_base::number::round;
use tickr_study::def::{
    Align, Along, Drawings, DrawnBox, DrawnLabel, DrawnLine, DrawnTable, Extend, LabelPlace, LabelStyle, Stroke,
    TextSize,
};

fn font_size(size: TextSize) -> f64 {
    match size {
        TextSize::Auto => 11.0,
        TextSize::Tiny => 9.0,
        TextSize::Small => 10.0,
        TextSize::Normal => 12.0,
        TextSize::Large => 15.0,
        TextSize::Huge => 20.0,
    }
}

fn across(align: Align) -> canvas::Align {
    match align {
        Align::Start => canvas::Align::Left,
        Align::Center => canvas::Align::Center,
        Align::End => canvas::Align::Right,
    }
}

/// Which bar a drawing's place falls on. None where that can't be told.
fn index(v: &View, x: f64, along: Along) -> Option<f64> {
    if along == Along::Bar {
        return Some(x + v.shift).filter(|i| i.is_finite());
    }
    let (first, last) = (v.bars.first()?.time as f64, v.bars.last()?.time as f64);
    if !x.is_finite() {
        return None;
    }
    if x >= last {
        return Some(v.bars.len() as f64 - 1.0 + (x - last) / v.interval_ms as f64);
    }
    if x <= first {
        return Some((x - first) / v.interval_ms as f64);
    }
    let next = v.bars.partition_point(|b| b.time as f64 <= x);
    let (a, b) = (v.bars[next - 1].time as f64, v.bars[next].time as f64);
    Some(next as f64 - 1.0 + (x - a) / (b - a))
}

fn dash(stroke: Stroke, width: f64) -> [f64; 2] {
    match stroke {
        Stroke::Dashed => [6.0 * width, 4.0 * width],
        Stroke::Dotted => [width, 2.0 * width],
        _ => [0.0; 2],
    }
}

pub fn draw(c: &mut Canvas, v: &View, drawings: &Drawings, scale: &PriceScale) {
    drawings.boxes.iter().for_each(|b| draw_box(c, v, b, scale));
    c.pen.cap = Cap::Butt;
    drawings.lines.iter().for_each(|l| draw_line(c, v, l, scale));
    c.pen.dash = [0.0; 2];
    drawings.labels.iter().for_each(|l| draw_label(c, v, l, scale));
    drawings.tables.iter().for_each(|t| draw_table(c, v, t, scale));
}

fn draw_table(c: &mut Canvas, v: &View, t: &DrawnTable, scale: &PriceScale) {
    const PAD_X: f64 = 6.0;
    const PAD_Y: f64 = 4.0;
    const MARGIN: f64 = 8.0;
    let merge_of = |column: usize, row: usize| {
        let holds =
            |m: &&tickr_study::def::Merge| (m.from.0..=m.to.0).contains(&column) && (m.from.1..=m.to.1).contains(&row);
        t.merges.iter().rev().find(holds)
    };
    // One that another merge covers shows nothing of its own.
    let is_covered = |column: usize, row: usize| {
        t.merges.iter().any(|m| {
            (m.from.0..=m.to.0).contains(&column) && (m.from.1..=m.to.1).contains(&row) && m.from != (column, row)
        })
    };
    let cells = || {
        let place = |(k, cell): (usize, &'_ Option<_>)| (k % t.columns, k / t.columns, k, cell.is_some());
        t.cells.iter().enumerate().map(place).filter(|(.., is_there)| *is_there)
    };
    let (mut widths, mut heights) = (vec![0.0_f64; t.columns], vec![0.0_f64; t.rows]);
    for (column, row, k, _) in cells() {
        let Some(cell) = t.cells[k].as_ref().filter(|_| merge_of(column, row).is_none()) else {
            continue;
        };
        let size = font_size(cell.size);
        c.pen.font = Font { size, bold: false };
        let w = cell.text.split('\n').map(|l| c.width_of(l)).fold(0.0, f64::max);
        let count = cell.text.split('\n').count() as f64;
        widths[column] = widths[column].max(w + 2.0 * PAD_X);
        heights[row] = heights[row].max(count * (size + 3.0) + 2.0 * PAD_Y - 3.0);
    }
    let (width, height): (f64, f64) = (widths.iter().sum(), heights.iter().sum());
    if width == 0.0 || height == 0.0 {
        return;
    }
    let left = match t.across {
        Align::Start => MARGIN,
        Align::Center => (v.plot_w - width) / 2.0,
        Align::End => v.plot_w - width - MARGIN,
    };
    let top = match t.down {
        Align::Start => scale.top + MARGIN,
        Align::Center => scale.top + (scale.height - height) / 2.0,
        Align::End => scale.bottom() - height - MARGIN,
    };
    if let Some(fill) = t.fill {
        c.fill_with(fill);
        c.rect(left, top, width, height);
    }
    let column_x = |k: usize| left + widths[..k].iter().sum::<f64>();
    let row_y = |k: usize| top + heights[..k].iter().sum::<f64>();
    for (column, row, k, _) in cells().filter(|(column, row, ..)| !is_covered(*column, *row)) {
        let Some(cell) = &t.cells[k] else {
            continue;
        };
        let (x0, y0) = (column_x(column), row_y(row));
        let (x1, y1) = match merge_of(column, row) {
            Some(m) => (column_x((m.to.0 + 1).min(t.columns)), row_y((m.to.1 + 1).min(t.rows))),
            None => (x0 + widths[column], y0 + heights[row]),
        };
        if let Some(fill) = cell.fill {
            c.fill_with(fill);
            c.rect(x0, y0, x1 - x0, y1 - y0);
        }
        if let Some(border) = t.border.filter(|_| t.border_width > 0.0) {
            (c.pen.stroke, c.pen.width) = (border, t.border_width);
            c.stroke_rect(x0, y0, x1 - x0, y1 - y0);
        }
        let Some(color) = cell.text_color.filter(|_| !cell.text.is_empty()) else {
            continue;
        };
        let size = font_size(cell.size);
        c.pen.font = Font { size, bold: false };
        c.fill_with(color);
        (c.pen.align, c.pen.baseline) = (across(cell.across), Baseline::Top);
        let tall = cell.text.split('\n').count() as f64 * (size + 3.0) - 3.0;
        let y = match cell.down {
            Align::Start => y0 + PAD_Y,
            Align::Center => (y0 + y1 - tall) / 2.0,
            Align::End => y1 - PAD_Y - tall,
        };
        let x = match cell.across {
            Align::Start => x0 + PAD_X,
            Align::Center => (x0 + x1) / 2.0,
            Align::End => x1 - PAD_X,
        };
        for (i, line) in cell.text.split('\n').enumerate() {
            c.write(line, x, y + i as f64 * (size + 3.0));
        }
    }
    if let Some(frame) = t.frame.filter(|_| t.frame_width > 0.0) {
        (c.pen.stroke, c.pen.width) = (frame, t.frame_width);
        c.stroke_rect(left, top, width, height);
    }
}

fn draw_box(c: &mut Canvas, v: &View, b: &DrawnBox, scale: &PriceScale) {
    let (Some(l), Some(r)) = (index(v, b.left, b.along), index(v, b.right, b.along)) else {
        return;
    };
    if !b.top.is_finite() || !b.bottom.is_finite() {
        return;
    }
    let x0 = if matches!(b.extend, Extend::Left | Extend::Both) { 0.0 } else { v.time.x(l.min(r)) };
    let x1 = if matches!(b.extend, Extend::Right | Extend::Both) { v.plot_w } else { v.time.x(l.max(r)) };
    let (y0, y1) = (scale.y(b.top.max(b.bottom)), scale.y(b.top.min(b.bottom)));
    if let Some(fill) = b.fill {
        c.fill_with(fill);
        c.rect(x0, y0, x1 - x0, y1 - y0);
    }
    if let Some(border) = b.border.filter(|_| b.border_width > 0.0) {
        (c.pen.stroke, c.pen.width) = (border, b.border_width);
        c.pen.dash = dash(b.border_stroke, b.border_width);
        c.stroke_rect(x0, y0, x1 - x0, y1 - y0);
        c.pen.dash = [0.0; 2];
    }
    let Some(color) = b.text_color.filter(|_| !b.text.is_empty()) else {
        return;
    };
    c.pen.font = Font { size: font_size(b.text_size), bold: false };
    c.fill_with(color);
    c.pen.align = across(b.across);
    let x = match b.across {
        Align::Start => x0 + 4.0,
        Align::Center => (x0 + x1) / 2.0,
        Align::End => x1 - 4.0,
    };
    let (baseline, y) = match b.down {
        Align::Start => (Baseline::Top, y0 + 3.0),
        Align::Center => (Baseline::Middle, (y0 + y1) / 2.0),
        Align::End => (Baseline::Bottom, y1 - 3.0),
    };
    c.pen.baseline = baseline;
    c.write(&b.text, x, y);
}

fn draw_line(c: &mut Canvas, v: &View, l: &DrawnLine, scale: &PriceScale) {
    let (Some(color), Some(i1), Some(i2)) = (l.color, index(v, l.from.0, l.along), index(v, l.to.0, l.along)) else {
        return;
    };
    if !l.from.1.is_finite() || !l.to.1.is_finite() {
        return;
    }
    let mut a = (v.time.x(i1), scale.y(l.from.1));
    let mut b = (v.time.x(i2), scale.y(l.to.1));
    if l.extend != Extend::None {
        if a.0 == b.0 {
            (a.1, b.1) = (0.0, v.plot_h);
        } else {
            let slope = (b.1 - a.1) / (b.0 - a.0);
            if a.0 > b.0 {
                (a, b) = (b, a);
            }
            if l.extend != Extend::Right {
                a = (0.0, a.1 - slope * a.0);
            }
            if l.extend != Extend::Left {
                b = (v.plot_w, b.1 + slope * (v.plot_w - b.0));
            }
        }
    }
    (c.pen.stroke, c.pen.width, c.pen.dash) = (color, l.width, dash(l.stroke, l.width));
    c.line(a.0, a.1, b.0, b.1);
    if matches!(l.stroke, Stroke::ArrowLeft | Stroke::ArrowRight | Stroke::ArrowBoth) {
        c.pen.dash = [0.0; 2];
        c.fill_with(color);
        if l.stroke != Stroke::ArrowLeft {
            arrow_head(c, a, b, l.width);
        }
        if l.stroke != Stroke::ArrowRight {
            arrow_head(c, b, a, l.width);
        }
    }
}

fn arrow_head(c: &mut Canvas, from: (f64, f64), (x, y): (f64, f64), width: f64) {
    let angle = (y - from.1).atan2(x - from.0);
    let size = 5.0 + width * 2.0;
    c.begin();
    c.move_to(x, y);
    for side in [-0.45, 0.45] {
        c.line_to(x - size * (angle + side).cos(), y - size * (angle + side).sin());
    }
    c.close();
    c.fill();
}

fn draw_label(c: &mut Canvas, v: &View, l: &DrawnLabel, scale: &PriceScale) {
    use LabelStyle as S;
    let Some(i) = index(v, l.at.0, l.along) else {
        return;
    };
    let bar = || (round(i) >= 0.0).then(|| v.bars.get(round(i) as usize)).flatten();
    let price = match l.place {
        LabelPlace::AboveBar => bar().map(|b| b.high),
        LabelPlace::BelowBar => bar().map(|b| b.low),
        LabelPlace::Price => Some(l.at.1),
    };
    let Some(price) = price.filter(|p| p.is_finite()) else {
        return;
    };
    let (x, y) = (v.time.x(i), scale.y(price));
    let size = font_size(l.size);
    c.pen.font = Font { size, bold: false };
    let lines: Vec<&str> = if l.text.is_empty() { Vec::new() } else { l.text.split('\n').collect() };
    let text_w = lines.iter().map(|t| c.width_of(t)).fold(0.0, f64::max);
    let line_h = size + 3.0;
    #[rustfmt::skip]
    let is_bubble = matches!(l.style, S::Up | S::Down | S::Left | S::Right | S::LowerLeft | S::LowerRight
        | S::UpperLeft | S::UpperRight | S::Center);
    if let Some(color) = l.color.filter(|_| !is_bubble && !matches!(l.style, S::None | S::TextOutline)) {
        label_shape(c, l.style, x, y, size * 0.45, color);
    }
    if lines.is_empty() {
        return;
    }
    let (pad_x, pad_y) = (6.0, 3.0);
    let (w, h) = (text_w + pad_x * 2.0, lines.len() as f64 * line_h + pad_y * 2.0 - 3.0);
    let pointer = if is_bubble && l.style != S::Center && l.color.is_some() { 5.0 } else { 0.0 };
    let past_shape = if is_bubble { 0.0 } else { size };
    let (middle_x, middle_y) = (x - w / 2.0, y - h / 2.0);
    let (left, right) = (x + pointer, x - w - pointer);
    let (bx, by) = match l.style {
        S::Up | S::ArrowUp | S::TriangleUp => (middle_x, y + pointer + past_shape),
        S::None | S::Center | S::TextOutline => (middle_x, middle_y),
        S::Left => (left, middle_y),
        S::Right => (right, middle_y),
        S::LowerLeft => (left, y),
        S::LowerRight => (right, y),
        S::UpperLeft => (left, y - h),
        S::UpperRight => (right, y - h),
        _ => (middle_x, y - h - pointer - past_shape),
    };
    if let Some(color) = l.color.filter(|_| is_bubble) {
        c.fill_with(color);
        c.begin();
        c.round_rect(bx, by, w, h, 3.0);
        let mut point = |from: (f64, f64), to: (f64, f64)| {
            c.move_to(from.0, from.1);
            c.line_to(x, y);
            c.line_to(to.0, to.1);
        };
        match l.style {
            S::Down => point((x - 5.0, by + h), (x + 5.0, by + h)),
            S::Up => point((x - 5.0, by), (x + 5.0, by)),
            S::Left => point((bx, y - 5.0), (bx, y + 5.0)),
            S::Right => point((bx + w, y - 5.0), (bx + w, y + 5.0)),
            _ => {}
        }
        c.fill();
    }
    let Some(color) = l.text_color else {
        return;
    };
    c.fill_with(color);
    (c.pen.baseline, c.pen.align) = (Baseline::Top, across(l.align));
    let tx = match l.align {
        Align::Start => bx + pad_x,
        Align::Center => bx + w / 2.0,
        Align::End => bx + w - pad_x,
    };
    let at = |k: usize| by + pad_y + k as f64 * line_h;
    if l.style == S::TextOutline {
        (c.pen.stroke, c.pen.width) = (v.theme.background, 3.0);
        lines.iter().enumerate().for_each(|(k, t)| c.outline(t, tx, at(k)));
    }
    lines.iter().enumerate().for_each(|(k, t)| c.write(t, tx, at(k)));
}

fn label_shape(c: &mut Canvas, style: LabelStyle, x: f64, y: f64, r: f64, color: tickr_study::color::Color) {
    c.fill_with(color);
    (c.pen.stroke, c.pen.width) = (color, 1.5);
    c.begin();
    let points: &[(f64, f64)] = match style {
        LabelStyle::Circle => {
            c.arc(x, y, r, 0.0, 2.0 * PI, false);
            &[]
        }
        LabelStyle::Square => {
            c.add(canvas::Verb::Rect(x - r, y - r, 2.0 * r, 2.0 * r));
            &[]
        }
        LabelStyle::Diamond => &[(0.0, -1.0), (1.0, 0.0), (0.0, 1.0), (-1.0, 0.0)],
        LabelStyle::TriangleUp | LabelStyle::ArrowUp => &[(0.0, -1.0), (1.0, 1.0), (-1.0, 1.0)],
        LabelStyle::TriangleDown | LabelStyle::ArrowDown | LabelStyle::Flag => &[(0.0, 1.0), (1.0, -1.0), (-1.0, -1.0)],
        _ => {
            c.move_to(x - r, y - r);
            c.line_to(x + r, y + r);
            c.move_to(x + r, y - r);
            c.line_to(x - r, y + r);
            c.stroke();
            return;
        }
    };
    points.iter().for_each(|(dx, dy)| c.line_to(x + dx * r, y + dy * r));
    c.close();
    c.fill();
}
