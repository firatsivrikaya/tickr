#![cfg_attr(windows, windows_subsystem = "windows")]

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;
use tickr_app::{launch, update, window};

const HELP: &str = "tickr            opens the app, and starts its server when none runs
tickr serve      runs just the server
tickr mcp        answers an AI client
tickr install    puts tickr among the desktop’s apps
tickr update     fetches a newer version, which starts next time
tickr timing     says how long the window takes to open, and closes it";

fn said(words: &str) -> ExitCode {
    println!("{words}");
    ExitCode::SUCCESS
}

fn failed(words: &str) -> ExitCode {
    eprintln!("{words}");
    ExitCode::FAILURE
}

fn main() -> ExitCode {
    let start = Instant::now();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        [] => {
            if let Some(newer) = update::newer() {
                // Only comes back when that one can’t be started.
                let e = tickr_base::system::become_program(&newer);
                eprintln!("the newer tickr didn’t start: {e}");
            }
            window::run(start, false)
        }
        ["timing"] => window::run(start, true),
        ["serve"] => tickr_server::program::run(launch::home(), None, &update::version()),
        ["mcp"] => tickr_server::program::run(launch::home(), Some("mcp"), &update::version()),
        ["install"] => launch::install(),
        ["update"] => match update::update() {
            Ok(Some(version)) => said(&format!("tickr {version} starts next time.")),
            Ok(None) => said("This is the newest tickr."),
            Err(e) => failed(&format!("No update: {e}.")),
        },
        ["release", version, updates, key, out, ref other @ ..] if matches!(other.len(), 0 | 2) => {
            let other = other.first_chunk::<2>().map(|[target, program]| (*target, Path::new(*program)));
            match update::release(version, updates, Path::new(key), Path::new(out), other) {
                Ok(()) => said(&format!("tickr {version} is in {out}.")),
                Err(e) => failed(&e),
            }
        }
        _ => failed(HELP),
    }
}
