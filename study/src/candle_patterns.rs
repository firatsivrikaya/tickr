//! Candlestick patterns as TA-Lib defines them (its CDL* functions, BSD licence): "short", "long" and "near" are measured
//! against the average of the candles just before, so they adapt to the market's volatility.

use std::collections::VecDeque;
use tickr_base::bar::Bar;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pattern {
    Doji,
    Engulfing,
    Harami,
    Hammer,
    Inverted,
    Stars,
    Piercing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lean {
    Up,
    Down,
    Neither,
}

impl Pattern {
    pub const ALL: [(Pattern, &'static str, &'static str); 7] = [
        (Pattern::Doji, "doji", "Doji"),
        (Pattern::Engulfing, "engulfing", "Engulfing"),
        (Pattern::Harami, "harami", "Harami"),
        (Pattern::Hammer, "hammer", "Hammer and hanging man"),
        (Pattern::Inverted, "inverted", "Inverted hammer and shooting star"),
        (Pattern::Stars, "stars", "Morning and evening star"),
        (Pattern::Piercing, "piercing", "Piercing and dark cloud"),
    ];
}

fn body(c: &Bar) -> f64 {
    (c.close - c.open).abs()
}
fn top(c: &Bar) -> f64 {
    c.open.max(c.close)
}
fn bottom(c: &Bar) -> f64 {
    c.open.min(c.close)
}
fn span(c: &Bar) -> f64 {
    c.high - c.low
}
fn rose(c: &Bar) -> bool {
    c.close >= c.open
}

const AVERAGED: usize = 10;
const HISTORY: usize = AVERAGED + 3;

pub struct CandlePatterns {
    wanted: Vec<Pattern>,
    /// Closed bars, newest first.
    bars: VecDeque<Bar>,
    count: usize,
}

impl CandlePatterns {
    pub fn new(wanted: Vec<Pattern>) -> CandlePatterns {
        CandlePatterns { wanted, bars: VecDeque::with_capacity(HISTORY + 1), count: 0 }
    }

    /// The average over the `period` bars before the one `k` ago.
    fn average(&self, of: fn(&Bar) -> f64, period: usize, k: usize) -> f64 {
        self.bars.range(k..k + period).map(of).sum::<f64>() / period as f64
    }

    pub fn step(&mut self, c: &Bar, commit: bool) -> Vec<(&'static str, Lean)> {
        let mut found = Vec::new();
        for i in 0..self.wanted.len() {
            self.look(self.wanted[i], c, &mut found);
        }
        if commit {
            self.bars.push_front(*c);
            self.bars.truncate(HISTORY);
            self.count += 1;
        }
        found
    }

    fn look(&self, pattern: Pattern, c0: &Bar, found: &mut Vec<(&'static str, Lean)>) {
        let needs = match pattern {
            Pattern::Engulfing => 2,
            Pattern::Doji => AVERAGED,
            Pattern::Stars => AVERAGED + 2,
            _ => AVERAGED + 1,
        };
        if self.count < needs {
            return;
        }
        let c1 = &self.bars[0];
        let usual_body = |k: usize| self.average(body, AVERAGED, k);
        let tiny = || 0.1 * self.average(span, AVERAGED, 0);
        let lower = bottom(c0) - c0.low;
        let upper = c0.high - top(c0);
        let mut add = |holds: bool, name: &'static str, lean: Lean| {
            if holds {
                found.push((name, lean));
            }
        };
        match pattern {
            Pattern::Doji => add(body(c0) <= tiny(), "Doji", Lean::Neither),
            Pattern::Engulfing => {
                let up = (c0.close >= c1.open && c0.open < c1.close) || (c0.close > c1.open && c0.open <= c1.close);
                let down = (c0.open >= c1.close && c0.close < c1.open) || (c0.open > c1.close && c0.close <= c1.open);
                add(rose(c0) && !rose(c1) && up, "Engulfing", Lean::Up);
                add(!rose(c0) && rose(c1) && down, "Engulfing", Lean::Down);
            }
            Pattern::Harami => {
                let inside = top(c0) <= top(c1) && bottom(c0) >= bottom(c1);
                let holds = body(c1) > usual_body(1) && body(c0) <= usual_body(0) && inside;
                add(holds, "Harami", if rose(c1) { Lean::Down } else { Lean::Up });
            }
            Pattern::Hammer => {
                if body(c0) < usual_body(0) && lower > body(c0) && upper < tiny() {
                    let near = 0.2 * self.average(span, 5, 1);
                    add(bottom(c0) <= c1.low + near, "Hammer", Lean::Up);
                    add(bottom(c0) >= c1.high - near, "Hanging man", Lean::Down);
                }
            }
            Pattern::Inverted => {
                if body(c0) < usual_body(0) && upper > body(c0) && lower < tiny() {
                    add(top(c0) < bottom(c1), "Inverted hammer", Lean::Up);
                    add(bottom(c0) > top(c1), "Shooting star", Lean::Down);
                }
            }
            Pattern::Stars => {
                let c2 = &self.bars[1];
                if body(c2) > usual_body(2) && body(c1) <= usual_body(1) && body(c0) > usual_body(0) {
                    let (gap_down, gap_up) = (top(c1) < bottom(c2), bottom(c1) > top(c2));
                    let up = !rose(c2) && gap_down && rose(c0) && c0.close > c2.close + body(c2) * 0.3;
                    let down = rose(c2) && gap_up && !rose(c0) && c0.close < c2.close - body(c2) * 0.3;
                    add(up, "Morning star", Lean::Up);
                    add(down, "Evening star", Lean::Down);
                }
            }
            Pattern::Piercing => {
                if body(c1) > usual_body(1) {
                    let into = body(c1) * 0.5;
                    let up = !rose(c1) && rose(c0) && body(c0) > usual_body(0) && c0.open < c1.low;
                    let down = rose(c1) && !rose(c0) && c0.open > c1.high && c0.close > c1.open;
                    add(up && c0.close < c1.open && c0.close > c1.close + into, "Piercing", Lean::Up);
                    add(down && c0.close < c1.close - into, "Dark cloud", Lean::Down);
                }
            }
        }
    }
}
