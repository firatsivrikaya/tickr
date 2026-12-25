//! A stock's bars, kept so that only what is newer has to be asked for.

use crate::file::JsonFile;
use crate::wire::{bars_json, read_bars};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Mutex;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::{lock, together};
use tickr_net::server::HttpError;
use tickr_net::url::escape;

/// Late and corrected trades can still change a bar for a day or so after it.
const SETTLES_AFTER: Time = 2 * DAY;
const OVERLAP: Time = 5 * DAY;
/// Bars this old never change, so a copy a day behind costs the next start nothing.
const SAVE_EVERY: Time = DAY;
const MOST_FILES: usize = 600;

pub type Fetched = Result<Vec<Bar>, HttpError>;

/// Joins parts given oldest first, leaving out what the ones before already hold.
fn joined(parts: impl IntoIterator<Item = Vec<Bar>>) -> Vec<Bar> {
    let mut out: Vec<Bar> = Vec::new();
    for bar in parts.into_iter().flatten() {
        if out.last().is_none_or(|last| bar.time > last.time) {
            out.push(bar);
        }
    }
    out
}

/// Asks for parts of a stretch side by side, as Alpaca ends a page after a while however few bars it holds.
pub fn in_windows(start: Time, end: Time, span: Time, fetch: impl Fn(Time, Time) -> Fetched + Sync) -> Fetched {
    let count = (end - start).max(0).unsigned_abs().div_ceil(span as u64) as i64;
    let fetch = &fetch;
    let window = |k: i64| move || fetch(start.max(end - (count - k) * span), end - (count - k - 1) * span);
    let parts = together((0..count).map(window).collect());
    Ok(joined(parts.into_iter().collect::<Result<Vec<Vec<Bar>>, HttpError>>()?))
}

/// Whether two copies agree on what they share. A split since changes every older price.
fn is_same_scale(held: &[Bar], fresh: &[Bar]) -> bool {
    let mut shared = 0;
    for b in held.iter().rev() {
        if let Ok(k) = fresh.binary_search_by_key(&b.time, |f| f.time) {
            if (b.close / fresh[k].close - 1.0).abs() >= 1e-5 {
                return false;
            }
            shared += 1;
        } else if fresh.first().is_none_or(|f| b.time < f.time) {
            break;
        }
    }
    held.is_empty() || shared > 0
}

#[derive(Clone)]
struct Held {
    key: String,
    from: Time,
    to: Time,
    bars: Vec<Bar>,
    saved_to: Option<Time>,
}

impl Held {
    fn read(key: &str, v: &Json) -> Option<Held> {
        let at = |key| v.get(key).number().map(|n| n as Time);
        let (from, to, bars) = (at("from")?, at("to")?, read_bars(v.get("bars"))?);
        Some(Held { key: key.to_string(), from, to, bars, saved_to: Some(to) })
    }

    fn json(&self) -> Json {
        object! { "from" => self.from, "to" => self.to, "bars" => bars_json(&self.bars) }
    }
}

pub struct HeldBars {
    /// The one used longest ago comes first.
    held: Mutex<Vec<Held>>,
    size: usize,
    folder: Option<PathBuf>,
    pruned: std::sync::Once,
}

impl HeldBars {
    pub fn new(size: usize, folder: Option<PathBuf>) -> HeldBars {
        HeldBars { held: Mutex::default(), size, folder, pruned: std::sync::Once::new() }
    }

    fn file(&self, key: &str) -> Option<JsonFile> {
        Some(JsonFile::new(self.folder.as_ref()?, &format!("{}.json", escape(key))))
    }

    fn find(&self, key: &str) -> Option<Held> {
        let held = lock(&self.held).iter().find(|h| h.key == key).cloned();
        held.or_else(|| Held::read(key, &self.file(key)?.read()?))
    }

    /// The bars from `start` to `end`, asking only for those that aren't held.
    pub fn range(
        &self,
        key: &str,
        (start, end): (Time, Time),
        span: Time,
        fetch: impl Fn(Time, Time) -> Fetched + Sync,
    ) -> Fetched {
        let mut saved_to = None;
        if let Some(held) = self.find(key).filter(|h| h.to > start && h.to <= end) {
            let windows = [(start, held.from), (held.to - OVERLAP, end)];
            let fetch = &fetch;
            let mut parts = together(windows.map(|(from, to)| move || in_windows(from, to, span, fetch)).into());
            let newer = parts.pop().unwrap_or(Ok(Vec::new()))?;
            let older = parts.pop().unwrap_or(Ok(Vec::new()))?;
            if is_same_scale(&held.bars, &newer) {
                saved_to = held.saved_to;
                let mut bars = joined([older, held.bars, newer]);
                self.keep(key, start.min(held.from), end, &bars, saved_to);
                bars.retain(|b| b.time >= start);
                return Ok(bars);
            }
        }
        let bars = in_windows(start, end, span, fetch)?;
        self.keep(key, start, end, &bars, saved_to);
        Ok(bars)
    }

    fn keep(&self, key: &str, from: Time, end: Time, bars: &[Bar], saved_to: Option<Time>) {
        let to = end - SETTLES_AFTER;
        let bars: Vec<Bar> = bars.iter().take_while(|b| b.time < to).copied().collect();
        let mut held = Held { key: key.to_string(), from, to, bars, saved_to };
        let is_due = !held.bars.is_empty() && saved_to.is_none_or(|saved| to - saved >= SAVE_EVERY);
        if let Some(file) = self.file(key).filter(|_| is_due) {
            self.pruned.call_once(|| self.prune());
            held.saved_to = Some(to);
            file.write(&held.json());
        }
        let mut all = lock(&self.held);
        all.retain(|h| h.key != key);
        all.push(held);
        let extra = all.len().saturating_sub(self.size);
        all.drain(..extra);
    }

    /// Leaves the files used last. It is only a cache, so what can't be read or removed is left be.
    fn prune(&self) {
        let Some(files) = self.folder.as_ref().and_then(|f| std::fs::read_dir(f).ok()) else {
            return;
        };
        let changed = |f: std::fs::DirEntry| Some((f.metadata().ok()?.modified().ok()?, f.path()));
        let mut files: Vec<_> = files.flatten().filter_map(changed).collect();
        files.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        for (_, path) in files.iter().skip(MOST_FILES) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Each of them once, in the order they first came.
pub fn unique(all: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    all.into_iter().filter(|s| seen.insert(s.clone())).collect()
}
