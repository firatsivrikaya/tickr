use crate::Pos;
use crate::ast;
use crate::broker::Config;
use crate::builtins::{Builtin, Does, Named, Site};
use crate::color::{self, with_transparency};
use crate::compile::Program;
use crate::heap::{Object, Record};
use crate::library::{items, place};
use crate::matrices;
use crate::runtime::{Ask, Fail, MAX_WORK, Ring, Runtime, Source, fail};
use crate::timeframe::Timeframe;
use crate::value::{Value, whole};
use tickr_study::color::Color;
use tickr_study::def::{Mark, Place};

/// Where a value is kept while a script runs: a variable, a constant or something in passing.
pub type Reg = u32;

pub const NOWHERE: Reg = u32::MAX;
pub const MAX_HISTORY: usize = 5000;
const DEEPEST_CALL: usize = 100;

#[derive(Clone, Copy, Debug)]
pub enum Op {
    Move {
        to: Reg,
        a: Reg,
    },
    /// Reads a variable of the script itself from inside a function.
    LoadRoot {
        to: Reg,
        slot: Reg,
    },
    StoreRoot {
        slot: Reg,
        a: Reg,
    },
    Binary {
        op: ast::Op,
        to: Reg,
        a: Reg,
        b: Reg,
    },
    Add {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    Divide {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    And {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    Or {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    Subtract {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    Multiply {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    Less {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    Greater {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    Equal {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    /// Goes on elsewhere unless the comparison holds.
    UnlessLess {
        a: Reg,
        b: Reg,
        to: u32,
    },
    UnlessGreater {
        a: Reg,
        b: Reg,
        to: u32,
    },
    UnlessLessOrEqual {
        a: Reg,
        b: Reg,
        to: u32,
    },
    UnlessGreaterOrEqual {
        a: Reg,
        b: Reg,
        to: u32,
    },
    UnlessEqual {
        a: Reg,
        b: Reg,
        to: u32,
    },
    /// The built-ins scripts call most, without the way round a general call takes.
    Nz {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    IsNa {
        to: Reg,
        a: Reg,
    },
    Apply {
        to: Reg,
        a: Reg,
        f: fn(f64) -> f64,
    },
    Apply2 {
        to: Reg,
        a: Reg,
        b: Reg,
        f: fn(f64, f64) -> f64,
    },
    ArraySet {
        to: Reg,
        a: Reg,
        index: Reg,
        value: Reg,
    },
    ArrayGet {
        to: Reg,
        a: Reg,
        index: Reg,
    },
    ArraySize {
        to: Reg,
        a: Reg,
    },
    /// Up to v5, dividing two whole constants leaves out what is behind the point.
    DivideWhole {
        to: Reg,
        a: Reg,
        b: Reg,
    },
    Unary {
        sign: ast::Sign,
        to: Reg,
        a: Reg,
    },
    Truth {
        to: Reg,
        a: Reg,
    },
    Jump(u32),
    Unless {
        a: Reg,
        to: u32,
    },
    When {
        a: Reg,
        to: u32,
    },
    WhenNa {
        a: Reg,
        to: u32,
    },
    /// Skips the first value of a `var` that has one.
    WhenBegun {
        slot: Reg,
        to: u32,
    },
    Begun {
        slot: Reg,
    },
    Source {
        to: Reg,
        source: Source,
    },
    Past {
        to: Reg,
        slot: Reg,
        back: Reg,
    },
    PastRoot {
        to: Reg,
        slot: Reg,
        back: Reg,
    },
    PastSource {
        to: Reg,
        source: Source,
        back: Reg,
    },
    Call {
        to: Reg,
        function: u32,
        args: u32,
        site: u32,
    },
    Builtin {
        to: Reg,
        builtin: u32,
        args: u32,
        site: u32,
    },
    Named {
        to: Reg,
        named: u32,
        site: u32,
    },
    Tuple {
        to: Reg,
        items: u32,
    },
    Untuple {
        a: Reg,
        into: u32,
    },
    /// Takes three places from `at`: where the loop is, where it ends and its step.
    ForBegin {
        at: Reg,
        bounds: u32,
        end: u32,
    },
    ForTest {
        at: Reg,
        slot: Reg,
        end: u32,
    },
    ForNext {
        at: Reg,
        back: u32,
    },
    Toil,
    /// Takes three places from `at`: the items, how far it is, and a map's keys.
    EachBegin {
        at: Reg,
        a: Reg,
        end: u32,
    },
    EachNext {
        at: Reg,
        index: Reg,
        item: Reg,
        end: u32,
    },
    New {
        to: Reg,
        kind: u32,
        fields: u32,
    },
    Field {
        to: Reg,
        a: Reg,
        name: u32,
    },
    SetField {
        a: Reg,
        name: u32,
        op: Option<ast::Op>,
        value: Reg,
    },
    CopyRecord {
        to: Reg,
        a: Reg,
    },
    UnlessKind {
        a: Reg,
        kind: u32,
        to: u32,
    },
    /// Before the first of the functions a method may be: goes on elsewhere unless `a` is of the kind this one is for, or
    /// to the end with na when it is na.
    Receive {
        a: Reg,
        kind: u32,
        to: u32,
        out: Reg,
        end: u32,
    },
    Drawings {
        to: Reg,
        list: u32,
    },
    Input {
        to: Reg,
        input: u32,
    },
    InputSource {
        to: Reg,
        input: u32,
        line: u32,
    },
    Request {
        to: Reg,
        request: u32,
        symbol: Reg,
        timeframe: Reg,
    },
    RequestAll {
        to: Reg,
        request: u32,
        symbol: Reg,
        timeframe: Reg,
    },
    HeikinAshi {
        to: Reg,
        price: Source,
        site: u32,
    },
    Secure {
        call: u32,
        a: Reg,
    },
    /// Puts a value, or each one of a tuple, in an array of its own.
    Wrap {
        to: Reg,
        a: Reg,
        tuple: u32,
    },
    Show {
        series: u32,
        a: Reg,
    },
    ShowColored {
        series: u32,
        a: Reg,
        color: Reg,
        transparency: Reg,
    },
    ShowTruth {
        series: u32,
        a: Reg,
    },
    Paint {
        series: u32,
        color: Reg,
        transparency: Reg,
    },
    Gradient {
        series: u32,
        ends: u32,
    },
    Mark {
        shape: u32,
        a: Reg,
        look: u32,
    },
    Arrow {
        a: Reg,
        look: u32,
    },
    Fail {
        text: Reg,
    },
    Return {
        a: Reg,
    },
}

/// What a value is, for picking a method.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    Array,
    Map,
    Matrix,
    Line,
    Label,
    Box,
    Table,
    Text,
    Bool,
    Color,
    Number,
    Record(usize),
    /// A type no value has.
    Unknown,
}

/// How a `plotshape` or `plotchar` marks a bar.
#[derive(Clone, Copy, Debug)]
pub struct Shape {
    pub absolute: bool,
    pub below: bool,
    pub up: bool,
    pub dot: bool,
    pub away: bool,
}

/// Where a request for other bars goes on when it turns out to be for the chart's own.
#[derive(Clone, Copy, Debug)]
pub struct Request {
    pub call: usize,
    pub lookahead: bool,
    pub gaps: bool,
    pub own: usize,
    pub heikin_ashi: usize,
    /// How many values a tuple of a shorter interval has, or 0.
    pub tuple: usize,
}

#[derive(Clone, Debug, Default)]
pub struct Function {
    pub code: Vec<Op>,
    /// Where in the script each instruction is from.
    pub places: Vec<Pos>,
    pub lists: Vec<Vec<Reg>>,
    pub slots: usize,
    pub constants: Vec<Value>,
    pub temporaries: usize,
    pub vars: Vec<usize>,
    /// How far back each variable is asked for.
    pub depths: Vec<usize>,
    /// The variables that are asked for on earlier bars.
    pub kept: Vec<usize>,
    pub sites: usize,
}

enum State {
    Empty,
    Frame(Box<Frame>),
    Kept(Site),
    /// The open and close of the last averaged candle.
    Candle(f64, f64),
}

/// The variables of the script, or of a function at one place it is called from.
pub struct Frame {
    function: usize,
    regs: Vec<Value>,
    /// What each `var` was when the last bar closed.
    saved: Vec<Value>,
    begun: Vec<bool>,
    begun_before: Vec<bool>,
    rings: Vec<Option<Ring>>,
    sites: Vec<State>,
    touched: bool,
}

impl Frame {
    pub fn new(program: &Program, function: usize) -> Frame {
        let f = &program.functions[function];
        let mut regs = vec![Value::Na; f.slots];
        regs.extend(f.constants.iter().cloned());
        regs.resize(f.slots + f.constants.len() + f.temporaries, Value::Na);
        Frame {
            function,
            regs,
            saved: vec![Value::Na; f.slots],
            begun: vec![false; f.slots],
            begun_before: vec![false; f.slots],
            rings: f.depths.iter().map(|d| (*d > 0).then(|| Ring::new(*d))).collect(),
            sites: (0..f.sites).map(|_| State::Empty).collect(),
            touched: false,
        }
    }

    /// Makes ready for a bar. A call that comes back on the same bar finds its variables as it left them.
    fn enter(&mut self, program: &Program) {
        if std::mem::replace(&mut self.touched, true) {
            return;
        }
        let f = &program.functions[self.function];
        self.regs[..f.slots].fill(Value::Na);
        for &slot in &f.vars {
            self.begun[slot] = self.begun_before[slot];
            if self.begun[slot] {
                self.regs[slot] = self.saved[slot].clone();
            }
        }
    }

    fn leave(&mut self, program: &Program, commit: bool) {
        if !std::mem::replace(&mut self.touched, false) {
            return;
        }
        if commit {
            let f = &program.functions[self.function];
            for &slot in &f.kept {
                if let Some(ring) = &mut self.rings[slot] {
                    ring.push(self.regs[slot].clone());
                }
            }
            for &slot in &f.vars {
                self.saved[slot] = self.regs[slot].clone();
                self.begun_before[slot] = self.begun[slot];
            }
        }
        for site in &mut self.sites {
            if let State::Frame(f) = site {
                f.leave(program, commit);
            }
        }
    }

    /// Everything it holds between bars.
    fn held<'a>(&'a self, into: &mut Vec<&'a Value>) {
        into.extend(&self.saved);
        into.extend(self.rings.iter().flatten().flat_map(|r| r.items()));
        for site in &self.sites {
            if let State::Frame(f) = site {
                f.held(into);
            }
        }
    }
}

/// What a variable was so many bars back. None for what it is now.
#[inline(always)]
fn past<'a>(rings: &'a [Option<Ring>], slot: Reg, back: &Value) -> Option<&'a Value> {
    match steps_back(back) {
        None => Some(&Value::Na),
        Some(0) => None,
        Some(back) => Some(rings[slot as usize].as_ref().map_or(&Value::Na, |r| r.get(back))),
    }
}

fn steps_back(v: &Value) -> Option<usize> {
    let k = v.number();
    (k > -1.0).then(|| k.min(MAX_HISTORY as f64 + 1.0) as usize)
}

/// Why a run ended early, and where.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stop {
    pub message: String,
    pub pos: Pos,
}

pub const HEIKIN_ASHI: &str = "heikinashi:";

pub fn binary(op: ast::Op, a: &Value, b: &Value) -> Value {
    let numbers = || (a.number(), b.number());
    match op {
        ast::Op::Add => match (a, b) {
            (Value::Number(a), Value::Number(b)) => Value::Number(a + b),
            _ => a.plus(b),
        },
        ast::Op::Subtract => Value::Number(a.number() - b.number()),
        ast::Op::Multiply => Value::Number(a.number() * b.number()),
        ast::Op::Divide => Value::Number(a.number() / b.number()),
        ast::Op::Remainder => Value::Number(a.number() % b.number()),
        ast::Op::Equal => a.equals(b).into(),
        // A comparison is a bool, and Pine bools are never na: with an na side it is false, not "unequal".
        ast::Op::Different => (!a.is_na() && !b.is_na() && !a.equals(b)).into(),
        ast::Op::Less => (numbers().0 < numbers().1).into(),
        ast::Op::Greater => (numbers().0 > numbers().1).into(),
        ast::Op::LessOrEqual => (numbers().0 <= numbers().1).into(),
        ast::Op::GreaterOrEqual => (numbers().0 >= numbers().1).into(),
        ast::Op::And => (a.is_true() && b.is_true()).into(),
        ast::Op::Or => (a.is_true() || b.is_true()).into(),
    }
}

#[inline(always)]
fn equal(a: &Value, b: &Value) -> bool {
    if let (Value::Number(a), Value::Number(b)) = (a, b) { a == b } else { a.equals(b) }
}

pub fn unary(sign: ast::Sign, a: &Value) -> Value {
    match sign {
        ast::Sign::Minus => Value::Number(-a.number()),
        ast::Sign::Plus => Value::Number(a.number()),
        ast::Sign::Not => (!a.is_true()).into(),
    }
}

#[inline]
fn is_kind(v: &Value, kind: &Kind, rt: &Runtime) -> bool {
    match v {
        Value::Number(_) => *kind == Kind::Number,
        Value::Bool(_) => *kind == Kind::Bool,
        Value::Text(_) => *kind == Kind::Text,
        Value::Color(_) => *kind == Kind::Color,
        Value::Ref(h) => match (rt.heap.get(*h), kind) {
            (Some(Object::Record(r)), Kind::Record(kind)) => r.kind == *kind,
            (Some(Object::Array(_)), Kind::Array)
            | (Some(Object::Map(_)), Kind::Map)
            | (Some(Object::Matrix(_)), Kind::Matrix)
            | (Some(Object::Line(_)), Kind::Line)
            | (Some(Object::Label(_)), Kind::Label)
            | (Some(Object::Box(_)), Kind::Box)
            | (Some(Object::Table(_)), Kind::Table) => true,
            _ => false,
        },
        _ => false,
    }
}

fn record<'a>(v: &Value, rt: &'a Runtime) -> Option<&'a Record> {
    match v.handle().and_then(|h| rt.heap.get(h)) {
        Some(Object::Record(r)) => Some(r),
        _ => None,
    }
}

fn tinted(c: Color, transparency: &Value) -> Color {
    if transparency.is_na() { c } else { with_transparency(c, transparency.number()) }
}

#[inline(always)]
fn element<'a>(rt: &'a Runtime, regs: &[Value], array: Reg, index: Reg) -> Option<&'a Value> {
    let Value::Ref(h) = regs[array as usize] else {
        return None;
    };
    rt.heap.array(h)?.items().get(whole(regs[index as usize].number())?)
}

#[inline(always)]
fn copy(regs: &mut [Value], to: Reg, a: Reg) {
    if let Ok([to, a]) = regs.get_disjoint_mut([to as usize, a as usize]) {
        to.copy_from(a);
    }
}

/// Runs a compiled script.
pub struct Machine<'a> {
    program: &'a Program,
    rt: &'a mut Runtime,
    args: Vec<Value>,
    depth: usize,
}

enum Asked {
    Own,
    HeikinAshi,
    Made(Value),
}

impl Machine<'_> {
    fn run(&mut self, f: &mut Frame, mut root: Option<&mut Frame>) -> Result<Value, Stop> {
        let program = self.program;
        let function = &program.functions[f.function];
        let mut at = 0;
        loop {
            // What scripts do most is done here, where the values stay at hand from one instruction to the next.
            let Frame { regs, rings, begun, .. } = &mut *f;
            let regs = &mut regs[..];
            let op = loop {
                let op = &function.code[at];
                at += 1;
                match *op {
                    Op::Move { to, a } => copy(regs, to, a),
                    Op::Add { to, a, b } => {
                        let (a, b) = (&regs[a as usize], &regs[b as usize]);
                        if let (Value::Number(a), Value::Number(b)) = (a, b) {
                            let v = a + b;
                            regs[to as usize].put(v);
                        } else {
                            let v = a.plus(b);
                            regs[to as usize].set(v);
                        }
                    }
                    Op::Divide { to, a, b } => {
                        let v = regs[a as usize].number() / regs[b as usize].number();
                        regs[to as usize].put(v);
                    }
                    Op::And { to, a, b } => {
                        let v = regs[a as usize].is_true() && regs[b as usize].is_true();
                        regs[to as usize].put_truth(v);
                    }
                    Op::Or { to, a, b } => {
                        let v = regs[a as usize].is_true() || regs[b as usize].is_true();
                        regs[to as usize].put_truth(v);
                    }
                    Op::Subtract { to, a, b } => {
                        let v = regs[a as usize].number() - regs[b as usize].number();
                        regs[to as usize].put(v);
                    }
                    Op::Multiply { to, a, b } => {
                        let v = regs[a as usize].number() * regs[b as usize].number();
                        regs[to as usize].put(v);
                    }
                    Op::Less { to, a, b } => {
                        let v = regs[a as usize].number() < regs[b as usize].number();
                        regs[to as usize].put_truth(v);
                    }
                    Op::Greater { to, a, b } => {
                        let v = regs[a as usize].number() > regs[b as usize].number();
                        regs[to as usize].put_truth(v);
                    }
                    Op::Equal { to, a, b } => {
                        regs[to as usize].put_truth(equal(&regs[a as usize], &regs[b as usize]));
                    }
                    Op::UnlessLess { a, b, to } => {
                        at = if regs[a as usize].number() < regs[b as usize].number() { at } else { to as usize };
                    }
                    Op::UnlessGreater { a, b, to } => {
                        at = if regs[a as usize].number() > regs[b as usize].number() { at } else { to as usize };
                    }
                    Op::UnlessLessOrEqual { a, b, to } => {
                        at = if regs[a as usize].number() <= regs[b as usize].number() { at } else { to as usize };
                    }
                    Op::UnlessGreaterOrEqual { a, b, to } => {
                        at = if regs[a as usize].number() >= regs[b as usize].number() { at } else { to as usize };
                    }
                    Op::UnlessEqual { a, b, to } => {
                        if !equal(&regs[a as usize], &regs[b as usize]) {
                            at = to as usize;
                        }
                    }
                    Op::Nz { to, a, b } => {
                        let v = if regs[a as usize].is_na() { b } else { a };
                        copy(regs, to, v);
                    }
                    Op::IsNa { to, a } => regs[to as usize].put_truth(regs[a as usize].is_na()),
                    Op::Apply { to, a, f: does } => {
                        regs[to as usize].put(does(regs[a as usize].number()));
                    }
                    Op::Apply2 { to, a, b, f: does } => {
                        let v = does(regs[a as usize].number(), regs[b as usize].number());
                        regs[to as usize].put(v);
                    }
                    Op::Binary { op, to, a, b } => {
                        let v = binary(op, &regs[a as usize], &regs[b as usize]);
                        regs[to as usize].set(v);
                    }
                    Op::DivideWhole { to, a, b } => {
                        let v = regs[a as usize].number() / regs[b as usize].number();
                        regs[to as usize].put(v.trunc());
                    }
                    Op::Unary { sign, to, a } => {
                        let v = unary(sign, &regs[a as usize]);
                        regs[to as usize].set(v);
                    }
                    Op::Truth { to, a } => regs[to as usize].put_truth(regs[a as usize].is_true()),
                    Op::Jump(to) => at = to as usize,
                    Op::Unless { a, to } => {
                        if !regs[a as usize].is_true() {
                            at = to as usize;
                        }
                    }
                    Op::When { a, to } => {
                        if regs[a as usize].is_true() {
                            at = to as usize;
                        }
                    }
                    Op::WhenNa { a, to } => {
                        if regs[a as usize].is_na() {
                            at = to as usize;
                        }
                    }
                    Op::WhenBegun { slot, to } => {
                        if begun[slot as usize] {
                            at = to as usize;
                        }
                    }
                    Op::Begun { slot } => begun[slot as usize] = true,
                    Op::Source { to, source } => regs[to as usize].put(self.rt.source(source)),
                    Op::Past { to, slot, back } => match past(rings, slot, &regs[back as usize]) {
                        Some(v) => regs[to as usize].copy_from(v),
                        None => copy(regs, to, slot),
                    },
                    Op::PastSource { to, source, back } => {
                        let to = to as usize;
                        match steps_back(&regs[back as usize]) {
                            None => regs[to] = Value::Na,
                            Some(0) => regs[to].put(self.rt.source(source)),
                            Some(back) => {
                                let ring = self.rt.histories[source as usize].as_ref();
                                regs[to].copy_from(ring.map_or(&Value::Na, |r| r.get(back)));
                            }
                        }
                    }
                    Op::ForTest { at: base, slot, end } => {
                        let part = |k: usize| regs[base as usize + k].number();
                        let (i, last, step) = (part(0), part(1), part(2));
                        if if step > 0.0 { i > last } else { i < last } {
                            at = end as usize;
                        } else {
                            regs[slot as usize].put(i);
                        }
                    }
                    Op::ForNext { at: base, back } if self.rt.work < MAX_WORK => {
                        self.rt.work += 1;
                        let base = base as usize;
                        regs[base].put(regs[base].number() + regs[base + 2].number());
                        at = back as usize;
                    }
                    // Whole and inside, as nearly every one is; the rest take the longer way.
                    Op::ArrayGet { to, a, index } if element(self.rt, regs, a, index).is_some() => {
                        if let Some(v) = element(self.rt, regs, a, index) {
                            regs[to as usize].copy_from(v);
                        }
                    }
                    Op::ArraySet { to, a, index, value }
                        if self.rt.heap.set_item(&regs[a as usize], &regs[index as usize], &regs[value as usize]) =>
                    {
                        regs[to as usize] = Value::Na;
                    }
                    Op::Return { a } => return Ok(regs[a as usize].clone()),
                    Op::LoadRoot { to, slot } => {
                        if let Some(root) = &root {
                            regs[to as usize].copy_from(&root.regs[slot as usize]);
                        }
                    }
                    Op::UnlessKind { a, kind, to } => {
                        if !is_kind(&regs[a as usize], &program.kinds[kind as usize], self.rt) {
                            at = to as usize;
                        }
                    }
                    Op::Receive { a, kind, to, out, end } => {
                        let v = &regs[a as usize];
                        if !is_kind(v, &program.kinds[kind as usize], self.rt) {
                            if v.is_na() {
                                regs[out as usize] = Value::Na;
                                at = end as usize;
                            } else {
                                at = to as usize;
                            }
                        }
                    }
                    Op::Input { to, input } => {
                        regs[to as usize].copy_from(&self.rt.inputs[input as usize]);
                    }
                    Op::Field { to, a, name } => {
                        let r = record(&regs[a as usize], self.rt);
                        let v = r.and_then(|r| program.types[r.kind].place(name as usize).map(|k| &r.fields[k]));
                        regs[to as usize].copy_from(v.unwrap_or(&Value::Na));
                    }
                    _ => break op,
                }
            };
            match *op {
                Op::StoreRoot { slot, a } => {
                    if let Some(root) = &mut root {
                        root.regs[slot as usize].copy_from(&f.regs[a as usize]);
                    }
                }
                Op::PastRoot { to, slot, back } => {
                    if let Some(root) = &root {
                        let v = past(&root.rings, slot, &f.regs[back as usize]);
                        f.regs[to as usize].copy_from(v.unwrap_or(&root.regs[slot as usize]));
                    }
                }
                Op::Call { to, function: called, args, site } => {
                    let mut child = match std::mem::replace(&mut f.sites[site as usize], State::Empty) {
                        State::Frame(child) => child,
                        _ => Box::new(Frame::new(program, called as usize)),
                    };
                    child.enter(program);
                    for (k, a) in function.lists[args as usize].iter().enumerate() {
                        child.regs[k].copy_from(&f.regs[*a as usize]);
                    }
                    self.depth += 1;
                    let v = if self.depth > DEEPEST_CALL {
                        let message = "Functions call each other too deeply".to_string();
                        Err(Stop { message, pos: function.places[at - 1] })
                    } else {
                        match root.as_deref_mut() {
                            Some(root) => self.run(&mut child, Some(root)),
                            None => self.run(&mut child, Some(f)),
                        }
                    };
                    self.depth -= 1;
                    f.sites[site as usize] = State::Frame(child);
                    f.regs[to as usize].set(v?);
                }
                ref other => {
                    let pos = function.places[at - 1];
                    match self.step(other, f, function) {
                        Ok(Some(to)) => at = to,
                        Ok(None) => {}
                        Err(e) => {
                            return Err(Stop { message: e.message.into_owned(), pos: e.pos.unwrap_or(pos) });
                        }
                    }
                }
            }
        }
    }

    /// The rarer instructions. Gives where to go on when it isn't the next one.
    fn step(&mut self, op: &Op, f: &mut Frame, function: &Function) -> Result<Option<usize>, Fail> {
        let program = self.program;
        let rt = &mut *self.rt;
        let made = match *op {
            Op::ArrayGet { to, a, index } => {
                let all = items(&f.regs[a as usize], rt)?;
                (to, all[place(f.regs[index as usize].number(), all.len())?].clone())
            }
            Op::ArraySet { to, a, index, value } => {
                let at = place(f.regs[index as usize].number(), items(&f.regs[a as usize], rt)?.len())?;
                let array = f.regs[a as usize].handle().and_then(|h| rt.heap.array_mut(h));
                if let Some(array) = array {
                    array.items_mut()[at] = f.regs[value as usize].clone();
                }
                (to, Value::Na)
            }
            Op::ArraySize { to, a } => (to, Value::Number(items(&f.regs[a as usize], rt)?.len() as f64)),
            Op::Builtin { to, builtin, args, site } => {
                self.args.clear();
                self.args.extend(function.lists[args as usize].iter().map(|a| f.regs[*a as usize].clone()));
                let Builtin { does, .. } = program.builtins[builtin as usize];
                let given = match does {
                    Does::Plain(does) => does(&self.args, rt),
                    Does::Kept(make) => {
                        if rt.commit {
                            self.args.iter().filter(|v| v.handle().is_some()).for_each(|v| rt.heap.pin(v));
                        }
                        kept(&mut f.sites[site as usize], make)(&self.args, rt)
                    }
                };
                // Taken apart at once, for the same reason that values are written field by field.
                let to = &mut f.regs[to as usize];
                match given {
                    Ok(Value::Number(v)) => to.put(v),
                    Ok(Value::Bool(v)) => to.put_truth(v),
                    Ok(v) => *to = v,
                    Err(e) => return Err(e),
                }
                return Ok(None);
            }
            Op::Named { to, named, site } => (
                to,
                match program.named[named as usize] {
                    Named::Read(read) => read(rt),
                    Named::Kept(make) => kept(&mut f.sites[site as usize], make)(&[], rt)?,
                },
            ),
            Op::Tuple { to, items } => {
                (to, Value::tuple(function.lists[items as usize].iter().map(|a| f.regs[*a as usize].clone()).collect()))
            }
            Op::Untuple { a, into } => {
                let v = f.regs[a as usize].clone();
                let items = match &v {
                    Value::Tuple(items) => &items[..],
                    v if v.is_na() => &[],
                    _ => return fail("Expected a tuple on the right-hand side"),
                };
                for (k, slot) in function.lists[into as usize].iter().enumerate().filter(|(_, slot)| **slot != NOWHERE)
                {
                    f.regs[*slot as usize] = items.get(k).cloned().unwrap_or_default();
                }
                return Ok(None);
            }
            Op::ForBegin { at, bounds, end } => {
                let bound = |k: usize| f.regs[function.lists[bounds as usize][k] as usize].number();
                let (from, to) = (bound(0), bound(1));
                if from.is_nan() || to.is_nan() {
                    return Ok(Some(end as usize));
                }
                let size = if function.lists[bounds as usize].len() > 2 { bound(2).abs() } else { 1.0 };
                if size.is_nan() || size <= 0.0 {
                    return fail("The for loop step must be a positive number");
                }
                let step = if from <= to { size } else { -size };
                for (k, v) in [from, to, step].into_iter().enumerate() {
                    f.regs[at as usize + k] = Value::Number(v);
                }
                return Ok(None);
            }
            Op::Toil | Op::ForNext { .. } => {
                rt.toil(1)?;
                return Ok(None);
            }
            Op::EachBegin { at, a, end } => {
                let v = f.regs[a as usize].clone();
                if v.is_na() {
                    return Ok(Some(end as usize));
                }
                let (list, keys) = match v.handle().and_then(|h| rt.heap.get(h).map(|o| (h, o))) {
                    Some((_, Object::Array(_))) => (v, Value::Na),
                    Some((h, Object::Matrix(_))) => {
                        let rows = matrices::rows(h, rt);
                        (rt.array(rows), Value::Na)
                    }
                    Some((_, Object::Map(m))) => {
                        let (keys, values) = m.iter().map(|(k, v)| (k.clone(), v.clone())).unzip();
                        (rt.array(values), rt.array(keys))
                    }
                    _ => return fail("for…in needs an array, a map or a matrix"),
                };
                let at = at as usize;
                (f.regs[at], f.regs[at + 1], f.regs[at + 2]) = (list, Value::Number(0.0), keys);
                return Ok(None);
            }
            Op::EachNext { at, index, item, end } => {
                let at = at as usize;
                let k = f.regs[at + 1].number();
                let Some(v) = items(&f.regs[at], rt)?.get(k as usize).cloned() else {
                    return Ok(Some(end as usize));
                };
                if index != NOWHERE {
                    let key = items(&f.regs[at + 2], rt).ok().and_then(|keys| keys.get(k as usize).cloned());
                    f.regs[index as usize] = key.unwrap_or(Value::Number(k));
                }
                f.regs[at + 1] = Value::Number(k + 1.0);
                (item, v)
            }
            Op::New { to, kind, fields } => {
                rt.toil(1)?;
                let fields = function.lists[fields as usize].iter().map(|a| f.regs[*a as usize].clone()).collect();
                (to, rt.heap.add(Object::Record(Record { kind: kind as usize, fields })).into())
            }
            Op::SetField { a, name, op, value } => {
                let v = f.regs[value as usize].clone();
                let place = record(&f.regs[a as usize], rt).map(|r| program.types[r.kind].place(name as usize));
                let object = f.regs[a as usize].handle().filter(|_| place.is_some());
                let Some(Object::Record(r)) = object.and_then(|h| rt.heap.get_mut(h)) else {
                    return fail(format!("Cannot set '{}' of an object that is na", program.names[name as usize]));
                };
                if let Some(k) = place.flatten() {
                    r.fields[k] = op.map_or_else(|| v.clone(), |op| binary(op, &r.fields[k], &v));
                }
                return Ok(None);
            }
            Op::CopyRecord { to, a } => {
                let copy = record(&f.regs[a as usize], rt).cloned();
                (to, copy.map_or(Value::Na, |r| rt.heap.add(Object::Record(r)).into()))
            }
            Op::Drawings { to, list } => (
                to,
                rt.drawings
                    .get(list as usize)
                    .map_or_else(|| rt.heap.add(Object::Array(Default::default())), |h| *h)
                    .into(),
            ),
            Op::InputSource { to, input, line } => {
                let fed = rt.lines.get(line as usize).copied().flatten();
                let chosen = || rt.inputs.get(input as usize).and_then(Value::as_text).and_then(Source::named);
                (to, Value::Number(fed.unwrap_or_else(|| chosen().map_or(f64::NAN, |s| rt.source(s)))))
            }
            Op::Request { to, request, symbol, timeframe } => {
                let request = program.requests[request as usize];
                match ask(&request, &f.regs[symbol as usize], &f.regs[timeframe as usize], rt)? {
                    Asked::Own => return Ok(Some(request.own)),
                    Asked::HeikinAshi => return Ok(Some(request.heikin_ashi)),
                    Asked::Made(v) => (to, v),
                }
            }
            Op::RequestAll { to, request, symbol, timeframe } => {
                let request = program.requests[request as usize];
                match ask_all(&request, &f.regs[symbol as usize], &f.regs[timeframe as usize], rt)? {
                    Asked::Made(v) => (to, v),
                    _ => return Ok(Some(request.own)),
                }
            }
            Op::HeikinAshi { to, price, site } => {
                (to, Value::Number(heikin_ashi(&mut f.sites[site as usize], price, rt)))
            }
            Op::Secure { call, a } => {
                if let Some(held) = rt.secured.get_mut(call as usize) {
                    *held = f.regs[a as usize].clone();
                }
                return Ok(None);
            }
            Op::Wrap { to, a, tuple } => (to, wrapped(&f.regs[a as usize].clone(), tuple as usize, rt)),
            Op::Show { series, a } => {
                rt.values[series as usize] = f.regs[a as usize].number();
                return Ok(None);
            }
            Op::ShowColored { series, a, color, transparency } => {
                if let Some(c) = f.regs[color as usize].as_color() {
                    rt.values[series as usize] = f.regs[a as usize].number();
                    rt.colors[series as usize] = Some(tinted(c, &f.regs[transparency as usize]));
                }
                return Ok(None);
            }
            Op::ShowTruth { series, a } => {
                rt.values[series as usize] = f64::from(u8::from(f.regs[a as usize].is_true()));
                return Ok(None);
            }
            Op::Paint { series, color, transparency } => {
                if let Some(c) = f.regs[color as usize].as_color() {
                    rt.colors[series as usize] = Some(tinted(c, &f.regs[transparency as usize]));
                }
                return Ok(None);
            }
            Op::Gradient { series, ends } => {
                let end = |k: usize| &f.regs[function.lists[ends as usize][k] as usize];
                let (top, bottom) = (end(2).as_color(), end(3).as_color());
                // An end without a colour fades the other end out, as on TradingView.
                if let Some(other) = top.or(bottom) {
                    rt.values[series as usize] = end(0).number();
                    rt.values[series as usize + 1] = end(1).number();
                    rt.colors[series as usize] = Some(top.unwrap_or(other.with_alpha(0)));
                    rt.colors[series as usize + 1] = Some(bottom.unwrap_or(other.with_alpha(0)));
                }
                return Ok(None);
            }
            Op::Mark { shape, a, look } => {
                let look = |k: usize| &f.regs[function.lists[look as usize][k] as usize];
                if let Some(c) = look(0).as_color() {
                    let shape = program.marks[shape as usize];
                    mark(shape, &f.regs[a as usize], tinted(c, look(3)), look(1), look(2), rt);
                }
                return Ok(None);
            }
            Op::Arrow { a, look } => {
                let v = f.regs[a as usize].number();
                let look = |k: usize| &f.regs[function.lists[look as usize][k] as usize];
                let rose = v > 0.0;
                if let Some(c) = look(usize::from(!rose)).as_color().filter(|_| rose || v < 0.0) {
                    let (price, place) = if rose { (rt.bar.low, Place::Below) } else { (rt.bar.high, Place::Above) };
                    let back = back_from(look(2));
                    rt.marks.push(Mark { back, ..Mark::new(price, place, tinted(c, look(3))) });
                }
                return Ok(None);
            }
            Op::Fail { text } => return fail(f.regs[text as usize].written(None)),
            _ => return Ok(None),
        };
        f.regs[made.0 as usize].set(made.1);
        Ok(None)
    }
}

fn kept(state: &mut State, make: fn() -> Site) -> &mut Site {
    if !matches!(state, State::Kept(_)) {
        *state = State::Kept(make());
    }
    match state {
        State::Kept(site) => site,
        _ => unreachable!("just made"),
    }
}

/// How many bars back an `offset` puts a mark. Marks ahead of the bar stay on it.
fn back_from(offset: &Value) -> usize {
    let v = offset.number().trunc();
    if v < 0.0 { -v as usize } else { 0 }
}

fn mark(shape: Shape, v: &Value, color: Color, text: &Value, offset: &Value, rt: &mut Runtime) {
    let price = match shape {
        Shape { absolute: true, .. } => v.number(),
        Shape { below: true, .. } => rt.bar.low,
        _ => rt.bar.high,
    };
    let under = if shape.absolute { shape.up } else { shape.below };
    rt.marks.push(Mark {
        back: back_from(offset),
        text: text.as_text().filter(|t| !t.is_empty()).map(str::to_string),
        dot: shape.dot,
        away: shape.away,
        ..Mark::new(price, if under { Place::Below } else { Place::Above }, color)
    });
}

fn is_own_timeframe(v: &Value, rt: &Runtime) -> bool {
    if v.is_na() || v.as_text() == Some("") {
        return true;
    }
    let theirs = v.as_text().map_or_else(|| Timeframe::read(&v.written(None)), Timeframe::read);
    theirs.is_some() && theirs == rt.own_timeframe
}

fn read(request: &Request, symbol: String, timeframe: String, rt: &mut Runtime) -> Result<Value, Fail> {
    let Some(mut requests) = rt.requests.take() else {
        return Ok(Value::Na);
    };
    let Request { call, lookahead, gaps, .. } = *request;
    let v = requests.read(&Ask { call, symbol, timeframe, lookahead, gaps }, rt);
    rt.requests = Some(requests);
    v
}

/// The symbol a request names, or nothing for the one the run is for.
fn asked_symbol(v: &Value, rt: &Runtime) -> String {
    let symbol = if v.is_na() { String::new() } else { v.written(None) };
    if symbol == rt.symbol { String::new() } else { symbol }
}

fn ask(request: &Request, symbol: &Value, timeframe: &Value, rt: &mut Runtime) -> Result<Asked, Fail> {
    let symbol = asked_symbol(symbol, rt);
    let own = is_own_timeframe(timeframe, rt);
    if !symbol.is_empty() && symbol != HEIKIN_ASHI {
        if symbol.starts_with(HEIKIN_ASHI) {
            return Ok(Asked::Made(Value::Na));
        }
        let timeframe = if own { String::new() } else { timeframe.written(None) };
        return read(request, symbol, timeframe, rt).map(Asked::Made);
    }
    if !own {
        return read(request, String::new(), timeframe.written(None), rt).map(Asked::Made);
    }
    Ok(if symbol.is_empty() { Asked::Own } else { Asked::HeikinAshi })
}

fn ask_all(request: &Request, symbol: &Value, timeframe: &Value, rt: &mut Runtime) -> Result<Asked, Fail> {
    let symbol = asked_symbol(symbol, rt);
    let timeframe = if rt.within_bars || timeframe.is_na() { String::new() } else { timeframe.written(None) };
    let shorter = Timeframe::read(&timeframe).is_some_and(|t| t.ms() < rt.setup.interval_ms);
    if !shorter {
        if symbol.is_empty() {
            return Ok(Asked::Own);
        }
        let v = read(&Request { lookahead: false, gaps: true, ..*request }, symbol, String::new(), rt)?;
        return Ok(Asked::Made(if v.is_na() { empty(request.tuple, rt) } else { wrapped(&v, request.tuple, rt) }));
    }
    let mut values = Vec::new();
    if let Some(mut requests) = rt.requests.take() {
        let Request { call, lookahead, gaps, .. } = *request;
        let all = requests.read_all(&Ask { call, symbol, timeframe, lookahead, gaps }, rt);
        rt.requests = Some(requests);
        values = all?;
    }
    if request.tuple == 0 {
        return Ok(Asked::Made(rt.array(values)));
    }
    let part = |v: &Value, k: usize| if let Value::Tuple(items) = v { items.get(k).cloned() } else { None };
    let arrays = (0..request.tuple).map(|k| values.iter().map(|v| part(v, k).unwrap_or_default()).collect());
    let arrays: Vec<Vec<Value>> = arrays.collect();
    Ok(Asked::Made(Value::tuple(arrays.into_iter().map(|a| rt.array(a)).collect())))
}

fn empty(tuple: usize, rt: &mut Runtime) -> Value {
    if tuple == 0 {
        return rt.array(Vec::new());
    }
    Value::tuple((0..tuple).map(|_| rt.array(Vec::new())).collect())
}

fn wrapped(v: &Value, tuple: usize, rt: &mut Runtime) -> Value {
    match v {
        Value::Tuple(items) if tuple > 0 => Value::tuple(items.iter().map(|v| rt.array(vec![v.clone()])).collect()),
        _ if tuple > 0 => empty(tuple, rt),
        v => rt.array(vec![v.clone()]),
    }
}

fn heikin_ashi(state: &mut State, price: Source, rt: &Runtime) -> f64 {
    let b = &rt.bar;
    let close = (b.open + b.high + b.low + b.close) / 4.0;
    let open = match state {
        State::Candle(open, close) => (*open + *close) / 2.0,
        _ => (b.open + b.close) / 2.0,
    };
    if rt.commit {
        *state = State::Candle(open, close);
    }
    let (high, low) = (b.high.max(open).max(close), b.low.min(open).min(close));
    match price {
        Source::Open => open,
        Source::High => high,
        Source::Low => low,
        Source::Hl2 => (high + low) / 2.0,
        Source::Hlc3 => (high + low + close) / 3.0,
        Source::Ohlc4 => (open + high + low + close) / 4.0,
        _ => close,
    }
}

/// A script with its settings, its variables and everything it has seen.
pub struct Instance {
    pub program: std::sync::Arc<Program>,
    pub rt: Runtime,
    root: Frame,
    args: Vec<Value>,
    /// Values kept outside the script that a collection must leave.
    pub held: Vec<Value>,
}

impl Instance {
    pub fn new(program: std::sync::Arc<Program>, mut rt: Runtime, inputs: Vec<Value>, trades: Option<Config>) -> Self {
        rt.inputs = inputs;
        rt.values = vec![f64::NAN; program.series.len()];
        rt.colors = vec![None; program.series.len()];
        rt.secured = vec![Value::Na; program.securities];
        rt.drawing_limits = program.drawing_limits;
        rt.histories = program.histories.map(|depth| (depth > 0).then(|| Ring::new(depth)));
        rt.broker = trades.map(crate::broker::Broker::new);
        let root = Frame::new(&program, 0);
        Instance { program, rt, root, args: Vec::new(), held: Vec::new() }
    }

    /// Marks what the broker filled since `from`.
    fn mark_fills(&mut self, from: usize) {
        let Some(broker) = &self.rt.broker else {
            return;
        };
        for fill in &broker.fills[from..] {
            let bought = fill.side == crate::broker::Side::Long;
            let (place, tint) = if bought { (Place::Below, "blue") } else { (Place::Above, "fuchsia") };
            let tint = color::PALETTE.iter().find(|p| p.0 == tint).map_or(Color(0), |p| p.1);
            self.rt.marks.push(Mark { text: Some(fill.text.to_string()), ..Mark::new(fill.price, place, tint) });
        }
    }

    pub fn step(
        &mut self,
        c: &tickr_base::bar::Bar,
        commit: bool,
        intrabars: &[tickr_base::bar::Bar],
    ) -> Result<(), Stop> {
        self.rt.begin(c, commit);
        let (index, tick, session) = (self.rt.bar_index, self.rt.mintick, self.rt.setup.session(c.time));
        if let Some(broker) = self.rt.broker.as_mut().filter(|_| commit) {
            broker.open_bar(c, index, tick, session, intrabars);
            self.mark_fills(0);
        }
        let program = self.program.clone();
        self.root.enter(&program);
        let args = std::mem::take(&mut self.args);
        let mut machine = Machine { program: &program, rt: &mut self.rt, args, depth: 0 };
        let done = machine.run(&mut self.root, None);
        self.args = machine.args;
        done?;
        if let Some(broker) = self.rt.broker.as_mut().filter(|_| commit) {
            let before = broker.fills.len();
            broker.close_bar(c);
            self.mark_fills(before);
        }
        self.root.leave(&program, commit);
        self.rt.end();
        if self.rt.heap.is_full() {
            self.collect();
        }
        Ok(())
    }

    fn collect(&mut self) {
        let mut roots: Vec<&Value> = Vec::new();
        self.root.held(&mut roots);
        roots.extend(&self.held);
        roots.extend(&self.rt.secured);
        let drawings = self.rt.drawings.map(Value::from);
        self.rt.heap.collect(roots.into_iter().chain(&drawings));
    }

    /// What a variable of the script holds after a run.
    pub fn register(&self, reg: Reg) -> &Value {
        &self.root.regs[reg as usize]
    }
}
