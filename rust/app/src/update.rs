//! Newer versions of tickr: finding them, making sure who made them, and starting the newest there is.

use crate::launch::home;
use aws_lc_rs::signature::{ED25519, Ed25519KeyPair, KeyPair, UnparsedPublicKey};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_net::client::Request;
use tickr_net::deflate::{gunzip, gzip};
use tickr_net::encode::{base64, from_base64};

/// What a release says of itself, in a file beside the program.
pub const RELEASE: &str = "release.json";
/// Which computers this program is for.
const TARGET: &str = if cfg!(windows) {
    "windows-x64"
} else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
    "mac-arm64"
} else if cfg!(target_os = "macos") {
    "mac-x64"
} else {
    "linux-x64"
};
/// Where the program is in a version's folder. A Mac shows one that isn't in an app without its name and icon.
const PROGRAM: &str = if cfg!(windows) {
    "tickr.exe"
} else if cfg!(target_os = "macos") {
    "tickr.app/Contents/MacOS/tickr"
} else {
    "tickr"
};
/// There while a version is started for the first time. One that never got to its window is passed over from then on.
const STARTING: &str = "starting";
const MOST: usize = 1 << 28;
const FIRST: Duration = Duration::from_secs(10);
const AGAIN: Duration = Duration::from_secs(6 * 3600);

/// Three numbers.
fn read_version(text: &str) -> Option<[u32; 3]> {
    let mut parts = text.split('.').map(|p| p.parse().ok().filter(|_| p.bytes().all(|b| b.is_ascii_digit())));
    let out = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(out)
}

pub fn is_newer(a: &str, b: &str) -> bool {
    read_version(a).zip(read_version(b)).is_some_and(|(a, b)| a > b)
}

/// Beside the program, or where a Mac's app has what isn't a program.
fn release_in(folder: &Path) -> Option<Json> {
    let text = std::fs::read_to_string(folder.join(RELEASE));
    Json::parse(&text.or_else(|_| std::fs::read_to_string(folder.join("../Resources").join(RELEASE))).ok()?).ok()
}

fn own_folder() -> Option<PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.to_path_buf())
}

/// This tickr's version. One that isn't from a release has the source's.
pub fn version() -> String {
    let own = own_folder().and_then(|f| Some(release_in(&f)?.get("version").text()?.to_string()));
    own.unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
}

fn versions() -> PathBuf {
    home().join("desktop/versions")
}

/// The program of a newer version than this one that was fetched before.
pub fn newer() -> Option<PathBuf> {
    let own = release_in(&own_folder()?)?.get("version").text()?.to_string();
    let named = |e: std::io::Result<std::fs::DirEntry>| e.ok()?.file_name().into_string().ok();
    let mut all: Vec<String> = std::fs::read_dir(versions()).ok()?.filter_map(named).collect();
    all.retain(|name| {
        let folder = versions().join(name);
        let says = release_in(&folder).and_then(|r| Some(r.get("version").text()? == name));
        is_newer(name, &own) && says == Some(true) && !folder.join(STARTING).exists()
    });
    let best = all.into_iter().max_by_key(|name| read_version(name))?;
    let folder = versions().join(best);
    std::fs::write(folder.join(STARTING), "").ok()?;
    Some(folder.join(PROGRAM))
}

/// The window is open, so this version may be started next time too.
pub fn started_well() {
    // It is only there for a version that was fetched.
    let _ = std::fs::remove_file(versions().join(version()).join(STARTING));
}

/// What is signed: the program, and which version it is, so that an old one can't be passed off as new.
fn signed(version: &str, target: &str, packed: &[u8]) -> Vec<u8> {
    [format!("tickr {version} {target}\n").as_bytes(), packed].concat()
}

fn fetch(url: &str) -> Result<Vec<u8>, String> {
    let got = Request::get(url).within(Duration::from_secs(120)).send().map_err(|e| format!("{e:?}"))?;
    if got.status == 200 { Ok(got.body) } else { Err(format!("GitHub answered {}", got.status)) }
}

/// Takes a program out of an update, once it is sure that who made this one made that one.
fn unpack(version: &str, packed: &[u8], signature: &str, key: &str) -> Result<Vec<u8>, String> {
    let (key, signature) = from_base64(key).zip(from_base64(signature)).ok_or("the update has no signature")?;
    let is_ours = UnparsedPublicKey::new(&ED25519, key).verify(&signed(version, TARGET, packed), &signature).is_ok();
    if !is_ours {
        return Err("the update isn’t signed by tickr".to_string());
    }
    gunzip(packed, MOST).ok_or("the update is broken".to_string())
}

/// Fetches a newer version if there is one, and lays it beside the others. Tells which.
pub fn update() -> Result<Option<String>, String> {
    let own = own_folder().and_then(|f| release_in(&f)).ok_or("this tickr isn’t from a release")?;
    let word = |v: &Json, key: &str| v.get(key).text().unwrap_or("").to_string();
    let updates = word(&own, "updates");
    let page = fetch(&format!("{updates}/latest/download/{}", latest_name(TARGET)))?;
    let news = Json::parse(&String::from_utf8_lossy(&page)).map_err(|_| "the release can’t be read")?;
    let next = word(&news, "version");
    if read_version(&next).is_none() {
        return Err(format!("the release says its version is {next}"));
    }
    let target = versions().join(&next);
    if !is_newer(&next, &word(&own, "version")) || target.exists() {
        return Ok(None);
    }
    let packed = fetch(&format!("{updates}/download/v{next}/{}", file_name(&next, TARGET)))?;
    let program = unpack(&next, &packed, &word(&news, "signature"), &word(&own, "publicKey"))?;
    let failed = |e: std::io::Error| format!("the update couldn’t be written: {e}");
    let partial = versions().join(format!("{next}.partial"));
    let _ = std::fs::remove_dir_all(&partial);
    std::fs::create_dir_all(&partial).map_err(failed)?;
    let mut release = own;
    release.set("version", next.as_str());
    std::fs::write(partial.join(RELEASE), release.to_string()).map_err(failed)?;
    #[cfg(target_os = "macos")]
    make_app(&partial, &next).map_err(failed)?;
    write_program(&partial.join(PROGRAM), &program).map_err(failed)?;
    #[cfg(target_os = "macos")]
    sign(&partial.join("tickr.app")).map_err(failed)?;
    std::fs::rename(&partial, &target).map_err(failed)?;
    Ok(Some(next))
}

/// Lays out an app like the one this runs from, with another version's number and no program yet.
#[cfg(target_os = "macos")]
fn make_app(folder: &Path, version: &str) -> std::io::Result<()> {
    let own = own_folder().and_then(|f| f.parent().map(Path::to_path_buf)).ok_or(std::io::ErrorKind::NotFound)?;
    let contents = folder.join("tickr.app/Contents");
    std::fs::create_dir_all(contents.join("MacOS"))?;
    std::fs::create_dir_all(contents.join("Resources"))?;
    std::fs::copy(own.join("Resources/tickr.icns"), contents.join("Resources/tickr.icns"))?;
    std::fs::copy(folder.join(RELEASE), contents.join("Resources").join(RELEASE))?;
    let list = std::fs::read_to_string(own.join("Info.plist"))?;
    std::fs::write(contents.join("Info.plist"), list.replace(&crate::update::version(), version))
}

/// Macs with Apple's own processors run nothing that isn't signed, if only by whoever put it there.
#[cfg(target_os = "macos")]
fn sign(app: &Path) -> std::io::Result<()> {
    let done = std::process::Command::new("codesign").args(["--force", "--deep", "--sign", "-"]).arg(app).status()?;
    if done.success() { Ok(()) } else { Err(std::io::Error::other("it couldn’t be signed")) }
}

fn write_program(path: &Path, program: &[u8]) -> std::io::Result<()> {
    std::fs::write(path, program)?;
    tickr_base::system::make_program(path)
}

/// Leaves the running version and the one before it.
fn prune() {
    let own = version();
    let Ok(all) = std::fs::read_dir(versions()) else { return };
    let mut older: Vec<PathBuf> = all.filter_map(|e| Some(e.ok()?.path())).collect();
    older.retain(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| is_newer(&own, n)));
    older.sort_by_key(|p| p.file_name().and_then(|n| n.to_str()).and_then(read_version));
    older.pop();
    older.iter().for_each(|path| _ = std::fs::remove_dir_all(path));
}

/// Looks for newer versions as long as the app runs, and tells of one that will start next time.
pub fn keep_looking(tell: impl Fn(String) + Send + 'static) {
    if own_folder().is_none_or(|f| release_in(&f).is_none()) {
        return;
    }
    std::thread::spawn(move || {
        prune();
        std::thread::sleep(FIRST);
        loop {
            // Without a connection there is nothing to say: it looks again later.
            if let Ok(Some(version)) = update() {
                tell(version);
            }
            std::thread::sleep(AGAIN);
        }
    });
}

fn latest_name(target: &str) -> String {
    format!("latest-rust-{target}.json")
}

fn file_name(version: &str, target: &str) -> String {
    format!("tickr-{version}-rust-{target}.gz")
}

/// Makes what a release has: the program with its own description to download, and the update for those who have one.
/// `other` is a program for another system, by that system's name.
pub fn release(
    version: &str,
    updates: &str,
    key_file: &Path,
    out: &Path,
    other: Option<(&str, &Path)>,
) -> Result<(), String> {
    let failed = |e: std::io::Error| e.to_string();
    read_version(version).ok_or("a version is three numbers")?;
    let pem = std::fs::read_to_string(key_file).map_err(failed)?;
    let inside: String = pem.lines().filter(|l| !l.starts_with("-----")).collect();
    let key = from_base64(&inside).ok_or("the key can’t be read")?;
    let key = Ed25519KeyPair::from_pkcs8(&key).map_err(|e| e.to_string())?;
    let own = std::env::current_exe().map_err(failed)?;
    let (target, program) = other.unwrap_or((TARGET, &own));
    let name = if target.starts_with("windows") { "tickr.exe" } else { "tickr" };
    let program = std::fs::read(program).map_err(failed)?;
    let packed = gzip(&program);
    let signature = base64(key.sign(&signed(version, target, &packed)).as_ref());
    let own = object! {
        "version" => version, "updates" => updates, "publicKey" => base64(key.public_key().as_ref()),
    };
    let news = object! { "version" => version, "signature" => signature };
    let folder = out.join("tickr");
    std::fs::create_dir_all(&folder).map_err(failed)?;
    write_program(&folder.join(name), &program).map_err(failed)?;
    std::fs::write(folder.join(RELEASE), own.to_string()).map_err(failed)?;
    std::fs::write(out.join(file_name(version, target)), packed).map_err(failed)?;
    std::fs::write(out.join(latest_name(target)), news.to_string()).map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_three_numbers_in_order() {
        assert!(is_newer("1.10.0", "1.9.9") && !is_newer("1.9.9", "1.9.9") && !is_newer("1.0", "0.1.0"));
        assert!(["", "1.2", "1.2.3.4", "1.2.x", "+1.2.3", "../1.2.3"].iter().all(|v| read_version(v).is_none()));
    }

    #[test]
    fn only_what_is_signed_for_its_version_is_taken() {
        let key = Ed25519KeyPair::generate().expect("a key");
        let (packed, public) = (gzip(b"a program"), base64(key.public_key().as_ref()));
        let signature = base64(key.sign(&signed("1.2.3", TARGET, &packed)).as_ref());
        assert_eq!(unpack("1.2.3", &packed, &signature, &public), Ok(b"a program".to_vec()));
        assert!(unpack("1.2.4", &packed, &signature, &public).is_err());
        assert!(unpack("1.2.3", &gzip(b"another"), &signature, &public).is_err());
        let other = Ed25519KeyPair::generate().expect("a key");
        assert!(unpack("1.2.3", &packed, &signature, &base64(other.public_key().as_ref())).is_err());
    }
}
