use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, LazyLock, Mutex};
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::system::make_private;
use tickr_feed::lock;
use tickr_feed::time::{apart, now};

#[derive(Clone, Debug, Default)]
pub struct Failures {
    pub count: usize,
    /// The file, when, and why.
    pub last: Option<(PathBuf, Time, String)>,
}

#[derive(Default)]
struct Queue {
    waiting: HashMap<PathBuf, (String, bool)>,
    is_writing: bool,
    failures: Failures,
}

/// What is to be written, by file. A newer version of a file takes the place of one still waiting.
static QUEUE: LazyLock<(Mutex<Queue>, Condvar)> = LazyLock::new(Default::default);
/// Held while a file is written, so that two versions don't cross.
static WRITING: Mutex<()> = Mutex::new(());

pub fn failures() -> Failures {
    lock(&QUEUE.0).failures.clone()
}

/// Waits until everything is on the disk.
pub fn flush() {
    let mut queue = lock(&QUEUE.0);
    while queue.is_writing || !queue.waiting.is_empty() {
        queue = QUEUE.1.wait(queue).unwrap_or_else(std::sync::PoisonError::into_inner);
    }
}

fn write_waiting() {
    loop {
        // Taken before the version to write, so that `save` can't put a newer one in place meanwhile.
        let _writing = lock(&WRITING);
        let mut queue = lock(&QUEUE.0);
        let Some(path) = queue.waiting.keys().next().cloned() else {
            queue.is_writing = false;
            QUEUE.1.notify_all();
            return;
        };
        let Some((text, is_secret)) = queue.waiting.remove(&path) else {
            continue;
        };
        drop(queue);
        if let Err(e) = replace(&path, &text, is_secret) {
            eprintln!("[data] could not write {}: {e}", path.display());
            note_failure(&path, &e);
        }
    }
}

fn note_failure(path: &Path, e: &io::Error) {
    let failures = &mut lock(&QUEUE.0).failures;
    failures.count += 1;
    failures.last = Some((path.to_path_buf(), now(), e.to_string()));
}

/// Writes beside the file and puts it in place whole, so that a crash leaves the old one or the new one.
pub fn replace(path: &Path, text: &str, is_secret: bool) -> io::Result<()> {
    let folder = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(folder)?;
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".{}.tmp", std::process::id()));
    let beside = PathBuf::from(name);
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, if is_secret { 0o600 } else { 0o644 });
    #[cfg(not(unix))]
    let _ = is_secret;
    let mut file = options.open(&beside)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    fs::rename(&beside, path)?;
    // Makes the renaming itself last. Without it the file is only less sure to survive a power cut.
    let _ = File::open(folder).and_then(|folder| folder.sync_all());
    Ok(())
}

/// A file of the server's own state.
#[derive(Clone, Debug)]
pub struct JsonFile {
    path: PathBuf,
    is_secret: bool,
}

impl JsonFile {
    pub fn new(folder: &Path, name: &str) -> JsonFile {
        JsonFile { path: folder.join(name), is_secret: false }
    }

    /// Readable by its owner only.
    pub fn secret(folder: &Path, name: &str) -> JsonFile {
        let path = folder.join(name);
        if path.exists() {
            let _ = make_private(&path);
        }
        JsonFile { path, is_secret: true }
    }

    /// None when there is no such file. One that can't be read is moved aside, so that nothing writes over it.
    pub fn read(&self) -> Option<Json> {
        let shown = self.path.display();
        let why = match fs::read_to_string(&self.path) {
            Ok(text) => match Json::parse(&text) {
                Ok(json) => return Some(json),
                Err(e) => e.to_string(),
            },
            Err(e) if e.kind() == io::ErrorKind::NotFound => return None,
            Err(e) => e.to_string(),
        };
        let aside = format!("{shown}.corrupt-{}", now());
        match fs::rename(&self.path, &aside) {
            Ok(()) => eprintln!("[data] {shown} is unreadable ({why}); moved it to {aside}"),
            Err(_) => eprintln!("[data] {shown} is unreadable and couldn't be moved aside"),
        }
        None
    }

    /// Keeps the file as it is under another name, and says where.
    pub fn keep_copy(&self, reason: &str) -> String {
        let copy = format!("{}.{reason}-{}", self.path.display(), now());
        match fs::copy(&self.path, &copy) {
            Ok(_) => format!("the file as it was is at {copy}"),
            Err(_) => "and it couldn't be copied aside".to_string(),
        }
    }

    /// Writes it before long, without waiting.
    pub fn write(&self, value: &Json) {
        let mut queue = lock(&QUEUE.0);
        queue.waiting.insert(self.path.clone(), (value.to_string(), self.is_secret));
        if !std::mem::replace(&mut queue.is_writing, true) {
            apart(write_waiting);
        }
    }

    /// Writes it now, for what mustn't be said to be kept before it is.
    pub fn save(&self, value: &Json) -> io::Result<()> {
        let _writing = lock(&WRITING);
        lock(&QUEUE.0).waiting.remove(&self.path);
        replace(&self.path, &value.to_string(), self.is_secret).inspect_err(|e| note_failure(&self.path, e))
    }
}

/// A table of numbers by name, as several files hold.
pub fn numbers(saved: Option<Json>) -> HashMap<String, f64> {
    let saved = saved.unwrap_or_default();
    saved.entries().iter().filter_map(|(k, v)| Some((k.clone(), v.number()?))).collect()
}
