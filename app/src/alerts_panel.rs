//! The alerts there are, and those that fired.

use crate::act::{Act, act};
use crate::alerting::price_text;
use crate::app::App;
use crate::widgets::{View, button, icons, pic, small_icon};
use tickr_base::zone::{Zone, format_time};
use tickr_feed::time::now;
use tickr_market::symbol::ticker_of;
use tickr_server::list_alerts::ListAlert;
use tickr_shared::alerts::{Alert, AlertEvent, Watches};
use tickr_shared::news_alert::NewsAlert;
use tickr_ui::{column, row, scroll, text};

fn capitalized(words: &str) -> String {
    let mut letters = words.chars();
    letters.next().map_or(String::new(), |first| first.to_uppercase().chain(letters).collect())
}

/// What is told of an alert, whatever it is on.
struct Told {
    name: String,
    condition: String,
    message: String,
    state: &'static str,
    is_active: bool,
}

impl App {
    fn alert_words(&self, a: &Alert) -> String {
        let level = self.alerting.level(a);
        let own = &a.terms[0];
        if a.terms.len() > 1 {
            let price = if own.line().is_some() { level } else { own.price };
            let words = capitalized(a.describe("", &price_text(price)).trim());
            let mut studies = a.studies().peekable();
            let on_close = studies.peek().is_some() && studies.all(|s| s.on_close);
            return format!("{words}{}", if on_close { " · bar close" } else { "" });
        }
        match &own.watches {
            Watches::Price => format!("{} {}", own.condition.name(), price_text(own.price)),
            Watches::Study(study) => {
                let words = capitalized(a.describe("", "").trim());
                let close = if study.on_close { " close" } else { "" };
                let now = match level {
                    v if !v.is_finite() => String::new(),
                    v if study.script.is_some() => format!(" · {} now", if v >= 0.5 { "on" } else { "off" }),
                    v => format!(" · now {}", price_text(v)),
                };
                format!("{words} · {}{close}{now}", study.interval.label())
            }
            Watches::Line(line) => {
                let what = if line.offset.is_some() { "channel" } else { &line.label };
                let verb = own.condition.name();
                if level.is_finite() {
                    format!("{verb} {what} · now {}", price_text(level))
                } else {
                    format!("{verb} {what} · line has ended")
                }
            }
        }
    }

    fn alert_row(&self, told: Told, [open, toggle, edit, delete]: [Act; 4]) -> View {
        let p = &self.palette;
        let message = (!told.message.is_empty()).then(|| text(told.message).size(11.0).color(p.muted).shrink());
        let main = column().grow().shrink().when(!told.is_active, |n| n.alpha(0.55));
        let main = main.child(text(told.name).bold()).child(text(told.condition).size(12.0).figures().flows());
        let (pause, hint) = if told.is_active { (icons::PAUSE, "Pause") } else { (icons::PLAY, "Resume") };
        row()
            .gap(4.0)
            .pads(6.0, 6.0, 6.0, 12.0)
            .hover_back(p.hover)
            .child(main.maybe(message))
            .child(text(told.state).size(11.0).color(p.muted))
            .child(small_icon(p, pause, hint, toggle))
            .child(small_icon(p, icons::EDIT, "Edit", edit))
            .child(small_icon(p, icons::CLOSE, "Delete", delete))
            .press(open)
    }

    fn own_alert_row(&self, a: &Alert) -> View {
        let of = |job: fn(&mut App, &str)| {
            let id = a.id.clone();
            act(move |app| job(app, &id))
        };
        let symbol = a.symbol.clone();
        let until = a
            .expires
            .filter(|_| a.active)
            .map_or(String::new(), |t| format!(" · until {}", format_time(t, "MMM d, HH:mm", &Zone::local())));
        let every = if a.repeat { " · every time" } else { "" };
        let state = match a {
            a if a.active => "Active",
            a if a.is_expired(now()) => "Expired",
            a if a.fired.is_some() && !a.repeat => "Triggered",
            _ => "Paused",
        };
        let told = Told {
            name: ticker_of(&a.symbol).to_string(),
            condition: format!("{}{every}{until}", self.alert_words(a)),
            message: a.message.clone().unwrap_or_default(),
            state,
            is_active: a.active,
        };
        let open = act(move |app| app.select_symbol(&symbol));
        self.alert_row(told, [open, of(App::toggle_alert), of(App::edit_alert), of(App::delete_alert)])
    }

    fn list_alert_row(&self, a: &ListAlert) -> View {
        let of = |job: fn(&mut App, &ListAlert)| {
            let own = a.clone();
            act(move |app| job(app, &own))
        };
        let toggle = of(|app, own| {
            let mut all = app.alerting.lists.clone();
            all.iter_mut().filter(|l| l.id == own.id).for_each(|l| l.active = !l.active);
            app.change_list_alerts(all);
        });
        let edit = of(|app, own| app.edit_list_alert(&own.list, Some(&own.id)));
        let rule = a.rule.describe(&*self.scripts);
        let told = Told {
            name: a.list_name.clone(),
            condition: format!("Any of {}: {rule} · {} close", a.symbols.len(), a.interval.label()),
            message: a.message.clone().unwrap_or_default(),
            state: if a.active { "Active" } else { "Paused" },
            is_active: a.active,
        };
        self.alert_row(told, [edit.clone(), toggle, edit, of(|app, own| app.delete_list_alert(&own.id))])
    }

    fn fired_row(&self, e: &AlertEvent) -> View {
        let p = &self.palette;
        let symbol = e.symbol.clone();
        let when = format_time(e.time, "MMM d, HH:mm", &Zone::local());
        let own = row().across(tickr_ui::Across::Start).gap(8.0).pad_xy(12.0, 5.0).size(12.0).hover_back(p.hover);
        let own = own.child(text(e.text.clone()).flows().grow().shrink()).child(text(when).color(p.muted));
        own.press(act(move |app| {
            if !symbol.is_empty() {
                app.select_symbol(&symbol);
            }
        }))
    }

    pub fn alerts_view(&self) -> View {
        let p = &self.palette;
        let own = &self.alerting;
        let new = row().height(30.0).pad_xy(8.0, 0.0).gap(6.0).round(6.0).hover_back(p.hover);
        let new = new.child(pic(icons::PLUS)).child(text("New alert")).hint("Create alert (Alt+A)");
        let new = new.press(act(|app| app.new_price_alert(None)));
        let send = button(p, "Send to…", act(App::open_notifiers));
        let send = send.hint("Also send fired alerts to Telegram, Discord, ntfy or a webhook");
        let news = button(p, "Earnings and news…", act(App::edit_news_alert));
        let news = news.hint("Alert when a company reports earnings or is in the news");
        let head = row().pad_xy(10.0, 8.0).child(new).child(row().grow()).child(news).child(send);
        let portfolio = own.portfolio.as_ref().map(|a| {
            let told = Told {
                name: "Portfolio".to_string(),
                condition: a.describe(),
                message: a.message.clone().unwrap_or_default(),
                state: if a.active { "Active" } else { "Paused" },
                is_active: a.active,
            };
            let toggle = act(|app| {
                let next = app.alerting.portfolio.clone().map(|a| {
                    let active = !a.active;
                    tickr_shared::portfolio_alert::PortfolioAlert { active, ..a }
                });
                app.set_portfolio_alert(next);
            });
            let edit = act(App::edit_portfolio_alert);
            self.alert_row(told, [edit.clone(), toggle, edit, act(App::delete_portfolio_alert)])
        });
        let news = own.news.as_ref().map(|a| {
            let told = Told {
                name: a.name.clone(),
                condition: a.describe(),
                message: String::new(),
                state: if a.active { "Active" } else { "Paused" },
                is_active: a.active,
            };
            let toggle = act(|app| {
                let next = app.alerting.news.clone().map(|a| NewsAlert { active: !a.active, ..a });
                app.set_news_alert(next);
            });
            let edit = act(App::edit_news_alert);
            self.alert_row(told, [edit.clone(), toggle, edit, act(App::delete_news_alert)])
        });
        let none = own.alerts.is_empty() && own.lists.is_empty() && own.portfolio.is_none() && own.news.is_none();
        let quiet = |words: &'static str| row().pad_xy(12.0, 10.0).child(text(words).flows().size(12.0).color(p.muted));
        let list = column()
            .maybe(portfolio)
            .maybe(news)
            .children(own.lists.iter().map(|a| self.list_alert_row(a)))
            .children(own.alerts.iter().map(|a| self.own_alert_row(a)))
            .maybe(none.then(|| quiet("No alerts. Right-click the chart or press Alt+A to add one.")));
        let clear = row().height(24.0).pad_xy(8.0, 0.0).round(6.0).size(11.0).hover_back(p.hover).child(text("Clear"));
        let clear = (!own.log.is_empty()).then(|| clear.press(act(App::clear_alert_log)));
        let fired = row().height(40.0).pad_xy(10.0, 0.0).line_above(p.border).color(p.muted).size(12.0);
        let fired = fired.child(text("Triggered").bold()).child(row().grow()).maybe(clear);
        let log = column().children(own.log.iter().map(|e| self.fired_row(e)));
        let log = log.maybe(own.log.is_empty().then(|| quiet("Nothing triggered yet.")));
        let log = column().most_height((self.size.1 * 0.3).max(80.0)).child(scroll("alerts:log", log));
        column().child(head).child(scroll("alerts", list).grow().shrink()).child(fired).child(log)
    }
}
