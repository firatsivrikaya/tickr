use crate::runtime::{Made, Runtime};
use crate::value::Value;

/// What one place in a script that calls a built-in keeps between bars.
pub type Site = Box<dyn FnMut(&[Value], &mut Runtime) -> Made + Send>;

#[derive(Clone, Copy)]
pub enum Does {
    /// Works from its arguments and the runtime alone.
    Plain(fn(&[Value], &mut Runtime) -> Made),
    /// Keeps something for each place it is called from.
    Kept(fn() -> Site),
}

#[derive(Clone, Copy)]
pub struct Builtin {
    pub params: &'static [&'static str],
    /// How many must be given.
    pub required: usize,
    pub variadic: bool,
    pub defaults: &'static [(usize, Value)],
    pub does: Does,
}

pub const fn plain(params: &'static [&'static str], does: fn(&[Value], &mut Runtime) -> Made) -> Builtin {
    Builtin { params, required: params.len(), variadic: false, defaults: &[], does: Does::Plain(does) }
}

pub const fn kept(params: &'static [&'static str], does: fn() -> Site) -> Builtin {
    Builtin { params, required: params.len(), variadic: false, defaults: &[], does: Does::Kept(does) }
}

impl Builtin {
    pub const fn needs(self, required: usize) -> Builtin {
        Builtin { required, ..self }
    }

    /// Takes any number of arguments after its named ones.
    pub const fn any(self) -> Builtin {
        Builtin { variadic: true, ..self }
    }

    /// What stands in for arguments left out, by their place. Those before the first must be given.
    pub const fn or(self, defaults: &'static [(usize, Value)]) -> Builtin {
        let required = if defaults[0].0 < self.required { defaults[0].0 } else { self.required };
        Builtin { defaults, required, ..self }
    }

    pub fn default(&self, k: usize) -> Value {
        self.defaults.iter().find(|(at, _)| *at == k).map_or(Value::Omitted, |(_, v)| v.clone())
    }
}

/// A built-in name that isn't called, such as `ta.tr` or `barstate.islast`.
#[derive(Clone, Copy)]
pub enum Named {
    Read(fn(&Runtime) -> Value),
    Kept(fn() -> Site),
}
