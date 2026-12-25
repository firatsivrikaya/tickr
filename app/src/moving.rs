//! Takes over what the tickr in the browser remembers, on the first start beside an earlier tickr's data.

use crate::act::act;
use crate::app::{App, Dialog, Want};
use crate::store::{Entries, MOVING, WINDOW};
use crate::widgets::{View, button, dialog, foot, note, primary, title};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tickr_base::json::Json;
use tickr_base::system::{open, run_apart};
use tickr_client::server::Server;

/// How long a browser may take to open and answer.
const PATIENCE: Duration = Duration::from_secs(20);
/// How long to go on listening for a browser the person opens.
const LISTENING: Duration = Duration::from_secs(1800);
const LOOK_EVERY: Duration = Duration::from_millis(200);

#[derive(Clone, Copy, PartialEq)]
enum Stage {
    Asking,
    /// The earlier tickr still has the address its data is kept under.
    OldRuns,
    /// No browser that could be opened had anything.
    NotFound,
}

pub struct Moving {
    stage: Stage,
    is_over: Arc<AtomicBool>,
}

/// The browser the earlier tickr opened itself in, the first there is of those with windows for single pages.
fn window_browser() -> Option<PathBuf> {
    let folders = |name: &str| -> Vec<PathBuf> {
        std::env::var_os(name).map(|v| std::env::split_paths(&v).collect()).unwrap_or_default()
    };
    let (names, folders): (&[&str], Vec<PathBuf>) = if cfg!(windows) {
        let names = &[
            "Google/Chrome/Application/chrome.exe",
            "Microsoft/Edge/Application/msedge.exe",
            "BraveSoftware/Brave-Browser/Application/brave.exe",
        ];
        (names, ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].into_iter().flat_map(folders).collect())
    } else if cfg!(target_os = "macos") {
        let names = &[
            "Google Chrome.app/Contents/MacOS/Google Chrome",
            "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "Brave Browser.app/Contents/MacOS/Brave Browser",
            "Chromium.app/Contents/MacOS/Chromium",
        ];
        (names, vec!["/Applications".into(), tickr_base::system::home().join("Applications")])
    } else {
        let names = &[
            "google-chrome-stable",
            "google-chrome",
            "chromium",
            "chromium-browser",
            "microsoft-edge-stable",
            "microsoft-edge",
            "brave-browser",
            "brave",
        ];
        (names, folders("PATH"))
    };
    names.iter().flat_map(|name| folders.iter().map(move |f| f.join(name))).find(|path| path.exists())
}

/// Waits for what a browser gives. None when nothing came.
fn wait(server: &Server, patience: Duration, is_over: &AtomicBool) -> Option<Entries> {
    let start = Instant::now();
    while start.elapsed() < patience && !is_over.load(Ordering::Relaxed) {
        if let Ok(given) = server.json("/api/move")
            && let Json::Object(all) = given.get("entries")
        {
            return Some(all.iter().filter_map(|(key, v)| Some((key.clone(), v.text()?.to_string()))).collect());
        }
        std::thread::sleep(LOOK_EVERY);
    }
    None
}

fn ask_browsers(server: &Server, is_over: &AtomicBool) -> Result<Entries, Stage> {
    // One of an earlier tickr may have stopped since.
    let _ = crate::launch::start_server();
    if !server.json("/api/about").is_ok_and(|v| v.get("program").text() == Some("tickr-rust")) {
        return Err(Stage::OldRuns);
    }
    let page = server.address("/move");
    // Then the usual one.
    for browser in window_browser().map(Some).into_iter().chain([None]) {
        match browser {
            Some(browser) => run_apart(browser, &[&format!("--app={page}")]),
            None => open(&page),
        }
        if let Some(given) = wait(server, PATIENCE, is_over).filter(|given| !given.is_empty()) {
            return Ok(given);
        }
        if is_over.load(Ordering::Relaxed) {
            break;
        }
    }
    Err(Stage::NotFound)
}

/// Has the app fetch what the browser remembers when there is an earlier tickr's data and nothing of the app's own yet.
pub fn mark_first_start(data: &Path, app_data: &Path) {
    let settings = app_data.join("settings.json");
    if settings.exists() || !data.is_dir() {
        return;
    }
    let store = crate::store::Store::open(&settings);
    store.write(MOVING, &true.into());
    if let Err(e) = store.save() {
        eprintln!("tickr couldn’t write {}: {e}", settings.display());
    }
}

impl App {
    /// Goes on with it until it is done or not wanted, also after a crash.
    pub fn move_if_due(&mut self) {
        if self.store.text(MOVING).is_some() {
            self.move_from_browser();
        }
    }

    pub fn move_from_browser(&mut self) {
        self.open(Moving { stage: Stage::Asking, is_over: Arc::default() });
        self.ask_for_move();
    }

    fn ask_for_move(&mut self) {
        let Some(is_over) = self.with(|d: &mut Moving, _| d.is_over.clone()) else { return };
        let server = self.markets.server.clone();
        self.mail.ask(move || ask_browsers(&server, &is_over), App::moved);
    }

    fn moved(&mut self, found: Result<Entries, Stage>) {
        if !self.is_open::<Moving>() {
            return;
        }
        match found {
            Ok(entries) => self.take_over(&entries),
            Err(stage) => {
                let is_over = self.with(|d: &mut Moving, _| {
                    d.stage = stage;
                    d.is_over.clone()
                });
                let Some(is_over) = is_over.filter(|_| stage == Stage::NotFound) else { return };
                let server = self.markets.server.clone();
                let listen = move || wait(&server, LISTENING, &is_over).filter(|given| !given.is_empty());
                self.mail.ask(listen, |app, given| {
                    app.moved(given.ok_or(Stage::NotFound));
                });
            }
        }
    }

    /// Puts it all in the place of what there is, as if the browser went on here, and starts anew with it.
    fn take_over(&mut self, given: &Entries) {
        for key in self.store.entries(|_| true).into_keys().filter(|key| key != WINDOW) {
            self.store.remove(&key);
        }
        for (key, value) in given {
            self.store.put(key, value.clone());
        }
        match self.store.save() {
            Ok(()) => self.wants.push(Want::Restart),
            Err(e) => self.toast("Couldn’t keep your charts", &e.to_string()),
        }
    }
}

impl Dialog for Moving {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let page = app.markets.server.address("/move");
        let (name, words) = match self.stage {
            Stage::Asking => (
                "Bringing your charts over",
                "tickr opens your browser for a moment, to fetch the layout, indicators and drawings you have there."
                    .to_string(),
            ),
            Stage::OldRuns => (
                "Close the earlier tickr first",
                "Your charts are kept where it runs. Close its terminal window, then try again.".to_string(),
            ),
            Stage::NotFound => (
                "Which browser did you use tickr in?",
                format!("The ones tickr opened have no charts. Open this address in the right one: {page}"),
            ),
        };
        let start_empty = button(
            p,
            "Start without them",
            act(|app| {
                app.store.remove(MOVING);
                app.close_dialog();
            }),
        );
        let more = match self.stage {
            Stage::Asking => None,
            Stage::OldRuns => Some(primary(
                p,
                "Try again",
                act(|app| {
                    app.with(|d: &mut Moving, _| d.stage = Stage::Asking);
                    app.ask_for_move();
                }),
            )),
            Stage::NotFound => {
                Some(primary(p, "Copy the address", act(move |app| app.wants.push(Want::Copy(page.clone())))))
            }
        };
        let buttons = [start_empty].into_iter().chain(more).collect();
        dialog(p, 420.0).pad(16.0).gap(12.0).child(title(name)).child(note(p, words)).child(foot(None, buttons))
    }

    fn closed(&mut self, _: &mut App) {
        self.is_over.store(true, Ordering::Relaxed);
    }
}
