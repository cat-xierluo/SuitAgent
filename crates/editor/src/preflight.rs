//! Bounded, offline inspection of the saved bytes. Unsupported XML fails closed.
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const W_STRICT: &str = "http://purl.oclc.org/ooxml/wordprocessingml/main";
const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL_STRICT: &str = "http://purl.oclc.org/ooxml/package/relationships";
const XML_LIMIT: usize = 8 * 1024 * 1024;

fn name_ok(s: &str) -> bool {
    let mut chars = s.chars();
    s.len() <= 256
        && matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':'))
        && s.matches(':').count() <= 1
        && !s.ends_with(':')
}
fn decoded(s: &str) -> Result<String, ()> {
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i + 1..];
        let end = rest.find(';').ok_or(())?;
        let entity = &rest[..end];
        let ch = match entity {
            "amp" => '&',
            "lt" => '<',
            "gt" => '>',
            "quot" => '"',
            "apos" => '\'',
            _ if entity.starts_with("#x") => {
                char::from_u32(u32::from_str_radix(&entity[2..], 16).map_err(|_| ())?).ok_or(())?
            }
            _ if entity.starts_with('#') => {
                char::from_u32(entity[1..].parse().map_err(|_| ())?).ok_or(())?
            }
            _ => return Err(()),
        };
        if !xml_char(ch) {
            return Err(());
        }
        out.push(ch);
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    Ok(out)
}
fn xml_char(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r') || (c >= ' ' && c != '\u{fffe}' && c != '\u{ffff}')
}
fn expanded<'a>(
    name: &'a str,
    ns: &'a BTreeMap<String, String>,
    attr: bool,
) -> Result<(&'a str, &'a str), ()> {
    if let Some((prefix, local)) = name.split_once(':') {
        Ok((ns.get(prefix).ok_or(())?, local))
    } else {
        Ok((
            if attr {
                ""
            } else {
                ns.get("").map(String::as_str).unwrap_or("")
            },
            name,
        ))
    }
}

fn xml_declaration(s: &str) -> bool {
    let Some(mut rest) = s.strip_prefix("xml") else {
        return false;
    };
    let mut pairs = Vec::new();
    while !rest.is_empty() {
        if !rest.starts_with(char::is_whitespace) {
            return false;
        }
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        let Some(n) = rest.find(|c: char| c.is_whitespace() || c == '=') else {
            return false;
        };
        let key = &rest[..n];
        rest = rest[n..].trim_start();
        let Some(next) = rest.strip_prefix('=') else {
            return false;
        };
        rest = next.trim_start();
        let Some(q) = rest.chars().next() else {
            return false;
        };
        if q != '\'' && q != '"' {
            return false;
        }
        rest = &rest[1..];
        let Some(end) = rest.find(q) else {
            return false;
        };
        pairs.push((key, &rest[..end]));
        rest = &rest[end + 1..];
    }
    if pairs.first() != Some(&("version", "1.0")) {
        return false;
    }
    let mut at = 1;
    if pairs.get(at).is_some_and(|(key, _)| *key == "encoding") {
        if !pairs[at].1.eq_ignore_ascii_case("utf-8") {
            return false;
        }
        at += 1;
    }
    if pairs.get(at).is_some_and(|(key, _)| *key == "standalone") {
        if !matches!(pairs[at].1, "yes" | "no") {
            return false;
        }
        at += 1;
    }
    at == pairs.len()
}
// XML grammar is deliberately conservative: unsupported encodings, declarations, names,
// namespaces or malformed input are reported as indeterminate, never as safe.
fn scan_xml(
    bytes: &[u8],
    part: &str,
    risks: &mut BTreeSet<&'static str>,
    warnings: &mut BTreeSet<&'static str>,
) -> Result<(), ()> {
    if bytes.len() > XML_LIMIT {
        return Err(());
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| ())?
        .trim_start_matches('\u{feff}');
    if text.chars().any(|c| !xml_char(c)) {
        return Err(());
    }
    let mut pos = 0;
    let mut stack: Vec<(String, BTreeMap<String, String>)> = Vec::new();
    let mut roots = 0;
    let mut document_bodies = 0;
    while pos < text.len() {
        let rest = &text[pos..];
        if !rest.starts_with('<') {
            let n = rest.find('<').unwrap_or(rest.len());
            let content = &rest[..n];
            if content.contains("]]>") || (stack.is_empty() && !content.trim().is_empty()) {
                return Err(());
            }
            let value = decoded(content)?;
            if !value.trim().is_empty()
                && stack.last().is_some_and(|(name, ns)| {
                    expanded(name, ns, false)
                        .is_ok_and(|(uri, local)| metadata_field(uri, local, part))
                })
            {
                warnings.insert("metadata");
            }
            pos += n;
            continue;
        }
        if let Some(x) = rest.strip_prefix("<!--") {
            let end = x.find("-->").ok_or(())?;
            if x[..end].contains("--") {
                return Err(());
            }
            pos += 4 + end + 3;
            continue;
        }
        if let Some(x) = rest.strip_prefix("<![CDATA[") {
            if stack.is_empty() {
                return Err(());
            }
            let end = x.find("]]>").ok_or(())?;
            if !x[..end].trim().is_empty()
                && stack.last().is_some_and(|(name, ns)| {
                    expanded(name, ns, false)
                        .is_ok_and(|(uri, local)| metadata_field(uri, local, part))
                })
            {
                warnings.insert("metadata");
            }
            pos += 9 + end + 3;
            continue;
        }
        if let Some(x) = rest.strip_prefix("<?") {
            let end = x.find("?>").ok_or(())?;
            let instruction = &x[..end];
            if pos != 0 || !xml_declaration(instruction) {
                return Err(());
            }
            pos += 2 + end + 2;
            continue;
        }
        if rest.starts_with("<!") {
            return Err(());
        }
        let mut quote = None;
        let mut end = None;
        for (i, c) in rest.char_indices().skip(1) {
            match (quote, c) {
                (Some(q), c) if q == c => quote = None,
                (None, '\'' | '"') => quote = Some(c),
                (None, '>') => {
                    end = Some(i);
                    break;
                }
                (None, '<') => return Err(()),
                _ => (),
            }
        }
        let end = end.ok_or(())?;
        let raw = &rest[1..end];
        pos += end + 1;
        if let Some(close) = raw.strip_prefix('/') {
            if close.starts_with(char::is_whitespace) {
                return Err(());
            }
            let close = close.trim_end();
            if !name_ok(close) || stack.pop().ok_or(())?.0 != close {
                return Err(());
            }
            continue;
        }
        let trimmed = raw.trim_end();
        let empty = trimmed.ends_with('/');
        let body = if empty {
            &trimmed[..trimmed.len() - 1]
        } else {
            trimmed
        };
        let n = body.find(char::is_whitespace).unwrap_or(body.len());
        let name = &body[..n];
        if !name_ok(name) {
            return Err(());
        }
        let mut attrs = Vec::new();
        let mut tail = &body[n..];
        while !tail.trim_start().is_empty() {
            if !tail.starts_with(char::is_whitespace) {
                return Err(());
            }
            tail = tail.trim_start();
            let a = tail
                .find(|c: char| c.is_whitespace() || c == '=')
                .ok_or(())?;
            let key = &tail[..a];
            if !name_ok(key) || attrs.len() >= 256 || attrs.iter().any(|(k, _)| *k == key) {
                return Err(());
            }
            tail = tail[a..]
                .trim_start()
                .strip_prefix('=')
                .ok_or(())?
                .trim_start();
            let q = tail.chars().next().ok_or(())?;
            if q != '\'' && q != '"' {
                return Err(());
            }
            tail = &tail[1..];
            let e = tail.find(q).ok_or(())?;
            if tail[..e].contains('<') {
                return Err(());
            }
            attrs.push((key, decoded(&tail[..e])?));
            tail = &tail[e + 1..];
        }
        let mut ns = stack.last().map(|x| x.1.clone()).unwrap_or_default();
        ns.insert("xml".into(), "http://www.w3.org/XML/1998/namespace".into());
        for (key, value) in &attrs {
            if *key == "xmlns" {
                ns.insert("".into(), value.clone());
            } else if let Some(prefix) = key.strip_prefix("xmlns:") {
                if prefix == "xmlns"
                    || value.is_empty()
                    || (prefix == "xml" && value != "http://www.w3.org/XML/1998/namespace")
                {
                    return Err(());
                }
                ns.insert(prefix.into(), value.clone());
            }
        }
        if ns.len() > 256 || ns.iter().map(|(k, v)| k.len() + v.len()).sum::<usize>() > 16384 {
            return Err(());
        }
        let (uri, local) = expanded(name, &ns, false)?;
        if stack.is_empty() {
            if part == "word/document.xml"
                && !((uri == W || uri == W_STRICT) && local == "document")
            {
                return Err(());
            }
            if part.ends_with(".rels")
                && !((uri == REL || uri == REL_STRICT) && local == "Relationships")
            {
                return Err(());
            }
            if part == "[content_types].xml"
                && !(uri == "http://schemas.openxmlformats.org/package/2006/content-types"
                    && local == "Types")
            {
                return Err(());
            }
        }
        if part == "word/document.xml"
            && stack.len() == 1
            && (uri == W || uri == W_STRICT)
            && local == "body"
        {
            document_bodies += 1;
        }
        let mut expanded_attrs = BTreeSet::new();
        let mut val = None;
        let mut target_mode = None;
        let mut rel_target = None;
        let mut rel_type = None;
        let mut rel_id = None;
        for (key, value) in &attrs {
            if *key == "xmlns" || key.starts_with("xmlns:") {
                continue;
            }
            let (a_uri, a_local) = expanded(key, &ns, true)?;
            if !expanded_attrs.insert((a_uri, a_local)) {
                return Err(());
            }
            if (a_uri == W || a_uri == W_STRICT) && a_local == "val" {
                val = Some(value.as_str());
            }
            if a_uri.is_empty() {
                match a_local {
                    "TargetMode" => target_mode = Some(value.as_str()),
                    "Target" => rel_target = Some(value.as_str()),
                    "Type" => rel_type = Some(value.as_str()),
                    "Id" => rel_id = Some(value.as_str()),
                    _ => (),
                }
            }
        }
        if uri == W || uri == W_STRICT {
            match local {
                "comment" | "commentRangeStart" | "commentRangeEnd" | "commentReference" => {
                    risks.insert("comments");
                }
                "ins"
                | "del"
                | "delText"
                | "delInstrText"
                | "moveFrom"
                | "moveTo"
                | "moveFromRangeStart"
                | "moveFromRangeEnd"
                | "moveToRangeStart"
                | "moveToRangeEnd"
                | "rPrChange"
                | "pPrChange"
                | "tblPrChange"
                | "tblPrExChange"
                | "tblGridChange"
                | "trPrChange"
                | "tcPrChange"
                | "sectPrChange"
                | "numberingChange"
                | "customXmlInsRangeStart"
                | "customXmlDelRangeStart"
                | "customXmlInsRangeEnd"
                | "customXmlDelRangeEnd"
                | "customXmlMoveFromRangeStart"
                | "customXmlMoveFromRangeEnd"
                | "customXmlMoveToRangeStart"
                | "customXmlMoveToRangeEnd"
                | "cellIns"
                | "cellDel"
                | "cellMerge" => {
                    risks.insert("revisions");
                }
                "vanish" | "webHidden" | "specVanish"
                    if !matches!(val, Some("0" | "false" | "off")) =>
                {
                    if part == "word/styles.xml" {
                        warnings.insert("hidden_style");
                    } else {
                        risks.insert("hidden");
                    }
                }
                "docVar" | "docVars" if part == "word/settings.xml" => {
                    risks.insert("docvars");
                }
                "object" | "control" | "altChunk" | "subDoc" | "instrText" | "fldSimple"
                | "drawing" | "pict" | "txbxContent" | "sdt" => {
                    risks.insert("complex");
                }
                _ => (),
            }
        }
        if uri == "http://schemas.microsoft.com/office/word/2010/wordml"
            && matches!(local, "conflictIns" | "conflictDel")
        {
            risks.insert("revisions");
        }
        if uri == "http://schemas.microsoft.com/office/word/2012/wordml" && local == "commentEx" {
            risks.insert("comments");
        }
        if (uri == REL || uri == REL_STRICT) && local == "Relationship" {
            if [rel_target, rel_type, rel_id]
                .iter()
                .any(|v| v.is_none_or(str::is_empty))
            {
                return Err(());
            }
            if let Some(mode) = target_mode {
                if mode.eq_ignore_ascii_case("external") {
                    risks.insert("external");
                } else if !mode.eq_ignore_ascii_case("internal") {
                    return Err(());
                }
            } else if rel_target.is_some_and(|v| v.contains("://") || v.starts_with("//")) {
                return Err(());
            }
        }
        if uri == "http://schemas.openxmlformats.org/markup-compatibility/2006"
            && local == "AlternateContent"
        {
            risks.insert("complex");
        }
        if stack.is_empty() {
            roots += 1;
            if roots > 1 {
                return Err(());
            }
        }
        if !empty {
            if stack.len() >= 128 {
                return Err(());
            }
            stack.push((name.into(), ns));
        }
    }
    if roots != 1 || !stack.is_empty() || (part == "word/document.xml" && document_bodies != 1) {
        return Err(());
    }
    Ok(())
}

fn metadata_field(uri: &str, local: &str, part: &str) -> bool {
    (part == "docprops/core.xml"
        && ((uri == "http://purl.org/dc/elements/1.1/" && local == "creator")
            || (uri == "http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
                && local == "lastModifiedBy")))
        || (part == "docprops/app.xml"
            && uri == "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"
            && matches!(local, "Company" | "Manager"))
}

pub(super) fn inspect(bytes: &[u8]) -> Value {
    let mut risks = BTreeSet::new();
    let mut warnings = BTreeSet::new();
    match super::package_parts(bytes) {
        Err(_) => {
            risks.insert("unverified");
        }
        Ok(parts) => {
            if !parts.contains_key("[Content_Types].xml")
                || !parts.contains_key("word/document.xml")
            {
                risks.insert("unverified");
            }
            let mut names = BTreeSet::new();
            for (name, data) in &parts {
                let lower = name.to_ascii_lowercase();
                if !names.insert(lower.clone())
                    || name.starts_with('/')
                    || name.contains('\\')
                    || name.split('/').any(|x| x == "." || x == "..")
                {
                    risks.insert("unverified");
                }
                if lower.starts_with("word/embeddings/")
                    || lower.starts_with("word/activex/")
                    || lower.starts_with("_xmlsignatures/")
                    || lower.ends_with("vbaproject.bin")
                    || lower.starts_with("customxml/")
                    || lower.starts_with("word/charts/")
                    || lower.starts_with("word/diagrams/")
                {
                    risks.insert("complex");
                }
                if (lower.ends_with(".xml") || lower.ends_with(".rels"))
                    && scan_xml(data, &lower, &mut risks, &mut warnings).is_err()
                {
                    risks.insert("unverified");
                }
            }
        }
    }
    // Style definitions may be unused, inherited, or apply by default. Do not call
    // them hidden text; require manual verification before a direct final snapshot.
    if warnings.contains("hidden_style") {
        risks.insert("hidden_style");
        warnings.remove("hidden_style");
    }
    let status = if risks.contains("unverified") || risks.contains("complex") {
        "internal"
    } else if risks.is_empty() {
        "ready"
    } else {
        "cleanup"
    };
    json!({"status":status,"risks":risks,"warnings":warnings,"scope":"仅检查支持的 DOCX 包结构；不证明内容、排版或收件对象正确，也不代表已发送。"})
}
