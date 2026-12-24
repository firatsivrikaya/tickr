//! Marks brought to the display's pixels: rectangles filled with one colour, a shade, coverage or a picture.

use crate::fonts::{Fonts, Letter, baseline_drop};
use crate::raster::{Bounds, Cover, Piece, Place, Point, Raster};
use cosmic_text::Command;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;
use std::sync::OnceLock;
use tickr_base::color::Color;
use tickr_marks::{Align, Canvas, Letters, Line, Mark, Paint, Shape, Verb};

/// What a quad's pixels take their colour from.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Ink {
    Flat(Color),
    /// By its place among the layer's shades.
    Shade(u32),
    /// Its own colours, from here on, this strong.
    Picture(usize, u8),
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Quad {
    pub area: Bounds,
    pub ink: Ink,
    pub cover: Cover,
    /// How far apart the rows of its coverage or colours are, and where in them its corner is.
    pub stride: usize,
    pub hash: u64,
}

/// From one colour at a height to another, in pixels of the display.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Shade {
    pub from: (f32, Color),
    pub to: (f32, Color),
}

/// A soft shadow under a box.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Shadow {
    pub color: Color,
    pub area: [f32; 4],
    pub blur: f32,
}

/// A picture ready to be drawn: its pixels, their colours times their strength.
#[derive(Clone, Debug, Default)]
pub struct Picture {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u32>,
}

/// Pictures by the text that names them.
pub type Pictures = HashMap<String, Arc<Picture>>;

/// Marks as pixels, kept until they change.
#[derive(Default)]
pub struct Layer {
    /// Worked out side by side, each over the one before it.
    pub(crate) parts: Vec<Part>,
}

#[derive(Default)]
pub(crate) struct Part {
    pub quads: Vec<Quad>,
    pub masks: Vec<u8>,
    pub colors: Vec<u32>,
    pub shades: Vec<Shade>,
    pub tiles: Tiles,
    pieces: Vec<Piece>,
    raster: Raster,
}

pub(crate) const TILE: usize = 64;

/// Which quads are in each tile of the display, and what they come to.
#[derive(Default)]
pub(crate) struct Tiles {
    /// The first tile across and down, and how many there are.
    left: usize,
    top: usize,
    columns: usize,
    rows: usize,
    /// For each tile, where its quads are in `order`.
    starts: Vec<u32>,
    order: Vec<u32>,
    /// What each tile shows, and the least area that holds all of it, which may go beyond the tile.
    held: Vec<(u64, Bounds)>,
}

impl Tiles {
    fn sort(&mut self, quads: &[Quad], bounds: Bounds) {
        let tile = |v: i32| v.max(0) as usize / TILE;
        let end = |v: i32| (v.max(0) as usize).div_ceil(TILE);
        (self.left, self.top) = (tile(bounds.left), tile(bounds.top));
        self.columns = end(bounds.right).saturating_sub(self.left);
        self.rows = end(bounds.bottom).saturating_sub(self.top);
        let (left, top, columns) = (self.left, self.top, self.columns);
        let each = |put: &mut dyn FnMut(usize, usize)| {
            for (k, q) in quads.iter().enumerate() {
                for row in tile(q.area.top)..end(q.area.bottom) {
                    let first = (row - top) * columns;
                    for column in tile(q.area.left)..end(q.area.right) {
                        put(first + column - left, k);
                    }
                }
            }
        };
        let count = self.columns * self.rows;
        self.starts.clear();
        self.starts.resize(count + 1, 0);
        each(&mut |tile, _| self.starts[tile] += 1);
        let mut sum = 0;
        for start in &mut self.starts {
            sum += std::mem::replace(start, sum);
        }
        self.order.clear();
        self.order.resize(sum as usize, 0);
        self.held.clear();
        self.held.resize(count, (0, Bounds::default()));
        // Each start moves to the next as its tile fills, so they are all one tile on in the end.
        each(&mut |tile, k| {
            let (hash, area) = &mut self.held[tile];
            *hash = mix(*hash, quads[k].hash);
            *area = area.with(quads[k].area);
            self.order[self.starts[tile] as usize] = k as u32;
            self.starts[tile] += 1;
        });
        self.starts.rotate_right(1);
        if let Some(first) = self.starts.first_mut() {
            *first = 0;
        }
    }

    fn index(&self, column: usize, row: usize) -> Option<usize> {
        let (column, row) = (column.checked_sub(self.left)?, row.checked_sub(self.top)?);
        (column < self.columns && row < self.rows).then_some(row * self.columns + column)
    }

    /// The quads in a tile, from the lowest up.
    pub fn quads(&self, column: usize, row: usize) -> &[u32] {
        self.index(column, row).map_or(&[], |k| &self.order[self.starts[k] as usize..self.starts[k + 1] as usize])
    }

    /// A hash of what is in a tile and the area that holds it. None where there is nothing.
    pub fn held(&self, column: usize, row: usize) -> Option<(u64, Bounds)> {
        self.index(column, row).map(|k| self.held[k]).filter(|(_, area)| !area.is_empty())
    }
}

/// Mixes what lies over something into its hash.
fn mix(under: u64, over: u64) -> u64 {
    let mut mix = Mix(under);
    mix.add(over);
    mix.0
}

/// How many corners of paths, and letters, are worth a thread of their own.
const ENOUGH: usize = 1500;

/// How many threads painting may take. Asking the system reads files each time, which takes longer than a small picture.
pub(crate) fn most_threads() -> usize {
    static COUNT: OnceLock<usize> = OnceLock::new();
    *COUNT.get_or_init(|| std::thread::available_parallelism().map_or(1, |n| n.get() / 2).clamp(1, 8))
}

fn hash_of(value: impl Hash) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}

/// Mixes numbers into a hash. Far quicker than the usual one, which paths of thousands of points need.
#[derive(Clone, Copy)]
struct Mix(u64);

impl Mix {
    fn add(&mut self, v: u64) {
        self.0 = (self.0.rotate_left(5) ^ v).wrapping_mul(0x517c_c1b7_2722_0a95);
    }

    fn number(&mut self, v: f64) {
        self.add(v.to_bits());
    }

    fn verb(&mut self, v: &Verb) {
        let (kind, numbers): (u64, &[f64]) = match v {
            Verb::Move(x, y) => (1, &[*x, *y]),
            Verb::Line(x, y) => (2, &[*x, *y]),
            Verb::Quad(a, b, x, y) => (3, &[*a, *b, *x, *y]),
            Verb::Close => (4, &[]),
            Verb::Arc { x, y, rx, ry, from, to, is_back } => (5 + u64::from(*is_back), &[*x, *y, *rx, *ry, *from, *to]),
            Verb::Rect(x, y, w, h) => (7, &[*x, *y, *w, *h]),
            Verb::Round(x, y, w, h, r) => (8, &[*x, *y, *w, *h, *r]),
        };
        self.add(kind);
        numbers.iter().for_each(|n| self.number(*n));
    }
}

/// Where a layer goes: the display's pixels it is shown in, its own nought among them, and how many go in one of its.
#[derive(Clone, Copy, Debug)]
pub struct Spot {
    pub bounds: Bounds,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
}

impl Layer {
    /// Holds what is on a canvas from here on.
    pub fn set(&mut self, canvas: &Canvas, spot: Spot, fonts: &Fonts, pictures: &Pictures) {
        let size = |m: &Mark| match &m.shape {
            Shape::Fill { verbs, .. } | Shape::Stroke { verbs, .. } => verbs.len() + 4,
            Shape::Text { text, .. } => text.len() * 2,
            _ => 1,
        };
        let whole: usize = canvas.marks.iter().map(size).sum();
        let threads = most_threads();
        let count = (whole / ENOUGH).clamp(1, threads);
        self.parts.resize_with(count, Part::default);
        // Cut where each part has as much to do as another.
        let (mut cuts, mut sum) = (vec![0], 0);
        for (k, m) in canvas.marks.iter().enumerate() {
            if sum >= whole * cuts.len() / count && cuts.len() < count {
                cuts.push(k);
            }
            sum += size(m);
        }
        cuts.resize(count + 1, canvas.marks.len());
        cuts[count] = canvas.marks.len();
        std::thread::scope(|s| {
            let mut parts = self.parts.iter_mut().zip(cuts.windows(2));
            let own = parts.next();
            for (part, cut) in parts {
                let marks = &canvas.marks[cut[0]..cut[1]];
                s.spawn(move || part.set(marks, canvas, spot, fonts, pictures));
            }
            if let Some((part, cut)) = own {
                part.set(&canvas.marks[cut[0]..cut[1]], canvas, spot, fonts, pictures);
            }
        });
    }

    /// How many pieces it is made of, and how much room their coverage takes.
    pub fn count(&self) -> usize {
        self.parts.iter().map(|p| p.quads.len()).sum()
    }

    pub fn weight(&self) -> usize {
        self.parts.iter().map(|p| p.masks.len()).sum()
    }
}

impl Part {
    fn set(&mut self, marks: &[Mark], canvas: &Canvas, spot: Spot, fonts: &Fonts, pictures: &Pictures) {
        self.quads.clear();
        self.masks.clear();
        self.colors.clear();
        self.shades.clear();
        let place = Place { x: spot.x / spot.scale, y: spot.y / spot.scale, scale: spot.scale };
        let mut clips: Vec<(Bounds, Option<ClipMask>)> = Vec::with_capacity(canvas.clips.len());
        for clip in &canvas.clips {
            let own = clip.bounds.map_or(spot.bounds, |b| box_bounds(place, b).within(spot.bounds));
            let mask = clip.path.clone().map(|verbs| self.clip_mask(&canvas.verbs[verbs], place, own));
            clips.push((mask.as_ref().map_or(own, |m| m.bounds), mask));
        }
        for mark in marks {
            let (bounds, mask) = &clips[mark.clip];
            if bounds.is_empty() {
                continue;
            }
            match &mark.shape {
                Shape::Rect { x, y, w, h, paint } => {
                    let ink = self.ink(paint, place);
                    let (a, b) = (place.at(*x, *y), place.at(x + w, y + h));
                    self.rect([a.0.min(b.0), a.1.min(b.1), a.0.max(b.0), a.1.max(b.1)], ink, *bounds);
                }
                Shape::Fill { verbs, paint } => {
                    let ink = self.ink(paint, place);
                    self.fill(&canvas.verbs[verbs.clone()], ink, place, *bounds, mask.as_ref());
                }
                Shape::Stroke { verbs, line } => {
                    self.stroke(&canvas.verbs[verbs.clone()], line, place, *bounds);
                }
                Shape::Text { text, letters } => {
                    self.text(&canvas.text[text.clone()], letters, place, *bounds, fonts);
                }
                Shape::Picture { source, x, y, w, h, alpha } => {
                    if let Some(own) = pictures.get(&canvas.text[source.clone()]) {
                        self.picture(own, place, [*x, *y, *w, *h], *alpha, *bounds);
                    }
                }
                Shape::Shadow { area: [x, y, w, h], blur, color } => {
                    let (a, b) = (place.at(*x, *y), place.at(x + w, y + h));
                    let blur = (blur * place.scale) as f32;
                    self.shadow(Shadow { color: *color, area: [a.0, a.1, b.0, b.1], blur }, *bounds);
                }
            }
        }
        self.tiles.sort(&self.quads, spot.bounds);
    }

    fn ink(&mut self, paint: &Paint, place: Place) -> Ink {
        match paint {
            Paint::Color(color) => Ink::Flat(*color),
            Paint::Shade { from, to } => {
                let at = |(y, color): (f64, Color)| (place.at(0.0, y).1, color);
                self.shades.push(Shade { from: at(*from), to: at(*to) });
                Ink::Shade(self.shades.len() as u32 - 1)
            }
        }
    }

    fn ink_hash(&self, ink: Ink) -> u64 {
        match ink {
            Ink::Flat(color) => u64::from(color.0),
            Ink::Shade(k) => {
                let Shade { from, to } = self.shades[k as usize];
                hash_of((from.0.to_bits(), from.1, to.0.to_bits(), to.1))
            }
            Ink::Picture(..) => 0,
        }
    }

    fn push(&mut self, area: Bounds, ink: Ink, cover: Cover, stride: usize, what: u64) {
        if area.is_empty() || matches!(ink, Ink::Flat(color) if color.alpha() == 0) {
            return;
        }
        let mut mix = Mix(what);
        mix.add((area.left as u32 as u64) << 32 | area.top as u32 as u64);
        mix.add((area.right as u32 as u64) << 32 | area.bottom as u32 as u64);
        if let Cover::Even(cover) = cover {
            mix.add(u64::from(cover));
        }
        self.quads.push(Quad { area, ink, cover, stride, hash: mix.0 });
    }

    /// A rectangle between pixels covers those at its sides in part.
    fn rect(&mut self, [x0, y0, x1, y1]: [f32; 4], ink: Ink, bounds: Bounds) {
        let clip = |v: f32, low: i32, high: i32| v.clamp(low as f32, high as f32);
        let (x0, x1) = (clip(x0, bounds.left, bounds.right), clip(x1, bounds.left, bounds.right));
        let (y0, y1) = (clip(y0, bounds.top, bounds.bottom), clip(y1, bounds.top, bounds.bottom));
        if x1 <= x0 || y1 <= y0 || !(x1 - x0).is_finite() || !(y1 - y0).is_finite() {
            return;
        }
        let what = self.ink_hash(ink);
        let (columns, rows) = (parts(x0, x1), parts(y0, y1));
        for (top, bottom, tall) in rows.into_iter().flatten() {
            for (left, right, wide) in columns.into_iter().flatten() {
                let cover = Cover::Even((wide * tall * 255.0 + 0.5) as u8);
                self.push(Bounds { left, top, right, bottom }, ink, cover, 0, what);
            }
        }
    }

    fn fill(&mut self, verbs: &[Verb], ink: Ink, place: Place, bounds: Bounds, mask: Option<&ClipMask>) {
        // One plain rectangle needs no edges worked out.
        if let ([Verb::Rect(x, y, w, h)], None) = (verbs, mask) {
            let (a, b) = (place.at(*x, *y), place.at(x + w, y + h));
            self.rect([a.0.min(b.0), a.1.min(b.1), a.0.max(b.0), a.1.max(b.1)], ink, bounds);
            return;
        }
        let own = path_bounds(verbs, place, 0.0).within(bounds);
        let mut pieces = std::mem::take(&mut self.pieces);
        pieces.clear();
        self.raster.fill(verbs, place, own, &mut self.masks, &mut pieces);
        if let Some(mask) = mask {
            pieces = pieces.into_iter().map(|p| self.masked(p, mask)).collect();
        }
        let mut mix = Mix(self.ink_hash(ink));
        verbs.iter().for_each(|v| mix.verb(v));
        mix.number(place.x);
        mix.number(place.y);
        self.push_pieces(&pieces, ink, mix.0);
        self.pieces = pieces;
    }

    fn push_pieces(&mut self, pieces: &[Piece], ink: Ink, what: u64) {
        for p in pieces {
            let area = Bounds { left: p.x, top: p.y, right: p.x + p.w, bottom: p.y + p.h };
            self.push(area, ink, p.cover, p.w as usize, what);
        }
    }

    /// The part of a piece that is within a path.
    fn masked(&mut self, p: Piece, mask: &ClipMask) -> Piece {
        let start = self.masks.len();
        for row in 0..p.h {
            for column in 0..p.w {
                let own = match p.cover {
                    Cover::Even(cover) => cover,
                    Cover::Mask(at) => self.masks[at + (row * p.w + column) as usize],
                };
                let within = mask.at(p.x + column, p.y + row);
                self.masks.push((u16::from(own) * u16::from(within) / 255) as u8);
            }
        }
        Piece { cover: Cover::Mask(start), ..p }
    }

    fn clip_mask(&mut self, verbs: &[Verb], place: Place, bounds: Bounds) -> ClipMask {
        let bounds = path_bounds(verbs, place, 0.0).within(bounds);
        let width = (bounds.right - bounds.left).max(0) as usize;
        let mut cover = vec![0; width * (bounds.bottom - bounds.top).max(0) as usize];
        let (mut masks, mut pieces) = (Vec::new(), Vec::new());
        self.raster.fill(verbs, place, bounds, &mut masks, &mut pieces);
        for p in &pieces {
            for row in 0..p.h as usize {
                let at = ((p.y - bounds.top) as usize + row) * width + (p.x - bounds.left) as usize;
                let own = &mut cover[at..at + p.w as usize];
                match p.cover {
                    Cover::Even(v) => own.fill(v),
                    Cover::Mask(start) => {
                        let from = start + row * p.w as usize;
                        own.copy_from_slice(&masks[from..from + p.w as usize]);
                    }
                }
            }
        }
        ClipMask { bounds, width, cover }
    }

    fn stroke(&mut self, verbs: &[Verb], line: &Line, place: Place, bounds: Bounds) {
        let ink = Ink::Flat(line.color);
        if self.straight(verbs, line, place, bounds) {
            return;
        }
        let own = path_bounds(verbs, place, line.width * place.scale).within(bounds);
        let mut pieces = std::mem::take(&mut self.pieces);
        pieces.clear();
        self.raster.stroke(verbs, line, place, own, &mut self.masks, &mut pieces);
        let mut mix = Mix(u64::from(line.color.0));
        verbs.iter().for_each(|v| mix.verb(v));
        for n in [line.width, line.dash[0], line.dash[1], line.cap as u8 as f64, place.x, place.y] {
            mix.number(n);
        }
        self.push_pieces(&pieces, ink, mix.0);
        self.pieces = pieces;
    }

    /// Draws lines that go straight across or down as rectangles, which is most of a chart's grid and levels. False when
    /// they aren't, or when they may cross and would show through one another.
    fn straight(&mut self, verbs: &[Verb], line: &Line, place: Place, bounds: Bounds) -> bool {
        if line.cap != tickr_marks::Cap::Butt {
            return false;
        }
        let (pairs, []) = verbs.as_chunks::<2>() else {
            return false;
        };
        let (mut across, mut down) = (0, 0);
        for pair in pairs {
            let [Verb::Move(x0, y0), Verb::Line(x1, y1)] = pair else {
                return false;
            };
            across += usize::from(y0 == y1);
            down += usize::from(x0 == x1 && y0 != y1);
        }
        let is_alike = across == pairs.len() || down == pairs.len();
        if across + down != pairs.len() || !(is_alike || line.color.alpha() == 255) {
            return false;
        }
        let half = (line.width * place.scale / 2.0) as f32;
        let ink = Ink::Flat(line.color);
        let [on, off] = line.dash.map(|d| (d * place.scale) as f32);
        for pair in pairs {
            let [Verb::Move(x0, y0), Verb::Line(x1, y1)] = *pair else {
                continue;
            };
            let (a, b) = (place.at(x0, y0), place.at(x1, y1));
            let is_across = y0 == y1;
            let (from, to) = if is_across { (a.0, b.0) } else { (a.1, b.1) };
            let (low, high) = if is_across { (bounds.left, bounds.right) } else { (bounds.top, bounds.bottom) };
            let mut part = |from: f32, to: f32| {
                let (from, to) = (from.min(to), from.max(to));
                let own =
                    if is_across { [from, a.1 - half, to, a.1 + half] } else { [a.0 - half, from, a.0 + half, to] };
                self.rect(own, ink, bounds);
            };
            if on + off <= 0.0 {
                part(from, to);
                continue;
            }
            let (way, period) = (if to < from { -1.0 } else { 1.0 }, on + off);
            let length = (to - from).abs();
            let hidden = if way > 0.0 { low as f32 - from } else { from - high as f32 };
            let mut at = (hidden.max(0.0) / period).floor() * period;
            while at < length {
                let start = from + way * at;
                if (way > 0.0 && start > high as f32) || (way < 0.0 && start < low as f32) {
                    break;
                }
                part(start, from + way * (at + on).min(length));
                at += period;
            }
        }
        true
    }

    fn text(&mut self, text: &str, l: &Letters, place: Place, bounds: Bounds, fonts: &Fonts) {
        let line = fonts.line(text, l.font);
        let width = line.width(l.font.size);
        let back = match l.align {
            Align::Left => 0.0,
            Align::Center => width / 2.0,
            Align::Right => width,
        };
        let drop = baseline_drop(l.baseline, l.font.size);
        let size = (l.font.size * place.scale) as f32;
        let (sin, cos) = l.angle.sin_cos();
        let start = place.at(l.x - back * cos - drop * sin, l.y - back * sin + drop * cos);
        let ink = Ink::Flat(l.color);
        if l.angle == 0.0 && l.outline.is_none() {
            let reach = size * 2.0;
            let is_seen = start.1 + reach > bounds.top as f32
                && start.1 - reach < bounds.bottom as f32
                && start.0 < bounds.right as f32 + reach
                && start.0 + (width * place.scale) as f32 + reach > bounds.left as f32;
            if is_seen {
                let what =
                    hash_of((text, l.color, l.font.size.to_bits(), l.font.weight, l.font.face, start.0.to_bits()));
                fonts.letters(&line, size, start.0, start.1, |x, y, letter| {
                    self.letter(letter, (x, y), l.color, bounds, what);
                });
            }
            return;
        }
        let (sin, cos) = (sin as f32, cos as f32);
        let mut outlines: Vec<Verb> = Vec::new();
        fonts.outlines(&line, size, |x, y, outline| {
            let turn = |px: f32, py: f32| {
                let (px, py) = (px + x, y - py);
                (f64::from(start.0 + px * cos - py * sin), f64::from(start.1 + px * sin + py * cos))
            };
            add_outline(outline, turn, &mut outlines);
        });
        let whole = Place { x: 0.0, y: 0.0, scale: 1.0 };
        if let Some(width) = l.outline {
            let color = l.color;
            let width = width * place.scale;
            let line = Line { color, width, dash: [0.0; 2], cap: tickr_marks::Cap::Butt, round_joins: true };
            self.stroke(&outlines, &line, whole, bounds);
        } else {
            self.fill(&outlines, ink, whole, bounds, None);
        }
    }

    fn letter(&mut self, letter: &Letter, (x, y): (i32, i32), color: Color, bounds: Bounds, what: u64) {
        let all = Bounds { left: x, top: y, right: x + letter.width as i32, bottom: y + letter.height as i32 };
        let area = all.within(bounds);
        if area.is_empty() {
            return;
        }
        let from = (area.top - y) as usize * letter.width + (area.left - x) as usize;
        if letter.colors.is_empty() {
            let start = self.masks.len();
            self.masks.extend_from_slice(&letter.coverage);
            self.push(area, Ink::Flat(color), Cover::Mask(start + from), letter.width, what);
        } else {
            let start = self.colors.len();
            self.colors.extend_from_slice(&letter.colors);
            self.push(area, Ink::Picture(start + from, color.alpha()), Cover::Even(255), letter.width, what);
        }
    }

    /// Draws a picture at another size, each pixel the mean of those it stands for.
    fn picture(&mut self, own: &Picture, place: Place, [x, y, w, h]: [f64; 4], alpha: f64, bounds: Bounds) {
        let (a, b) = (place.at(x, y), place.at(x + w, y + h));
        let edge = |v: f32| v.round() as i32;
        let all = Bounds { left: edge(a.0), top: edge(a.1), right: edge(b.0), bottom: edge(b.1) };
        let area = all.within(bounds);
        if area.is_empty() || own.width == 0 || own.height == 0 {
            return;
        }
        let start = self.colors.len();
        let (wide, tall) = ((all.right - all.left) as f64, (all.bottom - all.top) as f64);
        let share = (own.width as f64 / wide, own.height as f64 / tall);
        for py in area.top..area.bottom {
            for px in area.left..area.right {
                let (u, v) = (f64::from(px - all.left) * share.0, f64::from(py - all.top) * share.1);
                self.colors.push(own.mean([u, v, u + share.0, v + share.1]));
            }
        }
        let what = hash_of((own.width, own.height, own.pixels.first(), own.pixels.len(), alpha.to_bits()));
        let ink = Ink::Picture(start, (alpha * 255.0) as u8);
        self.push(area, ink, Cover::Even(255), (area.right - area.left) as usize, what);
    }

    fn shadow(&mut self, s: Shadow, bounds: Bounds) {
        let reach = s.blur * 1.5;
        let [x0, y0, x1, y1] = s.area;
        let area = Bounds {
            left: (x0 - reach).floor() as i32,
            top: (y0 - reach).floor() as i32,
            right: (x1 + reach).ceil() as i32,
            bottom: (y1 + reach).ceil() as i32,
        };
        let area = area.within(bounds);
        if area.is_empty() {
            return;
        }
        // A box blurred evenly is the product of how far each side has faded.
        let fade = |v: f32, low: f32, high: f32| {
            let part = |d: f32| {
                let t = (d / s.blur + 0.5).clamp(0.0, 1.0);
                t * t * (3.0 - 2.0 * t)
            };
            part(v - low) * part(high - v)
        };
        let columns: Vec<f32> = (area.left..area.right).map(|x| fade(x as f32 + 0.5, x0, x1)).collect();
        let start = self.masks.len();
        for y in area.top..area.bottom {
            let row = fade(y as f32 + 0.5, y0, y1) * 255.0;
            self.masks.extend(columns.iter().map(|c| (c * row + 0.5) as u8));
        }
        let what = hash_of((s.color, s.blur.to_bits(), s.area.map(f32::to_bits)));
        self.push(area, Ink::Flat(s.color), Cover::Mask(start), columns.len(), what);
    }
}

/// What a path covers, for cutting others to it.
struct ClipMask {
    bounds: Bounds,
    width: usize,
    cover: Vec<u8>,
}

impl ClipMask {
    fn at(&self, x: i32, y: i32) -> u8 {
        let Bounds { left, top, right, bottom } = self.bounds;
        if x < left || x >= right || y < top || y >= bottom {
            return 0;
        }
        self.cover[(y - top) as usize * self.width + (x - left) as usize]
    }
}

impl Picture {
    /// The mean colour between two corners.
    fn mean(&self, [u0, v0, u1, v1]: [f64; 4]) -> u32 {
        let first = |v: f64, most: usize| (v as usize).min(most - 1);
        let columns = first(u0, self.width)..(u1.ceil() as usize).clamp(first(u0, self.width) + 1, self.width);
        let rows = first(v0, self.height)..(v1.ceil() as usize).clamp(first(v0, self.height) + 1, self.height);
        let count = (columns.len() * rows.len()) as u32;
        let mut sums = [0_u32; 4];
        for row in rows {
            for pixel in &self.pixels[row * self.width + columns.start..row * self.width + columns.end] {
                sums.iter_mut().zip(pixel.to_be_bytes()).for_each(|(sum, part)| *sum += u32::from(part));
            }
        }
        u32::from_be_bytes(sums.map(|sum| (sum / count) as u8))
    }
}

/// Cuts a stretch at whole pixels: its first pixel if only part of it is covered, all between, and its last.
fn parts(a: f32, b: f32) -> [Option<(i32, i32, f32)>; 3] {
    let near = |v: f32| if (v - v.round()).abs() < 1e-3 { v.round() } else { v };
    let (a, b) = (near(a), near(b));
    let (first, last) = (a.floor(), b.ceil());
    if last - first <= 1.0 {
        return [Some((first as i32, first as i32 + 1, b - a)), None, None];
    }
    let (from, to) = (a.ceil(), b.floor());
    [
        (from > a).then_some((first as i32, from as i32, from - a)),
        (to > from).then_some((from as i32, to as i32, 1.0)),
        (b > to).then_some((to as i32, last as i32, b - to)),
    ]
}

fn box_bounds(place: Place, [left, top, right, bottom]: [f64; 4]) -> Bounds {
    let (a, b) = (place.at(left, top), place.at(right, bottom));
    let edge = |v: f32| v.clamp(-1e6, 1e6).round() as i32;
    Bounds { left: edge(a.0), top: edge(a.1), right: edge(b.0), bottom: edge(b.1) }
}

/// All a path may cover, with room for a line of some width around it.
fn path_bounds(verbs: &[Verb], place: Place, room: f64) -> Bounds {
    let (mut low, mut high) = ((f64::INFINITY, f64::INFINITY), (f64::NEG_INFINITY, f64::NEG_INFINITY));
    let mut take = |x: f64, y: f64| {
        low = (low.0.min(x), low.1.min(y));
        high = (high.0.max(x), high.1.max(y));
    };
    for v in verbs {
        match *v {
            Verb::Move(x, y) | Verb::Line(x, y) => take(x, y),
            Verb::Quad(a, b, x, y) => {
                take(a, b);
                take(x, y);
            }
            Verb::Close => {}
            Verb::Arc { x, y, rx, ry, .. } => {
                take(x - rx, y - ry);
                take(x + rx, y + ry);
            }
            Verb::Rect(x, y, w, h) | Verb::Round(x, y, w, h, _) => {
                take(x, y);
                take(x + w, y + h);
            }
        }
    }
    if low.0 > high.0 {
        return Bounds { left: 0, top: 0, right: 0, bottom: 0 };
    }
    // Sharp corners reach past half the line's width.
    let room = room as f32 * 2.0 + 1.0;
    let (a, b) = (place.at(low.0, low.1), place.at(high.0, high.1));
    let edge = |v: f32| v.clamp(-1e6, 1e6) as i32;
    Bounds {
        left: edge((a.0 - room).floor()),
        top: edge((a.1 - room).floor()),
        right: edge((b.0 + room).ceil()),
        bottom: edge((b.1 + room).ceil()),
    }
}

fn add_outline(outline: &[Command], at: impl Fn(f32, f32) -> (f64, f64), verbs: &mut Vec<Verb>) {
    let mut last: Point = (0.0, 0.0);
    for c in outline {
        match c {
            Command::MoveTo(p) => {
                let (x, y) = at(p.x, p.y);
                verbs.push(Verb::Move(x, y));
                last = (p.x, p.y);
            }
            Command::LineTo(p) => {
                let (x, y) = at(p.x, p.y);
                verbs.push(Verb::Line(x, y));
                last = (p.x, p.y);
            }
            Command::QuadTo(c, p) => {
                let ((a, b), (x, y)) = (at(c.x, c.y), at(p.x, p.y));
                verbs.push(Verb::Quad(a, b, x, y));
                last = (p.x, p.y);
            }
            Command::CurveTo(c1, c2, p) => {
                for k in 1..=8 {
                    let t = k as f32 / 8.0;
                    let u = 1.0 - t;
                    let mix = |a: f32, b: f32, c: f32, d: f32| {
                        u * u * u * a + 3.0 * u * u * t * b + 3.0 * u * t * t * c + t * t * t * d
                    };
                    let (x, y) = at(mix(last.0, c1.x, c2.x, p.x), mix(last.1, c1.y, c2.y, p.y));
                    verbs.push(Verb::Line(x, y));
                }
                last = (p.x, p.y);
            }
            Command::Close => verbs.push(Verb::Close),
        }
    }
}
