//! Dialogs about what tickr is connected to: Alpaca's keys, where alerts are sent, and how the server is.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::widgets::{
    View, button, check, danger, dialog, foot, input, labelled, note, primary, select, title, usable,
};
use std::time::Duration;
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_base::zone::{Zone, format_time};
use tickr_client::stocks::Status;
use tickr_market::symbol::ticker_of;
use tickr_ui::{Key, Mods, column, row, scroll, text};

#[derive(Default)]
struct Keys {
    status: Status,
    id: String,
    secret: String,
    error: String,
    is_removing: bool,
    is_busy: bool,
}

impl Keys {
    fn send(&mut self, app: &mut App) {
        if self.id.trim().is_empty() || self.secret.trim().is_empty() {
            self.error = "Paste both the key ID and the secret key.".to_string();
            return;
        }
        (self.is_busy, self.error) = (true, String::new());
        let (stocks, id, secret) = (app.markets.stocks.clone(), self.id.clone(), self.secret.clone());
        app.mail.ask(move || stocks.connect(&id, &secret), |app, done| app.keys_changed(true, done));
    }

    fn remove(&mut self, app: &mut App) {
        if !self.is_removing {
            self.is_removing = true;
            return;
        }
        self.is_busy = true;
        let stocks = app.markets.stocks.clone();
        app.mail.ask(move || stocks.disconnect(), |app, done| app.keys_changed(false, done));
    }
}

impl Dialog for Keys {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let has_keys = self.status.is_configured;
        let name = match (self.is_removing, has_keys) {
            (true, _) => "Remove Alpaca keys?",
            (_, true) => "Alpaca keys",
            _ => "Connect US stocks",
        };
        let error = (!self.error.is_empty()).then(|| text(self.error.clone()).flows().color(p.down_text));
        let own = dialog(p, 460.0).pad(16.0).gap(12.0).child(title(name));
        let remove = on(|d: &mut Keys, app| d.remove(app));
        if self.is_removing {
            const WHAT: &str = "US stock charts, prices and alerts stop until you add keys again. \
                                Your watchlists, drawings and alerts are kept.";
            let back = on(|d: &mut Keys, _| d.is_removing = false);
            let buttons = vec![button(p, "Cancel", back), usable(danger(p, "Remove keys", remove), !self.is_busy)];
            return own.child(note(p, WHAT)).maybe(error).child(foot(None, buttons));
        }
        let state = has_keys.then(|| {
            let saved = "tickr is using your saved keys. Paste new ones to replace them.".to_string();
            note(p, self.status.error.clone().unwrap_or(saved))
        });
        let site = act(|_| tickr_base::system::open("https://alpaca.markets"));
        let first = row()
            .gap(4.0)
            .size(12.0)
            .color(p.muted)
            .child(text("1. Create a free account at"))
            .child(text("alpaca.markets").color(p.accent).press(site))
            .child(text("No deposit is needed."));
        let steps = column()
            .gap(4.0)
            .child(first)
            .child(note(p, "2. In the Alpaca dashboard, open API Keys and generate a key. Paper-trading keys work."))
            .child(note(p, "3. Paste both values below."));
        let send = || on(|d: &mut Keys, app| d.send(app));
        let id = input(p, "keys:id", &self.id, |app, words| {
            app.with(|d: &mut Keys, _| d.id = words.to_string());
        });
        let secret = input(p, "keys:secret", &self.secret, |app, words| {
            app.with(|d: &mut Keys, _| d.secret = words.to_string());
        });
        let label = match (self.is_busy, has_keys) {
            (true, _) => "Checking…",
            (_, true) => "Replace",
            _ => "Connect",
        };
        let buttons =
            vec![button(p, "Cancel", act(App::close_dialog)), usable(primary(p, label, send()), !self.is_busy)];
        let remove = has_keys.then(|| danger(p, "Remove…", remove));
        own.maybe(state)
            .child(steps)
            .child(labelled(p, "Key ID", 90.0, id.focused().submit(send())))
            .child(labelled(p, "Secret key", 90.0, secret.secret().submit(send())))
            .maybe(error)
            .child(note(p, "tickr checks the keys with Alpaca and saves them only in .env.local on this computer."))
            .child(foot(remove, buttons))
    }
}

/// A place alerts are sent to.
struct Channel {
    id: String,
    label: String,
    is_on: bool,
    /// What came of trying it.
    tried: Option<&'static str>,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum ChannelKind {
    #[default]
    Telegram,
    Discord,
    Ntfy,
    Webhook,
}

#[derive(Default)]
struct Notifiers {
    channels: Vec<Channel>,
    can_edit: bool,
    kind: ChannelKind,
    /// What is written in the fields, by their place.
    fields: [String; 3],
    /// Whether there are quiet hours, and from when to when.
    is_quiet: bool,
    quiet: [String; 2],
    error: String,
}

type FieldOf = (&'static str, &'static str, bool);

impl ChannelKind {
    /// Its name, its fields with what they are called there and whether they are secret, and how to get them.
    fn info(self) -> (&'static str, &'static [FieldOf], &'static str) {
        match self {
            ChannelKind::Telegram => (
                "telegram",
                &[("Bot token", "token", true), ("Chat ID", "chatId", false)],
                "Create a bot with @BotFather and send it any message. Your chat ID is the number @userinfobot replies with.",
            ),
            ChannelKind::Discord => (
                "discord",
                &[("Webhook URL", "url", true)],
                "In Discord: Server settings → Integrations → Webhooks → New webhook → Copy webhook URL.",
            ),
            ChannelKind::Ntfy => (
                "ntfy",
                &[("Topic", "topic", false), ("Server", "url", false), ("Access token (optional)", "token", true)],
                "Subscribe to the same topic in the ntfy app. Anyone who knows a topic on ntfy.sh can read it, so pick one that is hard to guess.",
            ),
            ChannelKind::Webhook => (
                "webhook",
                &[("URL", "url", true)],
                "tickr POSTs each fired alert as JSON: symbol, text, message, price and time.",
            ),
        }
    }
}

const QUIET: [&str; 2] = ["22:00", "07:00"];

impl Notifiers {
    fn save_quiet(&mut self, app: &mut App) {
        for (own, usual) in self.quiet.iter_mut().zip(QUIET) {
            if own.trim().is_empty() {
                *own = usual.to_string();
            }
        }
        let [from, to] = self.quiet.each_ref().map(|t| t.trim());
        let zone = Zone::local_name();
        let hours =
            object! { "from" => from, "to" => to, "zone" => if zone.is_empty() { "UTC" } else { zone.as_str() } };
        self.error.clear();
        app.ask_channels("PUT", "/quiet".to_string(), if self.is_quiet { hours } else { Json::Null });
    }

    fn create(&mut self, app: &mut App) {
        let (name, fields, _) = self.kind.info();
        let mut body = object! { "kind" => name };
        for ((_, key, _), words) in fields.iter().zip(&self.fields) {
            body.set(key, words.trim());
        }
        self.error.clear();
        app.ask_channels("POST", String::new(), body);
    }
}

impl Dialog for Notifiers {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let channel = |c: &Channel| {
            let toggled = c.id.clone();
            let shown = check(p, c.label.clone(), c.is_on, move |app, on| {
                app.ask_channels("PATCH", format!("/{toggled}"), object! { "enabled" => on });
            });
            let tried = c.tried.map(|words| {
                let color = match words {
                    "Sent" => p.up_text,
                    "Failed" => p.down_text,
                    _ => p.muted,
                };
                text(words).size(11.0).color(color)
            });
            let (tested, gone) = (c.id.clone(), c.id.clone());
            let test = button(p, "Test", act(move |app| app.test_channel(&tested))).height(26.0).size(12.0);
            let remove = act(move |app| app.ask_channels("DELETE", format!("/{gone}"), Json::Null));
            let remove = self.can_edit.then(|| button(p, "Remove", remove).height(26.0).size(12.0));
            row().gap(6.0).child(shown.grow().shrink()).maybe(tried).child(test).maybe(remove)
        };
        let none = self.channels.is_empty().then(|| text("No channels yet.").size(12.0).color(p.muted));
        let own = dialog(p, 460.0)
            .pad(16.0)
            .gap(10.0)
            .child(title("Send alerts to…"))
            .child(note(p, "The server sends every fired alert to these as well, even with tickr closed."))
            .children(self.channels.iter().map(channel))
            .maybe(none);
        let error = (!self.error.is_empty()).then(|| text(self.error.clone()).flows().size(12.0).color(p.down_text));
        let done = button(p, "Done", act(App::close_dialog));
        let time = |k: usize| {
            let typed = input(p, &format!("quiet:{k}"), &self.quiet[k], move |app, words| {
                app.with(|d: &mut Notifiers, _| d.quiet[k] = words.to_string());
            });
            typed.placeholder(QUIET[k]).submit(on(|d: &mut Notifiers, app| d.save_quiet(app))).grow()
        };
        let toggled = check(p, "Quiet hours", self.is_quiet, |app, is_on| {
            app.with(|d: &mut Notifiers, app| {
                d.is_quiet = is_on;
                d.save_quiet(app);
            });
        });
        let set = button(p, "Set", on(|d: &mut Notifiers, app| d.save_quiet(app)));
        let times = row().gap(8.0).child(time(0)).child(text("to").color(p.muted)).child(time(1)).child(set);
        let quiet = column().gap(8.0).pads(10.0, 0.0, 0.0, 0.0).line_above(p.border).child(toggled).child(times).child(note(
            p,
            "Alerts still fire and go in the log, without notifications or messages. One summary arrives when the quiet ends. Webhooks are always sent.",
        ));
        let own = own.child(quiet);
        if !self.can_edit {
            return own.maybe(error).child(foot(None, vec![done]));
        }
        let kinds = [
            (ChannelKind::Telegram, "Telegram"),
            (ChannelKind::Discord, "Discord"),
            (ChannelKind::Ntfy, "ntfy"),
            (ChannelKind::Webhook, "Webhook (JSON)"),
        ];
        let kinds = kinds.map(|(kind, name)| (kind, name.to_string())).to_vec();
        let kind = select(p, "channel:kind", kinds, &self.kind, |app, kind| {
            app.with(|d: &mut Notifiers, _| (d.kind, d.fields) = (kind, Default::default()));
        });
        let (_, fields, how) = self.kind.info();
        let field = |(k, (label, _, is_secret)): (usize, &FieldOf)| {
            let typed = input(p, &format!("channel:{k}"), &self.fields[k], move |app, words| {
                app.with(|d: &mut Notifiers, _| d.fields[k] = words.to_string());
            });
            let typed = typed.submit(on(|d: &mut Notifiers, app| d.create(app)));
            let typed = if *label == "Server" { typed.placeholder("https://ntfy.sh") } else { typed };
            labelled(p, label, 140.0, if *is_secret { typed.secret() } else { typed })
        };
        let new = column()
            .gap(8.0)
            .pads(10.0, 0.0, 0.0, 0.0)
            .line_above(p.border)
            .child(labelled(p, "New channel", 140.0, kind))
            .children(fields.iter().enumerate().map(field))
            .child(note(p, how));
        let add = primary(p, "Add channel", on(|d: &mut Notifiers, app| d.create(app)));
        own.child(new).maybe(error).child(foot(None, vec![done, add]))
    }
}

/// How long ago something was, in one unit.
pub fn since(t: Time, now: Time) -> String {
    let s = ((now - t) as f64 / 1000.0).round().max(0.0);
    match s {
        s if s < 60.0 => format!("{s}s ago"),
        s if s < 3600.0 => format!("{}m ago", (s / 60.0).round()),
        s if s < 48.0 * 3600.0 => format!("{}h ago", (s / 3600.0).round()),
        _ => format_time(t, "MMM d", &Zone::local()),
    }
}

/// What is told of one part of the server: a name, a value, and whether that is bad.
type Fact = (String, String, bool);

pub fn health_sections(h: &Json) -> Vec<(String, Vec<Fact>)> {
    let time = |v: &Json| v.number().map(|t| t as Time);
    let now = time(h.get("now")).unwrap_or(0);
    let ago = |v: &Json| time(v).map_or(String::new(), |t| since(t, now));
    let word = |v: &Json| v.text().unwrap_or("").to_string();
    let fact = |label: &str, value: String| (label.to_string(), value, false);
    let alerts = h.get("alerts").list();
    let alert = |a: &Json| {
        let kind = a.get("kind").text().unwrap_or("");
        let is_symbol = matches!(kind, "price" | "indicator");
        let subject = word(a.get("subject"));
        let subject = if is_symbol { ticker_of(&subject).to_string() } else { subject };
        let kind = match kind {
            "portfolio" => "value",
            "news" => "earnings and news",
            kind => kind,
        };
        let checked = a.get("checked");
        let when = if checked.is_null() { "not checked yet".to_string() } else { format!("checked {}", ago(checked)) };
        (format!("{subject} · {kind}"), when, false)
    };
    let watched: Vec<Fact> = alerts.iter().map(alert).collect();
    let alpaca = h.get("alpaca");
    let stocks = if alpaca.is_null() {
        vec![fact("Alpaca", "not connected".to_string())]
    } else {
        let n = |key: &str| alpaca.get(key).number().unwrap_or(0.0);
        vec![
            fact("Alpaca calls, last minute", format!("{} of {}", n("lastMinute"), n("limit"))),
            ("Refused, last 10 minutes".to_string(), n("refused").to_string(), n("refused") > 0.0),
        ]
    };
    let rates = h.get("rates").list().iter();
    let rates: Vec<Fact> =
        rates.map(|r| (word(r.get("series")), format!("copied {}", ago(r.get("at"))), false)).collect();
    let writes = h.get("writes");
    let last = writes.get("last");
    let disk = if last.is_null() {
        vec![fact("Failed writes", "none".to_string())]
    } else {
        let failed = writes.get("failed").number().unwrap_or(0.0).to_string();
        let why = format!("{} ({})", word(last.get("error")), ago(last.get("at")));
        vec![("Failed writes".to_string(), failed, true), (word(last.get("file")), why, true)]
    };
    let or_none = |all: Vec<Fact>, words: &str| if all.is_empty() { vec![fact(words, String::new())] } else { all };
    vec![
        ("Server".to_string(), vec![fact("Running", format!("started {}", ago(h.get("started"))))]),
        (format!("Alerts ({})", alerts.len()), or_none(watched, "None running")),
        ("US stocks".to_string(), stocks),
        ("Economic data".to_string(), or_none(rates, "No series loaded yet")),
        ("Disk".to_string(), disk),
    ]
}

struct Health(Option<Result<Json, String>>);

impl Dialog for Health {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let section = |(name, facts): (String, Vec<Fact>)| {
            let line = |(label, value, is_bad): Fact| {
                let value = text(value).figures().color(if is_bad { p.down_text } else { p.muted });
                row().gap(14.0).child(text(label).grow().shrink()).child(value)
            };
            let head = text(name).size(12.0).bold().color(p.muted);
            column().gap(6.0).child(head).children(facts.into_iter().map(line))
        };
        let body = match &self.0 {
            None => text("Loading…").color(p.muted),
            Some(Err(_)) => text("tickr’s server can’t be reached.").color(p.muted),
            Some(Ok(h)) => column().gap(14.0).children(health_sections(h).into_iter().map(section)),
        };
        dialog(p, 460.0)
            .pad(16.0)
            .gap(12.0)
            .child(title("Server health"))
            .child(column().most_height((app.size.1 * 0.65).max(200.0)).child(scroll("health", body)))
            .child(foot(None, vec![primary(p, "Done", act(App::close_dialog))]))
    }

    fn key(&mut self, app: &mut App, key: &Key, _mods: Mods) -> bool {
        if *key == Key::Enter {
            app.close_dialog();
        }
        *key == Key::Enter
    }
}

impl App {
    pub fn open_keys(&mut self) {
        self.open(Keys::default());
        let stocks = self.markets.stocks.clone();
        self.mail.ask(
            move || stocks.status(true),
            |app, status| {
                app.with(|d: &mut Keys, _| d.status = status);
            },
        );
    }

    fn keys_changed(&mut self, has_keys: bool, done: Result<(), tickr_feed::FeedError>) {
        if let Err(e) = done {
            self.with(|d: &mut Keys, _| (d.is_busy, d.error) = (false, e.message));
            return;
        }
        if self.is_open::<Keys>() {
            self.close_dialog();
        }
        let title = if has_keys { "US stocks connected" } else { "Alpaca keys removed" };
        self.toast(title, if has_keys { "Loading live stock data…" } else { "" });
        let ids: Vec<u64> = self.panes.iter().map(|p| p.id).collect();
        ids.into_iter().for_each(|id| self.load(id, false));
        self.refollow_quotes();
        self.load_summaries();
    }

    pub fn open_notifiers(&mut self) {
        self.open(Notifiers::default());
        self.refresh_channels();
    }

    fn refresh_channels(&mut self) {
        let server = self.markets.server.clone();
        self.mail.ask(
            move || server.json("/api/notifiers"),
            |app, answer| {
                app.with(|d: &mut Notifiers, _| match answer {
                    Ok(v) => {
                        d.can_edit = v.get("canEdit").bool() == Some(true);
                        let read = |c: &Json| {
                            let id = c.get("id").text()?.to_string();
                            let label = c.get("label").text().unwrap_or("").to_string();
                            Some(Channel { id, label, is_on: c.get("enabled").bool() == Some(true), tried: None })
                        };
                        let quiet = v.get("quiet");
                        d.is_quiet = !quiet.is_null();
                        if d.is_quiet {
                            d.quiet = ["from", "to"].map(|key| quiet.get(key).text().unwrap_or("").to_string());
                        }
                        d.channels = v.get("channels").list().iter().filter_map(read).collect();
                    }
                    Err(_) => {
                        let why = "Sending alerts elsewhere needs the tickr server, which isn’t reachable.";
                        d.error = why.to_string();
                    }
                });
            },
        );
    }

    fn ask_channels(&mut self, method: &'static str, path: String, body: Json) {
        let server = self.markets.server.clone();
        self.mail.ask(
            move || server.send(method, &format!("/api/notifiers{path}"), &body),
            move |app, answer| {
                app.with(|d: &mut Notifiers, _| match answer {
                    Err(e) => d.error = e.message,
                    Ok(_) if method == "POST" => d.fields = Default::default(),
                    Ok(_) => {}
                });
                app.refresh_channels();
            },
        );
    }

    fn test_channel(&mut self, id: &str) {
        let (server, id) = (self.markets.server.clone(), id.to_string());
        let own = id.clone();
        let tell = move |app: &mut App, words: &'static str, error: String| {
            app.with(|d: &mut Notifiers, _| {
                d.error = error;
                d.channels.iter_mut().filter(|c| c.id == own).for_each(|c| c.tried = Some(words));
            });
        };
        tell(self, "Sending…", String::new());
        self.mail.ask(
            move || server.send("POST", &format!("/api/notifiers/{id}/test"), &Json::Null),
            move |app, answer| match answer {
                Ok(_) => tell(app, "Sent", String::new()),
                Err(e) => tell(app, "Failed", e.message),
            },
        );
    }

    pub fn open_health(&mut self) {
        self.open(Health(None));
        self.refresh_health();
    }

    fn refresh_health(&mut self) {
        let server = self.markets.server.clone();
        self.mail.ask(
            move || server.json("/api/health").map_err(|e| e.message),
            |app, answer| {
                if app.with(|d: &mut Health, _| d.0 = Some(answer)).is_some() {
                    app.after("health", Duration::from_secs(5), App::refresh_health);
                }
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_told_in_one_unit() {
        let ago = |s: i64| since(0, s * 1000);
        assert_eq!([ago(5), ago(90), ago(7200)], ["5s ago", "2m ago", "2h ago"]);
    }
}
