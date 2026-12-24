//! How bars and dates are written between the server and whoever asks it.

use tickr_base::bar::Bar;
use tickr_base::date::{DAY, Date, Time};
use tickr_base::json::Json;
use tickr_base::object;

pub fn bar_json(b: &Bar) -> Json {
    object! { "t" => b.time, "o" => b.open, "h" => b.high, "l" => b.low, "c" => b.close, "v" => b.volume }
}

pub fn bars_json(bars: &[Bar]) -> Json {
    Json::List(bars.iter().map(bar_json).collect())
}

pub fn read_bar(v: &Json) -> Option<Bar> {
    let at = |key| v.get(key).number().filter(|n| n.is_finite());
    let (open, high, low, close) = (at("o")?, at("h")?, at("l")?, at("c")?);
    Some(Bar { time: at("t")? as Time, open, high, low, close, volume: at("v")?, bought: f64::NAN })
}

/// None when one of them isn't a bar.
pub fn read_bars(v: &Json) -> Option<Vec<Bar>> {
    matches!(v, Json::List(_)).then(|| v.list().iter().map(read_bar).collect())?
}

/// Reads `2026-12-24T14:30:00.123Z`, also with a longer fraction, an offset, or just the date.
pub fn read_time(text: &str) -> Option<Time> {
    let day = Date::parse(text.get(..10)?)?.start();
    let rest = &text[10..];
    if rest.is_empty() {
        return Some(day);
    }
    let rest = rest.strip_prefix(['T', ' '])?;
    let at = rest.find(['Z', '+', '-']).unwrap_or(rest.len());
    let (clock, zone) = rest.split_at(at);
    let mut parts = clock.split(':');
    let hours: i64 = parts.next()?.parse().ok()?;
    let minutes: i64 = parts.next()?.parse().ok()?;
    let seconds: f64 = parts.next().map_or(Some(0.0), |s| s.parse().ok())?;
    let offset = match zone {
        "" | "Z" => 0,
        _ => {
            let digits = zone[1..].replace(':', "");
            let ahead = digits.get(..2)?.parse::<i64>().ok()? * 60 + digits.get(2..4)?.parse::<i64>().ok()?;
            if zone.starts_with('-') { -ahead } else { ahead }
        }
    };
    Some(day + (hours * 60 + minutes - offset) * 60_000 + (seconds * 1000.0) as i64)
}

/// `2026-12-24T14:30:00.123Z`, as JavaScript writes it.
pub fn time_text(t: Time) -> String {
    let past = t.rem_euclid(DAY);
    let (h, m, s) = (past / 3_600_000, past / 60_000 % 60, past / 1000 % 60);
    format!("{}T{h:02}:{m:02}:{s:02}.{:03}Z", Date::of(t), past % 1000)
}

pub fn day_text(t: Time) -> String {
    Date::of(t).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_read_and_written() {
        let t = 1_798_122_600_123;
        assert_eq!(time_text(t), "2026-12-24T14:30:00.123Z");
        let ways = ["2026-12-24T14:30:00.123456789Z", "2026-12-24T09:30:00.123-05:00", "2026-12-24T17:30:00.123+0300"];
        assert_eq!(ways.map(read_time), [Some(t); 3]);
        assert_eq!(read_time("2026-12-24"), Some(1_798_070_400_000));
        assert_eq!(read_time("2026-12-24T14:30Z"), Some(1_798_122_600_000));
        assert_eq!([read_time(""), read_time("2026-13-01"), read_time("2026-12-24Tx")], [None; 3]);
    }
}
