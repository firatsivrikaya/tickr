//! How charts look and what they show, tried out at once and taken back when the dialog is cancelled.

use crate::act::act;
use crate::app::{App, Dialog, on};
use crate::prompt::color_button;
use crate::settings::{Settings, ZoneChoice};
use crate::widgets::{View, button, check, dialog, foot, primary, select, title};
use tickr_chart::look::{Dash, Look, Part, Picked};
use tickr_feed::failover::Mode;
use tickr_ui::{Place, column, row, scroll, text};

struct ChartForm {
    before: Box<Settings>,
}

type Toggle = fn(&mut Settings, bool);

impl ChartForm {
    fn cancel(&mut self, app: &mut App) {
        let before = self.before.clone();
        app.change_look(|s| {
            s.look = before.look;
            s.countdown = before.countdown;
            s.events = before.events;
            s.holding_line = before.holding_line;
            s.trade_marks = before.trade_marks;
            s.liquidations = before.liquidations;
            s.lifts_drawing = before.lifts_drawing;
            s.zone = before.zone;
            s.has_system_font = before.has_system_font;
            s.crypto_source = before.crypto_source;
        });
        app.close_dialog();
    }
}

impl Dialog for ChartForm {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let s = &app.settings;
        let swatch = |part: Part| {
            color_button(p, s.look.shown(s.is_dark, part), move |app, color| {
                app.change_look(|s| {
                    let own = if s.is_dark { &mut s.look.dark } else { &mut s.look.light };
                    own.set(part, Some(color));
                });
            })
        };
        let head =
            |name: &'static str| row().pads(6.0, 0.0, 0.0, 0.0).child(text(name).size(12.0).bold().color(p.muted));
        let line = |name: &'static str, views: Vec<View>| {
            let views = row().gap(6.0).children(views);
            row().height(30.0).child(text(name).color(p.muted).grow()).child(views)
        };
        let tick = |name: &'static str, is_on: bool, set: Toggle| {
            check(p, name, is_on, move |app, on| app.change_look(|s| set(s, on))).height(26.0)
        };
        let dashes = [(Dash::Solid, "Solid"), (Dash::Dashed, "Dashed"), (Dash::Dotted, "Dotted")];
        let dashes = dashes.map(|(d, name)| (d, name.to_string())).to_vec();
        let crosshair = select(p, "look:crosshair", dashes, &s.look.crosshair, |app, dash| {
            app.change_look(|s| s.look.crosshair = dash);
        });
        let zones = [(ZoneChoice::Exchange, "Exchange"), (ZoneChoice::Local, "Local"), (ZoneChoice::Utc, "UTC")];
        let zones = zones.map(|(z, name)| (z, name.to_string())).to_vec();
        let zone = select(p, "look:zone", zones, &s.zone, |app, zone| app.change_look(|s| s.zone = zone));
        let fonts = vec![(false, "Inter".to_string()), (true, "System font".to_string())];
        let font = select(p, "look:font", fonts, &s.has_system_font, |app, own| {
            app.change_look(|s| s.has_system_font = own);
        });
        let sources = [(Mode::Auto, "Auto"), (Mode::Primary, "Binance"), (Mode::Backup, "OKX")];
        let sources = sources.map(|(m, name)| (m, name.to_string())).to_vec();
        let source = select(p, "look:source", sources, &s.crypto_source, |app, mode| {
            app.change_look(|s| s.crypto_source = mode);
        });
        let grid = |tick: View, part: Part| row().height(30.0).child(tick.grow()).child(swatch(part));
        let keys = button(p, "Alpaca keys…", act(App::open_keys)).width(128.0).ring(p.border);
        let body = column()
            .gap(4.0)
            .pads(0.0, 10.0, 0.0, 0.0)
            .child(head("Candles"))
            .child(line("Body", vec![swatch(Part::BodyUp), swatch(Part::BodyDown)]))
            .child(line("Borders", vec![swatch(Part::BorderUp), swatch(Part::BorderDown)]))
            .child(line("Wicks", vec![swatch(Part::WickUp), swatch(Part::WickDown)]))
            .child(head("Canvas"))
            .child(line("Background", vec![swatch(Part::Background)]))
            .child(grid(
                tick("Vertical grid lines", s.look.vertical_grid, |s, on| s.look.vertical_grid = on),
                Part::VerticalGrid,
            ))
            .child(grid(
                tick("Horizontal grid lines", s.look.horizontal_grid, |s, on| s.look.horizontal_grid = on),
                Part::HorizontalGrid,
            ))
            .child(line("Crosshair", vec![crosshair.height(28.0).width(100.0), swatch(Part::Crosshair)]))
            .child(head("Price scale"))
            .child(tick("Last price line", s.look.price_line, |s, on| s.look.price_line = on))
            .child(tick("Symbol name on the last price", s.look.symbol_label, |s, on| s.look.symbol_label = on))
            .child(tick("Countdown to bar close", s.countdown, |s, on| s.countdown = on))
            .child(tick("Previous day’s close", s.look.previous_close, |s, on| s.look.previous_close = on))
            .child(tick("High and low on screen", s.look.high_low, |s, on| s.look.high_low = on))
            .child(tick("Plus button at the crosshair", s.look.plus_button, |s, on| s.look.plus_button = on))
            .child(head("On the chart"))
            .child(tick("Earnings, dividends and splits", s.events, |s, on| s.events = on))
            .child(tick("Holding average", s.holding_line, |s, on| s.holding_line = on))
            .child(tick("Trade marks", s.trade_marks, |s, on| s.trade_marks = on))
            .child(tick("Liquidations on perpetuals", s.liquidations, |s, on| s.liquidations = on))
            .child(head("General"))
            .child(line("Time zone", vec![zone.height(28.0).width(128.0)]))
            .child(line("Font", vec![font.height(28.0).width(128.0)]))
            .child(line("Crypto data", vec![source.height(28.0).width(128.0)]))
            .child(line("US stock data", vec![keys]))
            .child(tick("Draw above the finger", s.lifts_drawing, |s, on| s.lifts_drawing = on));
        let reset = act(|app: &mut App| {
            app.change_look(|s| {
                let (dark, light) = (s.look.dark, s.look.light);
                s.look = Look { dark, light, ..Look::default() };
                *(if s.is_dark { &mut s.look.dark } else { &mut s.look.light }) = Picked::default();
            });
        });
        let cancel = on(|d: &mut ChartForm, app| d.cancel(app));
        let save = act(|app: &mut App| {
            app.close_dialog();
            app.persist();
        });
        let buttons = vec![button(p, "Cancel", cancel), primary(p, "Save", save)];
        dialog(p, 330.0)
            .pad(16.0)
            .gap(10.0)
            .child(title("Chart settings"))
            .child(column().most_height((app.size.1 - 190.0).max(200.0)).child(scroll("look", body)))
            .child(foot(Some(button(p, "Reset look", reset)), buttons))
    }

    fn key(&mut self, app: &mut App, key: &tickr_ui::Key, _mods: tickr_ui::Mods) -> bool {
        if *key == tickr_ui::Key::Escape {
            self.cancel(app);
            return true;
        }
        false
    }

    /// Beside the chart, so that what changes can be seen.
    fn place(&self) -> Option<Place> {
        Some(Place::Inset([None, Some(56.0), Some(12.0), None]))
    }
}

impl App {
    /// Whether looks are tried out, which needs an unshaded view of the charts.
    pub fn is_trying_looks(&self) -> bool {
        self.is_open::<ChartForm>()
    }

    pub fn open_chart_settings(&mut self) {
        let before = Box::new(self.settings.clone());
        self.open(ChartForm { before });
    }

    /// Changes how charts look, and shows it on all of them.
    fn change_look(&mut self, change: impl FnOnce(&mut Settings)) {
        let was = self.settings.clone();
        change(&mut self.settings);
        let s = self.settings.clone();
        if s.has_system_font != was.has_system_font {
            self.fonts.use_system(s.has_system_font);
            self.wants.push(crate::app::Want::Repaint);
        }
        if s.crypto_source != was.crypto_source {
            self.markets.crypto.set_mode(s.crypto_source);
        }
        if (s.holding_line, s.trade_marks) != (was.holding_line, was.trade_marks) {
            self.show_trades();
        }
        let ids: Vec<u64> = self.panes.iter().map(|p| p.id).collect();
        for id in ids {
            self.prepare(id);
            if s.events != was.events {
                self.load_events(id, s.events);
            }
            if s.liquidations != was.liquidations {
                self.follow_liquidations(id, s.liquidations);
            }
        }
    }
}
