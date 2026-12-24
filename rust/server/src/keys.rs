//! Alpaca keys pasted into the app.

use crate::config::{Env, StockConfig};
use crate::web::{refuse, wrong_method};
use std::io;
use std::net::IpAddr;
use std::path::Path;
use std::sync::OnceLock;
use tickr_base::object;
use tickr_net::client::Request;
use tickr_net::server::{Answer, Asked, HttpError};
use tickr_net::url::{Url, split_port};

/// A container's published port brings the host's own requests from the bridge's gateway, not from this machine itself.
static GATEWAY: OnceLock<IpAddr> = OnceLock::new();

/// The gateway in what `/proc/net/route` says.
pub fn gateway_of(routes: &str) -> Option<IpAddr> {
    routes.lines().skip(1).find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let gateway = fields.get(2).filter(|g| fields[1] == "00000000" && g.len() == 8 && **g != "00000000")?;
        Some(IpAddr::from(u32::from_str_radix(gateway, 16).ok()?.to_le_bytes()))
    })
}

pub fn trust_gateway() {
    if let Some(gateway) = std::fs::read_to_string("/proc/net/route").ok().and_then(|routes| gateway_of(&routes)) {
        let _ = GATEWAY.set(gateway);
    }
}

/// Whether it was asked on this very computer, by tickr's own page or a program.
pub fn is_local(asked: &Asked) -> bool {
    let is_here = |host: &str| matches!(host, "localhost" | "127.0.0.1" | "::1");
    let from = asked.from.ip().to_canonical();
    let host = split_port(asked.header("host").unwrap_or("")).is_some_and(|(host, _)| is_here(host));
    let origin = asked.header("origin").is_none_or(|o| Url::parse(o).is_some_and(|url| is_here(&url.host)));
    (from.is_loopback() || GATEWAY.get() == Some(&from)) && host && origin
}

/// Puts values into an environment file, leaving the rest of it as it is. None takes a line out.
pub fn update_env(path: &Path, values: &[(&str, Option<&str>)]) -> io::Result<()> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let key_of = |line: &str| line.split_once('=').map(|(key, _)| key.trim().to_string());
    let mut out: Vec<String> = Vec::new();
    let mut put: Vec<&str> = Vec::new();
    for line in text.lines() {
        let own = key_of(line).and_then(|key| values.iter().find(|(k, _)| *k == key));
        match own {
            Some((key, value)) if !put.contains(key) => {
                put.push(key);
                out.extend(value.map(|value| format!("{key}={value}")));
            }
            _ => out.push(line.to_string()),
        }
    }
    let new = values.iter().filter(|(key, _)| !put.contains(key));
    out.extend(new.filter_map(|(key, value)| Some(format!("{key}={}", (*value)?))));
    let text = out.iter().map(|line| format!("{line}\n")).collect::<String>();
    crate::file::replace(path, &text, true)
}

fn trading_url(key: &str, secret: &str) -> Result<&'static str, HttpError> {
    let mut was_refused = false;
    for base in ["https://paper-api.alpaca.markets", "https://api.alpaca.markets"] {
        let request = Request::get(format!("{base}/v2/account"));
        let answer = request.with("APCA-API-KEY-ID", key).with("APCA-API-SECRET-KEY", secret).send();
        match answer {
            Ok(r) if r.is_ok() => return Ok(base),
            Ok(r) => was_refused |= matches!(r.status, 401 | 403),
            Err(_) => {}
        }
    }
    if was_refused {
        refuse(400, "Alpaca rejected these keys. Check that you copied both the key ID and the secret key.")
    } else {
        refuse(502, "Could not reach Alpaca to check these keys. Try again in a moment.")
    }
}

/// Answers, and gives what stocks are to run on from now on, if that changed.
pub fn answer(asked: &mut Asked, env_file: &Path, is_sip: bool) -> Result<(Answer, Option<StockConfig>), HttpError> {
    if !is_local(asked) {
        return refuse(403, "API keys can only be changed from the computer running tickr.");
    }
    let failed = |e: io::Error| HttpError::new(502, e.to_string());
    if asked.method == "DELETE" {
        // Left blank rather than taken out: `.env` is read after this file and would bring its own keys back.
        let blank = [("ALPACA_KEY_ID", Some("")), ("ALPACA_SECRET_KEY", Some("")), ("ALPACA_TRADING_URL", None)];
        update_env(env_file, &blank).map_err(failed)?;
        return Ok((Answer::ok(&object! { "configured" => false }), None));
    }
    if asked.method != "POST" {
        return wrong_method();
    }
    if !asked.header("content-type").unwrap_or("").starts_with("application/json") {
        return refuse(415, "Expected JSON");
    }
    let body = asked.json(1_000_000)?;
    let part = |name: &str| body.get(name).text().unwrap_or("").trim().to_string();
    let (key, secret) = (part("keyId"), part("secret"));
    let is_key = |k: &str| (8..=80).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_alphanumeric());
    if !is_key(&key) || !is_key(&secret) {
        return refuse(400, "That doesn't look like an Alpaca key ID and secret key.");
    }
    let url = trading_url(&key, &secret)?;
    let values = [("ALPACA_KEY_ID", &*key), ("ALPACA_SECRET_KEY", &*secret), ("ALPACA_TRADING_URL", url)];
    update_env(env_file, &values.map(|(k, v)| (k, Some(v)))).map_err(failed)?;
    let feed = [("ALPACA_FEED", if is_sip { "sip" } else { "iex" })];
    let config = Env::of(&[&values[..], &feed].concat()).stocks();
    Ok((Answer::ok(&object! { "configured" => true, "paper" => url.contains("paper") }), config))
}
