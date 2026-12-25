//! A surface that writes down what is drawn on it, for a painter to turn into pixels.

use std::ops::Range;
use std::sync::Arc;
use tickr_base::color::Color;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Verb {
    Move(f64, f64),
    Line(f64, f64),
    Quad(f64, f64, f64, f64),
    Close,
    Arc {
        x: f64,
        y: f64,
        rx: f64,
        ry: f64,
        from: f64,
        to: f64,
        is_back: bool,
    },
    Rect(f64, f64, f64, f64),
    /// A rectangle with corners of this radius.
    Round(f64, f64, f64, f64, f64),
}

impl Verb {
    fn moved(self, dx: f64, dy: f64) -> Verb {
        match self {
            Verb::Move(x, y) => Verb::Move(x + dx, y + dy),
            Verb::Line(x, y) => Verb::Line(x + dx, y + dy),
            Verb::Quad(a, b, x, y) => Verb::Quad(a + dx, b + dy, x + dx, y + dy),
            Verb::Close => Verb::Close,
            Verb::Arc { x, y, rx, ry, from, to, is_back } => {
                Verb::Arc { x: x + dx, y: y + dy, rx, ry, from, to, is_back }
            }
            Verb::Rect(x, y, w, h) => Verb::Rect(x + dx, y + dy, w, h),
            Verb::Round(x, y, w, h, r) => Verb::Round(x + dx, y + dy, w, h, r),
        }
    }
}

/// Lines and curves put aside to be drawn later.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Path(pub Vec<Verb>);

impl Path {
    pub fn move_to(&mut self, x: f64, y: f64) {
        self.0.push(Verb::Move(x, y));
    }

    pub fn line_to(&mut self, x: f64, y: f64) {
        self.0.push(if self.0.is_empty() { Verb::Move(x, y) } else { Verb::Line(x, y) });
    }

    pub fn quad_to(&mut self, a: f64, b: f64, x: f64, y: f64) {
        self.0.push(Verb::Quad(a, b, x, y));
    }

    pub fn close(&mut self) {
        self.0.push(Verb::Close);
    }

    pub fn circle(&mut self, x: f64, y: f64, r: f64) {
        self.arc(x, y, r, 0.0, std::f64::consts::TAU);
    }

    pub fn arc(&mut self, x: f64, y: f64, r: f64, from: f64, to: f64) {
        self.0.push(Verb::Arc { x, y, rx: r, ry: r, from, to, is_back: false });
    }

    pub fn rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.0.push(Verb::Rect(x, y, w, h));
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Paint {
    Color(Color),
    /// From one colour at a height to another at another.
    Shade {
        from: (f64, Color),
        to: (f64, Color),
    },
}

impl From<Color> for Paint {
    fn from(color: Color) -> Paint {
        Paint::Color(color)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Cap {
    #[default]
    Butt,
    Square,
    Round,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Align {
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Baseline {
    Top,
    Middle,
    #[default]
    Alphabetic,
    Bottom,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Weight {
    #[default]
    Regular,
    Bold,
    Heavy,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Face {
    /// Digits all as wide as one another, as everything on a chart is written.
    #[default]
    Figures,
    Text,
    /// Every letter as wide as another.
    Code,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Font {
    pub size: f64,
    pub weight: Weight,
    pub face: Face,
}

impl Font {
    pub const fn new(size: f64) -> Font {
        Font { size, weight: Weight::Regular, face: Face::Figures }
    }

    pub const fn bold(self) -> Font {
        Font { weight: Weight::Bold, ..self }
    }

    pub const fn heavy(self) -> Font {
        Font { weight: Weight::Heavy, ..self }
    }

    pub const fn face(self, face: Face) -> Font {
        Font { face, ..self }
    }
}

pub const FONT: Font = Font::new(12.0);
pub const FONT_BOLD: Font = Font::new(12.0).bold();
pub const FONT_SMALL: Font = Font::new(11.0);
pub const MARK_FONT: Font = Font::new(10.0).bold();

/// Tells how wide text is.
pub trait Measure: Send + Sync {
    fn width(&self, text: &str, font: Font) -> f64;
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Line {
    pub color: Color,
    pub width: f64,
    pub dash: [f64; 2],
    pub cap: Cap,
    pub round_joins: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Letters {
    pub color: Color,
    pub font: Font,
    pub align: Align,
    pub baseline: Baseline,
    pub x: f64,
    pub y: f64,
    pub angle: f64,
    /// How wide a line to draw around the letters. None to fill them.
    pub outline: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Shape {
    Rect {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        paint: Paint,
    },
    Fill {
        verbs: Range<usize>,
        paint: Paint,
    },
    Stroke {
        verbs: Range<usize>,
        line: Line,
    },
    Text {
        text: Range<usize>,
        letters: Letters,
    },
    /// A picture, by the text that holds it.
    Picture {
        source: Range<usize>,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        alpha: f64,
    },
    /// The soft shadow of a box.
    Shadow {
        area: [f64; 4],
        blur: f64,
        color: Color,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    /// Which of the canvas's clips it is within.
    pub clip: usize,
    pub shape: Shape,
}

/// Where marks show: within a box, and within a path if there is one.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Clip {
    /// Left, top, right and bottom. None for everywhere.
    pub bounds: Option<[f64; 4]>,
    pub path: Option<Range<usize>>,
}

/// How things are drawn from here on. Setting it stays set, as on the canvas of a browser.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pen {
    pub fill: Paint,
    pub stroke: Color,
    pub width: f64,
    pub cap: Cap,
    pub round_joins: bool,
    pub dash: [f64; 2],
    pub alpha: f64,
    pub font: Font,
    pub align: Align,
    pub baseline: Baseline,
    x: f64,
    y: f64,
    angle: f64,
    clip: usize,
}

const BLACK: Color = Color::rgb(0);
const PLAIN: Pen = Pen {
    fill: Paint::Color(BLACK),
    stroke: BLACK,
    width: 1.0,
    cap: Cap::Butt,
    round_joins: false,
    dash: [0.0; 2],
    alpha: 1.0,
    font: MARK_FONT,
    align: Align::Left,
    baseline: Baseline::Alphabetic,
    x: 0.0,
    y: 0.0,
    angle: 0.0,
    clip: 0,
};

pub struct Canvas {
    pub marks: Vec<Mark>,
    pub verbs: Vec<Verb>,
    pub text: String,
    pub clips: Vec<Clip>,
    pub pen: Pen,
    /// The size of what is drawn on, which some shapes reach past.
    pub height: f64,
    saved: Vec<Pen>,
    /// Where the path being made begins.
    begun: usize,
    measure: Arc<dyn Measure>,
}

fn faded(color: Color, alpha: f64) -> Color {
    if alpha == 1.0 { color } else { color.with_alpha((f64::from(color.alpha()) * alpha).round() as u8) }
}

impl Canvas {
    pub fn new(measure: Arc<dyn Measure>) -> Canvas {
        let (marks, verbs, text, saved) = (Vec::new(), Vec::new(), String::new(), Vec::new());
        let clips = vec![Clip::default()];
        Canvas { marks, verbs, text, clips, pen: PLAIN, height: 0.0, saved, begun: 0, measure }
    }

    /// Takes everything off, keeping the room it had.
    pub fn clear(&mut self, height: f64) {
        self.marks.clear();
        self.verbs.clear();
        self.text.clear();
        self.clips.truncate(1);
        self.saved.clear();
        self.begun = 0;
        self.height = height;
        (self.pen.x, self.pen.y, self.pen.angle, self.pen.clip) = (0.0, 0.0, 0.0, 0);
    }

    pub fn width_of(&self, text: &str) -> f64 {
        self.measure.width(text, self.pen.font)
    }

    pub fn measure(&self) -> Arc<dyn Measure> {
        self.measure.clone()
    }

    pub fn move_by(&mut self, dx: f64, dy: f64) {
        self.pen.x += dx;
        self.pen.y += dy;
    }

    pub fn save(&mut self) {
        self.saved.push(self.pen);
    }

    pub fn restore(&mut self) {
        self.pen = self.saved.pop().unwrap_or(self.pen);
    }

    pub fn turn(&mut self, angle: f64) {
        self.pen.angle += angle;
    }

    fn put(&mut self, shape: Shape) {
        self.marks.push(Mark { clip: self.pen.clip, shape });
    }

    fn paint(&self) -> Paint {
        let Pen { fill, alpha, y, .. } = self.pen;
        match fill {
            Paint::Color(color) => Paint::Color(faded(color, alpha)),
            Paint::Shade { from, to } => Paint::Shade { from: (from.0 + y, from.1), to: (to.0 + y, to.1) },
        }
    }

    pub fn fill_with(&mut self, paint: impl Into<Paint>) {
        self.pen.fill = paint.into();
    }

    pub fn rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        let paint = self.paint();
        self.put(Shape::Rect { x: x + self.pen.x, y: y + self.pen.y, w, h, paint });
    }

    pub fn stroke_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        self.begin();
        self.add(Verb::Rect(x, y, w, h));
        self.stroke();
    }

    /// Begins a new path.
    pub fn begin(&mut self) {
        self.begun = self.verbs.len();
    }

    pub fn add(&mut self, verb: Verb) {
        self.verbs.push(verb.moved(self.pen.x, self.pen.y));
    }

    pub fn move_to(&mut self, x: f64, y: f64) {
        self.add(Verb::Move(x, y));
    }

    pub fn line_to(&mut self, x: f64, y: f64) {
        self.add(if self.verbs.len() == self.begun { Verb::Move(x, y) } else { Verb::Line(x, y) });
    }

    pub fn quad_to(&mut self, a: f64, b: f64, x: f64, y: f64) {
        self.add(Verb::Quad(a, b, x, y));
    }

    pub fn close(&mut self) {
        self.add(Verb::Close);
    }

    pub fn arc(&mut self, x: f64, y: f64, r: f64, from: f64, to: f64, is_back: bool) {
        self.add(Verb::Arc { x, y, rx: r, ry: r, from, to, is_back });
    }

    pub fn circle(&mut self, x: f64, y: f64, r: f64) {
        self.arc(x, y, r, 0.0, std::f64::consts::TAU, false);
    }

    pub fn round_rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        self.add(Verb::Round(x, y, w, h, r));
    }

    pub fn fill(&mut self) {
        let verbs = self.begun..self.verbs.len();
        if !verbs.is_empty() {
            let paint = self.paint();
            self.put(Shape::Fill { verbs, paint });
        }
    }

    pub fn stroke(&mut self) {
        let verbs = self.begun..self.verbs.len();
        if !verbs.is_empty() {
            let Pen { stroke, width, cap, round_joins, dash, alpha, .. } = self.pen;
            let line = Line { color: faded(stroke, alpha), width, dash, cap, round_joins };
            self.put(Shape::Stroke { verbs, line });
        }
    }

    /// One line from a point to another.
    pub fn line(&mut self, x1: f64, y1: f64, x2: f64, y2: f64) {
        self.begin();
        self.move_to(x1, y1);
        self.line_to(x2, y2);
        self.stroke();
    }

    fn take(&mut self, path: &Path) {
        self.begin();
        path.0.iter().for_each(|v| self.add(*v));
    }

    pub fn fill_path(&mut self, path: &Path) {
        self.take(path);
        self.fill();
    }

    pub fn stroke_path(&mut self, path: &Path) {
        self.take(path);
        self.stroke();
    }

    /// Shows what follows only within a box, until `restore`.
    pub fn clip_rect(&mut self, x: f64, y: f64, w: f64, h: f64) {
        let (x, y) = (x + self.pen.x, y + self.pen.y);
        let Clip { bounds, path } = self.clips[self.pen.clip].clone();
        let [left, top, right, bottom] = bounds.unwrap_or([-1e6, -1e6, 1e6, 1e6]);
        let bounds = Some([left.max(x), top.max(y), right.min(x + w), bottom.min(y + h)]);
        self.clips.push(Clip { bounds, path });
        self.pen.clip = self.clips.len() - 1;
    }

    /// Shows what follows only within a path, until `restore`.
    pub fn clip_path(&mut self, path: &Path) {
        self.take(path);
        let bounds = self.clips[self.pen.clip].bounds;
        self.clips.push(Clip { bounds, path: Some(self.begun..self.verbs.len()) });
        self.pen.clip = self.clips.len() - 1;
    }

    fn letters(&mut self, text: &str, x: f64, y: f64, color: Color, outline: Option<f64>) {
        if text.is_empty() {
            return;
        }
        let from = self.text.len();
        self.text.push_str(text);
        let Pen { font, align, baseline, angle, alpha, .. } = self.pen;
        let (sin, cos) = angle.sin_cos();
        let (x, y) = (x * cos - y * sin + self.pen.x, x * sin + y * cos + self.pen.y);
        let letters = Letters { color: faded(color, alpha), font, align, baseline, x, y, angle, outline };
        self.put(Shape::Text { text: from..self.text.len(), letters });
    }

    pub fn write(&mut self, text: &str, x: f64, y: f64) {
        let color = if let Paint::Color(color) = self.pen.fill { color } else { BLACK };
        self.letters(text, x, y, color, None);
    }

    pub fn outline(&mut self, text: &str, x: f64, y: f64) {
        let Pen { stroke, width, .. } = self.pen;
        self.letters(text, x, y, stroke, Some(width));
    }

    /// The soft shadow of a box, fading over `blur`.
    pub fn shadow(&mut self, x: f64, y: f64, w: f64, h: f64, blur: f64, color: Color) {
        let area = [x + self.pen.x, y + self.pen.y, w, h];
        self.put(Shape::Shadow { area, blur, color: faded(color, self.pen.alpha) });
    }

    pub fn picture(&mut self, source: &str, x: f64, y: f64, w: f64, h: f64) {
        let from = self.text.len();
        self.text.push_str(source);
        let (x, y, alpha) = (x + self.pen.x, y + self.pen.y, self.pen.alpha);
        self.put(Shape::Picture { source: from..self.text.len(), x, y, w, h, alpha });
    }
}
