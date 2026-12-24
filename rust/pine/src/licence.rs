/// The words of the comments, in lower case, with everything but letters, digits and points as spaces.
fn words(comments: &[String]) -> Vec<String> {
    let text = comments.join("\n").to_lowercase();
    text.split(|c: char| !(c.is_alphanumeric() || c == '.')).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// Finds words that follow one another.
fn find(words: &[String], wanted: &[&str]) -> Option<usize> {
    words.windows(wanted.len()).position(|w| w.iter().zip(wanted).all(|(a, b)| a.trim_end_matches('.') == *b))
}

/// The licence a script's comments name, by its short name.
pub fn detect(comments: &[String]) -> Option<String> {
    let words = words(comments);
    let has = |wanted: &[&str]| find(&words, wanted).is_some();
    if has(&["mozilla", "public", "license"]) || has(&["mpl", "2.0"]) || has(&["mpl2.0"]) {
        return Some("MPL-2.0".to_string());
    }
    if has(&["apache", "license"]) || has(&["apache", "2.0"]) {
        return Some("Apache-2.0".to_string());
    }
    if has(&["mit", "license"])
        || has(&["licensed", "under", "mit"])
        || has(&["licensed", "under", "the", "mit"])
        || has(&["spdx", "license", "identifier", "mit"])
    {
        return Some("MIT".to_string());
    }
    gnu(&words).or_else(|| creative_commons(&words))
}

fn gnu(words: &[String]) -> Option<String> {
    let digit = |w: Option<&String>| {
        let w = w?.trim_start_matches('v');
        w.chars().next().filter(char::is_ascii_digit)
    };
    let (name, version) = if let Some(at) = find(words, &["general", "public", "license"]) {
        let name = match at.checked_sub(1).map(|k| words[k].as_str()) {
            Some("lesser") => "LGPL",
            Some("affero") => "AGPL",
            _ => "GPL",
        };
        let next = words.get(at + 3);
        let named = next.is_some_and(|w| w == "version" || w == "v");
        (name, if named { digit(words.get(at + 4)) } else { digit(next.filter(|w| w.starts_with('v'))) })
    } else {
        let at = words.iter().position(|w| {
            ["gpl", "lgpl", "agpl"]
                .iter()
                .any(|g| w.strip_prefix(g).is_some_and(|r| !r.starts_with(char::is_alphabetic) || r.starts_with('v')))
        })?;
        let w = &words[at];
        let (name, rest) = [("lgpl", "LGPL"), ("agpl", "AGPL"), ("gpl", "GPL")]
            .iter()
            .find_map(|(g, name)| w.strip_prefix(g).map(|rest| (*name, rest.to_string())))?;
        (name, if rest.is_empty() { digit(words.get(at + 1)) } else { digit(Some(&rest)) })
    };
    Some(version.map_or(name.to_string(), |v| format!("{name}-{v}.0")))
}

fn creative_commons(words: &[String]) -> Option<String> {
    let at = find(words, &["cc", "by"])
        .map(|k| k + 1)
        .or_else(|| find(words, &["creative", "commons", "by"]).map(|k| k + 2));
    let mut parts = vec!["CC", "BY"];
    let mut k = at? + 1;
    while let Some(w) = words.get(k) {
        let joined = |second: &str| words.get(k + 1).is_some_and(|n| n == second);
        let (part, size) = match w.as_str() {
            "nc" | "noncommercial" => ("NC", 1),
            "sa" | "sharealike" => ("SA", 1),
            "nd" | "noderivatives" => ("ND", 1),
            "non" if joined("commercial") => ("NC", 2),
            "share" if joined("alike") => ("SA", 2),
            "no" if joined("derivatives") => ("ND", 2),
            _ => break,
        };
        if !parts.contains(&part) {
            parts.push(part);
        }
        k += size;
    }
    let bytes = words.get(k).map(|w| w.as_bytes()).unwrap_or_default();
    let version = matches!(bytes, [a, b'.', b, ..] if a.is_ascii_digit() && b.is_ascii_digit());
    let id = parts.join("-");
    Some(if version { format!("{id}-{}", &words[k][..3]) } else { id })
}
