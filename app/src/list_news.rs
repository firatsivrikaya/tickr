//! The news on every symbol of a list, on one page.

use crate::act::act;
use crate::app::{App, Dialog, Want, on};
use crate::info::story_view;
use crate::performance::name_of;
use crate::store::LIST_NEWS;
use crate::widgets::{View, button, check, dialog, input, note, select, title};
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;
use tickr_base::date::{Date, MINUTE, Time};
use tickr_base::number::fixed;
use tickr_base::object;
use tickr_base::zone::{Zone, format_time};
use tickr_client::company::Story;
use tickr_feed::time::now;
use tickr_feed::{Feed, FeedError, Following};
use tickr_market::phase::Ticker;
use tickr_market::symbol::news_ticker;
use tickr_shared::news_alert::{MOST_COMPANIES, has_word, words_in};
use tickr_ui::{Palette, column, list, row, scroll, text};

const WORDS: &str = "news:words";
const STORIES: &str = "news:stories";
const LOOK: Duration = Duration::from_millis(250);
const KEPT: Time = 2 * MINUTE;
/// How many pages in a row load by themselves while a filter leaves nothing to show of them.
const MOST_UNSEEN: usize = 5;

#[derive(Default)]
pub struct ListNews {
    list: String,
    words: String,
    has_roundups: bool,
    /// The symbols by what the news calls them.
    names: Vec<(String, String)>,
    prices: HashMap<String, f64>,
    /// The newest first.
    stories: Vec<Story>,
    has_older: bool,
    is_loading: bool,
    asked: Time,
    failure: Option<String>,
    unseen: usize,
    /// Rises with every list chosen, so that what comes for an earlier one doesn't count.
    turn: u64,
    /// Set as the end of the page comes into sight.
    is_at_end: Rc<Cell<bool>>,
    following: Following,
}

/// Several symbols can share a name in the news: a coin and its perpetual do.
fn names_of(symbols: &[String]) -> Vec<(String, String)> {
    let mut seen = HashSet::new();
    let name = |s: &String| news_ticker(s).filter(|name| seen.insert(name.clone())).map(|name| (name, s.clone()));
    symbols.iter().filter_map(name).collect()
}

impl ListNews {
    fn shows(&self, s: &Story, words: &[&str]) -> bool {
        (self.has_roundups || s.symbols.len() <= MOST_COMPANIES)
            && (words.is_empty() || has_word(&format!("{} {}", s.headline, s.summary), words))
    }

    fn shown(&self) -> Vec<&Story> {
        let words = words_in(&self.words);
        self.stories.iter().filter(|s| self.shows(s, &words)).collect()
    }

    fn take(&mut self, found: Vec<Story>, has_more: bool, is_older: bool) {
        let known: HashSet<i64> = self.stories.iter().map(|s| s.id).collect();
        // After a long time away the newest page may not reach back to what is here, which would leave a gap.
        let is_apart = !is_older && has_more && !found.iter().any(|s| known.contains(&s.id));
        let is_first = self.stories.is_empty() || is_apart;
        if is_apart {
            self.stories.clear();
        }
        let before = self.stories.len();
        self.stories.extend(found.into_iter().filter(|s| is_apart || !known.contains(&s.id)));
        self.stories.sort_by_key(|s| std::cmp::Reverse((s.time, s.id)));
        if is_older || is_first {
            self.has_older = has_more && self.stories.len() > before;
        }
    }
}

impl App {
    pub fn open_list_news(&mut self) {
        let list = self.settings.active_list.clone();
        self.open_news_of(&list);
    }

    pub fn open_news_of(&mut self, list: &str) {
        let has_roundups = self.store.read(LIST_NEWS).get("roundups").bool() == Some(true);
        self.open(ListNews { list: list.to_string(), has_roundups, ..ListNews::default() });
        self.fill_news();
        self.watch_news();
    }

    /// Begins with the chosen list.
    fn fill_news(&mut self) {
        let lists = self.table_lists();
        self.with(|own: &mut ListNews, app| {
            let chosen = lists.iter().find(|l| l.0 == own.list).or(lists.first());
            own.list = chosen.map(|l| l.0.clone()).unwrap_or_default();
            own.names = chosen.map_or(Vec::new(), |l| names_of(&l.2));
            own.turn += 1;
            own.stories.clear();
            (own.has_older, own.is_loading, own.failure, own.unseen) = (false, false, None, 0);
            let followed: Vec<String> = own.names.iter().map(|n| n.1.clone()).collect();
            for symbol in &followed {
                if let Some(t) = app.panels.quote(symbol) {
                    own.prices.insert(symbol.clone(), t.change_percent);
                }
            }
            let heard = app.mail.gather(|app, all: Vec<Ticker>| {
                app.with(|own: &mut ListNews, _| {
                    own.prices.extend(all.into_iter().map(|t| (t.symbol, t.change_percent)));
                });
            });
            own.following =
                if followed.is_empty() { Following::none() } else { app.markets.tickers(&followed, Arc::new(heard)) };
            app.keep_news(own);
        });
        self.wants.push(Want::ScrollTo(STORIES, 0.0));
        self.load_news_page(false);
    }

    fn keep_news(&mut self, own: &ListNews) {
        self.store.write(LIST_NEWS, &object! { "list" => own.list.as_str(), "roundups" => own.has_roundups });
        self.save_soon();
    }

    fn load_news_page(&mut self, is_older: bool) {
        self.with(|own: &mut ListNews, app| {
            if own.is_loading || own.names.is_empty() {
                return;
            }
            (own.is_loading, own.asked) = (true, now());
            let before = own.stories.last().map(|s| s.time).filter(|_| is_older);
            let names: Vec<String> = own.names.iter().map(|n| n.0.clone()).collect();
            let (markets, turn) = (app.markets.clone(), own.turn);
            app.mail.ask(
                move || markets.news_of(&names, before),
                move |app, found: Result<(Vec<Story>, bool), FeedError>| {
                    app.with(|own: &mut ListNews, _| {
                        if own.turn != turn {
                            return;
                        }
                        own.is_loading = false;
                        match found {
                            Ok((stories, has_more)) => {
                                let before = own.shown().len();
                                own.take(stories, has_more, is_older);
                                own.failure = None;
                                own.unseen = if own.shown().len() > before { 0 } else { own.unseen + 1 };
                            }
                            Err(e) => own.failure = Some(e.message),
                        }
                    });
                },
            );
        });
    }

    /// Loads older stories as the end comes into sight, and newer ones every while.
    fn watch_news(&mut self) {
        let wanted = self.with(|own: &mut ListNews, _| {
            let is_at_end = own.is_at_end.take();
            if is_at_end && own.has_older && own.failure.is_none() && own.unseen < MOST_UNSEEN {
                return Some(true);
            }
            (now() - own.asked >= KEPT).then_some(false)
        });
        let Some(wanted) = wanted else { return };
        if let Some(is_older) = wanted {
            self.load_news_page(is_older);
        }
        self.after("list news", LOOK, App::watch_news);
    }
}

fn change(p: &Palette, percent: Option<&f64>) -> Option<View> {
    let v = *percent.filter(|v| v.is_finite())?;
    let sign = if v > 0.0 {
        "+"
    } else if v < 0.0 {
        "−"
    } else {
        ""
    };
    let color = if v == 0.0 { p.text } else { p.change(v) };
    Some(text(format!("{sign}{}%", fixed(v.abs(), 1))).color(color))
}

fn day_words(time: Time, zone: &Zone) -> String {
    let day = |t: Time| Date::of(zone.clock(t).0);
    if day(time) == day(now()) { "Today".to_string() } else { format_time(time, "EEEE, MMMM d", zone) }
}

impl Dialog for ListNews {
    fn view(&self, app: &App) -> View {
        let p = app.palette;
        let zone = Zone::local();
        let width = (app.size.0 - 32.0).min(680.0);
        let lists = app.table_lists().into_iter().map(|l| (l.0, l.1)).collect();
        let chosen = select(&p, "news:list", lists, &self.list, |app, list| {
            app.with(|own: &mut ListNews, _| own.list = list);
            app.fill_news();
        });
        let words = input(&p, WORDS, self.words.clone(), |app, words| {
            app.with(|own: &mut ListNews, _| (own.words, own.unseen) = (words.to_string(), 0));
            app.wants.push(Want::ScrollTo(STORIES, 0.0));
        });
        let words = words.placeholder("Only with words, such as buyback, guidance").size(12.0).height(28.0);
        let roundups = check(&p, "Roundups", self.has_roundups, |app, is_on| {
            app.with(|own: &mut ListNews, app| {
                (own.has_roundups, own.unseen) = (is_on, 0);
                app.keep_news(own);
            });
        });
        let roundups = roundups.size(12.0).hint(format!("Stories that name more than {MOST_COMPANIES} companies"));
        let shown = self.shown();
        let mut day = String::new();
        let mut body = column().pads(0.0, 16.0, 12.0, 16.0);
        for s in &shown {
            let own = day_words(s.time, &zone);
            if own != day {
                body = body.child(text(own.clone()).size(12.0).bold().color(p.muted).pads(10.0, 0.0, 4.0, 0.0));
                day = own;
            }
            let from = if s.source.is_empty() { String::new() } else { format!("{} · ", s.source) };
            let from = text(format!("{from}{}", format_time(s.time, "HH:mm", &zone))).color(p.muted);
            let symbol_view = |name: &String| {
                let symbol = self.names.iter().find(|n| n.0 == *name)?.1.clone();
                let own =
                    row().gap(3.0).child(text(name_of(&symbol)).bold()).maybe(change(&p, self.prices.get(&symbol)));
                Some(own.color(p.text).press(act(move |app| {
                    app.close_dialog();
                    app.select_symbol(&symbol);
                })))
            };
            let about = row().gap(8.0).size(11.0).figures().wraps().child(from);
            let about = about.children(s.symbols.iter().filter_map(symbol_view));
            body = body.child(story_view(&p, s, about));
        }
        let says = if self.is_loading {
            "Loading news…".to_string()
        } else if let Some(failure) = &self.failure {
            failure.clone()
        } else if self.names.is_empty() {
            "There is no news for the symbols of this list.".to_string()
        } else if !shown.is_empty() {
            String::new()
        } else if let Some(oldest) = self.stories.last() {
            format!("No story since {} fits.", format_time(oldest.time, "MMMM d", &zone))
        } else {
            "No recent news on this list.".to_string()
        };
        if !says.is_empty() {
            body = body.child(note(&p, says).pads(12.0, 0.0, 12.0, 0.0));
        }
        if !self.is_loading && (self.has_older || self.failure.is_some()) {
            let label = if self.failure.is_some() { "Try again" } else { "Load older" };
            let load = on(|own: &mut ListNews, app| {
                own.unseen = 0;
                let is_older = !own.stories.is_empty();
                app.later(Duration::ZERO, move |app| app.load_news_page(is_older));
            });
            body = body.child(row().pads(8.0, 0.0, 0.0, 0.0).child(button(&p, label, load).ring(p.border)));
        }
        let is_at_end = self.is_at_end.clone();
        body = body.child(list(1, 1.0, move |_| {
            is_at_end.set(true);
            row()
        }));
        let height = (app.size.1 * 0.84 - 140.0).max(160.0);
        let close = button(&p, "Close", act(App::close_dialog)).ring(p.border);
        let foot =
            row().pads(12.0, 16.0, 12.0, 16.0).child(note(&p, "News through Alpaca").grow().shrink()).child(close);
        let filters = row().gap(12.0).pads(0.0, 16.0, 8.0, 16.0).child(chosen.height(28.0).size(12.0));
        dialog(&p, width)
            .child(row().pads(14.0, 16.0, 8.0, 16.0).child(title("News")))
            .child(filters.child(words.grow().shrink()).child(roundups))
            .child(scroll(STORIES, body).height(height).line_above(p.border).line_below(p.border))
            .child(foot)
    }

    fn top(&self) -> Option<f64> {
        Some(48.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn story(id: i64, headline: &str, companies: usize) -> Story {
        Story {
            id,
            time: id * 10,
            headline: headline.into(),
            summary: String::new(),
            source: String::new(),
            address: String::new(),
            symbols: vec!["X".into(); companies],
        }
    }

    fn ids(own: &ListNews) -> Vec<i64> {
        own.shown().iter().map(|s| s.id).collect()
    }

    #[test]
    fn the_newest_come_first_without_roundups_and_only_with_the_words() {
        let mut own = ListNews::default();
        let all = vec![story(3, "Movers", 9), story(2, "Guidance raised", 1), story(1, "Apple plans a buyback", 1)];
        own.take(all, true, false);
        assert_eq!(ids(&own), [2, 1]);
        own.has_roundups = true;
        assert_eq!(ids(&own), [3, 2, 1]);
        own.words = "Buyback, dividend".into();
        assert_eq!(ids(&own), [1]);
    }

    #[test]
    fn pages_join_up_or_begin_again() {
        let mut own = ListNews::default();
        own.take(vec![story(9, "", 1), story(8, "", 1)], true, false);
        own.take(vec![story(8, "", 1), story(7, "", 1)], false, true);
        assert!((ids(&own), own.has_older) == (vec![9, 8, 7], false));
        own.take(vec![story(10, "", 1), story(9, "", 1)], true, false);
        assert!((ids(&own), own.has_older) == (vec![10, 9, 8, 7], false));
        own.take(vec![story(30, "", 1), story(29, "", 1)], true, false);
        assert!((ids(&own), own.has_older) == (vec![30, 29], true));
    }

    #[test]
    fn a_coin_and_its_perpetual_share_a_name() {
        let names = names_of(&["NASDAQ:AAPL", "BINANCE:BTCUSDT", "BINANCE:BTCUSDT.P"].map(str::to_string));
        let names: Vec<&str> = names.iter().map(|n| n.1.as_str()).collect();
        assert_eq!(names, ["NASDAQ:AAPL", "BINANCE:BTCUSDT"]);
    }
}
