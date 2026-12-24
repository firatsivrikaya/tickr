use crate::builtins::{Builtin, Named, Site, kept, plain};
use crate::heap::{Array, Handle, Map, Object};
use crate::runtime::{Fail, Made, Runtime, fail};
use crate::timeframe::{Timeframe, period};
use crate::value::{Value, whole};
use crate::zone::{Clock, Zone, format_time, in_session, parse_date};
use crate::{algebra, color, format, matrices, orders, shapes, ta};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::f64::consts;
use std::sync::LazyLock;
use tickr_base::date::{DAY, Date, HOUR, MINUTE, SECOND, Time};
use tickr_base::interval;
use tickr_base::number::{larger, number_text, round, smaller};
use tickr_market::indices::cftc_code;
use tickr_market::pine_symbol::pine_symbol;
use tickr_study::color::Color;

const NAN: f64 = f64::NAN;
pub const NA: Made = Ok(Value::Na);

pub fn n(v: f64) -> Made {
    Ok(Value::Number(v))
}

pub fn text(v: impl Into<Box<str>>) -> Made {
    Ok(Value::text(v))
}

fn yes(v: bool) -> Made {
    Ok(Value::Bool(v))
}

macro_rules! math {
    ($f:expr) => {
        plain(&["number"], |a, _| {
            let f: fn(f64) -> f64 = $f;
            n(f(a[0].number()))
        })
    };
}

/// JavaScript's `Math.sign`, which leaves zero and NaN as they are.
pub fn sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

pub fn power(base: f64, exponent: f64) -> f64 {
    // JavaScript gives NaN for 1 to the power of NaN or infinity; C, and so Rust, gives 1.
    if exponent.is_nan() || (base.abs() == 1.0 && exponent.is_infinite()) { NAN } else { base.powf(exponent) }
}

const MATH: &[(&str, Builtin)] = &[
    ("abs", math!(f64::abs)),
    ("acos", math!(f64::acos)),
    ("asin", math!(f64::asin)),
    ("atan", math!(f64::atan)),
    ("ceil", math!(f64::ceil)),
    ("floor", math!(f64::floor)),
    ("cos", math!(f64::cos)),
    ("sin", math!(f64::sin)),
    ("tan", math!(f64::tan)),
    ("exp", math!(f64::exp)),
    ("log", math!(f64::ln)),
    ("log10", math!(f64::log10)),
    ("sqrt", math!(f64::sqrt)),
    ("sign", math!(sign)),
    ("todegrees", math!(|x| x * 180.0 / consts::PI)),
    ("toradians", math!(|x| x * consts::PI / 180.0)),
    ("round_to_mintick", plain(&["number"], |a, rt| n(round(a[0].number() / rt.tick()) * rt.tick()))),
    (
        "round",
        plain(&["number", "precision"], |a, _| {
            let x = a[0].number();
            let scale = if a[1].is_na() { 1.0 } else { 10_f64.powf(a[1].number()) };
            n(sign(x) * round(x.abs() * scale) / scale)
        })
        .needs(1),
    ),
    ("pow", plain(&["base", "exponent"], |a, _| n(power(a[0].number(), a[1].number())))),
    (
        "max",
        plain(&["number0", "number1"], |a, _| n(a.iter().map(Value::number).fold(f64::NEG_INFINITY, larger)))
            .needs(1)
            .any(),
    ),
    (
        "min",
        plain(&["number0", "number1"], |a, _| n(a.iter().map(Value::number).fold(f64::INFINITY, smaller)))
            .needs(1)
            .any(),
    ),
    (
        "avg",
        plain(&["number0", "number1"], |a, _| n(a.iter().map(Value::number).sum::<f64>() / a.len() as f64))
            .needs(1)
            .any(),
    ),
    (
        "random",
        plain(&["min", "max", "seed"], |a, rt| {
            let or = |v: &Value, other: f64| if v.is_omitted() { other } else { v.number() };
            n(rt.random(or(&a[0], 0.0), or(&a[1], 1.0)))
        })
        .needs(0),
    ),
    ("sum", ta::SUM),
];

/// The handle of an array, or the reason there is none.
pub fn array_of(v: &Value, rt: &Runtime) -> Result<Handle, Fail> {
    match v.handle().filter(|h| rt.heap.array(*h).is_some()) {
        Some(h) => Ok(h),
        None => fail("Array is na or not an array"),
    }
}

pub fn items<'a>(v: &Value, rt: &'a Runtime) -> Result<&'a [Value], Fail> {
    array_of(v, rt).map(|h| rt.heap.array(h).map_or(&[][..], Array::items))
}

fn change<'a>(v: &Value, rt: &'a mut Runtime) -> Result<&'a mut Vec<Value>, Fail> {
    let h = array_of(v, rt)?;
    match rt.heap.array_mut(h) {
        Some(a) => Ok(a.items_mut()),
        None => fail("Array is na or not an array"),
    }
}

/// Where an index points, counting from the end when it is negative.
pub fn place(index: f64, size: usize) -> Result<usize, Fail> {
    if let Some(k) = whole(index).filter(|k| *k < size) {
        return Ok(k);
    }
    let from = index.trunc();
    let k = if from < 0.0 { from + size as f64 } else { from };
    if k >= 0.0 && k < size as f64 {
        return Ok(k as usize);
    }
    fail(format!("Index {} is out of bounds; array size is {size}", number_text(index)))
}

pub fn numbers(items: &[Value]) -> Vec<f64> {
    items.iter().map(Value::number).filter(|x| !x.is_nan()).collect()
}

fn ascending(numbers: &mut [f64]) {
    numbers.sort_by(f64::total_cmp);
}

/// The n-th largest or smallest.
fn ranked(a: &[Value], rt: &Runtime, largest: bool) -> Made {
    let mut all = numbers(items(&a[0], rt)?);
    ascending(&mut all);
    if largest {
        all.reverse();
    }
    let nth = if a[1].is_omitted() { 0.0 } else { a[1].number() };
    n(if nth >= 0.0 && nth.fract() == 0.0 { all.get(nth as usize).copied().unwrap_or(NAN) } else { NAN })
}

fn variance(a: &[Value], rt: &Runtime) -> Result<f64, Fail> {
    let all = numbers(items(&a[0], rt)?);
    let count = all.len() as f64;
    let mean = all.iter().sum::<f64>() / count;
    let squares: f64 = all.iter().map(|x| (x - mean) * (x - mean)).sum();
    let biased = !matches!(a[1], Value::Bool(false));
    Ok(match (biased, all.len()) {
        (_, 0) | (false, 1) => NAN,
        (true, _) => squares / count,
        (false, _) => squares / (count - 1.0),
    })
}

/// TradingView's percentiles, as measured against it: na elements sort after every number but count toward the length, a
/// rank that falls on one gives na, and so does any interpolation once the array holds one.
fn percentile(a: &[Value], rt: &Runtime, nearest: bool) -> Made {
    let all = items(&a[0], rt)?;
    let size = all.len();
    let percent = a[1].number();
    if size == 0 || (percent.is_nan() && !nearest) {
        return NA;
    }
    let percent = if percent.is_nan() { 0.0 } else { percent };
    if !(0.0..=100.0).contains(&percent) {
        return fail("The percentage must be between 0 and 100");
    }
    let mut sorted = numbers(all);
    ascending(&mut sorted);
    let at = |i: usize| sorted.get(i).copied().unwrap_or(NAN);
    let count = size as f64;
    if nearest {
        return n(at((percent / 100.0 * count).ceil().max(1.0) as usize - 1));
    }
    let k = percent * count / 100.0 - 0.5;
    if k <= 0.0 {
        return n(at(0));
    }
    if k >= count - 1.0 {
        return n(at(size - 1));
    }
    let (i, part) = (k.floor() as usize, k - k.floor());
    if part == 0.0 {
        return n(at(i));
    }
    n(if sorted.len() < size { NAN } else { sorted[i] * (1.0 - part) + sorted[i + 1] * part })
}

fn new_array(a: &[Value], rt: &mut Runtime) -> Made {
    let size = if a[0].is_na() { 0.0 } else { a[0].number().trunc().max(0.0) };
    // Refused by `room` when it is too large, before any is made.
    let size = size.min(1e9) as usize;
    rt.room(0, size)?;
    let first = if a[1].is_omitted() { Value::Na } else { a[1].clone() };
    Ok(rt.array(vec![first; size]))
}

const NEW_ARRAY: Builtin = plain(&["size", "initial_value"], new_array).needs(0);

fn is_descending(v: &Value) -> bool {
    v.as_text() == Some("order.descending")
}

/// Texts in the order people list them: case matters only between words that are otherwise the same.
pub fn compare_texts(a: &str, b: &str) -> Ordering {
    let rank = |c: char| match c {
        c if c.is_alphabetic() => 3,
        c if c.is_numeric() => 2,
        c if c.is_whitespace() => 0,
        _ => 1,
    };
    let folded = |t: &str| t.chars().flat_map(char::to_lowercase).map(|c| (rank(c), c)).collect::<Vec<_>>();
    folded(a).cmp(&folded(b)).then_with(|| b.cmp(a))
}

/// JavaScript's `sort` leaves two values it can't tell apart where they are, and NaN can't be told from anything.
fn compare_numbers(a: f64, b: f64) -> Ordering {
    a.is_nan().cmp(&b.is_nan()).then(a.partial_cmp(&b).unwrap_or(Ordering::Equal))
}

fn compare(a: &Value, b: &Value) -> Ordering {
    match (a, b) {
        (Value::Text(a), Value::Text(b)) => compare_texts(a, b),
        _ => compare_numbers(a.number(), b.number()),
    }
}

/// Where a value would go in a sorted array, and whether it is there.
fn lower_bound(a: &[Value], rt: &Runtime) -> Result<(usize, bool, Vec<f64>), Fail> {
    let all: Vec<f64> = items(&a[0], rt)?.iter().map(Value::number).collect();
    let v = a[1].number();
    let at = all.partition_point(|x| *x < v);
    Ok((at, all.get(at) == Some(&v), all))
}

/// Strict equality, for finding things in arrays.
fn is_same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a == b,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Ref(a), Value::Ref(b)) => a == b,
        (Value::Text(_), Value::Text(_)) | (Value::Color(_), Value::Color(_)) => a.equals(b),
        _ => false,
    }
}

fn found(at: Option<usize>) -> Made {
    n(at.map_or(-1.0, |i| i as f64))
}

/// An end of a slice as JavaScript reads it.
fn slice_end(v: f64, size: usize) -> usize {
    let v = if v.is_nan() { 0.0 } else { v.trunc() };
    (if v < 0.0 { v + size as f64 } else { v }).clamp(0.0, size as f64) as usize
}

const ARRAY: &[(&str, Builtin)] = &[
    ("new", NEW_ARRAY),
    ("new_float", NEW_ARRAY),
    ("new_int", NEW_ARRAY),
    ("new_bool", NEW_ARRAY),
    ("new_string", NEW_ARRAY),
    ("new_color", NEW_ARRAY),
    ("new_line", NEW_ARRAY),
    ("new_label", NEW_ARRAY),
    ("new_box", NEW_ARRAY),
    ("new_table", NEW_ARRAY),
    ("new_linefill", NEW_ARRAY),
    (
        "from",
        plain(&["arg0"], |a, rt| {
            let given: Vec<Value> = a.iter().filter(|v| !v.is_omitted()).cloned().collect();
            rt.room(0, given.len())?;
            Ok(rt.array(given))
        })
        .needs(0)
        .any(),
    ),
    ("size", plain(&["id"], |a, rt| n(items(&a[0], rt)?.len() as f64))),
    (
        "get",
        plain(&["id", "index"], |a, rt| {
            let all = items(&a[0], rt)?;
            Ok(all[place(a[1].number(), all.len())?].clone())
        }),
    ),
    (
        "set",
        plain(&["id", "index", "value"], |a, rt| {
            let at = place(a[1].number(), items(&a[0], rt)?.len())?;
            change(&a[0], rt)?[at] = a[2].clone();
            NA
        }),
    ),
    (
        "push",
        plain(&["id", "value"], |a, rt| {
            let h = array_of(&a[0], rt)?;
            rt.room(items(&a[0], rt)?.len(), 1)?;
            rt.heap.push(h, a[1].clone());
            NA
        }),
    ),
    (
        "unshift",
        plain(&["id", "value"], |a, rt| {
            rt.room(items(&a[0], rt)?.len(), 1)?;
            change(&a[0], rt)?.insert(0, a[1].clone());
            NA
        }),
    ),
    (
        "pop",
        plain(&["id"], |a, rt| match change(&a[0], rt)?.pop() {
            Some(v) => Ok(v),
            None => fail("Cannot pop from an empty array"),
        }),
    ),
    (
        "shift",
        plain(&["id"], |a, rt| {
            if items(&a[0], rt)?.is_empty() {
                return fail("Cannot shift from an empty array");
            }
            Ok(change(&a[0], rt)?.remove(0))
        }),
    ),
    (
        "insert",
        plain(&["id", "index", "value"], |a, rt| {
            let size = items(&a[0], rt)?.len();
            let k = a[1].number().trunc();
            if !(k >= 0.0 && k <= size as f64) {
                return fail(format!("Index {} is out of bounds; array size is {size}", number_text(k)));
            }
            rt.room(size, 1)?;
            change(&a[0], rt)?.insert(k as usize, a[2].clone());
            NA
        }),
    ),
    (
        "remove",
        plain(&["id", "index"], |a, rt| {
            let at = place(a[1].number(), items(&a[0], rt)?.len())?;
            Ok(change(&a[0], rt)?.remove(at))
        }),
    ),
    (
        "clear",
        plain(&["id"], |a, rt| {
            change(&a[0], rt)?.clear();
            NA
        }),
    ),
    (
        "fill",
        plain(&["id", "value", "index_from", "index_to"], |a, rt| {
            let all = change(&a[0], rt)?;
            let from = if a[2].is_omitted() { 0 } else { slice_end(a[2].number(), all.len()) };
            let to = if a[3].is_omitted() { all.len() } else { slice_end(a[3].number(), all.len()) };
            if from < to {
                all[from..to].fill(a[1].clone());
            }
            NA
        })
        .needs(2),
    ),
    (
        "first",
        plain(&["id"], |a, rt| {
            let all = items(&a[0], rt)?;
            Ok(all[place(0.0, all.len())?].clone())
        }),
    ),
    (
        "last",
        plain(&["id"], |a, rt| {
            let all = items(&a[0], rt)?;
            Ok(all[place(-1.0, all.len())?].clone())
        }),
    ),
    (
        "includes",
        plain(&["id", "value"], |a, rt| {
            yes(items(&a[0], rt)?.iter().any(|v| is_same(v, &a[1]) || (v.is_na() && a[1].is_na())))
        }),
    ),
    (
        "binary_search",
        plain(&["id", "val"], |a, rt| {
            let (at, is_there, _) = lower_bound(a, rt)?;
            found(is_there.then_some(at))
        }),
    ),
    (
        "binary_search_leftmost",
        plain(&["id", "val"], |a, rt| {
            let (at, is_there, _) = lower_bound(a, rt)?;
            n(at as f64 - if is_there { 0.0 } else { 1.0 })
        }),
    ),
    (
        "binary_search_rightmost",
        plain(&["id", "val"], |a, rt| {
            let (at, is_there, all) = lower_bound(a, rt)?;
            let same = if is_there { all[at..].iter().take_while(|x| **x == all[at]).count() - 1 } else { 0 };
            n((at + same) as f64)
        }),
    ),
    ("indexof", plain(&["id", "value"], |a, rt| found(items(&a[0], rt)?.iter().position(|v| is_same(v, &a[1]))))),
    ("lastindexof", plain(&["id", "value"], |a, rt| found(items(&a[0], rt)?.iter().rposition(|v| is_same(v, &a[1]))))),
    (
        "copy",
        plain(&["id"], |a, rt| {
            let all = items(&a[0], rt)?.to_vec();
            rt.room(0, all.len())?;
            Ok(rt.array(all))
        }),
    ),
    (
        "slice",
        plain(&["id", "index_from", "index_to"], |a, rt| {
            let all = items(&a[0], rt)?;
            let (from, to) = (slice_end(a[1].number(), all.len()), slice_end(a[2].number(), all.len()));
            let part = all[from..to.max(from)].to_vec();
            Ok(rt.array(part))
        }),
    ),
    (
        "concat",
        plain(&["id1", "id2"], |a, rt| {
            let more = items(&a[1], rt)?.to_vec();
            rt.room(items(&a[0], rt)?.len(), more.len())?;
            change(&a[0], rt)?.extend(more);
            Ok(a[0].clone())
        }),
    ),
    (
        "reverse",
        plain(&["id"], |a, rt| {
            change(&a[0], rt)?.reverse();
            NA
        }),
    ),
    (
        "sort",
        plain(&["id", "order"], |a, rt| {
            let down = is_descending(&a[1]);
            change(&a[0], rt)?.sort_by(|x, y| if down { compare(y, x) } else { compare(x, y) });
            NA
        })
        .needs(1),
    ),
    (
        "sort_indices",
        plain(&["id", "order"], |a, rt| {
            let all: Vec<f64> = items(&a[0], rt)?.iter().map(Value::number).collect();
            let down = is_descending(&a[1]);
            let mut order: Vec<usize> = (0..all.len()).collect();
            order.sort_by(|x, y| {
                let (x, y) = if down { (y, x) } else { (x, y) };
                compare_numbers(all[*x], all[*y])
            });
            Ok(rt.array(order.into_iter().map(|k| Value::Number(k as f64)).collect()))
        })
        .needs(1),
    ),
    (
        "join",
        plain(&["id", "separator"], |a, rt| {
            let all: Vec<String> = items(&a[0], rt)?.iter().map(|v| v.written(None)).collect();
            text(all.join(&if a[1].is_omitted() { String::new() } else { a[1].written(None) }))
        })
        .needs(1),
    ),
    (
        "sum",
        plain(&["id"], |a, rt| {
            let h = array_of(&a[0], rt)?;
            n(rt.heap.total(h).map_or(NAN, |(sum, _)| sum))
        }),
    ),
    (
        "avg",
        plain(&["id"], |a, rt| {
            let h = array_of(&a[0], rt)?;
            n(rt.heap.total(h).filter(|t| t.1 > 0).map_or(NAN, |(sum, count)| sum / count as f64))
        }),
    ),
    ("min", plain(&["id", "nth"], |a, rt| ranked(a, rt, false)).needs(1)),
    ("max", plain(&["id", "nth"], |a, rt| ranked(a, rt, true)).needs(1)),
    (
        "range",
        plain(&["id"], |a, rt| {
            let mut all = numbers(items(&a[0], rt)?);
            ascending(&mut all);
            n(all.first().zip(all.last()).map_or(NAN, |(low, high)| high - low))
        }),
    ),
    ("median", plain(&["id"], |a, rt| n(algebra::median(&numbers(items(&a[0], rt)?))))),
    ("percentile_linear_interpolation", plain(&["id", "percentage"], |a, rt| percentile(a, rt, false))),
    ("percentile_nearest_rank", plain(&["id", "percentage"], |a, rt| percentile(a, rt, true))),
    ("variance", plain(&["id", "biased"], |a, rt| n(variance(a, rt)?)).needs(1)),
    ("stdev", plain(&["id", "biased"], |a, rt| n(variance(a, rt)?.sqrt())).needs(1)),
    (
        "abs",
        plain(&["id"], |a, rt| {
            let all = items(&a[0], rt)?.iter().map(|v| Value::Number(v.number().abs())).collect();
            Ok(rt.array(all))
        }),
    ),
];

pub fn map_of(v: &Value, rt: &Runtime) -> Result<Handle, Fail> {
    match v.handle().filter(|h| matches!(rt.heap.get(*h), Some(Object::Map(_)))) {
        Some(h) => Ok(h),
        None => fail("Map is na or not a map"),
    }
}

fn read_map<'a>(v: &Value, rt: &'a Runtime) -> Result<&'a Map, Fail> {
    match v.handle().and_then(|h| rt.heap.get(h)) {
        Some(Object::Map(m)) => Ok(m),
        _ => fail("Map is na or not a map"),
    }
}

fn change_map<'a>(v: &Value, rt: &'a mut Runtime) -> Result<&'a mut Map, Fail> {
    let h = map_of(v, rt)?;
    match rt.heap.get_mut(h) {
        Some(Object::Map(m)) => Ok(m),
        _ => fail("Map is na or not a map"),
    }
}

const MAP: &[(&str, Builtin)] = &[
    ("new", plain(&[], |_, rt| Ok(rt.heap.add(Object::Map(Map::default())).into()))),
    (
        "put",
        plain(&["id", "key", "value"], |a, rt| {
            let m = read_map(&a[0], rt)?;
            let before = m.get(&a[1]).cloned();
            if before.is_none() {
                let size = m.len();
                rt.room(size, 1)?;
            }
            change_map(&a[0], rt)?.put(a[1].clone(), a[2].clone());
            Ok(before.unwrap_or_default())
        }),
    ),
    ("get", plain(&["id", "key"], |a, rt| Ok(read_map(&a[0], rt)?.get(&a[1]).cloned().unwrap_or_default()))),
    ("contains", plain(&["id", "key"], |a, rt| yes(read_map(&a[0], rt)?.get(&a[1]).is_some()))),
    ("remove", plain(&["id", "key"], |a, rt| Ok(change_map(&a[0], rt)?.remove(&a[1]).unwrap_or_default()))),
    ("size", plain(&["id"], |a, rt| n(read_map(&a[0], rt)?.len() as f64))),
    (
        "clear",
        plain(&["id"], |a, rt| {
            change_map(&a[0], rt)?.clear();
            NA
        }),
    ),
    (
        "keys",
        plain(&["id"], |a, rt| {
            let keys = read_map(&a[0], rt)?.iter().map(|(k, _)| k.clone()).collect();
            Ok(rt.array(keys))
        }),
    ),
    (
        "values",
        plain(&["id"], |a, rt| {
            let values = read_map(&a[0], rt)?.iter().map(|(_, v)| v.clone()).collect();
            Ok(rt.array(values))
        }),
    ),
    (
        "copy",
        plain(&["id"], |a, rt| {
            let copy = read_map(&a[0], rt)?.clone();
            Ok(rt.heap.add(Object::Map(copy)).into())
        }),
    ),
    (
        "put_all",
        plain(&["id", "id2"], |a, rt| {
            let more: Vec<(Value, Value)> = read_map(&a[1], rt)?.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
            rt.room(read_map(&a[0], rt)?.len(), more.len())?;
            let m = change_map(&a[0], rt)?;
            more.into_iter().for_each(|(k, v)| m.put(k, v));
            NA
        }),
    ),
];

macro_rules! of_color {
    ($f:expr) => {
        plain(&["color"], |a, _| {
            let f: fn(Color) -> f64 = $f;
            n(a[0].as_color().map_or(NAN, f))
        })
    };
}

const COLOR: &[(&str, Builtin)] = &[
    (
        "new",
        plain(&["color", "transp"], |a, _| {
            Ok(a[0].as_color().map_or_else(|| a[0].clone(), |c| color::with_transparency(c, a[1].number()).into()))
        }),
    ),
    (
        "rgb",
        plain(&["red", "green", "blue", "transp"], |a, _| {
            let transparency = if a[3].is_omitted() { 0.0 } else { a[3].number() };
            let parts = [a[0].number(), a[1].number(), a[2].number(), color::strength(transparency)];
            Ok(color::from_parts(parts).into())
        })
        .needs(3),
    ),
    ("r", of_color!(|c| color::parts(c)[0])),
    ("g", of_color!(|c| color::parts(c)[1])),
    ("b", of_color!(|c| color::parts(c)[2])),
    ("t", of_color!(color::transparency)),
    (
        "from_gradient",
        plain(&["value", "bottom_value", "top_value", "bottom_color", "top_color"], |a, _| {
            let ends = a[3].as_color().zip(a[4].as_color());
            let mix = |(from, to)| color::gradient(a[0].number(), a[1].number(), a[2].number(), from, to);
            Ok(ends.and_then(mix).into())
        }),
    ),
];

/// Fills in `{0}`, `{1,number,#.##}` and `{2,percent}`.
fn fill_in(template: &str, args: &[Value]) -> String {
    let mut out = String::new();
    let mut rest = template;
    while let Some(at) = rest.find('{') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let Some((size, filled)) = placeholder(rest, args) else {
            out.push('{');
            rest = &rest[1..];
            continue;
        };
        out.push_str(&filled);
        rest = &rest[size..];
    }
    out + rest
}

/// How long the placeholder at the start of a text is, and what goes in its place.
fn placeholder(text: &str, args: &[Value]) -> Option<(usize, String)> {
    let end = text.find('}')?;
    let inner = &text[1..end];
    let digits = inner.bytes().take_while(u8::is_ascii_digit).count();
    let v = args.get(inner[..digits].parse::<usize>().ok()?).unwrap_or(&Value::Na);
    let after_comma = |t: &str| t.strip_prefix(',').map(|t| t.trim_start().to_string());
    let how = &inner[digits..];
    let filled = if how.is_empty() {
        v.written(None)
    } else {
        let how = after_comma(how)?;
        let pattern = how.strip_prefix("number").and_then(after_comma);
        match (pattern, how.as_str(), v) {
            (Some(pattern), _, Value::Number(x)) => {
                format::number(*x, Some(pattern.as_str()).filter(|p| !p.is_empty()))
            }
            (None, "integer", Value::Number(x)) => number_text(round(*x)),
            (None, "percent", Value::Number(x)) => format!("{}%", format::number(x * 100.0, Some("#.##"))),
            (Some(_), _, _) | (None, "number" | "percent" | "integer" | "currency", _) => v.written(None),
            _ => return None,
        }
    };
    Some((end + 1, filled))
}

/// Positions in Pine's texts count UTF-16 units.
fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn position(text: &str, wanted: &str) -> Option<f64> {
    text.find(wanted).map(|at| text[..at].encode_utf16().count() as f64)
}

fn substring(text: &str, from: f64, to: Option<f64>) -> String {
    let all = units(text);
    let end = |v: f64| if v.is_nan() { 0 } else { v.trunc().clamp(0.0, all.len() as f64) as usize };
    let (a, b) = (end(from), to.map_or(all.len(), end));
    String::from_utf16_lossy(&all[a.min(b)..a.max(b)])
}

macro_rules! of_text {
    ($f:expr) => {
        plain(&["source"], |a, _| {
            let f: fn(&str) -> Value = $f;
            Ok(a[0].as_text().map_or(Value::Na, f))
        })
    };
}

macro_rules! with_text {
    ($f:expr) => {
        plain(&["source", "str"], |a, _| {
            let f: fn(&str, &str) -> Value = $f;
            Ok(f(&a[0].written(None), &a[1].written(None)))
        })
    };
}

fn to_number(text: &str) -> Value {
    let text = text.trim();
    let plain = text.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b));
    text.parse().ok().filter(|_| plain).map_or(Value::Na, Value::Number)
}

const LONGEST_TEXT: usize = 1_000_000;

const STR: &[(&str, Builtin)] = &[
    (
        "tostring",
        plain(&["value", "format"], |a, rt| {
            let how = a[1].as_text().map(|f| f.strip_prefix("format.").unwrap_or(f)).filter(|f| !f.is_empty());
            if let Ok(all) = items(&a[0], rt) {
                let all: Vec<String> = all.iter().map(|v| v.written(how)).collect();
                return text(format!("[{}]", all.join(", ")));
            }
            text(a[0].written(how))
        })
        .needs(1),
    ),
    ("format", plain(&["formatString", "arg0"], |a, _| text(fill_in(&a[0].written(None), &a[1..]))).needs(1).any()),
    (
        "format_time",
        plain(&["time", "format", "timezone"], |a, rt| {
            if a[0].is_na() {
                return NA;
            }
            let pattern = a[1].as_text().unwrap_or("yyyy-MM-dd'T'HH:mm:ssZ");
            text(format_time(a[0].number() as Time, pattern, &zone_of(&a[2], rt)))
        })
        .needs(1),
    ),
    ("length", of_text!(|t| Value::Number(t.encode_utf16().count() as f64))),
    ("upper", of_text!(|t| Value::text(t.to_uppercase()))),
    ("lower", of_text!(|t| Value::text(t.to_lowercase()))),
    ("trim", of_text!(|t| Value::text(t.trim()))),
    ("tonumber", of_text!(to_number)),
    ("contains", with_text!(|t, part| t.contains(part).into())),
    ("startswith", with_text!(|t, part| t.starts_with(part).into())),
    ("endswith", with_text!(|t, part| t.ends_with(part).into())),
    ("pos", with_text!(|t, part| position(t, part).map_or(Value::Na, Value::Number))),
    (
        "substring",
        plain(&["source", "begin_pos", "end_pos"], |a, _| {
            let to = (!a[2].is_omitted()).then(|| a[2].number());
            text(substring(&a[0].written(None), a[1].number(), to))
        })
        .needs(2),
    ),
    (
        "replace_all",
        plain(&["source", "target", "replacement"], |a, _| {
            let (t, target, with) = (a[0].written(None), a[1].written(None), a[2].written(None));
            if target.is_empty() {
                return text(t.chars().map(String::from).collect::<Vec<_>>().join(&with));
            }
            text(t.replace(&target, &with))
        }),
    ),
    (
        "replace",
        plain(&["source", "target", "replacement", "occurrence"], |a, _| {
            let (t, target) = (a[0].written(None), a[1].written(None));
            let nth = if a[3].is_omitted() { 0.0 } else { a[3].number() };
            let at = if nth >= 0.0 { t.match_indices(&target).nth(nth as usize).map(|(at, _)| at) } else { None };
            text(at.map_or(t.clone(), |at| format!("{}{}{}", &t[..at], a[2].written(None), &t[at + target.len()..])))
        })
        .needs(3),
    ),
    (
        "repeat",
        plain(&["source", "repeat", "separator"], |a, rt| {
            let t = a[0].written(None);
            let between = if a[2].is_omitted() { String::new() } else { a[2].written(None) };
            let times = a[1].number().max(0.0) as usize;
            if times.saturating_mul(t.len() + between.len()) > LONGEST_TEXT {
                return fail("The text is too long");
            }
            rt.toil(times)?;
            text(vec![t; times].join(&between))
        })
        .needs(2),
    ),
    (
        "split",
        plain(&["string", "separator"], |a, rt| {
            let (t, by) = (a[0].written(None), a[1].written(None));
            let parts: Vec<Value> = if by.is_empty() {
                t.chars().map(|c| Value::text(c.to_string())).collect()
            } else {
                t.split(&by).map(Value::text).collect()
            };
            Ok(rt.array(parts))
        }),
    ),
];

pub fn zone_of(v: &Value, rt: &Runtime) -> Zone {
    v.as_text().filter(|t| !t.is_empty()).map_or_else(|| rt.zone.clone(), Zone::named)
}

macro_rules! date_part {
    ($f:expr) => {
        (
            plain(&["time", "timezone"], |a, rt| {
                let f: fn(Clock) -> i64 = $f;
                if a[0].is_na() && !a[0].is_omitted() {
                    return NA;
                }
                let t = if a[0].is_omitted() { rt.bar.time } else { a[0].number() as Time };
                n(f(zone_of(&a[1], rt).clock(t)) as f64)
            })
            .needs(0),
            Named::Read(|rt| {
                let f: fn(Clock) -> i64 = $f;
                Value::Number(f(rt.zone.clock(rt.bar.time)) as f64)
            }),
        )
    };
}

const DATE_PARTS: &[(&str, (Builtin, Named))] = &[
    ("year", date_part!(|c| c.date().year)),
    ("month", date_part!(|c| c.date().month)),
    ("dayofmonth", date_part!(|c| c.date().day)),
    ("dayofweek", date_part!(|c| c.weekday() + 1)),
    ("hour", date_part!(Clock::hour)),
    ("minute", date_part!(Clock::minute)),
    ("second", date_part!(Clock::second)),
    ("weekofyear", date_part!(Clock::week)),
];

/// When the session a bar is in began, as far as the bars seen tell.
#[derive(Default)]
struct SessionOpen {
    session: Option<i64>,
    start: Time,
}

impl SessionOpen {
    fn at(&mut self, rt: &Runtime) -> Time {
        let session = Some(rt.setup.session(rt.bar.time));
        if session == self.session {
            return self.start;
        }
        if rt.commit {
            (self.session, self.start) = (session, rt.bar.time);
        }
        rt.bar.time
    }
}

const SESSION_BUCKETS: i64 = 1_000_000;

/// Numbers the bars of a timeframe, counting those within a day from its session's open where that is known.
fn numbered(frame: Timeframe, t: Time, rt: &Runtime, open: Option<Time>) -> i64 {
    match open.filter(|_| frame.is_intraday()) {
        Some(open) => rt.setup.session(open) * SESSION_BUCKETS + (t - open).div_euclid(frame.ms()),
        None => frame.bucket(t, &rt.setup),
    }
}

/// `time()` and `time_close()`.
fn session_time(end: bool) -> Site {
    let mut opens: HashMap<i64, Time> = HashMap::new();
    let mut session = SessionOpen::default();
    let mut latest: Option<(i64, Time)> = None;
    let mut short_by: Option<Time> = None;
    Box::new(move |a, rt| {
        let back = if a[3].is_na() { 0.0 } else { a[3].number().trunc() };
        if back > rt.bar_index as f64 {
            return NA;
        }
        let length = rt.setup.interval_ms;
        let t = rt.bar.time - back as i64 * length;
        if a[1].as_text().is_some_and(|s| !s.is_empty() && !in_session(t, s, &zone_of(&a[2], rt))) {
            return NA;
        }
        let frame = a[0].as_text().and_then(Timeframe::read).filter(|f| f.ms() > length);
        let Some(frame) = frame else {
            return n((t + if end { length } else { 0 }) as f64);
        };
        let from = if back == 0.0 { Some(session.at(rt)) } else { None };
        let bucket = numbered(frame, t, rt, from);
        if rt.commit {
            opens.entry(bucket).or_insert(t);
        }
        let open = opens.get(&bucket).copied().unwrap_or(t);
        if rt.commit && back == 0.0 {
            // A session may close before its day does; how much before is learned from the sessions gone by.
            if let Some((before, last)) = latest.filter(|l| l.0 != bucket && !frame.is_intraday()) {
                let gap = frame.start(before + 1) - last;
                let short = if frame.unit == crate::timeframe::Unit::Months { gap % DAY } else { gap };
                if short_by.is_none_or(|known| (short - known).abs() <= HOUR) {
                    short_by = Some(short);
                }
            }
            latest = Some((bucket, t + length));
        }
        n(match (end, frame.is_intraday()) {
            (false, _) => open,
            (true, true) => open + frame.ms(),
            (true, false) => frame.start(bucket + 1) - short_by.unwrap_or(0),
        } as f64)
    })
}

const SESSION_PARAMS: &[&str] = &["timeframe", "session", "timezone", "bars_back", "timeframe_bars_back"];

fn timestamp(a: &[Value], rt: &mut Runtime) -> Made {
    let given: Vec<f64> = a.iter().filter_map(|v| if let Value::Number(x) = v { Some(*x) } else { None }).collect();
    if given.is_empty() {
        return Ok(a[0].as_text().and_then(parse_date).map_or(Value::Na, |t| Value::Number(t as f64)));
    }
    let given = &given[given.len().saturating_sub(6)..];
    if given.iter().any(|x| !x.is_finite() || x.abs() > 1e8) {
        return NA;
    }
    let part = |k: usize, other: i64| given.get(k).map_or(other, |x| *x as i64);
    let day = Date { year: part(0, 0), month: part(1, 1), day: part(2, 1) }.start();
    let wall = day + part(3, 0) * HOUR + part(4, 0) * MINUTE + part(5, 0) * SECOND;
    let zone = if a[0].as_text().is_some() { zone_of(&a[0], rt) } else { rt.zone.clone() };
    n(zone.moment(wall) as f64)
}

const SAME: Builtin = plain(&["x"], |a, _| Ok(a[0].clone()));

const GLOBAL: &[(&str, Builtin)] = &[
    (
        "nz",
        plain(&["source", "replacement"], |a, _| {
            Ok(match (&a[0], &a[1]) {
                (v, Value::Omitted) if v.is_na() => Value::Number(0.0),
                (v, other) if v.is_na() => other.clone(),
                (v, _) => v.clone(),
            })
        })
        .needs(1),
    ),
    ("na", plain(&["x"], |a, _| yes(a[0].is_na()))),
    (
        "fixnan",
        kept(&["source"], || {
            let mut last = Value::Na;
            Box::new(move |a, rt| {
                if a[0].is_na() {
                    return Ok(last.clone());
                }
                if rt.commit {
                    last = a[0].clone();
                }
                Ok(a[0].clone())
            })
        }),
    ),
    ("bool", plain(&["x"], |a, _| yes(a[0].is_true()))),
    ("int", plain(&["x"], |a, _| n(a[0].number().trunc()))),
    ("float", plain(&["x"], |a, _| n(a[0].number()))),
    ("string", SAME),
    ("color", SAME),
    ("label", SAME),
    ("line", SAME),
    ("box", SAME),
    ("table", SAME),
    ("linefill", SAME),
    ("polyline", SAME),
    ("timestamp", plain(&["year", "month", "day", "hour", "minute", "second"], timestamp).needs(1).any()),
    ("time", kept(SESSION_PARAMS, || session_time(false)).needs(0)),
    ("time_close", kept(SESSION_PARAMS, || session_time(true)).needs(0)),
    ("runtime.error", plain(&["message"], |a, _| fail(a[0].written(None)))),
    (
        "timeframe.in_seconds",
        plain(&["timeframe"], |a, rt| {
            let frame = if a[0].is_na() { None } else { Timeframe::read(&a[0].written(None)) };
            n(frame.map_or(rt.setup.interval_ms, Timeframe::ms) as f64 / 1000.0)
        })
        .needs(0),
    ),
    (
        "timeframe.from_seconds",
        plain(&["seconds"], |a, _| if a[0].is_na() { NA } else { text(period((a[0].number() * 1000.0) as Time)) }),
    ),
    (
        "timeframe.change",
        kept(&["timeframe"], || {
            let (mut before, mut session) = (None, SessionOpen::default());
            Box::new(move |a, rt| {
                let now = Some(match a[0].as_text().and_then(Timeframe::read) {
                    Some(frame) => {
                        let open = session.at(rt);
                        numbered(frame, rt.bar.time, rt, Some(open))
                    }
                    None => rt.bar_index as i64,
                });
                let changed = now != before;
                if rt.commit {
                    before = now;
                }
                yes(changed)
            })
        }),
    ),
];

pub static FUNCTIONS: LazyLock<HashMap<String, Builtin>> = LazyLock::new(|| {
    let mut all: HashMap<String, Builtin> = GLOBAL.iter().map(|(name, f)| (name.to_string(), *f)).collect();
    all.extend(DATE_PARTS.iter().map(|(name, (f, _))| (name.to_string(), *f)));
    let spaces = [
        ("math", MATH),
        ("array", ARRAY),
        ("map", MAP),
        ("matrix", matrices::FUNCTIONS),
        ("color", COLOR),
        ("str", STR),
        ("ta", ta::FUNCTIONS),
        ("line", shapes::LINE),
        ("label", shapes::LABEL),
        ("box", shapes::BOX),
        ("table", shapes::TABLE),
        ("chart.point", shapes::POINT),
        ("strategy", orders::FUNCTIONS),
    ];
    for (space, functions) in spaces {
        all.extend(functions.iter().map(|(name, f)| (format!("{space}.{name}"), *f)));
    }
    all
});

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Part {
    Pre,
    Market,
    Post,
    Closed,
}

fn session_part(rt: &Runtime, t: Time) -> Part {
    if rt.setup.zone == interval::Zone::Utc || rt.setup.interval_ms >= DAY {
        return Part::Market;
    }
    let clock = rt.zone.clock(t);
    match clock.hour() * 60 + clock.minute() {
        m if !(4 * 60..20 * 60).contains(&m) => Part::Closed,
        m if m < 9 * 60 + 30 => Part::Pre,
        m if m < 16 * 60 => Part::Market,
        _ => Part::Post,
    }
}

type Within = fn(&Runtime, Time) -> bool;

const REGULAR: Within = |rt, t| session_part(rt, t) == Part::Market;
const CHARTED: Within = |rt, t| {
    let part = session_part(rt, t);
    if rt.setup.regular_hours { part == Part::Market } else { part != Part::Closed }
};

/// Whether the bar is the first of its session, or the last.
fn is_edge(rt: &Runtime, within: Within, first: bool) -> Value {
    let t = rt.bar.time;
    let length = rt.setup.interval_ms;
    let beside = if first { rt.previous_time.unwrap_or(t - length) } else { t + length };
    let edge = !within(rt, beside) || rt.setup.session(beside) != rt.setup.session(t);
    (within(rt, t) && edge).into()
}

fn now() -> f64 {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    since.map_or(0.0, |d| d.as_millis() as f64)
}

fn code(rt: &Runtime) -> Value {
    let symbol = if rt.symbol.is_empty() { Some(rt.setup.symbol.clone()) } else { pine_symbol(&rt.symbol) };
    symbol.and_then(|s| cftc_code(&s)).map_or(Value::Na, Value::text)
}

macro_rules! read {
    ($f:expr) => {
        Named::Read($f)
    };
}

const NAMED: &[(&str, Named)] = &[
    ("time_close", read!(|rt| Value::Number((rt.bar.time + rt.setup.interval_ms) as f64))),
    ("time_tradingday", read!(|rt| Value::Number(rt.bar.time as f64))),
    ("timenow", read!(|_| Value::Number(now()))),
    ("last_bar_index", read!(|rt| Value::Number(rt.last_bar.map_or(rt.bar_index, |l| l.0) as f64))),
    ("last_bar_time", read!(|rt| Value::Number(rt.last_bar.map_or(rt.bar.time, |l| l.1) as f64))),
    ("barstate.isfirst", read!(|rt| (rt.bar_index == 0).into())),
    ("barstate.islast", read!(|rt| (!rt.commit).into())),
    ("barstate.isconfirmed", read!(|rt| rt.commit.into())),
    ("barstate.isnew", read!(|rt| rt.is_new_bar.into())),
    ("barstate.isrealtime", read!(|rt| (!rt.commit).into())),
    ("barstate.ishistory", read!(|rt| rt.commit.into())),
    ("session.ismarket", read!(|rt| (session_part(rt, rt.bar.time) == Part::Market).into())),
    ("session.ispremarket", read!(|rt| (session_part(rt, rt.bar.time) == Part::Pre).into())),
    ("session.ispostmarket", read!(|rt| (session_part(rt, rt.bar.time) == Part::Post).into())),
    ("session.isfirstbar", read!(|rt| is_edge(rt, CHARTED, true))),
    ("session.isfirstbar_regular", read!(|rt| is_edge(rt, REGULAR, true))),
    ("session.islastbar", read!(|rt| is_edge(rt, CHARTED, false))),
    ("session.islastbar_regular", read!(|rt| is_edge(rt, REGULAR, false))),
    ("syminfo.mintick", read!(|rt| Value::Number(rt.tick()))),
    (
        "syminfo.timezone",
        read!(|rt| { Value::text(if rt.setup.zone == interval::Zone::Utc { "Etc/UTC" } else { "America/New_York" }) }),
    ),
    ("syminfo.cftc_code", read!(code)),
    ("timeframe.period", read!(|rt| Value::text(period(rt.setup.interval_ms)))),
    ("timeframe.main_period", read!(|rt| Value::text(period(rt.setup.interval_ms)))),
    (
        "timeframe.multiplier",
        read!(|rt| {
            let text = period(rt.setup.interval_ms);
            Value::Number(text.trim_end_matches(char::is_alphabetic).parse().unwrap_or(1.0))
        }),
    ),
    ("timeframe.isintraday", read!(|rt| (rt.setup.interval_ms < DAY).into())),
    ("timeframe.isseconds", read!(|rt| (rt.setup.interval_ms < MINUTE).into())),
    ("timeframe.isminutes", read!(|rt| (MINUTE..DAY).contains(&rt.setup.interval_ms).into())),
    ("timeframe.isdaily", read!(|rt| (DAY..7 * DAY).contains(&rt.setup.interval_ms).into())),
    ("timeframe.isweekly", read!(|rt| (7 * DAY..28 * DAY).contains(&rt.setup.interval_ms).into())),
    ("timeframe.ismonthly", read!(|rt| (rt.setup.interval_ms >= 28 * DAY).into())),
    ("timeframe.isdwm", read!(|rt| (rt.setup.interval_ms >= DAY).into())),
];

/// Names that stand for one value for good.
pub fn constant(name: &str) -> Option<Value> {
    if let Some(name) = name.strip_prefix("color.") {
        return color::PALETTE.iter().find(|(n, _)| *n == name).map(|(_, c)| Value::Color(*c));
    }
    let number = match name {
        "syminfo.pointvalue" | "dayofweek.sunday" => 1.0,
        "dayofweek.monday" => 2.0,
        "dayofweek.tuesday" => 3.0,
        "dayofweek.wednesday" => 4.0,
        "dayofweek.thursday" => 5.0,
        "dayofweek.friday" => 6.0,
        "dayofweek.saturday" => 7.0,
        "math.pi" => consts::PI,
        "math.e" => consts::E,
        "math.phi" => f64::midpoint(1.0, 5.0_f64.sqrt()),
        "math.rphi" => f64::midpoint(-1.0, 5.0_f64.sqrt()),
        _ => NAN,
    };
    if !number.is_nan() {
        return Some(Value::Number(number));
    }
    Some(match name {
        "barstate.islastconfirmedhistory" | "timeframe.isticks" | "chart.is_heikinashi" => Value::Bool(false),
        "chart.is_standard" => Value::Bool(true),
        "chart.bg_color" => Value::Color(Color(0)),
        "chart.fg_color" => Value::Color(Color::rgb(0xc3c9d4)),
        "order.ascending" | "order.descending" => Value::text(name),
        "session.regular" | "syminfo.session" => Value::text("regular"),
        "session.extended" => Value::text("extended"),
        "syminfo.volumetype" => Value::text("base"),
        "syminfo.ticker"
        | "syminfo.tickerid"
        | "syminfo.prefix"
        | "syminfo.description"
        | "syminfo.currency"
        | "syminfo.basecurrency"
        | "syminfo.type"
        | "syminfo.root" => Value::text(""),
        _ => return orders::constant(name.strip_prefix("strategy.")?),
    })
}

/// Names that are worked out on each bar.
pub static VALUES: LazyLock<HashMap<String, Named>> = LazyLock::new(|| {
    let mut all: HashMap<String, Named> = NAMED.iter().map(|(name, v)| (name.to_string(), *v)).collect();
    all.extend(DATE_PARTS.iter().map(|(name, (_, v))| (name.to_string(), *v)));
    all.extend(ta::NAMED.iter().map(|(name, v)| (format!("ta.{name}"), *v)));
    all.extend(orders::NAMED.iter().map(|(name, v)| (format!("strategy.{name}"), *v)));
    all
});
