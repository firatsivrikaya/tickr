pub mod algebra;
pub mod ast;
pub mod broker;
mod builtins;
pub mod color;
mod compile;
pub mod format;
pub mod heap;
mod lexer;
mod library;
mod licence;
mod link;
mod machine;
mod matrices;
mod orders;
mod parser;
mod requests;
mod runtime;
pub mod script;
mod shapes;
mod slice;
mod ta;
pub mod timeframe;
pub mod value;
mod walk;
pub use tickr_base::zone;

pub use link::{bundle, library_name};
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
