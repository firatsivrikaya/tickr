pub mod algebra;
pub mod ast;
pub mod broker;
pub mod color;
pub mod format;
pub mod heap;
mod lexer;
mod parser;
pub mod timeframe;
pub mod value;
pub mod zone;

pub use parser::parse;
use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Pos {
    pub line: u32,
    /// From 1, counted in UTF-16 units as editors do.
    pub column: u32,
}

/// Something wrong with a script, and where.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub message: String,
    pub pos: Pos,
}

impl Problem {
    pub fn new(message: impl Into<String>, pos: Pos) -> Problem {
        Problem { message: message.into(), pos }
    }
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}: {}", self.pos.line, self.pos.column, self.message)
    }
}

impl std::error::Error for Problem {}
