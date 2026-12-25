use crate::ast::*;

pub enum Node<'a> {
    Expr(&'a Expr),
    Stmt(&'a Stmt),
}

/// Hands over everything directly inside a node.
fn inside<'a>(node: &Node<'a>, f: &mut dyn FnMut(Node<'a>)) {
    match node {
        Node::Expr(e) => within(e, f),
        Node::Stmt(s) => match &s.kind {
            StmtKind::Declare { value, .. } | StmtKind::DeclareTuple { value, .. } | StmtKind::Assign { value, .. } => {
                f(Node::Expr(value));
            }
            StmtKind::AssignField { object, value, .. } => {
                f(Node::Expr(object));
                f(Node::Expr(value));
            }
            StmtKind::Run(e) => f(Node::Expr(e)),
            StmtKind::Function(function) => {
                function.params.iter().filter_map(|p| p.fallback.as_ref()).for_each(|e| f(Node::Expr(e)));
                block(&function.body, f);
            }
            StmtKind::Type { fields, .. } | StmtKind::Enum { members: fields, .. } => {
                fields.iter().filter_map(|field| field.value.as_ref()).for_each(|e| f(Node::Expr(e)));
            }
            StmtKind::Import { .. } | StmtKind::Break | StmtKind::Continue => {}
        },
    }
}

fn block<'a>(body: &'a Block, f: &mut dyn FnMut(Node<'a>)) {
    body.iter().for_each(|s| f(Node::Stmt(s)));
}

fn within<'a>(e: &'a Expr, f: &mut dyn FnMut(Node<'a>)) {
    match &e.kind {
        ExprKind::Member(a, _) | ExprKind::Unary(_, a) => f(Node::Expr(a)),
        ExprKind::Index(a, b) | ExprKind::Binary(_, a, b) => {
            f(Node::Expr(a));
            f(Node::Expr(b));
        }
        ExprKind::Call(call) => {
            f(Node::Expr(&call.callee));
            call.args.iter().chain(call.named.iter().map(|n| &n.value)).for_each(|e| f(Node::Expr(e)));
        }
        ExprKind::Ternary(parts) => parts.iter().for_each(|e| f(Node::Expr(e))),
        ExprKind::Tuple(items) => items.iter().for_each(|e| f(Node::Expr(e))),
        ExprKind::If(condition, then, otherwise) => {
            f(Node::Expr(condition));
            block(then, f);
            otherwise.iter().for_each(|b| block(b, f));
        }
        ExprKind::For(l) => {
            [&l.from, &l.to].into_iter().chain(&l.by).for_each(|e| f(Node::Expr(e)));
            block(&l.body, f);
        }
        ExprKind::ForIn(l) => {
            f(Node::Expr(&l.list));
            block(&l.body, f);
        }
        ExprKind::While(condition, body) => {
            f(Node::Expr(condition));
            block(body, f);
        }
        ExprKind::Switch(s) => {
            s.subject.iter().for_each(|e| f(Node::Expr(e)));
            for (wanted, body) in &s.cases {
                f(Node::Expr(wanted));
                block(body, f);
            }
            s.fallback.iter().for_each(|b| block(b, f));
        }
        _ => {}
    }
}

/// Goes through a node and everything in it, at any depth.
pub fn each<'a>(node: Node<'a>, f: &mut dyn FnMut(&Node<'a>)) {
    f(&node);
    let mut children = Vec::new();
    inside(&node, &mut |child| children.push(child));
    children.into_iter().for_each(|child| each(child, f));
}

pub fn any(e: &Expr, holds: impl Fn(&Expr) -> bool) -> bool {
    let mut found = false;
    each(Node::Expr(e), &mut |node| found = found || matches!(node, Node::Expr(e) if holds(e)));
    found
}

/// `ta.sma` for the member of a name. None for a member of anything else.
pub fn dotted(e: &Expr) -> Option<String> {
    match &e.kind {
        ExprKind::Name(name) => Some(name.clone()),
        ExprKind::Member(object, name) => Some(format!("{}.{name}", dotted(object)?)),
        _ => None,
    }
}
