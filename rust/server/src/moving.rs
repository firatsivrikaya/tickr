//! Hands what the browser's tickr remembers over to the app. Only a page at this server's address can read it, as the browser
//! keeps it by address, so the app opens this one there.

use std::sync::Mutex;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::lock;
use tickr_net::server::{Answer, Asked, HttpError};

const PAGE: &str = include_str!("moving.html");
/// A browser keeps five million letters for a site at most, which take up to three bytes and get quoted twice.
const MOST: usize = 32 << 20;

/// What a browser gave, until the app takes it.
#[derive(Default)]
pub struct Moving(Mutex<Option<Json>>);

pub fn page() -> Answer {
    let headers =
        vec![("Content-Type", "text/html; charset=utf-8".to_string()), ("Cache-Control", "no-store".to_string())];
    Answer::Whole { status: 200, headers, body: PAGE.as_bytes().into() }
}

/// Only what is tickr's, and only words.
fn read(given: &Json) -> Option<Json> {
    let Json::Object(all) = given.get("entries") else { return None };
    let is_ours = |(key, v): &&(String, Json)| key.starts_with("tickr") && v.text().is_some();
    Some(Json::Object(all.iter().filter(is_ours).cloned().collect()))
}

impl Moving {
    pub fn answer(&self, asked: &mut Asked) -> Result<Answer, HttpError> {
        if !crate::keys::is_local(asked) {
            return Err(HttpError::new(403, "Only from this computer"));
        }
        match asked.method.as_str() {
            "GET" => Ok(Answer::ok(&object! { "entries" => lock(&self.0).take() })),
            "POST" => {
                let given = read(&asked.json(MOST)?).ok_or_else(|| HttpError::new(400, "Expected entries"))?;
                *lock(&self.0) = Some(given);
                Ok(Answer::ok(&object! { "ok" => true }))
            }
            _ => Err(HttpError::new(405, "Method not allowed")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_words_of_ours_are_taken() {
        let given = Json::parse(r#"{"entries":{"tickr-chart":"{}","tickr:a":4,"other":"x"}}"#).expect("json");
        assert_eq!(read(&given).map(|v| v.to_string()), Some(r#"{"tickr-chart":"{}"}"#.to_string()));
        assert!(read(&Json::parse(r#"{"entries":[]}"#).expect("json")).is_none());
    }
}
