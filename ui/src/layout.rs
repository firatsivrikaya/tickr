//! Works out how large every node is and where it goes.

use crate::node::{Across, Along, Kind, Node, Place, Side, Span, Style};
use std::collections::HashMap;
use tickr_marks::{Font, Measure};
use tickr_paint::Fonts;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn right(&self) -> f64 {
        self.x + self.w
    }

    pub fn bottom(&self) -> f64 {
        self.y + self.h
    }

    pub fn holds(&self, (x, y): (f64, f64)) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.bottom()
    }

    pub fn within(&self, other: Rect) -> Rect {
        let (x, y) = (self.x.max(other.x), self.y.max(other.y));
        let (right, bottom) = (self.right().min(other.right()), self.bottom().min(other.bottom()));
        Rect { x, y, w: (right - x).max(0.0), h: (bottom - y).max(0.0) }
    }

    /// Smaller by so much on each side.
    pub fn inset(&self, by: f64) -> Rect {
        Rect { x: self.x + by, y: self.y + by, w: (self.w - 2.0 * by).max(0.0), h: (self.h - 2.0 * by).max(0.0) }
    }
}

pub(crate) const LINE_HEIGHT: f64 = 1.4;
pub(crate) const FIELD_HEIGHT: f64 = 30.0;
/// How far what floats stays from the window's sides.
const EDGE: f64 = 4.0;

/// What is known while laying out.
pub(crate) struct Room<'a> {
    pub fonts: &'a Fonts,
    pub window: Rect,
    /// How far things that scroll have been moved.
    pub scrolled: &'a mut HashMap<u64, Scrolled>,
}

/// How far something is scrolled, and how far it can be.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Scrolled {
    pub at: f64,
    pub most: f64,
    /// The turn it last brought a row in sight for.
    pub turn: Option<u64>,
}

pub(crate) fn line_height(style: &Style, font: Font) -> f64 {
    style.line_height.unwrap_or((font.size * LINE_HEIGHT).round())
}

/// A piece of one line of words: which span it is of, which part of it, and where it begins.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Piece {
    pub span: usize,
    pub from: usize,
    pub to: usize,
    pub x: f64,
}

pub(crate) fn span_font(span: &Span, font: Font) -> Font {
    Font { weight: span.weight.unwrap_or(font.weight), ..font }
}

/// Breaks words into lines no wider than there is room for.
pub(crate) fn break_lines(fonts: &Fonts, spans: &[Span], font: Font, room: f64) -> Vec<(Vec<Piece>, f64)> {
    let mut lines: Vec<(Vec<Piece>, f64)> = vec![(Vec::new(), 0.0)];
    let push = |lines: &mut Vec<(Vec<Piece>, f64)>, span: usize, from: usize, to: usize, w: f64| {
        let Some((pieces, x)) = lines.last_mut() else { return };
        match pieces.last_mut().filter(|p| p.span == span && p.to == from) {
            Some(last) => last.to = to,
            None => pieces.push(Piece { span, from, to, x: *x }),
        }
        *x += w;
    };
    for (k, span) in spans.iter().enumerate() {
        let own = span_font(span, font);
        let mut at = 0;
        for part in span.text.split_inclusive([' ', '\n']) {
            let word = part.trim_end_matches(['\n']);
            let w = fonts.width(word.trim_end(), own);
            if lines.last().is_some_and(|(pieces, x)| !pieces.is_empty() && x + w > room) {
                lines.push((Vec::new(), 0.0));
            }
            // A word wider than a line is broken where it has to be.
            let mut from = at;
            let mut rest = word;
            while fonts.width(rest.trim_end(), own) > room + 0.5 && rest.chars().count() > 1 {
                let mut cut = fonts.line(rest, own).byte_at(room - 4.0, own.size);
                while !rest.is_char_boundary(cut) {
                    cut -= 1;
                }
                let first = rest.chars().next().map_or(1, char::len_utf8);
                let cut = cut.clamp(first, rest.len());
                if cut >= rest.len() {
                    break;
                }
                push(&mut lines, k, from, from + cut, fonts.width(&rest[..cut], own));
                lines.push((Vec::new(), 0.0));
                from += cut;
                rest = &rest[cut..];
            }
            push(&mut lines, k, from, at + word.len(), fonts.width(rest, own));
            at += part.len();
            if part.ends_with('\n') {
                lines.push((Vec::new(), 0.0));
            }
        }
    }
    lines
}

/// A row of a wrapped one: how large each child is, how wide they are together, and how high the highest is.
type Wrapped = (Vec<(f64, f64)>, f64, f64);

/// Gives each child its share along the way they are put in.
fn share(room: f64, wants: &mut [f64], grows: &[f64], shrinks: &[bool]) {
    let used: f64 = wants.iter().sum();
    let left = room - used;
    let whole: f64 = grows.iter().sum();
    if left > 0.0 && whole > 0.0 {
        wants.iter_mut().zip(grows).for_each(|(w, grow)| *w += left * grow / whole);
    } else if left < 0.0 {
        let able: f64 = wants.iter().zip(shrinks).filter(|(_, s)| **s).map(|(w, _)| w).sum();
        if able > 0.0 {
            let by = (-left / able).min(1.0);
            wants.iter_mut().zip(shrinks).filter(|(_, s)| **s).for_each(|(w, _)| *w -= *w * by);
        }
    }
}

impl<M> Node<M> {
    fn flow(&self) -> impl Iterator<Item = &Node<M>> {
        self.children.iter().filter(|c| c.style.place.is_none())
    }

    fn is_stretchable(&self) -> bool {
        self.style.grow > 0.0 || self.style.shrinks
    }

    /// How large it is where it may be this wide.
    pub(crate) fn measure(&self, fonts: &Fonts, above: Font, room: f64) -> (f64, f64) {
        if let Some((known, size)) = self.measured.get()
            && known == room
        {
            return size;
        }
        let s = &self.style;
        let font = self.font(above);
        let room_own = s.width.unwrap_or(room).min(s.most.0.unwrap_or(f64::INFINITY));
        let (pad_x, pad_y) = (s.pad[1] + s.pad[3], s.pad[0] + s.pad[2]);
        let inner = (room_own - pad_x).max(0.0);
        let (w, h) = self.content(fonts, font, inner);
        let w = s.width.unwrap_or((w + pad_x).max(s.least.0)).min(s.most.0.unwrap_or(f64::INFINITY));
        let h = s.height.unwrap_or((h + pad_y).max(s.least.1)).min(s.most.1.unwrap_or(f64::INFINITY));
        self.measured.set(Some((room, (w, h))));
        (w, h)
    }

    /// No wider than what is in it, whatever of that would fill all the room there is.
    fn fitted(&self, fonts: &Fonts, above: Font, room: f64) -> (f64, f64) {
        let natural = self.measure(fonts, above, f64::INFINITY).0.min(room);
        self.measured.set(None);
        (natural, self.measure(fonts, above, natural).1)
    }

    fn content(&self, fonts: &Fonts, font: Font, inner: f64) -> (f64, f64) {
        let s = &self.style;
        match &self.kind {
            Kind::Text(spans, false) => {
                let w: f64 = spans.iter().map(|p| fonts.width(&p.text, span_font(p, font))).sum();
                (w.min(inner), line_height(s, font))
            }
            Kind::Text(spans, true) => {
                let lines = break_lines(fonts, spans, font, inner);
                let w = lines.iter().map(|l| l.1).fold(0.0, f64::max);
                (w.min(inner), lines.len() as f64 * line_height(s, font))
            }
            Kind::Icon(icon) => {
                let h = s.height.unwrap_or(16.0);
                (h * icon.aspect(), h)
            }
            Kind::Field(f) => f.size(fonts, font, inner),
            Kind::Choice { options, chosen } => {
                let shown = chosen.and_then(|k| options.get(k)).map_or("", |o| o.0.as_str());
                let widest = fonts.width(shown, font);
                ((widest + 34.0).min(inner), FIELD_HEIGHT)
            }
            Kind::List { count, row, .. } => (if inner.is_finite() { inner } else { 0.0 }, *count as f64 * row),
            Kind::Draw(_) | Kind::Hole(_) => (if inner.is_finite() { inner } else { 0.0 }, 0.0),
            Kind::Scroll { is_across } => {
                let (w, h) = self.children[0].measure(fonts, font, if *is_across { f64::INFINITY } else { inner });
                (w.min(inner), h)
            }
            Kind::Box if s.is_row && s.wraps => {
                let rows = self.wrapped(fonts, font, inner);
                let w = rows.iter().map(|r| r.1).fold(0.0, f64::max);
                let gaps = rows.len().saturating_sub(1) as f64 * s.gap_across;
                (w, rows.iter().map(|r| r.2).sum::<f64>() + gaps)
            }
            Kind::Box if s.is_row => {
                let widths = self.widths(fonts, font, inner);
                let gaps = widths.len().saturating_sub(1) as f64 * s.gap;
                let heights = self.flow().zip(&widths).map(|(c, w)| c.measure(fonts, font, *w).1);
                (widths.iter().sum::<f64>() + gaps, heights.fold(0.0, f64::max))
            }
            Kind::Box => {
                let (mut w, mut h) = (0.0_f64, 0.0);
                for (k, c) in self.flow().enumerate() {
                    let own = c.measure(fonts, font, inner);
                    w = w.max(own.0);
                    h += own.1 + if k > 0 { s.gap } else { 0.0 };
                }
                (w, h)
            }
        }
    }

    /// How wide each child of a row is.
    fn widths(&self, fonts: &Fonts, font: Font, inner: f64) -> Vec<f64> {
        let gaps = self.flow().count().saturating_sub(1) as f64 * self.style.gap;
        let is_open = !inner.is_finite();
        let want = |c: &Node<M>| match c.style.width {
            Some(w) => w,
            None if c.style.grow > 0.0 && !is_open => c.style.least.0,
            None => c.measure(fonts, font, inner).0,
        };
        let mut widths: Vec<f64> = self.flow().map(want).collect();
        let grows: Vec<f64> = self.flow().map(|c| c.style.grow).collect();
        let shrinks: Vec<bool> = self.flow().map(|c| c.style.shrinks || c.style.grow > 0.0).collect();
        if !is_open {
            share(inner - gaps, &mut widths, &grows, &shrinks);
        }
        widths
    }

    /// The rows children are broken into: which they are, how wide and how high each is.
    fn wrapped(&self, fonts: &Fonts, font: Font, inner: f64) -> Vec<Wrapped> {
        let mut rows: Vec<Wrapped> = Vec::new();
        for c in self.flow() {
            let (w, h) = c.measure(fonts, font, inner);
            match rows.last_mut().filter(|r| r.1 + self.style.gap + w <= inner + 0.5) {
                Some(row) => {
                    row.0.push((w, h));
                    (row.1, row.2) = (row.1 + self.style.gap + w, row.2.max(h));
                }
                None => rows.push((vec![(w, h)], w, h)),
            }
        }
        rows
    }

    /// Puts it in its place, and its children in theirs.
    pub(crate) fn arrange(&mut self, room: &mut Room, above: Font, area: Rect, clip: Rect) {
        self.area = area;
        let font = self.font(above);
        let [top, right, bottom, left] = self.style.pad;
        let inner = Rect {
            x: area.x + left,
            y: area.y + top,
            w: (area.w - left - right).max(0.0),
            h: (area.h - top - bottom).max(0.0),
        };
        match &self.kind {
            Kind::Scroll { is_across } => self.arrange_scroll(room, font, inner, clip, *is_across),
            Kind::List { count, row, make } => {
                let (count, row, make) = (*count, *row, make.clone());
                let first = (((clip.y - area.y) / row).floor().max(0.0) as usize).min(count);
                let last = (((clip.bottom() - area.y) / row).ceil().max(0.0) as usize).min(count);
                self.children = (first..last).map(|k| make(k)).collect();
                for (k, c) in (first..last).zip(&mut self.children) {
                    let own = Rect { x: area.x, y: area.y + k as f64 * row, w: area.w, h: row };
                    c.arrange(room, font, own, clip);
                }
            }
            _ => {
                if self.style.is_row && self.style.wraps {
                    self.arrange_wrapped(room, font, inner, clip);
                } else if self.style.is_row {
                    self.arrange_row(room, font, inner, clip);
                } else {
                    self.arrange_column(room, font, inner, clip);
                }
                self.arrange_placed(room, font, area, clip);
            }
        }
    }

    fn arrange_scroll(&mut self, room: &mut Room, font: Font, inner: Rect, clip: Rect, is_across: bool) {
        let child = &mut self.children[0];
        let (w, h) = child.measure(room.fonts, font, if is_across { f64::INFINITY } else { inner.w });
        let (long, seen) = if is_across { (w, inner.w) } else { (h, inner.h) };
        let own = room.scrolled.entry(self.id.unwrap_or(0)).or_default();
        own.most = (long - seen).max(0.0);
        if let Some((from, to, turn)) = self.reveal.filter(|r| own.turn != Some(r.2)) {
            own.turn = Some(turn);
            own.at = own.at.max(to - seen).min(from);
        }
        own.at = own.at.clamp(0.0, own.most);
        let at = own.at.round();
        let area = if is_across {
            Rect { x: inner.x - at, w: w.max(inner.w), ..inner }
        } else {
            Rect { y: inner.y - at, h: h.max(inner.h), ..inner }
        };
        child.arrange(room, font, area, clip.within(inner));
    }

    fn arrange_row(&mut self, room: &mut Room, font: Font, inner: Rect, clip: Rect) {
        let widths = self.widths(room.fonts, font, inner.w);
        let s = self.style;
        let used = widths.iter().sum::<f64>() + widths.len().saturating_sub(1) as f64 * s.gap;
        let (mut x, gap) = along(s.along, inner.w - used, widths.len(), s.gap);
        x += inner.x;
        for (c, w) in self.children.iter_mut().filter(|c| c.style.place.is_none()).zip(widths) {
            let h = match c.style.height {
                Some(h) => h,
                None if s.across == Across::Stretch => inner.h,
                None => c.measure(room.fonts, font, w).1.min(inner.h),
            };
            let y = inner.y + across(s.across, inner.h - h);
            c.arrange(room, font, Rect { x, y, w, h }, clip);
            x += w + gap;
        }
    }

    fn arrange_wrapped(&mut self, room: &mut Room, font: Font, inner: Rect, clip: Rect) {
        let rows = self.wrapped(room.fonts, font, inner.w);
        let s = self.style;
        let mut children = self.children.iter_mut().filter(|c| c.style.place.is_none());
        let mut y = inner.y;
        for (sizes, w, h) in rows {
            let (start, gap) = along(s.along, inner.w - w, sizes.len(), s.gap);
            let mut x = inner.x + start;
            for (w, own) in sizes {
                if let Some(c) = children.next() {
                    let area = Rect { x, y: y + across(s.across, h - own), w: w.min(inner.w), h: own };
                    c.arrange(room, font, area, clip);
                }
                x += w + gap;
            }
            y += h + s.gap_across;
        }
    }

    fn arrange_column(&mut self, room: &mut Room, font: Font, inner: Rect, clip: Rect) {
        let s = self.style;
        let width = |c: &Node<M>| {
            let own = c.style.width.or_else(|| c.style.most.0.map(|most| most.min(inner.w)));
            match own {
                Some(w) => w,
                None if s.across == Across::Stretch => inner.w,
                None => c.measure(room.fonts, font, inner.w).0,
            }
        };
        let flow: Vec<&Node<M>> = self.flow().collect();
        let widths: Vec<f64> = flow.iter().map(|c| width(c)).collect();
        let want = |(c, w): (&&Node<M>, &f64)| match c.style.height {
            Some(h) => h,
            None if c.style.grow > 0.0 && !matches!(c.kind, Kind::Scroll { .. }) => c.style.least.1,
            None => c.measure(room.fonts, font, *w).1,
        };
        let mut heights: Vec<f64> = flow.iter().zip(&widths).map(want).collect();
        let grows: Vec<f64> = flow.iter().map(|c| c.style.grow).collect();
        let shrinks: Vec<bool> = flow.iter().map(|c| c.is_stretchable()).collect();
        let gaps = heights.len().saturating_sub(1) as f64 * s.gap;
        share(inner.h - gaps, &mut heights, &grows, &shrinks);
        let used = heights.iter().sum::<f64>() + gaps;
        let (start, gap) = along(s.along, inner.h - used, heights.len(), s.gap);
        let mut y = inner.y + start;
        let children = self.children.iter_mut().filter(|c| c.style.place.is_none());
        for ((c, w), h) in children.zip(widths).zip(heights) {
            let x = inner.x + across(s.across, inner.w - w);
            c.arrange(room, font, Rect { x, y, w, h }, clip);
            y += h + gap;
        }
    }

    fn arrange_placed(&mut self, room: &mut Room, font: Font, area: Rect, clip: Rect) {
        for c in self.children.iter_mut() {
            let Some(place) = c.style.place else {
                continue;
            };
            let window = room.window;
            let own = match place {
                Place::Inset([left, top, right, bottom]) => {
                    let between = |a: Option<f64>, b: Option<f64>, whole: f64| a.zip(b).map(|(a, b)| whole - a - b);
                    let w = between(left, right, area.w);
                    let w = w.unwrap_or_else(|| c.fitted(room.fonts, font, area.w).0);
                    let h = between(top, bottom, area.h).unwrap_or_else(|| c.measure(room.fonts, font, w).1);
                    let x = left.or(right.map(|r| area.w - r - w)).unwrap_or(0.0);
                    let y = top.or(bottom.map(|b| area.h - b - h)).unwrap_or(0.0);
                    Rect { x: area.x + x, y: area.y + y, w, h }
                }
                Place::Sticky => {
                    let h = c.measure(room.fonts, font, area.w).1;
                    let y = clip.y.max(area.y).min((area.bottom() - h).max(area.y));
                    Rect { x: area.x, y, w: area.w, h }
                }
                Place::Middle(down) => {
                    let (w, h) = c.fitted(room.fonts, font, area.w - 32.0);
                    let h = h.min(area.h - 32.0);
                    let y = down.map_or((area.h - h) / 2.0, |down| down.min(area.h - h - 16.0).max(16.0));
                    Rect { x: area.x + ((area.w - w) / 2.0).round(), y: area.y + y.round(), w, h }
                }
                Place::Under => {
                    let (w, h) = c.fitted(room.fonts, font, window.w - 2.0 * EDGE);
                    beside(area, Side::Below, (w, h.min(window.h - 2.0 * EDGE)), window)
                }
                Place::Near(by, side) => {
                    let (w, h) = c.fitted(room.fonts, font, window.w - 2.0 * EDGE);
                    beside(by, side, (w, h.min(window.h - 2.0 * EDGE)), window)
                }
                Place::At(x, y) => {
                    let (w, h) = c.fitted(room.fonts, font, window.w - 2.0 * EDGE);
                    let h = h.min(window.h - 2.0 * EDGE);
                    let x = if x + w > window.right() - EDGE { (x - w).max(EDGE) } else { x };
                    let y = y.min(window.bottom() - EDGE - h).max(EDGE);
                    Rect { x, y, w, h }
                }
            };
            // What floats isn't cut off by what it hangs from.
            let clip = if place.floats() { window } else { clip };
            c.arrange(room, font, own, clip);
        }
    }
}

fn along(along: Along, left: f64, count: usize, gap: f64) -> (f64, f64) {
    let left = left.max(0.0);
    match along {
        Along::Start => (0.0, gap),
        Along::Center => (left / 2.0, gap),
        Along::End => (left, gap),
        Along::Between if count > 1 => (0.0, gap + left / (count - 1) as f64),
        Along::Between => (0.0, gap),
    }
}

fn across(across: Across, left: f64) -> f64 {
    match across {
        Across::Start | Across::Stretch => 0.0,
        Across::Center => (left / 2.0).round(),
        Across::End => left,
    }
}

fn beside(by: Rect, side: Side, (w, h): (f64, f64), window: Rect) -> Rect {
    let fit = |v: f64, size: f64, low: f64, high: f64| v.min(high - EDGE - size).max(low + EDGE);
    let (x, y) = match side {
        Side::Below => {
            let is_low = by.bottom() + 4.0 + h > window.bottom() - EDGE && by.y - 4.0 - h >= window.y;
            (by.x, if is_low { by.y - 4.0 - h } else { by.bottom() + 4.0 })
        }
        Side::Right => {
            let is_far = by.right() + w > window.right() - EDGE && by.x - w >= window.x;
            (if is_far { by.x - w } else { by.right() }, by.y)
        }
    };
    Rect { x: fit(x, w, window.x, window.right()), y: fit(y, h, window.y, window.bottom()), w, h }
}
