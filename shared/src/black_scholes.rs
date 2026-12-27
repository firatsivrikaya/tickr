//! What an option is worth, and what moves it.

use std::f64::consts::PI;
use tickr_base::date::{DAY, Time};

pub const YEAR: f64 = 365.0 * DAY as f64;
const HIGHEST: f64 = 10.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Greeks {
    pub iv: f64,
    pub delta: f64,
    pub gamma: f64,
    pub theta: f64,
    pub vega: f64,
}

fn density(x: f64) -> f64 {
    (-x * x / 2.0).exp() / (2.0 * PI).sqrt()
}

/// Abramowitz and Stegun 26.2.17, within 7.5e-8.
pub fn cumulative(x: f64) -> f64 {
    if x < 0.0 {
        return 1.0 - cumulative(-x);
    }
    let t = 1.0 / (1.0 + 0.231_641_9 * x);
    let series = [0.319_381_53, -0.356_563_782, 1.781_477_937, -1.821_255_978, 1.330_274_429];
    1.0 - density(x) * series.iter().rev().fold(0.0, |sum, k| t * (k + sum))
}

pub fn price(is_call: bool, spot: f64, strike: f64, years: f64, iv: f64) -> f64 {
    let spread = iv * years.sqrt();
    let d1 = (spot / strike).ln() / spread + spread / 2.0;
    let value = spot * cumulative(d1) - strike * cumulative(d1 - spread);
    if is_call { value } else { value - spot + strike }
}

/// The volatility that explains what is paid for an option, and what follows from it. None when nothing does.
pub fn implied(is_call: bool, spot: f64, strike: f64, left: Time, paid: f64) -> Option<Greeks> {
    let years = left as f64 / YEAR;
    let worth_now = (if is_call { spot - strike } else { strike - spot }).max(0.0);
    if years <= 0.0 || paid <= worth_now || paid >= price(is_call, spot, strike, years, HIGHEST) {
        return None;
    }
    let (mut low, mut high) = (1e-4, HIGHEST);
    while high - low > 1e-6 {
        let middle = (low + high) / 2.0;
        if price(is_call, spot, strike, years, middle) < paid {
            low = middle;
        } else {
            high = middle;
        }
    }
    Some(greeks(is_call, spot, strike, years, (low + high) / 2.0))
}

pub fn greeks(is_call: bool, spot: f64, strike: f64, years: f64, iv: f64) -> Greeks {
    let spread = iv * years.sqrt();
    let d1 = (spot / strike).ln() / spread + spread / 2.0;
    let at = density(d1);
    Greeks {
        iv,
        delta: cumulative(d1) - if is_call { 0.0 } else { 1.0 },
        gamma: at / (spot * spread),
        theta: -(spot * at * iv) / (2.0 * years.sqrt()) / 365.0,
        vega: spot * at * years.sqrt() / 100.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_volatility_it_was_priced_with() {
        for (is_call, strike) in [(true, 95.0), (true, 105.0), (false, 95.0), (false, 105.0)] {
            let paid = price(is_call, 100.0, strike, 30.0 / 365.0, 0.42);
            let found = implied(is_call, 100.0, strike, 30 * DAY, paid).unwrap();
            assert!((found.iv - 0.42).abs() < 1e-5 && (found.delta > 0.0) == is_call);
        }
        assert_eq!(implied(true, 100.0, 90.0, DAY, 10.0), None, "no more than it is worth now");
        assert_eq!(implied(true, 100.0, 90.0, 0, 12.0), None, "nothing is left of it");
    }
}
