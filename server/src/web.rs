use std::sync::Mutex;
use std::sync::mpsc::Sender;
use tickr_base::json::Json;
use tickr_feed::{FeedError, Trouble, lock};
use tickr_net::client::Failed;
use tickr_net::server::{Answer, HttpError, Told};

/// What a request comes to.
pub type Reply = Result<Answer, HttpError>;

pub fn refuse<T>(status: u16, message: impl Into<String>) -> Result<T, HttpError> {
    Err(HttpError::new(status, message))
}

pub fn wrong_method<T>() -> Result<T, HttpError> {
    refuse(405, "Method not allowed")
}

pub fn ok(body: impl Into<Json>) -> Reply {
    Ok(Answer::ok(&body.into()))
}

/// What to say when a source elsewhere is at fault.
pub fn from_feed(e: FeedError) -> HttpError {
    HttpError::new(if e.kind == Trouble::NotFound { 404 } else { 502 }, e.message)
}

pub fn from_network(e: Failed) -> HttpError {
    HttpError::new(502, e.to_string())
}

/// What an actor gave, or a plain failure when it gave nothing.
pub fn answered<T>(answer: Option<T>) -> Result<T, HttpError> {
    answer.ok_or_else(|| HttpError::new(500, "Something went wrong"))
}

/// Everyone who wants to be told of something.
#[derive(Default)]
pub struct Board(Mutex<Vec<Sender<Told>>>);

impl Board {
    pub fn join(&self, to: Sender<Told>) {
        lock(&self.0).push(to);
    }

    /// Tells all who still listen.
    pub fn tell(&self, event: &'static str, data: &Json) {
        let mut all = lock(&self.0);
        if all.is_empty() {
            return;
        }
        let text: std::sync::Arc<str> = data.to_string().into();
        all.retain(|to| to.send((event, text.clone())).is_ok());
    }
}
