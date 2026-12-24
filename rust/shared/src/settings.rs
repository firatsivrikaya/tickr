use crate::read::{length, list, object, text};
use tickr_base::json::Json;

/// Every setting that follows a person from device to device.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SettingsCopy {
    pub version: u64,
    pub entries: Vec<(String, String)>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SettingsChange {
    /// The version it was made from.
    pub base: u64,
    pub set: Vec<(String, String)>,
    pub remove: Vec<String>,
}

const MAX_KEYS: usize = 20_000;

fn is_key(key: &str) -> bool {
    let name = key.strip_prefix("tickr:").unwrap_or("");
    (1..=300).contains(&length(name)) && !name.chars().any(|c| c < ' ')
}

fn entries(v: &Json) -> Option<Vec<(String, String)>> {
    let all = v.entries().iter().map(|(k, v)| Some((k.clone(), text(v).filter(|_| is_key(k))?)));
    matches!(v, Json::Object(_)).then(|| all.collect())?
}

impl SettingsChange {
    pub fn read(v: &Json) -> Option<SettingsChange> {
        let base = v.get("base").number().filter(|n| n.fract() == 0.0 && *n >= 0.0)?;
        let change = SettingsChange {
            base: base as u64,
            set: entries(v.get("set"))?,
            remove: list(v.get("remove"), |v| text(v).filter(|k| is_key(k)))?,
        };
        (change.set.len() + change.remove.len() <= MAX_KEYS).then_some(change)
    }
}

impl SettingsCopy {
    pub fn read(v: &Json) -> Option<SettingsCopy> {
        let version = v.get("version").number().filter(|n| n.fract() == 0.0 && *n >= 0.0)?;
        Some(SettingsCopy { version: version as u64, entries: entries(v.get("entries"))? })
    }

    pub fn json(&self) -> Json {
        let entries = self.entries.iter().map(|(k, v)| (k.clone(), Json::from(v.as_str()))).collect();
        object(vec![("version", Some((self.version as f64).into())), ("entries", Some(Json::Object(entries)))])
    }

    /// False when the change was made from another version than this one, and so may undo someone else's.
    pub fn apply(&mut self, change: SettingsChange) -> bool {
        if change.base != self.version {
            return false;
        }
        for (key, value) in change.set {
            match self.entries.iter_mut().find(|(k, _)| *k == key) {
                Some(entry) => entry.1 = value,
                None => self.entries.push((key, value)),
            }
        }
        self.entries.retain(|(k, _)| !change.remove.contains(k));
        self.version += 1;
        true
    }
}
