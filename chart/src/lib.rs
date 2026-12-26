//! The chart: what it shows, how a person moves it, and the marks it is drawn with. It never touches a window.

mod bars;
mod candles;
pub mod chart;
pub mod drawing;
pub mod format;
pub mod hand;
pub mod layers;
pub mod look;
mod marks;
mod moments;
pub mod options;
pub mod paint;
pub mod price_bars;
pub mod running;
pub mod saved;
pub mod scales;
mod script;
mod shapes;
pub mod sheet;
pub mod studies;
mod tags;
pub mod tell;
pub mod touch;

pub use tickr_marks as canvas;
