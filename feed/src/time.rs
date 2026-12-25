use crate::{Following, lock};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tickr_base::date::Time;

/// For tests: how far the clock runs ahead.
static AHEAD: LazyLock<Time> =
    LazyLock::new(|| std::env::var("TICKR_AHEAD").ok().and_then(|ms| ms.parse().ok()).unwrap_or(0));

pub fn now() -> Time {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as Time) + *AHEAD
}

type Job = Box<dyn FnOnce() + Send>;

#[derive(Default)]
struct Waiting {
    order: BinaryHeap<Reverse<(Instant, u64)>>,
    jobs: HashMap<u64, Job>,
    next: u64,
}

/// One thread that waits for everything there is to wait for.
static TIMERS: LazyLock<Arc<(Mutex<Waiting>, Condvar)>> = LazyLock::new(|| {
    let timers = Arc::new((Mutex::new(Waiting::default()), Condvar::new()));
    let own = timers.clone();
    std::thread::Builder::new().name("timers".into()).spawn(move || run(&own)).expect("no thread for the timers");
    timers
});

fn run(timers: &(Mutex<Waiting>, Condvar)) {
    let mut waiting = lock(&timers.0);
    loop {
        let now = Instant::now();
        let Some(Reverse((at, id))) = waiting.order.peek().copied() else {
            waiting = timers.1.wait(waiting).unwrap_or_else(std::sync::PoisonError::into_inner);
            continue;
        };
        if at > now {
            let woken = timers.1.wait_timeout(waiting, at - now);
            waiting = woken.unwrap_or_else(std::sync::PoisonError::into_inner).0;
            continue;
        }
        waiting.order.pop();
        if let Some(job) = waiting.jobs.remove(&id) {
            drop(waiting);
            // One job's fault mustn't stop every other.
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job));
            waiting = lock(&timers.0);
        }
    }
}

/// Does something quick after a while, unless what this gives is dropped before. Slow work belongs in `apart`.
pub fn after(wait: Duration, job: impl FnOnce() + Send + 'static) -> Following {
    let mut waiting = lock(&TIMERS.0);
    let id = waiting.next;
    waiting.next += 1;
    waiting.order.push(Reverse((Instant::now() + wait, id)));
    waiting.jobs.insert(id, Box::new(job));
    drop(waiting);
    TIMERS.1.notify_one();
    Following::until(move || {
        let job = lock(&TIMERS.0).jobs.remove(&id);
        drop(job);
    })
}

/// Does something slow at once and then again after every `wait`, one after the other, on a thread of its own.
pub fn every(wait: Duration, job: impl Fn() + Send + 'static) -> Following {
    let stop = Arc::new((Mutex::new(false), Condvar::new()));
    let stopped = stop.clone();
    apart(move || {
        loop {
            if *lock(&stopped.0) {
                return;
            }
            job();
            let until = Instant::now() + wait;
            let mut is_stopped = lock(&stopped.0);
            while !*is_stopped {
                let Some(left) = until.checked_duration_since(Instant::now()).filter(|l| !l.is_zero()) else {
                    break;
                };
                is_stopped = stopped.1.wait_timeout(is_stopped, left).unwrap_or_else(|e| e.into_inner()).0;
            }
        }
    });
    Following::until(move || {
        *lock(&stop.0) = true;
        stop.1.notify_all();
    })
}

/// Does something slow on a thread of its own.
pub fn apart(job: impl FnOnce() + Send + 'static) {
    // Without a thread the work is left undone, as when the network fails.
    if let Err(e) = std::thread::Builder::new().name("feed".into()).spawn(job) {
        eprintln!("[feed] no thread to work on: {e}");
    }
}
