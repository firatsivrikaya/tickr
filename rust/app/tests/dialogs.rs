//! Escape closes every dialog, whatever else its keys do.

use std::path::PathBuf;
use std::sync::Arc;
use tickr_app::app::{App, Places};
use tickr_app::shell::Shell;
use tickr_paint::Fonts;
use tickr_ui::Key;

type Open = fn(&mut App);

const DIALOGS: [(&str, Open); 11] = [
    ("shortcuts", App::open_shortcuts),
    ("commands", App::open_palette),
    ("server health", App::open_health),
    ("Alpaca keys", App::open_keys),
    ("yields", App::open_yields),
    ("calendar", App::open_stock_calendar),
    ("chart settings", App::open_chart_settings),
    ("symbol search", |app| app.search_symbol("")),
    ("seasonals", |app| app.open_seasonals(app.active_id())),
    ("options", |app| app.open_options(app.active_id())),
    ("a question", |app| app.ask_words("Name", "", "Save", |_, _| {})),
];

fn shell(name: &str) -> (Shell, PathBuf) {
    let home = std::env::temp_dir().join(format!("tickr-{name}-{}", std::process::id()));
    // Nothing listens there, so nothing is asked of anyone.
    let places =
        Places { data: home.join("data"), cache: home.join("cache"), server: "http://127.0.0.1:1".to_string() };
    let mut shell = Shell::new(App::new(&places, Arc::new(Fonts::new()), true, Arc::new(|| {})));
    shell.resize((1200, 800), 1.0);
    (shell, home)
}

#[test]
fn what_an_input_method_makes_shows_before_it_is_sure() {
    let (mut shell, home) = shell("composing");
    let mut pixels = vec![0; 1200 * 800];
    let mut says = |shell: &mut Shell, words: &str| {
        shell.paint(&mut pixels, 0);
        shell.words().iter().any(|w| w == words)
    };
    shell.app.ask_words("Name", "", "Save", |_, _| {});
    says(&mut shell, "");
    shell.commit("my");
    shell.commit(" ");
    shell.compose("nih");
    assert!(says(&mut shell, "my nih") && shell.caret_area().is_some());
    shell.commit("\u{65e5}");
    assert!(says(&mut shell, "my \u{65e5}") && !says(&mut shell, "my nih"));
    let _ = std::fs::remove_dir_all(home);
}

#[test]
fn escape_closes_every_dialog() {
    let (mut shell, home) = shell("dialogs");
    let mut pixels = vec![0; 1200 * 800];
    for (name, open) in DIALOGS {
        open(&mut shell.app);
        shell.paint(&mut pixels, 0);
        assert!(shell.app.has_dialog(), "{name} opens");
        shell.key(&Key::Escape);
        shell.paint(&mut pixels, 0);
        assert!(!shell.app.has_dialog(), "{name} closes");
    }
    let _ = std::fs::remove_dir_all(home);
}
