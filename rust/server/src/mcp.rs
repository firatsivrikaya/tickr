//! The Model Context Protocol, <https://modelcontextprotocol.io/specification/2026-07-28>. Its messages, one a line, go
//! over a socket in the file system that only this person's own programs can open. Unlike an address on the network, no
//! web page, other machine or proxy in front of tickr can reach it. `tickr-server mcp` joins a client to it.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tickr_base::date::{MINUTE, Time};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::time::{apart, now};
use tickr_feed::{Unwanted, lock};

const NEWEST: &str = "2026-07-28";
/// Versions up to these open with `initialize`. Later ones name their version with every request.
const OLDER: [&str; 2] = ["2025-11-25", "2025-06-18"];
const META: &str = "io.modelcontextprotocol/";
const PARSE_ERROR: i32 = -32700;
const INVALID_REQUEST: i32 = -32600;
const METHOD_NOT_FOUND: i32 = -32601;
const INVALID_PARAMS: i32 = -32602;
const UNSUPPORTED_VERSION: i32 = -32022;
const LONGEST_LINE: u64 = 1_000_000;
const MOST_CLIENTS: usize = 16;
const CALLS_A_MINUTE: usize = 60;
const LIST_KEPT: Time = 60 * MINUTE;

/// What a tool says to whoever called it wrongly.
pub type ToolResult = Result<Json, String>;
type Run = Box<dyn Fn(&Json, &Unwanted) -> ToolResult + Send + Sync>;

pub struct Tool {
    pub name: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub input: Json,
    pub run: Run,
}

impl Tool {
    fn json(&self) -> Json {
        object! {
            "name" => self.name, "title" => self.title, "description" => self.description,
            "inputSchema" => self.input.clone(),
            "annotations" => object! { "readOnlyHint" => true, "openWorldHint" => false },
        }
    }
}

struct Refusal {
    code: i32,
    message: String,
    data: Option<Json>,
}

fn refuse<T>(code: i32, message: impl Into<String>) -> Result<T, Refusal> {
    Err(Refusal { code, message: message.into(), data: None })
}

#[derive(Default)]
pub struct Session {
    is_initialized: AtomicBool,
    /// Requests being answered, by their ids as written.
    running: Mutex<HashMap<String, Unwanted>>,
}

pub struct Mcp {
    tools: Vec<Tool>,
    info: Json,
    instructions: &'static str,
    calls: Mutex<Vec<Time>>,
}

fn versions() -> Vec<&'static str> {
    [&[NEWEST][..], &OLDER].concat()
}

fn text_result(text: String, is_error: bool) -> Json {
    object! { "content" => vec![object! { "type" => "text", "text" => text }], "isError" => is_error }
}

impl Mcp {
    pub fn new(version: &str, instructions: &'static str, tools: Vec<Tool>) -> Mcp {
        let info = object! { "name" => "tickr", "title" => "tickr", "version" => version };
        Mcp { tools, info, instructions, calls: Mutex::default() }
    }

    /// The answer to a line, or None for one that wants none.
    pub fn receive(&self, session: &Session, line: &str) -> Option<Json> {
        let failure = |id: Option<&Json>, r: Refusal| {
            let mut error = object! { "code" => f64::from(r.code), "message" => r.message };
            if let Some(data) = r.data {
                error.set("data", data);
            }
            let mut out = object! { "jsonrpc" => "2.0" };
            if let Some(id) = id {
                out.set("id", id.clone());
            }
            out.set("error", error);
            out
        };
        let Ok(message) = Json::parse(line) else {
            let refusal = Refusal { code: PARSE_ERROR, message: "Invalid JSON".to_string(), data: None };
            return Some(failure(None, refusal));
        };
        let id = message.has("id").then(|| message.get("id"));
        let is_id = |id: &Json| id.text().is_some() || id.number().is_some_and(|n| n.fract() == 0.0);
        let is_sound = message.get("jsonrpc").text() == Some("2.0") && id.is_none_or(is_id);
        let Some(method) = message.get("method").text().filter(|_| is_sound) else {
            let said = "Expected one JSON-RPC 2.0 request or notification".to_string();
            return Some(failure(None, Refusal { code: INVALID_REQUEST, message: said, data: None }));
        };
        let params = message.get("params");
        let Some(id) = id else {
            if method == "notifications/cancelled"
                && let Some(running) = lock(&session.running).get(&params.get("requestId").to_string())
            {
                running.give_up();
            }
            return None;
        };
        let unwanted = Unwanted::default();
        lock(&session.running).insert(id.to_string(), unwanted.clone());
        let answer = self.answer(session, method, params, &unwanted);
        lock(&session.running).remove(&id.to_string());
        if unwanted.is_given_up() {
            return None;
        }
        Some(match answer {
            Ok(result) => object! { "jsonrpc" => "2.0", "id" => id.clone(), "result" => result },
            Err(refusal) => failure(Some(id), refusal),
        })
    }

    fn answer(&self, session: &Session, method: &str, params: &Json, unwanted: &Unwanted) -> Result<Json, Refusal> {
        if method == "initialize" {
            session.is_initialized.store(true, Ordering::Relaxed);
            let asked = params.get("protocolVersion").text().and_then(|v| OLDER.into_iter().find(|own| *own == v));
            return Ok(object! {
                "protocolVersion" => asked.unwrap_or(OLDER[0]),
                "capabilities" => object! { "tools" => object! {} },
                "serverInfo" => self.info.clone(),
                "instructions" => self.instructions,
            });
        }
        let is_newest = self.is_newest(session, params)?;
        let result = self.dispatch(method, params, unwanted, is_newest)?;
        if !is_newest {
            return Ok(result);
        }
        let mut out = object! { "resultType" => "complete" };
        result.entries().iter().for_each(|(k, v)| out.set(k, v.clone()));
        out.set("_meta", Json::Object(vec![(format!("{META}serverInfo"), self.info.clone())]));
        Ok(out)
    }

    fn is_newest(&self, session: &Session, params: &Json) -> Result<bool, Refusal> {
        let meta = params.get("_meta");
        let key = format!("{META}protocolVersion");
        if !meta.has(&key) && session.is_initialized.load(Ordering::Relaxed) {
            return Ok(false);
        }
        let Some(version) = meta.get(&key).text() else {
            let known = versions().join(", ");
            return refuse(INVALID_PARAMS, format!("_meta needs {key}. This server supports {known}."));
        };
        if version != NEWEST {
            let data = object! { "supported" => versions(), "requested" => version };
            let message = "Unsupported protocol version".to_string();
            return Err(Refusal { code: UNSUPPORTED_VERSION, message, data: Some(data) });
        }
        if !matches!(meta.get(&format!("{META}clientCapabilities")), Json::Object(_)) {
            return refuse(INVALID_PARAMS, format!("_meta needs {META}clientCapabilities."));
        }
        Ok(true)
    }

    fn dispatch(&self, method: &str, params: &Json, unwanted: &Unwanted, is_newest: bool) -> Result<Json, Refusal> {
        let keep = |mut result: Json| {
            if is_newest {
                result.set("ttlMs", LIST_KEPT);
                result.set("cacheScope", "private");
            }
            result
        };
        match method {
            "server/discover" if is_newest => Ok(keep(object! {
                "supportedVersions" => versions(), "capabilities" => object! { "tools" => object! {} },
                "instructions" => self.instructions,
            })),
            "ping" if !is_newest => Ok(object! {}),
            "tools/list" => Ok(keep(object! { "tools" => self.tools.iter().map(Tool::json).collect::<Vec<Json>>() })),
            "tools/call" => self.call(params, unwanted),
            _ => refuse(METHOD_NOT_FOUND, format!("Method not found: {method}")),
        }
    }

    fn call(&self, params: &Json, unwanted: &Unwanted) -> Result<Json, Refusal> {
        let name = params.get("name");
        let Some(tool) = self.tools.iter().find(|t| Some(t.name) == name.text()) else {
            let name = name.text().map_or_else(|| name.to_string(), str::to_string);
            return refuse(INVALID_PARAMS, format!("Unknown tool: {name}"));
        };
        let none = object! {};
        let args = match params.get("arguments") {
            Json::Null => &none,
            args @ Json::Object(_) => args,
            _ => return refuse(INVALID_PARAMS, "arguments must be an object"),
        };
        let unknown = args.entries().iter().find(|(key, _)| !tool.input.get("properties").has(key));
        let answer = self.count_call().and_then(|()| match unknown {
            Some((key, _)) => Err(format!("Unknown argument: {key}")),
            None => (tool.run)(args, unwanted),
        });
        Ok(match answer {
            Ok(result) => text_result(result.to_string(), false),
            Err(message) => text_result(message, true),
        })
    }

    fn count_call(&self) -> Result<(), String> {
        let now = now();
        let mut calls = lock(&self.calls);
        calls.retain(|t| *t > now - MINUTE);
        if calls.len() >= CALLS_A_MINUTE {
            return Err(format!("tickr answers {CALLS_A_MINUTE} tool calls a minute. Wait a moment and ask again."));
        }
        calls.push(now);
        Ok(())
    }
}

pub fn socket_path(data: &Path) -> PathBuf {
    data.join("mcp.sock")
}

/// Answers a client, each request on a thread of its own, until it leaves.
fn attend(mcp: &Arc<Mcp>, socket: UnixStream) -> std::io::Result<()> {
    let session = Arc::new(Session::default());
    let to = Arc::new(Mutex::new(socket.try_clone()?));
    let mut from = BufReader::new(socket);
    let busy = Arc::new(());
    let mut line = String::new();
    while from.by_ref().take(LONGEST_LINE).read_line(&mut line)? > 0 {
        if !line.ends_with('\n') && line.len() as u64 >= LONGEST_LINE {
            return from.get_ref().shutdown(Shutdown::Both);
        }
        let own = std::mem::take(&mut line);
        if own.trim().is_empty() {
            continue;
        }
        let (mcp, session, to, busy) = (mcp.clone(), session.clone(), to.clone(), busy.clone());
        apart(move || {
            let _busy = busy;
            if let Some(answer) = mcp.receive(&session, own.trim()) {
                // It may have left meanwhile.
                let _ = lock(&to).write_all(format!("{answer}\n").as_bytes());
            }
        });
    }
    // It has said all it wants to. What it still waits for is sent before the end.
    while Arc::strong_count(&busy) > 1 {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    from.get_ref().shutdown(Shutdown::Both)
}

/// Lets clients connect for as long as the program runs.
pub fn listen(mcp: Arc<Mcp>, path: &Path) {
    if UnixStream::connect(path).is_ok() {
        eprintln!("Another tickr already answers AI clients on {}", path.display());
        return;
    }
    let _ = std::fs::remove_file(path);
    // Made under another name first, so that it is never there for others to open.
    let beside = path.with_extension("new");
    let _ = std::fs::remove_file(&beside);
    let opened = UnixListener::bind(&beside).and_then(|listener| {
        std::fs::set_permissions(&beside, std::fs::Permissions::from_mode(0o600))?;
        std::fs::rename(&beside, path)?;
        Ok(listener)
    });
    let listener = match opened {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("AI clients can't connect: {e}");
            return;
        }
    };
    let count = Arc::new(AtomicUsize::new(0));
    apart(move || {
        for socket in listener.incoming().flatten() {
            if count.load(Ordering::Relaxed) >= MOST_CLIENTS {
                continue;
            }
            count.fetch_add(1, Ordering::Relaxed);
            let (mcp, count) = (mcp.clone(), count.clone());
            apart(move || {
                let _ = attend(&mcp, socket);
                count.fetch_sub(1, Ordering::Relaxed);
            });
        }
    });
}

/// Joins this program's input and output to a running tickr.
pub fn join(path: &Path) -> std::io::Result<()> {
    let socket = UnixStream::connect(path)?;
    let mut to = socket.try_clone()?;
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin(), &mut to);
        let _ = to.shutdown(Shutdown::Write);
    });
    let (mut from, mut out) = (socket, std::io::stdout());
    let mut some = [0; 65_536];
    loop {
        let n = from.read(&mut some)?;
        if n == 0 {
            return Ok(());
        }
        out.write_all(&some[..n])?;
        out.flush()?;
    }
}
