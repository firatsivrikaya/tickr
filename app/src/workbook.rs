//! An Excel workbook: sheets of cells as XML, packed together in a zip.

use tickr_base::date::{DAY, Time};
use tickr_base::number::number_text;
use tickr_net::deflate::{crc32, deflate};

#[derive(Clone, Debug, PartialEq)]
pub enum Cell {
    Empty,
    Words(String),
    Number(f64),
    Money(f64),
    /// A part of one.
    Share(f64),
    Date(Time),
}

impl From<&str> for Cell {
    fn from(words: &str) -> Cell {
        Cell::Words(words.to_string())
    }
}

impl From<Option<Time>> for Cell {
    fn from(t: Option<Time>) -> Cell {
        t.map_or(Cell::Empty, Cell::Date)
    }
}

pub struct Sheet {
    pub name: &'static str,
    pub widths: Vec<u32>,
    /// The first of them is the header.
    pub rows: Vec<Vec<Cell>>,
}

const XML: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";
const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE: &str = "http://schemas.openxmlformats.org/package/2006";
const TYPE: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const MOST_ROWS: usize = 1_048_576;
/// Excel counts days from the end of 1899.
const EPOCH_DAYS: f64 = 25_569.0;

const STYLES: &str = r#"<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\-mm\-dd\ hh:mm:ss"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>"#;

/// XML can't have most control characters, not even escaped.
fn escaped(words: &str) -> String {
    let mut out = String::with_capacity(words.len());
    for c in words.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' | '\n' | '\r' => out.push(c),
            '\0'..='\x1f' | '\u{fffe}' | '\u{ffff}' => {}
            c => out.push(c),
        }
    }
    out
}

/// A column's letters: A to Z, then AA.
fn column(k: usize) -> String {
    let last = char::from(b'A' + (k % 26) as u8);
    if k < 26 { last.to_string() } else { format!("{}{last}", column(k / 26 - 1)) }
}

fn cell(own: &Cell, at: &str, is_header: bool) -> String {
    let (style, value) = match own {
        Cell::Empty => return String::new(),
        Cell::Words(words) if words.is_empty() => return String::new(),
        Cell::Words(words) => {
            let style = if is_header { " s=\"1\"" } else { "" };
            let words = escaped(words);
            return format!("<c r=\"{at}\"{style} t=\"inlineStr\"><is><t xml:space=\"preserve\">{words}</t></is></c>");
        }
        Cell::Number(v) => ("", *v),
        Cell::Money(v) => (" s=\"2\"", *v),
        Cell::Share(v) => (" s=\"3\"", *v),
        Cell::Date(t) => (" s=\"4\"", *t as f64 / DAY as f64 + EPOCH_DAYS),
    };
    if value.is_finite() { format!("<c r=\"{at}\"{style}><v>{}</v></c>", number_text(value)) } else { String::new() }
}

fn sheet_xml(s: &Sheet) -> String {
    let width =
        |(k, w): (usize, &u32)| format!("<col min=\"{0}\" max=\"{0}\" width=\"{w}\" customWidth=\"1\"/>", k + 1);
    let columns: String = s.widths.iter().enumerate().map(width).collect();
    let mut out = format!(
        "{XML}<worksheet xmlns=\"{MAIN}\"><sheetViews><sheetView workbookViewId=\"0\"><pane ySplit=\"1\" topLeftCell=\"A2\" activePane=\"bottomLeft\" state=\"frozen\"/></sheetView></sheetViews><cols>{columns}</cols><sheetData>"
    );
    for (r, row) in s.rows.iter().take(MOST_ROWS).enumerate() {
        out.push_str(&format!("<row r=\"{}\">", r + 1));
        for (k, own) in row.iter().enumerate() {
            out.push_str(&cell(own, &format!("{}{}", column(k), r + 1), r == 0));
        }
        out.push_str("</row>");
    }
    out + "</sheetData></worksheet>"
}

fn zip(files: &[(String, String)]) -> Vec<u8> {
    let (mut out, mut directory) = (Vec::new(), Vec::new());
    for (name, content) in files {
        let packed = deflate(content.as_bytes());
        // Version 2.0, UTF-8 names, deflated, dated the first day of 1980, when the format's time begins.
        let mut shared: Vec<u8> = [20_u16, 0x800, 8, 0, 0x21].iter().flat_map(|v| v.to_le_bytes()).collect();
        for v in [crc32(content.as_bytes()), packed.len() as u32, content.len() as u32] {
            shared.extend(v.to_le_bytes());
        }
        shared.extend((name.len() as u16).to_le_bytes());
        shared.extend([0, 0]);
        let offset = out.len() as u32;
        out.extend(b"PK\x03\x04");
        out.extend(&shared);
        out.extend(name.as_bytes());
        out.extend(packed);
        directory.extend(b"PK\x01\x02\x14\x00");
        directory.extend(&shared);
        directory.extend([0; 10]);
        directory.extend(offset.to_le_bytes());
        directory.extend(name.as_bytes());
    }
    let (start, size, count) = (out.len() as u32, directory.len() as u32, (files.len() as u16).to_le_bytes());
    out.extend(directory);
    out.extend(b"PK\x05\x06\0\0\0\0");
    out.extend([count, count].concat());
    out.extend(size.to_le_bytes());
    out.extend(start.to_le_bytes());
    out.extend([0, 0]);
    out
}

pub fn workbook(sheets: &[Sheet]) -> Vec<u8> {
    let each = |make: &dyn Fn(usize, &Sheet) -> String| -> String {
        sheets.iter().enumerate().map(|(k, s)| make(k + 1, s)).collect()
    };
    let part = |path: &str, kind: &str| format!("<Override PartName=\"/{path}\" ContentType=\"{TYPE}.{kind}+xml\"/>");
    let relations =
        |all: String| format!("{XML}<Relationships xmlns=\"{PACKAGE}/relationships\">{all}</Relationships>");
    let relation = |id: usize, kind: &str, to: &str| {
        format!("<Relationship Id=\"rId{id}\" Type=\"{RELS}/{kind}\" Target=\"{to}\"/>")
    };
    let types = format!(
        "{XML}<Types xmlns=\"{PACKAGE}/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>{}{}{}</Types>",
        part("xl/workbook.xml", "sheet.main"),
        part("xl/styles.xml", "styles"),
        each(&|id, _| part(&format!("xl/worksheets/sheet{id}.xml"), "worksheet")),
    );
    let listed = each(&|id, s| format!("<sheet name=\"{}\" sheetId=\"{id}\" r:id=\"rId{id}\"/>", escaped(s.name)));
    let book = format!("{XML}<workbook xmlns=\"{MAIN}\" xmlns:r=\"{RELS}\"><sheets>{listed}</sheets></workbook>");
    let own = each(&|id, _| relation(id, "worksheet", &format!("worksheets/sheet{id}.xml")));
    let own = own + &relation(sheets.len() + 1, "styles", "styles.xml");
    let mut files = vec![
        ("[Content_Types].xml".to_string(), types),
        ("_rels/.rels".to_string(), relations(relation(1, "officeDocument", "xl/workbook.xml"))),
        ("xl/workbook.xml".to_string(), book),
        ("xl/_rels/workbook.xml.rels".to_string(), relations(own)),
        ("xl/styles.xml".to_string(), format!("{XML}<styleSheet xmlns=\"{MAIN}\">{STYLES}</styleSheet>")),
    ];
    let sheets = sheets.iter().enumerate();
    files.extend(sheets.map(|(k, s)| (format!("xl/worksheets/sheet{}.xml", k + 1), sheet_xml(s))));
    zip(&files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tickr_base::date::Date;

    #[test]
    fn cells_keep_their_values_and_any_words() {
        let noon = Date { year: 2026, month: 1, day: 1 }.start() + DAY / 2;
        let rows = vec![
            vec!["Head".into()],
            vec!["<b>\"&\u{1} é".into()],
            vec![Cell::Number(1.5), Cell::Empty, Cell::Share(0.25)],
            vec![Cell::Date(noon), Cell::Number(f64::NAN)],
        ];
        let xml = sheet_xml(&Sheet { name: "A & B", widths: vec![10], rows });
        for part in [
            r#"<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Head</t></is></c>"#,
            r#"<t xml:space="preserve">&lt;b&gt;&quot;&amp; é</t>"#,
            r#"<row r="3"><c r="A3"><v>1.5</v></c><c r="C3" s="3"><v>0.25</v></c></row>"#,
            r#"<row r="4"><c r="A4" s="4"><v>46023.5</v></c></row>"#,
        ] {
            assert!(xml.contains(part), "{part}");
        }
        assert_eq!([0, 25, 26, 701, 702].map(column), ["A", "Z", "AA", "ZZ", "AAA"]);
    }

    #[test]
    fn a_zip_lists_every_file_it_has() {
        let sheet = |name| Sheet { name, widths: vec![8], rows: vec![vec!["a".into()]] };
        let data = workbook(&[sheet("One"), sheet("Two")]);
        let files = tickr_net::deflate::unzip(&data, 1 << 20).expect("a zip");
        assert_eq!((files.len(), files[6].0.as_str()), (7, "xl/worksheets/sheet2.xml"));
        assert!(String::from_utf8_lossy(&files[2].1).contains(r#"<sheet name="Two" sheetId="2" r:id="rId2"/>"#));
    }
}
