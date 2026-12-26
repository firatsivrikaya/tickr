use crate::date::{DAY, Date, HOUR, MINUTE, SECOND, Time, weekday};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

/// The compiled table of a zone, by a name that is safe to look for.
#[cfg(not(windows))]
fn table_of(name: &str) -> Option<Vec<u8>> {
    std::fs::read(format!("/usr/share/zoneinfo/{name}")).ok()
}

/// Windows has none, so every zone comes along, as `zones.sh` lays them out.
#[cfg(any(windows, test))]
fn bundled(name: &str) -> Option<Vec<u8>> {
    let mut rest: &[u8] = include_bytes!("../zones.bin");
    loop {
        let (own, after) = rest.split_at_checked(1 + usize::from(*rest.first()?))?;
        let (size, after) = after.split_first_chunk::<2>()?;
        let (table, after) = after.split_at_checked(usize::from(u16::from_be_bytes(*size)))?;
        if &own[1..] == name.as_bytes() {
            return Some(table.to_vec());
        }
        rest = after;
    }
}

#[cfg(windows)]
use bundled as table_of;

#[cfg(windows)]
fn local_name() -> Option<String> {
    iana_time_zone::get_timezone().ok()
}

#[cfg(not(windows))]
fn local_name() -> Option<String> {
    let path = std::fs::read_link("/etc/localtime").ok()?;
    path.to_str()?.split_once("zoneinfo/").map(|(_, name)| name.to_string())
}

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/// A day in the rule that a zone follows after its last listed change: the n-th such weekday of a month.
#[derive(Clone, Copy, Debug)]
struct Turn {
    month: i64,
    week: i64,
    weekday: i64,
    /// Milliseconds after midnight, by the clock before the change.
    at: Time,
}

#[derive(Clone, Copy, Debug)]
struct Rule {
    standard: Time,
    /// Summer time's offset, and when it starts and ends.
    summer: Option<(Time, Turn, Turn)>,
}

/// A zone's changes, as its file lists them.
#[derive(Debug)]
pub struct Table {
    /// When each offset starts, oldest first.
    changes: Vec<(Time, Time)>,
    first: Time,
    rule: Option<Rule>,
}

/// A clock somewhere in the world.
#[derive(Clone, Debug)]
pub enum Zone {
    Fixed(Time),
    Listed(Arc<Table>),
}

static LISTED: LazyLock<Mutex<HashMap<String, Zone>>> = LazyLock::new(Mutex::default);

impl Turn {
    fn moment(self, year: i64) -> Time {
        let first = Date { year, month: self.month, day: 1 }.days();
        let mut day = first + (self.weekday - weekday(first)).rem_euclid(7) + 7 * (self.week - 1);
        let next = Date { year, month: self.month + 1, day: 1 }.days();
        while day >= next {
            day -= 7;
        }
        day * DAY + self.at
    }

    /// Reads `M3.2.0/2`.
    fn read(text: &str) -> Option<Turn> {
        let (date, at) = text.split_once('/').map_or((text, 2 * HOUR), |(d, t)| (d, clock(t).unwrap_or(2 * HOUR)));
        let mut parts = date.strip_prefix('M')?.split('.').map(|p| p.parse::<i64>().ok());
        Some(Turn { month: parts.next()??, week: parts.next()??, weekday: parts.next()??, at })
    }
}

/// Reads `-5`, `5:30` or `+01:00:00`.
fn clock(text: &str) -> Option<Time> {
    let (sign, digits) = match text.as_bytes().first()? {
        b'-' => (-1, &text[1..]),
        b'+' => (1, &text[1..]),
        _ => (1, text),
    };
    let mut total = 0;
    for (part, size) in digits.split(':').zip([HOUR, MINUTE, SECOND]) {
        total += part.parse::<i64>().ok()? * size;
    }
    Some(sign * total)
}

impl Rule {
    /// Reads `EST5EDT,M3.2.0,M11.1.0`, whose offsets count westwards.
    fn read(text: &str) -> Option<Rule> {
        fn name(text: &str) -> &str {
            text.strip_prefix('<')
                .and_then(|t| t.split_once('>'))
                .map_or_else(|| text.trim_start_matches(|c: char| c.is_ascii_alphabetic()), |(_, rest)| rest)
        }
        fn offset(text: &str) -> (Option<Time>, &str) {
            let end = text.find(|c: char| !(c.is_ascii_digit() || "+-:".contains(c))).unwrap_or(text.len());
            (clock(&text[..end]), &text[end..])
        }
        let mut parts = text.split(',');
        let (standard, rest) = offset(name(parts.next()?));
        let standard = -standard?;
        if rest.is_empty() {
            return Some(Rule { standard, summer: None });
        }
        let summer = offset(name(rest)).0.map_or(standard + HOUR, |west| -west);
        let (start, end) = (Turn::read(parts.next()?)?, Turn::read(parts.next()?)?);
        Some(Rule { standard, summer: Some((summer, start, end)) })
    }

    fn offset(&self, t: Time) -> Time {
        let Some((summer, start, end)) = self.summer else {
            return self.standard;
        };
        let year = Date::of(t + self.standard).year;
        let (start, end) = (start.moment(year) - self.standard, end.moment(year) - summer);
        let is_summer = if start < end { t >= start && t < end } else { t >= start || t < end };
        if is_summer { summer } else { self.standard }
    }
}

impl Table {
    /// Reads a compiled zone file (RFC 8536), whose second part has 64-bit times.
    fn read(file: &[u8]) -> Option<Table> {
        fn number(bytes: &[u8]) -> Option<i64> {
            match bytes.len() {
                4 => Some(i32::from_be_bytes(bytes.try_into().ok()?).into()),
                _ => Some(i64::from_be_bytes(bytes.try_into().ok()?)),
            }
        }
        fn counts(header: &[u8]) -> Option<[usize; 6]> {
            let mut out = [0; 6];
            for (k, count) in out.iter_mut().enumerate() {
                *count = usize::try_from(number(header.get(20 + 4 * k..24 + 4 * k)?)?).ok()?;
            }
            header.starts_with(b"TZif").then_some(out)
        }
        let size = |[utc, standard, leaps, times, kinds, letters]: [usize; 6], width: usize| {
            times * (width + 1) + kinds * 6 + letters + leaps * (width + 4) + standard + utc
        };
        let second = file.get(44 + size(counts(file)?, 4)..)?;
        let all = counts(second)?;
        let [_, _, _, times, kinds, _] = all;
        let body = second.get(44..)?;
        let offset = |kind: usize| -> Option<Time> {
            let from = times * 9 + kind * 6;
            Some(number(body.get(from..from + 4)?)? * SECOND)
        };
        let mut changes = Vec::with_capacity(times);
        for k in 0..times {
            let time = number(body.get(k * 8..k * 8 + 8)?)?;
            changes.push((time.saturating_mul(SECOND), offset(usize::from(*body.get(times * 8 + k)?))?));
        }
        let first = (0..kinds).find(|k| body.get(times * 9 + k * 6 + 4) == Some(&0)).unwrap_or(0);
        let footer = std::str::from_utf8(body.get(size(all, 8)..)?).ok()?;
        Some(Table { changes, first: offset(first)?, rule: Rule::read(footer.trim()) })
    }

    fn offset(&self, t: Time) -> Time {
        match self.changes.partition_point(|(from, _)| *from <= t) {
            0 => self.first,
            n if n == self.changes.len() => self.rule.map_or(self.changes[n - 1].1, |rule| rule.offset(t)),
            n => self.changes[n - 1].1,
        }
    }
}

/// Reads `UTC+5:30`, `GMT-3` or `UTC`.
fn fixed(text: &str) -> Option<Time> {
    let upper = text.to_ascii_uppercase();
    let rest = upper.strip_prefix("UTC").or_else(|| upper.strip_prefix("GMT"))?.trim_start();
    if rest.is_empty() {
        return Some(0);
    }
    let sign = if rest.starts_with('-') { -1 } else { 1 };
    let digits = rest.strip_prefix(['+', '-'])?;
    let (hours, minutes) = match digits.split_once(':') {
        Some((hours, minutes)) if minutes.len() == 2 => (hours, minutes),
        Some(_) => return None,
        None if digits.len() > 2 => digits.split_at(digits.len() - 2),
        None => (digits, "0"),
    };
    let numeral = |t: &str| (1..=2).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit());
    if !numeral(hours) || !numeral(minutes) {
        return None;
    }
    Some(sign * (hours.parse::<i64>().ok()? * HOUR + minutes.parse::<i64>().ok()? * MINUTE))
}

impl Zone {
    /// By an offset or a name such as `Europe/Istanbul`. One that isn't known reads as UTC.
    pub fn named(name: &str) -> Zone {
        let name = name.trim();
        if let Some(offset) = fixed(name) {
            return Zone::Fixed(offset);
        }
        let Ok(mut listed) = LISTED.lock() else {
            return Zone::Fixed(0);
        };
        if let Some(zone) = listed.get(name) {
            return zone.clone();
        }
        // A script picks the name, so it may only name a file inside the folder.
        let plain = name
            .split('/')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-+".contains(&b)));
        let table = if plain { table_of(name) } else { None };
        let zone =
            table.and_then(|file| Table::read(&file)).map_or(Zone::Fixed(0), |table| Zone::Listed(Arc::new(table)));
        if listed.len() < 1000 {
            listed.insert(name.to_string(), zone.clone());
        }
        zone
    }

    /// The same, but none for one that isn't known.
    pub fn known(name: &str) -> Option<Zone> {
        let zone = Zone::named(name);
        (!matches!(zone, Zone::Fixed(0)) || fixed(name.trim()).is_some()).then_some(zone)
    }

    /// What this machine's is called.
    pub fn local_name() -> String {
        let named = std::env::var("TZ").ok().filter(|name| !name.is_empty());
        let name = named.or_else(local_name).unwrap_or_default();
        name.trim_start_matches(':').to_string()
    }

    /// This machine's.
    pub fn local() -> Zone {
        Zone::named(&Zone::local_name())
    }

    /// How far its clock is ahead of UTC at a moment.
    pub fn offset(&self, t: Time) -> Time {
        match self {
            Zone::Fixed(offset) => *offset,
            Zone::Listed(table) => table.offset(t),
        }
    }

    pub fn clock(&self, t: Time) -> Clock {
        Clock(t + self.offset(t))
    }

    /// The moment its clock shows `wall`.
    pub fn moment(&self, wall: Time) -> Time {
        let first = wall - self.offset(wall);
        wall - self.offset(first)
    }
}

/// What a clock on a wall shows, as if it were UTC.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Clock(pub Time);

impl Clock {
    pub fn date(self) -> Date {
        Date::of(self.0)
    }

    /// 0 is Sunday.
    pub fn weekday(self) -> i64 {
        weekday(self.0.div_euclid(DAY))
    }

    fn within(self, whole: Time, part: Time) -> i64 {
        self.0.rem_euclid(whole) / part
    }

    pub fn hour(self) -> i64 {
        self.within(DAY, HOUR)
    }

    pub fn minute(self) -> i64 {
        self.within(HOUR, MINUTE)
    }

    pub fn second(self) -> i64 {
        self.within(MINUTE, SECOND)
    }

    pub fn millisecond(self) -> i64 {
        self.0.rem_euclid(SECOND)
    }

    /// Weeks start on Sunday and the first one holds the first of January.
    pub fn week(self) -> i64 {
        let start = Date { month: 1, day: 1, ..self.date() }.days();
        let days = self.0 as f64 / DAY as f64 - start as f64;
        (days / 7.0 + weekday(start) as f64 / 7.0).floor() as i64 + 1
    }
}

/// A moment by a pattern such as `yyyy-MM-dd HH:mm`.
pub fn format_time(t: Time, pattern: &str, zone: &Zone) -> String {
    let clock = zone.clock(t);
    let date = clock.date();
    let mut out = String::new();
    let mut rest = pattern;
    while let Some(c) = rest.chars().next() {
        if c == '\''
            && let Some(end) = rest[1..].find('\'')
        {
            out.push_str(if end == 0 { "'" } else { &rest[1..=end] });
            rest = &rest[end + 2..];
            continue;
        }
        let run = if "aZ".contains(c) { 1 } else { rest.chars().take_while(|x| *x == c).count() };
        let pad = |v: i64| format!("{v:0run$}");
        let month = MONTHS[(date.month - 1) as usize];
        let day = DAYS[clock.weekday() as usize];
        match c {
            'y' if run == 2 => out += &pad(date.year % 100),
            'y' => out += &pad(date.year),
            'M' if run >= 4 => out += month,
            'M' if run == 3 => out += &month[..3],
            'M' => out += &pad(date.month),
            'd' => out += &pad(date.day),
            'E' => out += if run >= 4 { day } else { &day[..3] },
            'H' => out += &pad(clock.hour()),
            'h' => out += &pad((clock.hour() + 11) % 12 + 1),
            'm' => out += &pad(clock.minute()),
            's' => out += &pad(clock.second()),
            'S' => out += &format!("{:03}", clock.millisecond())[..run.min(3)],
            'a' => out += if clock.hour() < 12 { "AM" } else { "PM" },
            'Z' => {
                let minutes = (clock.0 - t) / MINUTE;
                let sign = if minutes < 0 { '-' } else { '+' };
                out += &format!("{sign}{:02}{:02}", minutes.abs() / 60, minutes.abs() % 60);
            }
            _ => out.extend(std::iter::repeat_n(c, run)),
        }
        rest = &rest[run * c.len_utf8()..];
    }
    out
}

/// Whether a moment is in a session such as `0930-1600:23456`. One that can't be read holds every moment.
pub fn in_session(t: Time, session: &str, zone: &Zone) -> bool {
    let text: String = session.chars().filter(|c| !c.is_whitespace()).collect();
    let mut halves = text.split(':');
    let spans = halves.next().unwrap_or("");
    let days = halves.next().filter(|d| !d.is_empty());
    let on = |weekday: i64| days.is_none_or(|d| d.contains(char::from(b'1' + weekday as u8)));
    let clock = zone.clock(t);
    let minute = clock.hour() * 60 + clock.minute();
    let (today, yesterday) = (clock.weekday(), (clock.weekday() + 6) % 7);
    let spans = if spans.eq_ignore_ascii_case("24x7") { "0000-0000" } else { spans };
    let mut inside = false;
    for span in spans.split(',') {
        let Some((from, to)) = span_minutes(span) else {
            return true;
        };
        inside |= if from < to {
            minute >= from && minute < to && on(today)
        } else {
            (minute >= from && on(today)) || (minute < to && on(yesterday))
        };
    }
    inside
}

fn span_minutes(span: &str) -> Option<(i64, i64)> {
    let (from, to) = span.split_once('-')?;
    let minutes = |t: &str| {
        let whole = t.len() == 4 && t.bytes().all(|b| b.is_ascii_digit());
        whole.then(|| t[..2].parse::<i64>().unwrap_or(0) * 60 + t[2..].parse::<i64>().unwrap_or(0))
    };
    Some((minutes(from)?, minutes(to)?))
}

/// Reads a date people write, such as `2024-01-31`, `31 Jan 2024 09:30 +0200` or `Jan 31, 2024`. Without a zone of its
/// own it is in UTC.
pub fn parse_date(text: &str) -> Option<Time> {
    let text = text.trim();
    if let Some(t) = iso_date(text) {
        return Some(t);
    }
    let (mut numbers, mut month, mut clock_ms, mut offset) = (Vec::new(), None, None, None);
    let mut afternoon = None;
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let run = |holds: fn(&char) -> bool| rest.chars().take_while(holds).map(char::len_utf8).sum::<usize>();
        if c.is_ascii_digit() {
            let n = run(|c| c.is_ascii_digit() || matches!(c, ':' | '.'));
            let word = &rest[..n];
            if word.contains(':') {
                clock_ms = Some(clock_time(word)?);
            } else {
                numbers.push(word.trim_end_matches('.').parse::<i64>().ok()?);
            }
            rest = &rest[n..];
        } else if c.is_alphabetic() {
            let n = run(|c| c.is_alphabetic());
            let word = rest[..n].to_lowercase();
            let found = word.get(..3).and_then(|w| MONTHS.iter().position(|m| m[..3].eq_ignore_ascii_case(w)));
            match word.as_str() {
                "utc" | "gmt" | "z" => offset = offset.or(Some(0)),
                "am" | "pm" => afternoon = Some(word == "pm"),
                "t" => {}
                _ if found.is_some() => month = found.map(|m| m as i64 + 1),
                _ if numbers.is_empty() => {}
                _ => return None,
            }
            rest = &rest[n..];
        } else if matches!(c, '+' | '-') && (clock_ms.is_some() || offset.is_some()) {
            let digits: String = rest[1..].chars().take_while(|c| c.is_ascii_digit() || *c == ':').collect();
            rest = &rest[1 + digits.len()..];
            let plain = digits.replace(':', "");
            let n: i64 = plain.parse().ok()?;
            let minutes = if plain.len() <= 2 { n * 60 } else { n / 100 * 60 + n % 100 };
            offset = Some(if c == '-' { -minutes } else { minutes } * MINUTE);
        } else {
            rest = &rest[c.len_utf8()..];
        }
    }
    let (year, month, day) = match (month, numbers.as_slice()) {
        (Some(m), [a, b]) if *a > 31 => (*a, m, *b),
        (Some(m), [a, b]) => (*b, m, *a),
        (None, [a, b, c]) if *a > 31 => (*a, *b, *c),
        (None, [a, b, c]) => (*c, *a, *b),
        _ => return None,
    };
    let year = match year {
        0..=49 => year + 2000,
        50..=99 => year + 1900,
        _ => year,
    };
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let mut time = clock_ms.unwrap_or(0);
    if let Some(afternoon) = afternoon {
        time = time % (12 * HOUR) + if afternoon { 12 * HOUR } else { 0 };
    }
    Some(Date { year, month, day }.start() + time - offset.unwrap_or(0))
}

/// Reads `9:30`, `09:30:15` or `09:30:15.250`.
fn clock_time(text: &str) -> Option<Time> {
    let (whole, part) = text.split_once('.').unwrap_or((text, ""));
    let parts: Vec<i64> = whole.split(':').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    let (hour, minute, second) = match parts.as_slice() {
        [h, m] => (*h, *m, 0),
        [h, m, s] => (*h, *m, *s),
        _ => return None,
    };
    if hour > 24 || minute > 59 || second > 59 || (hour == 24 && (minute, second) != (0, 0)) {
        return None;
    }
    let thousandths: i64 = format!("{part:0<3}").get(..3)?.parse().ok()?;
    Some(hour * HOUR + minute * MINUTE + second * SECOND + thousandths)
}

fn iso_date(text: &str) -> Option<Time> {
    let day = text.get(..10)?;
    let shaped = day.bytes().enumerate().all(|(i, b)| if matches!(i, 4 | 7) { b == b'-' } else { b.is_ascii_digit() });
    if !shaped {
        return None;
    }
    let part = |range: std::ops::Range<usize>| day[range].parse::<i64>().ok();
    let date = Date { year: part(0..4)?, month: part(5..7)?, day: part(8..10)? };
    let known = (1..=12).contains(&date.month) && (1..=31).contains(&date.day);
    let rest = &text[10..];
    if rest.is_empty() {
        return known.then(|| date.start());
    }
    let rest = rest.strip_prefix('T').filter(|_| known)?;
    let end = rest.find(['Z', '+', '-']).unwrap_or(rest.len());
    let zone = match &rest[end..] {
        "" | "Z" => 0,
        zone => clock(&if zone.contains(':') {
            zone.to_string()
        } else {
            format!("{}:{}", zone.get(..3)?, zone.get(3..)?)
        })?,
    };
    Some(date.start() + clock_time(&rest[..end])? - zone)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_zones_that_come_along_are_those_of_this_computer() {
        for name in ["Europe/Istanbul", "America/New_York", "Asia/Kolkata", "Australia/Lord_Howe", "UTC"] {
            let own = bundled(name).and_then(|t| Table::read(&t)).expect(name);
            let zone = Zone::named(name);
            for k in 0..1000 {
                let t = k * 20 * DAY;
                assert_eq!(own.offset(t), zone.offset(t), "{name} {t}");
            }
        }
        assert!(bundled("Nowhere").is_none());
    }
}
