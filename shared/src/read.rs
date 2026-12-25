//! Reading fields of saved and sent JSON. Each gives None for a value of the wrong kind; a field that isn't there is told
//! apart from one that is wrong.

use tickr_base::json::Json;

pub fn number(v: &Json) -> Option<f64> {
    v.number().filter(|n| n.is_finite())
}

pub fn text(v: &Json) -> Option<String> {
    v.text().map(str::to_string)
}

/// How long a text is as JavaScript counts it, which is what limits were written for.
pub fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

pub fn short_text(v: &Json, longest: usize) -> Option<String> {
    text(v).filter(|t| length(t) <= longest)
}

/// A field that may be left out: `Some(None)` when it is, None when it is there and wrong.
pub fn optional<T>(object: &Json, key: &str, read: impl Fn(&Json) -> Option<T>) -> Option<Option<T>> {
    if object.has(key) { read(object.get(key)).map(Some) } else { Some(None) }
}

pub fn list<T>(v: &Json, read: impl Fn(&Json) -> Option<T>) -> Option<Vec<T>> {
    matches!(v, Json::List(_)).then(|| v.list().iter().map(read).collect())?
}

/// An exchange and a ticker, such as `NASDAQ:AAPL`.
pub fn is_symbol_id(id: &str) -> bool {
    let plain = |b: u8| b.is_ascii_uppercase() || b.is_ascii_digit();
    id.split_once(':').is_some_and(|(exchange, ticker)| {
        (1..=12).contains(&exchange.len())
            && exchange.bytes().all(plain)
            && (1..=20).contains(&ticker.len())
            && plain(ticker.as_bytes()[0])
            && ticker.bytes().all(|b| plain(b) || b".-".contains(&b))
    })
}

/// Leaves out the fields that have no value.
pub fn object(fields: Vec<(&str, Option<Json>)>) -> Json {
    Json::Object(fields.into_iter().filter_map(|(k, v)| Some((k.to_string(), v?))).collect())
}
