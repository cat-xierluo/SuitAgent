//! Bounded, in-memory reader for simple XLSX tables.
use quick_xml::{events::Event, Reader};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use zip::ZipArchive;

const INPUT: usize = 2 * 1024 * 1024;
const ENTRY: u64 = 8 * 1024 * 1024;
const TOTAL: u64 = 24 * 1024 * 1024;
const OUTPUT: usize = 6 * 1024 * 1024;
const HINT: &str = "不支持此工作簿内容，请在 Excel 中复制显示值后粘贴导入。";
fn bad() -> String {
    HINT.into()
}

// Decode SpreadsheetML escapes once. A quoted underscore (_x005F_x0041_)
// starts literal text, never a second round of decoding. A surrogate pair is
// two escaped UTF-16 units, and lone surrogates must not change into U+FFFD.
fn excel_text(input: String) -> Result<String, String> {
    if !input.contains('_') {
        return Ok(input);
    }
    let mut rest = input.as_str();
    let mut out = Vec::with_capacity(input.len());
    while let Some(i) = rest.find('_') {
        out.extend(rest[..i].encode_utf16());
        rest = &rest[i + 1..];
        if let Some(s) = rest.get(..6).filter(|s| {
            let b = s.as_bytes();
            b[0].eq_ignore_ascii_case(&b'x')
                && b[1..5].iter().all(u8::is_ascii_hexdigit)
                && b[5] == b'_'
        }) {
            out.push(u16::from_str_radix(&s[1..5], 16).map_err(|_| bad())?);
            rest = &rest[6..];
        } else {
            out.push(b'_' as u16);
        }
    }
    out.extend(rest.encode_utf16());
    String::from_utf16(&out).map_err(|_| bad())
}

// Expand empty elements, forbid DTDs and unknown entities, and check nesting.
fn xml<F>(data: &[u8], mut visit: F) -> Result<(), String>
where
    F: FnMut(bool, &[u8], &[(Vec<u8>, String)], &str) -> Result<(), String>,
{
    let mut reader = Reader::from_reader(data);
    reader.config_mut().expand_empty_elements = true;
    let mut stack: Vec<Vec<u8>> = Vec::new();
    let mut count = 0usize;
    let mut roots = 0usize;
    loop {
        count += 1;
        if count > 500_000 {
            return Err(bad());
        }
        match reader.read_event().map_err(|_| bad())? {
            Event::Start(e) => {
                let name = e.name().as_ref().to_vec();
                if stack.is_empty() {
                    roots += 1;
                    if roots > 1 {
                        return Err(bad());
                    }
                }
                let mut attrs = Vec::new();
                for a in e.attributes() {
                    let a = a.map_err(|_| bad())?;
                    attrs.push((
                        a.key.as_ref().to_vec(),
                        a.decode_and_unescape_value(reader.decoder())
                            .map_err(|_| bad())?
                            .into_owned(),
                    ));
                }
                if stack.len() >= 64 {
                    return Err(bad());
                }
                visit(true, &name, &attrs, "")?;
                stack.push(name);
            }
            Event::End(e) => {
                let name = e.name().as_ref().to_vec();
                if stack.pop().as_ref() != Some(&name) {
                    return Err(bad());
                }
                visit(false, &name, &[], "")?;
            }
            Event::Text(e) => {
                let t = e.xml_content().map_err(|_| bad())?;
                if stack.is_empty() && !t.trim().is_empty() {
                    return Err(bad());
                }
                visit(false, b"", &[], &t)?;
            }
            Event::CData(e) => {
                if stack.is_empty() {
                    return Err(bad());
                }
                visit(false, b"", &[], &e.xml_content().map_err(|_| bad())?)?;
            }
            Event::GeneralRef(e) => {
                if stack.is_empty() {
                    return Err(bad());
                }
                let ch = if let Some(c) = e.resolve_char_ref().map_err(|_| bad())? {
                    c
                } else {
                    match e.decode().map_err(|_| bad())?.as_ref() {
                        "amp" => '&',
                        "lt" => '<',
                        "gt" => '>',
                        "quot" => '"',
                        "apos" => '\'',
                        _ => return Err(bad()),
                    }
                };
                visit(false, b"", &[], &ch.to_string())?;
            }
            Event::DocType(_) | Event::PI(_) => return Err(bad()),
            Event::Eof => {
                if !stack.is_empty() || roots != 1 {
                    return Err(bad());
                }
                break;
            }
            _ => {}
        }
    }
    Ok(())
}
fn local(name: &[u8]) -> &[u8] {
    name.rsplit(|b| *b == b':').next().unwrap_or(name)
}
fn attr<'a>(a: &'a [(Vec<u8>, String)], key: &[u8]) -> Option<&'a str> {
    a.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
}
fn part(zip: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> Result<Vec<u8>, String> {
    let f = zip.by_name(name).map_err(|_| bad())?;
    let expected = f.size();
    let mut out = Vec::new();
    f.take(ENTRY + 1).read_to_end(&mut out).map_err(|_| bad())?;
    if out.len() as u64 > ENTRY || out.len() as u64 != expected {
        return Err(bad());
    }
    Ok(out)
}
fn valid_path(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('/')
        && !name.contains(['\\', '%', '?', '#', ':'])
        && name
            .split('/')
            .all(|s| !s.is_empty() && s != "." && s != "..")
}
fn sheet_target(target: &str) -> Result<String, String> {
    let path = if let Some(t) = target.strip_prefix('/') {
        t.to_string()
    } else {
        format!("xl/{target}")
    };
    if !valid_path(&path) || !path.starts_with("xl/worksheets/") || !path.ends_with(".xml") {
        return Err(bad());
    }
    Ok(path)
}
fn coordinate(s: &str) -> Result<(usize, usize), String> {
    let n = s.bytes().take_while(|c| c.is_ascii_uppercase()).count();
    if n == 0 || n == s.len() || n > 3 || !s[n..].bytes().all(|c| c.is_ascii_digit()) {
        return Err(bad());
    }
    let mut col = 0usize;
    for c in s[..n].bytes() {
        col = col * 26 + (c - b'A' + 1) as usize;
    }
    let row: usize = s[n..].parse().map_err(|_| bad())?;
    if col > 100 || row == 0 || row > 1_048_576 || s[n..].starts_with('0') {
        return Err(bad());
    }
    Ok((col - 1, row))
}

pub(crate) fn read_xlsx(bytes: &[u8], sheet: Option<&str>) -> Result<Value, String> {
    if bytes.len() > INPUT {
        return Err("文件超过 2 MiB，请拆分后导入。".into());
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|_| bad())?;
    if zip.len() > 4096 {
        return Err(bad());
    }
    let mut names = HashSet::new();
    let mut lower = HashSet::new();
    let mut total = 0u64;
    for i in 0..zip.len() {
        let f = zip.by_index(i).map_err(|_| bad())?;
        let name = std::str::from_utf8(f.name_raw()).map_err(|_| bad())?;
        let path = if f.is_dir() {
            name.strip_suffix('/').ok_or_else(bad)?
        } else {
            name
        };
        if !valid_path(path)
            || !names.insert(name.to_string())
            || !lower.insert(name.to_ascii_lowercase())
            || f.encrypted()
        {
            return Err(bad());
        }
        total = total.checked_add(f.size()).ok_or_else(bad)?;
        if f.size() > ENTRY || total > TOTAL {
            return Err("工作簿解压后过大，请拆分后导入。".into());
        }
        let l = name.to_ascii_lowercase();
        if l.contains("vbaproject") || l.ends_with(".bin") || l.contains("macrosheet") {
            return Err("不支持含宏的工作簿，请复制显示值后粘贴导入。".into());
        }
    }
    // Detect macro-enabled content even if the binary part has an unusual name.
    let types = part(&mut zip, "[Content_Types].xml")?;
    xml(&types, |start, _, attrs, _| {
        if start
            && attrs.iter().any(|(_, v)| {
                v.to_ascii_lowercase().contains("macroenabled")
                    || v.to_ascii_lowercase().contains("vbaproject")
            })
        {
            return Err(bad());
        }
        Ok(())
    })?;
    let book = part(&mut zip, "xl/workbook.xml")?;
    let mut sheets: Vec<(String, String)> = Vec::new();
    let mut seen_names = HashSet::new();
    let mut seen_ids = HashSet::new();
    xml(&book, |start, name, a, _| {
        if start && local(name) == b"sheet" {
            let name = attr(a, b"name").ok_or_else(bad)?.to_string();
            let id = attr(a, b"r:id").ok_or_else(bad)?.to_string();
            if name.is_empty()
                || !seen_names.insert(name.to_lowercase())
                || !seen_ids.insert(id.clone())
            {
                return Err(bad());
            }
            match attr(a, b"state").unwrap_or("visible") {
                "visible" => sheets.push((name, id)),
                "hidden" | "veryHidden" => {}
                _ => return Err(bad()),
            }
        }
        Ok(())
    })?;
    let visible: Vec<&str> = sheets.iter().map(|(n, _)| n.as_str()).collect();
    let wanted = match sheet {
        None => {
            let v = json!({"sheets": visible});
            if serde_json::to_vec(&v).map_err(|_| bad())?.len() > OUTPUT {
                return Err(bad());
            }
            return Ok(v);
        }
        Some(s) => s,
    };
    let id = &sheets
        .iter()
        .find(|(n, _)| n == wanted)
        .ok_or_else(|| "未找到指定的可见工作表。".to_string())?
        .1;
    let rels = part(&mut zip, "xl/_rels/workbook.xml.rels")?;
    let mut targets = HashMap::new();
    xml(&rels, |start, n, a, _| {
        if start && local(n) == b"Relationship" {
            let rid = attr(a, b"Id").ok_or_else(bad)?;
            if targets.contains_key(rid) {
                return Err(bad());
            }
            let ty = attr(a, b"Type").ok_or_else(bad)?;
            let target = attr(a, b"Target").ok_or_else(bad)?;
            let external = attr(a, b"TargetMode").unwrap_or("Internal") != "Internal";
            targets.insert(
                rid.to_string(),
                (ty.to_string(), target.to_string(), external),
            );
        }
        Ok(())
    })?;
    let (mut shared_rel, mut styles_rel) = (false, false);
    for (ty, target, external) in targets.values() {
        let expected = if ty.ends_with("/sharedStrings") {
            if shared_rel {
                return Err(bad());
            }
            shared_rel = true;
            Some("xl/sharedStrings.xml")
        } else if ty.ends_with("/styles") {
            if styles_rel {
                return Err(bad());
            }
            styles_rel = true;
            Some("xl/styles.xml")
        } else {
            None
        };
        if let Some(expected) = expected {
            let path = if let Some(t) = target.strip_prefix('/') {
                t.to_string()
            } else {
                format!("xl/{target}")
            };
            if *external || path != expected || !names.contains(expected) {
                return Err(bad());
            }
        }
    }
    if names.contains("xl/sharedStrings.xml") != shared_rel
        || names.contains("xl/styles.xml") != styles_rel
    {
        return Err(bad());
    }
    let (ty, target, external) = targets.get(id).ok_or_else(bad)?;
    if *external
        || !(ty == "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
            || ty == "http://purl.oclc.org/ooxml/officeDocument/relationships/worksheet")
    {
        return Err(bad());
    }
    let path = sheet_target(target)?;
    let mut shared = Vec::<String>::new();
    if names.contains("xl/sharedStrings.xml") {
        let data = part(&mut zip, "xl/sharedStrings.xml")?;
        let (mut in_si, mut in_text, mut phonetic) = (false, false, false);
        let mut value = String::new();
        xml(&data, |start, n, _, text| {
            match (start, local(n)) {
                (true, b"si") => {
                    if in_si {
                        return Err(bad());
                    }
                    in_si = true;
                    value.clear();
                }
                (false, b"si") => {
                    if !in_si {
                        return Err(bad());
                    }
                    shared.push(excel_text(std::mem::take(&mut value))?);
                    in_si = false;
                }
                (true, b"rPh") => phonetic = true,
                (false, b"rPh") => phonetic = false,
                (true, b"t") if in_si && !phonetic => in_text = true,
                (false, b"t") => in_text = false,
                (false, b"") if in_text => value.push_str(text),
                _ => {}
            }
            if shared.len() > 300_100 || value.len() > OUTPUT {
                return Err(bad());
            }
            Ok(())
        })?;
    }
    // Only unformatted numeric cells are safe: Excel display formats can change dates,
    // precision and leading zeros. Check even style zero, which may be customized.
    let mut styles = Vec::<bool>::new();
    if names.contains("xl/styles.xml") {
        let data = part(&mut zip, "xl/styles.xml")?;
        let mut in_xfs = false;
        xml(&data, |start, n, a, _| {
            match (start, local(n)) {
                (true, b"cellXfs") => in_xfs = true,
                (false, b"cellXfs") => in_xfs = false,
                (true, b"xf") if in_xfs => styles.push(attr(a, b"numFmtId") == Some("0")),
                _ => {}
            }
            Ok(())
        })?;
    }
    if names.contains("xl/styles.xml") && styles.is_empty() {
        return Err(bad());
    }
    let data = part(&mut zip, &path)?;
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut lines = Vec::<usize>::new();
    let mut text_bytes = 0usize;
    let (mut row, mut row_num, mut prev_row, mut cell_col) =
        (Vec::<String>::new(), 0usize, 0usize, None::<usize>);
    let (mut cell_type, mut cell_style, mut value) = (String::new(), 0usize, String::new());
    let (mut in_row, mut in_cell, mut in_value, mut in_inline, mut phonetic) =
        (false, false, false, false, false);
    xml(&data, |start, n, a, text| {
        match (start, local(n)) {
            (true, b"mergeCells" | b"mergeCell" | b"f") => {
                return Err("不支持合并单元格或公式，请复制显示值后粘贴导入。".into())
            }
            (true, b"row") => {
                if in_row {
                    return Err(bad());
                }
                row_num = attr(a, b"r").ok_or_else(bad)?.parse().map_err(|_| bad())?;
                if row_num <= prev_row || row_num > 1_048_576 {
                    return Err(bad());
                }
                prev_row = row_num;
                row.clear();
                in_row = true;
            }
            (false, b"row") => {
                if !in_row || in_cell {
                    return Err(bad());
                }
                if row.iter().any(|s| !s.is_empty()) {
                    rows.push(std::mem::take(&mut row));
                    lines.push(row_num);
                    if rows.len() > 3001 {
                        return Err("最多导入 3000 行数据。".into());
                    }
                }
                in_row = false;
            }
            (true, b"c") => {
                if !in_row || in_cell {
                    return Err(bad());
                }
                let (col, r) = coordinate(attr(a, b"r").ok_or_else(bad)?)?;
                if r != row_num || col < row.len() {
                    return Err(bad());
                }
                row.resize(col + 1, String::new());
                cell_col = Some(col);
                in_cell = true;
                cell_type = attr(a, b"t").unwrap_or("n").to_string();
                cell_style = attr(a, b"s").unwrap_or("0").parse().map_err(|_| bad())?;
                value.clear();
            }
            (false, b"c") => {
                if !in_cell {
                    return Err(bad());
                }
                let v = match cell_type.as_str() {
                    "s" => {
                        let i: usize = value.parse().map_err(|_| bad())?;
                        let item = shared.get(i).ok_or_else(bad)?;
                        if text_bytes
                            .checked_add(item.len())
                            .filter(|n| *n <= OUTPUT)
                            .is_none()
                        {
                            return Err(bad());
                        }
                        item.clone()
                    }
                    "inlineStr" | "str" => excel_text(std::mem::take(&mut value))?,
                    "n" => {
                        if !value.is_empty() {
                            if (!styles.is_empty()
                                && !styles.get(cell_style).copied().unwrap_or(false))
                                || (styles.is_empty() && cell_style != 0)
                            {
                                return Err(
                                    "数字包含显示格式，可能是日期或编号；请复制显示值后粘贴导入。"
                                        .into(),
                                );
                            }
                            if value
                                .parse::<f64>()
                                .ok()
                                .filter(|n| n.is_finite())
                                .is_none()
                            {
                                return Err(bad());
                            }
                        }
                        value.clone()
                    }
                    "b" => match value.as_str() {
                        "0" => "FALSE".into(),
                        "1" => "TRUE".into(),
                        _ => return Err(bad()),
                    },
                    _ => return Err(bad()),
                };
                text_bytes = text_bytes
                    .checked_add(v.len())
                    .filter(|n| *n <= OUTPUT)
                    .ok_or_else(bad)?;
                row[cell_col.ok_or_else(bad)?] = v;
                in_cell = false;
                cell_col = None;
            }
            (true, b"v") if in_cell => in_value = true,
            (false, b"v") => in_value = false,
            (true, b"rPh") => phonetic = true,
            (false, b"rPh") => phonetic = false,
            (true, b"t") if in_cell && cell_type == "inlineStr" && !phonetic => in_inline = true,
            (false, b"t") => in_inline = false,
            (false, b"") if in_value || in_inline => {
                value.push_str(text);
                if value.len() > OUTPUT {
                    return Err(bad());
                }
            }
            _ => {}
        }
        Ok(())
    })?;
    if rows.len() < 2 {
        return Err("请提供表头和至少一行数据。".into());
    }
    let mut headers = rows.remove(0);
    lines.remove(0);
    // A workbook may explicitly store empty cells just to carry formatting.
    // Keep the original header width as the admission boundary for real values;
    // ignore only trailing empty strings, never internal gaps or whitespace.
    let header_width = headers.len();
    let used_width = |cells: &[String]| {
        cells
            .iter()
            .rposition(|value| !value.is_empty())
            .map_or(0, |i| i + 1)
    };
    let mut width = used_width(&headers);
    for (row, line) in rows.iter_mut().zip(&lines) {
        let used = used_width(row);
        if used > header_width {
            return Err(format!("第 {line} 行超过表头列数，请检查工作表。"));
        }
        row.truncate(used);
        width = width.max(used);
    }
    // Preserve unnamed columns that contain real data and named columns even
    // if all data rows are empty there. Only globally empty trailing columns
    // disappear from the rectangular preview.
    headers.truncate(width);
    for row in &mut rows {
        row.resize(width, String::new());
    }
    let result =
        json!({"sheets": visible, "table": {"headers": headers, "rows": rows, "lines": lines}});
    if serde_json::to_vec(&result).map_err(|_| bad())?.len() > OUTPUT {
        return Err("导入结果超过 6 MiB，请拆分后导入。".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{write::SimpleFileOptions, ZipWriter};

    const BOOK: &str = r#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="案件 &amp; 一" sheetId="1" r:id="rId1"/><sheet name="隐藏" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>"#;
    const REL: &str = r#"<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="strings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>"#;
    const SHARED: &str = r#"<sst><si><t>编号</t></si><si><r><t>标</t></r><r><t>题</t></r></si><si><t>_x0030_017</t></si></sst>"#;
    const TABLE: &str = r#"<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"/><row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3" t="inlineStr"><is><t>示例 &amp; &#x4e00;</t></is></c></row><row r="5"><c r="B5"><v>42</v></c></row></sheetData></worksheet>"#;
    fn fixture(book: &str, rel: &str, table: &str, extras: &[(&str, &str)]) -> Vec<u8> {
        let mut w = ZipWriter::new(Cursor::new(Vec::new()));
        for (n, v) in [
            ("[Content_Types].xml", "<Types/>"),
            ("xl/workbook.xml", book),
            ("xl/_rels/workbook.xml.rels", rel),
            ("xl/sharedStrings.xml", SHARED),
            ("xl/worksheets/sheet1.xml", table),
        ]
        .into_iter()
        .chain(extras.iter().copied())
        {
            w.start_file(
                n,
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
            w.write_all(v.as_bytes()).unwrap();
        }
        w.finish().unwrap().into_inner()
    }
    #[test]
    fn visible_and_table() {
        let data = fixture(BOOK, REL, TABLE, &[]);
        assert_eq!(
            read_xlsx(&data, None).unwrap(),
            json!({"sheets":["案件 & 一"]})
        );
        assert_eq!(
            read_xlsx(&data, Some("案件 & 一")).unwrap(),
            json!({"sheets":["案件 & 一"], "table":{"headers":["编号","标题"],"rows":[["0017","示例 & 一"],["","42"]],"lines":[3,5]}})
        );
        assert!(read_xlsx(&data, Some("隐藏")).is_err());
    }
    #[test]
    fn trailing_empty_cells_do_not_widen_simple_tables() {
        let padding = TABLE
            .replace("<v>1</v></c></row>", "<v>1</v></c><c r=\"D1\"/></row>")
            .replace("</is></c></row>", "</is></c><c r=\"D3\"/></row>")
            .replace("<v>42</v></c></row>", "<v>42</v></c><c r=\"D5\"/></row>");
        let result = read_xlsx(&fixture(BOOK, REL, &padding, &[]), Some("案件 & 一")).unwrap();
        assert_eq!(result["table"]["headers"], json!(["编号", "标题"]));
        assert_eq!(
            result["table"]["rows"],
            json!([["0017", "示例 & 一"], ["", "42"]])
        );
        assert_eq!(result["table"]["lines"], json!([3, 5]));
    }

    #[test]
    fn xlsx_text_keeps_literal_escapes_and_utf16() {
        let table = TABLE.replace("示例 &amp; &#x4e00;", "_x005F_x0041_ &amp; _xD83D__xDCC2_");
        let data = fixture(BOOK, REL, &table, &[]);
        let result = read_xlsx(&data, Some("案件 & 一")).unwrap();
        assert_eq!(result["table"]["rows"][0], json!(["0017", "_x0041_ & 📂"]));
        assert_eq!(excel_text("_备注_x0041_".into()).unwrap(), "_备注A");
        assert!(excel_text("_xD83D_".into()).is_err());
    }
    #[test]
    fn list_does_not_read_sheet() {
        let data = fixture(BOOK, REL, "not xml", &[]);
        assert!(read_xlsx(&data, None).is_ok());
        assert!(read_xlsx(&data, Some("案件 & 一")).is_err());
    }
    #[test]
    fn rejects_unsafe_and_formatted() {
        for fragment in [
            "<f>1+1</f>",
            "<mergeCells/>",
            "<c r=\"A9\" t=\"e\"><v>#N/A</v></c>",
        ] {
            let table = TABLE.replace("</sheetData>", &format!("{fragment}</sheetData>"));
            assert!(
                read_xlsx(&fixture(BOOK, REL, &table, &[]), Some("案件 & 一")).is_err(),
                "{fragment}"
            );
        }
        let formatted = TABLE.replace("<c r=\"B5\">", "<c r=\"B5\" s=\"1\">");
        assert!(read_xlsx(&fixture(BOOK, REL, &formatted, &[]), Some("案件 & 一")).is_err());
        let external = REL.replace(
            "Target=\"worksheets",
            "TargetMode=\"External\" Target=\"worksheets",
        );
        assert!(read_xlsx(&fixture(BOOK, &external, TABLE, &[]), Some("案件 & 一")).is_err());
        assert!(read_xlsx(
            &fixture(BOOK, REL, TABLE, &[("xl/vbaProject.bin", "x")]),
            None
        )
        .is_err());
        assert!(read_xlsx(&fixture(BOOK, REL, TABLE, &[("xl/../evil", "x")]), None).is_err());
        assert!(read_xlsx(&vec![0; INPUT + 1], None).is_err());
    }
    #[test]
    fn limits_and_styles() {
        let mut many = String::from("<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>标题</t></is></c></row>");
        for n in 2..=3002 {
            many.push_str(&format!("<row r=\"{n}\"><c r=\"A{n}\"><v>1</v></c></row>"));
        }
        many.push_str("</sheetData></worksheet>");
        assert!(read_xlsx(&fixture(BOOK, REL, &many, &[]), Some("案件 & 一")).is_err());
        let styles = r#"<styleSheet><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>"#;
        let rel = REL.replace("</Relationships>", "<Relationship Id=\"styles\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>");
        let err = read_xlsx(
            &fixture(BOOK, &rel, TABLE, &[("xl/styles.xml", styles)]),
            Some("案件 & 一"),
        )
        .unwrap_err();
        assert!(err.contains("数字包含显示格式"));
        let huge = "x".repeat(ENTRY as usize + 1);
        assert!(read_xlsx(
            &fixture(BOOK, REL, TABLE, &[("xl/oversized.xml", &huge)]),
            None
        )
        .is_err());
    }
    #[test]
    fn rejects_column_and_duplicate_coordinates() {
        for table in [
            TABLE.replace("B5", "CW5"),
            TABLE.replace("B3", "A3"),
            TABLE.replace("A3", "A4"),
        ] {
            assert!(read_xlsx(&fixture(BOOK, REL, &table, &[]), Some("案件 & 一")).is_err());
        }
    }
}
