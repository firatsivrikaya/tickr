use std::fs;
use tickr_base::json::Json;
use tickr_base::number::number_text;
use tickr_pine::ast::*;
use tickr_pine::{Pos, parse};

fn list<T>(items: &[T], write: impl Fn(&T) -> String) -> String {
    format!("[{}]", items.iter().map(write).collect::<Vec<_>>().join(" "))
}

fn at(pos: Pos) -> String {
    format!("{}:{}", pos.line, pos.column)
}

fn maybe(e: Option<&Expr>) -> String {
    e.map_or("-".to_string(), expr)
}

fn block(b: &Block) -> String {
    list(b, stmt)
}

fn op(o: Op) -> &'static str {
    match o {
        Op::Add => "+",
        Op::Subtract => "-",
        Op::Multiply => "*",
        Op::Divide => "/",
        Op::Remainder => "%",
        Op::Equal => "==",
        Op::Different => "!=",
        Op::Less => "<",
        Op::Greater => ">",
        Op::LessOrEqual => "<=",
        Op::GreaterOrEqual => ">=",
        Op::And => "and",
        Op::Or => "or",
    }
}

fn assign(o: Option<Op>) -> String {
    o.map_or(":=".to_string(), |o| format!("{}=", op(o)))
}

fn expr(e: &Expr) -> String {
    let (kind, rest) = match &e.kind {
        ExprKind::Number { value, whole } => ("num", format!("{} {whole}", number_text(*value))),
        ExprKind::Text(t) => ("str", Json::from(t.as_str()).to_string()),
        ExprKind::Color(c) => ("color", c.to_string()),
        ExprKind::Bool(b) => ("bool", b.to_string()),
        ExprKind::Na => return format!("(na {})", at(e.pos)),
        ExprKind::Name(n) => ("ident", n.clone()),
        ExprKind::Held(at) => ("compiled", at.to_string()),
        ExprKind::Tuple(items) => ("tuple", list(items, expr)),
        ExprKind::Member(o, n) => ("member", format!("{} {n}", expr(o))),
        ExprKind::Index(o, i) => ("index", format!("{} {}", expr(o), expr(i))),
        ExprKind::Call(c) => {
            let named = list(&c.named, |a| format!("{} {} {}", a.name, at(a.pos), expr(&a.value)));
            let types = list(&c.type_args, String::clone);
            ("call", format!("{} {} {named} {types}", expr(&c.callee), list(&c.args, expr)))
        }
        ExprKind::Unary(s, e) => ("unary", format!("{s:?} {}", expr(e))),
        ExprKind::Binary(o, a, b) => ("binary", format!("{} {} {}", op(*o), expr(a), expr(b))),
        ExprKind::Ternary(p) => ("ternary", format!("{} {} {}", expr(&p[0]), expr(&p[1]), expr(&p[2]))),
        ExprKind::If(c, t, o) => {
            ("if", format!("{} {} {}", expr(c), block(t), o.as_ref().map_or("-".to_string(), block)))
        }
        ExprKind::For(f) => {
            let ends = format!("{} {} {}", expr(&f.from), expr(&f.to), maybe(f.by.as_ref()));
            ("for", format!("{} {ends} {}", f.name, block(&f.body)))
        }
        ExprKind::ForIn(f) => {
            let index = f.index.as_deref().unwrap_or("-");
            ("forin", format!("{index} {} {} {}", f.item, expr(&f.list), block(&f.body)))
        }
        ExprKind::While(c, b) => ("while", format!("{} {}", expr(c), block(b))),
        ExprKind::Switch(s) => {
            let cases = list(&s.cases, |(m, b)| format!("{} {}", expr(m), block(b)));
            let fallback = s.fallback.as_ref().map_or("-".to_string(), block);
            ("switch", format!("{} {cases} {fallback}", maybe(s.subject.as_ref())))
        }
    };
    format!("({kind} {} {rest})", at(e.pos))
}

fn field(f: &Field) -> String {
    format!("{} {} {}", f.name, at(f.pos), maybe(f.value.as_ref()))
}

fn stmt(s: &Stmt) -> String {
    let (kind, rest) = match &s.kind {
        StmtKind::Declare { keep, kind, name, value } => {
            let keep = match keep {
                None => "-",
                Some(Keep::Bars) => "var",
                Some(Keep::Ticks) => "varip",
            };
            ("decl", format!("{keep} {} {name} {}", kind.as_deref().unwrap_or("-"), expr(value)))
        }
        StmtKind::DeclareTuple { names, value } => ("tupledecl", format!("{} {}", names.join(","), expr(value))),
        StmtKind::Assign { name, op, value } => ("assign", format!("{name} {} {}", assign(*op), expr(value))),
        StmtKind::AssignField { object, field, op, value } => {
            ("fieldassign", format!("{} {field} {} {}", expr(object), assign(*op), expr(value)))
        }
        StmtKind::Run(e) => ("expr", expr(e)),
        StmtKind::Function(f) => {
            let param =
                |p: &Param| format!("{} {} {}", p.kind.as_deref().unwrap_or("-"), p.name, maybe(p.fallback.as_ref()));
            ("func", format!("{} {} {} {}", f.name, f.method, list(&f.params, param), block(&f.body)))
        }
        StmtKind::Type { name, fields } => ("type", format!("{name} {}", list(fields, field))),
        StmtKind::Enum { name, members } => ("enum", format!("{name} {}", list(members, field))),
        StmtKind::Import { library, alias } => ("import", format!("{library} {alias}")),
        StmtKind::Break => return format!("(break {})", at(s.pos)),
        StmtKind::Continue => return format!("(continue {})", at(s.pos)),
    };
    format!("({kind} {} {rest})", at(s.pos))
}

fn hash(text: &str) -> f64 {
    f64::from(text.bytes().fold(0x811c_9dc5_u32, |h, b| (h ^ u32::from(b)).wrapping_mul(0x0100_0193)))
}

fn source(row: &Json) -> String {
    let Some(file) = row.get("file").text() else {
        return row.get("source").text().unwrap().to_string();
    };
    let path = format!("{}/../../src/pine/bundled/{file}", env!("CARGO_MANIFEST_DIR"));
    let text = fs::read_to_string(path).unwrap();
    let edit = row.get("edit");
    if edit.is_null() {
        return text;
    }
    let n = |i: usize| edit.at(i).number().unwrap() as usize;
    format!("{}{}{}", &text[..n(0)], edit.at(2).text().unwrap(), &text[n(0) + n(1)..])
}

fn check(row: &Json) -> Result<(), String> {
    let small = !row.get("source").is_null();
    let got = parse(&source(row));
    if !row.get("crash").is_null() {
        return Ok(());
    }
    match (got, row.get("error").text()) {
        (Err(e), Some(want)) => {
            let place = Json::from(vec![i64::from(e.pos.line), i64::from(e.pos.column)]);
            let same = e.message == want && place == *row.get("at");
            if same { Ok(()) } else { Err(format!("refused with {e}, not {} {want}", row.get("at"))) }
        }
        (Err(e), None) => Err(format!("refused with {e}, but it is fine")),
        (Ok(_), Some(want)) => Err(format!("read, but should be refused with {} {want}", row.get("at"))),
        (Ok(script), None) => {
            for (k, want) in row.get("body").list().iter().enumerate() {
                let got = script.body.get(k).map(stmt).unwrap_or_default();
                let same = if small { Json::from(got.as_str()) == *want } else { Json::from(hash(&got)) == *want };
                if !same {
                    return Err(format!("statement {k} is\n  {}\n  {want}", got.chars().take(400).collect::<String>()));
                }
            }
            let same = script.body.len() == row.get("body").list().len()
                && Json::from(f64::from(script.version)) == *row.get("version")
                && Json::from(hash(&script.comments.join("\n"))) == *row.get("comments");
            if same { Ok(()) } else { Err("has other comments, version or statements".to_string()) }
        }
    }
}

#[test]
fn scripts_are_read_as_today() {
    let rows = Json::parse(include_str!("syntax.json")).unwrap();
    assert!(rows.list().len() > 400);
    let name = |row: &Json| {
        row.get("file").text().map_or(row.get("source").to_string(), |f| format!("{f} {}", row.get("edit")))
    };
    let wrong: Vec<String> =
        rows.list().iter().filter_map(|row| check(row).err().map(|e| format!("{}: {e}", name(row)))).collect();
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(15)].join("\n"));
}

#[test]
fn deep_nesting_is_refused_rather_than_crashing() {
    let deep = 100_000;
    for source in [
        format!("a = {}1", "(".repeat(deep)),
        format!("a = {}1", "-".repeat(deep)),
        format!("a = {}1", "[".repeat(deep)),
        format!("a = {}1", "b ? ".repeat(deep)),
    ] {
        assert_eq!(parse(&source).unwrap_err().message, "The script is nested too deeply");
    }
}
