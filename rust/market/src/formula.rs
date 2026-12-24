use crate::symbol::SPREAD;
use tickr_base::number::push_number;

const MAX_LEGS: usize = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Add,
    Subtract,
    Multiply,
    Divide,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Node {
    Number(f64),
    Leg(usize),
    Negative(Box<Node>),
    Pair(Op, Box<Node>, Box<Node>),
}

/// A price worked out from others, such as `NASDAQ:AAPL/NASDAQ:MSFT`.
#[derive(Clone, Debug, PartialEq)]
pub struct Formula {
    pub legs: Vec<String>,
    pub root: Node,
}

impl Op {
    fn read(byte: Option<u8>) -> Option<Op> {
        Some(match byte? {
            b'+' => Op::Add,
            b'-' => Op::Subtract,
            b'*' => Op::Multiply,
            b'/' => Op::Divide,
            _ => return None,
        })
    }

    fn sign(self) -> char {
        match self {
            Op::Add => '+',
            Op::Subtract => '-',
            Op::Multiply => '*',
            Op::Divide => '/',
        }
    }

    fn rank(self) -> u8 {
        if matches!(self, Op::Add | Op::Subtract) { 1 } else { 2 }
    }
}

struct Reader<'a> {
    text: &'a str,
    at: usize,
    depth: usize,
    legs: Vec<String>,
}

const MAX_DEPTH: usize = 64;

impl Reader<'_> {
    fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.at).copied()
    }

    fn name(&mut self) -> &str {
        let letters = |text: &str| {
            text.bytes().take_while(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b"_.!".contains(b)).count()
        };
        let rest = &self.text[self.at..];
        let mut size = letters(rest);
        if size > 0 && rest[size..].starts_with(':') {
            let ticker = letters(&rest[size + 1..]);
            size += if ticker > 0 { 1 + ticker } else { 0 };
        }
        self.at += size;
        &rest[..size]
    }

    fn factor(&mut self) -> Option<Node> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return None;
        }
        let node = self.one()?;
        self.depth -= 1;
        Some(node)
    }

    fn one(&mut self) -> Option<Node> {
        match self.peek()? {
            b'-' => {
                self.at += 1;
                Some(Node::Negative(Box::new(self.factor()?)))
            }
            b'(' => {
                self.at += 1;
                let inner = self.pairs(1)?;
                (self.peek() == Some(b')')).then(|| self.at += 1)?;
                Some(inner)
            }
            _ => {
                let name = self.name().to_string();
                if name.is_empty() {
                    return None;
                }
                if is_number(&name) {
                    return name.parse().ok().map(Node::Number);
                }
                let known = self.legs.iter().position(|leg| *leg == name);
                Some(Node::Leg(known.unwrap_or_else(|| {
                    self.legs.push(name);
                    self.legs.len() - 1
                })))
            }
        }
    }

    fn pairs(&mut self, rank: u8) -> Option<Node> {
        let next = |reader: &mut Self| if rank == 1 { reader.pairs(2) } else { reader.factor() };
        let mut a = next(self)?;
        while let Some(op) = Op::read(self.peek()).filter(|op| op.rank() == rank) {
            self.at += 1;
            a = Node::Pair(op, Box::new(a), Box::new(next(self)?));
        }
        Some(a)
    }
}

fn is_number(text: &str) -> bool {
    let digits = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
    text.split_once('.').map_or_else(|| digits(text), |(whole, part)| digits(whole) && digits(part))
}

impl Formula {
    pub fn read(text: &str) -> Option<Formula> {
        let text: String = text.to_uppercase().split_whitespace().collect();
        let mut reader = Reader { text: &text, at: 0, depth: 0, legs: Vec::new() };
        let root = reader.pairs(1)?;
        let legs = std::mem::take(&mut reader.legs);
        let whole = reader.at == text.len() && (1..=MAX_LEGS).contains(&legs.len());
        (whole && !matches!(root, Node::Leg(_))).then_some(Formula { legs, root })
    }

    /// From an id such as `SPREAD:NASDAQ:AAPL/NASDAQ:MSFT`.
    pub fn of(id: &str) -> Option<Formula> {
        Formula::read(id.strip_prefix(SPREAD)?.strip_prefix(':')?)
    }

    pub fn id(&self) -> String {
        format!("{SPREAD}:{}", self.text())
    }

    pub fn text(&self) -> String {
        let mut out = String::new();
        self.write(&self.root, 0, false, &mut out);
        out
    }

    fn write(&self, node: &Node, parent: u8, right: bool, out: &mut String) {
        match node {
            Node::Number(v) => push_number(out, *v),
            Node::Leg(i) => out.push_str(&self.legs[*i]),
            Node::Negative(a) => {
                out.push('-');
                self.write(a, 3, false, out);
            }
            Node::Pair(op, a, b) => {
                let rank = op.rank();
                let wrapped = rank < parent || (right && rank == parent);
                if wrapped {
                    out.push('(');
                }
                self.write(a, rank, false, out);
                out.push(op.sign());
                self.write(b, rank, true, out);
                if wrapped {
                    out.push(')');
                }
            }
        }
    }
}

impl Node {
    pub fn worth(&self, legs: &[f64]) -> f64 {
        match self {
            Node::Number(v) => *v,
            Node::Leg(i) => legs[*i],
            Node::Negative(a) => -a.worth(legs),
            Node::Pair(op, a, b) => {
                let (a, b) = (a.worth(legs), b.worth(legs));
                match op {
                    Op::Add => a + b,
                    Op::Subtract => a - b,
                    Op::Multiply => a * b,
                    Op::Divide => a / b,
                }
            }
        }
    }
}
