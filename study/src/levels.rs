use crate::color::{Color, DOWN, UP};
use crate::common::{choice, least, number, text, titled};
use crate::def::*;
use crate::kernels::*;
use crate::text::price_text;
use std::collections::VecDeque;
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, MINUTE, Time};

const NAN: f64 = f64::NAN;
const LABELLED: usize = 15;
const KINDS: [&str; 6] = ["Traditional", "Fibonacci", "Woodie", "Classic", "DM", "Camarilla"];
const DEPTHS: [usize; 6] = [11, 7, 9, 9, 3, 11];
const NAMES: [&str; 11] = ["P", "R1", "S1", "R2", "S2", "R3", "S3", "R4", "S4", "R5", "S5"];
const PERIODS: [&str; 10] = [
    "Auto",
    "Daily",
    "Weekly",
    "Monthly",
    "Quarterly",
    "Yearly",
    "Biyearly",
    "Triyearly",
    "Quinquennially",
    "Decennially",
];

struct Swings {
    highs: Pivot,
    lows: Pivot,
    right: usize,
    keep: usize,
    resistance: Vec<Ray>,
    support: Vec<Ray>,
    index: usize,
}

impl Study for Swings {
    fn step(&mut self, c: &Bar, commit: bool, _lines: Lines, out: &mut Shown) {
        if !commit {
            return;
        }
        let (h, l) = (self.highs.step(c.high, true), self.lows.step(c.low, true));
        let back = self.right;
        if !h.is_nan() {
            out.marks.push(Mark { back, ..Mark::new(h, Place::Above, DOWN) });
            self.resistance.push(Ray { index: self.index - back, price: h, color: DOWN.with_alpha(140) });
        }
        if !l.is_nan() {
            out.marks.push(Mark { back, ..Mark::new(l, Place::Below, UP) });
            self.support.push(Ray { index: self.index - back, price: l, color: UP.with_alpha(140) });
        }
        self.index += 1;
    }

    fn rays(&self) -> Vec<Ray> {
        let latest = |rays: &[Ray]| rays[rays.len().saturating_sub(self.keep)..].to_vec();
        [latest(&self.resistance), latest(&self.support)].concat()
    }
}

/// Which period of the chosen length a bar is in.
#[derive(Clone, Copy)]
enum Periods {
    Days,
    Weeks,
    Months(i64),
}

impl Periods {
    fn chosen(choice: usize, interval_ms: Time) -> Periods {
        let pick = match (choice, interval_ms) {
            (1.., _) => choice,
            (_, ms) if ms <= 15 * MINUTE => 1,
            (_, ms) if ms < DAY => 2,
            (_, ms) if ms < 7 * DAY => 3,
            _ => 5,
        };
        match pick {
            1 => Periods::Days,
            2 => Periods::Weeks,
            3 => Periods::Months(1),
            4 => Periods::Months(3),
            6 => Periods::Months(24),
            7 => Periods::Months(36),
            8 => Periods::Months(60),
            9 => Periods::Months(120),
            _ => Periods::Months(12),
        }
    }

    fn key(self, day: i64) -> i64 {
        match self {
            Periods::Days => day,
            Periods::Weeks => (day + 3).div_euclid(7),
            Periods::Months(count) => {
                let date = Date::from_days(day);
                (date.year * 12 + date.month - 1).div_euclid(count)
            }
        }
    }
}

struct Floor {
    pivots: PeriodPivots,
    periods: Periods,
    setup: Setup,
    seen: VecDeque<(usize, Levels)>,
    index: usize,
}

impl Study for Floor {
    fn step(&mut self, c: &Bar, commit: bool, _lines: Lines, out: &mut Shown) {
        let key = self.periods.key(self.setup.session(c.time));
        let levels = self.pivots.step(c, key, commit);
        out.put(&levels.unwrap_or([NAN; 11]));
        if !commit {
            return;
        }
        if let Some(levels) = levels.filter(|_| self.pivots.opened) {
            self.seen.push_back((self.index, levels));
            if self.seen.len() > LABELLED {
                self.seen.pop_front();
            }
        }
        self.index += 1;
    }

    fn drawings(&self) -> Option<Arc<Drawings>> {
        let label = |x: usize, y: f64, name: &str| DrawnLabel {
            at: (x as f64, y),
            along: Along::Bar,
            place: LabelPlace::Price,
            text: format!("{name} ({})", price_text(y)),
            color: None,
            style: LabelStyle::Right,
            text_color: Some(Color::rgb(0xfb8c00)),
            size: TextSize::Normal,
            align: Align::End,
        };
        let labels = self.seen.iter().flat_map(|(x, levels)| {
            levels.iter().zip(NAMES).filter(|(y, _)| !y.is_nan()).map(|(y, name)| label(*x, *y, name))
        });
        Some(Arc::new(Drawings { labels: labels.collect(), ..Drawings::default() }))
    }
}

pub fn all() -> Vec<Def> {
    let level = |id: &str, name: &str| Def::new(id, name, Group::Levels).overlay(true).autoscale(false);
    let mut all = vec![
        level("swings", "Swing Pivots → Support/Resistance")
            .inputs(vec![
                number("left", "Left bars", 10.0),
                number("right", "Right bars", 10.0),
                number("keep", "Levels kept", 3.0),
            ])
            .label(titled("Pivots HL", &["left", "right"]))
            .create(|p, _| {
                let (left, right) = (p.len("left"), p.len("right"));
                Box::new(Swings {
                    highs: Pivot::new(left, right, Side::High),
                    lows: Pivot::new(left, right, Side::Low),
                    right,
                    keep: p.len("keep"),
                    resistance: Vec::new(),
                    support: Vec::new(),
                    index: 0,
                })
            }),
        level("fractals", "Williams Fractals")
            .inputs(vec![least("periods", "Periods", 2.0, 1.0, 2.0)])
            .label(|p| format!("Fractals {}", text(p.n("periods"))))
            .create(|p, _| {
                let back = p.len("periods");
                let (mut highs, mut lows) = (Fractal::new(back, Side::High), Fractal::new(back, Side::Low));
                study(move |c, commit, out| {
                    let (h, l) = (highs.step(c.high, commit), lows.step(c.low, commit));
                    let found = [(h, Place::Above, 0x009688), (l, Place::Below, 0xf44336)];
                    for (price, place, color) in found.into_iter().filter(|f| !f.0.is_nan()) {
                        out.marks.push(Mark { back, away: true, ..Mark::new(price, place, Color::rgb(color)) });
                    }
                })
            }),
        level("floor", "Pivot Points Standard")
            .inputs(vec![choice("type", "Type", 0, &KINDS), choice("timeframe", "Pivots timeframe", 0, &PERIODS)])
            .label(|p| format!("Pivots {}", KINDS.get(p.choice("type")).copied().unwrap_or("")))
            .lines_by(|p| {
                let depth = DEPTHS.get(p.choice("type")).copied().unwrap_or(11);
                let line = |(k, name): (usize, &&str)| Line {
                    stepped: Stepped::Gap,
                    hidden: k >= depth,
                    ..Line::new(*name, Color::rgb(0xfb8c00))
                };
                NAMES.iter().enumerate().map(line).collect()
            })
            .create(|p, setup| {
                let kind = PivotKind::ALL.get(p.choice("type")).copied().unwrap_or(PivotKind::Traditional);
                Box::new(Floor {
                    pivots: PeriodPivots::new(kind),
                    periods: Periods::chosen(p.choice("timeframe"), setup.interval_ms),
                    setup: setup.clone(),
                    seen: VecDeque::new(),
                    index: 0,
                })
            }),
    ];
    all.splice(2..2, crate::drawn::all());
    all
}
