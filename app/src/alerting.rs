//! A person's alerts. The server watches prices and keeps them; what is changed while it can't be reached waits here.

use crate::app::App;
use crate::drawing_alerts::follow_drawings;
use crate::settings::Watchlist;
use crate::store;
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::number::{format_price, price_precision};
use tickr_base::object;
use tickr_chart::chart::{AlertLine as ChartLine, Bell};
use tickr_chart::drawing::Drawing;
use tickr_client::stream::Want;
use tickr_feed::time::now;
use tickr_feed::{Feed, Following};
use tickr_market::symbol::ticker_of;
use tickr_server::list_alerts::ListAlert;
use tickr_shared::alerts::{Alert, AlertEvent, AlertLine, Clock, LOG_LIMIT, Term, Watches};
use tickr_shared::news_alert::NewsAlert;
use tickr_shared::portfolio_alert::PortfolioAlert;

const RETRY: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Alerting {
    pub alerts: Vec<Alert>,
    pub log: Vec<AlertEvent>,
    /// What indicators that alerts watch come to now, by alert.
    pub values: HashMap<String, f64>,
    pub lists: Vec<ListAlert>,
    pub portfolio: Option<PortfolioAlert>,
    pub news: Option<NewsAlert>,
    /// Whether the server has them. Until then they are as they last were.
    pub is_connected: bool,
    /// Those changed or deleted while the server was away.
    touched: HashSet<String>,
    following: Vec<Following>,
    sessions: HashMap<String, Vec<tickr_base::session::Session>>,
}

pub fn price_text(price: f64) -> String {
    format_price(price, price_precision(price))
}

fn read_alerts(v: &Json) -> Vec<Alert> {
    v.list().iter().filter_map(Alert::read).collect()
}

fn read_log(v: &Json) -> Vec<AlertEvent> {
    v.list().iter().filter_map(AlertEvent::read).take(LOG_LIMIT).collect()
}

fn read_values(v: &Json) -> HashMap<String, f64> {
    v.entries().iter().filter_map(|(id, v)| Some((id.clone(), v.number()?))).collect()
}

/// Turns an alert that fired or was paused on again.
fn rearm(alert: &mut Alert) {
    if alert.is_expired(now()) {
        alert.expires = None;
    }
    (alert.active, alert.fired) = (true, None);
}

impl Alerting {
    pub fn load(app_store: &store::Store) -> Alerting {
        Alerting {
            alerts: read_alerts(&app_store.read(store::ALERTS)),
            log: read_log(&app_store.read(store::ALERT_LOG)),
            ..Alerting::default()
        }
    }

    pub fn get(&self, id: &str) -> Option<&Alert> {
        self.alerts.iter().find(|a| a.id == id)
    }

    /// How many are on.
    pub fn count(&self) -> usize {
        let lists = self.lists.iter().filter(|a| a.active).count();
        self.alerts.iter().filter(|a| a.active).count()
            + lists
            + usize::from(self.portfolio.as_ref().is_some_and(|a| a.active))
    }

    pub fn clock(&self, symbol: &str, line: &AlertLine) -> Clock {
        let sessions = self.sessions.get(symbol).filter(|_| line.hours.is_some());
        sessions.map_or(Clock::Continuous, |sessions| Clock::for_line(line, sessions))
    }

    /// Where the line of a condition is now.
    pub fn term_level(&self, symbol: &str, term: &Term) -> f64 {
        let clock = if let Watches::Line(line) = &term.watches { self.clock(symbol, line) } else { Clock::Continuous };
        term.level(now(), &clock)
    }

    pub fn level(&self, alert: &Alert) -> f64 {
        if alert.terms[0].study().is_some() {
            return self.values.get(&alert.id).copied().unwrap_or(f64::NAN);
        }
        self.term_level(&alert.symbol, &alert.terms[0])
    }

    /// The lines of those that watch only a price.
    fn lines(&self, symbol: &str) -> Vec<ChartLine> {
        let own = self.alerts.iter().filter(|a| a.symbol == symbol && matches!(a.terms[0].watches, Watches::Price));
        own.map(|a| ChartLine { id: a.id.clone(), price: a.terms[0].price, is_active: a.active }).collect()
    }

    fn bells(&self, symbol: &str) -> HashMap<String, Bell> {
        let mut out: HashMap<String, Bell> = HashMap::new();
        for a in self.alerts.iter().filter(|a| a.symbol == symbol) {
            for (term, line) in a.terms.iter().filter_map(|t| Some((t, t.line()?))) {
                let Some(id) = &line.drawing else { continue };
                if out.get(id).is_some_and(|b| b.is_active && !a.active) {
                    continue;
                }
                let paused = if a.active { "" } else { " (paused)" };
                let title = format!("Alert: {} {}{paused}. Click to edit.", term.condition.name(), line.label);
                let is_level = line.part.is_some() && line.from.1 == line.to.1;
                out.insert(id.clone(), Bell { is_active: a.active, title, price: is_level.then_some(line.from.1) });
            }
        }
        out
    }
}

impl App {
    /// Asks the server for the alerts, and hands it what changed here while it was away.
    pub fn connect_alerts(&mut self) {
        let server = self.markets.server.clone();
        self.mail.ask(
            move || {
                let all = server.json("/api/alerts").ok().filter(|v| matches!(v.get("alerts"), Json::List(_)))?;
                let lists = server.json("/api/list-alerts").unwrap_or_default();
                let news = server.json("/api/news-alert").unwrap_or_default();
                Some((all, lists, server.json("/api/portfolio-alert").unwrap_or_default(), news))
            },
            |app, found| {
                let Some((all, lists, portfolio, news)) = found else {
                    app.later(RETRY, App::connect_alerts);
                    return;
                };
                app.alerting.lists = lists.list().iter().filter_map(ListAlert::read).collect();
                app.alerting.portfolio = PortfolioAlert::read(&portfolio);
                app.alerting.news = NewsAlert::read(&news);
                app.alerts_arrived(&all);
            },
        );
    }

    fn alerts_arrived(&mut self, all: &Json) {
        let theirs = read_alerts(all.get("alerts"));
        let own = &mut self.alerting;
        let touched = std::mem::take(&mut own.touched);
        let mine: Vec<Alert> = own.alerts.iter().filter(|a| touched.contains(&a.id)).cloned().collect();
        let is_gone = |id: &String| !mine.iter().any(|a| a.id == *id) && theirs.iter().any(|a| a.id == *id);
        let removed: Vec<String> = touched.iter().filter(|id| is_gone(id)).cloned().collect();
        let mut merged: Vec<Alert> = Vec::new();
        for a in theirs.iter().filter(|a| !removed.contains(&a.id)) {
            merged.push(mine.iter().find(|m| m.id == a.id).unwrap_or(a).clone());
        }
        merged.extend(mine.iter().filter(|m| !theirs.iter().any(|a| a.id == m.id)).cloned());
        own.is_connected = true;
        own.values = read_values(all.get("values"));
        own.log = read_log(all.get("log"));
        own.alerts = merged;
        if !(mine.is_empty() && removed.is_empty()) {
            self.send_alerts(mine, removed);
        }
        self.listen_to_alerts();
        self.alerts_changed();
    }

    fn listen_to_alerts(&mut self) {
        if !self.alerting.following.is_empty() {
            return;
        }
        type On = fn(&mut App, &Json);
        let events: [(&'static str, On); 5] = [
            ("snapshot", |app, v| {
                app.alerting.alerts = read_alerts(v.get("alerts"));
                app.alerting.log = read_log(v.get("log"));
                app.alerts_changed();
            }),
            ("alerts", |app, v| {
                app.alerting.alerts = read_alerts(v);
                app.alerts_changed();
            }),
            ("log", |app, v| {
                app.alerting.log = read_log(v);
                app.alerts_changed();
            }),
            ("values", |app, v| app.alerting.values = read_values(v)),
            ("fired", App::alert_fired),
        ];
        for (event, on) in events {
            let mail = self.mail.clone();
            let heard = move |v: &Json| {
                let v = v.clone();
                mail.post(move |app| on(app, &v));
            };
            let following = self.markets.stream.listen(vec![Want::Alerts], event, std::sync::Arc::new(heard));
            self.alerting.following.push(following);
        }
    }

    fn alert_fired(&mut self, v: &Json) {
        let Some(event) = AlertEvent::read(v) else { return };
        let is_same = |l: &AlertEvent| l.time == event.time && l.alert == event.alert && l.symbol == event.symbol;
        self.alerting.log.retain(|l| !is_same(l));
        self.alerting.log.insert(0, event.clone());
        self.alerting.log.truncate(LOG_LIMIT);
        let body = event.message.clone().unwrap_or_else(|| format!("Price {}", price_text(event.price)));
        let symbol = event.symbol.clone();
        if symbol.is_empty() {
            self.toast(&event.text, &body);
        } else {
            self.toast_opening(&event.text, &body, move |app| app.select_symbol(&symbol));
        }
        if v.get("quiet").bool() != Some(true) {
            tickr_base::system::notify(&event.text, &body);
        }
        self.alerts_changed();
    }

    /// Shows alerts as they are now on every chart, and remembers them.
    fn alerts_changed(&mut self) {
        let alerts: Vec<Json> = self.alerting.alerts.iter().map(Alert::json).collect();
        let log: Vec<Json> = self.alerting.log.iter().map(AlertEvent::json).collect();
        self.store.write(store::ALERTS, &alerts.into());
        self.store.write(store::ALERT_LOG, &log.into());
        self.save_soon();
        self.learn_sessions();
        let all: Vec<u64> = self.panes.iter().map(|p| p.id).collect();
        all.into_iter().for_each(|id| self.show_alerts_on(id));
    }

    /// Fetches when the markets of alerts on lines are open, as such lines stand still while they aren't.
    fn learn_sessions(&mut self) {
        let wants = |a: &&Alert| a.terms.iter().any(|t| t.line().is_some_and(|l| l.hours.is_some()));
        let symbols: HashSet<String> = self.alerting.alerts.iter().filter(wants).map(|a| a.symbol.clone()).collect();
        for symbol in symbols {
            if self.alerting.sessions.contains_key(&symbol) {
                continue;
            }
            let lines = self.alerting.alerts.iter().filter(|a| a.symbol == symbol);
            let from = lines.flat_map(|a| &a.terms).filter_map(|t| t.line().map(|l| l.from.0.min(l.to.0))).min();
            self.want_sessions(&symbol, from.unwrap_or_else(now));
        }
    }

    pub fn want_sessions(&mut self, symbol: &str, from: Time) {
        self.alerting.sessions.entry(symbol.to_string()).or_default();
        let (feed, symbol) = (self.markets.clone(), symbol.to_string());
        self.mail.ask(
            move || (feed.sessions(&symbol, from, now() + 14 * tickr_base::date::DAY).ok().flatten(), symbol),
            |app, (found, symbol)| {
                match found {
                    Some(sessions) => app.alerting.sessions.insert(symbol, sessions),
                    None => app.alerting.sessions.remove(&symbol),
                };
            },
        );
    }

    pub fn show_alerts_on(&mut self, id: u64) {
        let Some(pane) = self.panes.iter_mut().find(|p| p.id == id) else { return };
        let symbol = pane.settings.symbol.clone();
        pane.chart.set_alerts(self.alerting.lines(&symbol));
        pane.chart.set_bells(self.alerting.bells(&symbol));
    }

    fn send_alerts(&self, set: Vec<Alert>, remove: Vec<String>) {
        let server = self.markets.server.clone();
        let scripts = self.scripts.clone();
        let change = object! { "set" => set.iter().map(Alert::json).collect::<Vec<Json>>(), "remove" => remove };
        self.mail.ask(
            move || -> Result<bool, String> {
                let said = |e: tickr_feed::FeedError| e.message;
                let answer = server.send("PATCH", "/api/alerts", &change).map_err(said)?;
                let mut has_all = true;
                for hash in answer.get("missingScripts").list().iter().filter_map(Json::text) {
                    let Some(source) = scripts.source_by_hash(hash) else {
                        has_all = false;
                        continue;
                    };
                    let path = format!("/api/scripts/{hash}");
                    server.send("PUT", &path, &object! { "source" => source }).map_err(said)?;
                }
                Ok(has_all)
            },
            |app, done| match done {
                Ok(true) => {}
                Ok(false) => app.toast(
                    "A script alert can't run",
                    "That version of its script is no longer on this computer. Recreate the alert.",
                ),
                Err(e) => app.toast("Couldn't save alerts", &e),
            },
        );
    }

    /// Puts alerts in, or in the place of those with their ids, and takes others out.
    pub fn change_alerts(&mut self, set: Vec<Alert>, remove: Vec<String>) {
        let own = &mut self.alerting;
        own.alerts.retain(|a| !remove.contains(&a.id));
        for alert in &set {
            match own.alerts.iter_mut().find(|a| a.id == alert.id) {
                Some(held) => held.clone_from(alert),
                None => own.alerts.push(alert.clone()),
            }
        }
        if own.is_connected {
            self.send_alerts(set, remove);
        } else {
            own.touched.extend(set.into_iter().map(|a| a.id).chain(remove));
        }
        self.alerts_changed();
    }

    fn change_alert(&mut self, id: &str, change: impl FnOnce(&mut Alert)) {
        if let Some(mut alert) = self.alerting.get(id).cloned() {
            change(&mut alert);
            self.change_alerts(vec![alert], Vec::new());
        }
    }

    pub fn move_alert(&mut self, id: &str, price: f64) {
        self.change_alert(id, |a| {
            a.terms[0].price = price;
            rearm(a);
        });
    }

    pub fn toggle_alert(&mut self, id: &str) {
        self.change_alert(id, |a| if a.active { a.active = false } else { rearm(a) });
    }

    pub fn delete_alert(&mut self, id: &str) {
        let Some(removed) = self.alerting.get(id).cloned() else { return };
        self.change_alerts(Vec::new(), vec![id.to_string()]);
        let is_plain = removed.terms.len() == 1 && removed.terms[0].study().is_none();
        let at = if is_plain { format!(" at {}", price_text(removed.terms[0].price)) } else { String::new() };
        self.undo_toast(&format!("Deleted {} alert{at}", ticker_of(&removed.symbol)), move |app| {
            if app.alerting.get(&removed.id).is_none() {
                app.change_alerts(vec![removed.clone()], Vec::new());
            }
        });
    }

    pub fn clear_alert_log(&mut self) {
        self.alerting.log.clear();
        self.alerts_changed();
        let server = self.markets.server.clone();
        self.mail.ask(move || server.send("DELETE", "/api/alerts/log", &Json::Null).is_ok(), |_, _| {});
    }

    pub fn follow_drawn_alerts(&mut self, symbol: &str, drawings: &[Drawing]) {
        let mut next = self.alerting.alerts.clone();
        if follow_drawings(&mut next, symbol, drawings) {
            let is_new = |a: &Alert| self.alerting.get(&a.id) != Some(a);
            let moved = next.into_iter().filter(is_new).collect();
            self.change_alerts(moved, Vec::new());
        }
    }

    pub fn change_list_alerts(&mut self, next: Vec<ListAlert>) {
        let before = std::mem::replace(&mut self.alerting.lists, next);
        let next = &self.alerting.lists;
        let set: Vec<Json> = next.iter().filter(|a| !before.contains(a)).map(ListAlert::json).collect();
        let is_gone = |a: &&ListAlert| !next.iter().any(|n| n.id == a.id);
        let remove: Vec<String> = before.iter().filter(is_gone).map(|a| a.id.clone()).collect();
        let server = self.markets.server.clone();
        self.mail.ask(
            move || server.send("POST", "/api/list-alerts", &object! { "set" => set, "remove" => remove }),
            |app, answer| match answer {
                Ok(all) => app.alerting.lists = all.list().iter().filter_map(ListAlert::read).collect(),
                Err(e) => {
                    app.alerting.lists = before;
                    app.toast("Couldn’t save the alert", &e.message);
                }
            },
        );
    }

    pub fn delete_list_alert(&mut self, id: &str) {
        let Some(removed) = self.alerting.lists.iter().find(|a| a.id == id).cloned() else { return };
        self.change_list_alerts(self.alerting.lists.iter().filter(|a| a.id != id).cloned().collect());
        self.undo_toast(&format!("Deleted the alert on {}", removed.list_name), move |app| {
            let mut all = app.alerting.lists.clone();
            all.push(removed.clone());
            app.change_list_alerts(all);
        });
    }

    /// Keeps alerts on watchlists to the symbols those have now.
    pub fn follow_lists(&mut self) {
        let lists = &self.settings.watchlists;
        let follow = |a: &ListAlert| {
            let list: Option<&Watchlist> = lists.iter().find(|l| l.id == a.list);
            list.map_or_else(
                || a.clone(),
                |l| {
                    let name = l.name.chars().take(60).collect();
                    ListAlert { list_name: name, symbols: l.symbols.clone(), ..a.clone() }
                },
            )
        };
        let next: Vec<ListAlert> = self.alerting.lists.iter().map(follow).collect();
        if next != self.alerting.lists {
            self.change_list_alerts(next);
        }
    }

    pub fn set_portfolio_alert(&mut self, next: Option<PortfolioAlert>) {
        let body = next.as_ref().map(PortfolioAlert::json);
        let before = std::mem::replace(&mut self.alerting.portfolio, next);
        let server = self.markets.server.clone();
        self.mail.ask(
            move || match body {
                Some(body) => server.send("PUT", "/api/portfolio-alert", &body),
                None => server.send("DELETE", "/api/portfolio-alert", &Json::Null),
            },
            |app, answer| match answer {
                Ok(v) => app.alerting.portfolio = PortfolioAlert::read(&v),
                Err(e) => {
                    app.alerting.portfolio = before;
                    app.toast("Couldn’t save the portfolio alert", &e.message);
                }
            },
        );
    }

    pub fn set_news_alert(&mut self, next: Option<NewsAlert>) {
        let body = next.as_ref().map(NewsAlert::json);
        let before = std::mem::replace(&mut self.alerting.news, next);
        let server = self.markets.server.clone();
        self.mail.ask(
            move || match body {
                Some(body) => server.send("PUT", "/api/news-alert", &body),
                None => server.send("DELETE", "/api/news-alert", &Json::Null),
            },
            |app, answer| match answer {
                Ok(v) => app.alerting.news = NewsAlert::read(&v),
                Err(e) => {
                    app.alerting.news = before;
                    app.toast("Couldn’t save the alert", &e.message);
                }
            },
        );
    }

    pub fn delete_news_alert(&mut self) {
        let Some(removed) = self.alerting.news.clone() else { return };
        self.set_news_alert(None);
        self.undo_toast("Deleted the earnings and news alert", move |app| app.set_news_alert(Some(removed.clone())));
    }

    pub fn delete_portfolio_alert(&mut self) {
        let Some(removed) = self.alerting.portfolio.clone() else { return };
        self.set_portfolio_alert(None);
        self.undo_toast("Deleted the portfolio alert", move |app| app.set_portfolio_alert(Some(removed.clone())));
    }
}
