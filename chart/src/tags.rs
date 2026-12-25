use tickr_study::color::Color;

pub const TAG_HEIGHT: f64 = 18.0;
pub const COUNTDOWN_HEIGHT: f64 = 13.0;

/// A price written beside the scale.
#[derive(Clone, Debug, PartialEq)]
pub struct Tag {
    pub text: String,
    pub y: f64,
    pub back: Color,
    /// Written under it, such as the time left.
    pub sub: Option<String>,
    /// Written beside it, on the chart.
    pub side: Option<String>,
}

impl Tag {
    fn height(&self) -> f64 {
        TAG_HEIGHT + if self.sub.is_some() { COUNTDOWN_HEIGHT } else { 0.0 }
    }
}

/// Moves tags apart so that none covers another. The one at `pinned` stays, or else the highest.
pub fn spread(tags: &mut [Tag], pinned: Option<usize>, top: f64, bottom: f64) {
    let highest = || (0..tags.len()).min_by(|a, b| tags[*a].y.total_cmp(&tags[*b].y));
    let Some(anchor) = pinned.or_else(highest) else {
        return;
    };
    let (y, height) = (tags[anchor].y, tags[anchor].height());
    let half = TAG_HEIGHT / 2.0;
    let mut order: Vec<usize> = (0..tags.len()).filter(|k| *k != anchor).collect();
    order.sort_by(|a, b| tags[*a].y.total_cmp(&tags[*b].y));
    let (above, below): (Vec<usize>, Vec<usize>) = order.iter().partition(|k| tags[**k].y < y);
    // From the anchor outwards, those at one height in the order they came.
    let mut above = above;
    above.sort_by(|a, b| tags[*b].y.total_cmp(&tags[*a].y));
    let mut edge = y - half;
    for k in above {
        let t = &mut tags[k];
        t.y = t.y.min(edge - t.height() + half);
        edge = t.y - half;
    }
    edge = y - half + height;
    for k in below {
        let t = &mut tags[k];
        t.y = t.y.max(edge + half);
        edge = t.y - half + t.height();
    }
    for k in order {
        let t = &mut tags[k];
        t.y = t.y.max(top + half).min(bottom - t.height() + half);
    }
}
