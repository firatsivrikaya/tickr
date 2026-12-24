#![allow(dead_code)]
//! What tests of the app share.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use tickr_app::app::{App, Places};
use tickr_app::shell::Shell;
use tickr_base::json::Json;
use tickr_paint::Fonts;

pub fn shell(name: &str) -> (Shell, PathBuf) {
    let home = std::env::temp_dir().join(format!("tickr-{name}-{}", std::process::id()));
    // Nothing listens there, so nothing is asked of anyone.
    let places =
        Places { data: home.join("data"), cache: home.join("cache"), server: "http://127.0.0.1:1".to_string() };
    let mut shell = Shell::new(App::new(&places, Arc::new(Fonts::new()), true, Arc::new(|| {})));
    shell.resize((1200, 800), 1.0);
    (shell, home)
}

/// In one order, without what stands for nothing, so that only what is said is compared.
pub fn plain(v: &Json) -> Json {
    match v {
        Json::Object(all) => {
            let all: BTreeMap<String, Json> =
                all.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), plain(v))).collect();
            Json::Object(all.into_iter().collect())
        }
        Json::List(all) => Json::List(all.iter().map(plain).collect()),
        other => other.clone(),
    }
}
