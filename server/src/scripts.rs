use crate::file::JsonFile;
use crate::web::refuse;
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use tickr_base::json::Json;
use tickr_net::server::HttpError;
use tickr_pine::script::compile;
use tickr_shared::{MAX_SCRIPT_LENGTH, hash_script};
use tickr_study::def::Def;

/// The Pine scripts that alerts run on, each under the hash of its text.
pub struct Scripts {
    file: JsonFile,
    sources: BTreeMap<String, String>,
    /// None for one that doesn't compile.
    defs: BTreeMap<String, Option<Def>>,
}

impl Scripts {
    pub fn new(data: &Path) -> Scripts {
        let file = JsonFile::new(data, "scripts.json");
        let saved = file.read().unwrap_or_default();
        let source = |(hash, text): &(String, Json)| Some((hash.clone(), text.text()?.to_string()));
        Scripts { sources: saved.entries().iter().filter_map(source).collect(), file, defs: BTreeMap::new() }
    }

    pub fn has(&self, hash: &str) -> bool {
        self.sources.contains_key(hash)
    }

    fn save(&self) {
        let entries = self.sources.iter().map(|(hash, text)| (hash.clone(), text.as_str().into())).collect();
        self.file.write(&Json::Object(entries));
    }

    pub fn add(&mut self, hash: &str, source: Option<&str>) -> Result<(), HttpError> {
        let Some(source) = source.filter(|s| !s.is_empty() && s.encode_utf16().count() <= MAX_SCRIPT_LENGTH) else {
            return refuse(400, "Invalid script");
        };
        if hash_script(source) != hash {
            return refuse(400, "The script doesn't match its hash");
        }
        if let Err(problems) = compile(source) {
            let first = problems.first().map_or("", |p| p.message.as_str());
            return refuse(422, format!("The script doesn't compile: {first}"));
        }
        if !self.has(hash) {
            self.sources.insert(hash.to_string(), source.to_string());
            self.save();
        }
        Ok(())
    }

    pub fn def(&mut self, hash: &str, id: &str) -> Option<Def> {
        let source = self.sources.get(hash)?;
        let read = || compile(source).ok().map(|script| script.def(id));
        self.defs.entry(hash.to_string()).or_insert_with(read).clone()
    }

    pub fn keep_only(&mut self, hashes: &HashSet<String>) {
        let before = self.sources.len();
        self.sources.retain(|hash, _| hashes.contains(hash));
        self.defs.retain(|hash, _| hashes.contains(hash));
        if self.sources.len() < before {
            self.save();
        }
    }
}
