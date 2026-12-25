use crate::client::{header, read_chunks, read_headers, read_line};
use crate::deflate::gzip;
use crate::url::{Query, split_port};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tickr_base::{json::Json, object};

const MAX_CONNECTIONS: usize = 1000;
/// How long a connection may sit between requests.
const IDLE: Duration = Duration::from_secs(75);
/// How long a request may take to arrive.
const ARRIVES: Duration = Duration::from_secs(30);
const COMPRESS_FROM: usize = 4096;
const PING_EVERY: Duration = Duration::from_secs(20);
/// How often an event stream with nothing to say looks whether anyone still listens.
const LOOK_EVERY: Duration = Duration::from_secs(1);
/// How much is still read of a body that is too large, so that the refusal reaches whoever sent it.
const DRAINED: usize = 64 * 1024 * 1024;

/// An answer that says no.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HttpError {
    pub status: u16,
    pub message: String,
}

impl HttpError {
    pub fn new(status: u16, message: impl Into<String>) -> HttpError {
        HttpError { status, message: message.into() }
    }
}

/// An event's name and what it says.
pub type Told = (&'static str, Arc<str>);

pub enum Answer {
    Whole {
        status: u16,
        headers: Vec<(&'static str, String)>,
        body: Arc<[u8]>,
    },
    /// Sends events for as long as someone listens and the sender is kept, then drops what was to last until then.
    Events(Receiver<Told>, Box<dyn Send>),
}

impl Answer {
    pub fn json(status: u16, body: &Json) -> Answer {
        Answer::json_text(status, body.to_string())
    }

    /// JSON that is written already.
    pub fn json_text(status: u16, body: String) -> Answer {
        let headers = vec![("Content-Type", "application/json".to_string()), ("Cache-Control", "no-store".to_string())];
        Answer::Whole { status, headers, body: body.into_bytes().into() }
    }

    pub fn ok(body: &Json) -> Answer {
        Answer::json(200, body)
    }

    pub fn empty(status: u16) -> Answer {
        Answer::Whole { status, headers: Vec::new(), body: Arc::new([]) }
    }

    pub fn text(status: u16, text: &str) -> Answer {
        let headers = vec![("Content-Type", "text/plain".to_string())];
        Answer::Whole { status, headers, body: text.as_bytes().into() }
    }

    pub fn error(e: &HttpError) -> Answer {
        Answer::json(e.status, &object! { "error" => e.message.as_str() })
    }
}

enum Body {
    Read,
    Sized(usize),
    Chunked,
}

/// A request, its body still to be read.
pub struct Asked<'a> {
    pub method: String,
    pub path: String,
    pub query: Query,
    pub headers: Vec<(String, String)>,
    pub from: SocketAddr,
    body: Body,
    connection: &'a mut BufReader<TcpStream>,
}

impl Asked<'_> {
    pub fn header(&self, name: &str) -> Option<&str> {
        header(&self.headers, name)
    }

    /// Reads the body, which may be `limit` bytes long.
    pub fn body(&mut self, limit: usize) -> Result<Vec<u8>, HttpError> {
        let too_large = || HttpError::new(413, "Request body too large");
        let broken = |_: io::Error| HttpError::new(400, "Bad request");
        let mut out = Vec::new();
        match self.body {
            Body::Read => {}
            Body::Sized(size) if size > limit => {
                if size <= DRAINED {
                    io::copy(&mut self.connection.take(size as u64), &mut io::sink()).map_err(broken)?;
                    self.body = Body::Read;
                }
                return Err(too_large());
            }
            Body::Sized(size) => {
                out.resize(size, 0);
                self.connection.read_exact(&mut out).map_err(broken)?;
            }
            Body::Chunked => {
                out = read_chunks(self.connection, DRAINED, Instant::now() + ARRIVES).map_err(broken)?;
            }
        }
        self.body = Body::Read;
        if out.len() > limit { Err(too_large()) } else { Ok(out) }
    }

    pub fn json(&mut self, limit: usize) -> Result<Json, HttpError> {
        let body = self.body(limit)?;
        let read = String::from_utf8(body).ok().and_then(|text| Json::parse(&text).ok());
        read.ok_or_else(|| HttpError::new(400, "Invalid JSON"))
    }

    pub fn presence(&self) -> Presence {
        Presence(Mutex::new(self.connection.get_ref().try_clone().ok()))
    }

    /// Whether it comes from this machine or its network rather than from a web page elsewhere. Any page can send a form
    /// or a plain-text fetch here without asking, and a site whose domain is pointed at this machine can read the
    /// answers. Browsers name that page in Origin and that domain in Host.
    pub fn is_trusted(&self) -> bool {
        let host = self.header("host").unwrap_or("");
        let is_own = |origin: &str| {
            let rest = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://"));
            rest.is_some_and(|rest| rest.eq_ignore_ascii_case(host))
        };
        split_port(host).is_some_and(|(name, _)| is_private(name)) && self.header("origin").is_none_or(is_own)
    }
}

/// Tells whether whoever asked still waits for the answer.
pub struct Presence(Mutex<Option<TcpStream>>);

impl Presence {
    pub fn is_gone(&self) -> bool {
        let socket = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        socket.as_ref().is_some_and(|socket| has_left(socket).unwrap_or(true))
    }
}

/// Whether only this machine or its own network uses the name.
fn is_private(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let is_named = !host.contains('.') || host.ends_with(".localhost") || host.ends_with(".ts.net");
    !host.is_empty() && (is_named || host.parse::<IpAddr>().is_ok())
}

pub type Handler = dyn Fn(&mut Asked) -> Answer + Send + Sync;

/// Answers every connection on a thread of its own, for as long as the program runs.
pub fn serve(listener: &TcpListener, handler: &Arc<Handler>) {
    let open = Arc::new(AtomicUsize::new(0));
    for socket in listener.incoming() {
        let Ok(socket) = socket else {
            // Out of file handles, most likely, which passes once connections close.
            std::thread::sleep(Duration::from_millis(50));
            continue;
        };
        if open.load(Ordering::Relaxed) >= MAX_CONNECTIONS {
            continue;
        }
        let place = Place::take(&open);
        let handler = handler.clone();
        // One that can't be started is dropped, and its connection with it.
        let _ = std::thread::Builder::new().name("request".into()).spawn(move || {
            let _place = place;
            // An error here means the other side went away.
            let _ = attend(socket, &*handler);
        });
    }
}

/// One of the connections counted, until it is dropped.
struct Place(Arc<AtomicUsize>);

impl Place {
    fn take(open: &Arc<AtomicUsize>) -> Place {
        open.fetch_add(1, Ordering::Relaxed);
        Place(open.clone())
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

fn attend(socket: TcpStream, handler: &Handler) -> io::Result<()> {
    socket.set_nodelay(true)?;
    socket.set_write_timeout(Some(ARRIVES))?;
    let from = socket.peer_addr()?;
    let mut connection = BufReader::new(socket);
    loop {
        connection.get_ref().set_read_timeout(Some(IDLE))?;
        if connection.fill_buf()?.is_empty() {
            return Ok(());
        }
        connection.get_ref().set_read_timeout(Some(ARRIVES))?;
        let Some(mut asked) = read_request(&mut connection, from)? else {
            return Reply { keep: false, packs: false, head_only: false }.send(
                connection.get_mut(),
                400,
                Vec::new(),
                b"Bad request",
            );
        };
        let closes = asked.header("connection").is_some_and(|c| c.eq_ignore_ascii_case("close"));
        let packs = asked.header("accept-encoding").is_some_and(|e| e.to_ascii_lowercase().contains("gzip"));
        let head_only = asked.method == "HEAD";
        // A request that goes wrong mustn't take the connection's thread with it unanswered.
        let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| handler(&mut asked)));
        // A body nobody read would be taken for the next request.
        let keep = !closes && matches!(asked.body, Body::Read);
        let socket = connection.get_mut();
        match answer.unwrap_or_else(|_| Answer::text(500, "Something went wrong")) {
            Answer::Events(events, _until) => return stream_events(socket, &events),
            Answer::Whole { status, headers, body } => {
                Reply { keep, packs, head_only }.send(socket, status, headers, &body)?;
            }
        }
        if !keep {
            return socket.shutdown(Shutdown::Write);
        }
    }
}

/// None for something that isn't a request.
fn read_request(connection: &mut BufReader<TcpStream>, from: SocketAddr) -> io::Result<Option<Asked<'_>>> {
    let line = read_line(connection)?;
    let headers = match read_headers(connection) {
        Ok(headers) => headers,
        Err(e) if e.kind() == io::ErrorKind::InvalidData => return Ok(None),
        Err(e) => return Err(e),
    };
    let parts: Vec<&str> = line.split(' ').collect();
    let [method, target, "HTTP/1.1" | "HTTP/1.0"] = parts[..] else {
        return Ok(None);
    };
    if !target.starts_with('/') {
        return Ok(None);
    }
    let body = match (header(&headers, "transfer-encoding"), header(&headers, "content-length")) {
        (None, None) => Body::Read,
        (None, Some(length)) => match length.parse() {
            Ok(0) => Body::Read,
            Ok(length) => Body::Sized(length),
            Err(_) => return Ok(None),
        },
        (Some(t), None) if t.eq_ignore_ascii_case("chunked") => Body::Chunked,
        // Said in two ways, where a body ends can be read in two ways.
        (Some(_), _) => return Ok(None),
    };
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let (method, path, query) = (method.to_string(), path.to_string(), Query::parse(query));
    Ok(Some(Asked { method, path, query, headers, from, body, connection }))
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        422 => "Unprocessable Entity",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "Answer",
    }
}

/// How an answer is to be sent.
struct Reply {
    keep: bool,
    packs: bool,
    head_only: bool,
}

impl Reply {
    fn send(
        &self,
        socket: &mut TcpStream,
        status: u16,
        mut headers: Vec<(&'static str, String)>,
        body: &[u8],
    ) -> io::Result<()> {
        let is_json = headers.iter().any(|(k, v)| *k == "Content-Type" && v == "application/json");
        let packed = (is_json && self.packs && body.len() >= COMPRESS_FROM).then(|| gzip(body));
        if is_json {
            headers.push(("Vary", "Accept-Encoding".to_string()));
        }
        if packed.is_some() {
            headers.push(("Content-Encoding", "gzip".to_string()));
        }
        let body = packed.as_deref().unwrap_or(body);
        if status != 204 {
            headers.push(("Content-Length", body.len().to_string()));
        }
        headers.push(("Connection", if self.keep { "keep-alive" } else { "close" }.to_string()));
        let mut out = format!("HTTP/1.1 {status} {}\r\n", reason(status));
        headers.iter().for_each(|(name, value)| out.push_str(&format!("{name}: {value}\r\n")));
        out.push_str("\r\n");
        let body = if self.head_only { &[] } else { body };
        socket.write_all(&[out.as_bytes(), body].concat())
    }
}

fn stream_events(socket: &mut TcpStream, events: &Receiver<Told>) -> io::Result<()> {
    socket.write_all(
        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\
          X-Accel-Buffering: no\r\n\r\n: connected\n\n",
    )?;
    let mut pinged = Instant::now();
    loop {
        let mut out = match events.recv_timeout(LOOK_EVERY) {
            Ok((name, data)) => format!("event: {name}\ndata: {data}\n\n"),
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
            Err(RecvTimeoutError::Timeout) if has_left(socket)? => return Ok(()),
            Err(RecvTimeoutError::Timeout) => String::new(),
        };
        // What has piled up goes out together.
        while let Ok((name, data)) = events.try_recv() {
            out.push_str(&format!("event: {name}\ndata: {data}\n\n"));
        }
        if pinged.elapsed() >= PING_EVERY {
            pinged = Instant::now();
            out.push_str(": ping\n\n");
        }
        socket.write_all(out.as_bytes())?;
    }
}

fn has_left(socket: &TcpStream) -> io::Result<bool> {
    socket.set_nonblocking(true)?;
    let left = matches!(socket.peek(&mut [0]), Ok(0));
    socket.set_nonblocking(false)?;
    Ok(left)
}
