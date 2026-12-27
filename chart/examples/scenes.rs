//! Draws the scenes that `compare/draws.mjs` describes and writes down every mark, to hold against today's chart.

use std::collections::HashMap;
use std::fmt::Write;
use std::sync::Arc;
use tickr_base::bar::Bar;
use tickr_base::date::Time;
use tickr_base::interval::{Interval, Zone as MarketZone};
use tickr_base::json::Json;
use tickr_base::number::{number_text, round};
use tickr_base::session::Session;
use tickr_base::zone::Zone;
use tickr_chart::canvas::{Align, Baseline, Canvas, Cap, Font, Measure, Paint, Shape, Verb, Weight};
use tickr_chart::chart::{
    AlertLine, Bell, Chart, CompanyEvent, Comparison, EventKind, ExtendedPrice, Funding, SourceChange, Tone, TradeLine,
    TradeMark,
};
use tickr_chart::drawing::{Drawing, Family, Kind, Tool};
use tickr_chart::hand::{Held, Key};
use tickr_chart::layers::{BookHeat, Footprint, Liquidation, Liquidations, OrderBook, add_liquidation};
use tickr_chart::look::{Look, read_hex};
use tickr_chart::options::{OptionsLayer, Outlook, Overlay};
use tickr_chart::price_bars::Style;
use tickr_chart::saved::read_study;
use tickr_chart::scales::Mode;
use tickr_market::phase::Extended;
use tickr_study::color::Color;
use tickr_study::def::{Def, Setup};
use tickr_study::instance::{BuiltIn, Defs};

/// Every letter six pixels wide, as in the comparison's canvas.
struct Even;

impl Measure for Even {
    fn width(&self, text: &str, _font: Font) -> f64 {
        text.encode_utf16().count() as f64 * 6.0
    }
}

struct WithScripts(HashMap<String, Def>);

impl Defs for WithScripts {
    fn find(&self, id: &str) -> Option<Def> {
        self.0.get(id).cloned().or_else(|| BuiltIn.find(id))
    }
}

fn n(v: f64) -> String {
    number_text(round(v * 1000.0) / 1000.0 + 0.0)
}

fn rgba(c: Color) -> String {
    let [r, g, b, a] = c.0.to_be_bytes();
    if a == 0 { "0,0,0,0".to_string() } else { format!("{r},{g},{b},{a}") }
}

fn verb(v: &Verb) -> String {
    let all = |name: &str, values: &[f64]| {
        let values: Vec<String> = values.iter().map(|v| n(*v)).collect();
        format!("{name} {}", values.join(" "))
    };
    match *v {
        Verb::Move(x, y) => all("M", &[x, y]),
        Verb::Line(x, y) => all("L", &[x, y]),
        Verb::Quad(a, b, x, y) => all("Q", &[a, b, x, y]),
        Verb::Close => "Z".to_string(),
        Verb::Arc { x, y, rx, ry, from, to, is_back } => all("A", &[x, y, rx, ry, from, to, f64::from(is_back)]),
        Verb::Rect(x, y, w, h) => all("B", &[x, y, w, h]),
        Verb::Round(x, y, w, h, r) => all("R", &[x, y, w, h, r]),
    }
}

fn quoted(text: &str) -> String {
    Json::from(text).to_string()
}

fn dump(c: &Canvas, out: &mut String) {
    let path =
        |range: &std::ops::Range<usize>| c.verbs[range.clone()].iter().map(verb).collect::<Vec<String>>().join(" ");
    for m in &c.marks {
        let clip = &c.clips[m.clip];
        let clip = clip.bounds.map_or("[]".to_string(), |b| {
            format!("[{}{}]", b.map(n).join(","), if clip.path.is_some() { ",p" } else { "" })
        });
        let paint = |p: &Paint| match p {
            Paint::Color(color) => rgba(*color),
            Paint::Shade { from, to } => format!("shade {} {} {} {}", n(from.0), rgba(from.1), n(to.0), rgba(to.1)),
        };
        let _ = match &m.shape {
            Shape::Rect { x, y, w, h, paint: p } => {
                writeln!(out, "rect {clip} {} {} {} {} {}", paint(p), n(*x), n(*y), n(*w), n(*h))
            }
            Shape::Fill { verbs, paint: p } => writeln!(out, "fill {clip} {} {}", paint(p), path(verbs)),
            Shape::Stroke { verbs, line } => {
                let cap = match line.cap {
                    Cap::Butt => "butt",
                    Cap::Square => "square",
                    Cap::Round => "round",
                };
                let [on, off] = line.dash.map(n);
                let (color, width) = (rgba(line.color), n(line.width));
                writeln!(out, "stroke {clip} {color} {width} {on} {off} {cap} {} {}", line.round_joins, path(verbs))
            }
            Shape::Text { text, letters: l } => {
                let kind = if l.outline.is_some() { "outline" } else { "text" };
                let align = match l.align {
                    Align::Left => "left",
                    Align::Center => "center",
                    Align::Right => "right",
                };
                let baseline = match l.baseline {
                    Baseline::Top => "top",
                    Baseline::Middle => "middle",
                    Baseline::Alphabetic => "alphabetic",
                    Baseline::Bottom => "bottom",
                };
                let (color, size, bold) = (rgba(l.color), n(l.font.size), l.font.weight != Weight::Regular);
                let (at, angle) = ([l.x, l.y].map(n).join(" "), n(l.angle));
                let words = quoted(&c.text[text.clone()]);
                writeln!(out, "{kind} {clip} {color} {size} {bold} {align} {baseline} {at} {angle} {words}")
            }
            Shape::Picture { .. } | Shape::Shadow { .. } => Ok(()),
        };
    }
}

fn number(v: &Json, key: &str) -> f64 {
    v.get(key).number().unwrap_or(f64::NAN)
}

fn time(v: &Json, key: &str) -> Time {
    number(v, key) as Time
}

fn word(v: &Json, key: &str) -> String {
    v.get(key).text().unwrap_or("").to_string()
}

fn on(v: &Json, key: &str) -> bool {
    v.get(key).bool() == Some(true)
}

fn words(v: &Json) -> Vec<String> {
    v.list().iter().filter_map(|w| w.text().map(str::to_string)).collect()
}

fn bar(v: &Json) -> Bar {
    let at = |key: &str| number(v, key);
    let (open, high, low, close) = (at("open"), at("high"), at("low"), at("close"));
    Bar { time: time(v, "time"), open, high, low, close, volume: at("volume"), bought: f64::NAN }
}

fn bars(v: &Json) -> Vec<Bar> {
    v.list().iter().map(bar).collect()
}

fn list<T>(v: &Json, key: &str, read: impl Fn(&Json) -> Option<T>) -> Vec<T> {
    v.get(key).list().iter().filter_map(read).collect()
}

fn color(v: &Json) -> Color {
    v.get("color").text().and_then(read_hex).expect("a colour")
}

fn mode(name: &str) -> Mode {
    match name {
        "log" => Mode::Log,
        "percent" => Mode::Percent,
        "indexed" => Mode::Indexed,
        _ => Mode::Linear,
    }
}

fn key(name: &str) -> Option<Key> {
    Some(match name {
        "Left" => Key::Left,
        "Right" => Key::Right,
        "Home" => Key::Home,
        "End" => Key::End,
        "Up" => Key::Up,
        "Down" => Key::Down,
        "Enter" => Key::Enter,
        "Escape" => Key::Escape,
        "Delete" => Key::Delete,
        "Copy" => Key::Copy,
        "Paste" => Key::Paste,
        "Undo" => Key::Undo,
        "Redo" => Key::Redo,
        _ => return None,
    })
}

fn pairs(v: &Json) -> Vec<(f64, f64)> {
    v.list().iter().map(|p| (p.at(0).number().unwrap_or(0.0), p.at(1).number().unwrap_or(0.0))).collect()
}

fn step(chart: &mut Chart, s: &Json) {
    let at = |k: usize| s.at(k).number().unwrap_or(0.0);
    let name = s.at(1).text().unwrap_or("");
    let x = at(1) + chart.paper().left_w;
    match s.at(0).text().unwrap_or("") {
        "move" => chart.motion(x, at(2)),
        "down" => chart.press(x, at(2), if s.at(3).bool() == Some(true) { Held::Shift } else { Held::Nothing }),
        "up" => chart.release(x, at(2)),
        "leave" => chart.leave(),
        "double" => chart.double_press(x, at(2)),
        "wheel" => chart.wheel(x, at(2), at(3), false),
        "tool" => {
            if let Some(tool) = Tool::named(name) {
                chart.set_tool(tool);
            }
        }
        "bar" => chart.update(bar(s.at(1))),
        "older" => chart.prepend(bars(s.at(1))),
        "style" => chart.set_style(Style::named(name).unwrap_or_default()),
        "mode" => chart.set_mode(mode(name)),
        "magnet" => chart.set_magnet(true),
        "range" => chart.show_range(at(1), at(2)),
        "moment" => chart.show_moment(at(1)),
        "synced" => chart.set_synced(Some(at(1))),
        "key" => {
            if let Some(key) = key(name) {
                chart.key(key, s.at(2).bool() == Some(true));
            }
        }
        other => panic!("no step called {other}"),
    }
}

fn trade(v: &Json) -> Option<TradeLine> {
    let tone = match v.get("tone").text()? {
        "up" => Tone::Up,
        "down" => Tone::Down,
        "holding" => Tone::Holding,
        _ => Tone::Order,
    };
    let id = v.get("id").text().map(str::to_string);
    Some(TradeLine { id, price: number(v, "price"), label: word(v, "label"), tone })
}

fn event(v: &Json) -> Option<CompanyEvent> {
    let kind = match v.get("kind").text()? {
        "earnings" => EventKind::Earnings,
        "dividend" => EventKind::Dividend,
        _ => EventKind::Split,
    };
    Some(CompanyEvent { time: time(v, "time"), kind, lines: words(v.get("lines")) })
}

fn session(v: &Json) -> Option<Session> {
    Some(Session {
        night_open: time(v, "nightOpen"),
        pre_open: time(v, "preOpen"),
        open: time(v, "open"),
        close: time(v, "close"),
        post_close: time(v, "postClose"),
    })
}

fn extended(v: &Json) -> Option<ExtendedPrice> {
    let phase = match v.get("phase").text()? {
        "pre" => Extended::Pre,
        "post" => Extended::Post,
        _ => Extended::Overnight,
    };
    Some(ExtendedPrice { price: number(v, "price"), phase, is_delayed: on(v, "delayed") })
}

fn footprint(v: &Json) -> Option<Footprint> {
    let level = |l: &Json| {
        let n = |k: usize| l.at(k).number().unwrap_or(0.0);
        (n(0) as i64, (n(1), n(2)))
    };
    let of = |b: &Json| (b.at(0).number().unwrap_or(0.0) as Time, Arc::new(b.at(1).list().iter().map(level).collect()));
    Some(Footprint {
        step: v.get("step").number()?,
        bars: v.get("bars").list().iter().map(of).collect(),
        from: time(v, "from"),
        start: v.get("start").number().unwrap_or(f64::NEG_INFINITY),
        loading: on(v, "loading"),
    })
}

fn build(s: &Json, now: Time) -> Chart {
    let script = |v: &Json| {
        let id = word(v, "id");
        let made = tickr_pine::script::compile(v.get("source").text()?).ok()?;
        Some((id.clone(), made.def(&id)))
    };
    let defs = WithScripts(list(s, "scripts", script).into_iter().collect());
    let mut chart = Chart::new(Arc::new(Even), Arc::new(defs), Arc::new(|| {}));
    let interval = Interval::exact(&word(s, "interval")).expect("an interval");
    chart.now = now;
    chart.set_zone(Zone::Fixed(0));
    chart.set_look(on(s, "dark"), Look::read(s.get("look")));
    chart.set_interval(interval);
    chart.resize(number(s, "w"), number(s, "h"), number(s, "dpr"));
    chart.set_style(Style::named(&word(s, "style")).unwrap_or_default());
    chart.set_box_size(Some(number(s, "box")).filter(|size| *size > 0.0));
    chart.set_volume_shown(on(s, "volume"));
    chart.set_title("Made up", "MADE");
    chart.set_mode(mode(&word(s, "mode")));
    chart.flip(on(s, "flipped"));
    let ms = time(s, "ms");
    chart.set_bars(bars(s.get("bars")), Setup::new(ms, MarketZone::Utc));
    chart.set_studies(list(s, "indicators", read_study));
    chart.set_drawings(list(s, "drawings", Drawing::read));
    chart.set_comparisons(list(s, "comparisons", |v| {
        Some(Comparison::new(word(v, "id"), word(v, "label"), color(v), on(v, "hidden"), bars(v.get("bars"))))
    }));
    chart.set_alerts(list(s, "alerts", |v| {
        Some(AlertLine { id: word(v, "id"), price: number(v, "price"), is_active: on(v, "active") })
    }));
    chart.set_trades(list(s, "trades", trade));
    chart.set_trade_marks(list(s, "marks", |v| {
        Some(TradeMark { time: time(v, "time"), is_buy: word(v, "side") == "buy", lines: words(v.get("lines")) })
    }));
    chart.set_events(list(s, "events", event));
    chart.set_sessions(list(s, "sessions", session));
    chart.set_extended(extended(s.get("extended")));
    let bell = |v: &Json| {
        let bell = Bell { is_active: on(v, "active"), title: word(v, "title"), price: v.get("price").number() };
        Some((word(v, "drawing"), bell))
    };
    chart.set_bells(list(s, "bells", bell).into_iter().collect());
    let change = s.get("change");
    let lines = words(change.get("lines"));
    chart.set_source_change((!change.is_null()).then(|| SourceChange { time: time(change, "time"), lines }));
    if on(s, "countdown") {
        chart.set_bar_close(Some(Box::new(move |t| Some(t + ms))));
    }
    let mut forced = Liquidations::new();
    for v in s.get("liquidations").list() {
        let (price, quantity) = (number(v, "price"), number(v, "quantity"));
        let own = Liquidation { time: time(v, "time"), price, quantity, is_long: on(v, "long") };
        add_liquidation(&mut forced, &own, interval);
    }
    chart.set_liquidations(Some(forced).filter(|all| !all.is_empty()));
    let mut heat = BookHeat::default();
    for v in s.get("books").list() {
        let book = OrderBook { time: time(v, "time"), bids: pairs(v.get("bids")), asks: pairs(v.get("asks")) };
        heat.add(&book, interval);
    }
    chart.set_book_heat((!s.get("books").list().is_empty()).then_some(heat));
    let funding = s.get("funding");
    let rate = funding.get("rate").number();
    chart.set_funding(rate.map(|rate| Funding { rate, next: time(funding, "next") }));
    chart.set_footprint(footprint(s.get("footprint")), "");
    if !s.get("options").is_null() {
        let layer = OptionsLayer::new(Outlook::read(s.get("options")), Overlay::read(s.get("overlay")));
        chart.set_options(Some(layer), true);
    }
    chart
}

/// Everything a drawing is made of, in the order it is saved.
fn places(d: &Drawing) -> Vec<f64> {
    let p = |k: usize| d.points[k];
    match d.kind.family() {
        Family::Position => vec![p(0).0, p(0).1, p(1).0, p(1).1, p(2).1],
        _ => d.points.iter().flat_map(|p| [p.0, p.1]).collect(),
    }
}

fn describe(chart: &Chart, out: &mut String) {
    if !chart.bars().is_empty() {
        let legend = chart.legend();
        for w in &legend.header {
            let _ = writeln!(out, "header {} {}", rgba(w.color), quoted(&w.text));
        }
        for r in &legend.rows {
            let top = r.top.map_or("none".to_string(), number_text);
            let values = r.values.iter().map(|w| format!(" {} {}", rgba(w.color), quoted(&w.text)));
            let values = values.collect::<String>();
            let _ = writeln!(out, "row {top} {} {}{values}", r.hidden, quoted(&r.label));
        }
        for w in chart.data_window().iter().flat_map(|w| &w.bar) {
            let _ = writeln!(out, "figure {} {} {}", quoted(&w.label), rgba(w.word.color), quoted(&w.word.text));
        }
        for g in chart.data_window().iter().flat_map(|w| &w.groups) {
            let _ = writeln!(out, "group {} {}", g.hidden, quoted(&g.label));
            for w in &g.figures {
                let _ = writeln!(out, "figure {} {} {}", quoted(&w.label), rgba(w.word.color), quoted(&w.word.text));
            }
        }
    }
    for d in chart.drawings() {
        let places: Vec<String> = places(d).into_iter().map(number_text).collect();
        let offset = if d.kind == Kind::Channel { d.offset } else { 0.0 };
        let _ = writeln!(out, "drawing {} {} {}", d.kind.name(), places.join(" "), number_text(offset));
    }
}

fn main() {
    let path = std::env::args().nth(1).expect("the file with the scenes");
    let text = std::fs::read_to_string(path).expect("the scenes");
    let all = Json::parse(&text).expect("scenes in JSON");
    let now = time(&all, "now");
    let (mut base, mut top) = (Canvas::new(Arc::new(Even)), Canvas::new(Arc::new(Even)));
    let mut out = String::new();
    for s in all.get("scenes").list() {
        let mut chart = build(s, now);
        chart.finish_studies();
        chart.paint(&mut base, &mut top);
        chart.paint(&mut base, &mut top);
        for own in s.get("steps").list() {
            step(&mut chart, own);
            chart.finish_studies();
            chart.paint(&mut base, &mut top);
        }
        // A new pen, and the countdown's room as the last picture left it.
        (base, top) = (Canvas::new(Arc::new(Even)), Canvas::new(Arc::new(Even)));
        chart.finish_studies();
        chart.paint(&mut base, &mut top);
        let _ = writeln!(out, "==== {}", word(s, "name"));
        dump(&base, &mut out);
        out.push_str("top\n");
        dump(&top, &mut out);
        describe(&chart, &mut out);
    }
    print!("{out}");
}
