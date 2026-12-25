//! Brings together what two devices changed since they last agreed.

use tickr_base::json::Json;

fn is_same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Object(x), Json::Object(y)) => {
            let has = |(key, v): &(String, Json)| y.iter().any(|(own, w)| own == key && is_same(v, w));
            x.len() == y.len() && x.iter().all(has)
        }
        (Json::List(x), Json::List(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| is_same(a, b)),
        _ => a == b,
    }
}

/// What tells the things of lists apart, when all of them have it.
fn identity(lists: [&[Json]; 3]) -> Option<&'static str> {
    let has = |key: &&str| lists.iter().all(|l| l.iter().all(|x| x.get(key).text().is_some()));
    ["uid", "id"].into_iter().find(has)
}

fn found<'a>(list: &'a [Json], key: &str, id: &str) -> Option<&'a Json> {
    list.iter().find(|x| x.get(key).text() == Some(id))
}

fn merge_by_id(key: &str, was: &[Json], mine: &[Json], theirs: &[Json]) -> Vec<Json> {
    let ids = |l: &[Json]| l.iter().filter_map(|x| x.get(key).text().map(str::to_string)).collect::<Vec<String>>();
    let (b, l, s) = (ids(was), ids(mine), ids(theirs));
    let common = |a: &[String], other: &[String]| a.iter().filter(|id| other.contains(id)).cloned().collect::<Vec<_>>();
    // The order is mine when I changed it.
    let (first, second) = if common(&l, &b) != common(&b, &l) { (&l, &s) } else { (&s, &l) };
    let mut out = Vec::new();
    for id in first.iter().chain(second.iter().filter(|id| !first.contains(id))) {
        let (own, my, their) = (found(was, key, id), found(mine, key, id), found(theirs, key, id));
        match (own, my, their) {
            // One side let go of it. It stays only if the other changed it meanwhile.
            (Some(own), None, Some(other)) | (Some(own), Some(other), None) => {
                if !is_same(other, own) {
                    out.push(other.clone());
                }
            }
            _ => out.extend(merge(own, my, their)),
        }
    }
    out
}

/// None stands for something that isn't there.
fn merge(was: Option<&Json>, mine: Option<&Json>, theirs: Option<&Json>) -> Option<Json> {
    let same = |a: Option<&Json>, b: Option<&Json>| match (a, b) {
        (Some(a), Some(b)) => is_same(a, b),
        (None, None) => true,
        _ => false,
    };
    if same(mine, theirs) || same(theirs, was) {
        return mine.cloned();
    }
    if same(mine, was) {
        return theirs.cloned();
    }
    match (mine, theirs) {
        (Some(Json::Object(x)), Some(Json::Object(y))) => {
            let own = |of: &[(String, Json)], key: &str| of.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone());
            let was = if let Some(Json::Object(was)) = was { was.as_slice() } else { &[] };
            let keys = x.iter().chain(y.iter().filter(|(key, _)| !x.iter().any(|(k, _)| k == key))).map(|(key, _)| key);
            let one = |key: &String| {
                let merged = merge(own(was, key).as_ref(), own(x, key).as_ref(), own(y, key).as_ref())?;
                Some((key.clone(), merged))
            };
            Some(Json::Object(keys.filter_map(one).collect()))
        }
        (Some(Json::List(x)), Some(Json::List(y))) => {
            let was = was.map_or(&[][..], Json::list);
            if let Some(key) = identity([was, x, y]) {
                return Some(Json::List(merge_by_id(key, was, x, y)));
            }
            if x.len() == y.len() && was.len() == x.len() {
                let one = |k: usize| merge(Some(&was[k]), Some(&x[k]), Some(&y[k])).unwrap_or_default();
                return Some(Json::List((0..x.len()).map(one).collect()));
            }
            mine.cloned()
        }
        _ => mine.cloned(),
    }
}

/// `mine` and `theirs` brought together, both made from `was`. Where both changed the same thing, mine is kept.
pub fn merged(was: &Json, mine: &Json, theirs: &Json) -> Json {
    merge(Some(was), Some(mine), Some(theirs)).unwrap_or_default()
}

pub fn merged_text(was: &str, mine: &str, theirs: &str) -> Option<String> {
    let read = |text: &str| Json::parse(text).ok();
    Some(merged(&read(was)?, &read(mine)?, &read(theirs)?).to_string())
}
