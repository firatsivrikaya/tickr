//! Does to the app what a file says, line by line, and writes pictures of it. `compare/look.sh` runs it.
//!
//! `click x y`, `press words`, `right x y`, `move x y`, `drag x y x y`, `wheel x y dx dy`, `type words`,
//! `key name [ctrl][shift][alt]`, `wait ms`, `shot name`.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tickr_app::app::{App, Places, Want};
use tickr_app::shell::Shell;
use tickr_paint::Fonts;
use tickr_ui::{Button, Key, Mods};

struct Desk {
    shell: Shell,
    pixels: Vec<u32>,
    size: (usize, usize),
    out: PathBuf,
    slowest: (f64, String),
}

impl Desk {
    fn settle(&mut self, wait: Duration, what: &str) {
        let end = Instant::now() + wait;
        loop {
            if self.shell.work() {
                let start = Instant::now();
                self.shell.paint(&mut self.pixels, 1);
                let spent = start.elapsed().as_secs_f64() * 1000.0;
                if spent > 8.0 {
                    println!("a picture took {spent:.1} ms, at {what}");
                }
                if spent > self.slowest.0 {
                    self.slowest = (spent, what.to_string());
                }
            }
            for want in self.shell.take_wants() {
                match want {
                    Want::Title(title) => println!("title: {title}"),
                    Want::Copy(words) => println!("copied: {words}"),
                    Want::CopyPicture { width, height, .. } => println!("copied a picture of {width} by {height}"),
                    _ => {}
                }
            }
            if Instant::now() >= end {
                return;
            }
            std::thread::sleep(Duration::from_millis(3));
        }
    }

    fn click(&mut self, x: f64, y: f64, button: Button) {
        self.shell.motion(x, y);
        self.settle(Duration::ZERO, "move");
        self.shell.press(x, y, button);
        self.settle(Duration::ZERO, "press");
        self.shell.release(x, y, button);
        self.settle(Duration::from_millis(60), "release");
    }

    fn shot(&self, name: &str) {
        let bytes = self.pixels.iter().flat_map(|p| [(p >> 16) as u8, (p >> 8) as u8, *p as u8]).collect();
        let image = image::RgbImage::from_raw(self.size.0 as u32, self.size.1 as u32, bytes).expect("a picture");
        image.save(self.out.join(format!("{name}.png"))).expect("a file");
    }

    fn run(&mut self, line: &str) {
        let (what, rest) = line.split_once(' ').unwrap_or((line, ""));
        let n: Vec<f64> = rest.split(' ').filter_map(|n| n.parse().ok()).collect();
        match what {
            "click" => self.click(n[0], n[1], Button::Left),
            "right" => self.click(n[0], n[1], Button::Right),
            "press" => match self.shell.find_words(rest).or_else(|| self.shell.area(rest)) {
                Some(at) => self.click(at.x + at.w / 2.0, at.y + at.h / 2.0, Button::Left),
                None => println!("nothing says {rest:?}"),
            },
            "move" => self.shell.motion(n[0], n[1]),
            "drag" => {
                self.shell.motion(n[0], n[1]);
                self.shell.press(n[0], n[1], Button::Left);
                for k in 1..=8 {
                    let share = f64::from(k) / 8.0;
                    self.shell.motion(n[0] + (n[2] - n[0]) * share, n[1] + (n[3] - n[1]) * share);
                    self.settle(Duration::from_millis(5), "drag");
                }
                self.shell.release(n[2], n[3], Button::Left);
            }
            "wheel" => self.shell.wheel(n[0], n[1], n[2], n[3]),
            "type" => rest.chars().for_each(|c| {
                self.shell.key(&Key::Text(c.to_string()));
                self.settle(Duration::from_millis(10), "type");
            }),
            "key" => {
                let has = |name: &str| rest.contains(name);
                self.shell.set_mods(Mods { ctrl: has("ctrl"), shift: has("shift"), alt: has("alt") });
                let key = match rest.split(' ').next().unwrap_or("") {
                    "Enter" => Key::Enter,
                    "Escape" => Key::Escape,
                    "Tab" => Key::Tab,
                    "ArrowDown" => Key::Down,
                    "ArrowUp" => Key::Up,
                    "ArrowLeft" => Key::Left,
                    "ArrowRight" => Key::Right,
                    "Delete" => Key::Delete,
                    "Backspace" => Key::Backspace,
                    other => Key::Text(other.to_string()),
                };
                self.shell.key(&key);
                self.shell.set_mods(Mods::default());
            }
            "do" => {
                self.run("key k ctrl");
                self.run(&format!("type {rest}"));
                self.settle(Duration::from_millis(100), "do");
                self.run("key Enter");
                self.settle(Duration::from_millis(700), "do");
            }
            "words" => {
                self.settle(Duration::from_millis(80), "words");
                let path = self.out.join(format!("{rest}.words"));
                std::fs::write(path, self.shell.words().join("\n")).expect("a file");
            }
            "wait" => self.settle(Duration::from_millis(n[0] as u64), "wait"),
            "shot" => {
                self.settle(Duration::from_millis(80), "shot");
                self.shot(rest);
            }
            other => println!("can't {other}"),
        }
        self.settle(Duration::from_millis(30), line);
    }
}

fn main() {
    let read = |name: &str, usual: &str| std::env::var(name).unwrap_or_else(|_| usual.to_string());
    let steps = std::fs::read_to_string(std::env::args().nth(1).expect("a file of steps")).expect("steps");
    let size: Vec<f64> = read("SIZE", "1360,820").split(',').filter_map(|n| n.parse().ok()).collect();
    let scale: f64 = read("DPR", "1").parse().expect("a number");
    let home = PathBuf::from(read("LOOK_HOME", "/tmp/tickr-look"));
    let places = Places {
        data: home.join("data"),
        cache: home.join("cache"),
        server: read("LOOK_SERVER", "http://127.0.0.1:8902"),
    };
    let start = Instant::now();
    let fonts = Arc::new(Fonts::new());
    let app = App::new(&places, fonts, true, Arc::new(|| {}));
    let mut shell = Shell::new(app);
    let size = ((size[0] * scale) as usize, (size[1] * scale) as usize);
    shell.resize(size, scale);
    let out = PathBuf::from(read("LOOK_OUT", "/tmp/look"));
    let mut desk = Desk { shell, pixels: vec![0; size.0 * size.1], size, out, slowest: Default::default() };
    desk.shell.paint(&mut desk.pixels, 0);
    println!("first picture after {:.1} ms", start.elapsed().as_secs_f64() * 1000.0);
    desk.shell.app.start();
    desk.settle(Duration::from_millis(1500), "start");
    desk.slowest = Default::default();
    steps.lines().filter(|l| !l.is_empty() && !l.starts_with('#')).for_each(|line| desk.run(line));
    println!("slowest picture {:.1} ms, at {}", desk.slowest.0, desk.slowest.1);
}
