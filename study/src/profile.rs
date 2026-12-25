use tickr_base::bar::Bar;

/// How much traded at each price, in rows from the lowest up.
#[derive(Clone, Debug, PartialEq)]
pub struct VolumeProfile {
    pub low: f64,
    /// How high a row is.
    pub step: f64,
    /// Volume of the bars that rose, and of those that fell.
    pub up: Vec<f64>,
    pub down: Vec<f64>,
    /// The row with the most, and the rows around it that hold the value area.
    pub most: usize,
    pub value: (usize, usize),
}

/// None when the bars have no height to divide. `area` is in percent.
pub fn volume_profile(bars: &[Bar], rows: usize, area: f64) -> Option<VolumeProfile> {
    let low = bars.iter().map(|c| c.low).fold(f64::INFINITY, f64::min);
    let high = bars.iter().map(|c| c.high).fold(f64::NEG_INFINITY, f64::max);
    if high.partial_cmp(&low) != Some(std::cmp::Ordering::Greater) || rows == 0 {
        return None;
    }
    let step = (high - low) / rows as f64;
    let (mut up, mut down) = (vec![0.0; rows], vec![0.0; rows]);
    for c in bars {
        let side = if c.close >= c.open { &mut up } else { &mut down };
        let span = c.high - c.low;
        let row = |price: f64| (((price - low) / step).floor() as usize).min(rows - 1);
        let (first, last) = (row(c.low), row(c.high));
        if span == 0.0 {
            side[first] += c.volume;
            continue;
        }
        for (r, held) in side.iter_mut().enumerate().take(last + 1).skip(first) {
            let bottom = low + r as f64 * step;
            let overlap = c.high.min(low + (r + 1) as f64 * step) - c.low.max(bottom);
            *held += c.volume * overlap.max(0.0) / span;
        }
    }
    let total: Vec<f64> = up.iter().zip(&down).map(|(a, b)| a + b).collect();
    let most = (1..rows).fold(0, |best, r| if total[r] > total[best] { r } else { best });
    let wanted = total.iter().sum::<f64>() * area / 100.0;
    let (mut a, mut b, mut covered) = (most, most, total[most]);
    while covered < wanted && (a > 0 || b < rows - 1) {
        let below = if a > 0 { total[a - 1] } else { -1.0 };
        let above = if b < rows - 1 { total[b + 1] } else { -1.0 };
        if above >= below {
            b += 1;
            covered += above;
        } else {
            a -= 1;
            covered += below;
        }
    }
    Some(VolumeProfile { low, step, up, down, most, value: (a, b) })
}
