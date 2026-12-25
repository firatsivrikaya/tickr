//! The browser's version of tickr, for those who open it there.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use tickr_net::deflate::gzip;
use tickr_net::server::{Answer, Asked};
use tickr_net::url::unescape;

struct Asset {
    body: Arc<[u8]>,
    /// None for what is packed already.
    packed: Option<Arc<[u8]>>,
    kind: &'static str,
    keep: &'static str,
}

#[derive(Default)]
pub struct Site(HashMap<String, Asset>);

fn kind_of(name: &str) -> (&'static str, bool) {
    match name.rsplit_once('.').map_or("", |(_, end)| end) {
        "html" => ("text/html; charset=utf-8", true),
        "js" => ("text/javascript; charset=utf-8", true),
        "css" => ("text/css; charset=utf-8", true),
        "svg" => ("image/svg+xml", true),
        "json" => ("application/json", true),
        "webmanifest" => ("application/manifest+json", true),
        "png" => ("image/png", false),
        "ico" => ("image/x-icon", false),
        "woff2" => ("font/woff2", false),
        _ => ("application/octet-stream", true),
    }
}

impl Site {
    /// Reads a folder. One that isn't there is a site with nothing in it.
    pub fn load(root: &Path) -> Site {
        let mut site = Site::default();
        site.add(root, "");
        site
    }

    fn add(&mut self, folder: &Path, at: &str) {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let path = format!("{at}/{}", entry.file_name().to_string_lossy());
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                self.add(&entry.path(), &path);
            } else if let Ok(body) = std::fs::read(entry.path()) {
                let (kind, packs) = kind_of(&path);
                let is_named_by_content = path.starts_with("/assets/");
                let keep = if is_named_by_content { "public, max-age=31536000, immutable" } else { "no-cache" };
                let packed = packs.then(|| gzip(&body).into());
                self.0.insert(path, Asset { body: body.into(), packed, kind, keep });
            }
        }
    }

    pub fn answer(&self, asked: &Asked) -> Answer {
        let Some(path) = unescape(&asked.path, false) else {
            return Answer::text(404, "Not found");
        };
        let folder = format!("{}/index.html", path.trim_end_matches('/'));
        let has_ending = path.rsplit('/').next().is_some_and(|name| name.contains('.'));
        // A page of the app's own is told apart by the app.
        let page = || if has_ending { None } else { self.0.get("/index.html") };
        let Some(asset) = self.0.get(&path).or_else(|| self.0.get(&folder)).or_else(page) else {
            return Answer::text(404, "Not found");
        };
        let mut headers = vec![
            ("Content-Type", asset.kind.to_string()),
            ("Cache-Control", asset.keep.to_string()),
            ("Vary", "Accept-Encoding".to_string()),
        ];
        let takes_packed = asked.header("accept-encoding").is_some_and(|e| e.contains("gzip"));
        let packed = asset.packed.as_ref().filter(|_| takes_packed);
        if packed.is_some() {
            headers.push(("Content-Encoding", "gzip".to_string()));
        }
        Answer::Whole { status: 200, headers, body: packed.unwrap_or(&asset.body).clone() }
    }
}
