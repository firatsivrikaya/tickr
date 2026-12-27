//! What the app and its server both work with: alerts, paper trading, the portfolio and its trades, and settings.

pub mod alerts;
pub mod black_scholes;
pub mod journal;
pub mod news_alert;
pub mod paper;
pub mod portfolio;
pub mod portfolio_alert;
pub mod quiet;
mod read;
pub mod settings;
pub mod spans;
pub mod strategy;
pub mod trades;

/// Names a script by what it says, so that an alert knows the one it was made with.
pub fn hash_script(source: &str) -> String {
    let (mut a, mut b) = (0x811c_9dc5_u32, 0x2545_f491_u32);
    for c in source.encode_utf16().map(u32::from) {
        a = (a ^ c).wrapping_mul(0x0100_0193);
        b = (b ^ c).wrapping_mul(0x5bd1_e995);
        b ^= b >> 15;
    }
    format!("{a:08x}{b:08x}")
}

pub fn is_script_hash(text: &str) -> bool {
    text.len() == 16 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub const MAX_SCRIPT_LENGTH: usize = 200_000;
