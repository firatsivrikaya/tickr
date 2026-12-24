use std::process::ExitCode;
use std::time::Instant;
use tickr_app::{launch, window};

const HELP: &str = "tickr            opens the app, and starts its server when none runs
tickr serve      runs just the server
tickr mcp        answers an AI client
tickr install    puts tickr among the desktop’s apps
tickr timing     says how long the window takes to open, and closes it";

fn main() -> ExitCode {
    let start = Instant::now();
    match std::env::args().nth(1).as_deref() {
        None => window::run(start, false),
        Some("timing") => window::run(start, true),
        Some("serve") => tickr_server::program::run(launch::home(), None),
        Some("mcp") => tickr_server::program::run(launch::home(), Some("mcp")),
        Some("install") => launch::install(),
        Some(_) => {
            println!("{HELP}");
            ExitCode::FAILURE
        }
    }
}
