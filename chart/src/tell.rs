//! What the chart says in words: its legend, the figures of a bar, and all it has as a table.

use crate::chart::{Chart, Pane};
use crate::format::{format_moment, format_volume};
use crate::running::{Active, Sub};
use crate::studies::styled;
use tickr_base::bar::Bar;
use tickr_base::date::iso_text;
use tickr_base::number::{fixed, format_price, number_text, price_precision, round};
use tickr_study::color::Color;
use tickr_study::def::Profile;

/// A chart narrower than this only tells its close and change.
const COMPACT: f64 = 480.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Word {
    pub text: String,
    pub color: Color,
}

/// Whose row it is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RowOf {
    Study(String),
    Comparison(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct LegendRow {
    pub of: RowOf,
    pub label: String,
    pub full_name: String,
    pub hidden: bool,
    pub values: Vec<Word>,
    /// How far down it is, for one in a pane of its own. The others are under the title.
    pub top: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Legend {
    pub header: Vec<Word>,
    pub rows: Vec<LegendRow>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Figure {
    pub label: String,
    pub word: Word,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FigureGroup {
    pub label: String,
    pub hidden: bool,
    pub figures: Vec<Figure>,
}

/// Every figure of the bar the pointer is at.
#[derive(Clone, Debug, PartialEq)]
pub struct DataWindow {
    pub time: String,
    pub bar: Vec<Figure>,
    pub groups: Vec<FigureGroup>,
}

fn word(text: impl Into<String>, color: Color) -> Word {
    Word { text: text.into(), color }
}

impl Chart {
    /// The bar the pointer is at, or else the last.
    fn told_bar(&self) -> usize {
        let last = self.bars.len() as f64 - 1.0;
        let at = self.pointed().map_or(last, |(x, _)| round(self.time.index(x)));
        at.min(last).max(0.0) as usize
    }

    /// The colour of a bar's figures. The candles' own green and red are too pale for small text on white, but one a
    /// person picked stays as it is.
    fn bar_ink(&self, c: &Bar) -> Color {
        let t = &self.theme;
        let is_up = c.close >= c.open;
        let (bar, own, ink) = if is_up { (t.bar_up, t.up, t.up_text) } else { (t.bar_down, t.down, t.down_text) };
        if bar == own { ink } else { bar }
    }

    /// A bar and what it is told against: the close before, or its own open.
    fn bar_and_base(&self, i: usize) -> Option<(&Bar, f64)> {
        let bars = self.shown_bars();
        let c = bars.get(i)?;
        Some((c, i.checked_sub(1).map_or(c.open, |k| bars[k].close)))
    }

    /// Each line of an indicator at a bar, but not those that are hidden.
    fn study_words<'a>(&self, a: &'a Active, i: usize, digits: usize) -> impl Iterator<Item = (&'a str, Word)> {
        a.runner.showing.series.iter().enumerate().filter_map(move |(k, s)| {
            let style = styled(&a.own, &a.runner, k);
            let at = usize::try_from(i as i64 - i64::from(s.line.offset)).ok();
            let color = at.and_then(|at| s.colors.get(at).copied().flatten()).unwrap_or(s.line.color);
            let value = at.and_then(|at| s.values.get(at)).copied().unwrap_or(f64::NAN);
            let word = word(format_price(value, digits), style.color.unwrap_or(color));
            (!style.hidden).then_some((s.line.label.as_str(), word))
        })
    }

    pub fn data_window(&self) -> Option<DataWindow> {
        let i = self.told_bar();
        let (c, base) = self.bar_and_base(i)?;
        let color = self.bar_ink(c);
        let figure = |label: &str, word: Word| Figure { label: label.to_string(), word };
        let by = c.close - base;
        let sign = if by >= 0.0 { "+" } else { "" };
        let price = |label: &str, v: f64| figure(label, word(format_price(v, self.precision), color));
        let mut bar = vec![price("Open", c.open), price("High", c.high), price("Low", c.low), price("Close", c.close)];
        bar.push(figure("Change", word(format!("{sign}{}", format_price(by, self.precision)), color)));
        bar.push(figure("Change %", word(format!("{sign}{}%", fixed(by / base * 100.0, 2)), color)));
        if c.volume != 0.0 {
            bar.push(figure("Volume", word(format_volume(c.volume), self.theme.text)));
        }
        let compared = self.comparisons.iter().map(|own| {
            let close = own.closes.get(i).copied().unwrap_or(f64::NAN);
            let figures = vec![figure("Close", word(format_price(close, price_precision(close)), own.color))];
            FigureGroup { label: own.label.clone(), hidden: own.hidden, figures }
        });
        let study = |a: &Active, digits: usize| {
            let figures = self.study_words(a, i, digits).map(|(label, word)| figure(label, word)).collect();
            FigureGroup { label: a.label(), hidden: a.own.hidden, figures }
        };
        let overlays = self.studies.overlays.iter().map(|k| &self.studies.all[*k]);
        let overlays = overlays.filter(|a| a.runner.def().profile == Profile::No).map(|a| study(a, self.precision));
        let subs = self.studies.subs.iter().enumerate().flat_map(|(k, s)| {
            let digits = self.pane_precision(Pane::Sub(k));
            self.studies.members(s).map(move |a| (a, digits))
        });
        Some(DataWindow {
            time: format_moment(c.time, self.setup.interval_ms, &self.clock),
            bar,
            groups: compared.chain(overlays).chain(subs.map(|(a, digits)| study(a, digits))).collect(),
        })
    }

    fn legend_header(&self, i: usize) -> Vec<Word> {
        let t = &self.theme;
        let mut words = vec![word(self.title.as_str(), t.text)];
        words.extend(self.market_note.iter().map(|note| word(note.as_str(), t.muted)));
        let Some((c, base)) = self.bar_and_base(i) else {
            return words;
        };
        let color = self.bar_ink(c);
        let by = c.close - base;
        let sign = if by >= 0.0 { "+" } else { "" };
        let percent = fixed(by / base * 100.0, 2) + "%";
        if self.paper.plot_w < COMPACT {
            words.push(word(format_price(c.close, self.precision), color));
            words.push(word(format!("{sign}{percent}"), color));
            return words;
        }
        for (name, v) in [("O", c.open), ("H", c.high), ("L", c.low), ("C", c.close)] {
            words.extend([word(name, t.muted), word(format_price(v, self.precision), color)]);
        }
        words.push(word(format!("{sign}{} ({percent})", format_price(by, self.precision)), color));
        if c.volume != 0.0 {
            words.extend([word("Vol", t.muted), word(format_volume(c.volume), t.text)]);
        }
        let forced = self.liquidations.as_ref().filter(|_| !self.style.is_built()).and_then(|all| all.get(&c.time));
        if let Some(own) = forced {
            words.push(word("Liq", t.muted));
            let sides = [("L", own.long, t.down_text), ("S", own.short, t.up_text)];
            let told = sides.into_iter().filter(|(_, v, _)| *v != 0.0);
            words.extend(told.map(|(name, v, color)| word(format!("{name} ${}", format_volume(v)), color)));
        }
        if let Some((rate, left)) = self.funding_left() {
            words.push(word("Funding", t.muted));
            words.push(word(fixed(rate * 100.0, 4) + "%", if rate >= 0.0 { t.up_text } else { t.down_text }));
            words.extend(left.map(|left| word(left, t.muted)));
        }
        words
    }

    fn legend_row(&self, a: &Active, i: usize, digits: usize, top: Option<f64>) -> LegendRow {
        let values = match a.runner.def().profile {
            Profile::No => self.study_words(a, i, digits).map(|(_, word)| word).collect(),
            own => {
                let p = if own == Profile::Sessions { self.session_profile(a, i) } else { self.visible_profile(a) };
                let price = p.map(|p| p.low + (p.most as f64 + 0.5) * p.step);
                let told = |price| word(format!("POC {}", format_price(price, self.precision)), self.theme.alert);
                price.map(told).into_iter().collect()
            }
        };
        LegendRow {
            of: RowOf::Study(a.own.uid.clone()),
            label: a.label(),
            full_name: a.full_name(),
            hidden: a.own.hidden,
            values,
            top,
        }
    }

    /// What the legend says of the bar the pointer is at.
    pub fn legend(&self) -> Legend {
        if self.bars.is_empty() || self.time.width == 0.0 {
            return Legend { header: self.legend_header(0), rows: Vec::new() };
        }
        let i = self.told_bar();
        let (first, _) = self.sight();
        let compared = self.comparisons.iter().map(|own| {
            let share = own.base(first).and_then(|base| Some(own.closes.get(i)? / base - 1.0));
            let share = share.filter(|v| v.is_finite());
            LegendRow {
                of: RowOf::Comparison(own.id.clone()),
                label: own.label.clone(),
                full_name: String::new(),
                hidden: own.hidden,
                values: share.map(|v| word(fixed(v * 100.0, 2) + "%", own.color)).into_iter().collect(),
                top: None,
            }
        });
        let overlays = self.studies.overlays.iter().map(|k| &self.studies.all[*k]);
        let mut rows: Vec<LegendRow> =
            compared.chain(overlays.map(|a| self.legend_row(a, i, self.precision, None))).collect();
        for (k, s) in self.studies.subs.iter().enumerate() {
            let digits = self.pane_precision(Pane::Sub(k));
            for (n, a) in self.studies.members(s).enumerate() {
                rows.push(self.legend_row(a, i, digits, self.row_top(s, n)));
            }
        }
        Legend { header: self.legend_header(i), rows }
    }

    /// How far down the row of a pane's nth indicator is. None where there is no room for it.
    fn row_top(&self, s: &Sub, n: usize) -> Option<f64> {
        let is_compact = self.paper.is_compact;
        let first = s.scale.top + if is_compact && self.studies.is_folded(s) { 2.0 } else { 4.0 };
        let each = if is_compact { 34.0 } else { 26.0 };
        let fits = n == 0 || (n + 1) as f64 * each <= s.scale.height;
        (s.scale.height > 0.0 && fits).then_some(first + n as f64 * each)
    }

    /// Every bar and what each indicator shows at it, for a file.
    pub fn table(&self) -> (Vec<String>, Vec<Vec<String>>) {
        let studies: Vec<&Active> = self.studies.listed().filter(|a| a.runner.def().profile == Profile::No).collect();
        let mut header: Vec<String> = ["time", "open", "high", "low", "close", "volume"].map(str::to_string).into();
        for a in &studies {
            let lines = &a.runner.showing.series;
            let name = |label: &str| if lines.len() > 1 { format!("{} {label}", a.label()) } else { a.label() };
            header.extend(lines.iter().map(|s| name(&s.line.label)));
        }
        header.extend(self.comparisons.iter().map(|own| format!("{} close", own.label)));
        let cell = |v: Option<&f64>| v.filter(|v| v.is_finite()).map_or_else(String::new, |v| number_text(*v));
        let row = |(i, c): (usize, &Bar)| {
            let mut cells = vec![iso_text(c.time)];
            cells.extend([c.open, c.high, c.low, c.close, c.volume].map(number_text));
            cells.extend(studies.iter().flat_map(|a| &a.runner.showing.series).map(|s| cell(s.values.get(i))));
            cells.extend(self.comparisons.iter().map(|own| cell(own.closes.get(i))));
            cells
        };
        (header, self.bars.iter().enumerate().map(row).collect())
    }
}
