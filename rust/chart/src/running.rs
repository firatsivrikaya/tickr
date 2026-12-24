//! The indicators on a chart: which there are, in which panes, and running them without keeping the chart waiting.

use crate::paint::reaches_price;
use crate::scales::PriceScale;
use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, TryRecvError, channel};
use std::time::{Duration, Instant};
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_study::def::{Def, Params, PriceScale as Beside, Setup};
use tickr_study::instance::{Defs, Instance, Source, reads, source_order};
use tickr_study::runner::{Feed, Runner};
use tickr_study::timeframe::{is_supported, on_timeframe};

/// How long all runs together may keep the chart waiting before they go on by themselves.
const PATIENCE: Duration = Duration::from_millis(10);
/// An indicator that takes longer than this for a tick gets one only now and then.
const SLOW_TIP: Duration = Duration::from_millis(8);
const SLOW_TIP_EVERY: Duration = Duration::from_secs(1);
/// Scripts call themselves deeper than a thread has room for by default.
const STACK: usize = 64 << 20;

/// A line of another indicator that this one reads.
#[derive(Clone, Copy, Debug)]
struct Read {
    /// Which of the instance's sources it is, and which of the indicator's inputs that is read by.
    source: usize,
    input: usize,
    study: usize,
    line: usize,
}

/// A whole run that takes the place of what is shown once it is done.
enum Run {
    Asked,
    Away(Receiver<Runner>),
}

pub struct Active {
    /// What it was made of. One made of the same goes on as it is.
    key: String,
    pub own: Instance,
    pub runner: Runner,
    setup: Setup,
    run: Option<Run>,
    /// Counts its whole runs, for those that read its lines.
    version: u64,
    reads: Vec<Read>,
    read_versions: Vec<u64>,
    /// A scale of its own over the price's.
    pub scale: Option<PriceScale>,
    pub suffix: String,
    tip_cost: Duration,
    tipped_at: Option<Instant>,
    waiting_tip: bool,
    reached: RefCell<Vec<Option<Reached>>>,
}

/// The bar a line meets the price at, and what that was found in.
#[derive(Clone, Copy)]
struct Reached {
    version: u64,
    first: Time,
    count: usize,
    at: Option<usize>,
}

impl Active {
    /// The bar from which a line counts for the price's scale. None when it never comes near the price.
    pub(crate) fn reached(&self, line: usize, bars: &[Bar]) -> Option<usize> {
        let first = bars.first()?.time;
        let s = &self.runner.showing.series[line];
        let mut known = self.reached.borrow_mut();
        known.resize(self.runner.showing.series.len(), None);
        let is_same =
            |r: &Reached| r.version == self.version && r.first == first && (r.at.is_some() || r.count == bars.len());
        if let Some(own) = known[line].filter(is_same) {
            return own.at;
        }
        let at = reaches_price(&s.values, s.line.offset, bars);
        if s.values.iter().any(|v| v.is_finite()) {
            known[line] = Some(Reached { version: self.version, first, count: bars.len(), at });
        }
        at
    }

    pub fn label(&self) -> String {
        self.runner.def().title(self.runner.params(), self.runner.texts()) + &self.suffix
    }

    pub fn full_name(&self) -> String {
        self.runner.def().full_name(self.runner.params(), self.runner.texts()) + &self.suffix
    }

    fn fresh(&self) -> Runner {
        let (params, texts) = (self.runner.params().clone(), self.runner.texts().clone());
        Runner::new(self.runner.def().clone(), params, self.setup.clone(), texts)
    }

    fn tip(&mut self, c: &Bar) {
        let start = Instant::now();
        self.runner.tip(c);
        let end = Instant::now();
        (self.tipped_at, self.tip_cost, self.waiting_tip) = (Some(end), end - start, false);
    }
}

/// A pane under the price's: whose it is, and those drawn in it, first of all its own.
#[derive(Clone, Debug)]
pub struct Sub {
    pub members: Vec<usize>,
    pub scale: PriceScale,
}

/// Every indicator on a chart, each after those whose lines it reads.
pub struct Studies {
    pub all: Vec<Active>,
    pub overlays: Vec<usize>,
    pub subs: Vec<Sub>,
    defs: Arc<dyn Defs>,
    /// Told when a run that went on by itself is done.
    wake: Arc<dyn Fn() + Send + Sync>,
}

fn text_hash(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

/// The indicator with its lines' colours turned.
fn turned(def: Def, degrees: f64) -> Def {
    if degrees == 0.0 {
        return def;
    }
    let lines = def.lines.clone();
    let all = move |p: &Params| {
        let mut lines = lines(p);
        lines.iter_mut().for_each(|l| l.color = l.color.turned(degrees));
        lines
    };
    def.lines_by(all)
}

impl Studies {
    pub fn new(defs: Arc<dyn Defs>, wake: Arc<dyn Fn() + Send + Sync>) -> Studies {
        Studies { all: Vec::new(), overlays: Vec::new(), subs: Vec::new(), defs, wake }
    }

    pub fn clear(&mut self) {
        (self.all, self.overlays, self.subs) = Default::default();
    }

    /// Every one in the order they are listed: over the price first, then pane by pane.
    pub fn listed(&self) -> impl DoubleEndedIterator<Item = &Active> {
        let subs = self.subs.iter().flat_map(|s| &s.members);
        self.overlays.iter().chain(subs).map(|k| &self.all[*k]).collect::<Vec<_>>().into_iter()
    }

    pub fn members<'a>(&'a self, sub: &'a Sub) -> impl DoubleEndedIterator<Item = &'a Active> {
        sub.members.iter().map(|k| &self.all[*k])
    }

    pub fn owner(&self, sub: usize) -> &Active {
        &self.all[self.subs[sub].members[0]]
    }

    /// Whether everything in a pane is hidden.
    pub fn is_folded(&self, sub: &Sub) -> bool {
        self.members(sub).all(|a| a.own.hidden)
    }

    pub fn is_pending(&self) -> bool {
        self.all.iter().any(|a| a.run.is_some())
    }

    /// Has these on the chart, keeping those that are there already.
    pub fn set(&mut self, wanted: &[Instance], setup: &Setup, bars: &[Bar]) {
        let mut before: Vec<Option<Active>> = std::mem::take(&mut self.all).into_iter().map(Some).collect();
        let scales: Vec<(usize, PriceScale)> = self.subs.iter().map(|s| (s.members[0], s.scale)).collect();
        let scales: HashMap<String, PriceScale> =
            scales.into_iter().filter_map(|(k, scale)| Some((before[k].as_ref()?.key.clone(), scale))).collect();
        (self.overlays, self.subs) = Default::default();
        // Which study's pane each is in. None for those over the price.
        let mut homes: Vec<Option<usize>> = Vec::new();
        for k in source_order(wanted) {
            let own = &wanted[k];
            let found = |uid: &str| self.all.iter().position(|a| a.own.uid == uid);
            let Some(def) = self.defs.find(&own.id) else {
                continue;
            };
            let sources: Option<Vec<usize>> = own.sources.iter().map(|s| found(&s.uid)).collect();
            let Some(sources) = sources else {
                continue;
            };
            let longer = own.timeframe.filter(|t| is_supported(&def) && t.ms() > setup.interval_ms);
            let def = longer.map_or_else(|| def.clone(), |t| on_timeframe(&def, t));
            let params = def.params(&own.params);
            let script = def.source.as_deref().map_or(0, text_hash);
            let read = |(s, k): (&Source, &usize)| (s.input.clone(), &self.all[*k].key, s.line);
            let read: Vec<(String, &String, usize)> = own.sources.iter().zip(&sources).map(read).collect();
            let key =
                format!("{}|{}|{script}|{longer:?}|{params:?}|{:?}|{}|{read:?}", own.uid, own.id, own.texts, own.hue);
            let same = before.iter_mut().find(|a| a.as_ref().is_some_and(|a| a.key == key)).and_then(Option::take);
            let is_overlay = def.overlay;
            let has_own_scale = def.price_scale != Beside::Right;
            let mut active = same.unwrap_or_else(|| {
                let inputs: Vec<&str> = def.inputs.iter().filter(|i| i.source).map(|i| i.key.as_str()).collect();
                let input = |name: &str| inputs.iter().position(|i| *i == name);
                let read = |(source, s): (usize, &Source)| {
                    Some(Read { source, input: input(&s.input)?, study: sources[source], line: s.line })
                };
                let reads: Vec<Read> = own.sources.iter().enumerate().filter_map(read).collect();
                let mut runner = Runner::new(turned(def, own.hue), params, setup.clone(), own.texts.clone());
                runner.hold(0);
                Active {
                    key,
                    own: own.clone(),
                    runner,
                    setup: setup.clone(),
                    run: Some(Run::Asked),
                    version: 0,
                    read_versions: vec![0; reads.len()],
                    reads,
                    scale: None,
                    suffix: String::new(),
                    tip_cost: Duration::ZERO,
                    tipped_at: None,
                    waiting_tip: false,
                    reached: RefCell::default(),
                }
            });
            // Those it reads may stand elsewhere now.
            active.reads.iter_mut().for_each(|r| r.study = sources[r.source]);
            active.own = own.clone();
            active.suffix = reads(&*self.defs, wanted, own);
            let home = sources.iter().find_map(|k| homes[*k]).filter(|_| is_overlay);
            homes.push(if is_overlay { home } else { Some(self.all.len()) });
            if is_overlay && home.is_none() && has_own_scale {
                active.scale.get_or_insert_with(|| PriceScale::new(0.08, 0.08));
            }
            self.all.push(active);
        }
        let at = |uid: &str| self.all.iter().position(|a| a.own.uid == uid);
        let listed: Vec<usize> = wanted.iter().filter_map(|i| at(&i.uid)).collect();
        self.overlays = listed.iter().copied().filter(|k| homes[*k].is_none()).collect();
        for k in listed.iter().copied().filter(|k| homes[*k] == Some(*k)) {
            let guests = listed.iter().copied().filter(|g| *g != k && homes[*g] == Some(k));
            let scale = scales.get(&self.all[k].key).copied().unwrap_or_else(|| PriceScale::new(0.12, 0.08));
            self.subs.push(Sub { members: std::iter::once(k).chain(guests).collect(), scale });
        }
        self.compute(bars, Some(Instant::now() + PATIENCE));
    }

    /// Starts over those that `is_wanted` picks, `older` bars having come in front.
    pub fn begin(&mut self, bars: &[Bar], older: usize, is_wanted: impl Fn(&Active) -> bool) {
        for a in self.all.iter_mut().filter(|a| is_wanted(a)) {
            a.runner.hold(older);
            a.run = Some(Run::Asked);
            a.waiting_tip = false;
        }
        self.compute(bars, Some(Instant::now() + PATIENCE));
    }

    /// Runs what has to. What isn't done by `until` goes on by itself, unless there is no such time.
    fn compute(&mut self, bars: &[Bar], until: Option<Instant>) -> bool {
        let mut shared: Option<Arc<Vec<Bar>>> = None;
        let mut is_done = false;
        for k in 0..self.all.len() {
            if self.all[k].reads.iter().any(|r| self.all[r.study].run.is_some()) {
                continue;
            }
            let versions: Vec<u64> = self.all[k].reads.iter().map(|r| self.all[r.study].version).collect();
            if versions != self.all[k].read_versions {
                self.all[k].runner.hold(0);
                self.all[k].run = Some(Run::Asked);
            }
            if !matches!(self.all[k].run, Some(Run::Asked)) {
                continue;
            }
            let mut runner = self.all[k].fresh();
            runner.feeds = self.feeds(k);
            self.all[k].read_versions = versions;
            runner.begin(bars, 0);
            if runner.advance(bars, until) {
                self.all[k].finish(runner);
                is_done = true;
                continue;
            }
            let bars = shared.get_or_insert_with(|| Arc::new(bars.to_vec())).clone();
            let (send, receive) = channel();
            let wake = self.wake.clone();
            let run = move || {
                runner.advance(&bars, None);
                // It may have been started over since, and then nobody waits for this.
                if send.send(runner).is_ok() {
                    wake();
                }
            };
            let started = std::thread::Builder::new().name("study".to_string()).stack_size(STACK).spawn(run);
            self.all[k].run = started.ok().map(|_| Run::Away(receive));
        }
        is_done
    }

    /// Takes in runs that are done and ticks that were put off. True when there is something new to show.
    pub fn poll(&mut self, bars: &[Bar]) -> bool {
        let mut is_new = false;
        for k in 0..self.all.len() {
            let a = &mut self.all[k];
            let Some(Run::Away(done)) = &a.run else {
                continue;
            };
            match done.try_recv() {
                Ok(runner) => {
                    a.finish(runner);
                    self.all[k].runner.feeds = self.feeds(k);
                    self.all[k].runner.follow(bars);
                    self.follow(bars, vec![k]);
                    is_new = true;
                }
                // It broke down, and would again.
                Err(TryRecvError::Disconnected) => a.run = None,
                Err(TryRecvError::Empty) => {}
            }
        }
        if is_new {
            self.compute(bars, Some(Instant::now() + PATIENCE));
        }
        if let Some(last) = bars.last() {
            let is_due = |a: &Active| a.waiting_tip && a.tipped_at.is_none_or(|t| t.elapsed() >= SLOW_TIP_EVERY);
            let due: Vec<usize> = (0..self.all.len()).filter(|k| is_due(&self.all[*k])).collect();
            due.iter().for_each(|k| self.all[*k].tip(last));
            is_new |= !due.is_empty();
            self.follow(bars, due);
        }
        is_new
    }

    /// When a tick that was put off is due.
    pub fn next_tip(&self) -> Option<Instant> {
        self.all.iter().filter(|a| a.waiting_tip).filter_map(|a| a.tipped_at).map(|t| t + SLOW_TIP_EVERY).min()
    }

    /// Waits until everything is worked out.
    pub fn finish(&mut self, bars: &[Bar]) {
        while self.is_pending() {
            self.compute(bars, None);
            self.poll(bars);
            std::thread::yield_now();
        }
    }

    fn feeds(&self, k: usize) -> Vec<Option<Feed>> {
        let count = self.all[k].reads.iter().map(|r| r.input + 1).max().unwrap_or(0);
        let mut feeds = vec![None; count];
        for r in &self.all[k].reads {
            let from = &self.all[r.study].runner;
            let values = from.showing.series.get(r.line).map(|s| s.values.clone()).unwrap_or_default();
            feeds[r.input] = Some(Feed { values: Arc::new(values), settled: from.settled().unwrap_or(0) });
        }
        feeds
    }

    /// The bar before the last has closed as `closed`.
    pub fn commit(&mut self, closed: &Bar) {
        for a in self.all.iter_mut().filter(|a| a.reads.is_empty()) {
            a.waiting_tip = false;
            a.runner.commit(closed);
        }
    }

    /// The last bar is as it is now.
    pub fn tip(&mut self, bars: &[Bar]) {
        let Some(last) = bars.last() else {
            return;
        };
        let mut moved = Vec::new();
        for (k, a) in self.all.iter_mut().enumerate().filter(|(_, a)| a.reads.is_empty()) {
            if a.tip_cost > SLOW_TIP && a.tipped_at.is_some_and(|t| t.elapsed() < SLOW_TIP_EVERY) {
                a.waiting_tip = true;
                continue;
            }
            a.tip(last);
            moved.push(k);
        }
        self.follow(bars, moved);
    }

    /// Has those that read lines that moved go along.
    fn follow(&mut self, bars: &[Bar], mut moved: Vec<usize>) {
        for k in 0..self.all.len() {
            if self.all[k].run.is_none() && self.all[k].reads.iter().any(|r| moved.contains(&r.study)) {
                self.all[k].runner.feeds = self.feeds(k);
                self.all[k].runner.follow(bars);
                moved.push(k);
            }
        }
    }
}

impl Active {
    fn finish(&mut self, runner: Runner) {
        self.runner = runner;
        self.run = None;
        self.version += 1;
    }
}
