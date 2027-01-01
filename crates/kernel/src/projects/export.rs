//! Build a values-only workbook. Row order and included columns come from
//! an explicitly selected project revision. No paths, case metadata, macros,
//! formulas or external relationships are copied from any source workbook.
use super::{err, get, validate, Field, Project};
use crate::Reply;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fmt::Write as _,
    fs,
    io::{Cursor, ErrorKind, Write},
    path::PathBuf,
};
use zip::{write::SimpleFileOptions, ZipWriter};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    id: String,
    revision: u64,
    row_ids: Vec<String>,
    path: PathBuf,
}
fn column(mut n: usize) -> String {
    let mut out = String::new();
    while n > 0 {
        n -= 1;
        out.insert(0, (b'A' + (n % 26) as u8) as char);
        n /= 26;
    }
    out
}

fn escape(s: &str) -> Result<String, String> {
    if s.encode_utf16().count() > 32767 || s.contains(['\u{fffe}', '\u{ffff}']) {
        return Err("有单元格内容超出 Excel 文本范围，请缩短或修正后重试。".into());
    }
    // Excel interprets literal _xHHHH_ sequences as escapes, including in
    // inline strings. Quote only the leading underscore in such sequences.
    let mut text = String::with_capacity(s.len());
    for (i, c) in s.char_indices() {
        match c {
            '<' => text.push_str("&lt;"),
            '>' => text.push_str("&gt;"),
            '&' => text.push_str("&amp;"),
            '_' if s.as_bytes().get(i + 1..i + 7).is_some_and(|v| {
                v[0].eq_ignore_ascii_case(&b'x')
                    && v[1..5].iter().all(u8::is_ascii_hexdigit)
                    && v[5] == b'_'
            }) =>
            {
                text.push_str("_x005F_")
            }
            _ => text.push(c),
        }
    }
    Ok(text)
}
// Excel's first two columns are system values. Frozen reports also append
// a computed missing-case value, identified by its actual synthetic field ID.
// Preserve all original names and IDs in storage; disambiguate display labels
// only, reserving original labels before assigning deterministic suffixes.
fn display_headers(
    fields: &[&Field],
    report_missing_id: Option<&str>,
) -> Result<Vec<String>, String> {
    let original: HashSet<_> = fields.iter().map(|f| f.name.trim()).collect();
    let mut used: HashSet<String> = ["编号", "标题"].into_iter().map(str::to_owned).collect();
    if let Some(id) = report_missing_id {
        if fields
            .iter()
            .filter(|f| f.id == id && f.name == "缺卷状态")
            .count()
            != 1
            || fields.iter().filter(|f| f.id == id).count() != 1
        {
            return Err("冻结报送的系统缺卷列无法核对".into());
        }
        used.insert("缺卷状态".into());
    }
    let mut headers = vec!["编号".into(), "标题".into()];
    for field in fields {
        if report_missing_id == Some(field.id.as_str()) {
            headers.push("缺卷状态".into());
            continue;
        }
        if used.insert(field.name.trim().to_owned()) {
            headers.push(field.name.clone());
            continue;
        }
        // Reserve all exported original names before generating aliases.
        // Hidden fields must not affect even the displayed suffix numbering.
        let mut n = 1;
        loop {
            let label = if n == 1 {
                format!("{}（自定义）", field.name.trim())
            } else {
                format!("{}（自定义 {n}）", field.name.trim())
            };
            if !original.contains(label.as_str()) && used.insert(label.clone()) {
                headers.push(label);
                break;
            }
            n += 1;
        }
    }
    Ok(headers)
}

pub(super) fn workbook(project: &Project, ids: &[String]) -> Result<Vec<u8>, String> {
    workbook_with_summary(project, ids, None, None)
}
pub(super) fn workbook_with_summary(
    project: &Project,
    ids: &[String],
    metadata: Option<&[(&str, String)]>,
    report_missing_id: Option<&str>,
) -> Result<Vec<u8>, String> {
    if ids.is_empty() || ids.len() > project.rows.len() {
        return Err("请明确选择至少一行有效的清册数据。".into());
    }
    let rows: HashMap<_, _> = project.rows.iter().map(|r| (&r.id, r)).collect();
    let fields: Vec<_> = project
        .fields
        .iter()
        .filter(|f| f.hidden != Some(true))
        .collect();
    let columns = display_headers(&fields, report_missing_id)?;
    let end = column(columns.len());
    let mut sheet = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols><col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="34" customWidth="1"/><col min="3" max="82" width="22" customWidth="1"/></cols><sheetData>"#,
    );
    let mut seen = HashSet::new();
    for i in 0..=ids.len() {
        let line = i + 1;
        let row = if i == 0 {
            columns.iter().map(String::as_str).collect()
        } else {
            let id = &ids[i - 1];
            let r = rows.get(id).ok_or("所选行已经不存在")?;
            if !seen.insert(id) {
                return Err("不能重复导出同一行".into());
            }
            let mut cells = vec![r.code.as_str(), r.name.as_str()];
            cells.extend(
                fields
                    .iter()
                    .map(|f| r.values.get(&f.id).map(String::as_str).unwrap_or("")),
            );
            cells
        };
        let style = usize::from(i == 0);
        write!(sheet, r#"<row r="{line}">"#).map_err(err)?;
        for (j, value) in row.iter().enumerate() {
            let cell = column(j + 1);
            // Even IDs beginning with '=' and numbers longer than 15 digits
            // must be literal strings. Keep monetary scale and leading zeroes.
            write!(sheet,r#"<c r="{cell}{line}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,escape(value)?).map_err(err)?;
        }
        sheet.push_str("</row>");
    }
    write!(
        sheet,
        r#"</sheetData><autoFilter ref="A1:{end}{}"/></worksheet>"#,
        ids.len() + 1
    )
    .map_err(err)?;
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (path, body) in [
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#,
        ),
        (
            "_rels/.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#,
        ),
        (
            "xl/workbook.xml",
            r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="专项清册" sheetId="1" r:id="rId1"/></sheets></workbook>"#,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#,
        ),
        (
            "xl/styles.xml",
            r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF155E55"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#,
        ),
        ("xl/worksheets/sheet1.xml", sheet.as_str()),
    ] {
        zip.start_file(
            path,
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
        )
        .map_err(err)?;
        let body = if metadata.is_some() {
            match path {
                "[Content_Types].xml" => body.replace("</Types>", r#"<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#),
                "xl/workbook.xml" => body.replace("</sheets>", r#"<sheet name="报送摘要" sheetId="2" r:id="rId3"/></sheets>"#),
                "xl/_rels/workbook.xml.rels" => body.replace("</Relationships>", r#"<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>"#),
                _ => body.to_string(),
            }
        } else {
            body.to_string()
        };
        zip.write_all(body.as_bytes()).map_err(err)?;
    }
    if let Some(metadata) = metadata {
        let mut summary = String::from(
            r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
        );
        for (line, cells) in [
            metadata.iter().map(|(name, _)| *name).collect::<Vec<_>>(),
            metadata
                .iter()
                .map(|(_, value)| value.as_str())
                .collect::<Vec<_>>(),
        ]
        .iter()
        .enumerate()
        {
            write!(summary, r#"<row r="{}">"#, line + 1).map_err(err)?;
            for (i, value) in cells.iter().enumerate() {
                write!(
                    summary,
                    r#"<c r="{}{}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,
                    column(i + 1),
                    line + 1,
                    escape(value)?
                )
                .map_err(err)?;
            }
            summary.push_str("</row>");
        }
        summary.push_str("</sheetData></worksheet>");
        zip.start_file(
            "xl/worksheets/sheet2.xml",
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
        )
        .map_err(err)?;
        zip.write_all(summary.as_bytes()).map_err(err)?;
    }
    Ok(zip.finish().map_err(err)?.into_inner())
}

pub(super) fn write(c: &Connection, p: &Value) -> Reply {
    let selection: Selection = serde_json::from_value(p.clone()).map_err(err)?;
    let project = get(c, &selection.id)?;
    if project.revision != selection.revision {
        return Err("专项版本已变化，请重新读取后再导出。".into());
    }
    validate(&project)?;
    let bytes = workbook(&project, &selection.row_ids)?;
    let size = bytes.len();
    save_bytes(&selection.path, &bytes)?;
    Ok(
        json!({"path":selection.path,"revision":selection.revision,"rowCount":selection.row_ids.len(),"size":size}),
    )
}

pub(super) fn save_bytes(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    if !path.is_absolute()
        || !path.file_name().and_then(|s| s.to_str()).is_some_and(|s| {
            !s.starts_with('.')
                && !s.contains([':', '\\', '/'])
                && !s.chars().any(char::is_control)
                && s.to_ascii_lowercase().ends_with(".xlsx")
        })
    {
        return Err("请选择有效的 .xlsx 文件绝对路径。".into());
    }
    // Maintain the existing user-selected absolute path contract. Resolve
    // the existing destination directory once and stage on that filesystem.
    let parent = path.parent().ok_or("请选择有效的工作簿目录。")?;
    let parent = fs::canonicalize(parent).map_err(|e| format!("无法访问工作簿目录。{e}"))?;
    if !parent.is_dir() {
        return Err("请选择有效的工作簿目录。".into());
    }
    let target = parent.join(path.file_name().ok_or("缺少工作簿文件名。")?);
    // A final existing entry of any type, including a dangling symlink,
    // must not be opened. Publication repeats the no-clobber guarantee.
    match fs::symlink_metadata(&target) {
        Ok(_) => return Err("目标工作簿文件名已被占用，未覆盖。".into()),
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(e) => return Err(format!("无法核对目标工作簿。{e}")),
    }
    let mut staged = tempfile::Builder::new()
        .prefix(".suitagent-export-")
        .suffix(".tmp")
        .tempfile_in(&parent)
        .map_err(|e| format!("无法在目标目录准备工作簿。{e}"))?;
    staged
        .write_all(bytes)
        .and_then(|_| staged.as_file().sync_all())
        .map_err(|e| format!("未能完整准备工作簿，未生成最终文件。{e}"))?;
    // The temporary file is cleaned up on ordinary failure by its owner.
    // No fallback writes the incomplete stream into the final filename.
    staged.persist_noclobber(&target).map_err(|e| {
        format!(
            "无法安全新建工作簿，请核对文件名及目标文件系统；未覆盖已有文件。{}",
            e.error
        )
    })?;

    Ok(())
}
