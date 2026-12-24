//! Fields that are typed in.

use crate::layout::{FIELD_HEIGHT, LINE_HEIGHT};
use std::borrow::Cow;
use std::rc::Rc;
use tickr_marks::Font;
use tickr_paint::{Fonts, Line};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FieldKind {
    #[default]
    Line,
    Secret,
    /// As many lines as one likes.
    Lines,
}

pub struct Field<M> {
    pub(crate) value: String,
    pub(crate) change: Rc<dyn Fn(String) -> M>,
    pub(crate) submit: Option<M>,
    pub(crate) placeholder: Cow<'static, str>,
    pub(crate) kind: FieldKind,
    pub(crate) takes_focus: bool,
}

impl<M> Field<M> {
    pub(crate) fn new(value: String, change: Rc<dyn Fn(String) -> M>) -> Field<M> {
        let (submit, placeholder, kind) = (None, Cow::Borrowed(""), FieldKind::Line);
        Field { value, change, submit, placeholder, kind, takes_focus: false }
    }

    pub(crate) fn size(&self, _fonts: &Fonts, font: Font, room: f64) -> (f64, f64) {
        let lines = if self.kind == FieldKind::Lines { self.value.split('\n').count() as f64 } else { 1.0 };
        let h = (lines * line_step(font)).max(FIELD_HEIGHT);
        (room.min(160.0), h)
    }
}

/// How far apart the lines of a field are.
pub(crate) fn line_step(font: Font) -> f64 {
    (font.size * LINE_HEIGHT).round()
}

pub(crate) const FIELD_PAD: f64 = 8.0;

/// What is done to the text of a field.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Move {
    Left,
    Right,
    WordLeft,
    WordRight,
    Up,
    Down,
    LineStart,
    LineEnd,
    Start,
    End,
}

/// The text being typed in, and where in it.
#[derive(Clone, Debug, Default)]
pub(crate) struct Typing {
    pub text: String,
    pub caret: usize,
    /// The other end of what is selected.
    pub anchor: usize,
    /// How far the text is moved so that the caret is in sight.
    pub scrolled: (f64, f64),
    undone: Vec<(String, usize)>,
    redone: Vec<(String, usize)>,
    /// Whether the last change was one letter typed, which the next one adds to.
    is_run: bool,
}

const MOST_UNDONE: usize = 200;

impl Typing {
    /// How it is with more words where the caret is, for as long as those aren't sure.
    pub fn with(&self, words: &str) -> Typing {
        let mut out = self.clone();
        out.insert(words);
        out
    }

    pub fn new(text: &str, takes_all: bool) -> Typing {
        let anchor = if takes_all { 0 } else { text.len() };
        Typing { text: text.to_string(), caret: text.len(), anchor, ..Typing::default() }
    }

    /// The text was changed from outside.
    pub fn set(&mut self, text: &str) {
        if self.text != text {
            let was_all = self.selection() == (0, self.text.len()) && !self.text.is_empty();
            *self = Typing::new(text, was_all);
        }
    }

    pub fn selection(&self) -> (usize, usize) {
        (self.caret.min(self.anchor), self.caret.max(self.anchor))
    }

    pub fn selected(&self) -> &str {
        let (from, to) = self.selection();
        &self.text[from..to]
    }

    fn before(&self, at: usize) -> usize {
        self.text[..at].char_indices().next_back().map_or(0, |(k, _)| k)
    }

    fn after(&self, at: usize) -> usize {
        self.text[at..].chars().next().map_or(at, |c| at + c.len_utf8())
    }

    fn word_before(&self, at: usize) -> usize {
        let head = self.text[..at].trim_end_matches(|c: char| !c.is_alphanumeric() && c != '\n');
        head.trim_end_matches(|c: char| c.is_alphanumeric() || c == '_').len()
    }

    fn word_after(&self, at: usize) -> usize {
        let tail = &self.text[at..];
        let rest = tail.trim_start_matches(|c: char| c.is_alphanumeric() || c == '_');
        self.text.len() - rest.trim_start_matches(|c: char| !c.is_alphanumeric() && c != '\n').len()
    }

    fn line_start(&self, at: usize) -> usize {
        self.text[..at].rfind('\n').map_or(0, |k| k + 1)
    }

    fn line_end(&self, at: usize) -> usize {
        self.text[at..].find('\n').map_or(self.text.len(), |k| at + k)
    }

    pub fn go(&mut self, by: Move, selects: bool) {
        let (from, to) = self.selection();
        let has_selection = from != to && !selects;
        let at = self.caret;
        self.caret = match by {
            Move::Left if has_selection => from,
            Move::Right if has_selection => to,
            Move::Left => self.before(at),
            Move::Right => self.after(at),
            Move::WordLeft => self.word_before(at),
            Move::WordRight => self.word_after(at),
            Move::LineStart => self.line_start(at),
            Move::LineEnd => self.line_end(at),
            Move::Start => 0,
            Move::End => self.text.len(),
            Move::Up | Move::Down => {
                let start = self.line_start(at);
                let column = self.text[start..at].chars().count();
                let line = if by == Move::Up {
                    start.checked_sub(1).map(|end| (self.line_start(end), end))
                } else {
                    let end = self.line_end(at);
                    (end < self.text.len()).then(|| (end + 1, self.line_end(end + 1)))
                };
                let edge = if by == Move::Up { 0 } else { self.text.len() };
                line.map_or(edge, |(from, to)| {
                    self.text[from..to].char_indices().nth(column).map_or(to, |(k, _)| from + k)
                })
            }
        };
        if !selects {
            self.anchor = self.caret;
        }
        self.is_run = false;
    }

    pub fn select_all(&mut self) {
        (self.anchor, self.caret) = (0, self.text.len());
    }

    pub fn select_word(&mut self, at: usize) {
        let is_word = |c: char| c.is_alphanumeric() || c == '_' || c == '.';
        self.anchor = self.text[..at].trim_end_matches(is_word).len();
        self.caret = self.text.len() - self.text[at..].trim_start_matches(is_word).len();
    }

    fn keep(&mut self, is_run: bool) {
        if !(is_run && self.is_run) {
            self.undone.push((self.text.clone(), self.caret));
            let extra = self.undone.len().saturating_sub(MOST_UNDONE);
            self.undone.drain(..extra);
        }
        self.redone.clear();
        self.is_run = is_run;
    }

    /// Puts text in the place of what is selected.
    pub fn insert(&mut self, text: &str) {
        self.keep(text.chars().count() == 1 && !text.starts_with(char::is_whitespace));
        let (from, to) = self.selection();
        self.text.replace_range(from..to, text);
        (self.caret, self.anchor) = (from + text.len(), from + text.len());
    }

    /// Takes away what is selected, or else what a move from the caret would go over.
    pub fn erase(&mut self, by: Move) {
        let caret = self.caret;
        if self.caret == self.anchor {
            self.go(by, true);
        }
        if self.caret != self.anchor {
            let (from, to) = self.selection();
            self.caret = caret;
            self.keep(false);
            self.text.replace_range(from..to, "");
            (self.caret, self.anchor) = (from, from);
        }
    }

    pub fn undo(&mut self) {
        if let Some(before) = self.undone.pop() {
            self.redone.push((std::mem::replace(&mut self.text, before.0), self.caret));
            (self.caret, self.anchor, self.is_run) =
                (before.1.min(self.text.len()), before.1.min(self.text.len()), false);
        }
    }

    pub fn redo(&mut self) {
        if let Some(after) = self.redone.pop() {
            self.undone.push((std::mem::replace(&mut self.text, after.0), self.caret));
            (self.caret, self.anchor, self.is_run) =
                (after.1.min(self.text.len()), after.1.min(self.text.len()), false);
        }
    }
}

/// The text as it is shown, and a place in it for each place in the text itself.
pub(crate) fn shown(kind: FieldKind, text: &str) -> Cow<'_, str> {
    if kind == FieldKind::Secret { Cow::Owned("•".repeat(text.chars().count())) } else { Cow::Borrowed(text) }
}

/// Where a place in a line's own text is in the text shown for it.
fn shown_byte(kind: FieldKind, line: &str, byte: usize) -> usize {
    if kind == FieldKind::Secret { line[..byte].chars().count() * '•'.len_utf8() } else { byte }
}

/// Each line of a field's text, and where it begins.
pub(crate) fn lines_of(kind: FieldKind, text: &str) -> Vec<(usize, &str)> {
    if kind != FieldKind::Lines {
        return vec![(0, text)];
    }
    let mut at = 0;
    let line = |l: &str| {
        let start = at;
        at += l.len() + 1;
        start
    };
    text.split('\n').map(line).zip(text.split('\n')).collect()
}

/// Where the caret is for a place in the text: across, and which line.
pub(crate) fn caret_at(fonts: &Fonts, font: Font, kind: FieldKind, text: &str, byte: usize) -> (f64, usize) {
    let lines = lines_of(kind, text);
    let k = lines.partition_point(|(start, _)| *start <= byte).saturating_sub(1);
    let (start, line) = lines[k];
    let own = shape(fonts, font, kind, line);
    (own.x_of(shown_byte(kind, line, byte - start), font.size), k)
}

pub(crate) fn shape(fonts: &Fonts, font: Font, kind: FieldKind, line: &str) -> std::sync::Arc<Line> {
    fonts.line(&shown(kind, line), font)
}

/// The place in the text at a place in the field.
pub(crate) fn byte_at(fonts: &Fonts, font: Font, kind: FieldKind, text: &str, (x, y): (f64, f64)) -> usize {
    let lines = lines_of(kind, text);
    let k = ((y / line_step(font)).floor().max(0.0) as usize).min(lines.len() - 1);
    let (start, line) = lines[k];
    let byte = shape(fonts, font, kind, line).byte_at(x, font.size);
    if kind == FieldKind::Secret {
        return line.char_indices().nth(byte / '•'.len_utf8()).map_or(line.len(), |(k, _)| k);
    }
    start + byte.min(line.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typing_goes_by_letters_words_and_lines() {
        let mut t = Typing::new("ta.ema(close, 21)\nşişli yol", false);
        t.go(Move::WordLeft, false);
        assert_eq!(&t.text[t.caret..], "yol");
        t.go(Move::Up, false);
        assert_eq!(&t.text[t.caret..t.caret + 1], "(");
        t.go(Move::LineEnd, true);
        assert_eq!(t.selected(), "(close, 21)");
        t.insert("!");
        assert_eq!(t.text, "ta.ema!\nşişli yol");
        t.undo();
        assert_eq!(t.text, "ta.ema(close, 21)\nşişli yol");
        t.redo();
        t.go(Move::End, false);
        t.erase(Move::WordLeft);
        t.erase(Move::Left);
        t.erase(Move::Left);
        assert_eq!(t.text, "ta.ema!\nşişl");
    }

    #[test]
    fn letters_typed_in_a_row_are_undone_together() {
        let mut t = Typing::new("", false);
        ["a", "b", "c"].iter().for_each(|c| t.insert(c));
        t.insert(" ");
        t.insert("d");
        t.undo();
        assert_eq!(t.text, "abc ");
        t.undo();
        t.undo();
        assert_eq!(t.text, "");
    }
}
