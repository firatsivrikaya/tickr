use crate::common::with_common_inputs;
use crate::def::Def;
use crate::{averages, levels, momentum, outside, trend, volatility, volume};
use std::sync::LazyLock;

pub const POPULAR: [&str; 8] = ["ema", "sma", "vwap", "bb", "supertrend", "rsi", "macd", "atr"];

static BUILT_IN: LazyLock<Vec<Def>> = LazyLock::new(|| {
    [averages::all(), trend::all(), momentum::all(), volume::all(), volatility::all(), levels::all(), outside::all()]
        .into_iter()
        .flatten()
        .map(with_common_inputs)
        .collect()
});

pub fn built_in() -> &'static [Def] {
    &BUILT_IN
}

pub fn find(id: &str) -> Option<&'static Def> {
    BUILT_IN.iter().find(|d| d.id == id)
}
