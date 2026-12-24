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

/// Writes a number the way JavaScript's `toFixed` does: from its exact value, halves going away from zero.
pub fn fixed(v: f64, digits: usize) -> String {
    if !v.is_finite() || v.abs() >= 1e21 {
        return number_text(v);
    }
    let v = if v == 0.0 { 0.0 } else { v };
    // A half that is exact ends right after its 5, so a few more digits tell it from one that only looks like it.
    let longer = format!("{v:.*}", digits + 30);
    let (kept, rest) = longer.split_at(longer.len() - 30);
    if !(rest.starts_with('5') && rest[1..].bytes().all(|b| b == b'0')) {
        return format!("{v:.digits$}");
    }
    let mut out: Vec<u8> = kept.trim_end_matches('.').bytes().collect();
    let first = usize::from(out[0] == b'-');
    let mut i = out.len();
    loop {
        if i == first {
            out.insert(first, b'1');
            break;
        }
        i -= 1;
        match out[i] {
            b'9' => out[i] = b'0',
            b'.' => {}
            _ => {
                out[i] += 1;
                break;
            }
        }
    }
    String::from_utf8(out).unwrap_or_default()
}

/// The nearest whole number, halves going up as in JavaScript's `Math.round`.
pub fn round(v: f64) -> f64 {
    let down = v.floor();
    if v - down >= 0.5 { down + 1.0 } else { down }
}

/// How many decimals a price of this size is shown with.
pub fn price_precision(price: f64) -> usize {
    match price.abs() {
        p if p == 0.0 || !p.is_finite() || p >= 10.0 => 2,
        p if p >= 1.0 => 4,
        p => ((-p.log10()).ceil() as usize + 3).min(10),
    }
}

/// Digits before the point in groups of three.
pub fn grouped(text: &str) -> String {
    let (sign, digits) = text.strip_prefix('-').map_or(("", text), |rest| ("-", rest));
    let (whole, rest) = digits.split_at(digits.find('.').unwrap_or(digits.len()));
    let mut out = sign.to_string();
    for (k, c) in whole.chars().enumerate() {
        if k > 0 && (whole.len() - k).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out + rest
}

/// A price with so many digits after the point.
pub fn format_price(price: f64, digits: usize) -> String {
    if !price.is_finite() {
        return "—".to_string();
    }
    let is_nothing = price.abs() < 0.5 * 10_f64.powi(-(digits as i32));
    grouped(&fixed(if is_nothing { 0.0 } else { price }, digits))
}
