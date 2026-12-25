//! What a node says and asks for, in the order it is read, for what can't look at it: a test, or a comparison.

use crate::node::{Kind, Node};
use std::rc::Rc;

pub enum Told<'a, M> {
    Words(String),
    /// Something that can be ticked, and what doing so does.
    Tick(bool, Option<&'a M>),
    Field(&'a str, &'a dyn Fn(String) -> M),
    /// The one that is chosen among these, and what choosing each does.
    Choice(Option<usize>, &'a Rc<Vec<(String, M)>>),
    /// What shows while the pointer is on it, and what pressing it does.
    Hint(&'a str, Option<&'a M>),
}

impl<M> Node<M> {
    pub fn told(&self) -> Vec<Told<'_, M>> {
        let mut out = Vec::new();
        self.tell(&mut out);
        out
    }

    /// What the last thing in it that can be pressed does.
    pub fn last_press(&self) -> Option<&M> {
        let own = || self.on.as_ref().and_then(|on| on.press.as_ref());
        self.children.iter().rev().find_map(Node::last_press).or_else(own)
    }

    fn tell<'a>(&'a self, out: &mut Vec<Told<'a, M>>) {
        let press = self.on.as_ref().and_then(|on| on.press.as_ref());
        if let Some(is_on) = self.on.as_ref().and_then(|on| on.is_ticked) {
            out.push(Told::Tick(is_on, press));
        }
        match &self.kind {
            Kind::Text(spans, _) => out.push(Told::Words(spans.iter().map(|s| &*s.text).collect())),
            Kind::Field(field) => out.push(Told::Field(&field.value, &*field.change)),
            Kind::Choice { options, chosen } => out.push(Told::Choice(*chosen, options)),
            _ => {}
        }
        for child in &self.children {
            child.tell(out);
        }
        if let Some(hint) = self.on.as_ref().and_then(|on| on.hint.as_deref()) {
            out.push(Told::Hint(hint, press));
        }
    }
}
