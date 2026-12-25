//! The client's side of a WebSocket (RFC 6455).

use crate::client::{Failed, header, read_headers, read_line};
use crate::encode::{base64, random_bytes, sha1};
use crate::stream::{Stream, route};
use crate::url::Url;
use std::io::{BufRead, BufReader, Read, Write};
use std::time::Duration;

const MAX_MESSAGE: usize = 32 * 1024 * 1024;
/// How long the rest of a frame may take once it has begun.
const FRAME_WAIT: Duration = Duration::from_secs(20);
const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const TEXT: u8 = 1;
const BINARY: u8 = 2;
const CLOSE: u8 = 8;
const PING: u8 = 9;
const PONG: u8 = 10;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    Text(String),
    Binary(Vec<u8>),
    /// Nothing came for as long as was waited.
    Quiet,
    Closed,
}

pub struct WebSocket {
    stream: BufReader<Stream>,
    /// What has come so far of a message sent in parts, and whether it is text.
    part: Vec<u8>,
    is_text: bool,
}

impl WebSocket {
    pub fn connect(address: &str, headers: &[(&str, &str)], wait: Duration) -> Result<WebSocket, Failed> {
        let url = route(Url::parse(address).ok_or(Failed::BadAddress)?);
        let mut stream = BufReader::new(Stream::connect(&url, wait)?);
        let key = base64(&random_bytes::<16>());
        let mut head = format!(
            "GET {} HTTP/1.1\r\nHost: {}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
             Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n",
            url.path,
            url.authority()
        );
        headers.iter().for_each(|(name, value)| head.push_str(&format!("{name}: {value}\r\n")));
        head.push_str("\r\n");
        stream.get_mut().write_all(head.as_bytes())?;
        stream.get_mut().flush()?;
        let line = read_line(&mut stream)?;
        let headers = read_headers(&mut stream)?;
        let expected = base64(&sha1(format!("{key}{GUID}").as_bytes()));
        if line.split(' ').nth(1) != Some("101") || header(&headers, "sec-websocket-accept") != Some(&expected) {
            return Err(Failed::Network(format!("{} refused the connection: {line}", url.host)));
        }
        Ok(WebSocket { stream, part: Vec::new(), is_text: false })
    }

    pub fn send(&mut self, text: &str) -> Result<(), Failed> {
        self.frame(TEXT, text.as_bytes())
    }

    /// Asks whether the other side is still there.
    pub fn ping(&mut self) -> Result<(), Failed> {
        self.frame(PING, b"")
    }

    pub fn close(&mut self) {
        // It is going away either way.
        let _ = self.frame(CLOSE, &1000_u16.to_be_bytes());
    }

    fn frame(&mut self, kind: u8, data: &[u8]) -> Result<(), Failed> {
        let mut out = vec![0x80 | kind];
        match data.len() {
            n @ 0..=125 => out.push(0x80 | n as u8),
            n @ 126..=65_535 => {
                out.push(0x80 | 126);
                out.extend((n as u16).to_be_bytes());
            }
            n => {
                out.push(0x80 | 127);
                out.extend((n as u64).to_be_bytes());
            }
        }
        let mask = random_bytes::<4>();
        out.extend(mask);
        out.extend(data.iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m));
        self.stream.get_mut().write_all(&out)?;
        Ok(self.stream.get_mut().flush()?)
    }

    /// The next message, or `Quiet` when none begins within `wait`.
    pub fn next(&mut self, wait: Duration) -> Result<Event, Failed> {
        loop {
            self.stream.get_ref().socket().set_read_timeout(Some(wait))?;
            match self.stream.fill_buf().map(<[u8]>::is_empty).map_err(Failed::from) {
                Ok(true) => return Ok(Event::Closed),
                Ok(false) => {}
                Err(Failed::TimedOut) => return Ok(Event::Quiet),
                Err(e) => return Err(e),
            }
            self.stream.get_ref().socket().set_read_timeout(Some(FRAME_WAIT))?;
            if let Some(event) = self.read_frame()? {
                return Ok(event);
            }
        }
    }

    /// None when the frame doesn't end a message.
    fn read_frame(&mut self) -> Result<Option<Event>, Failed> {
        let [first, second] = self.exactly()?;
        let is_last = first & 0x80 != 0;
        let size = match second & 0x7f {
            126 => usize::from(u16::from_be_bytes(self.exactly()?)),
            127 => usize::try_from(u64::from_be_bytes(self.exactly()?)).unwrap_or(usize::MAX),
            n => usize::from(n),
        };
        // Only a client covers what it sends.
        let is_covered = second & 0x80 != 0;
        if is_covered || size > MAX_MESSAGE.saturating_sub(self.part.len()) {
            return Err(Failed::Broken);
        }
        let mut data = vec![0; size];
        self.stream.read_exact(&mut data)?;
        match first & 0x0f {
            PING => self.frame(PONG, &data)?,
            PONG => {}
            CLOSE => {
                let _ = self.frame(CLOSE, &data);
                return Ok(Some(Event::Closed));
            }
            kind @ (0 | TEXT | BINARY) => {
                if kind != 0 {
                    self.part.clear();
                    self.is_text = kind == TEXT;
                }
                self.part.extend(data);
                if is_last {
                    let whole = std::mem::take(&mut self.part);
                    return if self.is_text {
                        String::from_utf8(whole).map(|t| Some(Event::Text(t))).map_err(|_| Failed::Broken)
                    } else {
                        Ok(Some(Event::Binary(whole)))
                    };
                }
            }
            _ => return Err(Failed::Broken),
        }
        Ok(None)
    }

    fn exactly<const N: usize>(&mut self) -> Result<[u8; N], Failed> {
        let mut out = [0; N];
        self.stream.read_exact(&mut out)?;
        Ok(out)
    }
}
