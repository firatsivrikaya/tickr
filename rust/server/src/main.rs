use std::path::PathBuf;
use std::process::ExitCode;

fn main() -> ExitCode {
    let home = std::env::var("TICKR_HOME").map(PathBuf::from).or_else(|_| std::env::current_dir()).unwrap_or_default();
    tickr_server::program::run(home, std::env::args().nth(1).as_deref(), env!("CARGO_PKG_VERSION"))
}
