//! What a stock's options say, laid over its chart: how far price is expected to go by each expiry, and how much is
//! traded at each strike.

use crate::canvas::{Align, Baseline, Canvas, FONT_SMALL, Path};
use crate::chart::Chart;
use crate::sheet::Sheet;
use tickr_base::date::{DAY, Time};
use tickr_base::json::Json;
use tickr_base::number::compact;
use tickr_base::object;
use tickr_base::session::{new_york_day, new_york_time};
use tickr_study::color::Color;

/// How many days ahead a person may look.
pub const HORIZONS: [i64; 10] = [0, 7, 14, 30, 60, 90, 180, 270, 365, 10_000];
const YEAR: f64 = 365.0 * DAY as f64;
const UPPER: Color = Color::rgb(0x089981);
const LOWER: Color = Color::rgb(0xf23645);
const CALLS: Color = Color::rgb(0x2962ff);
const PUTS: Color = Color::rgb(0xf23645);
const CURVE_STEPS: usize = 12;
const PROFILE_SHARE: f64 = 0.2;
const PROFILE_WIDEST: f64 = 220.0;
/// The least height of a strike's bars that leaves room for words.
const ROOM_FOR_WORDS: f64 = 12.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Metric {
    Volume,
    Interest,
}

/// What a person has laid over the chart.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Overlay {
    pub shows_move: bool,
    pub shows_strikes: bool,
    pub metric: Metric,
    pub horizon: i64,
    /// How many standard deviations the expected move is.
    pub deviations: i64,
}

impl Overlay {
    pub fn read(v: &Json) -> Overlay {
        let on = |key: &str| v.get(key).bool() == Some(true);
        let whole = |key: &str| v.get(key).number().filter(|n| n.fract() == 0.0).map(|n| n as i64);
        Overlay {
            shows_move: on("move"),
            shows_strikes: on("profile"),
            metric: if v.get("metric").text() == Some("interest") { Metric::Interest } else { Metric::Volume },
            horizon: whole("horizon").filter(|h| HORIZONS.contains(h)).unwrap_or(30),
            deviations: whole("deviations").filter(|d| (1..=3).contains(d)).unwrap_or(1),
        }
    }

    pub fn json(&self) -> Json {
        let metric = if self.metric == Metric::Interest { "interest" } else { "volume" };
        object! {
            "move" => self.shows_move, "profile" => self.shows_strikes, "metric" => metric,
            "horizon" => self.horizon as f64, "deviations" => self.deviations as f64,
        }
    }
}

/// How much price is expected to swing until an expiry.
#[derive(Clone, Debug, PartialEq)]
pub struct Swing {
    pub expiry: String,
    /// The yearly volatility the options are priced at.
    pub volatility: f64,
    pub is_computed: bool,
}

/// What is traded and held at a strike, over all expiries looked at.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Strike {
    pub price: f64,
    pub call_volume: f64,
    pub put_volume: f64,
    pub call_interest: f64,
    pub put_interest: f64,
}

impl Strike {
    pub fn totals(&self, metric: Metric) -> (f64, f64) {
        match metric {
            Metric::Volume => (self.call_volume, self.put_volume),
            Metric::Interest => (self.call_interest, self.put_interest),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Outlook {
    pub swings: Vec<Swing>,
    pub strikes: Vec<Strike>,
    pub session: Option<String>,
    pub interest_day: Option<String>,
}

impl Outlook {
    pub fn read(v: &Json) -> Outlook {
        let swing = |s: &Json| {
            Some(Swing {
                expiry: s.get("expiry").text()?.to_string(),
                volatility: s.get("iv").number()?,
                is_computed: s.get("computed").bool() == Some(true),
            })
        };
        let strike = |s: &Json| {
            let n = |key: &str| s.get(key).number().unwrap_or(0.0);
            Some(Strike {
                price: s.get("strike").number()?,
                call_volume: n("callVolume"),
                put_volume: n("putVolume"),
                call_interest: n("callInterest"),
                put_interest: n("putInterest"),
            })
        };
        let words = |key: &str| v.get(key).text().map(str::to_string);
        Outlook {
            swings: v.get("points").list().iter().filter_map(swing).collect(),
            strikes: v.get("strikes").list().iter().filter_map(strike).collect(),
            session: words("session"),
            interest_day: words("openInterestDay"),
        }
    }
}

/// How far price is expected to go by an expiry.
#[derive(Clone, Debug, PartialEq)]
pub struct Expected {
    pub expiry: String,
    pub at: Time,
    pub volatility: f64,
    pub is_computed: bool,
    /// Of the price.
    pub share: f64,
}

pub fn expiry_time(expiry: &str) -> Option<Time> {
    new_york_time(expiry, "16:00")
}

pub fn days_to(expiry: Time, now: Time) -> i64 {
    new_york_day(expiry) - new_york_day(now)
}

/// How long an option has as volatilities count it. Alpaca's count whole days to expiry (its vegas show it), so the
/// same days have to undo them. On the last day there are only the hours left.
pub fn time_left(expiry: Time, now: Time) -> Time {
    let days = days_to(expiry, now);
    if days == 0 { expiry - now } else { days * DAY }
}

pub fn expected(outlook: &Outlook, deviations: f64, now: Time) -> Vec<Expected> {
    let point = |s: &Swing| {
        let at = expiry_time(&s.expiry).filter(|at| *at > now)?;
        let share = s.volatility * (time_left(at, now).max(0) as f64 / YEAR).sqrt() * deviations;
        Some(Expected { expiry: s.expiry.clone(), at, volatility: s.volatility, is_computed: s.is_computed, share })
    };
    outlook.swings.iter().filter_map(point).collect()
}

/// The chart that options are laid over: its last price and time, how long its bars are, and what time it is.
#[derive(Clone, Copy, Debug)]
pub struct Under {
    pub price: f64,
    pub last_time: Option<Time>,
    pub interval_ms: Time,
    pub now: Time,
}

#[derive(Clone, Debug)]
pub struct OptionsLayer {
    outlook: Outlook,
    deviations: Option<f64>,
    metric: Option<Metric>,
    /// The most there is at one strike.
    most: f64,
}

impl OptionsLayer {
    pub fn new(outlook: Outlook, overlay: Overlay) -> OptionsLayer {
        let metric = overlay.shows_strikes.then_some(overlay.metric);
        let largest = |s: &Strike| metric.map_or(0.0, |m| s.totals(m).0.max(s.totals(m).1));
        let most = outlook.strikes.iter().map(largest).fold(0.0, f64::max);
        OptionsLayer { outlook, deviations: overlay.shows_move.then_some(overlay.deviations as f64), metric, most }
    }

    /// The bars that expiries fall on, and how far price is expected to be from now by each.
    fn spots(&self, under: &Under) -> Vec<(Time, f64)> {
        let (Some(deviations), Some(last)) = (self.deviations, under.last_time) else {
            return Vec::new();
        };
        let mut out: Vec<(Time, f64)> = Vec::new();
        for p in expected(&self.outlook, deviations, under.now) {
            let t = last + (p.at - last).div_euclid(under.interval_ms).max(0) * under.interval_ms;
            out.pop_if(|before| before.0 == t);
            out.push((t, p.share));
        }
        if out.len() > 1 && out[0].0 == last {
            out.remove(0);
        }
        out
    }

    /// How many bars past the last it reaches.
    pub fn ahead(&self, under: &Under) -> f64 {
        let last = self.spots(under).last().copied().zip(under.last_time);
        last.map_or(0.0, |((t, _), last)| (t - last) as f64 / under.interval_ms as f64 + 1.0)
    }

    /// Widens a range of prices to what is expected by a time.
    pub fn extend(&self, (low, high): (f64, f64), to: f64, under: &Under) -> (f64, f64) {
        let spots = self.spots(under);
        let share = spots.iter().filter(|(t, _)| *t as f64 <= to).map(|s| s.1).fold(0.0, f64::max);
        if under.price == 0.0 || share == 0.0 {
            return (low, high);
        }
        (low.min(under.price * (1.0 - share)), high.max(under.price * (1.0 + share)))
    }

    /// Where price is expected to be at most and at least, for the price scale.
    pub fn tags(&self, under: &Under) -> Vec<(f64, Color)> {
        let last = self.spots(under).last().filter(|_| under.price != 0.0).copied();
        last.map_or_else(Vec::new, |(_, share)| {
            vec![(under.price * (1.0 + share), UPPER), (under.price * (1.0 - share), LOWER)]
        })
    }

    pub fn draw(&self, c: &mut Canvas, v: &Sheet, under: &Under) {
        if let Some(metric) = self.metric.filter(|_| self.most > 0.0) {
            self.draw_strikes(c, v, metric);
        }
        self.draw_cone(c, v, under);
    }

    fn draw_cone(&self, c: &mut Canvas, v: &Sheet, under: &Under) {
        let spots = self.spots(under);
        let Some((from, last)) = under.last_time.zip(spots.last()).filter(|_| under.price != 0.0) else {
            return;
        };
        c.save();
        c.pen.width = 1.5;
        for (sign, color) in [(1.0, UPPER), (-1.0, LOWER)] {
            let y = |share: f64| v.y(under.price * (1.0 + sign * share));
            let mut line = Path::default();
            line.move_to(v.x(from as f64), y(0.0));
            let mut before = (from, 0.0_f64);
            for (t, share) in &spots {
                let (a, b) = (v.x(before.0 as f64), v.x(*t as f64));
                for k in 1..=CURVE_STEPS {
                    let part = k as f64 / CURVE_STEPS as f64;
                    let (was, is) = (before.1 * before.1, share * share);
                    line.line_to(a + (b - a) * part, y((was + part * (is - was)).sqrt()));
                }
                before = (*t, *share);
            }
            let end = v.width.max(v.x(last.0 as f64));
            line.line_to(end, y(last.1));
            let mut area = line.clone();
            area.line_to(end, y(0.0));
            area.close();
            c.fill_with(color.faded(0.08));
            c.fill_path(&area);
            c.pen.stroke = color;
            c.stroke_path(&line);
            c.fill_with(color);
            for (t, share) in &spots {
                c.begin();
                c.circle(v.x(*t as f64), y(*share), 3.0);
                c.fill();
            }
        }
        c.restore();
    }

    fn draw_strikes(&self, c: &mut Canvas, v: &Sheet, metric: Metric) {
        let strikes = &self.outlook.strikes;
        let room = (v.width * PROFILE_SHARE).min(PROFILE_WIDEST);
        let slot = strikes.windows(2).map(|p| (v.y(p[0].price) - v.y(p[1].price)).abs()).fold(28.0, f64::min);
        let height = ((slot - 2.0) / 2.0).max(1.0);
        c.save();
        (c.pen.font, c.pen.align, c.pen.baseline) = (FONT_SMALL, Align::Right, Baseline::Middle);
        for s in strikes {
            let y = v.y(s.price);
            let (calls, puts) = s.totals(metric);
            if y < v.top - slot || y > v.bottom + slot || (calls == 0.0 && puts == 0.0) {
                continue;
            }
            let (call_w, put_w) = (calls / self.most * room, puts / self.most * room);
            c.fill_with(CALLS.faded(0.55));
            c.rect(v.width - call_w, y - height, call_w, height);
            c.fill_with(PUTS.faded(0.55));
            c.rect(v.width - put_w, y, put_w, height);
            if slot >= ROOM_FOR_WORDS && self.deviations.is_none() {
                c.fill_with(v.theme.muted);
                let text = format!("{} x {}", compact(calls, 1), compact(puts, 1));
                c.write(&text, v.width - call_w.max(put_w) - 6.0, y);
            }
        }
        c.restore();
    }
}

impl Chart {
    pub(crate) fn options_ground(&self) -> Under {
        let last = self.bars().last();
        Under {
            price: last.map_or(0.0, |c| c.close),
            last_time: last.map(|c| c.time),
            interval_ms: self.setup.interval_ms,
            now: self.now,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_move_grows_with_the_root_of_time() {
        let swing = |expiry: &str| Swing { expiry: expiry.to_string(), volatility: 0.365, is_computed: false };
        let outlook = Outlook { swings: vec![swing("2026-02-20"), swing("2026-03-02")], ..Outlook::default() };
        let now = new_york_time("2026-02-26", "12:00").unwrap_or(0);
        let all = expected(&outlook, 2.0, now);
        assert_eq!(all.len(), 1, "one has expired");
        assert!((all[0].share - 2.0 * 0.365 * (4.0_f64 / 365.0).sqrt()).abs() < 1e-12);
    }
}
