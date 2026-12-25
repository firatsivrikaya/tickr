use crate::file::JsonFile;
use crate::web::{Board, Reply, ok, refuse, wrong_method};
use std::path::Path;
use std::sync::Mutex;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::lock;
use tickr_net::server::{Answer, Asked};
use tickr_shared::settings::{SettingsChange, SettingsCopy};

pub const MAX_BODY: usize = 64 * 1024 * 1024;

pub struct Settings {
    copy: Mutex<SettingsCopy>,
    file: JsonFile,
    pub board: Board,
}

impl Settings {
    pub fn new(data: &Path) -> Settings {
        let file = JsonFile::new(data, "settings.json");
        let read = |saved: Json| {
            let copy = SettingsCopy::read(&saved);
            copy.unwrap_or_else(|| {
                eprintln!("[data] settings.json holds something unreadable; {}", file.keep_copy("invalid"));
                let version = saved.get("version").number().unwrap_or(0.0) as u64;
                let text = |(k, v): &(String, Json)| Some((k.clone(), v.text()?.to_string()));
                SettingsCopy { version, entries: saved.get("entries").entries().iter().filter_map(text).collect() }
            })
        };
        let copy = file.read().map(read).unwrap_or_default();
        Settings { copy: Mutex::new(copy), file, board: Board::default() }
    }

    pub fn current(&self) -> SettingsCopy {
        lock(&self.copy).clone()
    }

    /// The new version. None when the change was made to an older one than is here.
    pub fn change(&self, change: SettingsChange) -> Option<u64> {
        let mut copy = lock(&self.copy);
        if !copy.apply(change) {
            return None;
        }
        self.file.write(&copy.json());
        let version = copy.version;
        drop(copy);
        self.board.tell("settings", &object! { "version" => version as f64 });
        Some(version)
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        match asked.method.as_str() {
            "GET" => {
                let copy = lock(&self.copy);
                // Whoever has this version already needs none of it.
                let is_known = asked.query.get("since").is_some_and(|since| since == copy.version.to_string());
                ok(if is_known {
                    object! { "version" => copy.version as f64 }
                } else {
                    copy.json()
                })
            }
            "PUT" => {
                let Some(change) = SettingsChange::read(&asked.json(MAX_BODY)?) else {
                    return refuse(400, "Invalid settings change");
                };
                match self.change(change) {
                    Some(version) => ok(object! { "version" => version as f64 }),
                    None => Ok(Answer::json(409, &self.current().json())),
                }
            }
            _ => wrong_method(),
        }
    }

    pub fn entry(&self, key: &str) -> Option<Json> {
        let copy = lock(&self.copy);
        let (_, text) = copy.entries.iter().find(|(k, _)| k == key)?;
        Json::parse(text).ok()
    }
}
