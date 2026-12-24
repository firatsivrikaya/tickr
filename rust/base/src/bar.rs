use crate::date::Time;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bar {
    pub time: Time,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    /// What buyers took of the volume. NaN where the source doesn't say.
    pub bought: f64,
}
