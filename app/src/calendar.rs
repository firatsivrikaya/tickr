//! Choosing a day: typed, or picked from a month that opens under the field.

use crate::act::{Act, act};
use crate::app::App;
use crate::commands::read_moment;
use crate::widgets::{View, icons, input, small_icon};
use std::rc::Rc;
use tickr_base::date::{Date, weekday};
use tickr_base::zone::Zone;
use tickr_feed::time::now;
use tickr_ui::{Palette, Place, column, row, text};

/// A day, and maybe a time, as it is written.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DateField {
    pub words: String,
    /// The month that is open, by its year and number.
    month: Option<(i64, i64)>,
}

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

pub fn date_words(d: Date) -> String {
    format!("{:04}-{:02}-{:02}", d.year, d.month, d.day)
}

fn next_month((year, month): (i64, i64), by: i64) -> (i64, i64) {
    let months = year * 12 + month - 1 + by;
    (months.div_euclid(12), months.rem_euclid(12) + 1)
}

impl DateField {
    pub fn new(words: &str) -> DateField {
        DateField { words: words.to_string(), month: None }
    }

    pub fn of(d: Date) -> DateField {
        DateField::new(&date_words(d))
    }

    pub fn date(&self) -> Option<Date> {
        read_moment(&self.words).map(|t| Zone::local().clock(t).date())
    }

    fn toggle(&mut self) {
        let own = self.date().unwrap_or_else(today);
        self.month = if self.month.is_some() { None } else { Some((own.year, own.month)) };
    }

    /// Puts another day in, keeping the time that was written after it.
    fn pick(&mut self, d: Date) {
        let time = self.words.trim().split_once([' ', 'T']).map_or(String::new(), |(_, t)| format!(" {t}"));
        self.words = format!("{}{time}", date_words(d));
        self.month = None;
    }
}

pub fn today() -> Date {
    Zone::local().clock(now()).date()
}

type Change = Box<dyn FnOnce(&mut DateField)>;

/// A field for a day. `change` hands what is to happen to whoever keeps it. Future days can be picked only where that
/// makes sense.
pub fn date_field(
    p: &Palette,
    id: &str,
    own: &DateField,
    allows_future: bool,
    height: f64,
    change: impl Fn(&mut App, Change) + 'static,
) -> View {
    let change = Rc::new(change);
    let does = |job: Rc<dyn Fn(&mut DateField)>| -> Act {
        let change = change.clone();
        act(move |app| {
            let job = job.clone();
            change(app, Box::new(move |own| job(own)));
        })
    };
    let typing = change.clone();
    let typed = input(p, id, &own.words, move |app, words| {
        let words = words.to_string();
        typing(app, Box::new(move |own| own.words = words));
    });
    let hint = if allows_future { "2026-03-14 15:30" } else { "2026-03-14" };
    let open = small_icon(p, CALENDAR, "Pick a day", does(Rc::new(DateField::toggle)));
    let open = open.place(Place::Inset([None, Some(4.0), Some((height - 24.0) / 2.0), None]));
    let field = column()
        .child(typed.placeholder(hint).figures().height(height).size(if height < 30.0 { 12.0 } else { 13.0 }))
        .child(open);
    let Some(month) = own.month else { return field };
    let first = Date { year: month.0, month: month.1, day: 1 }.days();
    // Weeks begin on Monday.
    let start = first - (weekday(first) + 6) % 7;
    let (chosen, now) = (own.date(), today());
    let day = |k: i64| {
        let d = Date::from_days(start + k);
        let own = row().width(31.0).height(28.0).centered().round(6.0).figures().size(12.0);
        let own = own.when(d.month != month.1, |n| n.color(p.muted)).when(d == now, |n| n.ring(p.accent));
        let own = if chosen == Some(d) { own.back(p.text).color(p.back) } else { own.hover_back(p.hover) };
        let own = own.child(text(d.day.to_string()));
        if !allows_future && d > now {
            return own.alpha(0.3);
        }
        own.press(does(Rc::new(move |own| own.pick(d))))
    };
    let week = |w: i64| row().gap(2.0).children((0..7).map(|k| day(w * 7 + k)));
    let step = |by: i64| does(Rc::new(move |own: &mut DateField| own.month = own.month.map(|m| next_month(m, by))));
    let head = row()
        .child(small_icon(p, YEAR_BACK, "Previous year", step(-12)))
        .child(small_icon(p, icons::LEFT, "Previous month", step(-1)))
        .child(text(format!("{} {}", MONTHS[(month.1 - 1) as usize], month.0)).bold().to_middle().grow())
        .child(small_icon(p, icons::RIGHT, "Next month", step(1)))
        .child(small_icon(p, YEAR_ON, "Next year", step(12)));
    let names = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
    let names = names.map(|d| text(d).size(11.0).color(p.muted).to_middle().width(31.0));
    let button = row().height(28.0).centered().round(6.0).hover_back(p.hover).child(text("Today"));
    let button = button.press(does(Rc::new(move |own| own.pick(now))));
    let popup = column()
        .width(247.0)
        .pad(8.0)
        .gap(4.0)
        .round(10.0)
        .back(p.panel)
        .ring(p.border)
        .floats()
        .child(head)
        .child(row().gap(2.0).children(names))
        .children((0..6).map(week))
        .child(button);
    field.child(popup.place(Place::Under))
}

const YEAR_BACK: &str = r#"<path d="M8 4l-4 4 4 4M12 4l-4 4 4 4" />"#;
const YEAR_ON: &str = r#"<path d="M4 4l4 4-4 4M8 4l4 4-4 4" />"#;
const CALENDAR: &str = r#"<rect x="2" y="3" width="12" height="11" rx="1.5" /><path d="M2 6.5h12M5 1.5v3M11 1.5v3" />"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picking_a_day_keeps_the_time() {
        let mut own = DateField::new("2026-03-14 15:30");
        own.pick(Date { year: 2026, month: 4, day: 1 });
        assert_eq!((own.words.as_str(), own.month), ("2026-04-01 15:30", None));
        assert_eq!((next_month((2026, 12), 1), next_month((2026, 1), -1)), ((2027, 1), (2025, 12)));
    }
}
