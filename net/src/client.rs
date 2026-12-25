use crate::deflate::gunzip;
use crate::stream::{Stream, route};
use crate::url::Url;
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tickr_base::json::Json;

const MAX_HEADERS: usize = 200;
const MAX_LINE: u64 = 64 * 1024;
const MAX_BODY: usize = 256 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
/// How long a connection is kept for the next request to the same place.
const IDLE: Duration = Duration::from_secs(30);
const MAX_IDLE: usize = 8;

/// Why there is no answer at all. An answer that says no is a `Response` like any other.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Failed {
    BadAddress,
    TimedOut,
    Network(String),
    /// It answered with something that isn't HTTP, or stopped half way.
    Broken,
}

impl std::fmt::Display for Failed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Failed::BadAddress => "the address is not one",
            Failed::TimedOut => "the request timed out",
            Failed::Network(why) => why,
            Failed::Broken => "the answer was cut short",
        })
    }
}

impl std::error::Error for Failed {}

impl From<io::Error> for Failed {
    fn from(e: io::Error) -> Failed {
        match e.kind() {
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => Failed::TimedOut,
            io::ErrorKind::UnexpectedEof | io::ErrorKind::InvalidData => Failed::Broken,
            _ => Failed::Network(e.to_string()),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Request {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub wait: Duration,
}

#[derive(Clone, Debug)]
pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    pub fn header(&self, name: &str) -> Option<&str> {
        header(&self.headers, name)
    }

    pub fn is_ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    pub fn json(&self) -> Option<Json> {
        Json::parse(std::str::from_utf8(&self.body).ok()?).ok()
    }
}

pub fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

type Connection = BufReader<Stream>;

/// Connections nobody is using, by where they lead, and since when.
type Idle = HashMap<String, Vec<(Instant, Connection)>>;

static KEPT: LazyLock<Mutex<Idle>> = LazyLock::new(Mutex::default);

fn kept(origin: &str) -> Option<Connection> {
    let mut all = KEPT.lock().ok()?;
    let waiting = all.get_mut(origin)?;
    waiting.retain(|(since, c)| since.elapsed() < IDLE && is_quiet(c.get_ref().socket()));
    waiting.pop().map(|(_, c)| c)
}

/// Whether nothing has come over a connection nobody is using. Anything there would be its end, or out of turn.
fn is_quiet(socket: &TcpStream) -> bool {
    let nothing = |e: io::Error| e.kind() == io::ErrorKind::WouldBlock;
    let is_quiet = socket.set_nonblocking(true).is_ok() && socket.peek(&mut [0]).is_err_and(nothing);
    is_quiet && socket.set_nonblocking(false).is_ok()
}

fn keep(origin: String, connection: Connection) {
    if let Ok(mut all) = KEPT.lock() {
        let waiting = all.entry(origin).or_default();
        if waiting.len() < MAX_IDLE {
            waiting.push((Instant::now(), connection));
        }
    }
}

impl Request {
    pub fn get(url: impl Into<String>) -> Request {
        let (headers, body) = (Vec::new(), Vec::new());
        Request { method: "GET", url: url.into(), headers, body, wait: Duration::from_secs(20) }
    }

    pub fn post(url: impl Into<String>, body: impl Into<Vec<u8>>) -> Request {
        Request { method: "POST", body: body.into(), ..Request::get(url) }
    }

    pub fn with(mut self, name: &str, value: impl Into<String>) -> Request {
        self.headers.push((name.to_string(), value.into()));
        self
    }

    pub fn within(self, wait: Duration) -> Request {
        Request { wait, ..self }
    }

    /// Asks, following redirects.
    pub fn send(&self) -> Result<Response, Failed> {
        let mut url = route(Url::parse(&self.url).ok_or(Failed::BadAddress)?);
        let mut method = self.method;
        for _ in 0..=MAX_REDIRECTS {
            let response = self.send_to(&url, method)?;
            let moved = matches!(response.status, 301 | 302 | 303 | 307 | 308);
            let Some(location) = response.header("location").filter(|_| moved) else {
                return Ok(response);
            };
            let next = url.join(location).ok_or(Failed::Broken)?;
            // Never on to a place without a lock.
            if url.secure && !next.secure {
                return Err(Failed::Broken);
            }
            // A secret in a header was meant for the first place only.
            if next.origin() != url.origin() && self.headers.iter().any(|(k, _)| is_secret(k)) {
                return Ok(response);
            }
            if !matches!(response.status, 307 | 308) && method != "HEAD" {
                method = "GET";
            }
            url = next;
        }
        Err(Failed::Broken)
    }

    fn send_to(&self, url: &Url, method: &'static str) -> Result<Response, Failed> {
        let origin = url.origin();
        if let Some(mut connection) = kept(&origin) {
            connection.get_ref().socket().set_read_timeout(Some(self.wait))?;
            match self.exchange(&mut connection, url, method) {
                Ok((response, reusable)) => {
                    if reusable {
                        keep(origin, connection);
                    }
                    return Ok(response);
                }
                // One that sat idle may have been closed meanwhile. Only a request that changes nothing is sent again.
                Err(e) if method != "GET" || e == Failed::TimedOut => return Err(e),
                Err(_) => {}
            }
        }
        let mut connection = BufReader::new(Stream::connect(url, self.wait)?);
        let (response, reusable) = self.exchange(&mut connection, url, method)?;
        if reusable {
            keep(origin, connection);
        }
        Ok(response)
    }

    fn exchange(&self, connection: &mut Connection, url: &Url, method: &str) -> Result<(Response, bool), Failed> {
        let mut head = format!("{method} {} HTTP/1.1\r\nHost: {}\r\n", url.path, url.authority());
        for (name, value) in &self.headers {
            if value.contains(['\r', '\n']) || name.contains(['\r', '\n', ':']) {
                return Err(Failed::BadAddress);
            }
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        for (name, value) in [("User-Agent", "tickr"), ("Accept", "*/*"), ("Accept-Encoding", "gzip")] {
            if header(&self.headers, name).is_none() {
                head.push_str(&format!("{name}: {value}\r\n"));
            }
        }
        let body = if method == "GET" { &[][..] } else { &self.body[..] };
        if method != "GET" {
            head.push_str(&format!("Content-Length: {}\r\n", body.len()));
        }
        head.push_str("\r\n");
        let until = Instant::now() + self.wait;
        let stream = connection.get_mut();
        stream.write_all(&[head.as_bytes(), body].concat())?;
        stream.flush()?;
        read_response(connection, method, until)
    }
}

fn is_secret(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name == "authorization" || name == "cookie" || name.contains("key") || name.contains("secret")
}

/// A line without its end.
pub(crate) fn read_line(from: &mut impl BufRead) -> io::Result<String> {
    let mut line = Vec::new();
    from.take(MAX_LINE).read_until(b'\n', &mut line)?;
    if line.pop() != Some(b'\n') {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    String::from_utf8(line).map_err(|_| io::ErrorKind::InvalidData.into())
}

pub(crate) fn read_headers(from: &mut impl BufRead) -> io::Result<Vec<(String, String)>> {
    let mut out = Vec::new();
    loop {
        let line = read_line(from)?;
        if line.is_empty() {
            return Ok(out);
        }
        let (name, value) = line.split_once(':').ok_or(io::ErrorKind::InvalidData)?;
        if out.len() == MAX_HEADERS || name.is_empty() || name.ends_with([' ', '\t']) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        out.push((name.to_string(), value.trim().to_string()));
    }
}

/// Reads a body sent in pieces, up to `most` bytes.
pub(crate) fn read_chunks(from: &mut impl BufRead, most: usize, until: Instant) -> io::Result<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let line = read_line(from)?;
        let size = line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size, 16).map_err(|_| io::ErrorKind::InvalidData)?;
        if size == 0 {
            read_headers(from)?;
            return Ok(out);
        }
        if size > most - out.len() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if Instant::now() > until {
            return Err(io::ErrorKind::TimedOut.into());
        }
        from.take(size as u64).read_to_end(&mut out)?;
        if !read_line(from)?.is_empty() {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
}

fn read_response(from: &mut Connection, method: &str, until: Instant) -> Result<(Response, bool), Failed> {
    let (status, headers) = loop {
        let line = read_line(from)?;
        let mut parts = line.splitn(3, ' ');
        if !parts.next().is_some_and(|version| version.starts_with("HTTP/1.")) {
            return Err(Failed::Broken);
        }
        let status: u16 = parts.next().and_then(|s| s.parse().ok()).ok_or(Failed::Broken)?;
        let headers = read_headers(from)?;
        // Below 200 is only a note that the real answer is on its way.
        if status >= 200 {
            break (status, headers);
        }
    };
    let says = |name: &str, what: &str| header(&headers, name).is_some_and(|v| v.eq_ignore_ascii_case(what));
    let length = header(&headers, "content-length").and_then(|l| l.parse::<usize>().ok());
    let mut reusable = !says("connection", "close");
    let mut body = Vec::new();
    if method == "HEAD" || matches!(status, 204 | 304) {
        // These have no body, whatever their headers say.
    } else if says("transfer-encoding", "chunked") {
        body = read_chunks(from, MAX_BODY, until)?;
    } else if let Some(length) = length {
        if length > MAX_BODY {
            return Err(Failed::Broken);
        }
        from.take(length as u64).read_to_end(&mut body)?;
        if body.len() < length {
            return Err(Failed::Broken);
        }
    } else {
        reusable = false;
        from.take(MAX_BODY as u64).read_to_end(&mut body)?;
    }
    if says("content-encoding", "gzip") && !body.is_empty() {
        body = gunzip(&body, MAX_BODY).ok_or(Failed::Broken)?;
    }
    Ok((Response { status, headers, body }, reusable))
}
