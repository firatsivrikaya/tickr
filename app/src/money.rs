//! Amounts of money, as they are written and read.

use tickr_base::color::Color;
use tickr_base::number::{fixed, grouped, number_text, rounded};
use tickr_ui::Palette;

/// An amount with two digits and no currency.
pub fn plain(v: f64) -> String {
    let text = grouped(&rounded(v.abs(), 2));
    if v < 0.0 { format!("-{text}") } else { text }
}

pub fn money(v: f64) -> String {
    if !v.is_finite() {
        return "—".to_string();
    }
    format!("{}${}", if v < 0.0 { "−" } else { "" }, grouped(&rounded(v.abs(), 2)))
}

pub fn cents(v: f64) -> f64 {
    let c = tickr_base::number::round(v * 100.0) / 100.0;
    if c == 0.0 || c.is_nan() { 0.0 } else { c }
}

pub fn signed_money(v: f64) -> String {
    format!("{}{}", if cents(v) > 0.0 { "+" } else { "" }, money(cents(v)))
}

/// Which colour a gain or a loss has. None for one that rounds to nothing.
pub fn tone(p: &Palette, v: f64) -> Option<Color> {
    let c = cents(v);
    (c != 0.0).then(|| p.change(c))
}

pub fn precise(v: f64, digits: i32) -> f64 {
    format!("{v:.*e}", (digits - 1).max(0) as usize).parse().unwrap_or(v)
}

pub fn quantity(q: f64) -> String {
    number_text(precise(q.abs(), 8))
}

pub fn percent(v: f64) -> String {
    if v.is_finite() { format!("{}{}%", if v > 0.0 { "+" } else { "" }, fixed(v, 2)) } else { "—".to_string() }
}

/// Reads an amount with a comma or a dot before its decimals. NaN for what isn't one.
pub fn read_decimal(text: &str) -> f64 {
    let kept = |c: &char| !c.is_whitespace() && !matches!(c, '\u{a0}' | '\'' | '’');
    let mut s: String = text.trim().chars().filter(kept).collect();
    match (s.rfind(','), s.rfind('.')) {
        (Some(comma), Some(dot)) if comma > dot => s = s.replace('.', "").replacen(',', ".", 1),
        (Some(_), Some(_)) => s = s.replace(',', ""),
        _ if s.matches([',', '.']).count() > 1 => s = s.replace([',', '.'], ""),
        _ => s = s.replace(',', "."),
    }
    let is_number = !s.is_empty() && !s.ends_with('.') && s.chars().all(|c| c.is_ascii_digit() || c == '.');
    let is_single = s.matches('.').count() <= 1;
    if is_number && is_single { s.parse().unwrap_or(f64::NAN) } else { f64::NAN }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decimals_are_read_with_a_comma_or_a_dot() {
        let same = [
            ("212,71", 212.71),
            (" 212.71 ", 212.71),
            ("1.234,56", 1234.56),
            ("1,234.56", 1234.56),
            ("1 234,5", 1234.5),
            ("1.234.567", 1_234_567.0),
            (",5", 0.5),
            ("5", 5.0),
        ];
        for (text, value) in same {
            assert_eq!(read_decimal(text), value, "{text}");
        }
        for bad in ["", "abc", "12a", "-5", "1,2,3.4.5", "$212"] {
            assert!(read_decimal(bad).is_nan(), "{bad}");
        }
    }

    #[test]
    fn amounts_are_written_with_their_sign() {
        assert_eq!(
            (money(-1234.5), signed_money(0.004), signed_money(12.0)),
            ("−$1,234.50".into(), "$0.00".into(), "+$12.00".into())
        );
        assert_eq!(quantity(-0.300_000_000_000_04), "0.3");
    }
}
