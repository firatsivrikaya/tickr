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
    // Whole numbers are most of what is written, and need none of the care that others do.
    if size < 1e15 && n.fract() == 0.0 {
        push_whole(out, n as i64);
        return;
    }
    // Any two numbers of at most fifteen digits are apart as floats too, so one that comes back whole from four decimals
    // is written by those, less the zeros at their end.
    let scaled = (size * 1e4).round();
    if size >= 1e-3 && scaled < 1e15 && scaled / 1e4 == size {
        if n < 0.0 {
            out.push('-');
        }
        push_scaled(out, scaled as u64);
        return;
    }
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

fn push_whole(out: &mut String, n: i64) {
    let mut digits = [0; 16];
    let (mut at, mut left) = (digits.len(), n.unsigned_abs());
    while left > 0 {
        at -= 1;
        digits[at] = b'0' + (left % 10) as u8;
        left /= 10;
    }
    if n < 0 {
        out.push('-');
    }
    out.extend(digits[at..].iter().map(|d| char::from(*d)));
}

/// Writes ten-thousandths.
fn push_scaled(out: &mut String, n: u64) {
    if n < 10_000 {
        out.push('0');
    } else {
        push_whole(out, (n / 10_000) as i64);
    }
    out.push('.');
    let mut left = n % 10_000;
    let mut unit = 1000;
    while left > 0 {
        out.push(char::from(b'0' + (left / unit) as u8));
        left %= unit;
        unit /= 10;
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
    if let Some(quick) = fixed_quickly(v, digits) {
        return quick;
    }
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

/// The same for all but the largest numbers and the longest fractions, by counting in units of the last digit. What the
/// multiplication rounds away is known exactly, so a half is told from what only looks like one.
fn fixed_quickly(v: f64, digits: usize) -> Option<String> {
    const POWERS: [f64; 13] = [1.0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12];
    let power = *POWERS.get(digits)?;
    let size = v.abs();
    let units = size * power;
    // Under this every quarter has a number of its own, and so has the difference to a half.
    if units >= 1e15 || size < 1e-200 && size > 0.0 {
        return None;
    }
    let lost = size.mul_add(power, -units);
    let whole = units.floor();
    let past_half = (units - whole - 0.5) + lost;
    let count = whole as u64 + u64::from(past_half >= 0.0);
    let sign = if v < 0.0 { "-" } else { "" };
    if digits == 0 {
        return Some(format!("{sign}{count}"));
    }
    let unit = power as u64;
    Some(format!("{sign}{}.{:0digits$}", count / unit, count % unit))
}

/// Writes a number the way JavaScript's `Intl.NumberFormat` does, but for the commas: rounding the shortest decimal that
/// names it, so that 1.005 becomes 1.01 although the number itself is a little less.
pub fn rounded(v: f64, digits: usize) -> String {
    let text = format!("{v}");
    let past = text.len() - text.find('.').map_or(text.len(), |at| at + 1);
    if past <= digits || !text[..text.len() - past + digits + 1].ends_with('5') {
        return format!("{v:.digits$}");
    }
    // What is cut off begins with a 5, so it goes up. A little more than it is makes sure of that.
    format!("{:.digits$}", v + (0.01 * 10_f64.powi(-(digits as i32))).copysign(v))
}

/// A count in thousands or more, with at most so many digits after the point.
pub fn compact(n: f64, digits: usize) -> String {
    let mut n = n;
    for unit in ["", "K", "M", "B"] {
        let text = rounded(n, digits);
        if text.parse::<f64>().is_ok_and(|n| n.abs() < 1000.0) {
            return trimmed(&text).to_string() + unit;
        }
        n /= 1000.0;
    }
    trimmed(&rounded(n, digits)).to_string() + "T"
}

/// Digits without the zeros at their end that say nothing.
pub fn trimmed(text: &str) -> &str {
    if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.') } else { text }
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
    grouped(&rounded(if is_nothing { 0.0 } else { price }, digits))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn halves_are_told_by_the_shortest_decimal() {
        let all = [(1.005, 2), (102.535, 2), (-1.005, 2), (2.5, 0), (3.5, 0), (999.995, 2), (0.45, 1), (12.0, 2)];
        let texts = ["1.01", "102.54", "-1.01", "3", "4", "1000.00", "0.5", "12.00"];
        assert_eq!(all.map(|(v, digits)| rounded(v, digits)), texts);
        assert_eq!([0.0, 950.0, 999.96, 1450.0, 1.26e6].map(|v| compact(v, 1)), ["0", "950", "1K", "1.5K", "1.3M"]);
        assert_eq!([1234.0, 45_600_000.0, 999_999.0, 2.5e9].map(|v| compact(v, 2)), ["1.23K", "45.6M", "1M", "2.5B"]);
    }

    #[test]
    fn the_quick_ways_write_what_the_careful_one_does() {
        let mut seed = 9_u64;
        for k in 0..2_000_000 {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            let whole = (seed >> 20) as f64;
            let v = match k % 4 {
                0 => whole / 10_f64.powi((seed % 13) as i32),
                1 => ((seed >> 40) as f64 / 1e4) * if seed & 1 == 0 { 1.0 } else { -1.0 },
                2 => (seed >> 44) as f64 / 100.0 + 1.37,
                _ => f64::from((seed >> 33) as u32),
            };
            if (1e-6..1e21).contains(&v.abs()) {
                assert_eq!(number_text(v), format!("{v}"));
            }
        }
    }
}

#[cfg(test)]
mod quick_tests {
    use super::*;

    /// The long way, digit by digit from the exact value.
    fn slowly(v: f64, digits: usize) -> String {
        let longer = format!("{v:.*}", digits + 60);
        let (kept, rest) = longer.split_at(longer.len() - 60);
        let is_half = rest.starts_with('5') && rest[1..].bytes().all(|b| b == b'0');
        let up = v + 0.25 * 10_f64.powi(-(digits as i32)) * v.signum();
        if is_half {
            format!("{up:.digits$}")
        } else {
            drop(kept.to_string());
            format!("{v:.digits$}")
        }
    }

    #[test]
    fn the_quick_way_gives_the_same_digits() {
        let mut seed = 7_u64;
        let mut next = || {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            seed >> 11
        };
        for k in 0..200_000 {
            let v = match k % 4 {
                0 => (next() % 2_000_001) as f64 / 1000.0,
                1 => (next() % 100_000) as f64 / 8.0,
                2 => next() as f64 / (1_u64 << (next() % 53)) as f64,
                _ => -((next() % 1_000_000) as f64) * 0.005,
            };
            for digits in [0, 1, 2, 4, 8] {
                if let Some(quick) = fixed_quickly(v, digits) {
                    assert_eq!(quick, slowly(v, digits), "{v} with {digits}");
                }
            }
        }
        assert_eq!(
            (fixed(1.005, 2), fixed(2.5, 0), fixed(-1.5, 0), fixed(-0.001, 2)),
            ("1.00".into(), "3".into(), "-2".into(), "-0.00".into())
        );
    }
}
