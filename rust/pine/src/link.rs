//! Libraries travel with the script that imports them, in one text, and become part of it before it is compiled: what a
//! library declares gets the alias it is imported under in front of its name.

use crate::ast::*;
use crate::{Pos, Problem, parse};
use std::collections::{HashMap, HashSet};

const MARKER: &str = "//@tickr-library ";

/// The name a library gives itself.
pub fn library_name(source: &str) -> Option<String> {
    source.lines().find_map(|line| {
        let rest = line.trim_start().strip_prefix("library(")?.trim_start();
        let rest = match rest.strip_prefix("title") {
            Some(rest) => rest.trim_start().strip_prefix('=')?.trim_start(),
            None => rest,
        };
        let quote = rest.chars().next().filter(|c| matches!(c, '"' | '\''))?;
        let name = rest[1..].split(['"', '\'']).next()?;
        (!name.is_empty() && rest[1 + name.len()..].starts_with(['"', '\'']) && !quote.is_whitespace())
            .then(|| name.to_string())
    })
}

fn imported(source: &str) -> Vec<String> {
    let name = |line: &str| {
        let path = line.trim_start().strip_prefix("import")?;
        let mut parts = path.trim_start().split('/');
        parts.next()?;
        let name = parts.next()?.trim();
        parts.next()?;
        Some(name.to_string())
    };
    source.lines().filter_map(name).collect()
}

/// A script with every library it imports, directly or through another, after it.
pub fn bundle(source: &str, libraries: &[String]) -> String {
    let mut out = source.to_string();
    let mut included = HashSet::new();
    let mut waiting = vec![source.to_string()];
    while let Some(text) = waiting.pop() {
        for name in imported(&text) {
            let found = libraries.iter().find(|l| library_name(l).as_ref() == Some(&name));
            if let Some(library) = found.filter(|_| included.insert(name.clone())) {
                out.push_str(&format!("\n{MARKER}{name}\n{library}"));
                waiting.push(library.clone());
            }
        }
    }
    out
}

pub fn split(source: &str) -> (&str, HashMap<String, &str>) {
    let mut starts: Vec<usize> = source.match_indices(MARKER).map(|(at, _)| at).collect();
    starts.retain(|at| *at == 0 || source.as_bytes()[at - 1] == b'\n');
    let ends = starts.iter().skip(1).copied().chain([source.len()]);
    let part = |(from, to): (&usize, usize)| {
        let text = &source[from + MARKER.len()..to];
        let (name, body) = text.split_once('\n').unwrap_or((text, ""));
        (name.trim().to_string(), body)
    };
    let libraries = starts.iter().zip(ends).map(part).collect();
    (&source[..starts.first().copied().unwrap_or(source.len())], libraries)
}

pub fn link(script: Script, libraries: &HashMap<String, &str>, chain: &[String]) -> Result<Script, Problem> {
    let mut merged = Vec::new();
    let mut aliases = HashSet::new();
    for s in &script.body {
        let StmtKind::Import { library, alias } = &s.kind else {
            continue;
        };
        let Some(source) = libraries.get(library) else {
            return missing(library, s.pos);
        };
        if chain.contains(library) {
            return Err(Problem::new(format!("Library '{library}' imports itself"), s.pos));
        }
        let chain: Vec<String> = chain.iter().chain([library]).cloned().collect();
        merged.extend(namespaced(link(parse(source)?, libraries, &chain)?.body, &format!("{alias}::")));
        aliases.insert(alias.clone());
    }
    let mut own: Block = script.body.into_iter().filter(|s| !matches!(s.kind, StmtKind::Import { .. })).collect();
    if !aliases.is_empty() {
        let names = Names { top: HashSet::new(), prefix: String::new(), aliases };
        own.iter_mut().for_each(|s| names.statement(s, &HashSet::new()));
    }
    merged.extend(own);
    Ok(Script { body: merged, ..script })
}

fn missing<T>(library: &str, pos: Pos) -> Result<T, Problem> {
    let message = format!(
        "Library '{library}' isn’t saved in tickr. Copy its source into a new script and save it, then this import uses it"
    );
    Err(Problem::new(message, pos))
}

fn namespaced(body: Block, prefix: &str) -> Block {
    let mut kept = body;
    kept.retain(|s| {
        use StmtKind::{Declare, DeclareTuple, Enum, Function, Type};
        matches!(s.kind, Function(_) | Type { .. } | Enum { .. } | Declare { .. } | DeclareTuple { .. })
    });
    let mut top = HashSet::new();
    for s in &kept {
        match &s.kind {
            StmtKind::DeclareTuple { names, .. } => top.extend(names.iter().cloned()),
            StmtKind::Function(f) if f.method => {}
            StmtKind::Function(Function { name, .. })
            | StmtKind::Declare { name, .. }
            | StmtKind::Type { name, .. }
            | StmtKind::Enum { name, .. } => {
                top.insert(name.clone());
            }
            _ => {}
        }
    }
    let names = Names { top, prefix: prefix.to_string(), aliases: HashSet::new() };
    kept.iter_mut().for_each(|s| names.statement(s, &HashSet::new()));
    kept
}

/// Which names change: a library's own get a prefix, and `alias.name` in the script that imports it finds them.
struct Names {
    top: HashSet<String>,
    prefix: String,
    aliases: HashSet<String>,
}

type Shadow = HashSet<String>;

impl Names {
    fn rename(&self, name: &mut String, shadow: &Shadow) {
        if self.top.contains(name) && !shadow.contains(name) {
            name.insert_str(0, &self.prefix);
        }
    }

    fn kind(&self, kind: &mut String) {
        if self.top.contains(kind) {
            kind.insert_str(0, &self.prefix);
        } else if let Some((alias, rest)) = kind.split_once('.').filter(|(alias, _)| self.aliases.contains(*alias)) {
            *kind = format!("{alias}::{rest}");
        }
    }

    fn block(&self, body: &mut Block, shadow: &Shadow) {
        body.iter_mut().for_each(|s| self.statement(s, shadow));
    }

    fn statement(&self, s: &mut Stmt, shadow: &Shadow) {
        match &mut s.kind {
            StmtKind::Declare { name, kind, value, .. } => {
                self.rename(name, shadow);
                kind.iter_mut().for_each(|k| self.kind(k));
                self.expr(value, shadow);
            }
            StmtKind::Assign { name, value, .. } => {
                self.rename(name, shadow);
                self.expr(value, shadow);
            }
            StmtKind::DeclareTuple { names, value } => {
                names.iter_mut().for_each(|name| self.rename(name, shadow));
                self.expr(value, shadow);
            }
            StmtKind::AssignField { object, value, .. } => {
                self.expr(object, shadow);
                self.expr(value, shadow);
            }
            StmtKind::Run(e) => self.expr(e, shadow),
            StmtKind::Function(f) => {
                if !f.method {
                    self.rename(&mut f.name, shadow);
                }
                let mut locals = shadow.clone();
                locals.extend(f.params.iter().map(|p| p.name.clone()));
                f.body.iter().for_each(|s| declared(s, &mut locals));
                for p in &mut f.params {
                    p.kind.iter_mut().for_each(|k| self.kind(k));
                    p.fallback.iter_mut().for_each(|e| self.expr(e, &locals));
                }
                self.block(&mut f.body, &locals);
            }
            StmtKind::Type { name, fields } | StmtKind::Enum { name, members: fields } => {
                self.rename(name, shadow);
                fields.iter_mut().filter_map(|f| f.value.as_mut()).for_each(|e| self.expr(e, shadow));
            }
            StmtKind::Import { .. } | StmtKind::Break | StmtKind::Continue => {}
        }
    }

    fn expr(&self, e: &mut Expr, shadow: &Shadow) {
        if let ExprKind::Member(object, name) = &e.kind
            && let ExprKind::Name(alias) = &object.kind
            && self.aliases.contains(alias)
        {
            e.kind = ExprKind::Name(format!("{alias}::{name}"));
            return;
        }
        let each = |all: &mut [Expr]| all.iter_mut().for_each(|e| self.expr(e, shadow));
        match &mut e.kind {
            ExprKind::Name(name) => self.rename(name, shadow),
            ExprKind::Member(a, _) | ExprKind::Unary(_, a) => self.expr(a, shadow),
            ExprKind::Index(a, b) | ExprKind::Binary(_, a, b) => {
                self.expr(a, shadow);
                self.expr(b, shadow);
            }
            ExprKind::Call(call) => {
                self.expr(&mut call.callee, shadow);
                each(&mut call.args);
                call.named.iter_mut().for_each(|n| self.expr(&mut n.value, shadow));
            }
            ExprKind::Ternary(parts) => each(&mut parts[..]),
            ExprKind::Tuple(items) => each(items),
            ExprKind::If(condition, then, otherwise) => {
                self.expr(condition, shadow);
                self.block(then, shadow);
                otherwise.iter_mut().for_each(|b| self.block(b, shadow));
            }
            ExprKind::For(l) => {
                self.expr(&mut l.from, shadow);
                self.expr(&mut l.to, shadow);
                l.by.iter_mut().for_each(|e| self.expr(e, shadow));
                self.block(&mut l.body, shadow);
            }
            ExprKind::ForIn(l) => {
                self.expr(&mut l.list, shadow);
                self.block(&mut l.body, shadow);
            }
            ExprKind::While(condition, body) => {
                self.expr(condition, shadow);
                self.block(body, shadow);
            }
            ExprKind::Switch(s) => {
                s.subject.iter_mut().for_each(|e| self.expr(e, shadow));
                for (wanted, body) in &mut s.cases {
                    self.expr(wanted, shadow);
                    self.block(body, shadow);
                }
                s.fallback.iter_mut().for_each(|b| self.block(b, shadow));
            }
            _ => {}
        }
    }
}

/// Every name declared in a statement, at any depth.
fn declared(s: &Stmt, into: &mut Shadow) {
    use crate::walk::{Node, each};
    each(Node::Stmt(s), &mut |node| match node {
        Node::Stmt(Stmt { kind: StmtKind::Declare { name, .. }, .. }) => {
            into.insert(name.clone());
        }
        Node::Stmt(Stmt { kind: StmtKind::DeclareTuple { names, .. }, .. }) => into.extend(names.iter().cloned()),
        Node::Expr(Expr { kind: ExprKind::For(l), .. }) => {
            into.insert(l.name.clone());
        }
        Node::Expr(Expr { kind: ExprKind::ForIn(l), .. }) => {
            into.insert(l.item.clone());
            into.extend(l.index.clone());
        }
        _ => {}
    });
}
