use tickr_base::number::{fixed, number_text, round};

const MAX_SAFE: f64 = 9_007_199_254_740_991.0;

/// A number as `str.tostring` writes it, by one of Pine's named formats or a pattern such as `#.##`.
pub fn number(v: f64, format: Option<&str>) -> String {
    if v.is_nan() {
        return "NaN".to_string();
    }
    match format {
        Some("percent") => format!("{}%", number_text(round(v * 100.0) / 100.0)),
        Some("volume") => volume(v),
        Some("mintick" | "price") => fixed(v, 2),
        Some(f) if f.ends_with('%') => format!("{}%", number(v * 100.0, Some(&f[..f.len() - 1]))),
        Some(f) if f.contains(['#', '0']) => by_pattern(v, f),
        _ if v.fract() == 0.0 && v.abs() <= MAX_SAFE => number_text(v),
        _ => number_text(round(v * 1e10) / 1e10),
    }
}

fn volume(v: f64) -> String {
    for (size, letter) in [(1e9, 'B'), (1e6, 'M'), (1e3, 'K')] {
        if v.abs() >= size {
            return format!("{}{letter}", fixed(v / size, 3));
        }
    }
    number_text(round(v * 1000.0) / 1000.0)
}

/// `0` is a decimal that is always written, `#` one that is left out when it is nothing.
fn by_pattern(v: f64, pattern: &str) -> String {
    let decimals = pattern.split('.').nth(1).unwrap_or("");
    let always = decimals.matches('0').count();
    let most = decimals.matches(['0', '#']).count();
    let rounded = fixed(v, most);
    if most == always {
        return rounded;
    }
    let trimmed = if rounded.contains('.') { rounded.trim_end_matches('0') } else { &rounded };
    let written = trimmed.split_once('.').map_or(0, |(_, part)| part.len());
    if written < always { fixed(v, always) } else { trimmed.trim_end_matches('.').to_string() }
}
