//! Where a script's arrays, maps, matrices, objects and drawings live. A live tick changes them only until the next one:
//! what it changed is put back and what it made is dropped.

use crate::value::{Key, Value, whole};
use std::collections::HashMap;
use tickr_study::def::{DrawnBox, DrawnLabel, DrawnLine, DrawnTable};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Handle(u32);

/// An array that keeps the sum of what it holds, so asking for it on every bar costs only what was added since.
#[derive(Clone, Debug, Default)]
pub struct Array {
    items: Vec<Value>,
    sum: f64,
    count: usize,
    summed: usize,
}

impl Array {
    pub fn new(items: Vec<Value>) -> Array {
        Array { items, ..Array::default() }
    }

    pub fn items(&self) -> &[Value] {
        &self.items
    }

    /// For any change but adding at the end.
    pub fn items_mut(&mut self) -> &mut Vec<Value> {
        self.summed = 0;
        &mut self.items
    }

    /// The sum of its numbers and how many there are.
    pub fn total(&mut self) -> (f64, usize) {
        if self.summed == 0 {
            (self.sum, self.count) = (0.0, 0);
        }
        for v in &self.items[self.summed..] {
            let x = v.number();
            if !x.is_nan() {
                self.sum += x;
                self.count += 1;
            }
        }
        self.summed = self.items.len();
        (self.sum, self.count)
    }
}

/// A map that gives its entries back in the order they were first put in.
#[derive(Clone, Debug, Default)]
pub struct Map {
    entries: Vec<Option<(Key, Value)>>,
    places: HashMap<Key, usize>,
}

impl Map {
    pub fn len(&self) -> usize {
        self.places.len()
    }

    pub fn is_empty(&self) -> bool {
        self.places.is_empty()
    }

    pub fn get(&self, key: &Value) -> Option<&Value> {
        let place = *self.places.get(&Key(key.clone()))?;
        self.entries[place].as_ref().map(|(_, v)| v)
    }

    pub fn put(&mut self, key: Value, value: Value) {
        let key = Key(key);
        if let Some(place) = self.places.get(&key) {
            self.entries[*place] = Some((key, value));
            return;
        }
        self.places.insert(key.clone(), self.entries.len());
        self.entries.push(Some((key, value)));
    }

    pub fn remove(&mut self, key: &Value) -> Option<Value> {
        let place = self.places.remove(&Key(key.clone()))?;
        let removed = self.entries[place].take().map(|(_, v)| v);
        if self.entries.len() > 32 && self.entries.len() > 2 * self.places.len() {
            self.close_gaps();
        }
        removed
    }

    fn close_gaps(&mut self) {
        self.entries.retain(Option::is_some);
        self.places = self.entries.iter().flatten().zip(0..).map(|((k, _), place)| (k.clone(), place)).collect();
    }

    pub fn clear(&mut self) {
        *self = Map::default();
    }

    pub fn iter(&self) -> impl Iterator<Item = (&Value, &Value)> {
        self.entries.iter().flatten().map(|(k, v)| (&k.0, v))
    }
}

#[derive(Clone, Debug, Default)]
pub struct Matrix {
    pub rows: usize,
    pub columns: usize,
    pub items: Vec<Value>,
}

/// An object of a type the script declares, or a chart point.
#[derive(Clone, Debug)]
pub struct Record {
    /// Which of the script's types, by its place among them.
    pub kind: usize,
    pub fields: Vec<Value>,
}

#[derive(Clone, Debug)]
pub enum Object {
    Array(Array),
    Map(Map),
    Matrix(Matrix),
    Record(Record),
    Line(DrawnLine),
    Label(DrawnLabel),
    Box(DrawnBox),
    Table(DrawnTable),
}

impl Object {
    fn values(&self) -> Box<dyn Iterator<Item = &Value> + '_> {
        match self {
            Object::Array(a) => Box::new(a.items.iter()),
            Object::Map(m) => Box::new(m.iter().flat_map(|(k, v)| [k, v])),
            Object::Matrix(m) => Box::new(m.items.iter()),
            Object::Record(r) => Box::new(r.fields.iter()),
            _ => Box::new(std::iter::empty()),
        }
    }
}

#[derive(Debug)]
enum Undo {
    /// An array that was only added to is cut back, as copying a long one on every tick would be slow.
    Shorten {
        length: usize,
        sum: f64,
        count: usize,
        summed: usize,
    },
    Restore(Object),
}

#[derive(Debug, Default)]
struct Slot {
    object: Option<Object>,
    /// Where in the journal its undoing is, when this tick changed it.
    undo: Option<usize>,
    marked: bool,
    pinned: bool,
}

#[derive(Debug, Default)]
pub struct Heap {
    slots: Vec<Slot>,
    free: Vec<u32>,
    /// Whether changes are to be put back.
    trying: bool,
    journal: Vec<(Handle, Undo)>,
    /// Made on this tick, to be dropped with it.
    made: Vec<Handle>,
    live: usize,
    collect_at: usize,
    /// Held by built-ins between bars, where a collection can't see them.
    pinned: Vec<Handle>,
}

const FIRST_COLLECTION: usize = 4096;

impl Heap {
    pub fn new() -> Heap {
        Heap { collect_at: FIRST_COLLECTION, ..Heap::default() }
    }

    /// Puts back what the last tick changed, and starts a bar that stays (`commit`) or another try.
    pub fn begin(&mut self, commit: bool) {
        while let Some((handle, undo)) = self.journal.pop() {
            let slot = &mut self.slots[handle.0 as usize];
            slot.undo = None;
            match (undo, &mut slot.object) {
                (Undo::Shorten { length, sum, count, summed }, Some(Object::Array(a))) => {
                    a.items.truncate(length);
                    (a.sum, a.count, a.summed) = (sum, count, summed);
                }
                (Undo::Restore(object), slot) => *slot = Some(object),
                _ => {}
            }
        }
        for handle in std::mem::take(&mut self.made) {
            self.drop(handle);
        }
        self.trying = !commit;
    }

    fn drop(&mut self, handle: Handle) {
        self.slots[handle.0 as usize] = Slot::default();
        self.free.push(handle.0);
        self.live -= 1;
    }

    pub fn add(&mut self, object: Object) -> Handle {
        let slot = Slot { object: Some(object), undo: None, marked: false, pinned: false };
        let handle = if let Some(place) = self.free.pop() {
            self.slots[place as usize] = slot;
            Handle(place)
        } else {
            self.slots.push(slot);
            Handle(self.slots.len() as u32 - 1)
        };
        self.live += 1;
        if self.trying {
            self.made.push(handle);
        }
        handle
    }

    pub fn len(&self) -> usize {
        self.live
    }

    pub fn is_empty(&self) -> bool {
        self.live == 0
    }

    pub fn get(&self, handle: Handle) -> Option<&Object> {
        self.slots.get(handle.0 as usize)?.object.as_ref()
    }

    /// For any change. On a try the whole object is kept first, so that it can be put back.
    pub fn get_mut(&mut self, handle: Handle) -> Option<&mut Object> {
        let slot = self.slots.get_mut(handle.0 as usize)?;
        let object = slot.object.as_mut()?;
        if self.trying {
            match slot.undo {
                None => {
                    slot.undo = Some(self.journal.len());
                    self.journal.push((handle, Undo::Restore(object.clone())));
                }
                Some(at) => {
                    if let (Undo::Shorten { length, .. }, Object::Array(a)) = (&self.journal[at].1, &*object) {
                        let before = Array::new(a.items[..*length].to_vec());
                        self.journal[at].1 = Undo::Restore(Object::Array(before));
                    }
                }
            }
        }
        Some(object)
    }

    pub fn array(&self, handle: Handle) -> Option<&Array> {
        if let Some(Object::Array(a)) = self.get(handle) { Some(a) } else { None }
    }

    pub fn array_mut(&mut self, handle: Handle) -> Option<&mut Array> {
        self.array(handle)?;
        if let Some(Object::Array(a)) = self.get_mut(handle) { Some(a) } else { None }
    }

    /// Puts something in an array where that needs nothing kept. False where there is more to it.
    #[inline(always)]
    pub fn set_item(&mut self, array: &Value, index: &Value, value: &Value) -> bool {
        let (Value::Ref(handle), Some(at), false) = (array, whole(index.number()), self.trying) else {
            return false;
        };
        let Some(Slot { object: Some(Object::Array(a)), .. }) = self.slots.get_mut(handle.0 as usize) else {
            return false;
        };
        let Some(item) = a.items_mut().get_mut(at) else {
            return false;
        };
        item.copy_from(value);
        true
    }

    /// The sum of an array's numbers and how many there are.
    pub fn total(&mut self, handle: Handle) -> Option<(f64, usize)> {
        let slot = self.slots.get_mut(handle.0 as usize)?;
        let Some(Object::Array(a)) = &mut slot.object else {
            return None;
        };
        Some(a.total())
    }

    /// Adds to the end of an array. False when it isn't one.
    pub fn push(&mut self, handle: Handle, value: Value) -> bool {
        let Some(slot) = self.slots.get_mut(handle.0 as usize) else {
            return false;
        };
        let Some(Object::Array(a)) = &mut slot.object else {
            return false;
        };
        if self.trying && slot.undo.is_none() {
            slot.undo = Some(self.journal.len());
            let undo = Undo::Shorten { length: a.items.len(), sum: a.sum, count: a.count, summed: a.summed };
            self.journal.push((handle, undo));
        }
        a.items.push(value);
        true
    }

    /// Keeps something for good.
    pub fn pin(&mut self, value: &Value) {
        let mut found = Vec::new();
        reach(value, &mut found);
        for handle in found {
            let slot = &mut self.slots[handle.0 as usize];
            if !std::mem::replace(&mut slot.pinned, true) {
                self.pinned.push(handle);
            }
        }
    }

    /// Whether enough has been made since the last collection to make another worthwhile. Only between bars.
    pub fn is_full(&self) -> bool {
        !self.trying && self.live >= self.collect_at
    }

    /// Drops everything that can't be reached from `roots`.
    pub fn collect<'a>(&mut self, roots: impl Iterator<Item = &'a Value>) {
        let mut waiting = self.pinned.clone();
        roots.for_each(|v| reach(v, &mut waiting));
        while let Some(handle) = waiting.pop() {
            let Some(slot) = self.slots.get_mut(handle.0 as usize) else {
                continue;
            };
            if std::mem::replace(&mut slot.marked, true) {
                continue;
            }
            if let Some(object) = &slot.object {
                object.values().for_each(|v| reach(v, &mut waiting));
            }
        }
        for place in 0..self.slots.len() {
            let slot = &mut self.slots[place];
            if !std::mem::take(&mut slot.marked) && slot.object.is_some() {
                self.drop(Handle(place as u32));
            }
        }
        self.collect_at = (2 * self.live).max(FIRST_COLLECTION);
    }
}

fn reach(value: &Value, into: &mut Vec<Handle>) {
    match value {
        Value::Ref(handle) => into.push(*handle),
        Value::Tuple(items) => items.iter().for_each(|v| reach(v, into)),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numbers(heap: &Heap, h: Handle) -> Vec<f64> {
        heap.array(h).unwrap().items().iter().map(Value::number).collect()
    }

    fn array(heap: &mut Heap, items: &[f64]) -> Handle {
        heap.add(Object::Array(Array::new(items.iter().map(|v| Value::Number(*v)).collect())))
    }

    #[test]
    fn a_try_leaves_nothing_behind() {
        let mut heap = Heap::new();
        heap.begin(true);
        let a = array(&mut heap, &[1.0, 2.0]);
        assert_eq!(heap.total(a), Some((3.0, 2)));
        for _ in 0..3 {
            heap.begin(false);
            heap.push(a, Value::Number(5.0));
            assert_eq!(heap.total(a), Some((8.0, 3)));
            let made = array(&mut heap, &[9.0]);
            heap.array_mut(a).unwrap().items_mut()[0] = made.into();
            heap.array_mut(a).unwrap().items_mut().remove(1);
            assert_eq!(heap.len(), 2);
        }
        heap.begin(true);
        assert_eq!(numbers(&heap, a), [1.0, 2.0]);
        assert_eq!(heap.total(a), Some((3.0, 2)));
        assert_eq!(heap.len(), 1);
        heap.push(a, Value::Number(4.0));
        heap.begin(true);
        assert_eq!(heap.total(a), Some((7.0, 3)));
    }

    #[test]
    fn collecting_keeps_what_can_be_reached_even_in_circles() {
        let mut heap = Heap::new();
        heap.begin(true);
        let inner = array(&mut heap, &[1.0]);
        let outer = heap.add(Object::Array(Array::new(vec![inner.into()])));
        heap.push(inner, outer.into());
        let lost = array(&mut heap, &[2.0]);
        heap.push(lost, lost.into());
        heap.collect([Value::from(outer)].iter());
        assert_eq!(heap.len(), 2);
        assert!(heap.get(lost).is_none() && heap.get(inner).is_some());
        heap.collect(std::iter::empty());
        assert!(heap.is_empty());
    }

    #[test]
    fn maps_keep_their_order_and_treat_na_as_one_key() {
        let mut m = Map::default();
        for k in 0..100 {
            m.put(Value::Number(f64::from(k)), Value::Bool(k % 2 == 0));
        }
        for k in 0..90 {
            assert!(m.remove(&Value::Number(f64::from(k))).is_some());
        }
        m.put(Value::Na, Value::Number(1.0));
        m.put(Value::Number(f64::NAN), Value::Number(2.0));
        m.put(Value::Number(95.0), Value::Number(3.0));
        assert_eq!(m.len(), 11);
        let keys: Vec<f64> = m.iter().map(|(k, _)| k.number()).take(10).collect();
        assert_eq!(keys, (90..100).map(f64::from).collect::<Vec<_>>());
        assert!(m.get(&Value::Na).unwrap().equals(&Value::Number(2.0)));
        m.put(Value::Number(0.0), Value::Bool(true));
        assert!(m.get(&Value::Number(-0.0)).is_some());
    }
}
