use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tickr_base::object;
use tickr_net::client::{Failed, Request};
use tickr_net::deflate::{crc32, deflate, gunzip, gzip, inflate, unzip};
use tickr_net::encode::{base64, base64_url, from_base64, uuid};
use tickr_net::server::{Answer, Asked, Handler, Told, serve};
use tickr_net::url::{Query, Url, escape, unescape};
use tickr_net::websocket::{Event, WebSocket};

const SOON: Duration = Duration::from_secs(5);

/// Text with some order to it, and bytes with none.
fn samples() -> Vec<Vec<u8>> {
    let mut seed = 5_u64;
    let noise = (0..70_000).map(|_| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        (seed >> 33) as u8
    });
    let noise = noise.collect();
    let rows: String = (0..4000).map(|i| format!("{{\"t\":{},\"c\":{}}},", i * 60_000, i % 97)).collect();
    vec![vec![], b"a".to_vec(), vec![7; 100_000], rows.into_bytes(), noise, "ığü €😀".repeat(500).into_bytes()]
}

/// Runs a system tool over some bytes.
fn through(program: &str, args: &[&str], data: &[u8]) -> Vec<u8> {
    let mut child = Command::new(program).args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let (mut to, data) = (child.stdin.take().unwrap(), data.to_vec());
    let writer = std::thread::spawn(move || to.write_all(&data));
    let out = child.wait_with_output().unwrap();
    writer.join().unwrap().unwrap();
    assert!(out.status.success());
    out.stdout
}

#[test]
fn compression_agrees_with_gzip() {
    assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    for data in samples() {
        assert_eq!(inflate(&deflate(&data), 1 << 20).as_ref(), Some(&data));
        assert_eq!(through("gzip", &["-dc"], &gzip(&data)), data);
        for level in ["-1", "-9"] {
            assert_eq!(gunzip(&through("gzip", &["-c", level], &data), 1 << 20).as_ref(), Some(&data));
        }
    }
    let rows = &samples()[3];
    assert!(gzip(rows).len() * 3 < rows.len());
    let packed = gzip(&vec![0; 1 << 20]);
    assert_eq!(gunzip(&packed, 1000), None, "more than was allowed");
    for cut in 0..packed.len() {
        assert_eq!(gunzip(&packed[..cut], 1 << 21), None);
    }
}

#[test]
fn zip_files_are_read() {
    let script = "import sys,zipfile,io
b=io.BytesIO()
z=zipfile.ZipFile(b,'w')
z.writestr('a.txt','stored')
z.writestr('b/c.txt','again and '*900,zipfile.ZIP_DEFLATED)
z.close()
sys.stdout.buffer.write(b.getvalue())";
    let archive = through("python3", &["-c", script], b"");
    let files = unzip(&archive, 1 << 20).unwrap();
    assert_eq!(files[0], ("a.txt".to_string(), b"stored".to_vec()));
    assert_eq!(files[1], ("b/c.txt".to_string(), "again and ".repeat(900).into_bytes()));
    assert_eq!(unzip(&archive[..archive.len() - 30], 1 << 20), None);
}

#[test]
fn text_forms_are_read_and_written() {
    for data in samples() {
        assert_eq!(from_base64(&base64(&data)).as_ref(), Some(&data));
        assert_eq!(from_base64(&base64_url(&data)).as_ref(), Some(&data));
    }
    assert_eq!(base64(b"tickr!!"), "dGlja3IhIQ==");
    assert_eq!(base64_url(&[0xfb, 0xff]), "-_8");
    assert_eq!(from_base64("a b"), None);
    assert_eq!((uuid().len(), uuid().as_bytes()[14]), (36, b'4'));
    assert_ne!(uuid(), uuid());
    assert_eq!(escape("BTC/ü &'"), "BTC%2F%C3%BC%20%26'");
    assert_eq!(unescape("BTC%2F%C3%BC+%26", true).as_deref(), Some("BTC/ü &"));
    assert_eq!([unescape("%f", true), unescape("%zz", true), unescape("%ff", true)], [None, None, None]);
    let query = Query::parse("a=1&b=x%20y&c&a=2&d=%zz");
    let read = ["a", "b", "c", "d", "e"].map(|k| query.get(k));
    assert_eq!(read, [Some("1"), Some("x y"), Some(""), Some("%zz"), None]);
}

#[test]
fn addresses_are_taken_apart() {
    let url = Url::parse("https://API.example.com/v2/bars?x=1#top").unwrap();
    assert_eq!((url.host.as_str(), url.port, url.path.as_str()), ("api.example.com", 443, "/v2/bars?x=1"));
    assert_eq!(url.join("next?y").unwrap().path, "/v2/next?y");
    assert_eq!(url.join("/top").unwrap().origin(), "https://api.example.com");
    assert_eq!(url.join("http://other:81").unwrap().authority(), "other:81");
    assert_eq!(url.join("//other/a").unwrap().origin(), "https://other");
    assert_eq!(Url::parse("ws://[::1]:9/a").unwrap().authority(), "[::1]:9");
    for bad in ["example.com", "ftp://a", "http://", "http://a:b", "http://me@a", "http://a/b c", "http://a:99999"] {
        assert_eq!(Url::parse(bad), None, "{bad}");
    }
}

/// Starts a server and gives its address.
fn start(handler: impl Fn(&mut Asked) -> Answer + Send + Sync + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let handler: Arc<Handler> = Arc::new(handler);
    std::thread::spawn(move || serve(&listener, &handler));
    address
}

fn echo(asked: &mut Asked) -> Answer {
    match asked.path.as_str() {
        "/large" => Answer::ok(&object! { "rows" => vec!["row"; 5000] }),
        "/moved" => Answer::Whole { status: 302, headers: vec![("Location", "/large".into())], body: Arc::new([]) },
        "/round" => Answer::Whole { status: 302, headers: vec![("Location", "/round".into())], body: Arc::new([]) },
        "/panic" => panic!("on purpose"),
        "/unread" => Answer::text(200, "left it"),
        "/slow" => {
            std::thread::sleep(Duration::from_millis(400));
            Answer::empty(204)
        }
        _ => match asked.json(100) {
            Ok(body) => Answer::ok(&object! {
                "method" => asked.method.as_str(), "q" => asked.query.get("q"), "body" => body,
                "from" => asked.from.to_string(), "trusted" => asked.is_trusted(),
            }),
            Err(e) => Answer::error(&e),
        },
    }
}

#[test]
fn asks_and_answers() {
    let at = start(echo);
    let post = |path: &str, body: &str| Request::post(format!("http://{at}{path}"), body).send().unwrap();
    let first = post("/a?q=%C3%BC", "[1]").json().unwrap();
    assert_eq!((first.get("method").text(), first.get("q").text()), (Some("POST"), Some("ü")));
    let second = post("/a", "[1]").json().unwrap();
    assert_eq!(first.get("from"), second.get("from"), "the connection is used again");
    assert_eq!((post("/a", "{").status, post("/a", "{").text()), (400, r#"{"error":"Invalid JSON"}"#.to_string()));
    let large = post("/a", &"1".repeat(5000));
    assert_eq!((large.status, large.text().as_str()), (413, r#"{"error":"Request body too large"}"#));

    let get = |path: &str| Request::get(format!("http://{at}{path}")).send();
    let large = get("/large").unwrap();
    assert_eq!(large.header("content-encoding"), Some("gzip"));
    assert_eq!(large.json().unwrap().get("rows").list().len(), 5000);
    assert_eq!(get("/moved").unwrap().body, large.body);
    assert_eq!(get("/round").unwrap_err(), Failed::Broken);
    assert_eq!(get("/panic").unwrap().status, 500);
    assert_eq!(post("/unread", "never read").text(), "left it");
    assert_eq!(post("/a", "[1]").status, 200);
    let hurried = Request::get(format!("http://{at}/slow")).within(Duration::from_millis(100)).send();
    assert_eq!(hurried.unwrap_err(), Failed::TimedOut);
    assert_eq!(Request::get("nonsense").send().unwrap_err(), Failed::BadAddress);
    assert!(matches!(Request::get("http://127.0.0.1:1/").send(), Err(Failed::Network(_))));
}

/// What comes back for bytes written as they are.
fn raw(at: &str, text: &str) -> String {
    let mut socket = TcpStream::connect(at).unwrap();
    socket.write_all(text.as_bytes()).unwrap();
    socket.shutdown(Shutdown::Write).unwrap();
    let mut out = String::new();
    socket.read_to_string(&mut out).unwrap();
    out
}

#[test]
fn odd_requests_are_told_apart() {
    let at = start(echo);
    let chunked =
        "POST /a HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n[1\r\n3;x=y\r\n,2]\r\n0\r\n\r\n";
    assert!(raw(&at, chunked).contains(r#""body":[1,2]"#));
    let both = "POST /a HTTP/1.1\r\nHost: a\r\nContent-Length: 3\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n";
    for bad in [both, "GET a HTTP/1.1\r\n\r\n", "GET /a HTTP/1.1\r\nHost : a\r\n\r\n", "hello\r\n\r\n"] {
        assert!(raw(&at, bad).starts_with("HTTP/1.1 400 "), "{bad}");
    }
    let two = "GET /unread HTTP/1.1\r\nHost: a\r\n\r\nHEAD /unread HTTP/1.1\r\nHost: a\r\n\r\n";
    let two = raw(&at, two);
    assert_eq!((two.matches("Content-Length: 7").count(), two.matches("left it").count()), (2, 1));
}

#[test]
fn pages_elsewhere_are_not_trusted() {
    let at = start(echo);
    let trusted = |headers: &str| {
        let text = format!("POST /a HTTP/1.1\r\nContent-Length: 1\r\n{headers}\r\n1");
        raw(&at, &text).contains(r#""trusted":true"#)
    };
    for own in [
        "Host: localhost:8787\r\n",
        "Host: 192.168.1.4:8787\r\nOrigin: http://192.168.1.4:8787\r\n",
        "Host: [::1]:8787\r\n",
        "Host: box.tail1.ts.net\r\nOrigin: https://box.tail1.ts.net\r\n",
    ] {
        assert!(trusted(own), "{own}");
    }
    for other in [
        "",
        "Host: evil.example\r\n",
        "Host: localhost:8787\r\nOrigin: http://evil.example\r\n",
        "Host: localhost:8787\r\nOrigin: http://localhost:5173\r\n",
        "Host: localhost:8787\r\nOrigin: null\r\n",
    ] {
        assert!(!trusted(other), "{other}");
    }
}

#[test]
fn events_stream_until_someone_leaves() {
    let told: Arc<Mutex<Option<Sender<Told>>>> = Arc::default();
    let kept = told.clone();
    let at = start(move |_| {
        let (to, from) = channel();
        to.send(("hello", "1".into())).unwrap();
        *kept.lock().unwrap() = Some(to);
        Answer::Events(from, Box::new(()))
    });
    let mut socket = TcpStream::connect(&at).unwrap();
    socket.write_all(b"GET / HTTP/1.1\r\nHost: a\r\n\r\n").unwrap();
    let (mut seen, mut buf) = (String::new(), [0; 1000]);
    while !seen.ends_with("event: hello\ndata: 1\n\n") {
        let n = socket.read(&mut buf).unwrap();
        assert!(n > 0);
        seen.push_str(std::str::from_utf8(&buf[..n]).unwrap());
    }
    let to = told.lock().unwrap().take().unwrap();
    to.send(("price", "2".into())).unwrap();
    let n = socket.read(&mut buf).unwrap();
    assert_eq!(&buf[..n], b"event: price\ndata: 2\n\n");
    drop(socket);
    let since = Instant::now();
    while to.send(("price", "3".into())).is_ok() {
        assert!(since.elapsed() < SOON, "it never noticed");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A WebSocket server in Node, which has one of its own for the client's side only, so this one is written out.
const SOCKETS: &str = r#"
const { createServer } = require('node:http');
const { createHash } = require('node:crypto');
const frame = (kind, data, last = true) => {
  const n = data.length;
  const head = n < 126 ? Buffer.from([0, n]) : n < 65536 ? Buffer.from([0, 126, n >> 8, n & 255])
    : Buffer.from([0, 127, 0, 0, 0, 0, n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
  head[0] = (last ? 128 : 0) | kind;
  return Buffer.concat([head, data]);
};
const server = createServer();
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${req.url === '/bad' ? 'no' : accept.digest('base64')}\r\n\r\n`);
  let held = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('data', (data) => {
    held = Buffer.concat([held, data]);
    while (held.length >= 6) {
      let n = held[1] & 127, at = 2;
      if (n === 126) { n = held.readUInt16BE(2); at = 4; } else if (n === 127) { n = held.readUInt32BE(6); at = 10; }
      if (held.length < at + 4 + n) return;
      const mask = held.subarray(at, at + 4);
      const body = Buffer.from(held.subarray(at + 4, at + 4 + n)).map((b, i) => b ^ mask[i & 3]);
      const kind = held[0] & 15;
      held = held.subarray(at + 4 + n);
      const text = body.toString();
      if (kind === 9) socket.write(frame(1, Buffer.from('pinged')));
      else if (kind === 10) socket.write(frame(1, Buffer.from('ponged ' + text)));
      else if (text === 'parts') socket.write(Buffer.concat([frame(1, Buffer.from('one '), false),
        frame(9, Buffer.from('mid')), frame(0, Buffer.from('two'))]));
      else if (text === 'bytes') socket.write(frame(2, Buffer.from([1, 2, 255])));
      else if (text === 'close') socket.write(frame(8, Buffer.from([3, 232])));
      else if (kind === 1) socket.write(frame(1, body));
    }
  });
});
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
"#;

#[test]
fn sockets_talk_both_ways() {
    let mut node = Command::new("node").args(["-e", SOCKETS]).stdout(Stdio::piped()).spawn().unwrap();
    let mut port = String::new();
    let mut out = std::io::BufReader::new(node.stdout.take().unwrap());
    std::io::BufRead::read_line(&mut out, &mut port).unwrap();
    let at = format!("ws://127.0.0.1:{}", port.trim());
    let mut socket = WebSocket::connect(&at, &[], SOON).unwrap();
    let text = |t: &str| Ok(Event::Text(t.to_string()));
    for size in [0, 5, 125, 126, 70_000] {
        let sent = "x".repeat(size);
        socket.send(&sent).unwrap();
        assert_eq!(socket.next(SOON), text(&sent));
    }
    socket.send("parts").unwrap();
    assert_eq!(socket.next(SOON), text("one two"));
    assert_eq!(socket.next(SOON), text("ponged mid"));
    socket.send("bytes").unwrap();
    assert_eq!(socket.next(SOON), Ok(Event::Binary(vec![1, 2, 255])));
    assert_eq!(socket.next(Duration::from_millis(50)), Ok(Event::Quiet));
    socket.ping().unwrap();
    assert_eq!(socket.next(SOON), text("pinged"));
    socket.send("close").unwrap();
    assert_eq!(socket.next(SOON), Ok(Event::Closed));
    assert!(WebSocket::connect(&format!("{at}/bad"), &[], SOON).is_err());
    node.kill().unwrap();
    node.wait().unwrap();
}

/// Goes out to the real internet, so it runs only when asked: `cargo test -p tickr-net -- --ignored`.
#[test]
#[ignore = "needs the internet"]
fn real_places_answer() {
    let time = Request::get("https://api.binance.com/api/v3/time").send().unwrap();
    assert!(time.json().unwrap().get("serverTime").number().unwrap() > 1.7e12);
    let mut socket = WebSocket::connect("wss://stream.binance.com:9443/ws/btcusdt@trade", &[], SOON).unwrap();
    assert!(matches!(socket.next(SOON), Ok(Event::Text(t)) if t.contains("BTCUSDT")));
    assert!(Request::get("https://expired.badssl.com/").send().is_err());
}
