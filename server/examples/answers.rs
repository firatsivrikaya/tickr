//! Where the time of a large answer goes: `cargo run --release -p tickr-server --example answers`.

use std::hint::black_box;
use std::time::Instant;
use tickr_base::bar::Bar;
use tickr_base::json::Json;
use tickr_net::deflate::{crc32, deflate, gzip};
use tickr_server::wire::{bars_json, bars_text};

fn time<T>(what: &str, job: impl Fn() -> T) -> T {
    (0..50).for_each(|_| drop(black_box(job())));
    let since = Instant::now();
    (0..500).for_each(|_| drop(black_box(job())));
    println!("{what:>28}: {:>7.1} µs", since.elapsed().as_secs_f64() * 2000.0);
    job()
}

fn main() {
    let bar = |k: i64| {
        let p = 100.0 + (k * 7919 % 997) as f64 / 100.0;
        let (time, volume) = (1_700_000_000_000 + k * 86_400_000, (k * 104_729 % 90_000_000) as f64);
        Bar { time, open: p, high: p + 1.37, low: p - 2.11, close: p + 0.42, volume, bought: f64::NAN }
    };
    let bars: Vec<Bar> = (0..1000).map(bar).collect();
    let point = r#"{"id":"3-1","tool":"trend","points":[{"t":1700000000001,"p":103.25},{"t":1710000000000,"p":99}]}"#;
    let drawing = format!("[{}]", [point; 8].join(","));
    let entries = (0..400).map(|k| (format!("tickr:drawings:{k}"), Json::from(drawing.as_str()))).collect();
    let settings =
        Json::Object(vec![("version".to_string(), 1.0.into()), ("entries".to_string(), Json::Object(entries))]);
    time("bars written at once", || bars_text(&bars));
    for (name, json) in [("bars", time("bars as JSON", || bars_json(&bars))), ("settings", settings)] {
        let text = time(&format!("{name} written"), || json.to_string());
        println!("{:>28}  {} bytes, {} packed", "", text.len(), gzip(text.as_bytes()).len());
        time(&format!("{name} read"), || Json::parse(&text).is_ok());
        time(&format!("{name} checksum"), || crc32(text.as_bytes()));
        time(&format!("{name} packed"), || deflate(text.as_bytes()));
    }
}
