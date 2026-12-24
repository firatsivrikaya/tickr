/// The digits of `v` rounded half away from zero to `count` significant ones, and the power of ten of the first. What is
/// rounded is the number as written, so 138.8725 goes up although its binary form lies just below.
fn significant(v: f64, count: usize) -> (Vec<u8>, i32) {
    let written = format!("{:e}", v.abs());
    let (digits, power) = written.split_once('e').unwrap_or((&written, "0"));
    let mut power: i32 = power.parse().unwrap_or(0);
    let mut all: Vec<u8> = digits.bytes().filter(u8::is_ascii_digit).map(|b| b - b'0').collect();
    all.resize(all.len().max(count + 1), 0);
    let mut kept = all[..count].to_vec();
    if all[count] >= 5 {
        let mut i = count;
        loop {
            if i == 0 {
                kept.insert(0, 1);
                kept.pop();
                power += 1;
                break;
            }
            i -= 1;
            if kept[i] < 9 {
                kept[i] += 1;
                break;
            }
            kept[i] = 0;
        }
    }
    (kept, power)
}

fn plain(negative: bool, digits: &[u8], power: i32) -> String {
    let used = digits.iter().rposition(|d| *d != 0).map_or(1, |i| i + 1);
    let digit = |i: i32| if (0..used as i32).contains(&i) { char::from(b'0' + digits[i as usize]) } else { '0' };
    let mut out = String::new();
    if negative {
        out.push('-');
    }
    for place in (0..=power.max(0)).rev() {
        out.push(digit(power - place));
        if place > 0 && place % 3 == 0 {
            out.push(',');
        }
    }
    let last = used as i32 - 1;
    if last > power {
        out.push('.');
        for i in power + 1..=last {
            out.push(digit(i));
        }
        if power < -1 {
            let zeros = "0".repeat((-1 - power) as usize);
            let point = out.find('.').unwrap_or(0) + 1;
            let shown: String = (0..=last).map(digit).collect();
            out.truncate(point);
            out.push_str(&zeros);
            out.push_str(&shown);
        }
    }
    out
}

/// A price in at most six significant digits, as people read it.
pub fn price_text(v: f64) -> String {
    if !v.is_finite() {
        return if v.is_nan() {
            "NaN"
        } else if v > 0.0 {
            "∞"
        } else {
            "-∞"
        }
        .to_string();
    }
    let (digits, power) = significant(v, 6);
    plain(v < 0.0, &digits, power)
}

fn hundredths(v: f64) -> String {
    let written = format!("{}", v.abs());
    let (whole, part) = written.split_once('.').unwrap_or((&written, ""));
    let part = format!("{part:0<3}");
    let whole: f64 = whole.parse().unwrap_or(0.0);
    let cents: f64 = part[..2].parse().unwrap_or(0.0);
    let up = part.as_bytes()[2] >= b'5';
    let total = whole * 100.0 + cents + if up { 1.0 } else { 0.0 };
    crate::common::text(total / 100.0)
}

/// `1.23K`, `45.6M`.
pub fn compact(v: f64) -> String {
    let sign = if v < 0.0 { "-" } else { "" };
    let mut size = v.abs();
    let names = ["", "K", "M", "B", "T"];
    let mut k = 0;
    while k + 1 < names.len() && (size * 100.0).round() / 100.0 >= 1000.0 {
        size /= 1000.0;
        k += 1;
    }
    format!("{sign}{}{}", hundredths(size), names[k])
}

#[cfg(test)]
mod tests {
    use super::{compact, price_text};

    #[test]
    fn prices_and_volumes_read_as_people_write_them() {
        let prices = [
            (0.0, "0"),
            (1.0, "1"),
            (1234.5, "1,234.5"),
            (27408.567, "27,408.6"),
            (1234567.891, "1,234,570"),
            (0.00001234567, "0.0000123457"),
            (-3.22, "-3.22"),
            (100.0625, "100.063"),
            (138.8725, "138.873"),
            (999999.6, "1,000,000"),
            (0.5, "0.5"),
            (0.05, "0.05"),
        ];
        for (v, want) in prices {
            assert_eq!(price_text(v), want);
        }
        for (v, want) in
            [(0.0, "0"), (999.0, "999"), (1234.0, "1.23K"), (45_600_000.0, "45.6M"), (999_999.0, "1M"), (2.5e9, "2.5B")]
        {
            assert_eq!(compact(v), want);
        }
    }
}
