//! Runs an indicator over a chart's bars and keeps what it shows at each.

use crate::color::Color;
use crate::def::{Def, Drawings, Fill, Line, Mark, Params, Ray, Setup, Shown, Stopped, Study, Texts, study};
use crate::report::Report;
use std::sync::Arc;
use std::time::Instant;
use tickr_base::bar::Bar;

#[derive(Clone, Debug)]
pub struct Series {
    pub line: Line,
    pub values: Vec<f64>,
    /// Empty when it has just the one colour.
    pub colors: Vec<Option<Color>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Placed {
    pub index: usize,
    pub mark: Mark,
}

/// Everything an indicator shows on a chart.
#[derive(Clone, Debug, Default)]
pub struct Showing {
    pub series: Vec<Series>,
    pub marks: Vec<Placed>,
    /// Marks of the forming bar.
    pub tip_marks: Vec<Placed>,
    pub rays: Vec<Ray>,
    pub drawings: Option<Arc<Drawings>>,
    pub report: Option<Arc<Report>>,
}

impl Showing {
    fn new(lines: Vec<Line>, count: usize) -> Showing {
        let series = lines.into_iter().map(|line| Series { line, values: vec![f64::NAN; count], colors: Vec::new() });
        Showing { series: series.collect(), ..Showing::default() }
    }

    /// Makes place for older bars in front, so that the last run stands where it should until the next is done.
    fn move_along(&mut self, bars: usize) {
        for s in &mut self.series {
            s.values.splice(0..0, std::iter::repeat_n(f64::NAN, bars));
            if !s.colors.is_empty() {
                s.colors.splice(0..0, std::iter::repeat_n(None, bars));
            }
        }
        self.marks.iter_mut().chain(&mut self.tip_marks).for_each(|m| m.index += bars);
        self.rays.iter_mut().for_each(|r| r.index += bars);
    }

    fn write(&mut self, i: usize, shown: &Shown) {
        for (k, s) in self.series.iter_mut().enumerate() {
            let value = shown.values.get(k).copied().unwrap_or(f64::NAN);
            set(&mut s.values, i, value, f64::NAN);
            let color = shown.colors.get(k).copied().flatten();
            if color.is_some() || !s.colors.is_empty() {
                set(&mut s.colors, i, color, None);
            }
        }
    }
}

fn set<T: Clone>(all: &mut Vec<T>, i: usize, value: T, other: T) {
    if all.len() <= i {
        all.resize(i + 1, other);
    }
    all[i] = value;
}

fn placed(i: usize, shown: &mut Shown) -> impl Iterator<Item = Placed> + '_ {
    shown.marks.drain(..).map(move |mark| Placed { index: i.saturating_sub(mark.back), mark })
}

/// Another indicator's line, for one input to read instead of the chart's price.
#[derive(Clone, Debug)]
pub struct Feed {
    pub values: Arc<Vec<f64>>,
    /// How many of them belong to bars that have closed.
    pub settled: usize,
}

pub struct Runner {
    def: Def,
    params: Params,
    texts: Texts,
    setup: Setup,
    study: Box<dyn Study>,
    pub showing: Showing,
    pub fills: Vec<Fill>,
    /// The run in progress, which takes the place of what is shown once it is done.
    next: Option<Showing>,
    /// How many bars the study has closed.
    committed: usize,
    /// How far what is shown was moved along since it was worked out.
    pub moved: usize,
    pub feeds: Vec<Option<Feed>>,
    fed: Vec<Option<f64>>,
    shown: Shown,
    /// Counts every whole run, for those that read its lines.
    pub version: u64,
}

/// Bars done between looks at the clock.
const STRETCH: usize = 64;

impl Runner {
    /// It shows nothing until it has begun.
    pub fn new(def: Def, params: Params, setup: Setup, texts: Texts) -> Runner {
        Runner {
            showing: Showing::new((def.lines)(&params), 0),
            fills: (def.fills)(&params),
            def,
            params,
            texts,
            setup,
            study: study(|_, _, _| {}),
            next: Some(Showing::default()),
            committed: 0,
            moved: 0,
            feeds: Vec::new(),
            fed: Vec::new(),
            shown: Shown::default(),
            version: 0,
        }
    }

    pub fn def(&self) -> &Def {
        &self.def
    }

    pub fn texts(&self) -> &Texts {
        &self.texts
    }

    pub fn params(&self) -> &Params {
        &self.params
    }

    pub fn is_pending(&self) -> bool {
        self.next.is_some()
    }

    /// How many bars its run has closed so far.
    pub fn reached(&self) -> usize {
        self.committed
    }

    pub fn asks(&self) -> Vec<String> {
        self.study.asks()
    }

    pub fn problem(&self) -> Option<Stopped> {
        self.study.problem()
    }

    /// How many bars its lines are settled for, for those that read them.
    pub fn settled(&self) -> Option<usize> {
        (!self.is_pending()).then_some(self.committed)
    }

    /// Starts over on all bars, `older` of which came in front of those it knew.
    pub fn begin(&mut self, bars: &[Bar], older: usize) {
        self.hold(older);
        self.study = (self.def.create)(&self.params, &self.setup, &self.texts);
        self.next = Some(Showing::new((self.def.lines)(&self.params), bars.len()));
        self.committed = 0;
    }

    /// Only shows what it has, `older` bars further along, until another runner takes its place.
    pub fn hold(&mut self, older: usize) {
        let lines = (self.def.lines)(&self.params);
        if older > 0 {
            self.showing.move_along(older);
            self.moved += older;
        } else {
            self.showing = Showing::new(lines, 0);
            self.moved = 0;
        }
        self.next = Some(Showing::default());
    }

    /// Goes on with a run until it is done or the time is up. True when there is nothing left to do.
    pub fn advance(&mut self, bars: &[Bar], until: Option<Instant>) -> bool {
        if self.next.is_none() {
            return true;
        }
        if let Some(last) = bars.last() {
            self.study.expect(bars.len() - 1, last.time);
        }
        let end = bars.len().saturating_sub(1).min(self.fed_until());
        let start = self.committed;
        while self.committed < end {
            let looks = self.committed != start && self.committed.is_multiple_of(STRETCH);
            if looks && until.is_some_and(|until| Instant::now() >= until) {
                return false;
            }
            self.close(&bars[self.committed]);
        }
        if let Some(done) = self.next.take() {
            self.showing = done;
        }
        self.moved = 0;
        self.version += 1;
        if let Some(last) = bars.last().filter(|_| self.committed + 1 == bars.len()) {
            self.tip(last);
        }
        self.settle();
        true
    }

    pub fn reset(&mut self, bars: &[Bar]) {
        self.begin(bars, 0);
        self.advance(bars, None);
    }

    /// The forming bar has closed as `c`.
    pub fn commit(&mut self, c: &Bar) {
        if !self.is_pending() {
            self.close(c);
            self.showing.tip_marks.clear();
            self.settle();
        }
    }

    /// The forming bar is `c` for now.
    pub fn tip(&mut self, c: &Bar) {
        if self.is_pending() {
            return;
        }
        let i = self.committed;
        self.study.expect(i, c.time);
        self.shown.clear();
        self.feed(i);
        self.study.step(c, false, &self.fed, &mut self.shown);
        self.showing.write(i, &self.shown);
        self.showing.tip_marks = placed(i, &mut self.shown).collect();
        self.showing.drawings = self.study.drawings();
    }

    /// Closes what the lines it reads have settled since.
    pub fn follow(&mut self, bars: &[Bar]) {
        let until = self.fed_until().min(bars.len().saturating_sub(1));
        while !self.is_pending() && self.committed < until {
            self.commit(&bars[self.committed]);
        }
        if until + 1 == bars.len() {
            self.tip(&bars[until]);
        }
    }

    fn fed_until(&self) -> usize {
        self.feeds.iter().flatten().map(|f| f.settled).min().unwrap_or(usize::MAX)
    }

    fn feed(&mut self, i: usize) {
        self.fed.clear();
        let at = |f: &Option<Feed>| f.as_ref().map(|f| f.values.get(i).copied().unwrap_or(f64::NAN));
        self.fed.extend(self.feeds.iter().map(at));
    }

    fn close(&mut self, c: &Bar) {
        let i = self.committed;
        self.committed += 1;
        self.shown.clear();
        self.feed(i);
        self.study.step(c, true, &self.fed, &mut self.shown);
        let showing = self.next.as_mut().unwrap_or(&mut self.showing);
        showing.write(i, &self.shown);
        showing.marks.extend(placed(i, &mut self.shown));
    }

    fn settle(&mut self) {
        self.showing.rays = self.study.rays();
        self.showing.drawings = self.study.drawings();
        self.showing.report = self.study.report().map(Arc::new);
    }
}
