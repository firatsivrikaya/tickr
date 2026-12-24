//! The biggest symbols of a market as tiles: sized by what was traded, coloured by how far they moved.

use crate::act::act;
use crate::app::{App, Dialog};
use crate::money::percent;
use crate::screener::Source;
use crate::widgets::{View, button, dialog, select, title};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tickr_base::color::Color;
use tickr_base::json::Json;
use tickr_base::number::{format_price, price_precision};
use tickr_client::markets::Screen;
use tickr_feed::screen::{AsOf, Row, Screened};
use tickr_feed::{Following, Link};
use tickr_ui::{Palette, Place, Rect, column, mixed, row, text};

const TILES: usize = 50;
/// Where a tile has its full colour, in percent.
const FULL: f64 = 3.0;
const FLAT: Color = Color::rgb(0x505057);
const LAY_OUT_EVERY: Duration = Duration::from_secs(60);
const STABLE: [&str; 12] = ["U", "DAI", "EUR", "EURI", "AEUR", "GBP", "TRY", "BRL", "JPY", "AUD", "ZAR", "PAX"];

pub struct Heatmap {
    source: Source,
    rows: HashMap<String, Row>,
    /// Coins that stand for a stock, which aren't coins to compare with others.
    stock_tokens: HashSet<String>,
    shown: Vec<String>,
    laid_out: Option<Instant>,
    link: Link,
    as_of: Option<AsOf>,
    turn: u64,
    following: Following,
}

/// The rows a map shows, the biggest first.
fn chosen(rows: &HashMap<String, Row>, source: &Source, tokens: &HashSet<String>) -> Vec<String> {
    let is_stable = |base: &str| base.contains("USD") || STABLE.contains(&base);
    let fits = |r: &&Row| {
        r.dollar_volume > 0.0
            && match source {
                Source::Stocks => r.lists.iter().any(|l| l == "active"),
                Source::Perpetuals => r.quote == "USDT" && !is_stable(&r.base) && !r.is_of_stock,
                _ => r.quote == "USDT" && !is_stable(&r.base) && !tokens.contains(&r.base),
            }
    };
    let mut found: Vec<&Row> = rows.values().filter(fits).collect();
    found.sort_by(|a, b| b.dollar_volume.total_cmp(&a.dollar_volume).then_with(|| a.id.cmp(&b.id)));
    found.into_iter().take(TILES).map(|r| r.id.clone()).collect()
}

/// How far from a square the worst of some tiles along a side is.
fn worst((sum, least, most): (f64, f64, f64), side: f64) -> f64 {
    let s = side * side;
    (s * most / (sum * sum)).max(sum * sum / (s * least))
}

/// Tiles with areas in proportion to values that go from the largest to the smallest, as near to squares as that order
/// allows (Bruls, Huizing and van Wijk).
pub fn squarify(values: &[f64], width: f64, height: f64) -> Vec<Rect> {
    let total: f64 = values.iter().sum();
    if total <= 0.0 || width <= 0.0 || height <= 0.0 {
        return vec![Rect::default(); values.len()];
    }
    let areas: Vec<f64> = values.iter().map(|v| v / total * width * height).collect();
    let mut room = Rect { x: 0.0, y: 0.0, w: width, h: height };
    let mut out = Vec::with_capacity(values.len());
    while out.len() < areas.len() {
        let from = out.len();
        let side = room.w.min(room.h);
        let mut own = (areas[from], areas[from], areas[from]);
        let mut end = from + 1;
        while let Some(a) = areas.get(end) {
            let next = (own.0 + a, own.1.min(*a), own.2.max(*a));
            if worst(next, side) > worst(own, side) {
                break;
            }
            own = next;
            end += 1;
        }
        let thick = own.0 / side;
        let is_wide = room.w >= room.h;
        let mut along = 0.0;
        for a in &areas[from..end] {
            let long = a / thick;
            out.push(if is_wide {
                Rect { x: room.x, y: room.y + along, w: thick, h: long }
            } else {
                Rect { x: room.x + along, y: room.y, w: long, h: thick }
            });
            along += long;
        }
        if is_wide {
            (room.x, room.w) = (room.x + thick, room.w - thick);
        } else {
            (room.y, room.h) = (room.y + thick, room.h - thick);
        }
    }
    out
}

pub fn tile_color(p: &Palette, change: f64) -> Color {
    let share = (change.abs() / FULL).min(1.0).powf(0.7);
    mixed(FLAT, if change >= 0.0 { p.up } else { p.down }, if share.is_finite() { share } else { 0.0 })
}

/// How large a tile's words are, and how many lines of them fit.
pub fn tile_text(width: f64, height: f64) -> (f64, usize) {
    let size = (width / 4.0).min(height / 3.0).min(28.0);
    if size >= 14.0 {
        return (size, if height >= size * 1.3 + 32.0 { 3 } else { 2 });
    }
    let name = (width / 4.0).min(height / 1.5).min(14.0);
    if name >= 11.0 { (name, 1) } else { (11.0, 0) }
}

impl Heatmap {
    fn size(app: &App) -> (f64, f64) {
        ((app.size.0 - 32.0).min(1100.0), (app.size.1 * 0.92 - 130.0).min(620.0))
    }

    fn lay_out(&mut self) {
        if self.laid_out.is_none_or(|at| at.elapsed() >= LAY_OUT_EVERY) {
            self.shown = chosen(&self.rows, &self.source, &self.stock_tokens);
            self.laid_out = (!self.shown.is_empty()).then(Instant::now);
        }
    }

    fn note(&self) -> String {
        if self.link == Link::Closed {
            return "Can’t reach the market data. Retrying…".to_string();
        }
        if self.shown.is_empty() {
            return "Loading…".to_string();
        }
        let late = self.as_of.map_or(0, |a| a.minutes_late);
        let late = if late > 0 { format!(" Delayed {late} min.") } else { String::new() };
        let count = self.shown.len();
        let what = match self.source {
            Source::Stocks => {
                "Most active stocks, sized by today’s dollar volume; colour is the change from the last close."
                    .to_string()
            }
            Source::Perpetuals => {
                format!("Top {count} coin perpetuals, sized by 24h volume; colour is the 24h change.")
            }
            _ => format!("Top {count} coins, sized by 24h volume; colour is the 24h change."),
        };
        what + &late
    }
}

impl Dialog for Heatmap {
    fn view(&self, app: &App) -> View {
        let p = &app.palette;
        let (width, height) = Heatmap::size(app);
        let rows: Vec<&Row> = self.shown.iter().filter_map(|id| self.rows.get(id)).collect();
        let sizes: Vec<f64> = rows.iter().map(|r| r.dollar_volume).collect();
        let room = width - 32.0;
        let tile = |(r, at): (&&Row, Rect)| {
            let (size, lines) = tile_text(at.w, at.h);
            let price = format_price(r.price, price_precision(r.price));
            let sign = if r.change_percent == 0.0 { "+" } else { "" };
            let share = format!("{sign}{}", percent(r.change_percent));
            let white = Color::rgb(0xff_ff_ff);
            let words = [
                text(r.base.clone()).bold().size(size),
                text(share.clone()).size((size * 0.75).max(11.0)),
                text(price.clone()).size((size * 0.6).max(11.0)).color(white.faded(0.8)),
            ];
            let words = words.into_iter().take(lines).map(|w| w.to_middle().line_height(size * 1.15));
            let id = r.id.clone();
            column()
                .along(tickr_ui::Along::Center)
                .pad_xy(4.0, 0.0)
                .back(tile_color(p, r.change_percent))
                .ring(p.panel)
                .color(white)
                .figures()
                .children(words)
                .hint(format!("{}  {price}  {share}", r.ticker))
                .press(act(move |app| {
                    app.close_dialog();
                    app.select_symbol(&id);
                }))
                .place(Place::Inset([Some(at.x), Some(at.y), Some(room - at.right()), Some(height - at.bottom())]))
        };
        let tiles = rows.iter().zip(squarify(&sizes, room, height)).map(tile);
        let sources = vec![
            (Source::Coins, "Crypto".to_string()),
            (Source::Perpetuals, "Crypto perps".to_string()),
            (Source::Stocks, "US stocks".to_string()),
        ];
        let source = select(p, "heat:source", sources, &self.source, App::follow_heatmap);
        let foot = row()
            .gap(8.0)
            .child(source.height(28.0).size(12.0))
            .child(text(self.note()).size(12.0).color(p.muted).grow().shrink())
            .child(button(p, "Close", act(App::close_dialog)).ring(p.border));
        dialog(p, width)
            .pad(16.0)
            .gap(10.0)
            .child(title("Market heatmap"))
            .child(column().height(height).children(tiles))
            .child(foot)
    }

    fn top(&self) -> Option<f64> {
        Some(32.0)
    }
}

impl App {
    pub fn open_heatmap(&mut self) {
        let source = self.heat_source();
        self.open(Heatmap {
            source: source.clone(),
            rows: HashMap::new(),
            stock_tokens: HashSet::new(),
            shown: Vec::new(),
            laid_out: None,
            link: Link::Connecting,
            as_of: None,
            turn: 0,
            following: Following::none(),
        });
        let server = self.markets.server.clone();
        self.mail.ask(
            move || server.json("/api/crypto/stock-tokens").unwrap_or_default(),
            |app, all: Json| {
                app.with(|d: &mut Heatmap, _| {
                    d.stock_tokens = all.list().iter().filter_map(|t| t.text().map(str::to_string)).collect();
                    d.laid_out = None;
                    d.lay_out();
                });
            },
        );
        self.follow_heatmap(source);
    }

    fn follow_heatmap(&mut self, source: Source) {
        let screen = match source {
            Source::Stocks => Screen::Stocks,
            Source::Perpetuals => Screen::Perpetuals,
            _ => Screen::Coins,
        };
        let begun = self.with(|d: &mut Heatmap, _| {
            d.turn += 1;
            (d.source, d.link) = (source, Link::Connecting);
            d.rows.clear();
            d.shown.clear();
            (d.laid_out, d.as_of) = (None, None);
            (d.turn, std::mem::take(&mut d.following))
        });
        let Some((turn, before)) = begun else { return };
        drop(before);
        enum Came {
            Rows(Vec<Row>, Option<AsOf>),
            State(Link),
        }
        let heard = self.mail.gather(move |app, all: Vec<Came>| {
            app.with(|d: &mut Heatmap, _| {
                if d.turn != turn {
                    return;
                }
                for came in all {
                    match came {
                        Came::State(link) => d.link = link,
                        Came::Rows(rows, as_of) => {
                            d.rows.extend(rows.into_iter().map(|r| (r.id.clone(), r)));
                            d.as_of = as_of.or(d.as_of);
                        }
                    }
                }
                d.lay_out();
            });
        });
        let on = move |came: Screened| match came {
            Screened::State(link) => heard(Came::State(link)),
            Screened::Rows(rows, None, as_of) => heard(Came::Rows(rows.values().cloned().collect(), as_of)),
            Screened::Rows(rows, Some(changed), as_of) => {
                heard(Came::Rows(changed.iter().filter_map(|id| rows.get(id)).cloned().collect(), as_of));
            }
        };
        let following = self.markets.screen(screen, Arc::new(on));
        self.with(|d: &mut Heatmap, _| d.following = following);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiles_fill_the_room_in_proportion() {
        let values = [6.0, 6.0, 4.0, 3.0, 2.0, 2.0, 1.0];
        let tiles = squarify(&values, 600.0, 400.0);
        for (v, t) in values.iter().zip(&tiles) {
            assert!((t.w * t.h - v / 24.0 * 240_000.0).abs() < 1e-6);
            assert!(t.x >= -1e-9 && t.right() <= 600.0 + 1e-6 && t.bottom() <= 400.0 + 1e-6);
        }
        // The example of the paper: the first two stand over one another on the left.
        assert_eq!((tiles[0].w, tiles[0].h, tiles[1].y), (300.0, 200.0, 200.0));
        assert_eq!(squarify(&[0.0], 10.0, 10.0), [Rect::default()]);
    }

    #[test]
    fn words_are_left_out_where_they_would_be_too_small() {
        assert_eq!(tile_text(200.0, 200.0), (28.0, 3));
        assert_eq!(tile_text(60.0, 45.0), (15.0, 2));
        assert_eq!(tile_text(48.0, 20.0), (12.0, 1));
        assert_eq!(tile_text(20.0, 20.0).1, 0);
    }
}
