//! What a person does, and what comes from elsewhere, as things to do to the app.

use crate::app::App;
use std::rc::Rc;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use tickr_feed::lock;
use tickr_feed::time::apart;

/// What a button or a field does.
#[derive(Clone)]
pub struct Act(Rc<dyn Fn(&mut App)>);

impl Act {
    pub fn on(&self, app: &mut App) {
        (self.0)(app);
    }
}

pub fn act(job: impl Fn(&mut App) + 'static) -> Act {
    Act(Rc::new(job))
}

/// What another thread has for the app.
pub type Job = Box<dyn FnOnce(&mut App) + Send>;

/// Takes jobs from other threads to the app's own, and wakes it.
#[derive(Clone)]
pub struct Mail {
    jobs: Sender<Job>,
    wake: Arc<dyn Fn() + Send + Sync>,
}

impl Mail {
    pub fn new(jobs: Sender<Job>, wake: Arc<dyn Fn() + Send + Sync>) -> Mail {
        Mail { jobs, wake }
    }

    pub fn post(&self, job: impl FnOnce(&mut App) + Send + 'static) {
        // Nobody takes them any more once the app closes.
        let _ = self.jobs.send(Box::new(job));
        (self.wake)();
    }

    pub fn wake(&self) -> Arc<dyn Fn() + Send + Sync> {
        self.wake.clone()
    }

    /// Finds something out on another thread, then goes on with it here.
    pub fn ask<T: Send + 'static>(
        &self,
        find: impl FnOnce() -> T + Send + 'static,
        then: impl FnOnce(&mut App, T) + Send + 'static,
    ) {
        let mail = self.clone();
        apart(move || {
            let found = find();
            mail.post(move |app| then(app, found));
        });
    }

    /// Takes what comes too often to look at each, and hands over what gathered since the last time.
    pub fn gather<T: Send + 'static>(
        &self,
        then: impl Fn(&mut App, Vec<T>) + Send + Sync + 'static,
    ) -> impl Fn(T) + Send + Sync + 'static {
        let waiting: Arc<Mutex<Vec<T>>> = Arc::default();
        let then = Arc::new(then);
        let mail = self.clone();
        move |one| {
            let mut own = lock(&waiting);
            own.push(one);
            if own.len() == 1 {
                let (waiting, then) = (waiting.clone(), then.clone());
                mail.post(move |app| {
                    let all = std::mem::take(&mut *lock(&waiting));
                    then(app, all);
                });
            }
        }
    }
}
