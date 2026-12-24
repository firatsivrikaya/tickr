//! Icons, written as the few SVG shapes they are made of and drawn as lines in the colour of the text beside them.

use tickr_base::color::Color;
use tickr_marks::{Canvas, Cap, Path, Verb};

struct Part {
    path: Path,
    is_filled: bool,
    /// Its own colour, by name, for the few that have one.
    tint: Option<Tint>,
    dash: [f64; 2],
    /// How wide its lines are for those of others, and how strong.
    width: f64,
    alpha: f64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Tint {
    Up,
    Down,
}

/// A drawing in a square, or in the box its `viewBox` names.
pub struct Icon {
    width: f64,
    height: f64,
    parts: Vec<Part>,
}

fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let at = tag
        .match_indices(name)
        .find(|(k, _)| tag[..*k].ends_with(char::is_whitespace) && tag[k + name.len()..].starts_with(['=']))?;
    let rest = &tag[at.0 + name.len() + 1..];
    let quote = rest.chars().next().filter(|c| "\"'".contains(*c))?;
    rest[1..].split(quote).next()
}

impl Icon {
    /// Reads what is between `<svg>` and `</svg>`, or a whole one with its `viewBox`.
    pub fn new(markup: &str) -> Icon {
        let mut icon = Icon { width: 16.0, height: 16.0, parts: Vec::new() };
        for tag in markup.split('<').skip(1).map(|t| t.split('>').next().unwrap_or("")) {
            let n = |name: &str| attribute(tag, name).and_then(|v| v.parse::<f64>().ok());
            let class = attribute(tag, "class").unwrap_or("");
            let mut path = Path::default();
            match tag.split_whitespace().next().unwrap_or("").trim_end_matches('/') {
                "svg" => {
                    let numbers: Vec<f64> = attribute(tag, "viewBox")
                        .map(|v| v.split_whitespace().filter_map(|n| n.parse().ok()).collect())
                        .unwrap_or_default();
                    if let [_, _, w, h] = numbers[..] {
                        (icon.width, icon.height) = (w, h);
                    }
                    continue;
                }
                "path" => path = read_path(attribute(tag, "d").unwrap_or("")),
                "circle" => {
                    let r = n("r").unwrap_or(0.0);
                    path.circle(n("cx").unwrap_or(0.0), n("cy").unwrap_or(0.0), r);
                }
                "ellipse" => {
                    let at = |name| n(name).unwrap_or(0.0);
                    let (from, to) = (0.0, std::f64::consts::TAU);
                    let (x, y, rx, ry) = (at("cx"), at("cy"), at("rx"), at("ry"));
                    path.0.push(Verb::Move(x + rx, y));
                    path.0.push(Verb::Arc { x, y, rx, ry, from, to, is_back: false });
                }
                "rect" => {
                    let at = |name| n(name).unwrap_or(0.0);
                    path.0.push(Verb::Round(at("x"), at("y"), at("width"), at("height"), at("rx")));
                }
                _ => continue,
            }
            let tint = if class.contains("up") { Some(Tint::Up) } else { class.contains("down").then_some(Tint::Down) };
            let dashes = attribute(tag, "stroke-dasharray").unwrap_or("");
            let mut dashes = dashes.split_whitespace().filter_map(|d| d.parse().ok());
            let dash = [dashes.next().unwrap_or(0.0), dashes.next().unwrap_or(0.0)];
            let (width, alpha) = (n("stroke-width").map_or(1.0, |w| w / 1.4), n("stroke-opacity").unwrap_or(1.0));
            icon.parts.push(Part { path, is_filled: class.contains("fill"), tint, dash, width, alpha });
        }
        icon
    }

    /// How wide it is for its height.
    pub fn aspect(&self) -> f64 {
        self.width / self.height
    }

    /// Draws it with its corner at a place, so high and with lines so wide.
    pub fn draw(&self, c: &mut Canvas, (x, y): (f64, f64), height: f64, width: f64, color: Color, tints: [Color; 2]) {
        let scale = height / self.height;
        let moved = |v: &Verb| {
            let at = |px: f64, py: f64| (x + px * scale, y + py * scale);
            match *v {
                Verb::Move(px, py) => Verb::Move(at(px, py).0, at(px, py).1),
                Verb::Line(px, py) => Verb::Line(at(px, py).0, at(px, py).1),
                Verb::Quad(a, b, px, py) => {
                    let ((a, b), (px, py)) = (at(a, b), at(px, py));
                    Verb::Quad(a, b, px, py)
                }
                Verb::Close => Verb::Close,
                Verb::Arc { x: px, y: py, rx, ry, from, to, is_back } => {
                    let (x, y) = at(px, py);
                    Verb::Arc { x, y, rx: rx * scale, ry: ry * scale, from, to, is_back }
                }
                Verb::Rect(px, py, w, h) => Verb::Rect(at(px, py).0, at(px, py).1, w * scale, h * scale),
                Verb::Round(px, py, w, h, r) => {
                    Verb::Round(at(px, py).0, at(px, py).1, w * scale, h * scale, r * scale)
                }
            }
        };
        c.save();
        (c.pen.cap, c.pen.round_joins) = (Cap::Round, true);
        for part in &self.parts {
            c.pen.width = width * part.width;
            c.begin();
            part.path.0.iter().for_each(|v| c.add(moved(v)));
            match part.tint {
                Some(tint) => c.fill_with(if tint == Tint::Up { tints[0] } else { tints[1] }.faded(0.45)),
                None => c.fill_with(color),
            }
            c.pen.stroke = color.faded(part.alpha);
            c.pen.dash = part.dash.map(|d| d * scale);
            if part.is_filled || part.tint.is_some() {
                c.fill();
            } else {
                c.stroke();
            }
        }
        c.restore();
    }
}

/// Reads the numbers and letters of a path.
struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn skip(&mut self) {
        while self.0.first().is_some_and(|b| b.is_ascii_whitespace() || *b == b',') {
            self.0 = &self.0[1..];
        }
    }

    fn letter(&mut self) -> Option<u8> {
        self.skip();
        let letter = self.0.first().copied().filter(u8::is_ascii_alphabetic)?;
        self.0 = &self.0[1..];
        Some(letter)
    }

    fn number(&mut self) -> Option<f64> {
        self.skip();
        let mut end = 0;
        let mut has_point = false;
        while let Some(b) = self.0.get(end) {
            match b {
                b'-' | b'+' if end == 0 => {}
                b'.' if !has_point => has_point = true,
                b'0'..=b'9' => {}
                _ => break,
            }
            end += 1;
        }
        let number = std::str::from_utf8(&self.0[..end]).ok()?.parse().ok()?;
        self.0 = &self.0[end..];
        Some(number)
    }

    /// The two flags of an arc may be written without a space after them.
    fn flag(&mut self) -> Option<bool> {
        self.skip();
        let flag = self.0.first().copied().filter(|b| b"01".contains(b))?;
        self.0 = &self.0[1..];
        Some(flag == b'1')
    }
}

fn read_path(text: &str) -> Path {
    let mut path = Path::default();
    let mut r = Reader(text.as_bytes());
    let (mut x, mut y) = (0.0, 0.0);
    let mut start = (0.0, 0.0);
    // The last curve's second handle, which a smooth curve mirrors.
    let mut handle: Option<(f64, f64)> = None;
    let mut command = b'M';
    loop {
        match r.letter() {
            Some(letter) => command = letter,
            None if r.0.is_empty() => break,
            None => {}
        }
        let is_own = command.is_ascii_lowercase();
        let (ox, oy) = if is_own { (x, y) } else { (0.0, 0.0) };
        let point = |r: &mut Reader| Some((r.number()? + ox, r.number()? + oy));
        let done = match command.to_ascii_uppercase() {
            b'M' => point(&mut r).map(|p| {
                (x, y) = p;
                start = p;
                path.move_to(x, y);
                // More points after a move are lines.
                command = if is_own { b'l' } else { b'L' };
                handle = None;
            }),
            b'L' => point(&mut r).map(|p| {
                (x, y) = p;
                path.line_to(x, y);
                handle = None;
            }),
            b'H' => r.number().map(|n| {
                x = n + ox;
                path.line_to(x, y);
            }),
            b'V' => r.number().map(|n| {
                y = n + oy;
                path.line_to(x, y);
            }),
            b'Q' => point(&mut r).zip(point(&mut r)).map(|(a, p)| {
                path.quad_to(a.0, a.1, p.0, p.1);
                (x, y) = p;
            }),
            b'C' | b'S' => {
                let first = if command.eq_ignore_ascii_case(&b'C') {
                    point(&mut r)
                } else {
                    Some(handle.map_or((x, y), |h| (2.0 * x - h.0, 2.0 * y - h.1)))
                };
                first.zip(point(&mut r)).zip(point(&mut r)).map(|((a, b), p)| {
                    for k in 1..=12 {
                        let t = f64::from(k) / 12.0;
                        let u = 1.0 - t;
                        let at = |p0: f64, p1: f64, p2: f64, p3: f64| {
                            u * u * u * p0 + 3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t * p3
                        };
                        path.line_to(at(x, a.0, b.0, p.0), at(y, a.1, b.1, p.1));
                    }
                    (x, y) = p;
                    handle = Some(b);
                })
            }
            b'A' => (|| {
                let (rx, ry, _) = (r.number()?, r.number()?, r.number()?);
                let (is_large, is_right) = (r.flag()?, r.flag()?);
                let p = (r.number()? + ox, r.number()? + oy);
                add_arc(&mut path, (x, y), p, (rx, ry), is_large, is_right);
                (x, y) = p;
                Some(())
            })(),
            _ => {
                path.close();
                (x, y) = start;
                handle = None;
                Some(())
            }
        };
        if done.is_none() {
            break;
        }
    }
    path
}

/// An arc between two points, by the way SVG says to find its middle.
fn add_arc(path: &mut Path, a: (f64, f64), b: (f64, f64), (rx, ry): (f64, f64), is_large: bool, is_right: bool) {
    let (hx, hy) = ((a.0 - b.0) / 2.0, (a.1 - b.1) / 2.0);
    let grow = (hx * hx / (rx * rx) + hy * hy / (ry * ry)).sqrt().max(1.0);
    let (rx, ry) = (rx * grow, ry * grow);
    let under = rx * rx * hy * hy + ry * ry * hx * hx;
    let far = ((rx * rx * ry * ry - under) / under).max(0.0).sqrt() * if is_large == is_right { -1.0 } else { 1.0 };
    let (cx, cy) = (far * rx * hy / ry, -far * ry * hx / rx);
    let from = ((hy - cy) / ry).atan2((hx - cx) / rx);
    let to = ((-hy - cy) / ry).atan2((-hx - cx) / rx);
    let (x, y) = (cx + (a.0 + b.0) / 2.0, cy + (a.1 + b.1) / 2.0);
    path.0.push(Verb::Arc { x, y, rx, ry, from, to, is_back: !is_right });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_icon_is_read_as_its_shapes() {
        let icon = Icon::new(
            r#"<circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14h-2v.5l-1-1z" class="fill" />
            <rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/>"#,
        );
        assert_eq!(icon.parts.len(), 3);
        assert!(icon.parts[1].is_filled && !icon.parts[0].is_filled);
        let want = [
            Verb::Move(10.5, 10.5),
            Verb::Line(14.0, 14.0),
            Verb::Line(12.0, 14.0),
            Verb::Line(12.0, 14.5),
            Verb::Line(11.0, 13.5),
            Verb::Close,
        ];
        assert_eq!(icon.parts[1].path.0, want);
        assert_eq!(icon.parts[2].path.0, [Verb::Round(1.5, 2.5, 13.0, 11.0, 1.5)]);
    }

    #[test]
    fn an_arc_goes_round_the_right_way() {
        let path = read_path("M4 7a4 4 0 0 1 8 0");
        let Verb::Arc { x, y, from, to, is_back, .. } = path.0[1] else { panic!("no arc") };
        assert!((x - 8.0).abs() < 1e-9 && (y - 7.0).abs() < 1e-9 && !is_back);
        assert!((from.abs() - std::f64::consts::PI).abs() < 1e-9 && to.abs() < 1e-9);
    }
}
