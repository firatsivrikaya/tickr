use crate::lock;
use crate::time::now;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tickr_base::date::Time;

/// An answer that is on its way.
pub struct Slot<T>(Arc<(Mutex<Option<T>>, Condvar)>);

impl<T> Clone for Slot<T> {
    fn clone(&self) -> Slot<T> {
        Slot(self.0.clone())
    }
}

impl<T> Default for Slot<T> {
    fn default() -> Slot<T> {
        Slot(Arc::new((Mutex::new(None), Condvar::new())))
    }
}

impl<T: Clone> Slot<T> {
    pub fn put(&self, value: T) {
        *lock(&self.0.0) = Some(value);
        self.0.1.notify_all();
    }

    pub fn peek(&self) -> Option<T> {
        lock(&self.0.0).clone()
    }

    pub fn wait(&self) -> T {
        let mut held = lock(&self.0.0);
        loop {
            if let Some(value) = &*held {
                return value.clone();
            }
            held = self.0.1.wait(held).unwrap_or_else(PoisonError::into_inner);
        }
    }

    /// None when it doesn't come in time.
    pub fn wait_for(&self, wait: Duration) -> Option<T> {
        let until = Instant::now() + wait;
        let mut held = lock(&self.0.0);
        while held.is_none() {
            let left = until.checked_duration_since(Instant::now()).filter(|l| !l.is_zero())?;
            held = self.0.1.wait_timeout(held, left).unwrap_or_else(PoisonError::into_inner).0;
        }
        held.clone()
    }
}

/// None once whoever was to fill the slot gave up on it.
type Loading<T, E> = Slot<Option<Result<T, E>>>;

struct Entry<T, E> {
    key: String,
    until: Time,
    slot: Loading<T, E>,
}

/// Answers kept for a while. Those who ask for one on its way wait for it together. One that failed isn't kept.
pub struct Cache<T, E> {
    size: usize,
    /// The one kept longest comes first.
    entries: Mutex<Vec<Entry<T, E>>>,
}

/// Lets those who wait go on when the loading falls over.
struct Promise<'a, T: Clone, E: Clone> {
    cache: &'a Cache<T, E>,
    slot: Loading<T, E>,
}

impl<T: Clone, E: Clone> Drop for Promise<'_, T, E> {
    fn drop(&mut self) {
        if self.slot.peek().is_none() {
            self.cache.remove(&self.slot);
            self.slot.put(None);
        }
    }
}

impl<T: Clone, E: Clone> Cache<T, E> {
    pub const fn new(size: usize) -> Cache<T, E> {
        Cache { size, entries: Mutex::new(Vec::new()) }
    }

    fn find(&self, key: &str) -> Option<Loading<T, E>> {
        let now = now();
        lock(&self.entries).iter().find(|e| e.key == key && e.until > now).map(|e| e.slot.clone())
    }

    /// The answer that is kept or on its way, waiting for it if need be.
    pub fn held(&self, key: &str) -> Option<Result<T, E>> {
        self.find(key)?.wait()
    }

    pub fn has(&self, key: &str) -> bool {
        self.find(key).is_some()
    }

    pub fn forget(&self, key: &str) {
        lock(&self.entries).retain(|e| e.key != key);
    }

    pub fn get(&self, key: &str, keep: Time, load: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
        let slot = Loading::default();
        loop {
            let mut entries = lock(&self.entries);
            let now = now();
            let Some(there) = entries.iter().find(|e| e.key == key && e.until > now).map(|e| e.slot.clone()) else {
                entries.retain(|e| e.key != key);
                entries.push(Entry { key: key.to_string(), until: now + keep, slot: slot.clone() });
                let extra = entries.len().saturating_sub(self.size);
                entries.drain(..extra);
                break;
            };
            drop(entries);
            if let Some(answer) = there.wait() {
                return answer;
            }
        }
        let promise = Promise { cache: self, slot };
        let answer = load();
        if answer.is_err() {
            self.remove(&promise.slot);
        }
        promise.slot.put(Some(answer.clone()));
        answer
    }

    fn remove(&self, slot: &Loading<T, E>) {
        lock(&self.entries).retain(|e| !Arc::ptr_eq(&e.slot.0, &slot.0));
    }
}
