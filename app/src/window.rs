//! The window on the desktop: what is done in it goes to the shell, and the pixels it paints go out.

use crate::app::{App, Want};
use crate::launch;
use crate::shell::Shell;
use crate::store::WINDOW;
use crate::update;
use arboard::{Clipboard, ImageData};
#[cfg(unix)]
use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
#[cfg(unix)]
use signal_hook::iterator::Signals;
use std::num::NonZeroU32;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Instant;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_chart::touch::Phase;
use tickr_paint::{Bounds, Fonts};
use tickr_ui::{Button, Cursor, Key, Mods, Rect};
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalPosition, LogicalSize, PhysicalPosition};
use winit::event::{ElementState, Ime, KeyEvent, MouseButton, MouseScrollDelta, TouchPhase, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop, EventLoopProxy};
use winit::keyboard::{Key as Pressed, NamedKey};
#[cfg(target_os = "linux")]
use winit::platform::{wayland::WindowAttributesExtWayland, x11::WindowAttributesExtX11};
use winit::window::{CursorIcon, Icon, Theme, Window, WindowId};

pub const ICON: &[u8] = include_bytes!("../assets/icon.png");
const LEAST: (f64, f64) = (480.0, 360.0);
const USUAL: (f64, f64) = (1360.0, 860.0);
/// How far a notch of the wheel goes, in the app's pixels.
const NOTCH: f64 = 100.0;

type Screen = softbuffer::Surface<Arc<Window>, Arc<Window>>;

struct Desktop {
    window: Arc<Window>,
    screen: Screen,
    shell: Shell,
    size: (usize, usize),
    has_shown: bool,
    pointer: (f64, f64),
    cursor: Option<Cursor>,
    is_hidden: bool,
    clipboard: Option<Clipboard>,
    has_ime: bool,
    /// Where the input method was told the caret is.
    caret: Option<Rect>,
    /// When something was done in the window that hasn't been shown yet, to tell how long that takes.
    touched: Option<Instant>,
    /// When a key or a button was last pressed.
    pressed: Instant,
    is_traced: bool,
    /// The symbol whose chart was told of last.
    told: String,
}

struct Program {
    proxy: EventLoopProxy<()>,
    fonts: Arc<Fonts>,
    server: Option<std::thread::JoinHandle<std::io::Result<()>>>,
    desktop: Option<Desktop>,
    start: Instant,
    /// Says how long it took to open and closes again, for measuring that.
    is_timed: bool,
}

fn key_of(event: &KeyEvent, mods: Mods) -> Option<Key> {
    let named = match &event.logical_key {
        Pressed::Named(name) => match name {
            NamedKey::Enter => Some(Key::Enter),
            NamedKey::Escape => Some(Key::Escape),
            NamedKey::Tab => Some(Key::Tab),
            NamedKey::Backspace => Some(Key::Backspace),
            NamedKey::Delete => Some(Key::Delete),
            NamedKey::ArrowLeft => Some(Key::Left),
            NamedKey::ArrowRight => Some(Key::Right),
            NamedKey::ArrowUp => Some(Key::Up),
            NamedKey::ArrowDown => Some(Key::Down),
            NamedKey::Home => Some(Key::Home),
            NamedKey::End => Some(Key::End),
            NamedKey::PageUp => Some(Key::PageUp),
            NamedKey::PageDown => Some(Key::PageDown),
            _ => None,
        },
        _ => None,
    };
    if named.is_some() {
        return named;
    }
    let letter = || if let Pressed::Character(c) = &event.logical_key { Some(c.to_string()) } else { None };
    let typed =
        if mods.ctrl || mods.alt { letter() } else { event.text.as_ref().map(ToString::to_string).or_else(letter) };
    typed.filter(|t| !t.chars().any(char::is_control)).map(Key::Text)
}

fn icon_of(cursor: Cursor) -> Option<CursorIcon> {
    Some(match cursor {
        Cursor::Arrow => CursorIcon::Default,
        Cursor::Hand => CursorIcon::Pointer,
        Cursor::Text => CursorIcon::Text,
        Cursor::Cross => CursorIcon::Crosshair,
        Cursor::Grab => CursorIcon::Grab,
        Cursor::Grabbing => CursorIcon::Grabbing,
        Cursor::Move => CursorIcon::Move,
        Cursor::Sideways => CursorIcon::EwResize,
        Cursor::UpDown => CursorIcon::NsResize,
        Cursor::ZoomIn => CursorIcon::ZoomIn,
        Cursor::Hidden => return None,
    })
}

fn window_icon() -> Option<Icon> {
    let image = image::load_from_memory(ICON).ok()?.thumbnail(128, 128).into_rgba8();
    Icon::from_rgba(image.as_raw().clone(), image.width(), image.height()).ok()
}

impl Desktop {
    fn open(events: &ActiveEventLoop, program: &mut Program) -> Result<Desktop, String> {
        let store = crate::store::Store::open(&launch::places().data.join("settings.json"));
        let saved = store.read(WINDOW);
        let side = |key: &str, least: f64, usual: f64| saved.get(key).number().filter(|v| *v >= least).unwrap_or(usual);
        let size = LogicalSize::new(side("width", LEAST.0, USUAL.0), side("height", LEAST.1, USUAL.1));
        // No larger than the screen, less what the desktop has there itself.
        let screen = events.primary_monitor().or_else(|| events.available_monitors().next());
        let size = screen.map_or(size, |m| {
            let most: LogicalSize<f64> = m.size().to_logical(m.scale_factor());
            LogicalSize::new(size.width.min(most.width * 0.95), size.height.min(most.height * 0.9))
        });
        let wanted = Window::default_attributes()
            .with_title("tickr")
            .with_inner_size(size)
            .with_min_inner_size(LogicalSize::new(LEAST.0, LEAST.1))
            .with_maximized(saved.get("maximized").bool() == Some(true))
            .with_window_icon(window_icon());
        #[cfg(target_os = "linux")]
        let wanted = WindowAttributesExtWayland::with_name(wanted, "tickr", "tickr");
        #[cfg(target_os = "linux")]
        let wanted = WindowAttributesExtX11::with_name(wanted, "tickr", "tickr");
        let window = Arc::new(events.create_window(wanted).map_err(|e| e.to_string())?);
        let context = softbuffer::Context::new(window.clone()).map_err(|e| e.to_string())?;
        let screen = softbuffer::Surface::new(&context, window.clone()).map_err(|e| e.to_string())?;
        let served = program.server.take().map(|s| s.join().unwrap_or(Ok(())));
        let proxy = program.proxy.clone();
        let wake = Arc::new(move || {
            // Nobody is there to be woken once the window closes.
            let _ = proxy.send_event(());
        });
        let is_dark = window.theme().unwrap_or(Theme::Dark) == Theme::Dark;
        let mut app = App::new(&launch::places(), program.fonts.clone(), is_dark, wake);
        if let Some(Err(e)) = served {
            app.toast("tickr’s server didn’t start", &e.to_string());
        }
        app.start();
        let mut own = Desktop {
            window,
            screen,
            shell: Shell::new(app),
            size: (0, 0),
            has_shown: false,
            pointer: (0.0, 0.0),
            cursor: None,
            is_hidden: false,
            clipboard: None,
            has_ime: false,
            caret: None,
            touched: None,
            pressed: program.start,
            told: String::new(),
            is_traced: std::env::var("TICKR_TRACE").is_ok_and(|v| !v.is_empty()),
        };
        own.fit();
        Ok(own)
    }

    fn fit(&mut self) {
        let size = self.window.inner_size();
        let (Some(w), Some(h)) = (NonZeroU32::new(size.width), NonZeroU32::new(size.height)) else { return };
        let next = (size.width as usize, size.height as usize);
        if next != self.size && self.screen.resize(w, h).is_ok() {
            self.size = next;
            self.shell.forget_pixels();
        }
        self.shell.resize(self.size, self.window.scale_factor());
        self.window.request_redraw();
    }

    fn at(&self, p: PhysicalPosition<f64>) -> (f64, f64) {
        let scale = self.window.scale_factor();
        (p.x / scale, p.y / scale)
    }

    /// Paints what changed since the picture that is in the screen's next buffer.
    fn paint(&mut self) -> Result<(), softbuffer::SoftBufferError> {
        if self.size.0 == 0 {
            return Ok(());
        }
        let start = Instant::now();
        let mut buffer = self.screen.buffer_mut()?;
        let age = usize::from(buffer.age());
        let changed = self.shell.paint(&mut buffer, age);
        let rect = |b: &Bounds| {
            let side = |from: i32, to: i32| NonZeroU32::new((to - from).max(0) as u32);
            Some(softbuffer::Rect {
                x: b.left as u32,
                y: b.top as u32,
                width: side(b.left, b.right)?,
                height: side(b.top, b.bottom)?,
            })
        };
        // One that is the same has to be shown too: pictures are told apart by how many were shown since.
        let least = Bounds { left: 0, top: 0, right: 1, bottom: 1 };
        let damage: Vec<softbuffer::Rect> = changed.iter().chain([&least]).filter_map(rect).collect();
        self.window.pre_present_notify();
        buffer.present_with_damage(&damage)?;
        if !std::mem::replace(&mut self.has_shown, true) {
            self.watch_outside();
        }
        if self.is_traced {
            self.trace(start);
        }
        Ok(())
    }

    /// Tells how long the last picture took, and when another symbol's chart is on it.
    fn trace(&mut self, start: Instant) {
        let ms = |t: Instant| t.elapsed().as_secs_f64() * 1000.0;
        if let Some(at) = self.touched.take() {
            println!("shown {:.2} ms after it was done, painted in {:.2}", ms(at), ms(start));
        }
        let chart = self.shell.app.active().open_chart();
        if let Some((of, _)) = chart.filter(|(of, bars)| of.symbol != self.told && !bars.is_empty()) {
            println!("chart {} {:.2}", of.symbol, ms(self.pressed));
            self.told = of.symbol.clone();
        }
    }

    /// Now that the window is there, looks for newer versions, and closes it properly when tickr is told to stop.
    fn watch_outside(&self) {
        update::started_well();
        let mail = self.shell.app.mail.clone();
        #[cfg(unix)]
        if let Ok(mut signals) = Signals::new([SIGTERM, SIGINT, SIGHUP]) {
            let mail = mail.clone();
            std::thread::spawn(move || {
                signals.forever().next();
                mail.post(|app: &mut App| app.wants.push(Want::Quit));
            });
        }
        update::keep_looking(move |version| {
            mail.post(move |app: &mut App| {
                app.toast(&format!("tickr {version} is ready"), "It starts the next time you open tickr.");
            });
        });
    }

    fn clipboard(&mut self) -> Option<&mut Clipboard> {
        if self.clipboard.is_none() {
            self.clipboard = Clipboard::new().ok();
        }
        self.clipboard.as_mut()
    }

    /// Does what the app wants of the window. False when it wants to close.
    fn do_wants(&mut self) -> bool {
        for want in self.shell.take_wants() {
            let mut failed = None;
            match want {
                Want::Title(title) => self.window.set_title(&title),
                Want::Copy(words) => failed = Some(self.clipboard().is_some_and(|c| c.set_text(words).is_ok())),
                Want::CopyPicture { width, height, pixels } => {
                    let bytes = pixels.iter().flat_map(|p| [(p >> 16) as u8, (p >> 8) as u8, *p as u8, 255]);
                    let image = ImageData { width, height, bytes: bytes.collect::<Vec<u8>>().into() };
                    failed = Some(self.clipboard().is_some_and(|c| c.set_image(image).is_ok()));
                }
                Want::Paste(then) => {
                    let words = self.clipboard().and_then(|c| c.get_text().ok()).unwrap_or_default();
                    then(&mut self.shell.app, words);
                }
                Want::PasteHere => {
                    if let Some(words) = self.clipboard().and_then(|c| c.get_text().ok()) {
                        self.shell.paste(&words);
                    }
                }
                Want::Restart => {
                    match std::env::current_exe().and_then(|own| std::process::Command::new(own).spawn()) {
                        Ok(_) => std::process::exit(0),
                        Err(e) => self.shell.app.toast("tickr couldn’t start anew", &format!("Open it again: {e}")),
                    }
                }
                Want::Quit => return false,
                _ => {}
            }
            if failed == Some(false) {
                self.shell.app.toast("Couldn’t copy", "The desktop’s clipboard didn’t take it.");
            }
        }
        true
    }

    fn show_cursor(&mut self) {
        let wanted = self.shell.cursor();
        if self.cursor == Some(wanted) {
            return;
        }
        self.cursor = Some(wanted);
        let icon = icon_of(wanted);
        self.window.set_cursor_visible(icon.is_some());
        if let Some(icon) = icon {
            self.window.set_cursor(icon);
        }
    }

    /// Asks for what has to be painted, and how long nothing has to be done.
    fn settle(&mut self) -> ControlFlow {
        if self.shell.work() && !self.is_hidden {
            self.window.request_redraw();
        } else {
            // Nothing came of it that can be seen.
            self.touched = None;
        }
        self.show_cursor();
        let is_typing = self.shell.is_typing();
        if std::mem::replace(&mut self.has_ime, is_typing) != is_typing {
            self.window.set_ime_allowed(is_typing);
        }
        let caret = self.shell.caret_area().filter(|c| self.caret != Some(*c));
        if let Some(c) = caret {
            self.caret = Some(c);
            self.window.set_ime_cursor_area(LogicalPosition::new(c.x, c.y), LogicalSize::new(c.w, c.h));
        }
        self.shell.next().map_or(ControlFlow::Wait, ControlFlow::WaitUntil)
    }

    fn close(&mut self) {
        let is_maximized = self.window.is_maximized();
        let size: LogicalSize<f64> = self.window.inner_size().to_logical(self.window.scale_factor());
        let store = &self.shell.app.store;
        let mut next = if is_maximized { store.read(WINDOW) } else { Json::default() };
        if !matches!(next, Json::Object(_)) {
            next = object! { "width" => size.width.round(), "height" => size.height.round() };
        }
        next.set("maximized", is_maximized);
        store.write(WINDOW, &next);
        self.shell.app.close();
    }
}

impl ApplicationHandler for Program {
    fn resumed(&mut self, events: &ActiveEventLoop) {
        if self.desktop.is_some() {
            return;
        }
        match Desktop::open(events, self) {
            Ok(own) => self.desktop = Some(own),
            Err(e) => {
                eprintln!("tickr couldn’t open its window: {e}");
                events.exit();
            }
        }
    }

    /// Another thread has something for the app, which `about_to_wait` takes.
    fn user_event(&mut self, _: &ActiveEventLoop, (): ()) {}

    fn window_event(&mut self, events: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        let Some(own) = &mut self.desktop else { return };
        let (x, y) = own.pointer;
        if own.is_traced && !matches!(event, WindowEvent::RedrawRequested) {
            own.touched.get_or_insert_with(Instant::now);
            let is_press = |state| state == ElementState::Pressed;
            let is_pressed = match &event {
                WindowEvent::KeyboardInput { event, .. } => is_press(event.state),
                WindowEvent::MouseInput { state, .. } => is_press(*state),
                _ => false,
            };
            if is_pressed {
                own.pressed = Instant::now();
            }
        }
        match event {
            WindowEvent::CloseRequested => return events.exit(),
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => own.fit(),
            WindowEvent::Occluded(is_hidden) => {
                own.is_hidden = is_hidden;
                own.window.request_redraw();
            }
            WindowEvent::RedrawRequested => {
                if let Err(e) = own.paint() {
                    eprintln!("tickr couldn’t show a picture: {e}");
                    own.shell.forget_pixels();
                }
                if std::mem::take(&mut self.is_timed) {
                    println!("shown after {:.1} ms", self.start.elapsed().as_secs_f64() * 1000.0);
                    return events.exit();
                }
            }
            WindowEvent::CursorMoved { position, .. } => {
                own.pointer = own.at(position);
                own.shell.motion(own.pointer.0, own.pointer.1);
            }
            WindowEvent::CursorLeft { .. } => own.shell.leave(),
            WindowEvent::MouseInput { state, button, .. } => {
                let button = match button {
                    MouseButton::Left => Button::Left,
                    MouseButton::Right => Button::Right,
                    MouseButton::Middle => Button::Middle,
                    _ => return,
                };
                if state == ElementState::Pressed {
                    own.shell.press(x, y, button);
                } else {
                    own.shell.release(x, y, button);
                }
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let (dx, dy) = match delta {
                    MouseScrollDelta::LineDelta(dx, dy) => (f64::from(dx) * NOTCH, f64::from(dy) * NOTCH),
                    MouseScrollDelta::PixelDelta(p) => own.at(p),
                };
                own.shell.wheel(x, y, -dx, -dy);
            }
            WindowEvent::ModifiersChanged(mods) => {
                let state = mods.state();
                own.shell.set_mods(Mods {
                    ctrl: state.control_key() || state.super_key(),
                    shift: state.shift_key(),
                    alt: state.alt_key(),
                });
            }
            WindowEvent::KeyboardInput { event, is_synthetic: false, .. } if event.state == ElementState::Pressed => {
                if let Some(key) = key_of(&event, own.shell.mods()) {
                    own.shell.key(&key);
                }
            }
            WindowEvent::Ime(Ime::Preedit(words, _)) => own.shell.compose(&words),
            WindowEvent::Ime(Ime::Commit(words)) => own.shell.commit(&words),
            WindowEvent::Touch(touch) => {
                let (x, y) = own.at(touch.location);
                let phase = match touch.phase {
                    TouchPhase::Started => Phase::Down,
                    TouchPhase::Moved => Phase::Move,
                    TouchPhase::Ended | TouchPhase::Cancelled => Phase::Up,
                };
                own.shell.touch(touch.id, phase, x, y);
            }
            _ => return,
        }
        if !own.do_wants() {
            events.exit();
        }
    }

    fn about_to_wait(&mut self, events: &ActiveEventLoop) {
        let Some(own) = &mut self.desktop else { return };
        let next = own.settle();
        if !own.do_wants() {
            events.exit();
        }
        events.set_control_flow(next);
    }

    fn exiting(&mut self, _: &ActiveEventLoop) {
        if let Some(own) = &mut self.desktop {
            own.close();
        }
    }
}

/// Opens tickr's window and stays until it closes.
pub fn run(start: Instant, is_timed: bool) -> ExitCode {
    launch::mark_first_start();
    let server = Some(std::thread::spawn(launch::start_server));
    let events = match EventLoop::new() {
        Ok(events) => events,
        Err(e) => {
            eprintln!("tickr needs a desktop to open on: {e}");
            return ExitCode::FAILURE;
        }
    };
    let (proxy, fonts) = (events.create_proxy(), Arc::new(Fonts::new()));
    let mut program = Program { proxy, fonts, server, desktop: None, start, is_timed };
    match events.run_app(&mut program) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("tickr stopped: {e}");
            ExitCode::FAILURE
        }
    }
}
