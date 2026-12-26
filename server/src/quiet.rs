//! Holds back what tells of alerts during quiet hours, and tells of them all at once after.

use crate::file::JsonFile;
use crate::notifiers::To;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::time::{every, now};
use tickr_feed::{Following, lock};
use tickr_shared::alerts::AlertEvent;
use tickr_shared::quiet::Quiet;

const MOST_MISSED: usize = 100;
const LISTED: usize = 15;
const LOOK: Duration = Duration::from_secs(20);

pub type Tell = Box<dyn Fn(&AlertEvent, To) + Send + Sync>;

#[derive(Default)]
struct Held {
    hours: Option<Quiet>,
    missed: Vec<AlertEvent>,
}

pub struct QuietGate {
    file: JsonFile,
    held: Mutex<Held>,
    tell: Tell,
}

/// Everything missed as one event.
fn digest(missed: &[AlertEvent]) -> Option<AlertEvent> {
    let last = missed.last()?;
    if missed.len() == 1 {
        return Some(last.clone());
    }
    let more = missed.len().saturating_sub(LISTED);
    let first = (more > 0).then(|| format!("{more} earlier"));
    let lines: Vec<String> = first.into_iter().chain(missed[more..].iter().map(|e| e.text.clone())).collect();
    Some(AlertEvent {
        alert: "quiet".to_string(),
        symbol: String::new(),
        text: format!("{} alerts during quiet hours", missed.len()),
        price: 0.0,
        time: last.time,
        message: Some(lines.join("\n")),
    })
}

impl QuietGate {
    pub fn new(data: &Path, tell: Tell) -> Arc<QuietGate> {
        let file = JsonFile::new(data, "quiet-hours.json");
        let saved = file.read().unwrap_or_default();
        let missed = saved.get("missed").list().iter().filter_map(AlertEvent::read).collect();
        let held = Held { hours: Quiet::read(saved.get("hours")), missed };
        Arc::new(QuietGate { file, held: Mutex::new(held), tell })
    }

    /// Looks now and then whether the quiet has ended.
    pub fn watch(self: &Arc<QuietGate>) -> Following {
        let own = Arc::downgrade(self);
        every(LOOK, move || {
            if let Some(own) = own.upgrade() {
                own.release(now());
            }
        })
    }

    fn save(&self, held: &Held) {
        let missed: Vec<Json> = held.missed.iter().map(AlertEvent::json).collect();
        let hours = held.hours.as_ref().map_or(Json::Null, Quiet::json);
        self.file.write(&object! { "hours" => hours, "missed" => missed });
    }

    pub fn hours(&self) -> Option<Quiet> {
        lock(&self.held).hours.clone()
    }

    pub fn set(&self, hours: Option<Quiet>) {
        let mut held = lock(&self.held);
        held.hours = hours;
        self.save(&held);
        drop(held);
        self.release(now());
    }

    fn release(&self, now: Time) {
        let mut held = lock(&self.held);
        if held.missed.is_empty() || held.hours.as_ref().is_some_and(|q| q.is_at(now)) {
            return;
        }
        let missed = std::mem::take(&mut held.missed);
        self.save(&held);
        drop(held);
        if let Some(event) = digest(&missed) {
            (self.tell)(&event, To::People);
        }
    }

    /// Tells of an event, or keeps it for later. Whether it was kept.
    pub fn pass(&self, event: &AlertEvent, now: Time) -> bool {
        let mut held = lock(&self.held);
        if !held.hours.as_ref().is_some_and(|q| q.is_at(now)) {
            drop(held);
            (self.tell)(event, To::Everyone);
            return false;
        }
        held.missed.push(event.clone());
        let extra = held.missed.len().saturating_sub(MOST_MISSED);
        held.missed.drain(..extra);
        self.save(&held);
        drop(held);
        (self.tell)(event, To::Programs);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tickr_base::date::HOUR;

    fn event(text: &str) -> AlertEvent {
        let symbol = "NASDAQ:AAPL".to_string();
        AlertEvent { alert: text.to_string(), symbol, text: text.to_string(), price: 1.0, time: 1, message: None }
    }

    #[test]
    fn holds_alerts_and_sends_one_summary_after() {
        let data = std::env::temp_dir().join(format!("tickr-quiet-{}", std::process::id()));
        std::fs::create_dir_all(&data).expect("a folder");
        let told = Arc::new(Mutex::new(Vec::new()));
        let heard = told.clone();
        let tell = move |e: &AlertEvent, to: To| lock(&heard).push((e.text.clone(), to));
        let gate = QuietGate::new(&data, Box::new(tell));
        let night = Quiet { from: "22:00".into(), to: "07:00".into(), zone: "UTC".into() };
        lock(&gate.held).hours = Some(night);
        assert!(!gate.pass(&event("a"), 12 * HOUR));
        assert!(gate.pass(&event("b"), 23 * HOUR) && gate.pass(&event("c"), 25 * HOUR));
        gate.release(30 * HOUR);
        assert_eq!(lock(&told).len(), 3);
        gate.release(31 * HOUR);
        gate.release(32 * HOUR);
        let own = |text: &str, to: To| (text.to_string(), to);
        let wanted = [
            own("a", To::Everyone),
            own("b", To::Programs),
            own("c", To::Programs),
            own("2 alerts during quiet hours", To::People),
        ];
        assert_eq!(*lock(&told), wanted);
        crate::file::flush();
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn counts_the_ones_it_does_not_list() {
        let all: Vec<AlertEvent> = (0..20).map(|k| event(&format!("e{k}"))).collect();
        let words = digest(&all).and_then(|e| e.message).unwrap_or_default();
        let lines: Vec<&str> = words.lines().collect();
        assert_eq!((lines.len(), lines[0], lines[15]), (16, "5 earlier", "e19"));
    }
}
