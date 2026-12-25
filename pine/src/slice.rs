use crate::ast::*;
use crate::walk::{Node, dotted, each};
use std::collections::{HashMap, HashSet};

const LOWER: &str = "request.security_lower_tf";

/// What a statement reads, writes and calls.
#[derive(Default)]
struct Facts {
    names: HashSet<String>,
    writes: HashSet<String>,
    calls: HashSet<String>,
    /// Reaches things in a way that can't be followed by name.
    opaque: bool,
}

fn is_security(name: &str) -> bool {
    matches!(name, "security" | "request.security")
}

fn is_plain(name: &str) -> bool {
    let known = ["math.", "ta.", "str.", "color.", "input.", "timeframe."];
    let last = name.rsplit('.').next().unwrap_or(name);
    (!name.contains('.') || known.iter().any(|k| name.starts_with(k))) && !matches!(last, "random" | "split")
}

fn gather(s: &Stmt, facts: &mut Facts) {
    each(Node::Stmt(s), &mut |node| match node {
        Node::Expr(e) => match &e.kind {
            ExprKind::Name(name) => {
                facts.names.insert(name.clone());
            }
            ExprKind::ForIn(_) => facts.opaque = true,
            ExprKind::Call(call) => match dotted(&call.callee) {
                Some(name) => {
                    facts.calls.insert(name);
                }
                None => facts.opaque = true,
            },
            _ => {}
        },
        Node::Stmt(s) => match &s.kind {
            StmtKind::Declare { name, .. } | StmtKind::Assign { name, .. } => {
                facts.writes.insert(name.clone());
            }
            StmtKind::DeclareTuple { names, .. } => facts.writes.extend(names.iter().cloned()),
            StmtKind::AssignField { .. } => facts.opaque = true,
            _ => {}
        },
    });
}

/// Which statements at the top of a script the requests for other bars need, so that running it over those bars can leave
/// the rest out. None when that can't be told.
pub fn secured_statements(script: &Script) -> Option<Vec<bool>> {
    let mut functions: HashMap<&str, Vec<&Stmt>> = HashMap::new();
    for s in &script.body {
        if let StmtKind::Function(f) = &s.kind {
            functions.entry(&f.name).or_default().push(s);
        }
    }
    let mut all: Vec<Option<Facts>> = Vec::new();
    for s in &script.body {
        if matches!(s.kind, StmtKind::Function(_) | StmtKind::Type { .. } | StmtKind::Enum { .. }) {
            all.push(None);
            continue;
        }
        let mut facts = Facts::default();
        gather(s, &mut facts);
        // What the functions it calls do counts as done here, and so do those they call in turn.
        let mut followed: HashSet<String> = HashSet::new();
        while let Some(name) = facts.calls.iter().find(|n| !followed.contains(*n)).cloned() {
            functions.get(name.as_str()).into_iter().flatten().for_each(|f| gather(f, &mut facts));
            followed.insert(name);
        }
        all.push(Some(facts));
    }
    let written: HashSet<&String> = all.iter().flatten().flat_map(|f| &f.writes).collect();
    let asks = |f: &Facts| f.calls.iter().any(|name| name == LOWER || is_security(name));
    let mut needed: Vec<bool> = all.iter().map(|f| f.as_ref().is_some_and(asks)).collect();
    let mut waiting: Vec<usize> = (0..needed.len()).filter(|k| needed[*k]).collect();
    while let Some(k) = waiting.pop() {
        let Some(facts) = &all[k] else {
            continue;
        };
        let follows = |name: &String| {
            let space = name.split_once('.').map(|(space, _)| space.to_string());
            functions.contains_key(name.as_str())
                || is_security(name)
                || name == LOWER
                || (is_plain(name) && !space.is_some_and(|space| written.contains(&space)))
        };
        if facts.opaque || !facts.calls.iter().all(follows) {
            return None;
        }
        for (other, theirs) in all.iter().enumerate() {
            let Some(theirs) = theirs.as_ref().filter(|f| f.writes.iter().any(|name| facts.names.contains(name)))
            else {
                continue;
            };
            if theirs.calls.contains(LOWER) && other != k {
                return None;
            }
            if !std::mem::replace(&mut needed[other], true) {
                waiting.push(other);
            }
        }
    }
    Some(needed)
}
