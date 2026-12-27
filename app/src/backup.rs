//! Everything a person has in tickr as one file, and putting it back.

use crate::app::App;
use crate::store::{self, Entries, PORTFOLIOS, RESTORE_UNDO, Scope, TRADES, scope_of};
use crate::trades::{all_json, read_all};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::zone::{Zone, format_time};
use tickr_feed::time::now;
use tickr_server::list_alerts::ListAlert;
use tickr_shared::alerts::Alert;
use tickr_shared::news_alert::NewsAlert;
use tickr_shared::paper::Account;
use tickr_shared::portfolio_alert::PortfolioAlert;
use tickr_shared::trades::{Portfolio, Trade};

/// A file made by this app or the one in the browser.
#[derive(Clone, Debug, PartialEq)]
pub struct Backup {
    pub created: f64,
    pub storage: Entries,
    /// None for what wasn't known when it was made.
    pub alerts: Option<Vec<Alert>>,
    pub lists: Option<Vec<ListAlert>>,
    pub portfolio: Option<Option<PortfolioAlert>>,
    pub news: Option<Option<NewsAlert>>,
    pub paper: Option<Account>,
}

fn is_backed_up(key: &str) -> bool {
    matches!(scope_of(key), Scope::Synced | Scope::Local | Scope::Copy) && key != store::WINDOW
}

fn all<T>(v: &Json, read: fn(&Json) -> Option<T>) -> Option<Vec<T>> {
    matches!(v, Json::List(_)).then(|| v.list().iter().filter_map(read).collect())
}

impl Backup {
    pub fn read(text: &str) -> Result<Backup, &'static str> {
        const NOT_ONE: &str = "This file isn’t a tickr backup.";
        let v = Json::parse(text).map_err(|_| NOT_ONE)?;
        let storage = v.get("storage");
        if v.get("format").text() != Some("tickr-backup") || !matches!(storage, Json::Object(_)) {
            return Err(NOT_ONE);
        }
        if v.get("version").number() != Some(1.0) {
            return Err("This backup comes from a newer version of tickr.");
        }
        let entry = |(key, v): &(String, Json)| Some((key.clone(), v.text()?.to_string()));
        let portfolio = v.get("portfolioAlert");
        let news = v.get("newsAlert");
        let paper = v.get("paper");
        Ok(Backup {
            created: v.get("created").number().unwrap_or(0.0),
            storage: storage.entries().iter().filter(|(key, _)| is_backed_up(key)).filter_map(entry).collect(),
            alerts: all(v.get("alerts"), Alert::read),
            lists: all(v.get("listAlerts"), ListAlert::read),
            portfolio: if portfolio.is_null() {
                v.has("portfolioAlert").then_some(None)
            } else {
                PortfolioAlert::read(portfolio).map(Some)
            },
            news: if news.is_null() { v.has("newsAlert").then_some(None) } else { NewsAlert::read(news).map(Some) },
            paper: matches!(paper, Json::Object(_)).then(|| Account::read(paper, now() as f64)).flatten(),
        })
    }

    pub fn json(&self) -> Json {
        let storage = self.storage.iter().map(|(key, v)| (key.clone(), v.as_str().into())).collect();
        let mut out = object! {
            "format" => "tickr-backup", "version" => 1.0, "created" => self.created, "storage" => Json::Object(storage),
        };
        if let Some(alerts) = &self.alerts {
            out.set("alerts", alerts.iter().map(Alert::json).collect::<Vec<Json>>());
        }
        if let Some(lists) = &self.lists {
            out.set("listAlerts", lists.iter().map(ListAlert::json).collect::<Vec<Json>>());
        }
        if let Some(portfolio) = &self.portfolio {
            out.set("portfolioAlert", portfolio.as_ref().map_or(Json::Null, PortfolioAlert::json));
        }
        if let Some(news) = &self.news {
            out.set("newsAlert", news.as_ref().map_or(Json::Null, NewsAlert::json));
        }
        if let Some(paper) = &self.paper {
            out.set("paper", paper.json());
        }
        out
    }

    fn kept<T: crate::trades::Kept>(&self, key: &str) -> Option<Vec<T>> {
        let v = Json::parse(self.storage.get(key)?).ok()?;
        matches!(v, Json::List(_)).then(|| read_all(&v))
    }
}

impl App {
    fn backup(&self) -> Backup {
        let mut storage = self.store.entries(|scope| matches!(scope, Scope::Synced | Scope::Local | Scope::Copy));
        storage.retain(|key, _| is_backed_up(key));
        storage.insert(TRADES.to_string(), all_json(&self.books.trades.trades()).to_string());
        storage.insert(PORTFOLIOS.to_string(), all_json(&self.books.trades.portfolios()).to_string());
        let own = &self.alerting;
        Backup {
            created: now() as f64,
            storage,
            alerts: own.is_connected.then(|| own.alerts.clone()),
            lists: own.is_connected.then(|| own.lists.clone()),
            portfolio: own.is_connected.then(|| own.portfolio.clone()),
            news: own.is_connected.then(|| own.news.clone()),
            paper: self.books.paper.clone(),
        }
    }

    pub fn back_up(&mut self) {
        self.persist();
        let day = &tickr_base::date::iso_text(now())[..10];
        self.save_file(&format!("tickr-backup-{day}.json"), self.backup().json().to_string().into_bytes());
    }

    pub fn ask_backup(&mut self) {
        let folder = tickr_base::system::downloads();
        self.ask_file("Restore from backup", &["json"], folder, |app, path| {
            let path = path.to_path_buf();
            app.mail.ask(
                move || {
                    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
                    Backup::read(&text).map_err(str::to_string)
                },
                |app, found| match found {
                    Ok(backup) => app.restore(&backup, true),
                    Err(e) => app.toast("Couldn’t restore", &e),
                },
            );
        });
    }

    /// Puts everything a backup has in the place of what there is.
    pub fn restore(&mut self, backup: &Backup, can_undo: bool) {
        self.persist();
        if can_undo {
            self.store.put(RESTORE_UNDO, self.backup().json().to_string());
        } else {
            self.store.remove(RESTORE_UNDO);
        }
        for key in self.store.entries(|_| true).into_keys().filter(|key| is_backed_up(key)) {
            self.store.remove(&key);
        }
        for (key, value) in backup.storage.iter().filter(|(key, _)| scope_of(key) != Scope::Copy) {
            self.store.put(key, value.clone());
        }
        // Trades from before there were several portfolios stay in those they are in.
        if let Some(trades) = backup.kept::<Trade>(TRADES) {
            let portfolios = backup.kept::<Portfolio>(PORTFOLIOS);
            let held = self.books.trades.trades();
            let place = |t: Trade| {
                let before = held.iter().find(|h| h.id == t.id).filter(|_| portfolios.is_none());
                t.keeping_known(before)
            };
            let trades = trades.into_iter().map(place).collect();
            self.books.trades.restore(trades, portfolios);
        }
        let mut missed = Vec::new();
        if let Some(alerts) = &backup.alerts {
            if self.alerting.is_connected {
                let gone = self.alerting.alerts.iter().filter(|a| !alerts.iter().any(|own| own.id == a.id));
                let gone = gone.map(|a| a.id.clone()).collect();
                self.change_alerts(alerts.clone(), gone);
                self.change_list_alerts(backup.lists.clone().unwrap_or_else(|| self.alerting.lists.clone()));
                if let Some(portfolio) = &backup.portfolio {
                    self.set_portfolio_alert(portfolio.clone());
                }
                if let Some(news) = &backup.news {
                    self.set_news_alert(news.clone());
                }
            } else {
                missed.push("alerts");
            }
        }
        if let Some(paper) = &backup.paper {
            if self.books.paper.is_some() {
                self.ask_paper("POST", "/restore", paper.json(), |app, done| {
                    if let Err(e) = done {
                        app.toast("Couldn’t restore paper trading", &e);
                    }
                });
            } else {
                missed.push("paper trading");
            }
        }
        self.settings = crate::settings::Settings::load(&self.store, self.settings.is_dark);
        self.scripts.reload();
        self.reload_settings();
        self.rebuild_panes();
        self.changed_settings();
        if !missed.is_empty() {
            let why = "tickr’s server couldn’t be reached. Restore the backup again once it’s back.";
            self.toast(&format!("Couldn’t restore your {}", missed.join(" and ")), why);
        }
        let when = format_time(backup.created as i64, "MMM d, yyyy HH:mm", &Zone::local());
        let title = if backup.created > 0.0 { format!("Restored from {when}") } else { "Restored".to_string() };
        if !can_undo {
            self.toast(&title, "");
            return;
        }
        self.undo_toast(&title, |app| {
            let before = app.store.text(RESTORE_UNDO).and_then(|text| Backup::read(&text).ok());
            if let Some(before) = before {
                app.restore(&before, false);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_backup_is_read_back_without_what_does_not_belong_in_it() {
        let text = r#"{"format":"tickr-backup","version":1,"created":5,"portfolioAlert":null,
            "storage":{"tickr:settings:v2":"{}","tickr-sync":"{}","tickr-chart":"{}","tickr:layouts:v1":4}}"#;
        let backup = Backup::read(text).expect("a backup");
        let keys: Vec<&str> = backup.storage.keys().map(String::as_str).collect();
        assert_eq!(keys, ["tickr-chart", "tickr:settings:v2"]);
        assert_eq!((backup.portfolio.clone(), backup.alerts.is_none()), (Some(None), true));
        assert_eq!(Backup::read(&backup.json().to_string()), Ok(backup));
        assert!(Backup::read("{}").is_err() && Backup::read("no").is_err());
        assert!(Backup::read(&text.replace("\"version\":1", "\"version\":2")).is_err_and(|e| e.contains("newer")));
    }
}
