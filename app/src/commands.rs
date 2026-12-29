//! What the keys do, and the list of everything there is to do.

use crate::act::{Act, act};
use crate::app::{App, Dialog, Want, on};
use crate::bundled::BUNDLED;
use crate::panels::{Tab, TradeTab};
use crate::shell::chart_key;
use crate::toolbar::{intervals, layouts};
use crate::tools::{TOOLS, shortcut};
use crate::widgets::{View, button, dialog, foot, primary, title};
use tickr_base::interval::Interval;
use tickr_base::zone::{Clock, Zone};
use tickr_chart::drawing::{Kind, Tool};
use tickr_chart::price_bars::Style;
use tickr_feed::time::now;
use tickr_market::symbol::{Market, market_of, ticker_of};
use tickr_study::catalog;
use tickr_study::instance::Defs;
use tickr_ui::{Key, Mods, Palette, column, list, row, scroll, text};

/// Reads a day, and maybe a time of it, in the person's own zone. A day alone means its noon.
pub fn read_moment(text: &str) -> Option<i64> {
    let (day, time) = text.trim().split_once([' ', 'T']).map_or((text.trim(), None), |(d, t)| (d, Some(t)));
    let mut parts = day.split('-').map(|n| n.parse::<i64>().ok());
    let (year, month, date) = (parts.next()??, parts.next()??, parts.next()??);
    if parts.next().is_some() || year < 1000 {
        return None;
    }
    let (hour, minute) = match time {
        Some(time) => {
            let (h, m) = time.split_once(':')?;
            (h.parse().ok()?, m.parse().ok().filter(|_| m.len() == 2)?)
        }
        None => (12, 0),
    };
    let own = tickr_base::date::Date { year, month, day: date };
    let is_real = tickr_base::date::Date::from_days(own.days()) == own && hour < 24 && minute < 60;
    is_real.then(|| Zone::local().moment(own.start() + (hour * 60 + minute) * 60_000))
}

#[derive(Clone)]
struct Command {
    group: &'static str,
    label: String,
    hint: String,
    keywords: String,
    alias: String,
    on: Act,
}

/// How well a text fits what is looked for. None when it doesn't.
pub fn match_score(query: &str, text: &str) -> Option<f64> {
    let hay = text.to_lowercase();
    let mut score = 0.0;
    let mut is_any = false;
    for word in query.to_lowercase().split_whitespace() {
        is_any = true;
        if let Some(at) = hay.find(word) {
            let is_start = hay[..at].chars().next_back().is_none_or(|c| c.is_whitespace() || ":·(/-".contains(c));
            score += match (at, is_start) {
                (0, _) => 30.0,
                (_, true) => 20.0,
                _ => 10.0,
            };
            continue;
        }
        let mut last: Option<usize> = None;
        let mut gaps = 0;
        for c in word.chars() {
            let from = last.map_or(0, |k| k + 1);
            let next = hay.chars().skip(from).position(|own| own == c)? + from;
            gaps += last.map_or(0, |last| next - last - 1);
            last = Some(next);
        }
        if gaps > 3 * word.chars().count() {
            return None;
        }
        score += (8.0 - gaps as f64).max(1.0);
    }
    Some(if is_any { score - text.chars().count() as f64 / 100.0 } else { 0.0 })
}

pub struct CommandList {
    words: String,
    shown: Vec<Command>,
    at: usize,
}

const ROW: f64 = 33.0;
const MOST: usize = 60;

impl CommandList {
    fn choose(&mut self, app: &mut App, k: usize) {
        if let Some(command) = self.shown.get(k).cloned() {
            app.close_dialog();
            command.on.on(app);
        }
    }
}

impl Dialog for CommandList {
    fn view(&self, app: &App) -> View {
        let p = app.palette;
        let field = tickr_ui::field("palette", self.words.clone(), |words| act(move |app| app.look_up(&words)));
        let field = field.placeholder("Search or run a command").focused().height(46.0).size(14.0);
        let field = field.pad_xy(14.0, 0.0).line_below(p.border);
        let (shown, at) = (self.shown.clone(), self.at);
        let count = shown.len();
        let line = move |k: usize| {
            let own = &shown[k];
            row()
                .height(ROW)
                .pad_xy(14.0, 0.0)
                .gap(10.0)
                .when(k == at, |n| n.back(p.hover))
                .child(text(own.group).size(11.0).color(p.muted).width(96.0))
                .child(text(own.label.clone()).grow().shrink())
                .child(text(own.hint.clone()).size(11.0).color(p.muted))
                .press(on(move |d: &mut CommandList, app| d.choose(app, k)))
                .unfocusable()
                .hover(move |at| at.map(|_| on(move |d: &mut CommandList, _| d.at = k)))
        };
        let from = at as f64 * ROW;
        let rows = scroll("palette:list", column().pad_xy(0.0, 4.0).child(list(count, ROW, line)));
        let rows = rows.reveal(from, from + ROW + 8.0, at as u64 + 1);
        let none = (count == 0).then(|| row().pad_xy(14.0, 8.0).child(text("Nothing matches.").color(p.muted)));
        dialog(&p, 560.0)
            .child(field)
            .maybe(none)
            .child(column().most_height((app.size.1 * 0.6).clamp(160.0, 420.0)).child(rows))
    }

    fn key(&mut self, app: &mut App, key: &Key, _mods: Mods) -> bool {
        let count = self.shown.len().max(1);
        match key {
            Key::Down => self.at = (self.at + 1) % count,
            Key::Up => self.at = (self.at + count - 1) % count,
            Key::Enter => self.choose(app, self.at),
            _ => return false,
        }
        true
    }
}

struct Shortcuts;

const SHORTCUTS: [(&str, &[(&str, &str)]); 4] = [
    (
        "Symbols and intervals",
        &[
            ("Type a letter", "Search symbols"),
            ("Type a number", "Change interval: 5, 45m, 90s, 4h, 1D, 2W, 3M"),
            ("/", "Indicators"),
            ("Ctrl K", "Command palette: find anything"),
            ("?", "This list"),
        ],
    ),
    (
        "Chart",
        &[
            ("Drag, scroll sideways", "Pan"),
            ("Scroll", "Zoom"),
            ("Drag the price or time axis", "Scale"),
            ("Double-click an axis", "Auto-fit it"),
            ("← → on the chart", "Step through bars (Shift for ten)"),
            ("↑ ↓, Home End", "Zoom, jump to first or last bar"),
            ("Alt R", "Reset chart view"),
            ("Alt G", "Go to a date"),
            ("Alt Enter", "Maximize a chart, or show all charts again"),
            ("Right-click", "Chart menu"),
        ],
    ),
    (
        "Drawing",
        &[
            ("Alt T W P", "Trend line, arrow, parallel channel"),
            ("Alt H V", "Horizontal, vertical line"),
            ("Alt B F N", "Rectangle, Fibonacci, text"),
            ("Alt L K", "Long, short position"),
            ("Alt M, Shift+drag", "Measure"),
            ("Esc", "Cancel, back to cursor"),
            ("Delete", "Remove the selected drawings"),
            ("Ctrl C, Ctrl V", "Copy the selected drawings, paste copies"),
            ("Ctrl+click, Ctrl+drag", "Select several drawings"),
            ("Ctrl Z, Ctrl Shift Z", "Undo, redo"),
        ],
    ),
    (
        "Alerts, replay, export",
        &[
            ("Alt A", "New price alert"),
            ("Shift →", "Step bar replay forward"),
            ("Alt S", "Download chart image"),
            ("Ctrl S", "Save settings for your other devices"),
        ],
    ),
];

impl Dialog for Shortcuts {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let section = |(name, all): &(&'static str, &'static [(&'static str, &'static str)])| {
            let line = |(keys, what): &(&'static str, &'static str)| {
                let keys = text(*keys).width(168.0);
                row().gap(14.0).child(keys).child(text(*what).flows().color(p.muted).grow().shrink())
            };
            let head = text(*name).size(12.0).bold().color(p.muted);
            column().gap(6.0).width(350.0).child(head).children(all.iter().map(line))
        };
        let halves = [&SHORTCUTS[..2], &SHORTCUTS[2..]];
        let half = |all: &[(&'static str, &'static [(&'static str, &'static str)])]| {
            column().gap(16.0).children(all.iter().map(section))
        };
        let done = primary(p, "Done", act(App::close_dialog));
        dialog(p, 756.0)
            .pad(16.0)
            .gap(12.0)
            .child(title("Keyboard shortcuts"))
            .child(row().across(tickr_ui::Across::Start).gap(24.0).children(halves.map(half)))
            .child(foot(None, vec![done]))
    }

    fn key(&mut self, app: &mut App, key: &Key, _mods: Mods) -> bool {
        let is_enter = *key == Key::Enter;
        if is_enter {
            app.close_dialog();
        }
        is_enter
    }

    fn top(&self) -> Option<f64> {
        None
    }
}

impl App {
    pub fn open_shortcuts(&mut self) {
        self.open(Shortcuts);
    }

    pub fn open_palette(&mut self) {
        if !self.is_open::<CommandList>() {
            self.open(CommandList { words: String::new(), shown: Vec::new(), at: 0 });
            self.look_up("");
        }
    }

    fn look_up(&mut self, words: &str) {
        let query = words.trim();
        let score = |c: &Command| {
            let score = match_score(query, &format!("{}: {} {}", c.group, c.label, c.keywords))?;
            Some(if !c.alias.is_empty() && c.alias.eq_ignore_ascii_case(query) { score + 100.0 } else { score })
        };
        let mut scored: Vec<(f64, Command)> =
            self.commands(query).into_iter().filter_map(|c| Some((score(&c)?, c))).collect();
        if !query.is_empty() {
            scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        }
        let shown = scored.into_iter().take(MOST).map(|(_, c)| c).collect();
        let words = words.to_string();
        self.with(|d: &mut CommandList, _| (d.words, d.shown, d.at) = (words, shown, 0));
        self.wants.push(Want::ScrollTo("palette:list", 0.0));
    }

    fn commands(&self, query: &str) -> Vec<Command> {
        let pane = self.active();
        let id = pane.id;
        let mut out: Vec<Command> = Vec::new();
        let mut add = |group: &'static str, label: &str, on: Act, more: [&str; 3]| {
            let [hint, keywords, alias] = more.map(str::to_string);
            out.push(Command { group, label: label.to_string(), hint, keywords, alias, on });
        };
        let none = ["", "", ""];
        if !query.is_empty() {
            let words = query.to_uppercase();
            let label = format!("Search symbols for “{query}”");
            add("Symbol", &label, act(move |app| app.search_symbol(&words)), none);
        }
        let mut seen: Vec<&String> = Vec::new();
        for symbol in self.settings.watchlists.iter().flat_map(|l| &l.symbols) {
            if seen.contains(&symbol) {
                continue;
            }
            seen.push(symbol);
            let own = symbol.clone();
            add("Symbol", &ticker_of(symbol), act(move |app| app.select_symbol(&own)), ["", symbol, ""]);
        }
        for i in intervals().flat_map(|(_, all)| all) {
            let short = i.to_string();
            add("Interval", &i.name(), act(move |app| app.select_interval(i)), [&i.label(), &short, &short]);
        }
        for (style, _, name) in Style::ALL {
            add("Chart type", name, act(move |app| app.set_style(id, style)), none);
        }
        for def in catalog::built_in() {
            let on = act(move |app| {
                let id = app.active_id();
                app.add_study(id, def);
            });
            let words = format!("{} {}", def.group.name(), def.author.as_deref().unwrap_or(""));
            add("Add indicator", &def.name, on, ["", &words, &def.id]);
        }
        let own = self.scripts.all().into_iter().map(|s| (s.id, s.name, "Scripts".to_string()));
        let bundled = BUNDLED.iter();
        let bundled =
            bundled.map(|b| (b.id.to_string(), b.name.to_string(), format!("{} {}", b.group.name(), b.author)));
        for (script, name, words) in own.chain(bundled) {
            let study = crate::scripts::study_id(&script);
            let on = act(move |app| {
                let id = app.active_id();
                if let Some(def) = app.scripts.find(&study) {
                    app.add_study(id, &def);
                }
            });
            add("Add indicator", &name, on, ["", &words, &script]);
        }
        for t in TOOLS {
            let tool = t.tool();
            add("Draw", t.label, act(move |app| app.select_tool(tool)), [t.key, "", ""]);
        }
        for (kind, name, key) in [(Kind::Long, "Long position", "Alt+L"), (Kind::Short, "Short position", "Alt+K")] {
            add("Draw", name, act(move |app| app.select_tool(Tool::Draw(kind))), [key, "", ""]);
        }
        for l in &self.layouts {
            let own = l.id.clone();
            add("Layout", &format!("Open {}", l.name), act(move |app| app.use_layout(&own)), none);
        }
        for l in layouts().flat_map(|(_, all)| all) {
            add("Layout", &l.def().title, act(move |app| app.set_layout(l)), none);
        }
        type Job = fn(&mut App);
        let mut does = |group: &'static str, label: &str, job: Job, more: [&str; 3]| add(group, label, act(job), more);
        does("Show", "Watchlist", |app| app.open_tab(Tab::Watch), none);
        does("Show", "Alerts", |app| app.open_tab(Tab::Alerts), none);
        does("Show", "Screener", |app| app.open_tab(Tab::Screen), none);
        let words = ["", "gainers losers gaps unusual volume", ""];
        does("Show", "Market movers", App::open_movers, words);
        does("Show", "Market heatmap", App::open_heatmap, ["", "crypto stocks perps treemap", ""]);
        does("Show", "Yield curve", App::open_yields, none);
        does("Show", "Objects on the chart", |app| app.open_chart_tab(false), none);
        does("Show", "Data window", |app| app.open_chart_tab(true), none);
        does("Show", "Portfolio", |app| app.open_trade_tab(TradeTab::Portfolio), none);
        does("Show", "Trading journal", |app| app.open_trade_tab(TradeTab::Journal), none);
        does("Show", "Paper trading", |app| app.open_trade_tab(TradeTab::Paper), none);
        does("Show", "Depth-of-market ladder", |app| app.open_trade_tab(TradeTab::Ladder), none);
        does("Show", "Symbol info and fundamentals", |app| app.open_tab(Tab::Info), none);
        let words = ["", "table compare returns volatility rating week month year", ""];
        does("Show", "Watchlist performance", App::open_performance, words);
        does("Show", "Watchlist news", App::open_list_news, ["", "stories headlines", ""]);
        let words = ["", "revenue profit earnings margin fundamentals growth years", ""];
        does("Show", "Compare companies", App::open_companies, words);
        let words = ["", "calendar ex-dividend reports", ""];
        does("Show", "Earnings and dividends", App::open_stock_calendar, words);
        does("Alerts", "New alert", |app| app.new_price_alert(None), ["Alt+A", "", ""]);
        let words = ["", "report results filing story headline", ""];
        does("Alerts", "Earnings and news alert…", App::edit_news_alert, words);
        let words = ["", "portfolio day loss holding move", ""];
        does("Alerts", "Portfolio alert…", App::edit_portfolio_alert, words);
        does("Alerts", "Send alerts to Telegram, Discord, ntfy…", App::open_notifiers, none);
        does("Chart", "Indicators…", |app| app.open_studies(None), ["/", "", ""]);
        does("Chart", "Compare symbol…", App::compare_symbol, none);
        let note = format!("Note on {}", ticker_of(pane.symbol()));
        does("Chart", &note, App::write_symbol_note, none);
        does(
            "Chart",
            "Table of bars…",
            |app| app.open_bar_table(app.active_id()),
            ["", "view data values history", ""],
        );
        does("Chart", "Seasonals", |app| app.open_seasonals(app.active_id()), ["", "yearly seasonality", ""]);
        if market_of(pane.symbol()) == Market::Us {
            does("Chart", "Options…", |app| app.open_options(app.active_id()), none);
        }
        let replay = if pane.is_replaying() { "Stop bar replay" } else { "Bar replay" };
        does("Chart", replay, |app| app.toggle_replay(app.active_id()), none);
        let words = ["", "candle colors background grid crosshair font time zone countdown", ""];
        does("Chart", "Chart settings…", App::open_chart_settings, words);
        does("Chart", "Reset chart view", |app| app.reset_view(app.active_id()), ["Alt+R", "", ""]);
        does("Chart", "Go to date…", App::ask_date, ["Alt+G", "", ""]);
        if self.panes.len() > 1 {
            let name = if self.is_maximized { "Show all charts" } else { "Maximize chart" };
            does("Layout", name, |app| app.toggle_maximized(app.active_id()), ["Alt+Enter", "", ""]);
        }
        let hide = if self.settings.drawings_hidden { "Show all drawings" } else { "Hide all drawings" };
        does("Chart", hide, |app| app.show_drawings(app.settings.drawings_hidden), none);
        does("Chart", "Remove all drawings", |app| app.clear_drawings(app.active_id()), none);
        does("Chart", "Download chart image", App::save_picture, ["Alt+S", "", ""]);
        does("Chart", "Copy chart image", App::copy_picture, none);
        does("Chart", "Export chart data (CSV)", App::export_bars, none);
        let theme = if self.settings.is_dark { "Light theme" } else { "Dark theme" };
        does("App", theme, App::toggle_theme, ["", "theme", ""]);
        let side = if self.settings.has_sidebar { "Hide sidebar" } else { "Show sidebar" };
        does("App", side, App::toggle_sidebar, none);
        does("App", "Back up everything…", App::back_up, none);
        does("App", "Restore from backup…", App::ask_backup, none);
        does("App", "Bring charts from the browser", App::move_from_browser, none);
        does("App", "Quit tickr", App::quit, ["", "exit stop server alerts close", ""]);
        does("App", "Keyboard shortcuts", App::open_shortcuts, ["?", "", ""]);
        let words = ["", "api key connect us stocks replace reset remove disconnect", ""];
        does("App", "Alpaca keys…", App::open_keys, words);
        does("App", "Server health", App::open_health, ["", "status alerts alpaca disk", ""]);
        out
    }

    pub fn ask_interval(&mut self, first: &str) {
        self.ask_words("Interval, e.g. 7m, 90s, 2h, 3D, 100T", first, "Apply", |app, words| {
            if let Some(interval) = Interval::parse(words) {
                app.select_interval(interval);
            } else if words.chars().filter(|c| c.is_alphabetic()).count() > 1 {
                app.search_symbol(&words.to_uppercase());
            } else {
                app.toast(&format!("\"{words}\" isn't an interval"), "Try 5, 45m, 90s, 4h, 1D, 2W or 3M.");
            }
        });
        if !first.is_empty() {
            // What comes next goes on after the first digit.
            self.wants.push(Want::CaretToEnd);
        }
    }

    pub fn ask_date(&mut self) {
        let id = self.active_id();
        self.ask_words(
            "Go to date, e.g. 2026-03-14 or 2026-03-14 15:30",
            "",
            "Go",
            move |app, words| match read_moment(words) {
                Some(time) => app.go_to(id, time.min(now())),
                None => app.toast(
                    &format!("\"{words}\" isn't a date"),
                    "Try 2026-03-14, or 2026-03-14 15:30 for a time of day.",
                ),
            },
        );
    }

    /// A key that neither a field nor a dialog took.
    pub fn key(&mut self, key: &Key, mods: Mods, is_typing: bool) {
        let id = self.active_id();
        if let Key::Text(letters) = key {
            let letter = letters.to_lowercase();
            if mods.ctrl && !mods.alt && !mods.shift {
                match letter.as_str() {
                    "s" => return self.save_to_devices(),
                    "k" => return self.open_palette(),
                    "q" => return self.wants.push(Want::Quit),
                    _ => {}
                }
            }
            if mods.alt && !mods.ctrl {
                match letter.as_str() {
                    "r" => self.reset_view(id),
                    "g" => self.ask_date(),
                    "s" => self.save_picture(),
                    "a" => self.new_price_alert(None),
                    other => {
                        if let Some(tool) = other.chars().next().and_then(shortcut) {
                            self.select_tool(tool);
                        }
                    }
                }
                return;
            }
            if mods.ctrl && letter == "z" && !mods.shift && self.undo_newest() {
                return;
            }
        }
        if is_typing {
            return;
        }
        if mods.alt && *key == Key::Enter {
            return self.toggle_maximized(id);
        }
        if mods.shift && *key == Key::Right && self.active().is_replaying() {
            return self.step_replay(id);
        }
        if self.is_tab_open(Tab::Screen) && self.screen_key(key) {
            return;
        }
        if self.panels.has_watch_keys && self.is_tab_open(Tab::Watch) && matches!(key, Key::Up | Key::Down) {
            return self.step_watch(if *key == Key::Down { 1 } else { -1 });
        }
        if let Some(own) = chart_key(key, mods)
            && self.active_mut().chart.key(own, mods.shift)
        {
            return;
        }
        let Key::Text(letters) = key else { return };
        if mods.ctrl {
            return;
        }
        match letters.chars().next() {
            Some('/') => self.open_studies(None),
            Some('?') => self.open_shortcuts(),
            Some(c) if c.is_ascii_digit() => self.ask_interval(letters),
            Some(c) if c.is_alphabetic() => self.search_symbol(&letters.to_uppercase()),
            _ => {}
        }
    }
}

/// The clock on the wall, for what is shown by the minute.
pub fn wall_clock() -> Clock {
    Zone::local().clock(now())
}

pub fn quiet_button(p: &Palette, label: &str, on: Act) -> View {
    button(p, label, on).ring(p.border)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_that_begin_a_text_fit_it_best() {
        let score = |q: &str, t: &str| match_score(q, t).unwrap_or(-1.0);
        assert!(
            score("rsi", "RSI") > score("rsi", "Stoch RSI") && score("rsi", "Stoch RSI") > score("rsi", "Diversity")
        );
        assert!(match_score("trndln", "Trend line").is_some());
        assert_eq!(match_score("zq", "Trend line"), None);
        assert_eq!(match_score("", "Trend line"), Some(0.0));
    }

    #[test]
    fn days_are_read_with_or_without_a_time() {
        let zone = Zone::local();
        let at = |t: &str| read_moment(t).map(|t| zone.clock(t)).map(|c| (c.date().day, c.hour(), c.minute()));
        assert_eq!(at("2026-03-14"), Some((14, 12, 0)));
        assert_eq!(at("2026-03-14 15:30"), Some((14, 15, 30)));
        for bad in ["2026-02-30", "14.3.2026", "2026-03-14 25:00", "2026-3", ""] {
            assert_eq!(read_moment(bad), None, "{bad}");
        }
    }
}
