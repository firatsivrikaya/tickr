use crate::is_script_hash;
use crate::read::{is_symbol_id, length, list, number, object, optional, short_text, text};
use std::collections::HashMap;
use tickr_base::date::{DAY, Time};
use tickr_base::interval::Interval;
use tickr_base::json::Json;
use tickr_base::number::{fixed, number_text};
use tickr_base::session::Session;
use tickr_market::formula::Formula;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Condition {
    Cross,
    CrossUp,
    CrossDown,
    Above,
    Below,
    EnterChannel,
    ExitChannel,
}

impl Condition {
    pub const ALL: [(Condition, &'static str, &'static str); 7] = [
        (Condition::Cross, "cross", "Crossing"),
        (Condition::CrossUp, "crossUp", "Crossing up"),
        (Condition::CrossDown, "crossDown", "Crossing down"),
        (Condition::Above, "above", "Greater than"),
        (Condition::Below, "below", "Less than"),
        (Condition::EnterChannel, "enterChannel", "Entering"),
        (Condition::ExitChannel, "exitChannel", "Exiting"),
    ];

    fn row(self) -> &'static (Condition, &'static str, &'static str) {
        &Condition::ALL[self as usize]
    }

    pub fn name(self) -> &'static str {
        self.row().2
    }

    pub fn is_channel(self) -> bool {
        matches!(self, Condition::EnterChannel | Condition::ExitChannel)
    }
}

/// How far a line goes on past the two points it was drawn through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reach {
    Segment,
    Ray,
    Extended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hours {
    Regular,
    Extended,
}

/// A line an alert follows, or one side of a channel when it has an offset.
#[derive(Clone, Debug, PartialEq)]
pub struct AlertLine {
    pub from: (Time, f64),
    pub to: (Time, f64),
    pub reach: Reach,
    pub offset: Option<f64>,
    pub log: bool,
    pub hours: Option<Hours>,
    pub daily: bool,
    pub drawing: Option<String>,
    pub part: Option<String>,
    pub label: String,
}

/// What an indicator alert compares: two of its series, or one with the price or a value.
#[derive(Clone, Debug, PartialEq)]
pub struct AlertStudy {
    pub id: String,
    pub params: Vec<(String, f64)>,
    pub texts: Vec<(String, String)>,
    pub label: String,
    pub series: Vec<String>,
    /// None for the price.
    pub subject: Option<usize>,
    /// None for `value`.
    pub target: Option<usize>,
    pub value: Option<f64>,
    pub interval: Interval,
    pub hours: Option<Hours>,
    pub on_close: bool,
    /// Names the source of the script it was made with.
    pub script: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Watches {
    Price,
    Line(AlertLine),
    Study(AlertStudy),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Term {
    pub condition: Condition,
    pub price: f64,
    pub watches: Watches,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Alert {
    pub id: String,
    pub symbol: String,
    /// All must hold together. The first is the one it is named after.
    pub terms: Vec<Term>,
    pub repeat: bool,
    pub active: bool,
    pub message: Option<String>,
    pub created: f64,
    pub fired: Option<Time>,
    pub expires: Option<Time>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AlertEvent {
    pub alert: String,
    pub symbol: String,
    pub text: String,
    pub price: f64,
    pub time: Time,
    pub message: Option<String>,
}

pub const REPEAT_COOLDOWN: Time = 60_000;
pub const LOG_LIMIT: usize = 100;
const MAX_SERIES: usize = 64;
const MAX_PARAMS: usize = 256;
const MAX_TEXT: usize = 500;

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn is_made_of(text: &str, longest: usize, others: &str) -> bool {
    (1..=longest).contains(&length(text)) && text.chars().all(|c| is_word(c) || others.contains(c))
}

const STUDY_SIGNS: &str = " %.,()+-\u{2212}/";

fn is_study_text(text: &str) -> bool {
    is_made_of(text, 40, STUDY_SIGNS)
}

/// A name with only what an alert may hold.
pub fn study_text(name: &str, other: &str) -> String {
    let plain: String = name.chars().map(|c| if is_word(c) || STUDY_SIGNS.contains(c) { c } else { ' ' }).collect();
    let text: String = plain.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect();
    let text = text.trim();
    if text.is_empty() { other.to_string() } else { text.to_string() }
}

fn hours(v: &Json) -> Option<Hours> {
    match v.text()? {
        "regular" => Some(Hours::Regular),
        "extended" => Some(Hours::Extended),
        _ => None,
    }
}

fn hours_text(h: Hours) -> Json {
    if h == Hours::Regular { "regular" } else { "extended" }.into()
}

impl AlertLine {
    fn read(v: &Json) -> Option<AlertLine> {
        let n = |key: &str| number(v.get(key));
        Some(AlertLine {
            from: (n("t1")? as Time, n("p1")?),
            to: (n("t2")? as Time, n("p2")?),
            reach: match v.get("reach").text()? {
                "segment" => Reach::Segment,
                "ray" => Reach::Ray,
                "extended" => Reach::Extended,
                _ => return None,
            },
            offset: optional(v, "offset", number)?,
            log: optional(v, "log", Json::bool)?.unwrap_or(false),
            hours: optional(v, "hours", hours)?,
            daily: optional(v, "daily", Json::bool)?.unwrap_or(false),
            drawing: optional(v, "drawingId", |v| short_text(v, 64))?,
            part: optional(v, "part", |v| text(v).filter(|t| is_made_of(t, 24, ".:-")))?,
            label: text(v.get("label")).filter(|t| is_made_of(t, 40, " ,.()-"))?,
        })
    }

    fn json(&self) -> Json {
        let reach = match self.reach {
            Reach::Segment => "segment",
            Reach::Ray => "ray",
            Reach::Extended => "extended",
        };
        object(vec![
            ("t1", Some(self.from.0.into())),
            ("p1", Some(self.from.1.into())),
            ("t2", Some(self.to.0.into())),
            ("p2", Some(self.to.1.into())),
            ("reach", Some(reach.into())),
            ("offset", self.offset.map(Json::from)),
            ("log", self.log.then(|| true.into())),
            ("hours", self.hours.map(hours_text)),
            ("daily", self.daily.then(|| true.into())),
            ("drawingId", self.drawing.clone().map(Json::from)),
            ("part", self.part.clone().map(Json::from)),
            ("label", Some(self.label.as_str().into())),
        ])
    }

    /// The price it is at, moved by `shift`. NaN where it doesn't reach.
    pub fn level(&self, t: Time, clock: &Clock, shift: f64) -> f64 {
        let span = clock.elapsed(self.from.0, self.to.0);
        let along = clock.elapsed(self.from.0, t) / span;
        let beyond = (along < 0.0 && self.reach != Reach::Extended) || (along > 1.0 && self.reach == Reach::Segment);
        if span == 0.0 || beyond {
            return f64::NAN;
        }
        let (a, b) = (self.from.1 + shift, self.to.1 + shift);
        if !self.log {
            return a + along * (b - a);
        }
        if a > 0.0 && b > 0.0 { (a.ln() + along * (b.ln() - a.ln())).exp() } else { f64::NAN }
    }
}

fn is_plain_id(id: &str) -> bool {
    (1..=24).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn is_param_key(key: &str) -> bool {
    is_made_of(key, 24, "")
}

fn entries<T>(v: &Json, read: impl Fn(&Json) -> Option<T>) -> Option<Vec<(String, T)>> {
    let all = v.entries();
    let known = matches!(v, Json::Object(_)) && all.len() <= MAX_PARAMS && all.iter().all(|(k, _)| is_param_key(k));
    known.then(|| all.iter().map(|(k, v)| Some((k.clone(), read(v)?))).collect())?
}

impl AlertStudy {
    fn read(v: &Json) -> Option<AlertStudy> {
        let series = list(v.get("series"), |s| text(s).filter(|t| is_study_text(t)))?;
        if series.is_empty() || series.len() > MAX_SERIES {
            return None;
        }
        let place = |key: &str| -> Option<Option<usize>> {
            let at = number(v.get(key)).filter(|n| n.fract() == 0.0 && *n >= -1.0 && *n < series.len() as f64)?;
            Some((at >= 0.0).then_some(at as usize))
        };
        let (subject, target) = (place("subject")?, place("target")?);
        let value = optional(v, "value", number)?;
        let script = optional(v, "script", |v| text(v).filter(|t| is_script_hash(t)))?;
        let id = text(v.get("id"))?;
        let named = match &script {
            None => is_plain_id(&id),
            Some(_) => id.strip_prefix("script:").is_some_and(is_plain_id) && subject.is_some() && target.is_none(),
        };
        if !named || subject == target || (target.is_none() && value.is_none()) {
            return None;
        }
        Some(AlertStudy {
            id,
            params: entries(v.get("params"), number)?,
            texts: optional(v, "texts", |v| entries(v, |v| short_text(v, MAX_TEXT)))?.unwrap_or_default(),
            label: text(v.get("label")).filter(|t| is_study_text(t))?,
            subject,
            target,
            value,
            interval: v.get("interval").text().filter(|t| is_interval(t)).and_then(Interval::exact)?,
            hours: optional(v, "hours", hours)?,
            on_close: v.get("onClose").bool()?,
            script,
            series,
        })
    }

    fn json(&self) -> Json {
        let place = |at: Option<usize>| Some(at.map_or(-1.0, |k| k as f64).into());
        let params = self.params.iter().map(|(k, v)| (k.clone(), Json::from(*v))).collect();
        let texts: Vec<_> = self.texts.iter().map(|(k, v)| (k.clone(), Json::from(v.as_str()))).collect();
        object(vec![
            ("id", Some(self.id.as_str().into())),
            ("params", Some(Json::Object(params))),
            ("texts", (!texts.is_empty()).then_some(Json::Object(texts))),
            ("label", Some(self.label.as_str().into())),
            ("series", Some(self.series.clone().into())),
            ("subject", place(self.subject)),
            ("target", place(self.target)),
            ("value", self.value.map(Json::from)),
            ("interval", Some(self.interval.to_string().into())),
            ("hours", self.hours.map(hours_text)),
            ("onClose", Some(self.on_close.into())),
            ("script", self.script.clone().map(Json::from)),
        ])
    }

    fn name(&self, series: Option<usize>) -> String {
        let Some(name) = series.filter(|_| self.series.len() >= 2).map(|k| &self.series[k]) else {
            return self.label.clone();
        };
        if self.label.to_lowercase().starts_with(&name.to_lowercase()) {
            self.label.clone()
        } else {
            format!("{} {name}", self.label)
        }
    }

    fn target_text(&self) -> String {
        match (self.target, self.subject) {
            (None, _) => level_text(self.value.unwrap_or(f64::NAN)),
            (target, None) => self.name(target),
            (Some(target), _) => self.series[target].clone(),
        }
    }
}

fn is_interval(text: &str) -> bool {
    let digits = text.len().saturating_sub(1);
    (1..=6).contains(&digits) && !text.starts_with('0') && !text.ends_with('T')
}

/// A price as an alert's text gives it when nothing better is known: six digits at most.
fn level_text(v: f64) -> String {
    if v.fract() == 0.0 {
        return fixed(v, 2);
    }
    if !v.is_finite() {
        return number_text(v);
    }
    let digits = 5 - v.abs().log10().floor() as i32;
    let short = if digits >= 0 { fixed(v, digits as usize) } else { number_text(v) };
    number_text(short.parse().unwrap_or(v))
}

impl Term {
    fn read(v: &Json) -> Option<Term> {
        let name = v.get("condition").text()?;
        let condition = Condition::ALL.iter().find(|c| c.1 == name)?.0;
        let line = optional(v, "line", AlertLine::read)?;
        let study = optional(v, "study", AlertStudy::read)?;
        let watches = match (line, study) {
            (Some(_), Some(_)) => return None,
            (Some(line), None) => Watches::Line(line),
            (None, Some(study)) => Watches::Study(study),
            (None, None) => Watches::Price,
        };
        let has_channel = matches!(&watches, Watches::Line(AlertLine { offset: Some(_), .. }));
        let price = number(v.get("price"))?;
        if (condition.is_channel() && !has_channel) || (price <= 0.0 && !matches!(watches, Watches::Study(_))) {
            return None;
        }
        Some(Term { condition, price, watches })
    }

    fn fields(&self) -> Vec<(&'static str, Option<Json>)> {
        let (line, study) = match &self.watches {
            Watches::Price => (None, None),
            Watches::Line(line) => (Some(line.json()), None),
            Watches::Study(study) => (None, Some(study.json())),
        };
        let condition = Some(self.condition.row().1.into());
        vec![("condition", condition), ("price", Some(self.price.into())), ("line", line), ("study", study)]
    }

    pub fn study(&self) -> Option<&AlertStudy> {
        if let Watches::Study(study) = &self.watches { Some(study) } else { None }
    }

    pub fn line(&self) -> Option<&AlertLine> {
        if let Watches::Line(line) = &self.watches { Some(line) } else { None }
    }

    /// The price it waits for at a moment.
    pub fn level(&self, t: Time, clock: &Clock) -> f64 {
        self.line().map_or(self.price, |line| line.level(t, clock, 0.0))
    }

    /// Whether a price that came after `before` meets it.
    fn is_met(&self, before: Option<f64>, price: f64, now: Time, clock: &Clock) -> bool {
        let Some(line) = self.line() else {
            return crossed(self.condition, self.price, before, price);
        };
        let level = line.level(now, clock, 0.0);
        if !level.is_finite() {
            return false;
        }
        if !self.condition.is_channel() {
            return crossed(self.condition, level, before, price);
        }
        let other = line.level(now, clock, line.offset.unwrap_or(0.0));
        let within = |p: f64| p >= level.min(other) && p <= level.max(other);
        let enters = self.condition == Condition::EnterChannel;
        before
            .filter(|_| other.is_finite())
            .is_some_and(|before| within(before) != within(price) && within(price) == enters)
    }

    /// Whether it came to hold between the closes of two bars.
    pub fn is_met_by_bars(&self, before: BarClose, bar: BarClose, clock: &Clock) -> bool {
        let Some(line) = self.line() else {
            return series_met(self.condition, (before.close, self.price), (bar.close, self.price));
        };
        let (was, is) = (line.level(before.time, clock, 0.0), line.level(bar.time, clock, 0.0));
        if !self.condition.is_channel() {
            return series_met(self.condition, (before.close, was), (bar.close, is));
        }
        let inside = |bar: BarClose, level: f64| {
            let other = line.level(bar.time, clock, line.offset.unwrap_or(0.0));
            let within = bar.close >= level.min(other) && bar.close <= level.max(other);
            (level + other).is_finite().then_some(within)
        };
        let enters = self.condition == Condition::EnterChannel;
        inside(before, was).zip(inside(bar, is)).is_some_and(|(was, is)| was != is && is == enters)
    }

    /// `level` is the price it is at, as it is to be shown.
    fn text(&self, level: Option<&str>) -> String {
        let verb = self.condition.name().to_lowercase();
        match &self.watches {
            Watches::Study(study) if study.script.is_some() => {
                let series = study.subject.map_or("", |k| &study.series[k]);
                format!("{}: {series}", study.label)
            }
            Watches::Study(study) => match study.subject {
                None => format!("{verb} {}", study.target_text()),
                subject => format!("{} {verb} {}", study.name(subject), study.target_text()),
            },
            Watches::Price => format!("{verb} {}", level.map_or_else(|| level_text(self.price), str::to_string)),
            Watches::Line(line) => match level.filter(|_| !self.condition.is_channel()) {
                Some(level) => format!("{verb} {} ({level})", line.label),
                None => format!("{verb} {}", line.label),
            },
        }
    }

    pub fn describe(&self) -> String {
        let of_price = self.study().is_none_or(|s| s.subject.is_none() && s.script.is_none());
        let text = format!("{}{}", if of_price { "price " } else { "" }, self.text(None));
        self.study().map_or(text.clone(), |s| format!("{text} ({})", s.interval.label()))
    }
}

/// A bar's opening time and its close.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BarClose {
    pub time: Time,
    pub close: f64,
}

fn crossed(condition: Condition, level: f64, before: Option<f64>, price: f64) -> bool {
    let up = before.is_some_and(|b| b < level && price >= level);
    let down = before.is_some_and(|b| b > level && price <= level);
    match condition {
        Condition::Above => price > level,
        Condition::Below => price < level,
        Condition::CrossUp => up,
        Condition::CrossDown => down,
        _ => up || down,
    }
}

/// Whether one series meets another, given both before and now.
pub fn series_met(condition: Condition, before: (f64, f64), now: (f64, f64)) -> bool {
    if !now.0.is_finite() || !now.1.is_finite() {
        return false;
    }
    let known = before.0.is_finite() && before.1.is_finite();
    let up = known && before.0 < before.1 && now.0 >= now.1;
    let down = known && before.0 > before.1 && now.0 <= now.1;
    match condition {
        Condition::Above => now.0 > now.1,
        Condition::Below => now.0 < now.1,
        Condition::CrossUp => up,
        Condition::CrossDown => down,
        Condition::Cross => up || down,
        _ => false,
    }
}

impl Alert {
    /// None for anything that isn't an alert in every part.
    pub fn read(v: &Json) -> Option<Alert> {
        let symbol = text(v.get("symbol")).filter(|s| is_symbol_id(s) || Formula::of(s).is_some())?;
        let also = optional(v, "also", |v| list(v, Term::read).filter(|all| !all.is_empty()))?;
        let terms = [Term::read(v)?].into_iter().chain(also.into_iter().flatten()).collect();
        let time = |v: &Json| number(v).map(|n| n as Time);
        Some(Alert {
            id: short_text(v.get("id"), 64).filter(|id| !id.is_empty())?,
            symbol,
            terms,
            repeat: v.get("repeat").bool()?,
            active: v.get("active").bool()?,
            message: optional(v, "message", |v| short_text(v, MAX_TEXT))?,
            created: v.get("created").number()?,
            fired: optional(v, "fired", time)?,
            expires: optional(v, "expires", time)?,
        })
    }

    pub fn json(&self) -> Json {
        let mut fields = vec![("id", Some(self.id.as_str().into())), ("symbol", Some(self.symbol.as_str().into()))];
        fields.extend(self.terms[0].fields());
        let also: Vec<Json> = self.terms[1..].iter().map(|t| object(t.fields())).collect();
        fields.extend([
            ("repeat", Some(self.repeat.into())),
            ("active", Some(self.active.into())),
            ("message", self.message.clone().map(Json::from)),
            ("created", Some(self.created.into())),
            ("fired", self.fired.map(Json::from)),
            ("expires", self.expires.map(Json::from)),
            ("also", (!also.is_empty()).then_some(Json::List(also))),
        ]);
        object(fields)
    }

    pub fn studies(&self) -> impl Iterator<Item = &AlertStudy> {
        self.terms.iter().filter_map(Term::study)
    }

    /// Whether it needs the bars of an indicator rather than just prices.
    pub fn is_on_bars(&self) -> bool {
        self.studies().next().is_some()
    }

    pub fn is_expired(&self, now: Time) -> bool {
        self.expires.is_some_and(|at| now >= at)
    }

    /// Whether it may fire: a repeating one rests a minute after each time.
    pub fn is_ready(&self, now: Time) -> bool {
        let rests = self.repeat && self.fired.is_some_and(|at| now - at < REPEAT_COOLDOWN);
        self.active && !self.is_expired(now) && !rests
    }

    pub fn describe(&self, ticker: &str, level: &str) -> String {
        let own = format!("{ticker} {}", self.terms[0].text(Some(level)));
        if self.terms.len() == 1 {
            return own;
        }
        let first = self.terms[0].study().map_or(own.clone(), |s| format!("{own} ({})", s.interval.label()));
        [first].into_iter().chain(self.terms[1..].iter().map(Term::describe)).collect::<Vec<_>>().join(" and ")
    }

    /// Marks it as fired, and says so. `level` is the price it waited for, as it is to be shown.
    pub fn fire(&mut self, price: f64, now: Time, ticker: &str, level: &str) -> AlertEvent {
        self.fired = Some(now);
        self.active = self.repeat;
        AlertEvent {
            alert: self.id.clone(),
            symbol: self.symbol.clone(),
            text: self.describe(ticker, level),
            price,
            time: now,
            message: self.message.clone(),
        }
    }
}

impl AlertEvent {
    pub fn read(v: &Json) -> Option<AlertEvent> {
        Some(AlertEvent {
            alert: text(v.get("alertId"))?,
            symbol: text(v.get("symbol"))?,
            text: text(v.get("text"))?,
            price: v.get("price").number()?,
            time: v.get("time").number()? as Time,
            message: text(v.get("message")),
        })
    }

    pub fn json(&self) -> Json {
        object(vec![
            ("alertId", Some(self.alert.as_str().into())),
            ("symbol", Some(self.symbol.as_str().into())),
            ("text", Some(self.text.as_str().into())),
            ("price", Some(self.price.into())),
            ("time", Some(self.time.into())),
            ("message", self.message.clone().map(Json::from)),
        ])
    }
}

/// Turns off the alerts whose time has passed. Whether there were any.
pub fn expire(alerts: &mut [Alert], now: Time) -> bool {
    let over = alerts.iter_mut().filter(|a| a.active && a.is_expired(now));
    over.map(|a| a.active = false).count() > 0
}

pub fn next_expiry(alerts: &[Alert]) -> Option<Time> {
    alerts.iter().filter(|a| a.active).filter_map(|a| a.expires).min()
}

/// Counts time as the chart does, which leaves out the hours nothing trades.
#[derive(Clone, Debug, PartialEq)]
pub enum Clock {
    Continuous,
    Sessions { spans: Vec<(Time, Time)>, before: Vec<f64>, daily: bool },
}

impl Clock {
    /// By sessions, given as when they start and end. A daily chart counts each as one, whatever its length.
    pub fn of(spans: Vec<(Time, Time)>, daily: bool) -> Clock {
        let mut total = 0.0;
        let mut before = Vec::with_capacity(spans.len());
        for (start, end) in &spans {
            before.push(total);
            total += if daily { 1.0 } else { (end - start) as f64 };
        }
        Clock::Sessions { spans, before, daily }
    }

    pub fn for_line(line: &AlertLine, sessions: &[Session]) -> Clock {
        let regular = line.hours == Some(Hours::Regular);
        let span = |s: &Session| if regular { (s.open, s.close) } else { (s.night_open, s.post_close) };
        Clock::of(sessions.iter().map(span).collect(), line.daily)
    }

    pub fn elapsed(&self, from: Time, to: Time) -> f64 {
        self.position(to) - self.position(from)
    }

    fn position(&self, t: Time) -> f64 {
        let Clock::Sessions { spans, before, daily } = self else {
            return t as f64;
        };
        let (Some(first), Some(last)) = (spans.first(), spans.last()) else {
            return t as f64;
        };
        let size = |span: &(Time, Time)| (span.1 - span.0) as f64;
        let unit = |span: &(Time, Time)| if *daily { size(span) } else { 1.0 };
        if t < first.0 {
            return (t - first.0) as f64 / unit(first);
        }
        let k = spans.partition_point(|s| s.0 <= t) - 1;
        if t >= last.1 {
            return before[spans.len() - 1] + size(last) / unit(last) + (t - last.1) as f64 / unit(last);
        }
        before[k] + (t.min(spans[k].1) - spans[k].0) as f64 / unit(&spans[k])
    }
}

/// Watches prices for the alerts that wait for one.
#[derive(Clone, Debug, Default)]
pub struct PriceWatch {
    last: HashMap<String, f64>,
}

/// An alert that fired, by its place in the list, and the price it waited for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fired {
    pub alert: usize,
    pub level: f64,
}

impl PriceWatch {
    /// Goes on from the prices last seen before a restart, so that a crossing meanwhile still counts.
    pub fn resume(last: HashMap<String, f64>) -> PriceWatch {
        PriceWatch { last }
    }

    pub fn seen(&self) -> &HashMap<String, f64> {
        &self.last
    }

    pub fn forget(&mut self, symbol: &str) {
        self.last.remove(symbol);
    }

    /// `clock_of` gives None while a line's trading hours aren't known yet.
    pub fn check(
        &mut self,
        alerts: &[Alert],
        symbol: &str,
        price: f64,
        now: Time,
        mut clock_of: impl FnMut(&AlertLine) -> Option<Clock>,
    ) -> Vec<Fired> {
        let before = self.last.insert(symbol.to_string(), price);
        let mut out = Vec::new();
        for (k, a) in alerts.iter().enumerate() {
            if a.symbol != symbol || a.is_on_bars() || !a.is_ready(now) {
                continue;
            }
            let mut clocks = a.terms.iter().map(|t| t.line().map_or(Some(Clock::Continuous), &mut clock_of));
            let Some(clocks) = clocks.by_ref().collect::<Option<Vec<Clock>>>() else {
                continue;
            };
            if a.terms.iter().zip(&clocks).all(|(t, clock)| t.is_met(before, price, now, clock)) {
                out.push(Fired { alert: k, level: a.terms[0].level(now, &clocks[0]) });
            }
        }
        out
    }
}

/// Weeks of trading hours to know before a line's first point and after now.
pub const CLOCK_BEFORE: Time = 28 * DAY;
pub const CLOCK_AFTER: Time = 56 * DAY;
