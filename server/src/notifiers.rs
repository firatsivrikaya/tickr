//! Sends what fired to Telegram, Discord, ntfy or any address that takes it.

use crate::alerts::shown_price;
use crate::file::JsonFile;
use crate::keys::is_local;
use crate::quiet::QuietGate;
use crate::web::{Reply, ok, refuse, wrong_method};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::lock;
use tickr_feed::time::{apart, now};
use tickr_net::client::Request;
use tickr_net::encode::uuid;
use tickr_net::server::{Answer, Asked, HttpError};
use tickr_net::url::{Url, escape};
use tickr_shared::alerts::AlertEvent;
use tickr_shared::quiet::Quiet;

const MOST: usize = 20;
const WAIT: Duration = Duration::from_secs(10);
const RETRIES: [Duration; 2] = [Duration::from_secs(2), Duration::from_secs(10)];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    Telegram { token: String, chat: String },
    Discord { url: String },
    Ntfy { url: String, topic: String, token: Option<String> },
    Webhook { url: String },
}

/// Which channels are told. Programs are those behind a webhook, which quiet hours are not for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum To {
    Everyone,
    People,
    Programs,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Channel {
    id: String,
    is_on: bool,
    kind: Kind,
}

fn invalid<T>(message: impl Into<String>) -> Result<T, HttpError> {
    refuse(400, message)
}

fn web_address(text: &str, what: &str) -> Result<Url, HttpError> {
    let scheme = text.split_once(':').map(|(scheme, _)| scheme.to_ascii_lowercase());
    match (scheme.as_deref(), Url::parse(text)) {
        (Some("http" | "https"), Some(url)) => Ok(url),
        (Some(scheme), _) if text.contains("://") && !matches!(scheme, "http" | "https") => {
            invalid(format!("{what} must start with https://."))
        }
        _ => invalid(format!("{what} isn’t a valid URL.")),
    }
}

fn address(url: &Url) -> String {
    format!("{}{}", url.origin(), url.path)
}

fn is_made_of(text: &str, count: std::ops::RangeInclusive<usize>, also: &str) -> bool {
    count.contains(&text.len()) && text.chars().all(|c| c.is_ascii_alphanumeric() || also.contains(c))
}

fn is_digits(text: &str, count: std::ops::RangeInclusive<usize>) -> bool {
    count.contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit())
}

impl Kind {
    pub fn read(body: &Json) -> Result<Kind, HttpError> {
        let text = |key: &str, most: usize| -> String {
            body.get(key).text().unwrap_or("").trim().chars().take(most).collect()
        };
        match body.get("kind").text() {
            Some("telegram") => {
                let (token, chat) = (text("token", 200), text("chatId", 64));
                let is_token = token
                    .split_once(':')
                    .is_some_and(|(id, secret)| is_digits(id, 5..=15) && is_made_of(secret, 20..=80, "_-"));
                if !is_token {
                    return invalid("That doesn’t look like a Telegram bot token (from @BotFather).");
                }
                let is_chat = match chat.strip_prefix('@') {
                    Some(name) => is_made_of(name, 5..=32, "_"),
                    None => is_digits(chat.strip_prefix('-').unwrap_or(&chat), 1..=20),
                };
                if !is_chat {
                    return invalid("The chat ID is a number (or @channelname).");
                }
                Ok(Kind::Telegram { token, chat })
            }
            Some("discord") => {
                let url = web_address(&text("url", 2048), "The webhook URL")?;
                let hosts = ["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"];
                if !url.secure || !hosts.contains(&url.host.as_str()) || !url.path.starts_with("/api/webhooks/") {
                    return invalid("Use the webhook URL from Discord: Server settings → Integrations → Webhooks.");
                }
                Ok(Kind::Discord { url: address(&url) })
            }
            Some("ntfy") => {
                let server = Some(text("url", 2048)).filter(|u| !u.is_empty());
                let url = web_address(server.as_deref().unwrap_or("https://ntfy.sh"), "The ntfy server")?;
                let topic = text("topic", 64);
                if !is_made_of(&topic, 1..=64, "_-") {
                    return invalid("The topic may use letters, digits, - and _ only.");
                }
                let path = url.path.split('?').next().unwrap_or("").trim_end_matches('/');
                let token = Some(text("token", 200)).filter(|t| !t.is_empty());
                Ok(Kind::Ntfy { url: format!("{}{path}", url.origin()), topic, token })
            }
            Some("webhook") => Ok(Kind::Webhook { url: address(&web_address(&text("url", 2048), "The webhook URL")?) }),
            _ => invalid("Unknown channel kind."),
        }
    }

    fn name(&self) -> &'static str {
        match self {
            Kind::Telegram { .. } => "telegram",
            Kind::Discord { .. } => "discord",
            Kind::Ntfy { .. } => "ntfy",
            Kind::Webhook { .. } => "webhook",
        }
    }

    fn label(&self) -> String {
        let host = |url: &str| Url::parse(url).map(|u| u.authority()).unwrap_or_default();
        match self {
            Kind::Telegram { chat, .. } => format!("Telegram · chat {chat}"),
            Kind::Discord { .. } => "Discord webhook".to_string(),
            Kind::Ntfy { url, topic, .. } => format!("ntfy · {topic} on {}", host(url)),
            Kind::Webhook { url } => format!("Webhook · {}", host(url)),
        }
    }

    /// The message as this channel wants it.
    pub fn request(&self, event: &AlertEvent, link: Option<&str>) -> Request {
        let own = event.message.clone().filter(|m| !m.is_empty());
        let body = own.unwrap_or_else(|| format!("Price {}", shown_price(event.price)));
        let lines = |title: &str| {
            let lines = [Some(title), Some(body.as_str()), link];
            lines.into_iter().flatten().filter(|l| !l.is_empty()).collect::<Vec<&str>>().join("\n")
        };
        let post = |url: &str, json: Json| {
            Request::post(url, json.to_string()).with("Content-Type", "application/json").within(WAIT)
        };
        match self {
            Kind::Telegram { token, chat } => post(
                &format!("https://api.telegram.org/bot{token}/sendMessage"),
                object! { "chat_id" => chat.as_str(), "text" => lines(&event.text), "disable_web_page_preview" => true },
            ),
            Kind::Discord { url } => post(
                url,
                object! {
                    "content" => lines(&format!("**{}**", event.text)),
                    "allowed_mentions" => object! { "parse" => Vec::<Json>::new() },
                },
            ),
            // Sent as JSON: a title in a header can only hold Western letters, and alerts name lists in any language.
            Kind::Ntfy { url, topic, token } => {
                let mut json = object! {
                    "topic" => topic.as_str(), "title" => event.text.as_str(), "message" => body,
                    "tags" => vec!["chart_with_upwards_trend"],
                };
                if let Some(link) = link {
                    json.set("click", link);
                }
                let request = post(url, json);
                match token {
                    Some(token) => request.with("Authorization", format!("Bearer {token}")),
                    None => request,
                }
            }
            Kind::Webhook { url } => {
                let mut json = object! { "type" => "alert" };
                event.json().entries().iter().for_each(|(k, v)| json.set(k, v.clone()));
                if let Some(link) = link {
                    json.set("link", link);
                }
                post(url, json)
            }
        }
    }
}

impl Channel {
    fn read(v: &Json) -> Option<Channel> {
        let id = v.get("id").text()?.to_string();
        Some(Channel { id, is_on: v.get("enabled").bool()?, kind: Kind::read(v).ok()? })
    }

    /// With its secrets, as it is kept.
    fn json(&self) -> Json {
        let mut out = object! { "id" => self.id.as_str(), "kind" => self.kind.name(), "enabled" => self.is_on };
        let mut put = |key: &str, value: &str| out.set(key, value);
        match &self.kind {
            Kind::Telegram { token, chat } => {
                put("token", token);
                put("chatId", chat);
            }
            Kind::Discord { url } | Kind::Webhook { url } => put("url", url),
            Kind::Ntfy { url, topic, token } => {
                put("url", url);
                put("topic", topic);
                if let Some(token) = token {
                    put("token", token);
                }
            }
        }
        out
    }

    /// Without its secrets, as it is shown.
    fn shown(&self) -> Json {
        object! {
            "id" => self.id.as_str(), "kind" => self.kind.name(), "enabled" => self.is_on, "label" => self.kind.label(),
        }
    }

    /// None when it arrived. Otherwise what went wrong, and whether it is worth trying again.
    fn send(&self, event: &AlertEvent, link: Option<&str>) -> Option<(String, bool)> {
        match self.kind.request(event, link).send() {
            Ok(r) if r.is_ok() => None,
            Ok(r) => {
                let said: String = r.text().chars().take(200).collect();
                let said = if said.is_empty() { said } else { format!(": {said}") };
                let is_passing = r.status == 429 || r.status >= 500;
                Some((format!("{} answered {}{said}", self.kind.label(), r.status), is_passing))
            }
            Err(e) => Some((e.to_string(), true)),
        }
    }
}

pub struct Notifiers {
    file: JsonFile,
    public_url: Option<String>,
    channels: Mutex<Vec<Channel>>,
}

fn missing() -> HttpError {
    HttpError::new(404, "No such channel.")
}

impl Notifiers {
    pub fn new(data: &Path, public_url: Option<&str>) -> Arc<Notifiers> {
        let file = JsonFile::secret(data, "notifiers.json");
        let saved = file.read().unwrap_or_default();
        let channels: Vec<Channel> = saved.list().iter().filter_map(Channel::read).collect();
        if channels.len() < saved.list().len() {
            eprintln!("[notify] notifiers.json holds channels that can't be read; {}", file.keep_copy("invalid"));
        }
        let public_url = public_url.map(|u| u.trim_end_matches('/').to_string());
        Arc::new(Notifiers { file, public_url, channels: Mutex::new(channels) })
    }

    fn change<T>(&self, change: impl FnOnce(&mut Vec<Channel>) -> Result<T, HttpError>) -> Result<T, HttpError> {
        let mut channels = lock(&self.channels);
        let done = change(&mut channels)?;
        self.file.write(&Json::List(channels.iter().map(Channel::json).collect()));
        Ok(done)
    }

    fn link(&self, symbol: &str) -> Option<String> {
        let url = self.public_url.as_ref()?;
        Some(if symbol.is_empty() { url.clone() } else { format!("{url}/?symbol={}", escape(symbol)) })
    }

    /// Tells every channel that is on, trying again when one is out of reach for a moment.
    pub fn notify(self: &Arc<Notifiers>, event: &AlertEvent, to: To) {
        let mut channels = lock(&self.channels).clone();
        let is_program = |c: &Channel| matches!(c.kind, Kind::Webhook { .. });
        channels.retain(|c| c.is_on && (to == To::Everyone || (to == To::Programs) == is_program(c)));
        for channel in channels {
            let (event, link) = (event.clone(), self.link(&event.symbol));
            apart(move || {
                let mut waits = RETRIES.iter();
                while let Some((why, is_passing)) = channel.send(&event, link.as_deref()) {
                    let Some(wait) = waits.next().filter(|_| is_passing) else {
                        eprintln!("[notify] {why}");
                        return;
                    };
                    std::thread::sleep(*wait);
                }
            });
        }
    }

    fn test(&self, id: &str) -> Result<(), HttpError> {
        let channel = lock(&self.channels).iter().find(|c| c.id == id).cloned().ok_or_else(missing)?;
        let event = AlertEvent {
            alert: "test".to_string(),
            symbol: "BINANCE:BTCUSDT".to_string(),
            text: "tickr test".to_string(),
            price: 0.0,
            time: now(),
            message: Some("Alerts will arrive here.".to_string()),
        };
        let link = self.link(&event.symbol);
        channel.send(&event, link.as_deref()).map_or(Ok(()), |(why, _)| refuse(502, why))
    }

    pub fn answer(&self, asked: &mut Asked, quiet: &QuietGate) -> Reply {
        if asked.path == "/api/notifiers" {
            return match asked.method.as_str() {
                "GET" => {
                    let channels: Vec<Json> = lock(&self.channels).iter().map(Channel::shown).collect();
                    let hours = quiet.hours().map_or(Json::Null, |q| q.json());
                    ok(object! { "channels" => channels, "canEdit" => is_local(asked), "quiet" => hours })
                }
                "POST" if !is_local(asked) => refuse(403, "Channels can only be added on the computer running tickr."),
                "POST" => {
                    let channel = Channel { id: uuid(), is_on: true, kind: Kind::read(&asked.json(8192)?)? };
                    let shown = channel.shown();
                    self.change(|all| {
                        if all.len() >= MOST {
                            return invalid(format!("Up to {MOST} channels."));
                        }
                        all.push(channel);
                        Ok(())
                    })?;
                    Ok(Answer::json(201, &shown))
                }
                _ => wrong_method(),
            };
        }
        if asked.path == "/api/notifiers/quiet" {
            if asked.method != "PUT" {
                return wrong_method();
            }
            let body = asked.json(1024)?;
            let hours = Quiet::read(&body);
            if hours.is_none() && !body.is_null() {
                return invalid("Quiet hours need a start and an end that differ.");
            }
            quiet.set(hours.clone());
            return ok(object! { "quiet" => hours.map_or(Json::Null, |q| q.json()) });
        }
        let rest = asked.path.strip_prefix("/api/notifiers/").unwrap_or("").to_string();
        let (id, is_test) = rest.strip_suffix("/test").map_or((rest.as_str(), false), |id| (id, true));
        if id.len() != 36 || !id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-')) {
            return refuse(404, "Not found");
        }
        let done = || ok(object! { "ok" => true });
        match asked.method.as_str() {
            "POST" if is_test => {
                self.test(id)?;
                done()
            }
            _ if is_test => wrong_method(),
            "PATCH" => {
                let Some(is_on) = asked.json(1024)?.get("enabled").bool() else {
                    return invalid("Expected { enabled }.");
                };
                ok(self.change(|all| {
                    let channel = all.iter_mut().find(|c| c.id == id).ok_or_else(missing)?;
                    channel.is_on = is_on;
                    Ok(channel.shown())
                })?)
            }
            "DELETE" if !is_local(asked) => refuse(403, "Channels can only be removed on the computer running tickr."),
            "DELETE" => {
                self.change(|all| {
                    let k = all.iter().position(|c| c.id == id).ok_or_else(missing)?;
                    all.remove(k);
                    Ok(())
                })?;
                done()
            }
            _ => wrong_method(),
        }
    }
}
