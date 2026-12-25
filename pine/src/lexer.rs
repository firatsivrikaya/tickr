use crate::{Pos, Problem};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Number,
    Text,
    Color,
    Name,
    Keyword,
    Op,
    Newline,
    Indent,
    Dedent,
    End,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Token {
    pub kind: Kind,
    pub text: String,
    pub pos: Pos,
}

const KEYWORDS: [&str; 23] = [
    "if", "else", "for", "to", "by", "in", "while", "switch", "var", "varip", "and", "or", "not", "true", "false",
    "na", "break", "continue", "import", "export", "method", "type", "enum",
];

/// Longer ones first, so `=>` isn't read as `=`.
const OPERATORS: [&str; 27] = [
    ":=", "+=", "-=", "*=", "/=", "%=", "==", "!=", "<=", ">=", "=>", "+", "-", "*", "/", "%", "=", "<", ">", "?", ":",
    "(", ")", "[", "]", ",", ".",
];

/// A line that ends in one of these goes on in the next.
const TRAILS: [&str; 24] = [
    "+", "-", "*", "/", "%", "=", ":=", "+=", "-=", "*=", "/=", "%=", "==", "!=", "<", ">", "<=", ">=", "?", ":", ",",
    "and", "or", "not",
];
/// A line that starts with one of these goes on from the one before.
const LEADS: [&str; 17] = ["and", "or", "?", ":", "*", "/", "%", ".", "==", "!=", "<", ">", "<=", ">=", ",", ")", "]"];

const LEVEL: usize = 4;

struct Line {
    width: usize,
    tokens: Vec<Token>,
    pos: Pos,
}

pub struct Lexed {
    pub tokens: Vec<Token>,
    pub comments: Vec<String>,
    pub version: u32,
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn count(bytes: &[u8], holds: impl Fn(u8) -> bool) -> usize {
    bytes.iter().take_while(|b| holds(**b)).count()
}

fn number_length(bytes: &[u8]) -> usize {
    let digits = |from: usize| count(&bytes[from..], |b| b.is_ascii_digit());
    let mut n = digits(0);
    if bytes.get(n) == Some(&b'.') {
        n += 1;
        n += digits(n);
    }
    if matches!(bytes.get(n), Some(b'e' | b'E')) {
        let sign = usize::from(matches!(bytes.get(n + 1), Some(b'+' | b'-')));
        let power = digits((n + 1 + sign).min(bytes.len()));
        if power > 0 {
            n += 1 + sign + power;
        }
    }
    n
}

struct Scanner {
    depth: usize,
    comments: Vec<String>,
}

impl Scanner {
    fn line(&mut self, text: &str, line: u32) -> Result<Vec<Token>, Problem> {
        let bytes = text.as_bytes();
        let mut out: Vec<Token> = Vec::new();
        let (mut i, mut column) = (0, 1);
        while i < bytes.len() {
            let pos = Pos { line, column };
            let rest = &text[i..];
            let (size, token) = match bytes[i] {
                b' ' | b'\t' => (1, None),
                b'/' if rest.starts_with("//") => {
                    self.comments.push(rest[2..].to_string());
                    break;
                }
                b if b.is_ascii_digit() || (b == b'.' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit)) => {
                    let n = number_length(&bytes[i..]);
                    (n, Some((Kind::Number, rest[..n].to_string())))
                }
                b'"' | b'\'' => {
                    let (n, value) = quoted(rest).ok_or_else(|| Problem::new("Unterminated string", pos))?;
                    (n, Some((Kind::Text, value)))
                }
                b'#' => {
                    let digits = count(&bytes[i + 1..], |b| b.is_ascii_hexdigit());
                    let ends = !bytes.get(i + 1 + digits).copied().is_some_and(is_word);
                    if !(matches!(digits, 6 | 8) && ends) {
                        return Err(Problem::new("Invalid color literal", pos));
                    }
                    (digits + 1, Some((Kind::Color, rest[..=digits].to_lowercase())))
                }
                b if b.is_ascii_alphabetic() || b == b'_' => {
                    let n = count(&bytes[i..], is_word);
                    let kind = if KEYWORDS.contains(&&rest[..n]) { Kind::Keyword } else { Kind::Name };
                    (n, Some((kind, rest[..n].to_string())))
                }
                _ => {
                    let Some(op) = OPERATORS.iter().find(|op| rest.starts_with(**op)) else {
                        let c = rest.chars().next().unwrap_or(' ');
                        return Err(Problem::new(format!("Unexpected character '{c}'"), pos));
                    };
                    match *op {
                        "(" | "[" => self.depth += 1,
                        ")" | "]" => self.depth = self.depth.saturating_sub(1),
                        _ => {}
                    }
                    (op.len(), Some((Kind::Op, (*op).to_string())))
                }
            };
            out.extend(token.map(|(kind, text)| Token { kind, text, pos }));
            column += rest[..size].encode_utf16().count() as u32;
            i += size;
        }
        // Older scripts use `type`, `enum` and `method` as ordinary names.
        for k in 0..out.len() {
            if out[k].kind == Kind::Keyword && matches!(out[k].text.as_str(), "type" | "enum" | "method") {
                let leads = k == 0 || (k == 1 && out[0].text == "export");
                if !leads || out.get(k + 1).is_none_or(|t| t.kind != Kind::Name) {
                    out[k].kind = Kind::Name;
                }
            }
        }
        Ok(out)
    }
}

/// How long a quoted text is with its quotes, and what it says.
fn quoted(text: &str) -> Option<(usize, String)> {
    let mut chars = text.char_indices();
    let (_, quote) = chars.next()?;
    let mut value = String::new();
    while let Some((at, c)) = chars.next() {
        if c == quote {
            return Some((at + 1, value));
        }
        value.push(match c {
            '\\' => match chars.next()?.1 {
                'n' => '\n',
                't' => '\t',
                other => other,
            },
            c => c,
        });
    }
    None
}

fn indent_of(text: &str) -> usize {
    text.bytes().take_while(|b| matches!(b, b' ' | b'\t')).map(|b| if b == b'\t' { LEVEL } else { 1 }).sum()
}

struct Folded {
    text: String,
    breaks: usize,
    end: usize,
}

/// Reads a text that may go on over several lines, and writes it on one.
fn fold(text: &str, start: usize) -> Option<Folded> {
    let bytes = text.as_bytes();
    let quote = &text[start..=start];
    let tripled = quote.repeat(3);
    let triple = text[start..].starts_with(&tripled);
    let close = if triple { tripled.as_str() } else { quote };
    let mut out = quote.to_string();
    let mut breaks = 0;
    let mut j = start + close.len();
    let mut from = j;
    while j < bytes.len() && !bytes[j..].starts_with(close.as_bytes()) {
        match bytes[j] {
            b'\\' => j += 1 + text[j + 1..].chars().next().map_or(1, char::len_utf8),
            b'\n' => {
                let indent = count(&bytes[j + 1..], |b| matches!(b, b' ' | b'\t'));
                let k = j + 1 + indent;
                let new_line =
                    indent_of(&text[j + 1..k]).is_multiple_of(LEVEL) || matches!(bytes.get(k), None | Some(b'\n'));
                if !triple && new_line {
                    return None;
                }
                out.push_str(&text[from..j]);
                breaks += 1;
                j = k;
                from = k;
            }
            b => {
                if triple && b == quote.as_bytes()[0] {
                    out.push_str(&text[from..j]);
                    out.push('\\');
                    from = j;
                }
                j += 1;
            }
        }
    }
    if j >= bytes.len() {
        return None;
    }
    out.push_str(&text[from..j]);
    out.push_str(quote);
    Some(Folded { text: out, breaks, end: j + close.len() })
}

/// Puts every text that spans lines on its first one, with the line breaks after it so line numbers stay.
fn fold_texts(source: &str) -> String {
    let text = source.replace("\r\n", "\n");
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let (mut held, mut i) = (0, 0);
    while i < bytes.len() {
        let quote = matches!(bytes[i], b'"' | b'\'');
        if bytes[i] == b'\n' {
            out.extend(std::iter::repeat_n('\n', held + 1));
            held = 0;
            i += 1;
        } else if let Some(folded) = quote.then(|| fold(&text, i)).flatten() {
            out.push_str(&folded.text);
            held += folded.breaks;
            i = folded.end;
        } else if quote || bytes[i..].starts_with(b"//") {
            let end = text[i..].find('\n').map_or(text.len(), |n| i + n);
            out.push_str(&text[i..end]);
            i = end;
        } else {
            let size = 1 + count(&bytes[i + 1..], |b| !matches!(b, b'"' | b'\'' | b'\n' | b'/'));
            out.push_str(&text[i..i + size]);
            i += size;
        }
    }
    out
}

fn version_in(comment: &str) -> Option<u32> {
    let rest = comment.trim_start().strip_prefix("@version")?.trim_start().strip_prefix('=')?.trim_start();
    rest[..count(rest.as_bytes(), |b| b.is_ascii_digit())].parse().ok()
}

pub fn lex(source: &str) -> Result<Lexed, Problem> {
    let mut scanner = Scanner { depth: 0, comments: Vec::new() };
    let mut lines: Vec<Line> = Vec::new();
    for (text, line) in fold_texts(source).split('\n').zip(1..) {
        let inside = scanner.depth > 0;
        let tokens = scanner.line(text, line)?;
        let Some(first) = tokens.first() else {
            continue;
        };
        let width = indent_of(text);
        let goes_on = |last: &Line| {
            let trails = |t: &Token| t.kind != Kind::Text && (TRAILS.contains(&t.text.as_str()) || t.text == ".");
            inside
                || !width.is_multiple_of(LEVEL)
                || last.tokens.last().is_some_and(trails)
                || LEADS.contains(&first.text.as_str())
        };
        match lines.last_mut() {
            Some(last) if goes_on(last) => last.tokens.extend(tokens),
            _ => lines.push(Line { width, tokens, pos: Pos { line, column: width as u32 + 1 } }),
        }
    }
    let end = Pos { line: lines.last().map_or(1, |l| l.pos.line + 1), column: 1 };
    let mut tokens = Vec::new();
    let mark = |kind: Kind, pos: Pos| Token { kind, text: String::new(), pos };
    let mut stack = vec![0];
    for line in lines {
        let top = stack[stack.len() - 1];
        if line.width > top {
            if line.width != top + LEVEL {
                return Err(Problem::new("Unexpected indentation", line.pos));
            }
            stack.push(line.width);
            tokens.push(mark(Kind::Indent, line.pos));
        }
        while line.width < stack[stack.len() - 1] {
            stack.pop();
            tokens.push(mark(Kind::Dedent, line.pos));
        }
        let last = line.tokens.last().map_or(line.pos, |t| t.pos);
        tokens.extend(line.tokens);
        tokens.push(mark(Kind::Newline, last));
    }
    tokens.extend(stack[1..].iter().map(|_| mark(Kind::Dedent, end)));
    tokens.push(mark(Kind::End, end));
    let version = scanner.comments.iter().find_map(|c| version_in(c)).unwrap_or(1);
    Ok(Lexed { tokens, comments: scanner.comments, version })
}
