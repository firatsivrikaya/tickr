//! Asking tickr's server.

use std::time::Duration;
use tickr_base::json::Json;
use tickr_feed::{FeedError, Trouble};
use tickr_net::client::{Request, Response};
use tickr_net::url::escape;

/// Where the server is.
#[derive(Clone, Debug)]
pub struct Server {
    base: String,
}

/// Long loads of history are cut off by the server itself, so this only ends what hangs.
const WAIT: Duration = Duration::from_secs(120);

pub fn query(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(key, value)| format!("{key}={}", escape(value))).collect::<Vec<String>>().join("&")
}

/// What an answer says, or why there is none.
pub fn read(response: Result<Response, FeedError>) -> Result<Json, FeedError> {
    let response = response?;
    let body = response.json().unwrap_or_default();
    if response.is_ok() {
        return Ok(body);
    }
    let kind = match response.status {
        400 | 404 | 422 => Trouble::NotFound,
        _ => Trouble::Unavailable,
    };
    let message =
        body.get("error").text().map_or_else(|| format!("Request failed ({})", response.status), str::to_string);
    Err(FeedError::new(kind, message).with_status(response.status))
}

impl Server {
    pub fn at(base: &str) -> Server {
        Server { base: base.trim_end_matches('/').to_string() }
    }

    pub fn address(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    pub fn get(&self, path: &str) -> Result<Response, FeedError> {
        Ok(Request::get(self.address(path)).within(WAIT).send()?)
    }

    pub fn json(&self, path: &str) -> Result<Json, FeedError> {
        read(self.get(path))
    }

    /// Asks for a change.
    pub fn send(&self, method: &'static str, path: &str, body: &Json) -> Result<Json, FeedError> {
        let request = Request { method, ..Request::post(self.address(path), body.to_string()) };
        read(request.with("Content-Type", "application/json").send().map_err(FeedError::from))
    }

    /// Whether tickr's server is there.
    pub fn is_up(&self) -> bool {
        let answer = Request::get(self.address("/api/health")).within(Duration::from_secs(2)).send();
        answer.is_ok_and(|r| r.is_ok() && r.json().is_some_and(|v| v.get("started").number().is_some()))
    }
}
