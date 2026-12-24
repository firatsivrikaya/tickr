use std::fmt::Write;

/// Writes a number the way JavaScript's `String(n)` does.
pub fn push_number(out: &mut String, n: f64) {
    if n.is_nan() {
        out.push_str("NaN");
        return;
    }
    if n.is_infinite() {
        out.push_str(if n > 0.0 { "Infinity" } else { "-Infinity" });
        return;
    }
    if n == 0.0 {
        out.push('0');
        return;
    }
    let size = n.abs();
    if (1e-6..1e21).contains(&size) {
        let _ = write!(out, "{n}");
        return;
    }
    let text = format!("{n:e}");
    match text.split_once('e') {
        Some((digits, power)) if !power.starts_with('-') => {
            let _ = write!(out, "{digits}e+{power}");
        }
        _ => out.push_str(&text),
    }
}

pub fn number_text(n: f64) -> String {
    let mut out = String::new();
    push_number(&mut out, n);
    out
}

/// The larger of two, or NaN when either is, unlike `f64::max`.
pub fn larger(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}

/// The smaller of two, or NaN when either is, unlike `f64::min`.
pub fn smaller(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.min(b) }
}
