//! Small dialogs that ask for a few things and hand over the answers together.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::menu::any_color;
use crate::widgets::{View, button, check, dialog, foot, input, labelled, note, primary, select, title};
use std::rc::Rc;
use tickr_base::color::Color;
use tickr_ui::{DragPhase, Key, Mods, Palette, Rect, column, drawing, row, text};

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Words(String),
    /// One of these names.
    One(Vec<String>, usize),
    Color(Color),
    /// Any of these names.
    Any(Vec<String>, Vec<bool>),
}

impl Value {
    pub fn words(&self) -> &str {
        match self {
            Value::Words(words) => words.trim(),
            Value::One(names, at) => &names[*at],
            _ => "",
        }
    }

    pub fn one(names: &[&str], chosen: &str) -> Value {
        let at = names.iter().position(|n| *n == chosen).unwrap_or(0);
        Value::One(names.iter().map(|n| n.to_string()).collect(), at)
    }

    pub fn at(&self) -> usize {
        if let Value::One(_, at) = self { *at } else { 0 }
    }

    pub fn color(&self) -> Option<Color> {
        if let Value::Color(color) = self { Some(*color) } else { None }
    }
}

type Done = Rc<dyn Fn(&mut App, &[Value])>;

pub struct Prompt {
    title: String,
    fields: Vec<(String, Value)>,
    action: String,
    note: String,
    done: Done,
}

fn titled(name: &str) -> String {
    let mut letters = name.chars();
    letters.next().map_or(String::new(), |first| first.to_uppercase().chain(letters).collect())
}

/// Closes the dialog and hands over what was written in it.
fn finish(app: &mut App) {
    let answers =
        app.with(|d: &mut Prompt, _| (d.done.clone(), d.fields.iter().map(|f| f.1.clone()).collect::<Vec<_>>()));
    app.close_dialog();
    if let Some((done, answers)) = answers {
        done(app, &answers);
    }
}

impl Dialog for Prompt {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let field = |(k, (name, value)): (usize, &(String, Value))| {
            let id = format!("prompt:{k}");
            let own = match value {
                Value::Words(words) => {
                    let typed = input(p, &id, words, move |app, words| {
                        app.with(|d: &mut Prompt, _| d.fields[k].1 = Value::Words(words.to_string()));
                    });
                    typed.submit(act(finish)).when(k == 0, tickr_ui::Node::focused)
                }
                Value::One(names, at) => {
                    let all = names.iter().enumerate().map(|(n, name)| (n, titled(name))).collect();
                    select(p, &id, all, at, move |app, n| {
                        app.with(|d: &mut Prompt, _| {
                            if let Value::One(_, at) = &mut d.fields[k].1 {
                                *at = n;
                            }
                        });
                    })
                }
                Value::Color(color) => row().child(color_button(p, *color, move |app, color| {
                    app.with(|d: &mut Prompt, _| d.fields[k].1 = Value::Color(color));
                })),
                Value::Any(names, is_on) => {
                    let one = |(n, name): (usize, &String)| {
                        check(p, titled(name), is_on[n], move |app, on| {
                            app.with(|d: &mut Prompt, _| {
                                if let Value::Any(_, all) = &mut d.fields[k].1 {
                                    all[n] = on;
                                }
                            });
                        })
                    };
                    row().wraps().gap(12.0).children(names.iter().enumerate().map(one))
                }
            };
            if name.is_empty() { own } else { labelled(p, name, 100.0, own) }
        };
        let buttons = vec![button(p, "Cancel", act(App::close_dialog)), primary(p, self.action.clone(), act(finish))];
        let words = (!self.note.is_empty()).then(|| note(p, self.note.clone()));
        dialog(p, 380.0)
            .pad(16.0)
            .gap(12.0)
            .child(title(self.title.clone()))
            .maybe(words)
            .children(self.fields.iter().enumerate().map(field))
            .child(foot(None, buttons))
    }

    fn key(&mut self, _app: &mut App, _key: &Key, _mods: Mods) -> bool {
        false
    }
}

impl App {
    /// Asks for one line of words. Nothing is done when it is left empty.
    pub fn ask_words(&mut self, title: &str, value: &str, action: &str, done: impl Fn(&mut App, &str) + 'static) {
        let done = move |app: &mut App, all: &[Value]| {
            if !all[0].words().is_empty() {
                done(app, all[0].words());
            }
        };
        self.ask_fields(title, vec![(String::new(), Value::Words(value.to_string()))], action, "", done);
    }

    pub fn ask_fields(
        &mut self,
        title: &str,
        fields: Vec<(String, Value)>,
        action: &str,
        note: &str,
        done: impl Fn(&mut App, &[Value]) + 'static,
    ) {
        let (title, action, note) = (title.to_string(), action.to_string(), note.to_string());
        self.open(Prompt { title, fields, action, note, done: Rc::new(done) });
    }

    pub fn ask_sure(&mut self, title: &str, note: &str, action: &str, done: impl Fn(&mut App) + 'static) {
        self.ask_fields(title, Vec::new(), action, note, move |app, _| done(app));
    }
}

/// A colour as a field of light and a strip of hues, and as the six digits that name it.
pub struct ColorDialog {
    hue: f64,
    strength: f64,
    value: f64,
    digits: String,
    recent: Vec<Color>,
    done: Rc<dyn Fn(&mut App, Color)>,
}

fn of_hue(hue: f64, strength: f64, value: f64) -> Color {
    let part = |n: f64| {
        let k = (n + hue / 60.0) % 6.0;
        let v = value - value * strength * k.min(4.0 - k).clamp(0.0, 1.0);
        (v * 255.0).round() as u32
    };
    Color::rgb(part(5.0) << 16 | part(3.0) << 8 | part(1.0))
}

fn to_hue(color: Color) -> (f64, f64, f64) {
    let [r, g, b, _] = color.0.to_be_bytes().map(|v| f64::from(v) / 255.0);
    let (most, least) = (r.max(g).max(b), r.min(g).min(b));
    let span = most - least;
    let hue = if span == 0.0 {
        0.0
    } else if most == r {
        60.0 * ((g - b) / span).rem_euclid(6.0)
    } else if most == g {
        60.0 * ((b - r) / span + 2.0)
    } else {
        60.0 * ((r - g) / span + 4.0)
    };
    (hue, if most == 0.0 { 0.0 } else { span / most }, most)
}

pub fn hex(color: Color) -> String {
    format!("#{:06x}", color.0 >> 8)
}

pub fn read_color(text: &str) -> Option<Color> {
    let digits = text.trim().trim_start_matches('#');
    (digits.len() == 6).then(|| u32::from_str_radix(digits, 16).ok().map(Color::rgb))?
}

impl ColorDialog {
    fn color(&self) -> Color {
        of_hue(self.hue, self.strength, self.value)
    }

    fn renamed(&mut self) {
        self.digits = hex(self.color());
    }
}

const FIELD: (f64, f64) = (228.0, 150.0);

impl Dialog for ColorDialog {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let (hue, strength, value) = (self.hue, self.strength, self.value);
        let field = drawing(move |c, area: Rect, _| {
            const STEPS: usize = 38;
            let (w, h) = (area.w / STEPS as f64, area.h / 25.0);
            for column in 0..STEPS {
                for line in 0..25 {
                    let (s, v) = ((column as f64 + 0.5) / STEPS as f64, 1.0 - (f64::from(line) + 0.5) / 25.0);
                    c.fill_with(of_hue(hue, s, v));
                    c.rect(area.x + column as f64 * w, area.y + f64::from(line) * h, w + 0.5, h + 0.5);
                }
            }
            let (x, y) = (area.x + strength * area.w, area.y + (1.0 - value) * area.h);
            for (r, color) in [(6.0, Color::rgb(0)), (5.0, Color::rgb(0xffffff))] {
                (c.pen.stroke, c.pen.width) = (color, 1.5);
                c.begin();
                c.circle(x, y, r);
                c.stroke();
            }
        });
        let strip = drawing(move |c, area: Rect, _| {
            let w = area.w / 72.0;
            for k in 0..72 {
                c.fill_with(of_hue(f64::from(k) * 5.0, 1.0, 1.0));
                c.rect(area.x + f64::from(k) * w, area.y, w + 0.5, area.h);
            }
            (c.pen.stroke, c.pen.width) = (Color::rgb(0xffffff), 2.0);
            c.stroke_rect(area.x + hue / 360.0 * area.w - 3.0, area.y + 1.0, 6.0, area.h - 2.0);
        });
        let held = |d: &tickr_ui::Drag| d.phase != DragPhase::End;
        let field = field.width(FIELD.0).height(FIELD.1).cursor(tickr_ui::Cursor::Cross).drag(move |d| {
            held(&d).then(|| {
                on(move |own: &mut ColorDialog, _| {
                    own.strength = (d.x / d.area.w).clamp(0.0, 1.0);
                    own.value = 1.0 - (d.y / d.area.h).clamp(0.0, 1.0);
                    own.renamed();
                })
            })
        });
        let strip = strip.width(FIELD.0).height(16.0).cursor(tickr_ui::Cursor::Cross).drag(move |d| {
            held(&d).then(|| {
                on(move |own: &mut ColorDialog, _| {
                    own.hue = (d.x / d.area.w).clamp(0.0, 0.999) * 360.0;
                    own.renamed();
                })
            })
        });
        let typed = input(p, "color:digits", &self.digits, |app, words| {
            app.with(|own: &mut ColorDialog, _| {
                own.digits = words.to_string();
                if let Some(color) = read_color(words) {
                    (own.hue, own.strength, own.value) = to_hue(color);
                }
            });
        });
        let done = act(|app| {
            let chosen = app.with(|d: &mut ColorDialog, _| (d.done.clone(), d.color()));
            app.close_dialog();
            if let Some((done, color)) = chosen {
                done(app, color);
            }
        });
        let shown = row().width(32.0).height(32.0).round(6.0).back(self.color()).ring(p.border);
        let swatch = |color: &Color| {
            let color = *color;
            let pick = on(move |own: &mut ColorDialog, _| {
                (own.hue, own.strength, own.value) = to_hue(color);
                own.renamed();
            });
            row().width(20.0).height(20.0).round(10.0).back(color).ring(p.border).hint(hex(color)).press(pick)
        };
        dialog(p, FIELD.0 + 32.0)
            .pad(16.0)
            .gap(10.0)
            .child(title("Color"))
            .child(field)
            .child(strip)
            .child(row().gap(5.0).children(self.recent.iter().map(swatch)))
            .child(row().gap(8.0).child(shown).child(typed.code().grow().submit(done.clone())))
            .child(foot(None, vec![button(p, "Cancel", act(App::close_dialog)), primary(p, "Use", done)]))
    }

    fn top(&self) -> Option<f64> {
        None
    }
}

/// The colours to begin with when one is chosen.
pub const COLORS: [u32; 9] = [0x8a93a3, 0xef4f5f, 0xf0883e, 0xf0b429, 0x26b67f, 0x3fb6c6, 0x4c8dff, 0xa78bfa, 0xe05fa0];

impl App {
    pub fn choose_color(&mut self, from: Color, done: impl Fn(&mut App, Color) + 'static) {
        let (hue, strength, value) = to_hue(from);
        let recent = COLORS.map(Color::rgb).to_vec();
        self.open(ColorDialog { hue, strength, value, digits: hex(from), recent, done: Rc::new(done) });
    }
}

/// Shows a colour and lets another be chosen for it.
pub fn color_button(p: &Palette, color: Color, set: impl Fn(&mut App, Color) + 'static) -> View {
    let set = Rc::new(set);
    let choose = act(move |app| {
        let set = set.clone();
        app.choose_color(color, move |app, color| set(app, color));
    });
    row().width(44.0).height(26.0).round(6.0).back(color).ring(p.field).hint(hex(color)).press(choose)
}

/// A colour that isn't chosen, which shows what it usually is.
pub fn unset_color(p: &Palette, set: impl Fn(&mut App, Color) + 'static) -> View {
    let set = Rc::new(set);
    let choose = act(move |app| {
        let set = set.clone();
        app.choose_color(Color::rgb(COLORS[6]), move |app, color| set(app, color));
    });
    row().width(26.0).height(26.0).centered().round(13.0).ring(p.border).child(any_color(18.0)).press(choose)
}

/// Asks for a file, by its name and by walking through folders.
pub struct FileDialog {
    title: String,
    folder: std::path::PathBuf,
    kinds: &'static [&'static str],
    typed: String,
    entries: Vec<(String, bool)>,
    done: Rc<dyn Fn(&mut App, &std::path::Path)>,
}

fn entries(folder: &std::path::Path, kinds: &[&str]) -> Vec<(String, bool)> {
    let Ok(all) = std::fs::read_dir(folder) else { return Vec::new() };
    let is_kind = |name: &str| {
        let own = name.rsplit_once('.').map_or(String::new(), |(_, end)| end.to_lowercase());
        kinds.contains(&own.as_str())
    };
    let entry = |e: std::io::Result<std::fs::DirEntry>| {
        let path = e.ok()?.path();
        let name = path.file_name()?.to_str()?.to_string();
        let is_folder = path.is_dir();
        (!name.starts_with('.') && (is_folder || is_kind(&name))).then_some((name, is_folder))
    };
    let mut out: Vec<(String, bool)> = all.filter_map(entry).collect();
    out.sort_by_key(|(name, is_folder)| (!is_folder, name.to_lowercase()));
    out
}

impl FileDialog {
    fn go(&mut self, folder: std::path::PathBuf) {
        self.entries = entries(&folder, self.kinds);
        self.folder = folder;
        self.typed.clear();
    }

    /// Opens a folder, or takes a file.
    fn choose(&mut self, app: &mut App, name: &str) {
        let path = self.folder.join(name);
        if path.is_dir() {
            self.go(path);
            app.wants.push(crate::app::Want::ScrollTo("files", 0.0));
        } else if path.is_file() {
            app.close_dialog();
            (self.done.clone())(app, &path);
        } else {
            app.toast("There is no such file", &path.to_string_lossy());
        }
    }
}

impl Dialog for FileDialog {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let up = self.folder.parent().map(|parent| {
            let parent = parent.to_path_buf();
            button(p, "Up", on(move |d: &mut FileDialog, _| d.go(parent.clone())))
        });
        let words = text(self.folder.to_string_lossy().to_string()).size(12.0).color(p.muted).shrink();
        let shown: Vec<(String, bool)> = {
            let wanted = self.typed.to_lowercase();
            let is_path = self.typed.contains('/');
            self.entries.iter().filter(|(n, _)| is_path || n.to_lowercase().contains(&wanted)).cloned().collect()
        };
        let (hover, muted) = (p.hover, p.muted);
        let count = shown.len();
        let line = move |k: usize| {
            let (name, is_folder) = shown[k].clone();
            let label = if is_folder { format!("{name}/") } else { name.clone() };
            let own =
                row().height(30.0).pad_xy(10.0, 0.0).round(6.0).hover_back(hover).when(is_folder, |n| n.color(muted));
            own.child(text(label).shrink()).press(on(move |d: &mut FileDialog, app| d.choose(app, &name)))
        };
        let typed = input(p, "file:name", &self.typed, |app, words| {
            app.with(|d: &mut FileDialog, _| d.typed = words.to_string());
        });
        let enter = on(|d: &mut FileDialog, app| {
            let wanted = d.typed.to_lowercase();
            let only = d.entries.iter().find(|(n, _)| n.to_lowercase().contains(&wanted)).map(|(n, _)| n.clone());
            let name = if d.folder.join(&d.typed).exists() { Some(d.typed.clone()) } else { only };
            if let Some(name) = name.filter(|_| !d.typed.is_empty()) {
                d.choose(app, &name);
            }
        });
        let list = tickr_ui::scroll("files", column().child(tickr_ui::list(count, 30.0, line))).height(300.0);
        let empty = (count == 0).then(|| note(p, format!("No {} files here.", self.kinds.join(", "))));
        dialog(p, 480.0)
            .pad(16.0)
            .gap(10.0)
            .child(title(self.title.clone()))
            .child(row().gap(8.0).maybe(up).child(words))
            .child(typed.placeholder("Search, or type a path").focused().submit(enter))
            .maybe(empty)
            .child(list)
            .child(foot(None, vec![button(p, "Cancel", act(App::close_dialog))]))
    }
}

/// A folder of the person's own, as the desktop names it.
pub fn user_folder(name: &str, usual: &str) -> std::path::PathBuf {
    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".to_string()));
    if let Ok(path) = std::env::var(name) {
        return path.into();
    }
    let config = std::env::var("XDG_CONFIG_HOME").map_or_else(|_| home.join(".config"), Into::into);
    let all = std::fs::read_to_string(config.join("user-dirs.dirs")).unwrap_or_default();
    let line = all.lines().find_map(|l| l.strip_prefix(name)?.strip_prefix("=\"")?.strip_suffix('"'));
    let named = line.map(|l| l.strip_prefix("$HOME/").map_or_else(|| l.into(), |rest| home.join(rest)));
    named.filter(|path: &std::path::PathBuf| path.is_dir()).unwrap_or_else(|| {
        let folder = home.join(usual);
        if folder.is_dir() { folder } else { home }
    })
}

impl App {
    pub fn ask_file(
        &mut self,
        title: &str,
        kinds: &'static [&'static str],
        folder: std::path::PathBuf,
        done: impl Fn(&mut App, &std::path::Path) + 'static,
    ) {
        let entries = entries(&folder, kinds);
        let (title, typed) = (title.to_string(), String::new());
        self.open(FileDialog { title, folder, kinds, typed, entries, done: Rc::new(done) });
    }

    /// Puts a file with the person's downloads and says where it is.
    pub fn save_file(&mut self, name: &str, content: Vec<u8>) {
        let folder = user_folder("XDG_DOWNLOAD_DIR", "Downloads");
        let (stem, end) = name.rsplit_once('.').map_or((name, String::new()), |(a, b)| (a, format!(".{b}")));
        let numbered = |n: usize| folder.join(if n == 0 { name.to_string() } else { format!("{stem} ({n}){end}") });
        let path = (0..).map(numbered).find(|path| !path.exists()).unwrap_or_else(|| numbered(0));
        self.mail.ask(
            move || (std::fs::write(&path, content).map_err(|e| e.to_string()), path),
            |app, (done, path)| match done {
                Ok(()) => {
                    let folder = path.parent().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
                    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                    app.toast_opening(&format!("Saved {name}"), &format!("In {folder}"), move |_| {
                        crate::alerting::run_apart("xdg-open", &[&folder]);
                    });
                }
                Err(e) => app.toast("Couldn’t save the file", &e),
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_color_is_the_same_after_going_through_its_hue() {
        for digits in ["#ef4f5f", "#26b67f", "#4c8dff", "#8a93a3", "#000000", "#ffffff", "#f0b429"] {
            let color = read_color(digits).expect("a colour");
            let (h, s, v) = to_hue(color);
            assert_eq!(hex(of_hue(h, s, v)), digits);
        }
        assert_eq!(read_color("#12345"), None);
    }
}
