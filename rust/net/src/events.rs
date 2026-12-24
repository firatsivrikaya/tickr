//! A stream of events from a server, as browsers know them (`text/event-stream`).

use crate::client::{Failed, header, read_headers, read_line};
use crate::stream::{Stream, route};
use crate::url::Url;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::time::Duration;

const CONNECT: Duration = Duration::from_secs(10);
/// tickr's server says something at least this often, so a longer silence is a dead connection.
const QUIET: Duration = Duration::from_secs(60);

pub struct Events {
    from: BufReader<Stream>,
    is_chunked: bool,
    /// What is left of the piece being read.
    left: usize,
    line: Vec<u8>,
}

/// Ends a stream of events from another thread.
pub struct Closer(TcpStream);

impl Closer {
    pub fn close(&self) {
        // It may have ended by itself.
        let _ = self.0.shutdown(Shutdown::Both);
    }
}

impl Events {
    pub fn connect(address: &str) -> Result<Events, Failed> {
        let url = route(Url::parse(address).ok_or(Failed::BadAddress)?);
        let mut stream = Stream::connect(&url, CONNECT)?;
        let head = format!(
            "GET {} HTTP/1.1\r\nHost: {}\r\nAccept: text/event-stream\r\nCache-Control: no-cache\r\n\r\n",
            url.path,
            url.authority()
        );
        stream.write_all(head.as_bytes())?;
        stream.flush()?;
        let mut from = BufReader::new(stream);
        let status = read_line(&mut from)?;
        let headers = read_headers(&mut from)?;
        if status.split(' ').nth(1) != Some("200") {
            return Err(Failed::Broken);
        }
        from.get_ref().socket().set_read_timeout(Some(QUIET))?;
        let is_chunked = header(&headers, "transfer-encoding").is_some_and(|v| v.eq_ignore_ascii_case("chunked"));
        Ok(Events { from, is_chunked, left: 0, line: Vec::new() })
    }

    pub fn closer(&self) -> Result<Closer, Failed> {
        Ok(Closer(self.from.get_ref().socket().try_clone()?))
    }

    /// Waits for the next event: its name and what it says.
    pub fn wait(&mut self) -> Result<(String, String), Failed> {
        let (mut name, mut data) = (String::new(), String::new());
        loop {
            let line = self.read_line()?;
            if line.is_empty() {
                if !data.is_empty() {
                    return Ok((name, data));
                }
                name.clear();
            } else if let Some(value) = line.strip_prefix("event:") {
                name = value.trim_start().to_string();
            } else if let Some(value) = line.strip_prefix("data:") {
                if !data.is_empty() {
                    data.push('\n');
                }
                data.push_str(value.strip_prefix(' ').unwrap_or(value));
            }
        }
    }

    fn read_line(&mut self) -> Result<String, Failed> {
        self.line.clear();
        loop {
            if self.is_chunked && self.left == 0 {
                let size = read_line(&mut self.from)?;
                self.left = usize::from_str_radix(size.trim(), 16).map_err(|_| Failed::Broken)?;
                if self.left == 0 {
                    return Err(Failed::Broken);
                }
            }
            let most = if self.is_chunked { self.left as u64 } else { u64::MAX };
            let read = self.from.by_ref().take(most).read_until(b'\n', &mut self.line)?;
            if read == 0 {
                return Err(Failed::Broken);
            }
            if self.is_chunked {
                self.left -= read;
                if self.left == 0 && !read_line(&mut self.from)?.is_empty() {
                    return Err(Failed::Broken);
                }
            }
            if self.line.last() == Some(&b'\n') {
                let line = String::from_utf8_lossy(&self.line);
                return Ok(line.trim_end_matches(['\r', '\n']).to_string());
            }
        }
    }
}
