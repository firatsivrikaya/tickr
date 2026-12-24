use tickr_base::bar::Bar;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Swing {
    pub index: usize,
    pub price: f64,
    pub high: bool,
    /// All volume up to this bar.
    pub volume: f64,
}

fn percent(from: f64, to: f64) -> f64 {
    (100.0 * (to - from)) / from.abs()
}

/// The latest bars, by how many ago they were, with the forming one in front.
struct Recent<'a> {
    ring: &'a [Bar],
    count: usize,
    now: Bar,
}

impl Recent<'_> {
    fn ago(&self, k: usize) -> &Bar {
        if k == 0 { &self.now } else { &self.ring[(self.count - k) % self.ring.len()] }
    }

    fn price(&self, k: usize, high: bool) -> f64 {
        if high { self.ago(k).high } else { self.ago(k).low }
    }

    /// The swing `span` bars ago, if that bar is beyond those on both sides.
    fn swing(&self, span: usize, high: bool) -> Option<Swing> {
        if 2 * span > self.count {
            return None;
        }
        let sign = if high { 1.0 } else { -1.0 };
        let price = self.price(span, high);
        let after = (0..span).all(|k| sign * self.price(k, high) <= sign * price);
        let before = (span + 1..=2 * span).all(|k| sign * self.price(k, high) < sign * price);
        let volume = self.ago(span).volume;
        (after && before).then_some(Swing { index: self.count - span, price, high, volume })
    }
}

/// Pine's Zig Zag, after TradingView's open-source ZigZag library (MPL 2.0, tradingview.com/script/bzIRuGXC-ZigZag).
pub struct ZigZag {
    span: usize,
    deviation: f64,
    /// Closed bars, their volumes added up.
    ring: Vec<Bar>,
    count: usize,
    pivots: Vec<Swing>,
    extreme: Option<Swing>,
    /// What stands in for the last pivot while a bar is forming.
    preview: Option<Vec<Swing>>,
    pub tip: Option<Swing>,
}

impl ZigZag {
    pub fn new(depth: usize, deviation: f64) -> ZigZag {
        let span = (depth / 2).max(2);
        let ring = Vec::with_capacity(2 * span + 1);
        ZigZag { span, deviation, ring, count: 0, pivots: Vec::new(), extreme: None, preview: None, tip: None }
    }

    pub fn step(&mut self, c: &Bar, commit: bool) {
        self.step_by(c, commit, self.deviation);
    }

    pub fn step_by(&mut self, c: &Bar, commit: bool, deviation: f64) {
        let i = self.count;
        let size = 2 * self.span + 1;
        let volume = if i > 0 { self.ring[(i - 1) % size].volume } else { 0.0 } + c.volume;
        let bars = Recent { ring: &self.ring, count: i, now: Bar { volume, ..*c } };
        let before = self.pivots.last().copied();
        let mut tail: Vec<Swing> = before.into_iter().collect();
        for high in [true, false] {
            if let Some(swing) = bars.swing(self.span, high) {
                join(&mut tail, swing, deviation);
            }
        }
        let last = tail.last().copied();
        let changed = last != before;
        let mut extreme = if changed { None } else { self.extreme };
        if let Some(last) = last {
            let from = if changed { last.index + 1 } else { i };
            for j in from..=i {
                let price = bars.price(i - j, !last.high);
                let further = extreme.is_none_or(|e| if last.high { price < e.price } else { price > e.price });
                if further {
                    extreme = Some(Swing { index: j, price, high: !last.high, volume: bars.ago(i - j).volume });
                }
            }
        }
        self.tip = extreme.zip(last).filter(|(e, l)| percent(l.price, e.price).abs() >= deviation).map(|(e, _)| e);
        if !commit {
            self.preview = Some(tail);
            return;
        }
        let closed = bars.now;
        if self.ring.len() < size {
            self.ring.push(closed);
        } else {
            self.ring[i % size] = closed;
        }
        self.count += 1;
        self.pivots.pop();
        self.pivots.extend(tail);
        self.extreme = extreme;
        self.preview = None;
    }

    pub fn pivots(&self) -> &[Swing] {
        &self.pivots
    }

    /// The latest `count` swings, as the forming bar has them.
    pub fn latest(&self, count: usize) -> Vec<Swing> {
        let (kept, tail) = match &self.preview {
            Some(tail) => (&self.pivots[..self.pivots.len().saturating_sub(1)], tail.as_slice()),
            None => (self.pivots.as_slice(), &[][..]),
        };
        let skip = (kept.len() + tail.len()).saturating_sub(count);
        kept.iter().chain(tail).skip(skip).copied().collect()
    }
}

fn join(tail: &mut Vec<Swing>, swing: Swing, deviation: f64) {
    let Some(last) = tail.last_mut() else {
        tail.push(swing);
        return;
    };
    let change = percent(last.price, swing.price);
    if last.high == swing.high {
        if if swing.high { swing.price > last.price } else { swing.price < last.price } {
            *last = swing;
        }
    } else if if swing.high { change >= deviation } else { change <= -deviation } {
        tail.push(swing);
    }
}
