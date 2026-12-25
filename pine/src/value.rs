use crate::heap::Handle;
use crate::{color, format};
use std::hash::{Hash, Hasher};
use std::sync::Arc;
use tickr_study::color::Color;

/// What a script's variable holds. Kept at 16 bytes, as the engine copies them for every instruction; a number that is
/// NaN is `na` as well.
#[derive(Debug, Default)]
pub enum Value {
    #[default]
    Na,
    Number(f64),
    Bool(bool),
    Color(Color),
    Text(Arc<Box<str>>),
    /// Something in the heap: an array, a map, a matrix, an object or a drawing.
    Ref(Handle),
    /// What a function that ends in `[a, b]` gives.
    Tuple(Arc<Vec<Value>>),
    /// An argument that wasn't given, which some built-ins tell apart from `na`.
    Omitted,
}

const _: () = assert!(size_of::<Value>() == 16);

/// Written out so that numbers, which nearly every copy is of, are told apart first.
impl Clone for Value {
    #[inline(always)]
    fn clone(&self) -> Value {
        if let Value::Number(v) = self { Value::Number(*v) } else { copied(self) }
    }
}

fn copied(v: &Value) -> Value {
    match v {
        Value::Na => Value::Na,
        Value::Number(v) => Value::Number(*v),
        Value::Bool(v) => Value::Bool(*v),
        Value::Color(v) => Value::Color(*v),
        Value::Text(v) => Value::Text(v.clone()),
        Value::Ref(v) => Value::Ref(*v),
        Value::Tuple(v) => Value::Tuple(v.clone()),
        Value::Omitted => Value::Omitted,
    }
}

/// Values are written field by field: one that is made in passing and then copied whole makes the processor wait for the
/// parts it was made of, which is most of what an instruction takes.
impl Value {
    #[inline(always)]
    pub fn put(&mut self, v: f64) {
        if let Value::Number(own) = self { *own = v } else { *self = Value::Number(v) }
    }

    #[inline(always)]
    pub fn put_truth(&mut self, v: bool) {
        if let Value::Bool(own) = self { *own = v } else { *self = Value::Bool(v) }
    }

    #[inline(always)]
    pub fn set(&mut self, v: Value) {
        match v {
            Value::Number(v) => self.put(v),
            Value::Bool(v) => self.put_truth(v),
            v => *self = v,
        }
    }
}

impl Value {
    /// Becomes what `v` is, without a copy of it in passing for what is no more than a number.
    #[inline(always)]
    pub fn copy_from(&mut self, v: &Value) {
        match v {
            Value::Number(v) => self.put(*v),
            Value::Bool(v) => self.put_truth(*v),
            v => *self = v.clone(),
        }
    }

    pub fn text(text: impl Into<Box<str>>) -> Value {
        Value::Text(Arc::new(text.into()))
    }

    pub fn is_na(&self) -> bool {
        match self {
            Value::Na | Value::Omitted => true,
            Value::Number(v) => v.is_nan(),
            _ => false,
        }
    }

    /// Bools count as 1 and 0. Whatever has no number is NaN.
    pub fn number(&self) -> f64 {
        match self {
            Value::Number(v) => *v,
            Value::Bool(b) => f64::from(u8::from(*b)),
            _ => f64::NAN,
        }
    }

    pub fn is_true(&self) -> bool {
        match self {
            Value::Bool(b) => *b,
            Value::Number(v) => *v != 0.0 && !v.is_nan(),
            _ => false,
        }
    }

    pub fn as_text(&self) -> Option<&str> {
        if let Value::Text(t) = self { Some(t) } else { None }
    }

    pub fn as_color(&self) -> Option<Color> {
        if let Value::Color(c) = self { Some(*c) } else { None }
    }

    pub fn is_omitted(&self) -> bool {
        matches!(self, Value::Omitted)
    }

    pub fn tuple(items: Vec<Value>) -> Value {
        Value::Tuple(Arc::new(items))
    }

    pub fn handle(&self) -> Option<Handle> {
        if let Value::Ref(h) = self { Some(*h) } else { None }
    }

    /// As `str.tostring` writes it.
    pub fn written(&self, format: Option<&str>) -> String {
        match self {
            Value::Number(v) => format::number(*v, format),
            Value::Bool(b) => b.to_string(),
            Value::Text(t) => t.to_string(),
            Value::Color(c) => color::text(*c),
            _ => "NaN".to_string(),
        }
    }

    /// Pine's `==`. Nothing equals `na`, and a text equals only a text.
    pub fn equals(&self, other: &Value) -> bool {
        match (self, other) {
            (Value::Text(a), Value::Text(b)) => a == b,
            (Value::Color(a), Value::Color(b)) => a == b,
            (Value::Text(_) | Value::Color(_), _) | (_, Value::Text(_) | Value::Color(_)) => false,
            _ => self.number() == other.number(),
        }
    }

    /// Pine's `+`, which joins texts.
    pub fn plus(&self, other: &Value) -> Value {
        let joins = |v: &Value| matches!(v, Value::Text(_) | Value::Color(_));
        if !joins(self) && !joins(other) {
            return Value::Number(self.number() + other.number());
        }
        if self.is_na() || other.is_na() {
            return Value::Na;
        }
        let mut out = String::new();
        if let (Value::Text(a), Value::Text(b)) = (self, other) {
            // With no more room than it takes, or it would be moved to where there isn't.
            out.reserve_exact(a.len() + b.len());
        }
        for v in [self, other] {
            if let Value::Text(t) = v { out.push_str(t) } else { out.push_str(&v.written(None)) }
        }
        Value::text(out)
    }
}

/// A number that is whole, not negative, and not beyond any array.
#[inline(always)]
pub fn whole(v: f64) -> Option<usize> {
    // Telling it this way takes less than half as long as rounding does.
    let k = v as u32;
    (f64::from(k) == v).then_some(k as usize)
}

impl From<f64> for Value {
    fn from(v: f64) -> Value {
        Value::Number(v)
    }
}
impl From<bool> for Value {
    fn from(v: bool) -> Value {
        Value::Bool(v)
    }
}
impl From<Color> for Value {
    fn from(v: Color) -> Value {
        Value::Color(v)
    }
}
impl From<Handle> for Value {
    fn from(v: Handle) -> Value {
        Value::Ref(v)
    }
}
impl From<Option<Color>> for Value {
    fn from(v: Option<Color>) -> Value {
        v.map_or(Value::Na, Value::Color)
    }
}

/// A value as something to look up by, where `na` is the same as `na`.
#[derive(Clone, Debug)]
pub struct Key(pub Value);

impl PartialEq for Key {
    fn eq(&self, other: &Key) -> bool {
        match (&self.0, &other.0) {
            (Value::Bool(a), Value::Bool(b)) => a == b,
            (Value::Ref(a), Value::Ref(b)) => a == b,
            (Value::Number(a), Value::Number(b)) => a == b || (a.is_nan() && b.is_nan()),
            (Value::Text(a), Value::Text(b)) => a == b,
            (Value::Color(a), Value::Color(b)) => a == b,
            (a, b) => a.is_na() && b.is_na(),
        }
    }
}

impl Eq for Key {}

impl Hash for Key {
    fn hash<H: Hasher>(&self, state: &mut H) {
        match &self.0 {
            v if v.is_na() => 0_u8.hash(state),
            Value::Na | Value::Omitted | Value::Tuple(_) => {}
            // Zero and minus zero are one key.
            Value::Number(v) => (v + 0.0).to_bits().hash(state),
            Value::Bool(b) => b.hash(state),
            Value::Color(c) => c.hash(state),
            Value::Text(t) => t.hash(state),
            Value::Ref(h) => h.hash(state),
        }
    }
}
