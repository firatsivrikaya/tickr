use crate::Pos;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sign {
    Minus,
    Plus,
    Not,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Add,
    Subtract,
    Multiply,
    Divide,
    Remainder,
    Equal,
    Different,
    Less,
    Greater,
    LessOrEqual,
    GreaterOrEqual,
    And,
    Or,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Expr {
    pub pos: Pos,
    pub kind: ExprKind,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ExprKind {
    Number {
        value: f64,
        whole: bool,
    },
    Text(String),
    Bool(bool),
    Na,
    /// Red, green, blue and strength.
    Color(u32),
    Name(String),
    Member(Box<Expr>, String),
    Call(Box<Call>),
    Index(Box<Expr>, Box<Expr>),
    Unary(Sign, Box<Expr>),
    Binary(Op, Box<Expr>, Box<Expr>),
    Ternary(Box<[Expr; 3]>),
    Tuple(Vec<Expr>),
    If(Box<Expr>, Block, Option<Block>),
    For(Box<For>),
    ForIn(Box<ForIn>),
    While(Box<Expr>, Block),
    Switch(Box<Switch>),
    /// Something the compiler has worked out already, by where it is kept.
    Held(u32),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    pub callee: Expr,
    pub args: Vec<Expr>,
    pub named: Vec<Named>,
    pub type_args: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Named {
    pub name: String,
    pub value: Expr,
    pub pos: Pos,
}

#[derive(Clone, Debug, PartialEq)]
pub struct For {
    pub name: String,
    pub from: Expr,
    pub to: Expr,
    pub by: Option<Expr>,
    pub body: Block,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ForIn {
    pub index: Option<String>,
    pub item: String,
    pub list: Expr,
    pub body: Block,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Switch {
    pub subject: Option<Expr>,
    pub cases: Vec<(Expr, Block)>,
    pub fallback: Option<Block>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Keep {
    /// `var`: kept from bar to bar.
    Bars,
    /// `varip`: kept from tick to tick as well.
    Ticks,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Param {
    pub name: String,
    pub fallback: Option<Expr>,
    pub kind: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Field {
    pub name: String,
    pub value: Option<Expr>,
    pub pos: Pos,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Function {
    pub name: String,
    pub params: Vec<Param>,
    pub body: Block,
    pub method: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stmt {
    pub pos: Pos,
    pub kind: StmtKind,
}

#[derive(Clone, Debug, PartialEq)]
pub enum StmtKind {
    Declare {
        keep: Option<Keep>,
        kind: Option<String>,
        name: String,
        value: Expr,
    },
    DeclareTuple {
        names: Vec<String>,
        value: Expr,
    },
    /// `:=`, or an operator before the `=`.
    Assign {
        name: String,
        op: Option<Op>,
        value: Expr,
    },
    AssignField {
        object: Expr,
        field: String,
        op: Option<Op>,
        value: Expr,
    },
    Run(Expr),
    Function(Function),
    Type {
        name: String,
        fields: Vec<Field>,
    },
    Enum {
        name: String,
        members: Vec<Field>,
    },
    Import {
        library: String,
        alias: String,
    },
    Break,
    Continue,
}

pub type Block = Vec<Stmt>;

#[derive(Clone, Debug, PartialEq)]
pub struct Script {
    pub body: Block,
    pub version: u32,
    pub comments: Vec<String>,
}
