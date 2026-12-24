use crate::read::{number, object, optional, short_text};
use tickr_base::json::Json;
use tickr_base::number::{number_text, round};

/// Tells of a bad day: the whole portfolio down by so many dollars, or any holding moved by so many percent.
#[derive(Clone, Debug, PartialEq)]
pub struct PortfolioAlert {
    pub loss_over: Option<f64>,
    pub move_over: Option<f64>,
    pub active: bool,
    pub created: f64,
    pub message: Option<String>,
}

/// A threshold that may be null, but has to be there.
fn threshold(v: &Json, key: &str) -> Option<Option<f64>> {
    match v.get(key) {
        Json::Null => v.has(key).then_some(None),
        v => number(v).filter(|n| *n > 0.0).map(Some),
    }
}

impl PortfolioAlert {
    pub fn read(v: &Json) -> Option<PortfolioAlert> {
        let (loss_over, move_over) = (threshold(v, "lossOver")?, threshold(v, "moveOver")?);
        let message = optional(v, "message", |v| short_text(v, 500))?.filter(|m| !m.is_empty());
        let (active, created) = (v.get("active").bool()?, number(v.get("created"))?);
        let any = loss_over.is_some() || move_over.is_some();
        any.then_some(PortfolioAlert { loss_over, move_over, active, created, message })
    }

    pub fn json(&self) -> Json {
        object(vec![
            ("lossOver", Some(self.loss_over.into())),
            ("moveOver", Some(self.move_over.into())),
            ("active", Some(self.active.into())),
            ("created", Some(self.created.into())),
            ("message", self.message.clone().map(Json::from)),
        ])
    }

    pub fn describe(&self) -> String {
        let loss = self.loss_over.map(|v| format!("Day loss over {}", dollars(v)));
        let moved = self.move_over.map(|v| format!("any holding ±{}%", number_text(v)));
        loss.into_iter().chain(moved).collect::<Vec<_>>().join(" · ")
    }
}

/// `−$1,235`, in whole dollars.
pub fn dollars(v: f64) -> String {
    let whole = number_text(round(v).abs());
    let mut out = String::new();
    for (k, c) in whole.chars().enumerate() {
        if k > 0 && (whole.len() - k).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    format!("{}${out}", if v < 0.0 { "−" } else { "" })
}

pub fn signed_dollars(v: f64) -> String {
    if v > 0.0 { format!("+{}", dollars(v)) } else { dollars(v) }
}
