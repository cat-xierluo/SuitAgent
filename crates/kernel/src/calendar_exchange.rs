//! Offline iCalendar codec for the calendar exchange. The caller owns all
//! authorisation, persistence and confirmation; parsing never changes events.
use crate::{error, field, Reply};
use chrono::{DateTime, Local, LocalResult, NaiveDate, NaiveDateTime, TimeZone, Utc};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};
use uuid::Uuid;

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Change {
    pub uid: String,
    pub generation: String,
    pub sequence: u32,
    pub stamp: String,
    pub start: String,
    pub end: String,
    pub cancelled: bool,
    pub all_day: bool,
}

fn fail() -> String {
    "不支持或损坏的日历文件；原安排没有改变".into()
}

fn local_time(value: &str, date: bool) -> Result<String, String> {
    if date {
        let d = NaiveDate::parse_from_str(value, "%Y%m%d").map_err(|_| fail())?;
        return Ok(format!("{}T00:00", d.format("%Y-%m-%d")));
    }
    let naive = if let Some(utc) = value.strip_suffix('Z') {
        let n = NaiveDateTime::parse_from_str(utc, "%Y%m%dT%H%M%S").map_err(|_| fail())?;
        DateTime::<Utc>::from_naive_utc_and_offset(n, Utc)
            .with_timezone(&Local)
            .naive_local()
    } else {
        let n = NaiveDateTime::parse_from_str(value, "%Y%m%dT%H%M%S").map_err(|_| fail())?;
        // An ambiguous or nonexistent local wall time cannot safely be applied.
        if !matches!(Local.from_local_datetime(&n), LocalResult::Single(_)) {
            return Err("回传时间在本机时区不唯一，请手动核对".into());
        }
        n
    };
    if !matches!(Local.from_local_datetime(&naive), LocalResult::Single(_)) {
        return Err("回传时间在本机时区不唯一，请手动核对".into());
    }
    if naive.format("%S").to_string() != "00" {
        return Err("日程仅支持整分钟，请手动核对".into());
    }
    Ok(naive.format("%Y-%m-%dT%H:%M").to_string())
}

fn one<'a>(props: &'a HashMap<String, String>, name: &str) -> Result<&'a str, String> {
    props.get(name).map(String::as_str).ok_or_else(fail)
}

/// Conservative subset: unknown event UIDs are handled by the caller, while
/// recurrence, timezone definitions and malformed/ambiguous values fail closed.
pub(crate) fn parse(input: &str) -> Result<Vec<Change>, String> {
    if input.len() > 2_000_000
        || input.contains('\0')
        || input.contains('\r') && input.replace("\r\n", "").contains('\r')
    {
        return Err(fail());
    }
    let normalized = input.replace("\r\n", "\n");
    let mut lines: Vec<String> = Vec::new();
    for line in normalized.split('\n') {
        if line.starts_with(' ') || line.starts_with('\t') {
            let prev = lines.last_mut().ok_or_else(fail)?;
            prev.push_str(&line[1..]);
        } else if !line.is_empty() {
            if line.len() > 65_536 {
                return Err(fail());
            }
            lines.push(line.to_owned());
        }
    }
    let mut state = 0;
    let mut props = HashMap::new();
    let mut events = Vec::new();
    let mut version = false;
    // RFC 5545 §3.6: METHOD is optional and may occur only once.
    let mut method_cancel = None;
    for line in lines {
        match (state, line.as_str()) {
            (0, "BEGIN:VCALENDAR") => {
                state = 1;
                continue;
            }
            (1, "END:VCALENDAR") => {
                state = 3;
                continue;
            }
            (1, "BEGIN:VEVENT") => {
                props.clear();
                state = 2;
                continue;
            }
            (2, "BEGIN:VALARM") => {
                state = 4;
                continue;
            }
            (4, "END:VALARM") => {
                state = 2;
                continue;
            }
            (2, "END:VEVENT") => {
                let uid = one(&props, "UID")?;
                let generation = props
                    .get("X-SUITAGENT-GENERATION")
                    .ok_or("回传文件缺少导出代次，无法确定来源版本；请回原日程核对")?;
                if uid.is_empty() || uid.len() > 512 || uid.chars().any(char::is_control) {
                    return Err(fail());
                }
                if Uuid::parse_str(generation).is_err() {
                    return Err("回传文件缺少有效的导出代次，请回原日程核对".into());
                }
                let sequence = match props.get("SEQUENCE") {
                    Some(v) => v.parse::<u32>().map_err(|_| fail())?,
                    None => 0,
                };
                let stamp = one(&props, "DTSTAMP")?;
                let stamp_value = stamp.strip_suffix('Z').ok_or_else(fail)?;
                NaiveDateTime::parse_from_str(stamp_value, "%Y%m%dT%H%M%S").map_err(|_| fail())?;
                let cancelled = match props.get("STATUS").map(String::as_str) {
                    None | Some("CONFIRMED") | Some("TENTATIVE") => false,
                    Some("CANCELLED") => true,
                    _ => return Err(fail()),
                };
                let start = props
                    .get("DTSTART")
                    .or_else(|| props.get("DTSTART;VALUE=DATE"));
                let end = props.get("DTEND").or_else(|| props.get("DTEND;VALUE=DATE"));
                let all_day = props.contains_key("DTSTART;VALUE=DATE");
                if props.contains_key("DTSTART") && all_day
                    || props.contains_key("DTEND") && props.contains_key("DTEND;VALUE=DATE")
                    || (start.is_some() != end.is_some())
                    || (start.is_some() && all_day != props.contains_key("DTEND;VALUE=DATE"))
                {
                    return Err(fail());
                }
                let (start, end) = match (start, end) {
                    (Some(a), Some(b)) => (a.clone(), b.clone()),
                    (None, None) if cancelled => (String::new(), String::new()),
                    _ => return Err(fail()),
                };
                events.push(Change {
                    uid: uid.to_owned(),
                    generation: generation.to_owned(),
                    sequence,
                    stamp: stamp.to_owned(),
                    start,
                    end,
                    cancelled,
                    all_day,
                });
                if events.len() > 10000 {
                    return Err(fail());
                }
                state = 1;
                continue;
            }
            _ => {}
        }
        if state == 4 {
            if line.starts_with("BEGIN:") || line.starts_with("END:") {
                return Err(fail());
            }
            continue;
        }
        if line == "BEGIN:VTIMEZONE" || line.contains(";TZID=") {
            return Err("不支持具名时区或 VTIMEZONE，请使用 UTC 文件；原安排没有改变".into());
        }
        if state == 3 || state == 0 || line.starts_with("BEGIN:") || line.starts_with("END:") {
            return Err(fail());
        }
        let (key, value) = line.split_once(':').ok_or_else(fail)?;
        let name = key.split(';').next().ok_or_else(fail)?;
        if ["RRULE", "RDATE", "EXDATE", "RECURRENCE-ID"].contains(&name) {
            return Err("不支持重复日程或其例外，请单独核对；原安排没有改变".into());
        }
        if name.starts_with("X-APPLE-")
            && name.len() > "X-APPLE-".len()
            && name
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-')
        {
            continue;
        }
        if state == 1 {
            match key {
                "VERSION" if value == "2.0" && !version => version = true,
                "PRODID" | "CALSCALE" | "METHOD" | "X-WR-CALNAME" => {
                    if key == "METHOD" {
                        if method_cancel.is_some()
                            || !matches!(value, "PUBLISH" | "REQUEST" | "CANCEL")
                        {
                            return Err(fail());
                        }
                        method_cancel = Some(value == "CANCEL");
                    }
                }
                _ if name == "URL" || name == "ATTACH" => {}
                _ => return Err(fail()),
            }
        } else {
            // Never interpret recurrence, explicit TZIDs, attachments or alarms
            // as a single independent event. Harmless display fields are ignored.
            let key = match key {
                "DTSTART;VALUE=DATE-TIME" => "DTSTART",
                "DTEND;VALUE=DATE-TIME" => "DTEND",
                _ => key,
            };
            match key {
                "UID"
                | "X-SUITAGENT-GENERATION"
                | "DTSTAMP"
                | "SEQUENCE"
                | "DTSTART"
                | "DTEND"
                | "DTSTART;VALUE=DATE"
                | "DTEND;VALUE=DATE"
                | "STATUS" => {
                    if props.insert(key.to_owned(), value.to_owned()).is_some() {
                        return Err(fail());
                    }
                }
                _ if [
                    "SUMMARY",
                    "DESCRIPTION",
                    "LOCATION",
                    "TRANSP",
                    "CLASS",
                    "CREATED",
                    "LAST-MODIFIED",
                    "URL",
                    "ATTACH",
                ]
                .contains(&name) => {}
                _ => return Err(fail()),
            }
        }
    }
    if state != 3 || !version || events.is_empty() {
        return Err(fail());
    }
    if method_cancel == Some(true) && events.iter().any(|event| !event.cancelled) {
        return Err(fail());
    }
    Ok(events)
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('\n', "\\n")
        .replace('\r', "")
        .replace(';', "\\;")
        .replace(',', "\\,")
}
fn fold(out: &mut String, line: &str) {
    let mut width = 0;
    for ch in line.chars() {
        let n = ch.len_utf8();
        if width + n > 75 {
            out.push_str("\r\n ");
            width = 1;
        }
        out.push(ch);
        width += n;
    }
    out.push_str("\r\n");
}
fn utc_time(s: &str) -> Result<String, String> {
    let naive = NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").map_err(|_| fail())?;
    let local = match Local.from_local_datetime(&naive) {
        LocalResult::Single(x) => x,
        _ => return Err("日程时间在本机时区不唯一，请先核对".into()),
    };
    Ok(local
        .with_timezone(&Utc)
        .format("%Y%m%dT%H%M%SZ")
        .to_string())
}
pub(crate) struct Export<'a> {
    pub uid: &'a str,
    pub generation: &'a str,
    pub sequence: u32,
    pub start: &'a str,
    pub end: &'a str,
    pub title: &'a str,
}
pub(crate) fn render(rows: &[Export<'_>], stamp: &str) -> Result<String, String> {
    if rows.is_empty() {
        return Err("请选择需要导出的安排".into());
    }
    let stamp_value = stamp.strip_suffix('Z').ok_or_else(fail)?;
    NaiveDateTime::parse_from_str(stamp_value, "%Y%m%dT%H%M%S").map_err(|_| fail())?;
    let mut out = String::new();
    for line in [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//SuitAgent//Calendar Exchange//ZH",
        "CALSCALE:GREGORIAN",
    ] {
        fold(&mut out, line);
    }
    for row in rows {
        if row.uid.is_empty()
            || Uuid::parse_str(row.generation).is_err()
            || !row
                .uid
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-@.".contains(&b))
            || row.start >= row.end
        {
            return Err(fail());
        }
        for line in [
            "BEGIN:VEVENT".to_owned(),
            format!("UID:{}", row.uid),
            format!("X-SUITAGENT-GENERATION:{}", row.generation),
            format!("DTSTAMP:{stamp}"),
            format!("SEQUENCE:{}", row.sequence),
            format!("DTSTART:{}", utc_time(row.start)?),
            format!("DTEND:{}", utc_time(row.end)?),
            format!("SUMMARY:{}", escape(row.title)),
            "END:VEVENT".into(),
        ] {
            fold(&mut out, &line);
        }
    }
    fold(&mut out, "END:VCALENDAR");
    Ok(out)
}

/// Read just the queue size for the workday view. Opening an old workspace
/// must not initialize file exchange or copy the pending event payloads.
pub(crate) fn pending_count(root: &Path) -> Result<i64, String> {
    let c = Connection::open_with_flags(
        root.join("calendar.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    let tables:i64=c.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('exchange_changes','exchange_links')",[],|r|r.get(0)).map_err(error)?;
    match tables {
        0 => Ok(0),
        2 => c.query_row("SELECT count(*) FROM exchange_changes x JOIN exchange_links l ON l.uid=x.uid WHERE x.state='pending' AND l.active=1", [], |r|r.get(0)).map_err(error),
        _ => Err("日程回传清单不完整".into())
    }
}
fn database(root: &Path) -> Result<Connection, String> {
    let c = Connection::open_with_flags(
        root.join("calendar.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    c.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(error)?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS exchange_links(uid TEXT PRIMARY KEY, event_id TEXT NOT NULL, source TEXT NOT NULL, baseline TEXT NOT NULL, seq INTEGER NOT NULL, stamp TEXT NOT NULL, active INTEGER NOT NULL, UNIQUE(event_id,source)); CREATE TABLE IF NOT EXISTS exchange_zones(uid TEXT PRIMARY KEY, start_utc TEXT NOT NULL, end_utc TEXT NOT NULL); CREATE TABLE IF NOT EXISTS exchange_generations(uid TEXT PRIMARY KEY, generation TEXT NOT NULL); CREATE TABLE IF NOT EXISTS exchange_changes(id TEXT PRIMARY KEY, uid TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE, seq INTEGER NOT NULL, stamp TEXT NOT NULL, proposed TEXT NOT NULL, state TEXT NOT NULL);").map_err(error)?;
    Ok(c)
}
fn parse_json(s: &str) -> Result<Value, String> {
    serde_json::from_str(s).map_err(error)
}
fn current<'a>(events: &'a Value, id: &str) -> Result<&'a Value, String> {
    let found: Vec<_> = events
        .as_array()
        .ok_or("日程不可用")?
        .iter()
        .filter(|e| e["id"] == id)
        .collect();
    if found.len() != 1 {
        return Err("日程不存在或标识不唯一，请刷新".into());
    }
    Ok(found[0])
}
fn source(root: &Path, e: &Value) -> Result<&'static str, String> {
    let c = Connection::open_with_flags(
        root.join("calendar.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    let value: Option<String> = c
        .query_row(
            "SELECT data FROM events WHERE id=?1",
            [field(e, "id")?],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    match value {
        Some(s) if parse_json(&s)? == *e => Ok("personal"),
        Some(_) => Err("日程标识冲突，请先核对".into()),
        None => Ok("matter"),
    }
}
fn check_zone(c: &Connection, uid: &str, baseline: &Value) -> Result<(), String> {
    let stored: Option<(String, String)> = c
        .query_row(
            "SELECT start_utc,end_utc FROM exchange_zones WHERE uid=?1",
            [uid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    let expected = (
        utc_time(field(baseline, "start")?)?,
        utc_time(field(baseline, "end")?)?,
    );
    if stored.as_ref() != Some(&expected) {
        return Err("本机时区或时区规则已变化，请重新导出并核对".into());
    }
    Ok(())
}
fn read_input(p: &Value) -> Result<String, String> {
    let path = Path::new(field(p, "path")?);
    if !path.is_absolute() || path.is_symlink() {
        return Err("请选择本机日历文件".into());
    }
    let file = fs::File::open(path).map_err(error)?;
    if !file.metadata().map_err(error)?.is_file() {
        return Err("请选择普通日历文件".into());
    }
    let mut bytes = Vec::new();
    file.take(2_000_001)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    if bytes.len() > 2_000_000 {
        return Err("日历文件过大".into());
    }
    String::from_utf8(bytes).map_err(|_| "日历文件不是 UTF-8".into())
}
fn write_new(path: &str, contents: &str) -> Result<(), String> {
    let path = Path::new(path);
    if !path.is_absolute()
        || path
            .extension()
            .and_then(|x| x.to_str())
            .map(|x| !x.eq_ignore_ascii_case("ics"))
            .unwrap_or(true)
    {
        return Err("请选择新的 .ics 绝对路径".into());
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(path)
        .map_err(|e| format!("无法创建新文件：{e}"))?;
    file.write_all(contents.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|e| format!("写入失败，请检查刚创建的文件：{e}"))
}

/// Caller has owner authorization and the workspace writer gate. `events`
/// must be rebuilt from both authoritative sources while holding that gate.
pub(crate) fn execute(root: &Path, matters: &Value, events: &Value, op: &str, p: &Value) -> Reply {
    let mut c = database(root)?;
    match op {
        "calendar.exchange.export" => {
            let selections = p["items"]
                .as_array()
                .filter(|v| !v.is_empty() && v.len() <= 10000)
                .ok_or("请选择需要导出的安排")?;
            let include_title = p["includeTitle"].as_bool().ok_or("请选择是否带出标题")?;
            let path = field(p, "path")?;
            let mut seen = std::collections::HashSet::new();
            let mut entries = Vec::new();
            for selection in selections {
                let id = field(selection, "id")?;
                if !seen.insert(id.to_owned()) {
                    return Err("不能重复选择同一日程".into());
                }
                let e = current(events, id)?;
                if selection["revision"] != e["revision"] || !e["revision"].is_i64() {
                    return Err("所选安排已变化，请刷新".into());
                }
                entries.push((e.clone(), source(root, e)?));
            }
            let tx = c
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(error)?;
            let stamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
            let mut output = Vec::new();
            for (e, origin) in entries {
                let id = field(&e, "id")?;
                let prior: Option<(String, i64)> = tx
                    .query_row(
                        "SELECT uid,seq FROM exchange_links WHERE event_id=?1 AND source=?2",
                        params![id, origin],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(error)?;
                let (uid, seq) = match prior {
                    Some((uid, seq)) => (
                        uid,
                        seq.checked_add(1)
                            .filter(|v| *v <= u32::MAX as i64)
                            .ok_or("导出版本溢出")?,
                    ),
                    None => (format!("{}@suitagent.local", Uuid::new_v4()), 0),
                };
                let pending: bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM exchange_changes WHERE uid=?1 AND state='pending')",[&uid],|row|row.get(0)).map_err(error)?;
                if pending {
                    return Err("本次选择含尚待核对的回传，请先采纳变化或保留原安排，再导出。未生成新文件。".into());
                }
                tx.execute("INSERT INTO exchange_links(uid,event_id,source,baseline,seq,stamp,active) VALUES(?1,?2,?3,?4,?5,?6,1) ON CONFLICT(event_id,source) DO UPDATE SET baseline=excluded.baseline,seq=excluded.seq,stamp=excluded.stamp,active=1", params![uid,id,origin,e.to_string(),seq,stamp]).map_err(error)?;
                let generation = Uuid::new_v4().to_string();
                tx.execute("INSERT INTO exchange_generations(uid,generation) VALUES(?1,?2) ON CONFLICT(uid) DO UPDATE SET generation=excluded.generation", params![uid,generation]).map_err(error)?;
                tx.execute("INSERT INTO exchange_zones(uid,start_utc,end_utc) VALUES(?1,?2,?3) ON CONFLICT(uid) DO UPDATE SET start_utc=excluded.start_utc,end_utc=excluded.end_utc", params![uid,utc_time(field(&e,"start")?)?,utc_time(field(&e,"end")?)?]).map_err(error)?;

                output.push((
                    uid,
                    generation,
                    seq as u32,
                    field(&e, "start")?.to_owned(),
                    field(&e, "end")?.to_owned(),
                    if include_title {
                        field(&e, "title")?.to_owned()
                    } else {
                        "忙碌".into()
                    },
                ));
            }
            let rows: Vec<_> = output
                .iter()
                .map(|(uid, generation, seq, start, end, title)| Export {
                    uid,
                    generation,
                    sequence: *seq,
                    start,
                    end,
                    title,
                })
                .collect();
            let contents = render(&rows, &stamp)?;
            write_new(path, &contents)?;
            tx.commit()
                .map_err(|e| format!("文件已创建，但交换记录未保存，请勿使用该文件：{e}"))?;
            Ok(json!({"count":rows.len(),"timezone":"本机时区，文件以 UTC 表示","path":path}))
        }
        "calendar.exchange.import" => {
            let changes = parse(&read_input(p)?)?;
            let tx = c
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(error)?;
            let mut added = 0;
            let mut duplicate = 0;
            let mut seen = std::collections::HashSet::new();
            for change in changes {
                if !seen.insert(change.uid.clone()) {
                    return Err("文件含同一日程的多个版本，请分别核对；未导入任何变化".into());
                }
                // Fingerprint the wire representation before timezone conversion.
                let wire = json!({"generation":change.generation,"start":change.start,"end":change.end,"cancelled":change.cancelled,"allDay":change.all_day});
                let fingerprint = format!(
                    "{:x}",
                    Sha256::digest(
                        format!(
                            "{}\0{}\0{}\0{}",
                            change.uid, change.sequence, change.stamp, wire
                        )
                        .as_bytes()
                    )
                );
                let existing: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM exchange_changes WHERE fingerprint=?1)",
                        [&fingerprint],
                        |r| r.get(0),
                    )
                    .map_err(error)?;
                if existing {
                    duplicate += 1;
                    continue;
                }
                let link: Option<(String,String,i64,String,i64)> = tx.query_row("SELECT event_id,baseline,seq,stamp,active FROM exchange_links WHERE uid=?1", [&change.uid], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(error)?;
                let (_, baseline, seq, stamp, active) =
                    link.ok_or("文件含未授权的日程标识，未导入任何变化")?;
                if active != 1 {
                    return Err("日程交换已断开，旧文件不能回传".into());
                }
                let generation: Option<String> = tx
                    .query_row(
                        "SELECT generation FROM exchange_generations WHERE uid=?1",
                        [&change.uid],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(error)?;
                if generation.as_deref() != Some(change.generation.as_str()) {
                    return Err("回传来自旧导出版本，请使用最新文件并回原日程核对".into());
                }
                let old = parse_json(&baseline)?;
                check_zone(&tx, &change.uid, &old)?;
                let (start, end) = if change.start.is_empty() {
                    (String::new(), String::new())
                } else {
                    (
                        local_time(&change.start, change.all_day)?,
                        local_time(&change.end, change.all_day)?,
                    )
                };
                if !start.is_empty() && end <= start {
                    return Err(fail());
                }
                let proposed = json!({"start":start,"end":end,"cancelled":change.cancelled,"allDay":change.all_day});
                let unchanged = !change.cancelled
                    && !change.all_day
                    && old["start"] == proposed["start"]
                    && old["end"] == proposed["end"];
                let order =
                    (change.sequence as i64, change.stamp.as_str()).cmp(&(seq, stamp.as_str()));
                if order.is_lt() || (order.is_eq() && !unchanged) {
                    return Err("回传版本过旧或时间相同但内容不同，请人工核对".into());
                }
                if unchanged {
                    tx.execute("UPDATE exchange_changes SET state='superseded' WHERE uid=?1 AND state='pending'", [&change.uid]).map_err(error)?;
                    // Record even unchanged returns so exact retries remain idempotent.
                    tx.execute("INSERT INTO exchange_changes(id,uid,fingerprint,seq,stamp,proposed,state) VALUES(?1,?2,?3,?4,?5,?6,'unchanged')", params![Uuid::new_v4().to_string(),change.uid,fingerprint,change.sequence,change.stamp,proposed.to_string()]).map_err(error)?;
                    tx.execute(
                        "UPDATE exchange_links SET seq=?1,stamp=?2 WHERE uid=?3",
                        params![change.sequence, change.stamp, change.uid],
                    )
                    .map_err(error)?;
                    continue;
                }
                tx.execute("UPDATE exchange_changes SET state='superseded' WHERE uid=?1 AND state='pending'", [&change.uid]).map_err(error)?;
                tx.execute("INSERT INTO exchange_changes(id,uid,fingerprint,seq,stamp,proposed,state) VALUES(?1,?2,?3,?4,?5,?6,'pending')", params![Uuid::new_v4().to_string(),change.uid,fingerprint,change.sequence,change.stamp,proposed.to_string()]).map_err(error)?;
                tx.execute(
                    "UPDATE exchange_links SET seq=?1,stamp=?2 WHERE uid=?3",
                    params![change.sequence, change.stamp, change.uid],
                )
                .map_err(error)?;
                added += 1;
            }
            tx.commit().map_err(error)?;
            Ok(json!({"added":added,"duplicate":duplicate}))
        }
        "calendar.exchange.list" => {
            let mut stmt = c.prepare("SELECT x.id,x.proposed,l.baseline,l.source,l.event_id FROM exchange_changes x JOIN exchange_links l ON l.uid=x.uid WHERE x.state='pending' AND l.active=1 ORDER BY x.rowid DESC").map_err(error)?;
            let mut rows = stmt.query([]).map_err(error)?;
            let mut result = Vec::new();
            while let Some(r) = rows.next().map_err(error)? {
                let id: String = r.get(0).map_err(error)?;
                let proposed: String = r.get(1).map_err(error)?;
                let baseline: String = r.get(2).map_err(error)?;
                let origin: String = r.get(3).map_err(error)?;
                let event_id: String = r.get(4).map_err(error)?;
                let baseline = parse_json(&baseline)?;
                let now = current(events, &event_id).ok();
                let stale = now != Some(&baseline);
                let protected = origin != "personal"
                    || baseline["kind"] == "庭审"
                    || baseline["kind"] == "期限";
                result.push(json!({"id":id,"original":baseline,"proposed":parse_json(&proposed)?,"stale":stale,"protected":protected}));
            }
            Ok(json!(result))
        }
        "calendar.exchange.decide" => {
            if p["confirm"] != true {
                return Err("请本人确认处理方式".into());
            }
            let id = field(p, "id")?;
            let action = field(p, "action")?;
            if !["keep", "accept"].contains(&action) {
                return Err("处理方式无效".into());
            }
            let tx = c
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(error)?;
            let row: Option<(String,String,String,String,String)> = tx.query_row("SELECT x.uid,x.proposed,l.baseline,l.source,l.event_id FROM exchange_changes x JOIN exchange_links l ON l.uid=x.uid WHERE x.id=?1 AND x.state='pending' AND l.active=1", [id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(error)?;
            let (uid, proposed, baseline, origin, event_id) =
                row.ok_or("该变化已处理、过期或断开，请刷新")?;
            if action == "accept" {
                let baseline = parse_json(&baseline)?;
                let proposed = parse_json(&proposed)?;
                check_zone(&tx, &uid, &baseline)?;
                if origin != "personal" || baseline["kind"] == "庭审" || baseline["kind"] == "期限"
                {
                    return Err("原案日程、正式庭期和期限须回原案核对".into());
                }
                if proposed["allDay"] == true {
                    return Err("全天安排须手动核对；现有日程不支持全天类型".into());
                }
                if current(events, &event_id)? != &baseline {
                    return Err("原安排已变化，请刷新并回原日程核对".into());
                }
                let stored: String = tx
                    .query_row(
                        "SELECT data FROM events WHERE id=?1 AND revision=?2",
                        params![event_id, baseline["revision"].as_i64().ok_or("原修订无效")?],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(error)?
                    .ok_or("原安排已变化")?;
                if parse_json(&stored)? != baseline {
                    return Err("原安排已变化".into());
                }
                // Recheck the case binding and the protected kind even for deletion.
                let moved = suitagent_calendar::validate_exchange_move(
                    &baseline,
                    if proposed["cancelled"] == true {
                        field(&baseline, "start")?
                    } else {
                        field(&proposed, "start")?
                    },
                    if proposed["cancelled"] == true {
                        field(&baseline, "end")?
                    } else {
                        field(&proposed, "end")?
                    },
                    matters,
                )?;
                if proposed["cancelled"] == true {
                    tx.execute(
                        "DELETE FROM events WHERE id=?1 AND revision=?2",
                        params![event_id, baseline["revision"].as_i64()],
                    )
                    .map_err(error)?;
                } else {
                    tx.execute(
                        "UPDATE events SET revision=?1,data=?2 WHERE id=?3 AND revision=?4",
                        params![
                            moved["revision"].as_i64(),
                            moved.to_string(),
                            event_id,
                            baseline["revision"].as_i64()
                        ],
                    )
                    .map_err(error)?;
                }
                tx.execute("UPDATE exchange_links SET active=0 WHERE uid=?1", [&uid])
                    .map_err(error)?;
            }
            tx.execute(
                "UPDATE exchange_changes SET state=?1 WHERE id=?2 AND state='pending'",
                params![if action == "keep" { "kept" } else { "accepted" }, id],
            )
            .map_err(error)?;
            tx.commit().map_err(error)?;
            Ok(json!({"id":id,"action":action}))
        }
        "calendar.exchange.disconnect" => {
            if p["confirm"] != true {
                return Err("请本人确认断开文件交换".into());
            }
            let tx = c
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(error)?;
            tx.execute("UPDATE exchange_links SET active=0", [])
                .map_err(error)?;
            tx.execute(
                "UPDATE exchange_changes SET state='disconnected' WHERE state='pending'",
                [],
            )
            .map_err(error)?;
            tx.commit().map_err(error)?;
            Ok(json!({"disconnected":true}))
        }
        _ => Err("不支持的日历交换操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn folds_utf8_and_roundtrips_without_private_fields() {
        let title = "咨询，分号;与\\折行\n".repeat(20);
        let ics = render(
            &[Export {
                uid: "opaque-123@suitagent.local",
                generation: "94dbe19e-82c0-4c01-8ada-752b2a213189",
                sequence: 2,
                start: "2027-01-05T09:00",
                end: "2027-01-05T10:00",
                title: &title,
            }],
            "20261227T000000Z",
        )
        .unwrap();
        assert!(ics.split("\r\n").all(|line| line.len() <= 75));
        assert!(!ics.replace("\r\n", "").contains('\n'));
        let changes = parse(&ics).unwrap();
        assert_eq!(
            local_time(&changes[0].start, false).unwrap(),
            "2027-01-05T09:00"
        );
        assert_eq!(changes[0].sequence, 2);
    }
    #[test]
    fn rejects_recurrence_timezone_and_duplicate_values() {
        let source = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:x\r\nX-SUITAGENT-GENERATION:94dbe19e-82c0-4c01-8ada-752b2a213189\r\nDTSTAMP:20270101T000000Z\r\nDTSTART:20270105T090000\r\nDTEND:20270105T100000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        assert_eq!(parse(source).unwrap().len(), 1);
        for line in [
            "RRULE:FREQ=DAILY",
            "DTSTART;TZID=Asia/Shanghai:20270105T090000",
            "UID:y",
            "BEGIN:VALARM",
        ] {
            assert!(
                parse(&source.replace("END:VEVENT", &format!("{line}\r\nEND:VEVENT"))).is_err()
            );
        }
    }
    #[test]
    fn calendar_method_is_optional_but_must_be_unique() {
        // RFC 5545 §3.6: calendar-level METHOD is optional and single-valued.
        // This fixture is only parsed in memory; no calendar or database is opened.
        let source = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:fictional\r\nX-SUITAGENT-GENERATION:94dbe19e-82c0-4c01-8ada-752b2a213189\r\nDTSTAMP:20270101T000000Z\r\nDTSTART:20270105T090000\r\nDTEND:20270105T100000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let with_method =
            |method: &str| source.replace("BEGIN:VEVENT", &format!("{method}\r\nBEGIN:VEVENT"));
        let absent = parse(source).unwrap();
        for method in ["METHOD:PUBLISH", "METHOD:REQUEST"] {
            assert_eq!(parse(&with_method(method)).unwrap(), absent);
        }
        assert!(parse(&with_method("METHOD:REPLY")).is_err());
        assert!(parse(&with_method("METHOD:CANCEL")).is_err());
        let cancelled = source.replace(
            "DTSTART:20270105T090000\r\nDTEND:20270105T100000",
            "STATUS:CANCELLED",
        );
        let cancel_method = cancelled.replace("BEGIN:VEVENT", "METHOD:CANCEL\r\nBEGIN:VEVENT");
        assert_eq!(parse(&cancel_method).unwrap(), parse(&cancelled).unwrap());
        for methods in [
            "METHOD:PUBLISH\r\nMETHOD:PUBLISH",
            "METHOD:REQUEST\r\nMETHOD:REQUEST",
            "METHOD:PUBLISH\r\nMETHOD:REQUEST",
            "METHOD:REQUEST\r\nMETHOD:PUBLISH",
        ] {
            assert!(
                parse(&with_method(methods)).is_err(),
                "calendar-level METHOD must be unique"
            );
        }
        assert!(
            parse(&cancel_method.replace("BEGIN:VEVENT", "METHOD:CANCEL\r\nBEGIN:VEVENT")).is_err()
        );
    }
    #[test]
    fn all_day_end_is_exclusive_and_cancellation_needs_no_dates() {
        let source = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:x\r\nX-SUITAGENT-GENERATION:94dbe19e-82c0-4c01-8ada-752b2a213189\r\nDTSTAMP:20270101T000000Z\r\nDTSTART;VALUE=DATE:20270105\r\nDTEND;VALUE=DATE:20270106\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let x = parse(source).unwrap();
        assert!(x[0].all_day);
        assert_eq!(local_time(&x[0].end, true).unwrap(), "2027-01-06T00:00");
        let cancel = source.replace(
            "DTSTART;VALUE=DATE:20270105\r\nDTEND;VALUE=DATE:20270106",
            "STATUS:CANCELLED",
        );
        assert!(parse(&cancel).unwrap()[0].cancelled);
    }
}
