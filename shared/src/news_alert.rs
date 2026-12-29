use crate::read::{number, object, optional, short_text};
use tickr_base::json::Json;

/// Every watchlist and what is held.
pub const EVERYTHING: &str = "";
pub const HOLDINGS: &str = "holdings";
/// A story on more companies than this is a roundup.
pub const MOST_COMPANIES: usize = 8;

/// Tells when a company reports earnings or is in the news.
#[derive(Clone, Debug, PartialEq)]
pub struct NewsAlert {
    /// A watchlist's id, or one of the two above.
    pub list: String,
    pub name: String,
    pub earnings: bool,
    pub news: bool,
    /// What a story has to have one of, between commas.
    pub words: Option<String>,
    pub active: bool,
    pub created: f64,
}

impl NewsAlert {
    pub fn read(v: &Json) -> Option<NewsAlert> {
        let (list, name) = (short_text(v.get("list"), 64)?, short_text(v.get("name"), 60)?);
        let (earnings, news) = (v.get("earnings").bool()?, v.get("news").bool()?);
        let words = optional(v, "words", |v| short_text(v, 500))?;
        let words = words.map(|w| w.trim().to_string()).filter(|w| !w.is_empty());
        let (active, created) = (v.get("active").bool()?, number(v.get("created"))?);
        (earnings || news).then_some(NewsAlert { list, name, earnings, news, words, active, created })
    }

    pub fn json(&self) -> Json {
        object(vec![
            ("list", Some(self.list.as_str().into())),
            ("name", Some(self.name.as_str().into())),
            ("earnings", Some(self.earnings.into())),
            ("news", Some(self.news.into())),
            ("words", self.words.clone().map(Json::from)),
            ("active", Some(self.active.into())),
            ("created", Some(self.created.into())),
        ])
    }

    pub fn words(&self) -> Vec<&str> {
        words_in(self.words.as_deref().unwrap_or(""))
    }

    pub fn describe(&self) -> String {
        let words: Vec<String> = self.words().iter().map(|w| format!("“{w}”")).collect();
        let stories =
            if words.is_empty() { "any news".to_string() } else { format!("news with {}", words.join(" or ")) };
        match (self.earnings, self.news) {
            (true, true) => format!("Earnings reports and {stories}"),
            (true, false) => "Earnings reports".to_string(),
            _ => stories.replacen(['a', 'n'], if words.is_empty() { "A" } else { "N" }, 1),
        }
    }
}

pub fn words_in(text: &str) -> Vec<&str> {
    text.split(',').map(str::trim).filter(|w| !w.is_empty()).collect()
}

/// Whether one of the words is in a text by itself, whatever its case.
pub fn has_word(text: &str, words: &[&str]) -> bool {
    let text = text.to_lowercase();
    words.iter().any(|word| {
        let word = word.to_lowercase();
        text.match_indices(&word).any(|(at, _)| {
            let is_apart = |c: Option<char>| c.is_none_or(|c| !c.is_alphanumeric());
            is_apart(text[..at].chars().next_back()) && is_apart(text[at + word.len()..].chars().next())
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(text: &str) -> Option<NewsAlert> {
        let start = r#"{"list":"","name":"All","active":true,"created":1,"#;
        NewsAlert::read(&Json::parse(&format!("{start}{text}}}")).expect("JSON"))
    }

    #[test]
    fn a_rule_is_read_checked_and_described() {
        let says = |text| rule(text).map(|r| r.describe());
        let both = r#""earnings":true,"news":true,"words":"buyback, guidance""#;
        assert_eq!(says(both).as_deref(), Some("Earnings reports and news with “buyback” or “guidance”"));
        assert_eq!(says(r#""earnings":false,"news":true"#).as_deref(), Some("Any news"));
        assert_eq!(says(r#""earnings":false,"news":true,"words":"x""#).as_deref(), Some("News with “x”"));
        assert_eq!(rule(r#""earnings":false,"news":false"#), None);
        let blank = rule(r#""earnings":true,"news":false,"words":" ""#).expect("a rule");
        assert_eq!((blank.words.as_deref(), blank.json().has("words")), (None, false));
        assert_eq!(rule(both).as_ref().and_then(|r| NewsAlert::read(&r.json())), rule(both));
    }

    #[test]
    fn a_word_counts_only_by_itself() {
        assert!(has_word("A Buyback, at last", &["buyback"]) && has_word("Now in C++", &["c++"]));
        assert!(has_word("Über-guidance raised", &["guidance"]) && !has_word("Buybacks elsewhere", &["buyback"]));
    }
}
