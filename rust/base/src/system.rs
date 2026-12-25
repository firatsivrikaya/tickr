//! What is another way on Linux, a Mac and Windows: where things are kept, and how to have the desktop open something.

use std::path::PathBuf;
use std::process::{Command, Stdio};

fn var(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// The person's own folder.
pub fn home() -> PathBuf {
    let own = if cfg!(windows) { var("USERPROFILE") } else { var("HOME") };
    own.unwrap_or_else(|| PathBuf::from("/"))
}

/// Where programs keep what is a person's.
pub fn data() -> PathBuf {
    if cfg!(windows) {
        var("LOCALAPPDATA").unwrap_or_else(|| home().join("AppData").join("Local"))
    } else if cfg!(target_os = "macos") {
        home().join("Library/Application Support")
    } else {
        var("XDG_DATA_HOME").unwrap_or_else(|| home().join(".local/share"))
    }
}

/// Where tickr keeps what can be loaded again.
pub fn cache() -> PathBuf {
    if cfg!(windows) {
        data().join("tickr").join("cache")
    } else if cfg!(target_os = "macos") {
        home().join("Library/Caches/tickr")
    } else {
        var("XDG_CACHE_HOME").unwrap_or_else(|| home().join(".cache")).join("tickr")
    }
}

/// A folder of the person's own, as a Linux desktop names it, or by its usual name.
fn user_folder(name: &str, usual: &str) -> PathBuf {
    let named = || {
        let config = var("XDG_CONFIG_HOME").unwrap_or_else(|| home().join(".config"));
        let all = std::fs::read_to_string(config.join("user-dirs.dirs")).ok()?;
        let line = all.lines().find_map(|l| l.strip_prefix(name)?.strip_prefix("=\"")?.strip_suffix('"'))?;
        let folder = line.strip_prefix("$HOME/").map_or_else(|| line.into(), |rest| home().join(rest));
        folder.is_dir().then_some(folder)
    };
    var(name).or_else(named).unwrap_or_else(|| {
        let folder = home().join(usual);
        if folder.is_dir() { folder } else { home() }
    })
}

pub fn downloads() -> PathBuf {
    user_folder("XDG_DOWNLOAD_DIR", "Downloads")
}

pub fn pictures() -> PathBuf {
    user_folder("XDG_PICTURES_DIR", "Pictures")
}

/// Has a command from Windows' own terminal show no window of it.
#[cfg(windows)]
fn without_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn without_window(_: &mut Command) {}

/// Runs something and forgets it.
pub fn run_apart(program: impl AsRef<std::ffi::OsStr>, args: &[&str]) {
    let mut command = Command::new(program);
    command.args(args);
    forget(command);
}

fn forget(mut command: Command) {
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    without_window(&mut command);
    if let Ok(mut child) = command.spawn() {
        std::thread::spawn(move || child.wait());
    }
}

/// Opens an address or a folder in the program the person has for it.
pub fn open(what: &str) {
    if cfg!(windows) {
        // Unlike `start`, it takes nothing in an address for a command.
        run_apart("rundll32", &["url.dll,FileProtocolHandler", what]);
    } else {
        run_apart(if cfg!(target_os = "macos") { "open" } else { "xdg-open" }, &[what]);
    }
}

/// Shows what the environment says under a name that is tickr's own, which Windows wants to know first.
const WINDOWS_NOTE: &str = "\
$key = 'HKCU:\\Software\\Classes\\AppUserModelId\\tickr'
if (-not (Test-Path $key)) { New-Item $key -Force | Out-Null; New-ItemProperty $key DisplayName -Value 'tickr' | Out-Null }
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$kind = [Windows.UI.Notifications.ToastTemplateType]::ToastText02
$note = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent($kind)
$lines = $note.GetElementsByTagName('text')
$null = $lines.Item(0).AppendChild($note.CreateTextNode($env:TICKR_TITLE))
$null = $lines.Item(1).AppendChild($note.CreateTextNode($env:TICKR_BODY))
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('tickr').Show($note)";

/// Tells something on the desktop, with a sound. The words go apart from the commands, so that nothing in them is run.
pub fn notify(title: &str, body: &str) {
    if cfg!(windows) {
        let mut command = Command::new("powershell");
        command.args(["-NoProfile", "-NonInteractive", "-Command", WINDOWS_NOTE]);
        command.env("TICKR_TITLE", title).env("TICKR_BODY", body);
        forget(command);
    } else if cfg!(target_os = "macos") {
        const NOTE: &str =
            "on run {title, body}\ndisplay notification body with title title sound name \"Glass\"\nend run";
        run_apart("osascript", &["-e", NOTE, title, body]);
    } else {
        run_apart("notify-send", &["--app-name=tickr", "--icon=tickr", title, body]);
        run_apart("canberra-gtk-play", &["--id=message-new-instant"]);
    }
}

/// Goes on as another program, in the place of this one. Only comes back when that can't be started.
pub fn become_program(program: &std::path::Path) -> std::io::Error {
    let mut command = Command::new(program);
    #[cfg(unix)]
    return std::os::unix::process::CommandExt::exec(&mut command);
    #[cfg(not(unix))]
    match command.spawn() {
        Ok(_) => std::process::exit(0),
        Err(e) => e,
    }
}

/// Has a program go on when this one ends, whatever ends it.
pub fn outlive(command: &mut Command) {
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(command, 0);
    #[cfg(not(unix))]
    without_window(command);
}

/// Lets only its owner read a file, where files don't lie in a folder only its owner can read.
pub fn make_private(path: &std::path::Path) -> std::io::Result<()> {
    #[cfg(unix)]
    std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Lets a file be run.
pub fn make_program(path: &std::path::Path) -> std::io::Result<()> {
    #[cfg(unix)]
    std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}
