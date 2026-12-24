//! Puts layers over one another. The display is cut into tiles, and only tiles that show something else than they did are
//! painted again, by several threads when there is much to do.

use crate::layer::{Ink, Layer, Part, Quad, Shade, TILE, most_threads};
use crate::raster::{Bounds, Cover};
use std::ops::Range;
use std::sync::Mutex;
use tickr_base::color::Color;

/// More changed pixels than this are shared between threads.
const FEW: usize = 64 * TILE * TILE;

/// Tiles by their number, and what is to be painted in each.
type Changed = [(usize, Bounds)];

/// What each tile of a picture shows: of every part in it a hash, and the area that holds it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Shown {
    size: (usize, usize),
    /// For each tile, where its parts end in `parts`.
    ends: Vec<u32>,
    parts: Vec<(u64, Bounds)>,
}

impl Shown {
    fn of(parts: &[&Part], size: (usize, usize)) -> Shown {
        let (columns, rows) = (size.0.div_ceil(TILE), size.1.div_ceil(TILE));
        let mut own = Shown { size, ends: Vec::with_capacity(columns * rows), parts: Vec::new() };
        for k in 0..columns * rows {
            own.parts.extend(parts.iter().filter_map(|p| p.tiles.held(k % columns, k / columns)));
            own.ends.push(own.parts.len() as u32);
        }
        own
    }

    fn tile(&self, k: usize) -> &[(u64, Bounds)] {
        let start = if k == 0 { 0 } else { self.ends[k - 1] };
        &self.parts[start as usize..self.ends[k] as usize]
    }

    /// The tiles that aren't the same as before, and where in them. Only what is in the parts that differ can look otherwise.
    fn others(&self, before: &Shown) -> Vec<(usize, Bounds)> {
        let columns = self.size.0.div_ceil(TILE);
        let differing = |k: usize| {
            let whole = tile_bounds(k % columns, k / columns, self.size);
            if before.size != self.size {
                return whole;
            }
            let (now, was) = (self.tile(k), before.tile(k));
            let start = now.iter().zip(was).take_while(|(a, b)| a == b).count();
            let (now, was) = (&now[start..], &was[start..]);
            let end = now.iter().rev().zip(was.iter().rev()).take_while(|(a, b)| a == b).count();
            let own = now[..now.len() - end].iter().chain(&was[..was.len() - end]);
            own.fold(Bounds::default(), |all, (_, area)| all.with(area.within(whole)))
        };
        (0..self.ends.len()).map(|k| (k, differing(k))).filter(|(_, area)| !area.is_empty()).collect()
    }

    /// Which areas aren't the same as before.
    pub fn since(&self, before: &Shown) -> Vec<Bounds> {
        damage(&self.others(before), self.size.0.div_ceil(TILE), self.size)
    }
}

fn tile_bounds(column: usize, row: usize, (width, height): (usize, usize)) -> Bounds {
    Bounds {
        left: (column * TILE) as i32,
        top: (row * TILE) as i32,
        right: ((column + 1) * TILE).min(width) as i32,
        bottom: ((row + 1) * TILE).min(height) as i32,
    }
}

/// Paints layers, the first undermost, on pixels that show `before`. Returns what they show now and the areas that
/// changed.
pub fn paint(layers: &[&Layer], pixels: &mut [u32], size: (usize, usize), before: &Shown) -> (Shown, Vec<Bounds>) {
    let width = size.0;
    let (columns, rows) = (width.div_ceil(TILE), size.1.div_ceil(TILE));
    let parts: Vec<&Part> = layers.iter().flat_map(|l| &l.parts).collect();
    let now = Shown::of(&parts, size);
    let changed = now.others(before);
    if changed.is_empty() {
        return (now, Vec::new());
    }
    let bands = pixels.chunks_mut(width * TILE).enumerate();
    let mut work: Vec<(usize, &mut [u32], &Changed)> = Vec::new();
    let mut rest = &changed[..];
    for (row, band) in bands.take(rows) {
        let count = rest.iter().take_while(|(k, _)| k / columns == row).count();
        let (own, more) = rest.split_at(count);
        rest = more;
        if !own.is_empty() {
            work.push((row, band, own));
        }
    }
    let threads = most_threads().min(work.len());
    let paint = |(row, band, tiles): (usize, &mut [u32], &Changed)| {
        tiles.iter().for_each(|(k, area)| paint_tile(&parts, (k % columns, row), *area, band, width));
    };
    let area = |b: &Bounds| (b.right - b.left) as usize * (b.bottom - b.top) as usize;
    if changed.iter().map(|(_, b)| area(b)).sum::<usize>() <= FEW || threads == 1 {
        work.into_iter().for_each(paint);
    } else {
        let work = Mutex::new(work);
        let take = || work.lock().unwrap_or_else(|e| e.into_inner()).pop();
        std::thread::scope(|s| {
            let run = || {
                while let Some(own) = take() {
                    paint(own);
                }
            };
            (1..threads).for_each(|_| _ = s.spawn(run));
            run();
        });
    }
    (now, damage(&changed, columns, size))
}

/// Paints what lies within `bounds` in one tile.
fn paint_tile(parts: &[&Part], (column, row): (usize, usize), bounds: Bounds, band: &mut [u32], width: usize) {
    let top = (row * TILE) as i32;
    // All under something that hides all of it needn't be painted.
    let hides = |q: &Quad| {
        let is_solid = matches!(q.ink, Ink::Flat(color) if color.alpha() == 255) && q.cover == Cover::Even(255);
        is_solid && q.area.within(bounds) == bounds
    };
    let hidden = |p: &Part| p.tiles.quads(column, row).iter().rposition(|k| hides(&p.quads[*k as usize]));
    let last = parts.iter().enumerate().rev().find_map(|(l, p)| Some((l, hidden(p)?)));
    let (first, start) = last.unwrap_or((0, 0));
    for (l, part) in parts.iter().enumerate().skip(first) {
        let own = part.tiles.quads(column, row);
        for k in &own[if l == first { start } else { 0 }..] {
            let q = &part.quads[*k as usize];
            paint_quad(part, q, q.area.within(bounds), band, width, top);
        }
    }
}

/// Changed tiles as areas, joining those beside one another.
fn damage(changed: &Changed, columns: usize, (width, height): (usize, usize)) -> Vec<Bounds> {
    let area = |row: usize, across: Range<usize>| Bounds {
        left: (across.start * TILE) as i32,
        top: (row * TILE) as i32,
        right: (across.end * TILE).min(width) as i32,
        bottom: ((row + 1) * TILE).min(height) as i32,
    };
    let runs = changed.chunk_by(|(a, _), (b, _)| a + 1 == *b && a / columns == b / columns);
    let mut out: Vec<Bounds> = Vec::new();
    for run in runs {
        let (row, start) = (run[0].0 / columns, run[0].0 % columns);
        let own = area(row, start..start + run.len());
        let above = |b: &&mut Bounds| b.bottom == own.top && (b.left, b.right) == (own.left, own.right);
        match out.iter_mut().rev().find(above) {
            Some(above) => above.bottom = own.bottom,
            None => out.push(own),
        }
    }
    out
}

/// A colour's parts two by two, spread so that they can be multiplied at once.
#[derive(Clone, Copy)]
struct Source {
    red_blue: u32,
    green: u32,
    alpha: u32,
}

impl Source {
    fn new(color: Color) -> Source {
        let [r, g, b, a] = color.0.to_be_bytes().map(u32::from);
        Source { red_blue: r << 16 | b, green: g, alpha: a }
    }

    fn solid(self) -> u32 {
        0xff00_0000 | self.red_blue | self.green << 8
    }

    /// The colour laid over a pixel, `strength` of 256 parts.
    fn over(self, under: u32, strength: u32) -> u32 {
        let rest = 256 - strength;
        let red_blue = (self.red_blue * strength + (under & 0x00ff_00ff) * rest + 0x0080_0080) >> 8 & 0x00ff_00ff;
        let green = (self.green * strength + (under >> 8 & 0xff) * rest + 0x80) >> 8 & 0xff;
        0xff00_0000 | red_blue | green << 8
    }
}

/// From 255 parts to 256.
fn whole(alpha: u32) -> u32 {
    alpha + (alpha >> 7)
}

fn paint_quad(layer: &Part, q: &Quad, area: Bounds, band: &mut [u32], width: usize, top: i32) {
    if area.is_empty() {
        return;
    }
    let count = (area.right - area.left) as usize;
    for y in area.top..area.bottom {
        let at = (y - top) as usize * width + area.left as usize;
        let row = &mut band[at..at + count];
        let from = (y - q.area.top) as usize * q.stride + (area.left - q.area.left) as usize;
        match (q.ink, q.cover) {
            (Ink::Picture(start, alpha), _) => {
                paint_colors(row, &layer.colors[start + from..start + from + count], u32::from(alpha));
            }
            (ink, cover) => {
                let color = match ink {
                    Ink::Flat(color) => color,
                    Ink::Shade(k) => shade_at(&layer.shades[k as usize], y as f32 + 0.5),
                    Ink::Picture(..) => return,
                };
                match cover {
                    Cover::Even(cover) => paint_even(row, Source::new(color), u32::from(cover)),
                    Cover::Mask(start) => {
                        let mask = &layer.masks[start + from..start + from + count];
                        paint_mask(row, Source::new(color), mask);
                    }
                }
            }
        }
    }
}

fn shade_at(shade: &Shade, y: f32) -> Color {
    let span = shade.to.0 - shade.from.0;
    let share = if span == 0.0 { 1.0 } else { ((y - shade.from.0) / span).clamp(0.0, 1.0) };
    let (a, b) = (shade.from.1.0.to_be_bytes(), shade.to.1.0.to_be_bytes());
    let part = |k: usize| (f32::from(a[k]) + (f32::from(b[k]) - f32::from(a[k])) * share + 0.5) as u8;
    Color(u32::from_be_bytes([part(0), part(1), part(2), part(3)]))
}

fn paint_even(row: &mut [u32], color: Source, cover: u32) {
    let alpha = color.alpha * cover / 255;
    if alpha == 255 {
        row.fill(color.solid());
        return;
    }
    let strength = whole(alpha);
    row.iter_mut().for_each(|p| *p = color.over(*p, strength));
}

fn paint_mask(row: &mut [u32], color: Source, mask: &[u8]) {
    let alpha = whole(color.alpha);
    for (p, cover) in row.iter_mut().zip(mask) {
        if *cover > 0 {
            *p = color.over(*p, whole((u32::from(*cover) * alpha) >> 8));
        }
    }
}

/// Lays colours that are already times their strength over a row.
fn paint_colors(row: &mut [u32], colors: &[u32], alpha: u32) {
    let alpha = whole(alpha);
    for (p, color) in row.iter_mut().zip(colors) {
        let own = ((color >> 24) * alpha) >> 8;
        let rest = 256 - whole(own);
        let part = |shift: u32| {
            (((color >> shift & 0xff) * alpha + (*p >> shift & 0xff) * rest + 0x80) >> 8).min(255) << shift
        };
        *p = 0xff00_0000 | part(16) | part(8) | part(0);
    }
}
