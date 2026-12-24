//! Where tickr keeps its things, and the server that has to run for it.

use crate::app::Places;
use crate::update;
use std::net::{SocketAddr, TcpStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::{Duration, Instant};
use tickr_net::client::Request;

const PATIENCE: Duration = Duration::from_secs(5);
const LOOK_EVERY: Duration = Duration::from_millis(1);

fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

fn folder(name: &str, usual: &str) -> PathBuf {
    let home = var("HOME").map_or_else(|| PathBuf::from("/"), PathBuf::from);
    var(name).map_or_else(|| home.join(usual), PathBuf::from)
}

/// The folder the server's data is in too, where the downloads of today's tickr keep theirs.
pub fn home() -> PathBuf {
    var("TICKR_HOME").map_or_else(|| folder("XDG_DATA_HOME", ".local/share").join("tickr"), PathBuf::from)
}

fn port() -> u16 {
    var("PORT").and_then(|p| p.parse().ok()).unwrap_or(8787)
}

/// `TICKR_SERVER` names one that runs elsewhere.
pub fn places() -> Places {
    let server = var("TICKR_SERVER").unwrap_or_else(|| format!("http://127.0.0.1:{}", port()));
    let cache = folder("XDG_CACHE_HOME", ".cache").join("tickr");
    Places { data: home().join("desktop"), cache, server }
}

/// Looks before the server starts, which writes files of its own.
pub fn mark_first_start() {
    if var("TICKR_SERVER").is_none() {
        crate::moving::mark_first_start(&home().join("data"), &places().data);
    }
}

fn is_answering() -> bool {
    TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port())), Duration::from_millis(200)).is_ok()
}

/// Has a server of an older version make way, when it is this app's own.
fn retire_older() {
    let asked = Request::get(format!("http://127.0.0.1:{}/api/about", port())).within(Duration::from_secs(1)).send();
    let Some(about) = asked.ok().and_then(|r| r.json()) else { return };
    let is_older = about.get("version").text().is_some_and(|v| update::is_newer(&update::version(), v));
    let pid = about.get("pid").number().filter(|_| about.get("program").text() == Some("tickr-rust") && is_older);
    let Some(pid) = pid else { return };
    let _ = Command::new("kill").arg(pid.to_string()).status();
    let start = Instant::now();
    while start.elapsed() < PATIENCE && is_answering() {
        std::thread::sleep(LOOK_EVERY);
    }
}

/// Starts the server unless one runs already, and waits until it answers. It goes on after the window closes, so that
/// alerts still fire.
pub fn start_server() -> std::io::Result<()> {
    if var("TICKR_SERVER").is_some() {
        return Ok(());
    }
    if is_answering() {
        retire_older();
        if is_answering() {
            return Ok(());
        }
    }
    let home = home();
    std::fs::create_dir_all(&home)?;
    let log = std::fs::File::create(home.join("server.log"))?;
    let mut server = Command::new(std::env::current_exe()?);
    server.arg("serve").env("TICKR_HOME", &home).current_dir(&home).stdin(Stdio::null());
    let mut child = server.stdout(log.try_clone()?).stderr(log).process_group(0).spawn()?;
    let start = Instant::now();
    while start.elapsed() < PATIENCE && !is_answering() {
        if child.try_wait()?.is_some() {
            return Err(std::io::Error::other(format!("it stopped; see {}", home.join("server.log").display())));
        }
        std::thread::sleep(LOOK_EVERY);
    }
    Ok(())
}

const ENTRY: &str = "[Desktop Entry]\nType=Application\nName=tickr\nComment=Market charts\nTerminal=false\nCategories=Office;Finance;\nStartupWMClass=tickr\nIcon=tickr\n";

fn write(path: &Path, content: &[u8]) -> std::io::Result<()> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    std::fs::write(path, content)
}

/// Puts tickr among the desktop's apps.
pub fn install() -> ExitCode {
    let data = folder("XDG_DATA_HOME", ".local/share");
    let done = std::env::current_exe().and_then(|own| {
        let entry = format!("{ENTRY}Exec=\"{}\"\n", own.display());
        write(&data.join("applications/tickr.desktop"), entry.as_bytes())?;
        write(&data.join("icons/hicolor/512x512/apps/tickr.png"), crate::window::ICON)
    });
    match done {
        Ok(()) => {
            println!("tickr is among your apps now.");
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("tickr couldn’t be put among your apps: {e}");
            ExitCode::FAILURE
        }
    }
}
