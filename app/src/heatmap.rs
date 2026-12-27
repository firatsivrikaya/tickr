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
use tickr_ui::{Palette, Place, Rect, Span, column, mixed, row, spans, text};

const TILES: usize = 50;
/// What the S&P 500's change is told over: its name, where a tile has its full colour, in percent, and since when it is.
const SPANS: [(&str, f64, &str); 7] = [
    ("1D", FULL, "the last close"),
    ("1W", 6.0, "a week ago"),
    ("1M", 12.0, "a month ago"),
    ("3M", 20.0, "three months ago"),
    ("6M", 30.0, "six months ago"),
    ("YTD", 40.0, "the end of last year"),
    ("1Y", 40.0, "a year ago"),
];
/// Where a tile has its full colour over a day, in percent.
const FULL: f64 = 3.0;
const HEAD: f64 = 16.0;
const AGAIN: Duration = Duration::from_secs(30);
const RETRY: Duration = Duration::from_secs(5);
const FLAT: Color = Color::rgb(0x505057);
const LAY_OUT_EVERY: Duration = Duration::from_secs(60);
const STABLE: [&str; 12] = ["U", "DAI", "EUR", "EURI", "AEUR", "GBP", "TRY", "BRL", "JPY", "AUD", "ZAR", "PAX"];

#[derive(Clone, Debug, PartialEq)]
enum Map {
    Sectors,
    Market(Source),
}

pub struct Heatmap {
    map: Map,
    span: usize,
    /// The sector of each stock, while the map is of those.
    sectors: HashMap<String, String>,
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

/// Each sector in proportion to what its stocks are worth, and in it each stock, under the sector's name where it fits.
struct Block<'a> {
    name: &'a str,
    area: Rect,
    has_name: bool,
    tiles: Vec<(&'a Row, Rect)>,
}

fn sector_blocks<'a>(
    rows: &[&'a Row],
    sectors: &'a HashMap<String, String>,
    width: f64,
    height: f64,
) -> Vec<Block<'a>> {
    let mut all: Vec<(&str, Vec<&Row>)> = Vec::new();
    let mut sorted = rows.to_vec();
    sorted.sort_by(|a, b| b.dollar_volume.total_cmp(&a.dollar_volume));
    for r in sorted {
        let Some(name) = sectors.get(&r.id) else { continue };
        match all.iter_mut().find(|(own, _)| *own == name.as_str()) {
            Some((_, own)) => own.push(r),
            None => all.push((name, vec![r])),
        }
    }
    let worth = |rows: &[&Row]| rows.iter().map(|r| r.dollar_volume).sum::<f64>();
    all.sort_by(|a, b| worth(&b.1).total_cmp(&worth(&a.1)));
    let sizes: Vec<f64> = all.iter().map(|(_, rows)| worth(rows)).collect();
    let areas = squarify(&sizes, width, height);
    let block = |((name, rows), area): ((&'a str, Vec<&'a Row>), Rect)| {
        let has_name = area.h > 4.0 * HEAD && area.w > 60.0;
        let head = if has_name { HEAD } else { 0.0 };
        let sizes: Vec<f64> = rows.iter().map(|r| r.dollar_volume).collect();
        let tiles = squarify(&sizes, (area.w - 2.0).max(0.0), (area.h - head - 2.0).max(0.0));
        let placed = tiles.into_iter().map(|t| Rect { x: area.x + 1.0 + t.x, y: area.y + head + 1.0 + t.y, ..t });
        Block { name, area, has_name, tiles: rows.into_iter().zip(placed).collect() }
    };
    all.into_iter().zip(areas).map(block).collect()
}

/// A sector's own change: that of its stocks together, by what they were worth before it.
fn sector_change<'a>(rows: impl Iterator<Item = &'a Row> + Clone) -> f64 {
    let known = rows.filter(|r| r.change_percent.is_finite());
    let before: f64 = known.clone().map(|r| r.dollar_volume / (1.0 + r.change_percent / 100.0)).sum();
    (known.map(|r| r.dollar_volume).sum::<f64>() / before - 1.0) * 100.0
}

fn change_words(change: f64) -> String {
    if !change.is_finite() {
        return "–".to_string();
    }
    format!("{}{}", if change == 0.0 { "+" } else { "" }, percent(change))
}

pub fn tile_color(p: &Palette, change: f64, full: f64) -> Color {
    let share = (change.abs() / full).min(1.0).powf(0.7);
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
            self.shown = match &self.map {
                Map::Sectors => self.rows.keys().cloned().collect(),
                Map::Market(source) => chosen(&self.rows, source, &self.stock_tokens),
            };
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
        let what = match self.map {
            Map::Sectors => format!("Sized by market value; color is the change since {}.", SPANS[self.span].2),
            Map::Market(Source::Stocks) => {
                "Most active stocks, sized by today’s dollar volume; colour is the change from the last close."
                    .to_string()
            }
            Map::Market(Source::Perpetuals) => {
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
        let room = width - 32.0;
        let is_sectors = self.map == Map::Sectors;
        let full = if is_sectors { SPANS[self.span].1 } else { FULL };
        let blocks = if is_sectors { sector_blocks(&rows, &self.sectors, room, height) } else { Vec::new() };
        let tile = |(r, at): (&Row, Rect)| {
            let (size, lines) = tile_text(at.w, at.h);
            let price = format_price(r.price, price_precision(r.price));
            let share = change_words(r.change_percent);
            let full_name = r.name.as_ref().filter(|_| is_sectors).map_or(String::new(), |n| format!("{n} · "));
            let white = Color::rgb(0xff_ff_ff);
            let words = [
                text(r.base.clone()).bold().size(size),
                text(share.clone()).size((size * 0.75).max(11.0)),
                text(price.clone()).size((size * 0.6).max(11.0)).color(white.faded(0.8)),
            ];
            let heights = [size, (size * 0.75).max(11.0), (size * 0.6).max(11.0)];
            let words = words.into_iter().zip(heights).take(lines);
            let words = words.map(|(w, height)| w.to_middle().line_height(height * 1.2));
            let id = r.id.clone();
            column()
                .along(tickr_ui::Along::Center)
                .pad_xy(4.0, 0.0)
                .back(tile_color(p, r.change_percent, full))
                .ring(p.panel)
                .color(white)
                .figures()
                .children(words)
                .hint(format!("{full_name}{}  {price}  {share}", r.ticker))
                .press(act(move |app| {
                    app.close_dialog();
                    app.select_symbol(&id);
                }))
                .place(Place::Inset([Some(at.x), Some(at.y), Some(room - at.right()), Some(height - at.bottom())]))
        };
        let name = |b: &Block| {
            let change = change_words(sector_change(b.tiles.iter().map(|(r, _)| *r)));
            let words = vec![Span::new(b.name.to_string()).bold(), Span::new(format!(" {change}")).color(p.muted)];
            let (at, right) = (b.area, room - b.area.right());
            let place = Place::Inset([Some(at.x + 1.0), Some(at.y), Some(right + 1.0), Some(height - at.y - HEAD)]);
            spans(words).size(11.0).figures().place(place)
        };
        let names: Vec<View> = blocks.iter().filter(|b| b.has_name).map(name).collect();
        let tiles: Vec<View> = if is_sectors {
            blocks.into_iter().flat_map(|b| b.tiles).map(tile).collect()
        } else {
            let sizes: Vec<f64> = rows.iter().map(|r| r.dollar_volume).collect();
            rows.iter().copied().zip(squarify(&sizes, room, height)).map(tile).collect()
        };
        let maps = vec![
            (Map::Market(Source::Coins), "Crypto".to_string()),
            (Map::Market(Source::Perpetuals), "Crypto perps".to_string()),
            (Map::Sectors, "S&P 500 by sector".to_string()),
            (Map::Market(Source::Stocks), "Most active US stocks".to_string()),
        ];
        let map = select(p, "heat:source", maps, &self.map, App::follow_heatmap);
        let spans = SPANS.iter().enumerate().map(|(k, s)| (k, s.0.to_string())).collect();
        let span = select(p, "heat:span", spans, &self.span, |app, span| {
            app.with(|d: &mut Heatmap, _| d.span = span);
            app.follow_heatmap(Map::Sectors);
        });
        let foot = row()
            .gap(8.0)
            .child(map.height(28.0).size(12.0))
            .maybe(is_sectors.then(|| span.height(28.0).size(12.0)))
            .child(text(self.note()).size(12.0).color(p.muted).grow().shrink())
            .child(button(p, "Close", act(App::close_dialog)).ring(p.border));
        dialog(p, width)
            .pad(16.0)
            .gap(10.0)
            .child(title("Market heatmap"))
            .child(column().height(height).children(names).children(tiles))
            .child(foot)
    }

    fn top(&self) -> Option<f64> {
        Some(32.0)
    }
}

fn sector_row(id: String, r: &Json) -> Option<Row> {
    let ticker = r.get("s").text()?.to_string();
    let size = r.get("size").number()?;
    Some(Row {
        id,
        base: ticker.clone(),
        ticker,
        quote: r.get("x").text()?.to_string(),
        price: r.get("p").number()?,
        change: f64::NAN,
        change_percent: r.get("ch").number().unwrap_or(f64::NAN),
        high: f64::NAN,
        low: f64::NAN,
        quote_volume: size,
        dollar_volume: size,
        gap: f64::NAN,
        times_usual: f64::NAN,
        name: r.get("n").text().map(str::to_string),
        lists: Vec::new(),
        is_of_stock: false,
    })
}

impl App {
    pub fn open_heatmap(&mut self) {
        let map = match self.heat_source() {
            Source::Stocks => Map::Sectors,
            source => Map::Market(source),
        };
        self.open(Heatmap {
            map: map.clone(),
            span: 0,
            sectors: HashMap::new(),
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
        self.follow_heatmap(map);
    }

    fn follow_heatmap(&mut self, map: Map) {
        let screen = match map {
            Map::Sectors => None,
            Map::Market(Source::Stocks) => Some(Screen::Stocks),
            Map::Market(Source::Perpetuals) => Some(Screen::Perpetuals),
            Map::Market(_) => Some(Screen::Coins),
        };
        let begun = self.with(|d: &mut Heatmap, _| {
            d.turn += 1;
            // Over another span the tiles stay until theirs are here.
            if d.map != map {
                d.rows.clear();
                d.shown.clear();
            }
            (d.map, d.link) = (map, Link::Connecting);
            (d.laid_out, d.as_of) = (None, None);
            (d.turn, std::mem::take(&mut d.following))
        });
        let Some((turn, before)) = begun else { return };
        drop(before);
        let Some(screen) = screen else {
            self.load_sectors(turn);
            return;
        };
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

    /// Asks for the S&P 500, and again every while for as long as the map shows it.
    fn load_sectors(&mut self, turn: u64) {
        let is_shown = |d: &mut Heatmap, _: &mut App| (d.turn == turn).then_some(d.span);
        let Some(span) = self.with(is_shown).flatten() else { return };
        let server = self.markets.server.clone();
        self.mail.ask(
            move || server.json(&format!("/api/sp500?span={}", SPANS[span].0)),
            move |app, found| {
                let wait = if found.is_ok() { AGAIN } else { RETRY };
                app.with(|d: &mut Heatmap, _| {
                    if d.turn != turn {
                        return;
                    }
                    let Ok(found) = found else {
                        d.link = Link::Closed;
                        return;
                    };
                    let rows = found.get("rows").list();
                    let id = |r: &Json| Some(format!("{}:{}", r.get("x").text()?, r.get("s").text()?));
                    let sector = |r: &Json| Some((id(r)?, r.get("sector").text()?.to_string()));
                    d.sectors = rows.iter().filter_map(sector).collect();
                    d.rows = rows.iter().filter_map(|r| Some((id(r)?, sector_row(id(r)?, r)?))).collect();
                    let number = |key: &str| found.get(key).number().unwrap_or(0.0) as i64;
                    d.as_of = Some(AsOf { time: number("asOf"), minutes_late: number("delayedMinutes") });
                    (d.link, d.laid_out) = (Link::Open, None);
                    d.lay_out();
                });
                app.later(wait, move |app| app.load_sectors(turn));
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tickr_base::object;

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
    fn a_sector_has_room_by_its_worth_and_changes_by_what_it_was_worth() {
        let stock = |ticker: &str, size: f64, change: f64| {
            let r = object! { "s" => ticker, "x" => "NYSE", "n" => ticker, "size" => size, "p" => 1.0, "ch" => change };
            sector_row(format!("NYSE:{ticker}"), &r).expect("a row")
        };
        let rows = [stock("A", 10.0, 0.0), stock("B", 200.0, 100.0), stock("C", 300.0, 0.0)];
        let sector = |id: &str, name: &str| (format!("NYSE:{id}"), name.to_string());
        let sectors = HashMap::from([sector("A", "Energy"), sector("B", "Technology"), sector("C", "Technology")]);
        let blocks = sector_blocks(&rows.iter().collect::<Vec<_>>(), &sectors, 800.0, 500.0);
        let tickers = |b: &Block| b.tiles.iter().map(|(r, _)| r.ticker.clone()).collect::<Vec<_>>().join(",");
        assert_eq!(
            (blocks[0].name, tickers(&blocks[0]), tickers(&blocks[1])),
            ("Technology", "C,B".into(), "A".into())
        );
        assert!((blocks[0].area.w * blocks[0].area.h - 500.0 / 510.0 * 400_000.0).abs() < 1e-6);
        let is_inside = |b: &Block, t: &Rect| t.y > b.area.y + 15.0 && t.right() <= b.area.right();
        assert!(blocks[0].tiles.iter().all(|(_, t)| is_inside(&blocks[0], t)));
        assert!((sector_change(rows[1..].iter()) - 25.0).abs() < 1e-9 && sector_change(rows[..0].iter()).is_nan());
    }

    #[test]
    fn words_are_left_out_where_they_would_be_too_small() {
        assert_eq!(tile_text(200.0, 200.0), (28.0, 3));
        assert_eq!(tile_text(60.0, 45.0), (15.0, 2));
        assert_eq!(tile_text(48.0, 20.0), (12.0, 1));
        assert_eq!(tile_text(20.0, 20.0).1, 0);
    }
}
