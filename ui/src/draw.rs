//! Draws laid out nodes on a canvas.

use crate::field::{FIELD_PAD, Field, FieldKind, caret_at, line_step, lines_of, shown};
use crate::layout::{Rect, break_lines, line_height, span_font};
use crate::node::{Kind, Node, Span};
use crate::state::{BASE_FONT, Frame, Ui, bar};
use tickr_base::color::Color;
use tickr_marks::{Align, Baseline, Canvas, Font, Measure};
use tickr_paint::{Fonts, row_drop};

/// What a node takes over from the one it is in.
#[derive(Clone, Copy)]
pub(crate) struct Above {
    font: Font,
    color: Color,
    hovered: bool,
}

/// The room around the text of a field: top, right, bottom and left.
pub(crate) fn field_pads<M>(node: &Node<M>, field: &Field<M>, font: Font) -> [f64; 4] {
    let is_lines = field.kind == FieldKind::Lines;
    let own = node.style.pad;
    let own = if own == [0.0; 4] { [FIELD_PAD; 4] } else { own };
    let middle = ((node.area.h - line_step(font)) / 2.0).max(0.0);
    if is_lines { own } else { [middle, own[1], middle, own[3]] }
}

/// As much of a line as there is room for, with dots where it is cut off.
fn cut<'a>(fonts: &Fonts, words: &'a str, font: Font, room: f64) -> std::borrow::Cow<'a, str> {
    let line = fonts.line(words, font);
    if line.width(font.size) <= room + 0.5 {
        return words.into();
    }
    let dots = fonts.width("…", font);
    let mut end = line.byte_at((room - dots).max(0.0), font.size).min(words.len());
    while end > 0 && (!words.is_char_boundary(end) || line.x_of(end, font.size) > room - dots) {
        end -= 1;
    }
    (words[..end].trim_end().to_string() + "…").into()
}

impl<M: Clone + 'static> Ui<M> {
    pub(crate) fn draw(&mut self, frame: &Frame<M>, c: &mut Canvas) {
        self.keep_caret_in_sight(frame);
        self.caret_area.set(None);
        let above = Above { font: BASE_FONT, color: self.palette.text, hovered: false };
        for (k, root) in frame.roots.iter().enumerate() {
            self.draw_node(root, &mut vec![k as u32], above, frame.window, c);
        }
    }

    fn keep_caret_in_sight(&mut self, frame: &Frame<M>) {
        let Some((id, typing)) = &mut self.typing else {
            return;
        };
        let Some(node) = frame.roots.iter().find_map(|r| r.find(*id)) else {
            return;
        };
        let Kind::Field(field) = &node.kind else {
            return;
        };
        let font = node.font(BASE_FONT);
        let [top, right, bottom, left] = field_pads(node, field, font);
        let (x, line) = caret_at(&self.fonts, font, field.kind, &typing.text, typing.caret);
        let (w, h) = (node.area.w - left - right, node.area.h - top - bottom);
        let step = line_step(font);
        let y = line as f64 * step;
        let within = |at: f64, from: f64, to: f64, room: f64| at.min(from).max(to - room).max(0.0);
        typing.scrolled = (within(typing.scrolled.0, x, x + 2.0, w), within(typing.scrolled.1, y, y + step, h));
    }

    fn draw_node(&self, node: &Node<M>, path: &mut Vec<u32>, above: Above, clip: Rect, c: &mut Canvas) {
        let s = &node.style;
        let area = node.area;
        let floats = s.place.is_some_and(crate::node::Place::floats);
        let clip = if floats { Rect { x: 0.0, y: 0.0, w: 1e5, h: 1e5 } } else { clip };
        let seen = area.within(clip);
        if (seen.w <= 0.0 || seen.h <= 0.0) && !node.children.iter().any(|n| n.style.place.is_some()) {
            return;
        }
        let is_hovered = self.is_hovered(path);
        let hover = |plain: Option<Color>, hovered: Option<Color>| if is_hovered { hovered.or(plain) } else { plain };
        let own = Above {
            font: node.font(above.font),
            color: hover(s.color, s.hover_color).unwrap_or(above.color),
            hovered: if node.on.is_some() { is_hovered } else { above.hovered },
        };
        if s.is_dimmed_until_hover && !above.hovered && !is_hovered {
            return;
        }
        let before = c.pen.alpha;
        c.pen.alpha *= s.alpha.unwrap_or(1.0);
        self.draw_box(node, hover(s.back, s.hover_back), c);
        match &node.kind {
            Kind::Text(spans, flows) => self.draw_text(node, spans, *flows, own, c),
            Kind::Icon(icon) => {
                let h = s.height.unwrap_or(16.0);
                let at = (area.x + (area.w - h * icon.aspect()) / 2.0, area.y + (area.h - h) / 2.0);
                icon.draw(c, at, h, 1.4, own.color, [self.palette.up, self.palette.down]);
            }
            Kind::Field(field) => self.draw_field(node, field, own, path, c),
            Kind::Choice { options, chosen } => {
                let label = chosen.and_then(|k| options.get(k)).map_or("", |o| o.0.as_str());
                let room = Rect { w: area.w - 26.0, x: area.x + 8.0, ..area };
                self.write(label, own.font, own.color, room, Align::Left, c);
                let (x, y) = (area.right() - 13.0, area.y + area.h / 2.0);
                (c.pen.stroke, c.pen.width, c.pen.round_joins) = (self.palette.muted, 1.4, true);
                c.begin();
                c.move_to(x - 4.0, y - 2.0);
                c.line_to(x, y + 2.0);
                c.line_to(x + 4.0, y - 2.0);
                c.stroke();
            }
            Kind::Draw(draw) => {
                let at = self.pointer().filter(|_| is_hovered).map(|(x, y)| (x - area.x, y - area.y));
                c.save();
                c.clip_rect(seen.x, seen.y, seen.w, seen.h);
                draw(c, area, at);
                c.restore();
            }
            _ => {}
        }
        let is_scroll = matches!(node.kind, Kind::Scroll { .. });
        if is_scroll {
            c.save();
            c.clip_rect(seen.x, seen.y, seen.w, seen.h);
        }
        for (k, child) in node.children.iter().enumerate() {
            path.push(k as u32);
            if child.style.place == Some(crate::node::Place::Under) {
                self.late.borrow_mut().push((path.clone(), own));
            } else {
                self.draw_node(child, path, own, if is_scroll { seen } else { clip }, c);
            }
            // What opened under something is over all of its layer, but not over the next one.
            if path.len() == 2 {
                self.draw_late(node, c);
            }
            path.pop();
        }
        if is_scroll {
            self.draw_bar(node, c);
            c.restore();
        }
        if self.has_focus(node, path) && !matches!(node.kind, Kind::Field(_)) {
            (c.pen.stroke, c.pen.width) = (self.palette.accent, 2.0);
            c.begin();
            c.round_rect(area.x + 1.0, area.y + 1.0, area.w - 2.0, area.h - 2.0, s.radius);
            c.stroke();
        }
        c.pen.alpha = before;
    }

    fn draw_late(&self, root: &Node<M>, c: &mut Canvas) {
        while let Some((mut path, above)) = { self.late.borrow_mut().pop() } {
            let found = path[1..].iter().try_fold(root, |own, k| own.children.get(*k as usize));
            if let Some(node) = found {
                self.draw_node(node, &mut path, above, node.area, c);
            }
        }
    }

    fn draw_box(&self, node: &Node<M>, back: Option<Color>, c: &mut Canvas) {
        let (s, Rect { x, y, w, h }) = (&node.style, node.area);
        let p = &self.palette;
        if s.floats {
            c.shadow(x + 6.0, y + 14.0, w - 12.0, h - 8.0, 26.0, p.shadow);
            c.fill_with(p.edge);
            c.begin();
            c.round_rect(x - 1.0, y - 1.0, w + 2.0, h + 2.0, s.radius + 1.0);
            c.fill();
        }
        if let Some(back) = back {
            c.fill_with(back);
            if s.radius > 0.0 {
                c.begin();
                c.round_rect(x, y, w, h, s.radius);
                c.fill();
            } else {
                c.rect(x, y, w, h);
            }
        }
        if let Some((color, width)) = s.ring {
            (c.pen.stroke, c.pen.width, c.pen.dash) = (color, width, [0.0; 2]);
            c.begin();
            let half = width / 2.0;
            c.round_rect(x + half, y + half, w - width, h - width, (s.radius - half).max(0.0));
            c.stroke();
        }
        let sides = [(x, y, w, 1.0), (x + w - 1.0, y, 1.0, h), (x, y + h - 1.0, w, 1.0), (x, y, 1.0, h)];
        for (line, (x, y, w, h)) in s.lines.iter().zip(sides) {
            if let Some(color) = line {
                c.fill_with(*color);
                c.rect(x, y, w, h);
            }
        }
    }

    /// Writes one line in the middle of a box's height, cut off where there is no room.
    fn write(&self, words: &str, font: Font, color: Color, room: Rect, align: Align, c: &mut Canvas) {
        let words = cut(&self.fonts, words, font, room.w);
        (c.pen.font, c.pen.align, c.pen.baseline) = (font, align, Baseline::Alphabetic);
        c.fill_with(color);
        let x = match align {
            Align::Left => room.x,
            Align::Center => room.x + room.w / 2.0,
            Align::Right => room.right(),
        };
        c.write(&words, x, room.y + room.h / 2.0 + row_drop(font.size));
    }

    fn draw_text(&self, node: &Node<M>, spans: &[Span], flows: bool, own: Above, c: &mut Canvas) {
        let s = &node.style;
        let [top, right, bottom, left] = s.pad;
        let area = node.area;
        let room = Rect { x: area.x + left, y: area.y + top, w: area.w - left - right, h: area.h - top - bottom };
        let step = line_height(s, own.font);
        let drop = |row: Rect| row.y + row.h / 2.0 + row_drop(own.font.size);
        (c.pen.align, c.pen.baseline) = (Align::Left, Baseline::Alphabetic);
        if flows {
            for (k, (pieces, w)) in break_lines(&self.fonts, spans, own.font, room.w).iter().enumerate() {
                let row = Rect { y: room.y + k as f64 * step, h: step, ..room };
                let back = if s.is_centered {
                    (room.w - w) / 2.0
                } else if s.is_right {
                    room.w - w
                } else {
                    0.0
                };
                for p in pieces {
                    let span = &spans[p.span];
                    c.pen.font = span_font(span, own.font);
                    c.fill_with(span.color.unwrap_or(own.color));
                    c.write(span.text[p.from..p.to].trim_end(), room.x + back + p.x, drop(row));
                }
            }
            return;
        }
        let whole: f64 = spans.iter().map(|p| self.fonts.width(&p.text, span_font(p, own.font))).sum();
        let left_over = (room.w - whole).max(0.0);
        let mut x = room.x
            + if s.is_centered {
                left_over / 2.0
            } else if s.is_right {
                left_over
            } else {
                0.0
            };
        for span in spans {
            let font = span_font(span, own.font);
            let left = room.right() - x;
            if left <= 1.0 {
                break;
            }
            let words = cut(&self.fonts, &span.text, font, left);
            c.pen.font = font;
            c.fill_with(span.color.unwrap_or(own.color));
            c.write(&words, x, drop(room));
            x += self.fonts.width(&words, font);
        }
    }

    fn draw_field(&self, node: &Node<M>, field: &Field<M>, own: Above, path: &[u32], c: &mut Canvas) {
        let area = node.area;
        let p = &self.palette;
        let has_focus = self.has_focus(node, path);
        if has_focus && node.style.ring.is_some() {
            (c.pen.stroke, c.pen.width) = (p.accent, 1.5);
            c.begin();
            c.round_rect(area.x + 0.75, area.y + 0.75, area.w - 1.5, area.h - 1.5, node.style.radius);
            c.stroke();
        }
        let [top, right, bottom, left] = field_pads(node, field, own.font);
        let room = Rect { x: area.x + left, y: area.y + top, w: area.w - left - right, h: area.h - top - bottom };
        let step = line_step(own.font);
        let typing = self.typing.as_ref().filter(|(id, _)| node.id == Some(*id) && has_focus).map(|t| &t.1);
        let made = typing.filter(|_| !self.composing.is_empty()).map(|t| t.with(&self.composing));
        let typing = made.as_ref().or(typing);
        let words = typing.map_or(field.value.as_str(), |t| t.text.as_str());
        let scrolled = typing.map_or((0.0, 0.0), |t| t.scrolled);
        c.save();
        c.clip_rect(room.x - 1.0, room.y, room.w + 2.0, room.h.max(step));
        if words.is_empty() {
            let row = Rect { h: step, ..room };
            self.write(&field.placeholder, own.font, p.muted, row, Align::Left, c);
        }
        let first = (scrolled.1 / step).floor().max(0.0) as usize;
        let count = (room.h / step).ceil() as usize + 1;
        let selection = typing.map_or((0, 0), |t| t.selection());
        for (k, (start, line)) in lines_of(field.kind, words).into_iter().enumerate().skip(first).take(count) {
            let y = room.y + k as f64 * step - scrolled.1;
            let end = start + line.len();
            if selection.0 != selection.1 && selection.0 <= end && selection.1 >= start {
                let x = |byte: usize| caret_at(&self.fonts, own.font, field.kind, words, byte).0;
                let (from, to) = (x(selection.0.clamp(start, end)), x(selection.1.clamp(start, end)));
                let more = if selection.1 > end { 5.0 } else { 0.0 };
                c.fill_with(p.accent.faded(0.3));
                c.rect(room.x + from - scrolled.0, y, to - from + more, step);
            }
            (c.pen.font, c.pen.align, c.pen.baseline) = (own.font, Align::Left, Baseline::Alphabetic);
            c.fill_with(own.color);
            c.write(&shown(field.kind, line), room.x - scrolled.0, y + step / 2.0 + row_drop(own.font.size));
        }
        if let Some(t) = typing {
            let (x, line) = caret_at(&self.fonts, own.font, field.kind, words, t.caret);
            c.fill_with(own.color);
            let y = room.y + line as f64 * step - scrolled.1;
            let caret = Rect { x: (room.x + x - scrolled.0).round(), y: y + 1.0, w: 1.0, h: step - 2.0 };
            c.rect(caret.x, caret.y, caret.w, caret.h);
            self.caret_area.set(Some(caret));
            if made.is_some() {
                let from = caret_at(&self.fonts, own.font, field.kind, words, t.caret - self.composing.len()).0;
                c.rect(room.x + from - scrolled.0, y + step - 1.0, x - from, 1.0);
            }
        }
        c.restore();
    }

    fn draw_bar(&self, node: &Node<M>, c: &mut Canvas) {
        let Kind::Scroll { is_across: false } = node.kind else {
            return;
        };
        let own = node.id.and_then(|id| self.scrolled.get(&id));
        if let Some(bar) = own.and_then(|own| bar(node.area, own)) {
            c.fill_with(self.palette.muted.faded(0.35));
            c.begin();
            c.round_rect(bar.x, bar.y, bar.w, bar.h, 2.5);
            c.fill();
        }
    }
}
