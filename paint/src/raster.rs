//! Turns lines and areas into how strongly they cover each pixel.
//!
//! A path is cut into strips of a few rows. In each, the cells its edges pass through are worked out exactly, from the
//! area to the right of every edge, and all between them is either in or out.

use tickr_marks::{Cap, Line as Pen, Verb};

pub type Point = (f32, f32);

pub const STRIP: usize = 4;
const CELL: usize = 4;
/// How far a straight line may be from the curve it stands for, in pixels.
const FLATNESS: f32 = 0.05;
/// A corner sharper than this is cut off instead of drawn to its point.
const MITER: f32 = 10.0;

/// A part of what a path covers, in pixels of the display.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cover {
    /// All of it alike.
    Even(u8),
    /// Each pixel for itself, from here on in the masks, row by row.
    Mask(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Piece {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub cover: Cover,
}

/// Room that is used again for every path.
#[derive(Default)]
pub struct Raster {
    /// Corners of the path, closed one by one.
    edges: Vec<[f32; 4]>,
    strips: Vec<(u32, [f32; 4])>,
    /// How coverage changes from one pixel to the next, for the rows of a strip side by side.
    rows: Vec<[f32; STRIP]>,
    touched: Vec<bool>,
    line: Vec<Point>,
    left: Vec<Point>,
}

/// The pixels something may be drawn on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Bounds {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Bounds {
    pub fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    /// The least that holds both.
    pub fn with(&self, other: Bounds) -> Bounds {
        if self.is_empty() {
            return other;
        }
        if other.is_empty() {
            return *self;
        }
        Bounds {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }

    pub fn within(&self, other: Bounds) -> Bounds {
        Bounds {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
    }
}

/// Where a path's own numbers are on the display.
#[derive(Clone, Copy, Debug)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
}

impl Place {
    pub fn at(&self, x: f64, y: f64) -> Point {
        (((x + self.x) * self.scale) as f32, ((y + self.y) * self.scale) as f32)
    }
}

/// Calls `line` with each run of straight lines of a path, and whether it is closed.
fn each_line(verbs: &[Verb], place: Place, points: &mut Vec<Point>, mut line: impl FnMut(&[Point], bool)) {
    points.clear();
    let mut end = |points: &mut Vec<Point>, is_closed: bool| {
        if !points.is_empty() {
            line(points, is_closed);
        }
        points.clear();
    };
    for v in verbs {
        match *v {
            Verb::Move(x, y) => {
                end(points, false);
                points.push(place.at(x, y));
            }
            Verb::Line(x, y) => points.push(place.at(x, y)),
            Verb::Quad(a, b, x, y) => {
                let (from, by, to) = (points.last().copied().unwrap_or(place.at(a, b)), place.at(a, b), place.at(x, y));
                curve(from, by, to, points);
            }
            Verb::Close => {
                let first = points.first().copied();
                end(points, true);
                points.extend(first);
            }
            Verb::Arc { x, y, rx, ry, from, to, is_back } => {
                arc(place, (x, y), (rx, ry), sweep(from, to, is_back), points);
            }
            Verb::Rect(x, y, w, h) => {
                end(points, false);
                points.extend([(x, y), (x + w, y), (x + w, y + h), (x, y + h)].map(|p| place.at(p.0, p.1)));
                end(points, true);
            }
            Verb::Round(x, y, w, h, r) => {
                end(points, false);
                round_rect(place, [x, y, w, h], r, points);
                end(points, true);
            }
        }
    }
    end(points, false);
}

fn sweep(from: f64, to: f64, is_back: bool) -> (f64, f64) {
    use std::f64::consts::TAU;
    let by = to - from;
    let by = match is_back {
        false if by >= TAU => TAU,
        false => by.rem_euclid(TAU),
        true if by <= -TAU => -TAU,
        true => -(-by).rem_euclid(TAU),
    };
    (from, by)
}

fn curve(from: Point, by: Point, to: Point, points: &mut Vec<Point>) {
    let bend = (from.0 - 2.0 * by.0 + to.0).hypot(from.1 - 2.0 * by.1 + to.1);
    let steps = ((bend / (4.0 * FLATNESS)).sqrt().ceil()).clamp(1.0, 64.0);
    for k in 1..=steps as usize {
        let t = k as f32 / steps;
        let u = 1.0 - t;
        let at = |a: f32, b: f32, c: f32| u * u * a + 2.0 * u * t * b + t * t * c;
        points.push((at(from.0, by.0, to.0), at(from.1, by.1, to.1)));
    }
}

fn arc_steps(radius: f64, by: f64) -> usize {
    let step = 2.0 * (1.0 - f64::from(FLATNESS) / radius.max(0.2)).clamp(-1.0, 1.0).acos();
    ((by.abs() / step.max(0.05)).ceil() as usize).clamp(2, 256)
}

fn arc(place: Place, (x, y): (f64, f64), (rx, ry): (f64, f64), (from, by): (f64, f64), points: &mut Vec<Point>) {
    let steps = arc_steps(rx.max(ry) * place.scale, by);
    points.extend((0..=steps).map(|k| {
        let (sin, cos) = (from + by * k as f64 / steps as f64).sin_cos();
        place.at(x + rx * cos, y + ry * sin)
    }));
}

fn round_rect(place: Place, [x, y, w, h]: [f64; 4], r: f64, points: &mut Vec<Point>) {
    use std::f64::consts::FRAC_PI_2;
    let r = r.min(w.abs() / 2.0).min(h.abs() / 2.0);
    let corners = [(x + w - r, y + r, -1.0), (x + w - r, y + h - r, 0.0), (x + r, y + h - r, 1.0), (x + r, y + r, 2.0)];
    for (cx, cy, quarter) in corners {
        arc(place, (cx, cy), (r, r), (quarter * FRAC_PI_2, FRAC_PI_2), points);
    }
}

impl Raster {
    /// Works out what an area covers.
    pub fn fill(&mut self, verbs: &[Verb], place: Place, bounds: Bounds, masks: &mut Vec<u8>, out: &mut Vec<Piece>) {
        let mut line = std::mem::take(&mut self.line);
        self.edges.clear();
        each_line(verbs, place, &mut line, |points, _| self.add_polygon(points));
        self.line = line;
        self.finish(bounds, masks, out);
    }

    /// Works out what a line along a path covers.
    pub fn stroke(
        &mut self,
        verbs: &[Verb],
        pen: &Pen,
        place: Place,
        bounds: Bounds,
        masks: &mut Vec<u8>,
        out: &mut Vec<Piece>,
    ) {
        let mut line = std::mem::take(&mut self.line);
        self.edges.clear();
        let half = (pen.width * place.scale / 2.0) as f32;
        let dash = pen.dash.map(|d| (d * place.scale) as f32);
        each_line(verbs, place, &mut line, |points, is_closed| {
            if dash[0] + dash[1] <= 0.0 {
                self.add_line(points, is_closed, half, pen);
                return;
            }
            let mut whole = points.to_vec();
            if is_closed {
                whole.push(points[0]);
            }
            let mut part = Vec::new();
            each_dash(&whole, dash, bounds, &mut part, |dash| self.add_line(dash, false, half, pen));
        });
        self.line = line;
        self.finish(bounds, masks, out);
    }

    fn add_edge(&mut self, a: Point, b: Point) {
        if a.1 != b.1 && a.0.is_finite() && a.1.is_finite() && b.0.is_finite() && b.1.is_finite() {
            self.edges.push([a.0, a.1, b.0, b.1]);
        }
    }

    fn add_polygon(&mut self, points: &[Point]) {
        for pair in points.windows(2) {
            self.add_edge(pair[0], pair[1]);
        }
        if let (Some(first), Some(last)) = (points.first(), points.last()) {
            self.add_edge(*last, *first);
        }
    }

    /// The outline of a line: along its left side and back along its right.
    fn add_line(&mut self, points: &[Point], is_closed: bool, half: f32, pen: &Pen) {
        let mut own: Vec<Point> = Vec::with_capacity(points.len() + 1);
        for p in points.iter().filter(|p| p.0.is_finite() && p.1.is_finite()) {
            if own.last().is_none_or(|last| (last.0 - p.0).abs() + (last.1 - p.1).abs() > 1e-3) {
                own.push(*p);
            }
        }
        if is_closed && own.len() > 2 {
            let (first, last) = (own[0], own[own.len() - 1]);
            if (first.0 - last.0).abs() + (first.1 - last.1).abs() <= 1e-3 {
                own.pop();
            }
        }
        if own.len() < 2 {
            // A line back to where it began is a dot, but a place that was only moved to is nothing.
            if let (Some(p), Cap::Round, true) = (own.first(), pen.cap, points.len() > 1) {
                self.add_disc(*p, half);
            }
            return;
        }
        let is_closed = is_closed && own.len() > 2;
        if !is_closed && pen.cap == Cap::Square {
            let n = own.len();
            let (first, last) = (Way::new(own[1], own[0]).to, Way::new(own[n - 2], own[n - 1]).to);
            own[0] = (own[0].0 + first.0 * half, own[0].1 + first.1 * half);
            own[n - 1] = (own[n - 1].0 + last.0 * half, own[n - 1].1 + last.1 * half);
        }
        let mut side = std::mem::take(&mut self.left);
        side.clear();
        let next = own.iter().skip(1).chain(is_closed.then(|| &own[0]));
        let mut ways: Vec<Way> = own.iter().zip(next).map(|(a, b)| Way::new(*a, *b)).collect();
        offset(&own, &ways, half, pen.round_joins, &mut side);
        if is_closed {
            self.add_polygon(&side);
            side.clear();
        } else if pen.cap == Cap::Round {
            half_disc(own[own.len() - 1], ways[ways.len() - 1].to, half, &mut side);
        }
        // Back along the other side. A closed line still ends where it began.
        own.reverse();
        if is_closed {
            own.rotate_right(1);
        }
        ways.reverse();
        ways.iter_mut().for_each(|w| w.to = (-w.to.0, -w.to.1));
        offset(&own, &ways, half, pen.round_joins, &mut side);
        if !is_closed && pen.cap == Cap::Round {
            half_disc(own[own.len() - 1], ways[ways.len() - 1].to, half, &mut side);
        }
        self.add_polygon(&side);
        self.left = side;
    }

    fn add_disc(&mut self, (x, y): Point, r: f32) {
        let steps = arc_steps(f64::from(r), std::f64::consts::TAU);
        let at = |k: usize| {
            let (sin, cos) = (std::f32::consts::TAU * k as f32 / steps as f32).sin_cos();
            (x + r * cos, y + r * sin)
        };
        let points: Vec<Point> = (0..steps).map(at).collect();
        self.add_polygon(&points);
    }

    /// Turns the edges into pieces.
    fn finish(&mut self, bounds: Bounds, masks: &mut Vec<u8>, out: &mut Vec<Piece>) {
        if bounds.is_empty() || self.edges.is_empty() {
            return;
        }
        self.cut(bounds);
        let width = (bounds.right - bounds.left) as usize;
        let cells = width / CELL + 2;
        let stride = cells * CELL + 2;
        self.rows.clear();
        self.rows.resize(stride, [0.0; STRIP]);
        self.touched.clear();
        self.touched.resize(cells, false);
        let mut strips = std::mem::take(&mut self.strips);
        strips.sort_unstable_by_key(|s| s.0);
        for own in strips.chunk_by(|a, b| a.0 == b.0) {
            let strip = own[0].0 as i32;
            let (mut first, mut last) = (cells, 0);
            for (_, edge) in own {
                let (from, to) = self.add_to_rows(*edge);
                (first, last) = (first.min(from), last.max(to));
            }
            let at = (bounds.left, bounds.top + strip * STRIP as i32);
            self.read_rows((first, last.min(cells - 1)), stride, width, at, bounds.bottom, masks, out);
        }
        strips.clear();
        self.strips = strips;
    }

    /// Cuts the edges at the borders of strips, and brings what is left of the bounds to their border.
    fn cut(&mut self, bounds: Bounds) {
        self.strips.clear();
        let (left, top) = (bounds.left as f32, bounds.top as f32);
        let (width, height) = ((bounds.right - bounds.left) as f32, (bounds.bottom - bounds.top) as f32);
        for [x0, y0, x1, y1] in &self.edges {
            let (mut a, mut b) = ((x0 - left, y0 - top), (x1 - left, y1 - top));
            if a.1.max(b.1) <= 0.0 || a.1.min(b.1) >= height || a.0.min(b.0) >= width {
                continue;
            }
            let slope = (b.0 - a.0) / (b.1 - a.1);
            let cut = |p: Point, other: Point| {
                let y = p.1.clamp(0.0, height);
                if y == p.1 { p } else { (other.0 + (y - other.1) * slope, y) }
            };
            (a, b) = (cut(a, b), cut(b, a));
            // Split where it crosses the sides: left of them only its height counts, right of them nothing does.
            let mut from = a;
            let mut stops = [None, None];
            for (stop, x) in stops.iter_mut().zip([0.0, width]) {
                if (a.0 < x) != (b.0 < x) {
                    *stop = Some((x, a.1 + (x - a.0) / slope));
                }
            }
            if a.0 > b.0 {
                stops.reverse();
            }
            for to in stops.into_iter().flatten().chain([b]) {
                let middle = (from.0 + to.0) / 2.0;
                if middle < 0.0 {
                    cut_strips((0.0, from.1), (0.0, to.1), &mut self.strips);
                } else if middle < width {
                    cut_strips(from, to, &mut self.strips);
                }
                from = to;
            }
        }
    }

    /// Adds an edge to the rows of its strip. Returns the first and last cell it changes.
    ///
    /// All rows are worked out side by side and none is left out, which spares the processor guessing which of them the
    /// edge is in.
    fn add_to_rows(&mut self, [x0, y0, x1, y1]: [f32; 4]) -> (usize, usize) {
        let (way, (ax, ay), (bx, by)) = if y0 < y1 { (1.0, (x0, y0), (x1, y1)) } else { (-1.0, (x1, y1), (x0, y0)) };
        let slope = (bx - ax) / (by - ay);
        // For each row: how high the edge is in it, the middle of its way across, and half of how far that is.
        let (mut middle, mut half, mut share) = ([0.0_f32; STRIP], [0.0_f32; STRIP], [0.0_f32; STRIP]);
        let mut height = [0.0_f32; STRIP];
        for k in 0..STRIP {
            let (top, bottom) = (k as f32, k as f32 + 1.0);
            let (from, to) = (ay.max(top).min(bottom), by.max(top).min(bottom));
            let (left, right) = (ax + (from - ay) * slope, ax + (to - ay) * slope);
            height[k] = (to - from) * way;
            middle[k] = 0.5 * (left + right);
            half[k] = (0.5 * (right - left).abs()).max(5e-4);
            share[k] = height[k] / (2.0 * half[k]);
        }
        let last = self.rows.len() - 3;
        let (first, end) = ((ax.min(bx).max(0.0) as usize).min(last), (ax.max(bx).max(0.0) as usize).min(last));
        // What a pixel is covered by is the mean of how far it is past the edge, which is never more than all of it.
        let past = |t: f32| {
            let within = t.clamp(0.0, 1.0);
            0.5 * within * within + (t - 1.0).max(0.0)
        };
        let mut before = [0.0_f32; STRIP];
        for (i, cell) in self.rows[first..=end].iter_mut().enumerate() {
            let side = (first + i) as f32 + 1.0;
            for k in 0..STRIP {
                let t = side - middle[k];
                let own = (past(t + half[k]) - past(t - half[k])) * share[k];
                cell[k] += own - before[k];
                before[k] = own;
            }
        }
        for k in 0..STRIP {
            self.rows[end + 1][k] += height[k] - before[k];
        }
        let cells = (first / CELL, (end + 1) / CELL);
        self.touched[cells.0..=cells.1].fill(true);
        cells
    }

    #[expect(clippy::too_many_arguments, reason = "all of it is where the strip is and where its pieces go")]
    fn read_rows(
        &mut self,
        (first, last): (usize, usize),
        stride: usize,
        width: usize,
        (left, top): (i32, i32),
        bottom: i32,
        masks: &mut Vec<u8>,
        out: &mut Vec<Piece>,
    ) {
        let height = STRIP.min((bottom - top) as usize);
        let mut sums = [0.0_f32; STRIP];
        let mut cell = first;
        while cell <= last {
            let from = cell;
            while cell <= last && self.touched[cell] {
                self.touched[cell] = false;
                cell += 1;
            }
            let (x0, x1) = (from * CELL, (cell * CELL).min(width));
            let (start, seen) = (masks.len(), x1.saturating_sub(x0));
            masks.resize(start + seen * height, 0);
            let mut out_rows: [&mut [u8]; STRIP] = Default::default();
            for (own, row) in out_rows.iter_mut().zip(masks[start..].chunks_mut(seen.max(1))) {
                *own = row;
            }
            for (k, change) in self.rows[x0..cell * CELL].iter_mut().enumerate() {
                for (sum, d) in sums.iter_mut().zip(std::mem::take(change)) {
                    *sum += d;
                }
                let covers = sums.map(|sum| (sum.abs().min(1.0) * 255.0 + 0.5) as i32 as u8);
                for (row, cover) in out_rows.iter_mut().zip(covers) {
                    if let Some(own) = row.get_mut(k) {
                        *own = cover;
                    }
                }
            }
            if x1 > x0 {
                let (x, w, h) = (left + x0 as i32, (x1 - x0) as i32, height as i32);
                out.push(Piece { x, y: top, w, h, cover: Cover::Mask(start) });
            }
            let gap = cell;
            while cell <= last && !self.touched[cell] {
                cell += 1;
            }
            let end = if cell > last { width } else { (cell * CELL).min(width) };
            if end > gap * CELL {
                let (x, w) = (left + (gap * CELL) as i32, (end - gap * CELL) as i32);
                push_even(&sums[..height], (x, top, w), out);
            }
        }
        // What the rows still hold past the last pixel belongs to nothing.
        self.rows[stride - 2..].fill([0.0; STRIP]);
    }
}

/// Adds pieces for rows that are covered evenly, joining those that are alike.
fn push_even(sums: &[f32], (x, top, w): (i32, i32, i32), out: &mut Vec<Piece>) {
    let cover = |sum: f32| (sum.abs().min(1.0) * 255.0 + 0.5) as u8;
    let mut row = 0;
    while row < sums.len() {
        let own = cover(sums[row]);
        let same = sums[row..].iter().take_while(|s| cover(**s) == own).count();
        if own > 0 {
            out.push(Piece { x, y: top + row as i32, w, h: same as i32, cover: Cover::Even(own) });
        }
        row += same;
    }
}

/// The first whole number at or above one that isn't negative. The processor's own way isn't in every processor, and the
/// library's is slow.
fn above(v: f32) -> usize {
    let whole = v as i32;
    (whole + i32::from(whole as f32 != v)) as usize
}

fn cut_strips(a: Point, b: Point, out: &mut Vec<(u32, [f32; 4])>) {
    if a.1 == b.1 {
        return;
    }
    let strip = STRIP as f32;
    let slope = (b.0 - a.0) / (b.1 - a.1);
    let (low, high) = (a.1.min(b.1), a.1.max(b.1));
    let first = (low / strip) as u32;
    let last = (above(high / strip) as u32).max(first + 1);
    for k in first..last {
        let top = k as f32 * strip;
        let (from, to) = (low.max(top), high.min(top + strip));
        if to <= from {
            continue;
        }
        let x = |y: f32| if y == a.1 { a.0 } else { b.0 + (y - b.1) * slope };
        let (from, to) = if a.1 < b.1 { (from, to) } else { (to, from) };
        out.push((k, [x(from), from - top, x(to), to - top]));
    }
}

/// The way from one point to another, one long, and how far it is.
#[derive(Clone, Copy)]
struct Way {
    to: Point,
    length: f32,
}

impl Way {
    fn new(a: Point, b: Point) -> Way {
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let length = (dx * dx + dy * dy).sqrt().max(1e-6);
        Way { to: (dx / length, dy / length), length }
    }
}

fn half_disc(at: Point, way: Point, r: f32, out: &mut Vec<Point>) {
    let start = (-way.0).atan2(way.1);
    let steps = arc_steps(f64::from(r), std::f64::consts::PI);
    for k in 0..=steps {
        let angle = start + std::f32::consts::PI * k as f32 / steps as f32;
        // From the left side of the way round its end to the right side.
        out.push((at.0 + r * angle.cos(), at.1 + r * angle.sin()));
    }
}

/// The points along the left side of a line, going its way. A closed one has a way from its last point to its first.
fn offset(points: &[Point], ways: &[Way], half: f32, is_round: bool, out: &mut Vec<Point>) {
    let beside = |p: Point, way: Point| (p.0 + way.1 * half, p.1 - way.0 * half);
    let is_closed = ways.len() == points.len();
    for (k, p) in points.iter().copied().enumerate() {
        let before = k.checked_sub(1).or(is_closed.then_some(ways.len() - 1)).map(|k| ways[k]);
        let (before, next) = match (before, ways.get(k)) {
            (Some(before), Some(next)) => (before, *next),
            (Some(only), None) | (None, Some(&only)) => {
                out.push(beside(p, only.to));
                continue;
            }
            (None, None) => continue,
        };
        let (a, b) = (before.to, next.to);
        let turn = a.0 * b.1 - a.1 * b.0;
        let along = a.0 * b.0 + a.1 * b.1;
        if turn.abs() < 1e-4 && along > 0.0 {
            out.push(beside(p, b));
            continue;
        }
        // Where both sides meet, and how far that is from the point.
        let share = half / (1.0 + along).max(1e-6);
        let meet = (p.0 + (a.1 + b.1) * share, p.1 - (a.0 + b.0) * share);
        let reach = half * (2.0 / (1.0 + along).max(1e-6)).sqrt();
        if turn < 0.0 {
            if reach < before.length.min(next.length) {
                out.push(meet);
            } else {
                out.extend([beside(p, a), p, beside(p, b)]);
            }
        } else if is_round && along < 0.95 {
            out.push(beside(p, a));
            // A thin line's round corner is one point more.
            if half <= 1.25 {
                let long = (a.1 + b.1).hypot(a.0 + b.0).max(1e-6);
                out.push((p.0 + (a.1 + b.1) / long * half, p.1 - (a.0 + b.0) / long * half));
            } else {
                let (from, by) = ((-a.0).atan2(a.1), turn.atan2(along));
                let steps = arc_steps(f64::from(half), f64::from(by));
                out.extend((1..steps).map(|k| {
                    let angle = from + by * k as f32 / steps as f32;
                    (p.0 + half * angle.cos(), p.1 + half * angle.sin())
                }));
            }
            out.push(beside(p, b));
        } else if reach <= MITER * half {
            out.push(meet);
        } else {
            out.extend([beside(p, a), beside(p, b)]);
        }
    }
}

/// Calls `dash` with each stroke of a dashed line.
fn each_dash(
    points: &[Point],
    [on, off]: [f32; 2],
    bounds: Bounds,
    part: &mut Vec<Point>,
    mut dash: impl FnMut(&[Point]),
) {
    let period = on + off;
    let (left, right) = (bounds.left as f32 - period, bounds.right as f32 + period);
    let (top, bottom) = (bounds.top as f32 - period, bounds.bottom as f32 + period);
    let mut at = 0.0_f32;
    for pair in points.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let len = (b.0 - a.0).hypot(b.1 - a.1);
        let is_away = a.0.max(b.0) < left || a.0.min(b.0) > right || a.1.max(b.1) < top || a.1.min(b.1) > bottom;
        if !len.is_finite() || len <= 0.0 {
            continue;
        }
        if is_away {
            at = (at + len) % period;
            part.clear();
            continue;
        }
        let point = |d: f32| (a.0 + (b.0 - a.0) * d / len, a.1 + (b.1 - a.1) * d / len);
        // Skip what lies far outside before the line comes in sight.
        let mut d = 0.0;
        let hidden = seen_from(a, b, len, (left, top, right, bottom));
        if hidden > period {
            let whole = (hidden / period).floor() * period;
            d = whole;
            part.clear();
        }
        let mut rounds = 0;
        while d < len && rounds < 100_000 {
            rounds += 1;
            let phase = at % period;
            if phase < on {
                if part.is_empty() {
                    part.push(point(d));
                }
                let step = (on - phase).min(len - d);
                d += step;
                at = phase + step;
                part.push(point(d));
                if at >= on - 1e-4 {
                    at = on;
                    dash(part);
                    part.clear();
                }
            } else {
                let step = (period - phase).min(len - d);
                d += step;
                at = if step >= period - phase - 1e-4 { 0.0 } else { phase + step };
            }
            let p = point(d);
            if (b.0 > a.0 && p.0 > right)
                || (b.0 < a.0 && p.0 < left)
                || (b.1 > a.1 && p.1 > bottom)
                || (b.1 < a.1 && p.1 < top)
            {
                at = (at + len - d) % period;
                break;
            }
        }
    }
    if part.len() > 1 {
        dash(part);
    }
    part.clear();
}

/// How far along a line it comes in sight.
fn seen_from(a: Point, b: Point, len: f32, (left, top, right, bottom): (f32, f32, f32, f32)) -> f32 {
    let along = |from: f32, to: f32, low: f32, high: f32| {
        if from < low && to > from {
            (low - from) / (to - from)
        } else if from > high && to < from {
            (from - high) / (from - to)
        } else {
            0.0
        }
    };
    along(a.0, b.0, left, right).max(along(a.1, b.1, top, bottom)).min(1.0) * len
}
