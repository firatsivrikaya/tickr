//! The server as a program.

use crate::app::App;
use crate::config::{Env, Options};
use crate::site::Site;
use crate::{keys, mcp, moving};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::mpsc::{Sender, channel};
use tickr_net::server::{Asked, Handler, serve};

/// Runs the server until it is told to stop, or answers an AI client when `asked` says `mcp`.
pub fn run(home: PathBuf, asked: Option<&str>, version: &str) -> ExitCode {
    let env = Env::load(&home);
    let options = Options { version: version.to_string(), ..Options::of(&env, &home) };
    let socket = mcp::socket_path(&options.data);
    match asked {
        None => {}
        Some("mcp") => {
            if mcp::join(&socket).is_ok() {
                return ExitCode::SUCCESS;
            }
            // Only messages of the protocol may go to the output itself.
            eprintln!("tickr isn’t running. Start it, then connect again.");
            return ExitCode::FAILURE;
        }
        Some(other) => {
            eprintln!("tickr-server takes nothing, or `mcp` to answer an AI client. It doesn't know {other}.");
            return ExitCode::FAILURE;
        }
    }
    if env.get("TICKR_LOCAL_GATEWAY") == Some("1") {
        keys::trust_gateway();
    }
    let host = env.get("HOST").unwrap_or("127.0.0.1");
    let port: u16 = env.get("PORT").and_then(|p| p.parse().ok()).unwrap_or(8787);
    let listener = match TcpListener::bind((host, port)) {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("tickr could not start on port {port}: {e}");
            return ExitCode::FAILURE;
        }
    };
    let feed = options.stocks.as_ref().map_or("not configured".to_string(), |s| format!("Alpaca {}", s.feed()));
    let site = Site::load(&home.join(env.get("TICKR_SITE").unwrap_or("dist")));
    let (stop, stops) = channel();
    hear_signals(stop.clone());
    let app = App::start(options, stop);
    mcp::listen(app.mcp.clone(), &socket);
    println!("tickr on http://{host}:{port} (US stocks: {feed})");

    let answering = app.clone();
    let answer = move |asked: &mut Asked| match asked.path.as_str() {
        path if path.starts_with("/api/") => answering.answer(asked),
        "/move" => moving::page(),
        _ => site.answer(asked),
    };
    let handler: Arc<Handler> = Arc::new(answer);
    std::thread::spawn(move || serve(&listener, &handler));

    // Until it is told to stop. A second time ends it at once, whatever still waits for the disk.
    let _ = stops.recv();
    println!("tickr stopping");
    let (done, stopped) = channel();
    std::thread::spawn(move || {
        app.close();
        let _ = done.send(ExitCode::SUCCESS);
    });
    std::thread::spawn(move || {
        if stops.recv().is_ok() {
            std::process::exit(1);
        }
    });
    stopped.recv_timeout(std::time::Duration::from_secs(5)).unwrap_or(ExitCode::FAILURE)
}

/// Passes on what the system says to end. Windows has no such word for a program without a terminal, which `/api/stop` tells.
#[cfg(unix)]
fn hear_signals(stop: Sender<()>) {
    use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
    match signal_hook::iterator::Signals::new([SIGTERM, SIGINT, SIGHUP]) {
        Ok(mut signals) => _ = std::thread::spawn(move || signals.forever().try_for_each(|_| stop.send(()))),
        Err(e) => eprintln!("tickr can't listen for signals: {e}"),
    }
}

#[cfg(not(unix))]
fn hear_signals(_: Sender<()>) {}
