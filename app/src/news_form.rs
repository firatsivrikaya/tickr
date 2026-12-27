//! The one alert on earnings and news.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::widgets::{View, button, check, danger, dialog, foot, input, labelled, note, primary, select, title};
use tickr_feed::time::now;
use tickr_shared::news_alert::{EVERYTHING, HOLDINGS, NewsAlert};
use tickr_ui::text;

struct NewsForm {
    list: String,
    earnings: bool,
    news: bool,
    words: String,
    editing: Option<NewsAlert>,
    error: &'static str,
}

fn choices(app: &App) -> Vec<(String, String)> {
    let mut out = vec![
        (EVERYTHING.to_string(), "Watchlists and holdings".to_string()),
        (HOLDINGS.to_string(), "Holdings".to_string()),
    ];
    out.extend(app.settings.watchlists.iter().map(|l| (l.id.clone(), l.name.clone())));
    out
}

impl NewsForm {
    fn submit(&mut self, app: &mut App) {
        if !self.earnings && !self.news {
            self.error = "Choose earnings, news or both.";
            return;
        }
        let name = choices(app).into_iter().find(|(id, _)| *id == self.list).map(|(_, name)| name);
        let words = Some(self.words.trim().to_string()).filter(|w| !w.is_empty());
        let rule = NewsAlert {
            list: self.list.clone(),
            name: name.unwrap_or_default().chars().take(60).collect(),
            earnings: self.earnings,
            news: self.news,
            words,
            active: true,
            created: self.editing.as_ref().map_or(now() as f64, |a| a.created),
        };
        app.close_dialog();
        app.set_news_alert(Some(rule));
    }
}

impl Dialog for NewsForm {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        const NOTE: &str = "Checked every minute by tickr’s server, so it fires with tickr closed.";
        const WIDTH: f64 = 90.0;
        let list = select(p, "news-alert:list", choices(app), &self.list, |app, list| {
            app.with(|d: &mut NewsForm, _| d.list = list);
        });
        let earnings = check(p, "When a company files results", self.earnings, |app, on| {
            app.with(|d: &mut NewsForm, _| (d.earnings, d.error) = (on, ""));
        });
        let news = check(p, "When a story comes out", self.news, |app, on| {
            app.with(|d: &mut NewsForm, _| (d.news, d.error) = (on, ""));
        });
        let submit = || on(|d: &mut NewsForm, app| d.submit(app));
        let words = input(p, "news-alert:words", &self.words, |app, words| {
            app.with(|d: &mut NewsForm, _| d.words = words.chars().take(500).collect());
        });
        let words = words.placeholder("Words, such as buyback, guidance").submit(submit());
        let words = self.news.then(|| labelled(p, "Only with", WIDTH, words));
        let delete = self.editing.is_some().then(|| {
            danger(
                p,
                "Delete",
                act(|app| {
                    app.close_dialog();
                    app.delete_news_alert();
                }),
            )
        });
        let label = if self.editing.is_some() { "Save" } else { "Create" };
        dialog(p, 420.0)
            .pad(16.0)
            .gap(12.0)
            .child(title("Earnings and news alert"))
            .child(note(p, NOTE))
            .child(labelled(p, "Companies in", WIDTH, list))
            .child(labelled(p, "Earnings", WIDTH, earnings))
            .child(labelled(p, "News", WIDTH, news))
            .maybe(words)
            .maybe((!self.error.is_empty()).then(|| text(self.error).size(12.0).color(p.down_text)))
            .child(foot(delete, vec![button(p, "Cancel", act(App::close_dialog)), primary(p, label, submit())]))
    }
}

impl App {
    pub fn edit_news_alert(&mut self) {
        let list = self.alerting.news.as_ref().map_or(EVERYTHING.to_string(), |a| a.list.clone());
        self.edit_news_alert_of(&list);
    }

    pub fn edit_news_alert_of(&mut self, list: &str) {
        if !self.alerting.is_connected {
            let why = "It watches for them, so they fire with tickr closed.";
            self.toast("Earnings and news alerts need the tickr server", why);
            return;
        }
        let editing = self.alerting.news.clone();
        let is_known = choices(self).iter().any(|(id, _)| id == list);
        self.open(NewsForm {
            list: if is_known { list } else { EVERYTHING }.to_string(),
            earnings: editing.as_ref().is_none_or(|a| a.earnings),
            news: editing.as_ref().is_some_and(|a| a.news),
            words: editing.as_ref().and_then(|a| a.words.clone()).unwrap_or_default(),
            editing,
            error: "",
        });
    }
}
