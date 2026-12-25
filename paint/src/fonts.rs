//! Letters: how wide text is, which shapes it is written with, and those shapes as pixels.

use cosmic_text::fontdb::{Database, ID, Source};
use cosmic_text::{
    Attrs, AttrsList, CacheKey, CacheKeyFlags, Command, Family, FeatureTag, FontFeatures, FontSystem, Shaping,
    SubpixelBin, SwashCache, SwashContent, Weight as Heft, Wrap,
};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use tickr_marks::{Face, Font, Measure, Weight};

const LATIN: &[u8] = include_bytes!("../fonts/inter-latin.ttf");
const LATIN_MORE: &[u8] = include_bytes!("../fonts/inter-latin-ext.ttf");
const FAMILY: &str = "Inter";
/// Texts are measured at one size and scaled, as their letters keep their proportions.
const MEASURED: f32 = 64.0;
/// Where letters stand in their line, in parts of their size: how far Inter's reach up and down.
const ASCENT: f64 = 0.968_75;
const DESCENT: f64 = 0.241_21;
const MOST_LINES: usize = 20_000;

/// How far below a line's top, middle or bottom its letters stand.
pub fn baseline_drop(baseline: tickr_marks::Baseline, size: f64) -> f64 {
    // The square that a browser puts letters in: their reach, brought to a height of one size.
    let up = ASCENT / (ASCENT + DESCENT);
    let drop = match baseline {
        tickr_marks::Baseline::Top => up,
        tickr_marks::Baseline::Middle => up - 0.5,
        tickr_marks::Baseline::Alphabetic => 0.0,
        tickr_marks::Baseline::Bottom => up - 1.0,
    };
    drop * size
}

/// Where a line's letters stand when it is centred in a row, measured from the row's middle.
pub fn row_drop(size: f64) -> f64 {
    (ASCENT - DESCENT) / 2.0 * size
}

/// One letter of a line, at the size lines are measured at.
#[derive(Clone, Copy, Debug)]
pub struct Glyph {
    font: ID,
    id: u16,
    heft: Heft,
    x: f32,
    y: f32,
    /// Which bytes of the text it stands for, and where those begin and end across the line.
    pub start: usize,
    pub end: usize,
    pub left: f32,
    pub right: f32,
}

#[derive(Clone, Debug, Default)]
pub struct Line {
    pub glyphs: Vec<Glyph>,
    width: f32,
}

impl Line {
    pub fn width(&self, size: f64) -> f64 {
        f64::from(self.width / MEASURED) * size
    }

    /// Where a place in the text is across the line.
    pub fn x_of(&self, byte: usize, size: f64) -> f64 {
        let own = self.glyphs.iter().find(|g| byte < g.end);
        let x = own.map_or(self.width, |g| {
            let part = byte.saturating_sub(g.start) as f32 / (g.end - g.start).max(1) as f32;
            g.left + (g.right - g.left) * part
        });
        f64::from(x / MEASURED) * size
    }

    /// The place in the text nearest to a place across the line.
    pub fn byte_at(&self, x: f64, size: f64) -> usize {
        let x = (x / size) as f32 * MEASURED;
        let own = self.glyphs.iter().find(|g| x < (g.left + g.right) / 2.0);
        own.map_or_else(|| self.glyphs.last().map_or(0, |g| g.end), |g| g.start)
    }
}

/// The pixels of a letter: how strongly each is covered, or their colours for one that has its own.
#[derive(Clone, Debug, Default)]
pub struct Letter {
    pub left: i32,
    pub top: i32,
    pub width: usize,
    pub height: usize,
    pub coverage: Vec<u8>,
    pub colors: Vec<u32>,
}

type LineKey = (Weight, Face);

struct Inner {
    system: FontSystem,
    drawn: SwashCache,
    lines: HashMap<LineKey, HashMap<Box<str>, Arc<Line>>>,
    count: usize,
    letters: HashMap<CacheKey, Arc<Letter>>,
    has_others: bool,
    /// The font this computer uses for everything, once it was looked for.
    system_name: Option<String>,
    uses_system: bool,
}

/// Every font there is. Inter is always here; the others are looked for once a text needs them.
pub struct Fonts {
    inner: Mutex<Inner>,
}

impl Default for Fonts {
    fn default() -> Fonts {
        Fonts::new()
    }
}

fn heft(weight: Weight) -> Heft {
    Heft(match weight {
        Weight::Regular => 400,
        Weight::Bold => 600,
        Weight::Heavy => 650,
    })
}

fn premultiplied(rgba: &[u8]) -> u32 {
    let part = |k: usize| u32::from(rgba[k]) * u32::from(rgba[3]) / 255;
    u32::from(rgba[3]) << 24 | part(0) << 16 | part(1) << 8 | part(2)
}

fn own_fonts() -> Database {
    let mut db = Database::new();
    db.load_font_data(LATIN.to_vec());
    db.load_font_data(LATIN_MORE.to_vec());
    db.set_sans_serif_family(FAMILY);
    db
}

/// Every font of this computer after Inter's own, so that those keep their numbers.
struct Others {
    db: Database,
    /// The one this computer uses for everything.
    system_name: Option<String>,
    /// One that is ready, as making it takes longer than a picture may.
    spare: Mutex<Option<FontSystem>>,
}

static OTHERS: OnceLock<Others> = OnceLock::new();

/// What texts here are likely to need another font for.
const WARM_UP: &str = "≈→▲⌘日한";

fn system_of(db: Database) -> FontSystem {
    FontSystem::new_with_locale_and_db("en-US".to_string(), db)
}

/// The font this computer is set to use for a kind of text. Its rules are too many to follow here, so it is asked.
fn chosen(kind: &str) -> Option<String> {
    let said = std::process::Command::new("fc-match").args(["-f", "%{family[0]}", kind]).output().ok()?;
    String::from_utf8(said.stdout).ok().filter(|name| said.status.success() && !name.is_empty())
}

fn find_others() -> Others {
    let mut found = Database::new();
    found.load_system_fonts();
    let monospace = chosen("monospace").unwrap_or_else(|| found.family_name(&Family::Monospace).to_string());
    let usual = chosen("sans-serif").unwrap_or_else(|| found.family_name(&Family::SansSerif).to_string());
    let sources: Vec<Source> = found.faces().map(|f| f.source.clone()).collect();
    let mut db = own_fonts();
    let mut seen = std::collections::HashSet::new();
    for source in sources {
        if let Source::File(path) | Source::SharedFile(path, _) = &source
            && seen.insert(path.clone())
        {
            // One that can't be read is one less to fall back on.
            let _ = db.load_font_file(path);
        }
    }
    let has = |name: &str| db.faces().any(|f| f.families.iter().any(|(own, _)| own == name));
    let known = ["JetBrainsMono Nerd Font", "JetBrains Mono", "Noto Sans Mono", "DejaVu Sans Mono", "Liberation Mono"];
    let code = [monospace.as_str()].into_iter().chain(known).find(|name| has(name)).map(str::to_string);
    let sans = [usual.as_str(), "Noto Sans", "DejaVu Sans", "Liberation Sans", "Cantarell", "Ubuntu"];
    let sans = sans.into_iter().find(|name| has(name)).map(str::to_string);
    if let Some(code) = code {
        db.set_monospace_family(code);
    }
    let mut spare = system_of(db.clone());
    for family in [Family::Name(FAMILY), Family::Monospace] {
        for weight in [Weight::Regular, Weight::Bold] {
            let attrs = AttrsList::new(&Attrs::new().family(family).weight(heft(weight)));
            cosmic_text::ShapeLine::new(&mut spare, WARM_UP, &attrs, Shaping::Advanced, 4);
        }
    }
    Others { db, system_name: sans, spare: Mutex::new(Some(spare)) }
}

impl Inner {
    fn attrs(&self, face: Face, weight: Weight) -> Attrs<'_> {
        let mut features = FontFeatures::new();
        if face == Face::Figures {
            features.enable(FeatureTag::new(b"tnum"));
        }
        let own = self.system_name.as_deref().filter(|_| self.uses_system).unwrap_or(FAMILY);
        let family = if face == Face::Code { Family::Monospace } else { Family::Name(own) };
        Attrs::new().family(family).weight(heft(weight)).font_features(features)
    }

    /// Takes over the fonts of this computer, for letters that Inter doesn't have.
    fn load_others(&mut self) {
        if std::mem::replace(&mut self.has_others, true) {
            return;
        }
        let others = OTHERS.get_or_init(find_others);
        let spare = others.spare.lock().unwrap_or_else(|e| e.into_inner()).take();
        self.system = spare.unwrap_or_else(|| system_of(others.db.clone()));
        self.system_name = others.system_name.clone();
        // Some lines were shaped without them and miss letters.
        self.lines.values_mut().for_each(|own| own.retain(|_, line| line.glyphs.iter().all(|g| g.id != 0)));
        self.count = self.lines.values().map(HashMap::len).sum();
    }

    fn line(&mut self, text: &str, font: Font) -> Arc<Line> {
        let key = (font.weight, font.face);
        if let Some(line) = self.lines.get(&key).and_then(|own| own.get(text)) {
            return line.clone();
        }
        if font.face == Face::Code {
            self.load_others();
        }
        let mut line = self.shape(text, font);
        if line.glyphs.iter().any(|g| g.id == 0) && !self.has_others {
            self.load_others();
            line = self.shape(text, font);
        }
        if self.count >= MOST_LINES {
            self.lines.clear();
            self.count = 0;
        }
        self.count += 1;
        let line = Arc::new(line);
        self.lines.entry(key).or_default().insert(text.into(), line.clone());
        line
    }

    fn shape(&mut self, text: &str, font: Font) -> Line {
        let attrs = AttrsList::new(&self.attrs(font.face, font.weight));
        let shaped = cosmic_text::ShapeLine::new(&mut self.system, text, &attrs, Shaping::Advanced, 4);
        let laid = shaped.layout(MEASURED, None, Wrap::None, None, None, cosmic_text::Hinting::Disabled);
        let glyph = |g: &cosmic_text::LayoutGlyph| Glyph {
            font: g.font_id,
            id: g.glyph_id,
            heft: g.font_weight,
            x: g.x + g.x_offset * g.font_size,
            y: g.y - g.y_offset * g.font_size,
            start: g.start,
            end: g.end,
            left: g.x,
            right: g.x + g.w,
        };
        let mut line = Line::default();
        for part in &laid {
            line.glyphs.extend(part.glyphs.iter().map(glyph));
            line.width = line.width.max(part.w);
        }
        line
    }

    fn letter(&mut self, key: CacheKey) -> Arc<Letter> {
        if let Some(letter) = self.letters.get(&key) {
            return letter.clone();
        }
        let image = self.drawn.get_image_uncached(&mut self.system, key);
        let letter = image.map_or_else(Letter::default, |image| {
            let place = image.placement;
            let has_colors = image.content == SwashContent::Color;
            let colors = if has_colors { image.data.as_chunks::<4>().0 } else { &[] };
            Letter {
                left: place.left,
                top: place.top,
                width: place.width as usize,
                height: place.height as usize,
                colors: colors.iter().map(|c| premultiplied(c)).collect(),
                coverage: if has_colors { Vec::new() } else { image.data },
            }
        });
        let letter = Arc::new(letter);
        self.letters.insert(key, letter.clone());
        letter
    }
}

fn key_of(g: &Glyph, size: f32, x: SubpixelBin, y: SubpixelBin) -> CacheKey {
    CacheKey {
        font_id: g.font,
        glyph_id: g.id,
        font_size_bits: size.to_bits(),
        x_bin: x,
        y_bin: y,
        font_weight: g.heft,
        flags: CacheKeyFlags::DISABLE_HINTING,
    }
}

impl Fonts {
    pub fn new() -> Fonts {
        let system = system_of(own_fonts());
        let (lines, letters) = (HashMap::new(), HashMap::new());
        let inner = Inner {
            system,
            drawn: SwashCache::new(),
            lines,
            count: 0,
            letters,
            has_others: false,
            system_name: None,
            uses_system: false,
        };
        Fonts { inner: Mutex::new(inner) }
    }

    /// Looks for the fonts of this computer now, which takes a while, so that they are there when a letter needs them.
    pub fn prepare() {
        OTHERS.get_or_init(find_others);
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Writes everything in the font this computer uses, or in Inter again.
    pub fn use_system(&self, is_on: bool) {
        let mut inner = self.lock();
        if is_on {
            inner.load_others();
        }
        inner.uses_system = is_on;
        inner.lines.clear();
        inner.count = 0;
    }

    /// The font this computer uses, once it was looked for.
    pub fn system_name(&self) -> Option<String> {
        self.lock().system_name.clone()
    }

    pub fn line(&self, text: &str, font: Font) -> Arc<Line> {
        self.lock().line(text, font)
    }

    /// Calls `put` with every letter of a line that begins at a place, in pixels of the display, and where it goes.
    pub fn letters(&self, line: &Line, size: f32, x: f32, y: f32, mut put: impl FnMut(i32, i32, &Letter)) {
        let mut inner = self.lock();
        let share = size / MEASURED;
        let y = y.round();
        for g in &line.glyphs {
            let (left, bin) = SubpixelBin::new(x + g.x * share);
            let letter = inner.letter(key_of(g, size, bin, SubpixelBin::Zero));
            if letter.width > 0 {
                put(left + letter.left, (y + g.y * share).round() as i32 - letter.top, &letter);
            }
        }
    }

    /// Calls `put` with the outline of every letter of a line, and where across the line it begins.
    pub(crate) fn outlines(&self, line: &Line, size: f32, mut put: impl FnMut(f32, f32, &[Command])) {
        let mut inner = self.lock();
        let share = size / MEASURED;
        for g in &line.glyphs {
            let key = key_of(g, size, SubpixelBin::Zero, SubpixelBin::Zero);
            let Inner { system, drawn, .. } = &mut *inner;
            if let Some(outline) = drawn.get_outline_commands(system, key) {
                put(g.x * share, g.y * share, outline);
            }
        }
    }
}

impl Measure for Fonts {
    fn width(&self, text: &str, font: Font) -> f64 {
        self.line(text, font).width(font.size)
    }
}
