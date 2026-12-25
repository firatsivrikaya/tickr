use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{Sender, channel};

type Job<S> = Box<dyn FnOnce(&mut S) + Send>;

/// Something with a thread of its own, which does what it is told one thing at a time.
pub struct Actor<S>(Sender<Job<S>>);

impl<S> Clone for Actor<S> {
    fn clone(&self) -> Actor<S> {
        Actor(self.0.clone())
    }
}

impl<S: 'static> Actor<S> {
    /// Makes it on its thread, given itself so that what it starts can report back.
    pub fn start(name: &str, make: impl FnOnce(Actor<S>) -> S + Send + 'static) -> Actor<S> {
        let (to, from) = channel::<Job<S>>();
        let actor = Actor(to);
        let own = actor.clone();
        let run = move || {
            let mut state = make(own);
            while let Ok(job) = from.recv() {
                // One thing that goes wrong mustn't stop every alert after it.
                let _ = catch_unwind(AssertUnwindSafe(|| job(&mut state)));
            }
        };
        std::thread::Builder::new().name(name.into()).spawn(run).expect("no thread to run on");
        actor
    }

    pub fn tell(&self, job: impl FnOnce(&mut S) + Send + 'static) {
        // It ends only with the program.
        let _ = self.0.send(Box::new(job));
    }

    /// Tells it and waits for what comes of it. None when that went wrong. It mustn't ask itself.
    pub fn ask<R: Send + 'static>(&self, job: impl FnOnce(&mut S) -> R + Send + 'static) -> Option<R> {
        let (to, from) = channel();
        self.tell(move |state| {
            let _ = to.send(job(state));
        });
        from.recv().ok()
    }
}
