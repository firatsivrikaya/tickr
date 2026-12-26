//! Hours in which alerts fire without making a sound.

use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::zone::Zone;

const DAY_MINUTES: i64 = 1440;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Quiet {
    /// Times of day, as `22:00`.
    pub from: String,
    pub to: String,
    pub zone: String,
}

/// Minutes since midnight.
fn minutes(clock: &str) -> Option<i64> {
    let (hour, minute) = clock.split_once(':')?;
    let is_plain = |t: &str| t.len() == 2 && t.bytes().all(|b| b.is_ascii_digit());
    if !is_plain(hour) || !is_plain(minute) {
        return None;
    }
    let (hour, minute): (i64, i64) = (hour.parse().ok()?, minute.parse().ok()?);
    (hour < 24 && minute < 60).then_some(hour * 60 + minute)
}

impl Quiet {
    pub fn read(v: &Json) -> Option<Quiet> {
        let text = |key: &str| v.get(key).text().map(str::to_string);
        let own = Quiet { from: text("from")?, to: text("to")?, zone: text("zone")? };
        let is_apart = minutes(&own.from)? != minutes(&own.to)?;
        (is_apart && Zone::known(&own.zone).is_some()).then_some(own)
    }

    pub fn json(&self) -> Json {
        object! { "from" => self.from.as_str(), "to" => self.to.as_str(), "zone" => self.zone.as_str() }
    }

    pub fn is_at(&self, now: Time) -> bool {
        let (Some(from), Some(to)) = (minutes(&self.from), minutes(&self.to)) else { return false };
        let clock = Zone::named(&self.zone).clock(now);
        let since = (clock.hour() * 60 + clock.minute() - from).rem_euclid(DAY_MINUTES);
        since < (to - from).rem_euclid(DAY_MINUTES)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tickr_base::date::{HOUR, MINUTE};

    fn night() -> Quiet {
        Quiet { from: "22:00".into(), to: "07:00".into(), zone: "Europe/Istanbul".into() }
    }

    #[test]
    fn runs_over_midnight_in_its_own_time_zone() {
        // Istanbul is three hours ahead.
        let at = |hour: i64, minute: i64| (hour - 3).rem_euclid(24) * HOUR + minute * MINUTE + 20_813 * 24 * HOUR;
        let times = [(21, 59), (22, 0), (2, 0), (6, 59), (7, 0)];
        assert_eq!(times.map(|(h, m)| night().is_at(at(h, m))), [false, true, true, true, false]);
        let noon = Quiet { from: "12:00".into(), to: "13:00".into(), ..night() };
        assert!(noon.is_at(at(12, 15)) && !noon.is_at(at(13, 0)));
    }

    #[test]
    fn refuses_what_it_cannot_use() {
        assert_eq!(Quiet::read(&night().json()), Some(night()));
        let bad = [
            Quiet { from: "25:00".into(), ..night() },
            Quiet { to: "22:00".into(), ..night() },
            Quiet { to: "7:00".into(), ..night() },
            Quiet { zone: "Nowhere/None".into(), ..night() },
        ];
        assert!(bad.iter().all(|q| Quiet::read(&q.json()).is_none()));
        assert_eq!(Quiet::read(&Json::Null), None);
    }
}
