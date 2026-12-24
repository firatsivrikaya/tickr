//! Pine scripts: those that come with tickr and a person's own. Each is read when it is first needed.

use crate::bundled::{BUNDLED, COT};
use crate::store::{SCRIPTS, Store};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_chart::drawing::new_id;
use tickr_feed::lock;
use tickr_feed::time::now;
use tickr_pine::script::{Compiled, compile};
use tickr_pine::{Problem, bundle, library_name};
use tickr_shared::hash_script;
use tickr_study::catalog;
use tickr_study::def::{Def, Params, Texts};
use tickr_study::instance::Defs;

#[derive(Clone, Debug, PartialEq)]
pub struct Script {
    pub id: String,
    pub name: String,
    pub source: String,
    pub updated: f64,
}

/// What became of a script that was read.
#[derive(Clone)]
pub enum Read {
    Study(Box<Def>),
    Library,
    Wrong(Arc<Vec<Problem>>),
}

pub fn study_id(id: &str) -> String {
    format!("script:{id}")
}

pub fn script_of(study: &str) -> Option<&str> {
    study.strip_prefix("script:")
}

#[derive(Default)]
struct Own {
    scripts: Vec<Script>,
    read: HashMap<String, Read>,
}

pub struct Library {
    store: Store,
    own: Mutex<Own>,
}

/// Names a script's study by what the legend is to call it, keeping the settings after it.
fn renamed(def: Def, name: &str, short: &str) -> Def {
    let (label, full) = (def.label.clone(), def.full_label.clone());
    let rename = |of: Arc<dyn Fn(&Params, &Texts) -> String + Send + Sync>| {
        let (name, short) = (name.to_string(), short.to_string());
        move |p: &Params, t: &Texts| {
            let own = of(p, t);
            format!("{name}{}", own.strip_prefix(short.as_str()).unwrap_or(""))
        }
    };
    let full = full.map(|full| Arc::new(rename(full)) as Arc<dyn Fn(&Params, &Texts) -> String + Send + Sync>);
    Def { label: Arc::new(rename(label)), full_label: full, ..def }
}

fn bundled_def(id: &str) -> Option<Read> {
    let own = BUNDLED.iter().find(|b| b.id == id)?;
    let source = if id.starts_with("cot-") { bundle(own.source, &[COT.to_string()]) } else { own.source.to_string() };
    let compiled = match compile(&source) {
        Ok(compiled) => compiled,
        Err(problems) => return Some(Read::Wrong(Arc::new(problems))),
    };
    let short = compiled.short_title.clone().unwrap_or_else(|| compiled.title.clone());
    let legend = if own.legend.is_empty() { own.name } else { own.legend };
    let def = Def {
        name: own.name.to_string(),
        author: Some(own.author.to_string()),
        about: Some(own.about.to_string()),
        group: own.group,
        ..renamed(compiled.def(&study_id(id)), legend, &short)
    };
    Some(Read::Study(Box::new(def)))
}

impl Library {
    pub fn new(store: Store) -> Library {
        let library = Library { store, own: Mutex::default() };
        library.reload();
        library
    }

    /// Reads a person's scripts again, as when they came from another device.
    pub fn reload(&self) {
        let word = |v: &Json, key: &str| v.get(key).text().map(str::to_string);
        let read = |v: &Json| {
            let updated = v.get("updated").number().unwrap_or(0.0);
            Some(Script { id: word(v, "id")?, name: word(v, "name")?, source: word(v, "source")?, updated })
        };
        let scripts = self.store.read(SCRIPTS).list().iter().filter_map(read).collect();
        *lock(&self.own) = Own { scripts, read: HashMap::new() };
    }

    fn save(&self, own: &Own) {
        let json = |s: &Script| {
            object! { "id" => s.id.as_str(), "name" => s.name.as_str(), "source" => s.source.as_str(),
            "updated" => s.updated }
        };
        self.store.write(SCRIPTS, &own.scripts.iter().map(json).collect::<Vec<Json>>().into());
    }

    pub fn all(&self) -> Vec<Script> {
        lock(&self.own).scripts.clone()
    }

    pub fn get(&self, id: &str) -> Option<Script> {
        lock(&self.own).scripts.iter().find(|s| s.id == id).cloned()
    }

    /// The source with the person's libraries it needs, and what it comes to.
    pub fn compile(&self, source: &str) -> (String, Result<Compiled, Vec<Problem>>) {
        let own = lock(&self.own);
        let libraries: Vec<String> =
            own.scripts.iter().filter(|s| library_name(&s.source).is_some()).map(|s| s.source.clone()).collect();
        drop(own);
        let whole = bundle(source, &libraries);
        let compiled = compile(&whole);
        (whole, compiled)
    }

    pub fn read(&self, id: &str) -> Option<Read> {
        if let Some(known) = lock(&self.own).read.get(id) {
            return Some(known.clone());
        }
        let read = match self.get(id) {
            None => bundled_def(id)?,
            Some(script) => match self.compile(&script.source).1 {
                Err(problems) => Read::Wrong(Arc::new(problems)),
                Ok(compiled) if compiled.library => Read::Library,
                Ok(compiled) => Read::Study(Box::new(Def { name: script.name, ..compiled.def(&study_id(id)) })),
            },
        };
        lock(&self.own).read.insert(id.to_string(), read.clone());
        Some(read)
    }

    pub fn problems(&self, id: &str) -> Option<Arc<Vec<Problem>>> {
        if let Read::Wrong(problems) = self.read(id)? { Some(problems) } else { None }
    }

    pub fn source(&self, id: &str) -> Option<String> {
        let bundled = || BUNDLED.iter().find(|b| b.id == id).map(|b| b.source.to_string());
        self.get(id).map(|s| s.source).or_else(bundled)
    }

    /// The source of a version of a script that an alert was made with.
    pub fn source_by_hash(&self, hash: &str) -> Option<String> {
        let own = self.all().into_iter().map(|s| self.compile(&s.source).0);
        let bundled = BUNDLED.iter().flat_map(|b| {
            let whole = b.id.starts_with("cot-").then(|| bundle(b.source, &[COT.to_string()]));
            whole.into_iter().chain([b.source.to_string()])
        });
        own.chain(bundled).find(|source| hash_script(source) == hash)
    }

    pub fn put(&self, id: Option<String>, name: &str, source: &str) -> Script {
        let id = id.unwrap_or_else(new_id);
        let script = Script { id, name: name.to_string(), source: source.to_string(), updated: now() as f64 };
        let mut own = lock(&self.own);
        own.scripts.retain(|s| s.id != script.id);
        own.scripts.push(script.clone());
        // Others may be built on it.
        own.read.clear();
        self.save(&own);
        script
    }

    pub fn remove(&self, id: &str) {
        let mut own = lock(&self.own);
        own.scripts.retain(|s| s.id != id);
        own.read.clear();
        self.save(&own);
    }
}

impl Defs for Library {
    fn find(&self, id: &str) -> Option<Def> {
        let Some(script) = script_of(id) else {
            return catalog::find(id).cloned();
        };
        if let Read::Study(def) = self.read(script)? { Some(*def) } else { None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_script_that_comes_along_can_be_used() {
        let store = Store::open(&std::env::temp_dir().join("tickr-no-such-file.json"));
        let library = Library::new(store);
        for b in BUNDLED {
            let def = library.find(&study_id(b.id)).unwrap_or_else(|| panic!("{} can't be read", b.id));
            let legend = if b.legend.is_empty() { b.name } else { b.legend };
            let label = def.title(&def.defaults(), &Texts::default());
            assert!(label.starts_with(legend), "{}: {label}", b.id);
            let source = def.source.as_deref().unwrap_or("");
            assert!(library.source_by_hash(&hash_script(source)).is_some(), "{} isn't found again", b.id);
        }
    }

    #[test]
    fn a_library_changes_what_is_built_on_it() {
        let store = Store::open(&std::env::temp_dir().join("tickr-no-such-file.json"));
        let library = Library::new(store);
        let source = "//@version=6\nimport me/Doubler/1 as d\nindicator(\"Mine\")\nplot(d.twice(close))";
        let mine = library.put(None, "Mine", source);
        assert!(library.problems(&mine.id).is_some());
        library.put(None, "Doubler", "//@version=6\nlibrary(\"Doubler\")\nexport twice(float x) =>\n    x * 2");
        assert!(library.problems(&mine.id).is_none(), "{:?}", library.problems(&mine.id));
        assert!(library.find(&study_id(&mine.id)).is_some());
    }
}
