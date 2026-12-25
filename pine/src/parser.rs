use crate::ast::*;
use crate::lexer::{Kind, Token, lex};
use crate::{Pos, Problem};

type Read<T> = Result<T, Problem>;

const QUALIFIERS: [&str; 4] = ["simple", "series", "const", "input"];
/// Deeper than any real script, and shallow enough for the smallest stack a script is read on.
const MAX_DEPTH: usize = 150;

struct Parser {
    tokens: Vec<Token>,
    at: usize,
    depth: usize,
}

fn assign_op(text: &str) -> Option<Option<Op>> {
    Some(match text {
        ":=" => None,
        "+=" => Some(Op::Add),
        "-=" => Some(Op::Subtract),
        "*=" => Some(Op::Multiply),
        "/=" => Some(Op::Divide),
        "%=" => Some(Op::Remainder),
        _ => return None,
    })
}

/// An operator and how tightly it binds.
fn binary_op(text: &str) -> Option<(Op, u8)> {
    Some(match text {
        "or" => (Op::Or, 0),
        "and" => (Op::And, 1),
        "==" => (Op::Equal, 2),
        "!=" => (Op::Different, 2),
        "<" => (Op::Less, 3),
        ">" => (Op::Greater, 3),
        "<=" => (Op::LessOrEqual, 3),
        ">=" => (Op::GreaterOrEqual, 3),
        "+" => (Op::Add, 4),
        "-" => (Op::Subtract, 4),
        "*" => (Op::Multiply, 5),
        "/" => (Op::Divide, 5),
        "%" => (Op::Remainder, 5),
        _ => return None,
    })
}
const TIGHTEST: u8 = 5;

fn describe(t: &Token) -> String {
    match t.kind {
        Kind::Newline => "end of line".to_string(),
        Kind::End => "end of script".to_string(),
        Kind::Indent => "indented block".to_string(),
        Kind::Dedent => "end of block".to_string(),
        _ => format!("'{}'", t.text),
    }
}

fn is_block(e: &Expr) -> bool {
    use ExprKind::{For, ForIn, If, Switch, While};
    matches!(e.kind, If(..) | For(_) | ForIn(_) | While(..) | Switch(_))
}

impl Parser {
    fn peek(&self, k: usize) -> &Token {
        &self.tokens[(self.at + k).min(self.tokens.len() - 1)]
    }

    fn token(&self) -> &Token {
        self.peek(0)
    }

    fn kind(&self) -> Kind {
        self.token().kind
    }

    fn pos(&self) -> Pos {
        self.token().pos
    }

    fn sign(&self, k: usize) -> Option<&str> {
        let t = self.peek(k);
        matches!(t.kind, Kind::Op | Kind::Keyword).then_some(t.text.as_str())
    }

    fn is(&self, text: &str, k: usize) -> bool {
        self.sign(k) == Some(text)
    }

    fn is_name(&self, k: usize) -> bool {
        self.peek(k).kind == Kind::Name
    }

    fn is_qualifier(&self, k: usize) -> bool {
        self.is_name(k) && QUALIFIERS.contains(&self.peek(k).text.as_str())
    }

    fn next(&mut self) -> Token {
        let token = self.token().clone();
        self.at = (self.at + 1).min(self.tokens.len() - 1);
        token
    }

    fn accept(&mut self, text: &str) -> bool {
        let found = self.is(text, 0);
        if found {
            self.next();
        }
        found
    }

    fn accept_kind(&mut self, kind: Kind) -> bool {
        let found = self.kind() == kind;
        if found {
            self.next();
        }
        found
    }

    fn fail<T>(&self, message: impl Into<String>) -> Read<T> {
        Err(Problem::new(message, self.pos()))
    }

    fn expect(&mut self, text: &str) -> Read<()> {
        if self.accept(text) {
            Ok(())
        } else {
            self.fail(format!("Expected '{text}' but found {}", describe(self.token())))
        }
    }

    fn name(&mut self) -> Read<String> {
        if !self.is_name(0) {
            return self.fail(format!("Expected a name but found {}", describe(self.token())));
        }
        Ok(self.next().text)
    }

    /// Older scripts put several statements on one line, separated by commas: `a = 1, b = 2`.
    fn end_of_statement(&mut self) -> Read<()> {
        let comma = self.kind() == Kind::Op && self.token().text == ",";
        if self.kind() == Kind::Newline || comma {
            self.next();
            return Ok(());
        }
        if matches!(self.kind(), Kind::End | Kind::Dedent) {
            return Ok(());
        }
        self.fail(format!("Unexpected {}", describe(self.token())))
    }

    fn script(&mut self) -> Read<Block> {
        let mut body = Vec::new();
        while self.kind() != Kind::End {
            if self.accept_kind(Kind::Newline) {
                continue;
            }
            if self.kind() == Kind::Indent {
                return self.fail("Unexpected indentation");
            }
            body.push(self.statement()?);
        }
        Ok(body)
    }

    /// Reads one after another until the indented block ends.
    fn indented(&mut self, mut one: impl FnMut(&mut Parser) -> Read<()>) -> Read<()> {
        while !matches!(self.kind(), Kind::Dedent | Kind::End) {
            if !self.accept_kind(Kind::Newline) {
                one(self)?;
            }
        }
        self.accept_kind(Kind::Dedent);
        Ok(())
    }

    fn deeper<T>(&mut self, read: impl FnOnce(&mut Parser) -> Read<T>) -> Read<T> {
        if self.depth == MAX_DEPTH {
            return self.fail("The script is nested too deeply");
        }
        self.depth += 1;
        let out = read(self);
        self.depth -= 1;
        out
    }

    fn block(&mut self) -> Read<Block> {
        if self.kind() != Kind::Newline {
            return self.fail(format!("Expected end of line before a block but found {}", describe(self.token())));
        }
        self.next();
        if !self.accept_kind(Kind::Indent) {
            return self.fail("Expected an indented block");
        }
        self.deeper(|p| {
            let mut body = Vec::new();
            p.indented(|p| p.statement().map(|s| body.push(s)))?;
            Ok(body)
        })
    }

    fn statement(&mut self) -> Read<Stmt> {
        while self.accept("export") {}
        let method = self.accept("method");
        let pos = self.pos();
        let kind =
            if method { StmtKind::Function(Function { method, ..self.function()? }) } else { self.statement_kind()? };
        Ok(Stmt { pos, kind })
    }

    fn statement_kind(&mut self) -> Read<StmtKind> {
        if self.kind() == Kind::Keyword {
            match self.token().text.as_str() {
                "import" => return self.import(),
                "type" => return self.fields(true),
                "enum" => return self.fields(false),
                "break" | "continue" => {
                    let kind = if self.next().text == "break" { StmtKind::Break } else { StmtKind::Continue };
                    self.end_of_statement()?;
                    return Ok(kind);
                }
                "var" | "varip" => {
                    let keep = if self.next().text == "var" { Keep::Bars } else { Keep::Ticks };
                    return self.declaration(Some(keep));
                }
                _ => {}
            }
        }
        if self.is("[", 0) && self.is_tuple_declaration() {
            return self.tuple_declaration();
        }
        if self.is_name(0) {
            if self.is("(", 1) && self.is_function() {
                return self.function().map(StmtKind::Function);
            }
            // A qualifier comes before a type; `input <= 1` uses a variable that happens to be named input.
            if (self.is_qualifier(0) && self.is_name(1)) || self.is_typed_declaration() {
                return self.declaration(None);
            }
            if let Some(op) = self.sign(1).and_then(assign_op) {
                let name = self.next().text;
                self.next();
                return Ok(StmtKind::Assign { name, op, value: self.value()? });
            }
            if self.is("=", 1) {
                let name = self.next().text;
                self.next();
                return Ok(StmtKind::Declare { keep: None, kind: None, name, value: self.value()? });
            }
        }
        let expr = self.expression_or_block()?;
        let op = self.sign(0).and_then(assign_op);
        if let (Expr { kind: ExprKind::Member(object, field), .. }, Some(op)) = (&expr, op) {
            let (object, field) = ((**object).clone(), field.clone());
            self.next();
            return Ok(StmtKind::AssignField { object, field, op, value: self.value()? });
        }
        if !is_block(&expr) {
            self.end_of_statement()?;
        }
        Ok(StmtKind::Run(expr))
    }

    fn import(&mut self) -> Read<StmtKind> {
        self.next();
        self.name()?;
        let mut library = None;
        while self.accept("/") {
            let part = self.next().text;
            library.get_or_insert(part);
        }
        let Some(library) = library else {
            return self.fail("Expected a library path such as Author/Name/1");
        };
        let mut alias = library.clone();
        if self.token().text == "as" {
            self.next();
            alias = self.name()?;
        }
        self.end_of_statement()?;
        Ok(StmtKind::Import { library, alias })
    }

    /// The fields of a type, or the members of an enum.
    fn fields(&mut self, typed: bool) -> Read<StmtKind> {
        self.next();
        let name = self.name()?;
        let what = if typed { "fields" } else { "members" };
        if !self.accept_kind(Kind::Newline) {
            return self.fail(format!("Expected the {what} of '{name}' on the next lines"));
        }
        if !self.accept_kind(Kind::Indent) {
            return self.fail(format!("Expected the {what} of '{name}' on indented lines"));
        }
        let mut fields = Vec::new();
        self.indented(|p| {
            let pos = p.pos();
            if typed {
                p.type_name();
            }
            let name = p.name()?;
            let value = if p.accept("=") { Some(p.expression()?) } else { None };
            p.end_of_statement()?;
            fields.push(Field { name, value, pos });
            Ok(())
        })?;
        Ok(if typed { StmtKind::Type { name, fields } } else { StmtKind::Enum { name, members: fields } })
    }

    /// How many tokens the type at `k` takes, or 0 when there is none.
    fn type_length(&self, k: usize) -> usize {
        if !self.is_name(k) {
            return 0;
        }
        let mut n = 1;
        while self.is(".", k + n) && self.is_name(k + n + 1) {
            n += 2;
        }
        if self.is("<", k + n) {
            let mut depth = 0;
            for j in k + n.. {
                let t = self.peek(j);
                if matches!(t.kind, Kind::End | Kind::Newline) {
                    return 0;
                }
                match t.text.as_str() {
                    "<" => depth += 1,
                    ">" => depth -= 1,
                    _ => {}
                }
                if depth == 0 && t.text == ">" {
                    return j - k + 1;
                }
            }
        }
        if self.is("[", k + n) && self.is("]", k + n + 1) { n + 2 } else { n }
    }

    /// Reads past a type when a name follows it. `float[]` and `array<float>` are both `array`.
    fn type_name(&mut self) -> Option<String> {
        while self.is_qualifier(0) && self.is_name(1) {
            self.next();
        }
        let n = self.type_length(0);
        if n == 0 || !self.is_name(n) {
            return None;
        }
        let parts: Vec<String> = (0..n).map(|_| self.next().text).collect();
        let end = parts.iter().position(|t| t == "<" || t == "[");
        if end.is_some_and(|end| parts[end] == "[") {
            return Some("array".to_string());
        }
        Some(parts[..end.unwrap_or(n)].concat())
    }

    fn value(&mut self) -> Read<Expr> {
        let e = self.expression_or_block()?;
        if !is_block(&e) {
            self.end_of_statement()?;
        }
        Ok(e)
    }

    fn starts_block(&self) -> bool {
        self.kind() == Kind::Keyword && matches!(self.token().text.as_str(), "if" | "for" | "while" | "switch")
    }

    fn expression_or_block(&mut self) -> Read<Expr> {
        if self.starts_block() { self.block_expression() } else { self.expression() }
    }

    fn is_tuple_declaration(&self) -> bool {
        let mut k = 1;
        while self.is_name(k) {
            if self.is("]", k + 1) {
                return self.is("=", k + 2);
            }
            if !self.is(",", k + 1) {
                return false;
            }
            k += 2;
        }
        false
    }

    fn tuple_declaration(&mut self) -> Read<StmtKind> {
        self.next();
        let mut names = vec![self.name()?];
        while self.accept(",") {
            names.push(self.name()?);
        }
        self.expect("]")?;
        self.expect("=")?;
        Ok(StmtKind::DeclareTuple { names, value: self.value()? })
    }

    fn is_function(&self) -> bool {
        let mut depth = 0;
        for k in 1.. {
            let t = self.peek(k);
            match (t.kind, t.text.as_str()) {
                (Kind::End | Kind::Newline, _) => return false,
                (Kind::Op, "(" | "[") => depth += 1,
                (Kind::Op, ")" | "]") => {
                    depth -= 1;
                    if depth == 0 {
                        return self.is("=>", k + 1);
                    }
                }
                _ => {}
            }
        }
        false
    }

    fn function(&mut self) -> Read<Function> {
        let name = self.next().text;
        self.expect("(")?;
        let mut params = Vec::new();
        while !self.is(")", 0) {
            let kind = self.type_name();
            let name = self.name()?;
            let fallback = if self.accept("=") { Some(self.expression()?) } else { None };
            params.push(Param { name, fallback, kind });
            if !self.is(")", 0) {
                self.expect(",")?;
            }
        }
        self.expect(")")?;
        self.expect("=>")?;
        let body = if self.kind() == Kind::Newline {
            self.block()?
        } else {
            let pos = self.pos();
            vec![Stmt { pos, kind: StmtKind::Run(self.value()?) }]
        };
        Ok(Function { name, params, body, method: false })
    }

    fn is_typed_declaration(&self) -> bool {
        let mut k = 0;
        while self.is_qualifier(k) && self.is_name(k + 1) {
            k += 1;
        }
        let n = self.type_length(k);
        n > 0 && self.is_name(k + n) && self.is("=", k + n + 1)
    }

    fn declaration(&mut self, keep: Option<Keep>) -> Read<StmtKind> {
        let kind = self.type_name();
        let name = self.name()?;
        if !self.accept("=") {
            return self.fail(format!("Expected '=' after '{name}'"));
        }
        Ok(StmtKind::Declare { keep, kind, name, value: self.value()? })
    }

    fn block_expression(&mut self) -> Read<Expr> {
        self.deeper(|p| {
            let t = p.next();
            let kind = match t.text.as_str() {
                "if" => p.if_block(),
                "while" => Ok(ExprKind::While(Box::new(p.expression()?), p.block()?)),
                "for" => p.for_block(),
                _ => p.switch_block(),
            }?;
            Ok(Expr { pos: t.pos, kind })
        })
    }

    fn if_block(&mut self) -> Read<ExprKind> {
        let condition = Box::new(self.expression()?);
        let then = self.block()?;
        if !self.is("else", 0) {
            return Ok(ExprKind::If(condition, then, None));
        }
        let pos = self.next().pos;
        let otherwise = if self.is("if", 0) {
            vec![Stmt { pos, kind: StmtKind::Run(self.block_expression()?) }]
        } else {
            self.block()?
        };
        Ok(ExprKind::If(condition, then, Some(otherwise)))
    }

    fn for_block(&mut self) -> Read<ExprKind> {
        if self.accept("[") {
            let index = Some(self.name()?);
            self.expect(",")?;
            let item = self.name()?;
            self.expect("]")?;
            self.expect("in")?;
            return self.for_in(index, item);
        }
        self.type_name();
        let name = self.name()?;
        if self.accept("in") {
            return self.for_in(None, name);
        }
        self.expect("=")?;
        let from = self.expression()?;
        self.expect("to")?;
        let to = self.expression()?;
        let by = if self.accept("by") { Some(self.expression()?) } else { None };
        Ok(ExprKind::For(Box::new(For { name, from, to, by, body: self.block()? })))
    }

    fn for_in(&mut self, index: Option<String>, item: String) -> Read<ExprKind> {
        let list = self.expression()?;
        Ok(ExprKind::ForIn(Box::new(ForIn { index, item, list, body: self.block()? })))
    }

    fn switch_block(&mut self) -> Read<ExprKind> {
        let subject = if self.kind() == Kind::Newline { None } else { Some(self.expression()?) };
        if !self.accept_kind(Kind::Newline) {
            let found = describe(self.token());
            return self.fail(format!("Expected end of line after switch but found {found}"));
        }
        if !self.accept_kind(Kind::Indent) {
            return self.fail("Expected switch cases");
        }
        let (mut cases, mut fallback) = (Vec::new(), None);
        self.indented(|p| {
            if p.accept("=>") {
                fallback = Some(p.case_body()?);
                return Ok(());
            }
            let wanted = p.expression()?;
            p.expect("=>")?;
            cases.push((wanted, p.case_body()?));
            Ok(())
        })?;
        Ok(ExprKind::Switch(Box::new(Switch { subject, cases, fallback })))
    }

    /// `=> runtime.error("…"), na`: statements after commas run in order, and the last one gives the case its value.
    fn case_body(&mut self) -> Read<Block> {
        let mut body = Vec::new();
        loop {
            if self.kind() == Kind::Newline {
                body.extend(self.block()?);
                return Ok(body);
            }
            let statement = self.case_statement()?;
            let ends_itself =
                matches!(&statement.kind, StmtKind::Run(e) | StmtKind::Assign { value: e, .. } if is_block(e));
            body.push(statement);
            if self.accept(",") {
                continue;
            }
            if !ends_itself {
                self.end_of_statement()?;
            }
            return Ok(body);
        }
    }

    fn case_statement(&mut self) -> Read<Stmt> {
        let pos = self.pos();
        let op = if self.is_name(0) { self.sign(1).and_then(assign_op) } else { None };
        let kind = if let Some(op) = op {
            let name = self.next().text;
            self.next();
            StmtKind::Assign { name, op, value: self.expression_or_block()? }
        } else if self.accept("break") {
            StmtKind::Break
        } else if self.accept("continue") {
            StmtKind::Continue
        } else {
            StmtKind::Run(self.expression_or_block()?)
        };
        Ok(Stmt { pos, kind })
    }

    fn expression(&mut self) -> Read<Expr> {
        self.deeper(|p| {
            let condition = p.binary(0)?;
            let pos = p.pos();
            if !p.accept("?") {
                return Ok(condition);
            }
            let then = p.expression()?;
            p.expect(":")?;
            let otherwise = p.expression()?;
            Ok(Expr { pos, kind: ExprKind::Ternary(Box::new([condition, then, otherwise])) })
        })
    }

    fn binary(&mut self, loosest: u8) -> Read<Expr> {
        let mut left = self.unary()?;
        while let Some((op, binds)) = self.sign(0).and_then(binary_op).filter(|(_, binds)| *binds >= loosest) {
            let pos = self.next().pos;
            let right = if binds == TIGHTEST { self.unary()? } else { self.binary(binds + 1)? };
            left = Expr { pos, kind: ExprKind::Binary(op, Box::new(left), Box::new(right)) };
        }
        Ok(left)
    }

    fn unary(&mut self) -> Read<Expr> {
        let sign = match self.sign(0) {
            Some("-") => Sign::Minus,
            Some("+") => Sign::Plus,
            Some("not") => Sign::Not,
            _ => return self.postfix(),
        };
        let pos = self.next().pos;
        let of = self.deeper(Parser::unary)?;
        Ok(Expr { pos, kind: ExprKind::Unary(sign, Box::new(of)) })
    }

    fn postfix(&mut self) -> Read<Expr> {
        let mut e = self.primary()?;
        loop {
            let pos = self.pos();
            if self.accept("(") {
                let (args, named) = self.args()?;
                let pos = if matches!(e.kind, ExprKind::Member(..) | ExprKind::Name(_)) { e.pos } else { pos };
                e = Expr { pos, kind: ExprKind::Call(Box::new(Call { callee: e, args, named, type_args: vec![] })) };
            } else if self.accept("[") {
                let index = self.expression()?;
                self.expect("]")?;
                e = Expr { pos, kind: ExprKind::Index(Box::new(e), Box::new(index)) };
            } else if self.accept(".") {
                if !matches!(self.kind(), Kind::Name | Kind::Keyword) {
                    return self.fail(format!("Expected a name after '.' but found {}", describe(self.token())));
                }
                let name = self.next().text;
                e = Expr { pos: e.pos, kind: ExprKind::Member(Box::new(e), name) };
                if self.is("<", 0) && self.is_type_args() {
                    let type_args = self.type_args()?;
                    self.expect("(")?;
                    let (args, named) = self.args()?;
                    let pos = e.pos;
                    e = Expr { pos, kind: ExprKind::Call(Box::new(Call { callee: e, args, named, type_args })) };
                }
            } else {
                return Ok(e);
            }
        }
    }

    fn is_type_args(&self) -> bool {
        let mut k = 1;
        while self.is_name(k) {
            while self.is(".", k + 1) && self.is_name(k + 2) {
                k += 2;
            }
            match self.peek(k + 1).text.as_str() {
                ">" => return self.is("(", k + 2),
                "," => k += 2,
                _ => return false,
            }
        }
        false
    }

    fn type_args(&mut self) -> Read<Vec<String>> {
        self.expect("<")?;
        let mut out = Vec::new();
        loop {
            let mut name = self.name()?;
            while self.accept(".") {
                name = format!("{name}.{}", self.name()?);
            }
            out.push(name);
            if !self.accept(",") {
                break;
            }
        }
        self.expect(">")?;
        Ok(out)
    }

    fn args(&mut self) -> Read<(Vec<Expr>, Vec<Named>)> {
        let (mut args, mut named) = (Vec::new(), Vec::new());
        while !self.is(")", 0) {
            if matches!(self.kind(), Kind::Name | Kind::Keyword) && self.is("=", 1) {
                let Token { text: name, pos, .. } = self.next();
                self.next();
                named.push(Named { name, value: self.expression()?, pos });
            } else if named.is_empty() {
                args.push(self.expression()?);
            } else {
                return self.fail("Positional arguments must come before named ones");
            }
            if !self.is(")", 0) {
                self.expect(",")?;
            }
        }
        self.next();
        Ok((args, named))
    }

    fn primary(&mut self) -> Read<Expr> {
        let Token { kind, text, pos } = self.token().clone();
        let kind = match (kind, text.as_str()) {
            (Kind::Number, _) => ExprKind::Number {
                value: text.parse().map_err(|_| Problem::new("Invalid number", pos))?,
                whole: !text.contains(['.', 'e', 'E']),
            },
            (Kind::Text, _) => ExprKind::Text(text),
            (Kind::Color, _) => {
                let digits = u32::from_str_radix(&text[1..], 16).unwrap_or(0);
                ExprKind::Color(if text.len() == 7 { digits << 8 | 0xff } else { digits })
            }
            (Kind::Name, _) => ExprKind::Name(text),
            (Kind::Keyword, "true" | "false") => ExprKind::Bool(text == "true"),
            (Kind::Keyword, "na") if self.is("(", 1) => ExprKind::Name(text),
            (Kind::Keyword, "na") => ExprKind::Na,
            _ if self.starts_block() => return self.block_expression(),
            (Kind::Op, "(") => {
                self.next();
                let e = self.expression()?;
                self.expect(")")?;
                return Ok(e);
            }
            (Kind::Op, "[") => {
                self.next();
                let mut items = Vec::new();
                while !self.is("]", 0) {
                    items.push(self.expression()?);
                    if !self.is("]", 0) {
                        self.expect(",")?;
                    }
                }
                ExprKind::Tuple(items)
            }
            _ => return self.fail(format!("Unexpected {}", describe(self.token()))),
        };
        self.next();
        Ok(Expr { pos, kind })
    }
}

pub fn parse(source: &str) -> Result<Script, Problem> {
    let lexed = lex(source)?;
    let body = Parser { tokens: lexed.tokens, at: 0, depth: 0 }.script()?;
    Ok(Script { body, version: lexed.version, comments: lexed.comments })
}
