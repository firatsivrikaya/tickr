//! How indicators on a chart are saved.

use crate::drawing::{frames_json, read_frames, some};
use crate::look::{hex_text, read_hex};
use tickr_base::interval::Interval;
use tickr_base::json::Json;
use tickr_study::def::{Params, Texts};
use tickr_study::instance::{Frames, Instance, LevelStyle, LineStyle, Source};

fn number(v: &Json) -> Option<f64> {
    v.number().filter(|n| n.is_finite())
}

fn read_level(v: &Json) -> LevelStyle {
    let color = v.get("color").text().and_then(read_hex);
    LevelStyle { value: number(v.get("value")), color, hidden: v.get("hidden").bool() == Some(true) }
}

fn read_line(v: &Json) -> LineStyle {
    let color = v.get("color").text().and_then(read_hex);
    LineStyle { color, width: number(v.get("width")), hidden: v.get("hidden").bool() }
}

fn pairs(v: &Json) -> &[(String, Json)] {
    if let Json::Object(pairs) = v { pairs } else { &[] }
}

pub fn read_study(v: &Json) -> Option<Instance> {
    let word = |key: &str| v.get(key).text().filter(|t| !t.is_empty()).map(str::to_string);
    let mut params = Params::default();
    for (key, value) in pairs(v.get("params")) {
        if let Some(value) = number(value) {
            params.set(key, value);
        }
    }
    let texts = pairs(v.get("texts")).iter().filter_map(|(key, t)| Some((key.clone(), t.text()?.to_string())));
    let source = |(input, s): &(String, Json)| {
        let line = number(s.get("line")).filter(|n| *n >= 0.0)? as usize;
        Some(Source { input: input.clone(), uid: s.get("uid").text()?.to_string(), line })
    };
    let fills = v.get("fills");
    Some(Instance {
        uid: word("uid")?,
        id: word("id")?,
        params,
        texts: Texts(texts.collect()),
        hidden: v.get("hidden").bool() == Some(true),
        frames: read_frames(v.get("frames")),
        styles: v.get("styles").list().iter().map(read_line).collect(),
        levels: v.get("levels").list().iter().map(read_level).collect(),
        band: read_level(fills.get("band")),
        gradient_hidden: fills.get("gradientHidden").bool() == Some(true),
        hue: number(v.get("hue")).unwrap_or(0.0),
        timeframe: v.get("timeframe").text().and_then(Interval::exact),
        size: number(v.get("size")),
        sources: pairs(v.get("sources")).iter().filter_map(source).collect(),
    })
}

fn level_json(l: &LevelStyle) -> Json {
    let hidden = l.hidden.then_some(true);
    some(vec![("value", l.value.into()), ("color", l.color.map(hex_text).into()), ("hidden", hidden.into())])
}

/// Everything given an entry, or nothing when there is none.
fn map(entries: Vec<(String, Json)>) -> Json {
    if entries.is_empty() { Json::Null } else { Json::Object(entries) }
}

pub fn study_json(own: &Instance) -> Json {
    let line = |s: &LineStyle| {
        some(vec![("color", s.color.map(hex_text).into()), ("width", s.width.into()), ("hidden", s.hidden.into())])
    };
    let list = |all: Vec<Json>| if all.is_empty() { Json::Null } else { Json::List(all) };
    let source =
        |s: &Source| (s.input.clone(), tickr_base::object! { "uid" => s.uid.as_str(), "line" => s.line as f64 });
    let band = if own.band == LevelStyle::default() { Json::Null } else { level_json(&own.band) };
    let fills = some(vec![("band", band), ("gradientHidden", own.gradient_hidden.then_some(true).into())]);
    let params = own.params.entries().iter().map(|(key, v)| (key.clone(), (*v).into())).collect();
    some(vec![
        ("uid", own.uid.as_str().into()),
        ("id", own.id.as_str().into()),
        ("params", Json::Object(params)),
        ("texts", map(own.texts.0.iter().map(|(key, t)| (key.clone(), t.as_str().into())).collect())),
        ("hidden", own.hidden.into()),
        ("frames", Some(&own.frames).filter(|f| **f != Frames::default()).map(frames_json).into()),
        ("styles", list(own.styles.iter().map(line).collect())),
        ("levels", list(own.levels.iter().map(level_json).collect())),
        ("fills", if matches!(&fills, Json::Object(all) if all.is_empty()) { Json::Null } else { fills }),
        ("hue", Some(own.hue).filter(|h| *h != 0.0).into()),
        ("timeframe", own.timeframe.map(|t| t.to_string()).into()),
        ("size", own.size.into()),
        ("sources", map(own.sources.iter().map(source).collect())),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_study_reads_back_the_same() {
        let text = r##"{"uid":"a","id":"rsi","params":{"length":9},"texts":{"t":"x"},"hidden":true,"frames":{"from":"4h"},
            "styles":[{"color":"#ff0000","width":3},{"hidden":false}],"levels":[{"value":80},{"hidden":true}],
            "fills":{"band":{"color":"#0000ff"},"gradientHidden":true},"hue":90,"timeframe":"4h","size":0.25,
            "sources":{"source":{"uid":"b","line":2}}}"##;
        let v = Json::parse(text).unwrap_or(Json::Null);
        let own = read_study(&v).unwrap_or_default();
        assert_eq!((own.uid.as_str(), own.sources[0].line, own.levels[1].hidden), ("a", 2, true));
        assert_eq!(study_json(&own).to_string(), v.to_string());
    }
}
