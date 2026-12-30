//! Owner-only working proposals, deliberately separate from formal calendar and ledger writes.
use super::{error, field, ledger, Reply};
use chrono::NaiveDateTime;
use rusqlite::{
    params, Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;
use uuid::Uuid;

const STORE: &str = "calendar-proposals.sqlite";
const MAX_REVISION: u64 = 9_007_199_254_740_991;
const INPUTS: &[&str] = &[
    "id", "branchId", "title", "start", "end", "source", "eventId", "location", "notes",
];

fn open(root: &Path, write: bool) -> Result<Option<Connection>, String> {
    let path = root.join(STORE);
    if !write && !path.try_exists().map_err(error)? && !path.is_symlink() {
        return Ok(None);
    }
    if path.is_symlink() || (path.exists() && !path.is_file()) {
        return Err("待核庭期库路径异常".into());
    }
    let flags = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let db = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)
        .map_err(error)?;
    let empty: bool = db
        .query_row("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
            r.get(0)
        })
        .map_err(error)?;
    if empty && !write {
        return Ok(None);
    }
    if empty && write {
        db.execute_batch("BEGIN IMMEDIATE;\n            CREATE TABLE IF NOT EXISTS proposals (proposal_id TEXT PRIMARY KEY, matter_id TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL);\n            CREATE TABLE IF NOT EXISTS receipts (request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, response TEXT NOT NULL);\n            COMMIT;").map_err(error)?;
    }
    Ok(Some(db))
}
fn keys(p: &Value, allowed: &[&str]) -> Result<(), String> {
    if p.as_object()
        .is_none_or(|o| o.keys().any(|k| !allowed.contains(&k.as_str())))
    {
        return Err("待核庭期含未知字段或不支持的参数".into());
    }
    Ok(())
}
fn bounded<'a>(p: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    let value = field(p, key)?;
    if value.len() > max || value.contains('\0') {
        return Err(format!("{key} 字段无效或过长"));
    }
    Ok(value)
}
fn stamp(v: &Value) -> String {
    format!("sha256:{:x}", Sha256::digest(v.to_string().as_bytes()))
}
fn revision(p: &Value) -> Result<u64, String> {
    p["revision"]
        .as_u64()
        .filter(|v| *v > 0 && *v <= MAX_REVISION)
        .ok_or("请核对提议当前修订号".into())
}
fn proposal_id(p: &Value) -> Result<&str, String> {
    let key = field(p, "proposalId")?;
    if key
        .strip_prefix("calendar-proposal-")
        .is_none_or(|v| Uuid::parse_str(v).is_err())
    {
        return Err("待核庭期标识无效".into());
    }
    Ok(key)
}
fn read(root: &Path, id: &str) -> Reply {
    ledger(root, "matter.get", &json!({"id":id}))
}
fn writable(m: &Value) -> bool {
    m["writable"] == true && m["status"] != "archived"
}
fn branch_exists(m: &Value, branch: &Value) -> bool {
    m["branches"]
        .as_array()
        .is_some_and(|rows| rows.iter().any(|b| b["id"] == *branch))
}
fn parse_time(p: &Value, key: &str) -> Result<Option<String>, String> {
    if p[key].is_null() {
        return Ok(None);
    }
    let s = field(p, key)?;
    let dt = NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M")
        .map_err(|_| format!("{key} 须由本人明确填写完整日期与时间，缺项留空"))?;
    if s.len() != 16 || dt.format("%Y-%m-%dT%H:%M").to_string() != s {
        return Err(format!("{key} 须由本人明确填写完整日期与时间，缺项留空"));
    }
    Ok(Some(s.to_owned()))
}
fn evidence(root: &Path, id: &str, matter: &Value, source: &Value, strict: bool) -> Reply {
    match source["kind"].as_str() {
        Some("manual") => {
            keys(source, &["kind", "note"])?;
            bounded(source, "note", 4096)?;
            Ok(source.clone())
        }
        Some("file") => {
            keys(source, &["kind", "path", "version", "page", "quote"])?;
            let path = bounded(source, "path", 1024)?;
            let version = bounded(source, "version", 256)?;
            let quote = bounded(source, "quote", 4096)?;
            let checked;
            let matter = if strict {
                matter
            } else {
                checked = ledger(root, "matter.files", &json!({"id":id}))?;
                &checked
            };
            let excerpt = suitagent_reader::execute(
                root,
                matter,
                "file.excerpt",
                &json!({"id":id,"path":path,"version":version,"page":source["page"]}),
            )?;
            if excerpt["text"].as_str().is_none_or(|t| !t.contains(quote)) {
                return Err("所选原文不在当前版本的提取内容中，须重新核对原件".into());
            }
            Ok(
                json!({"kind":"file","path":path,"version":version,"page":excerpt["page"],"quote":quote,"excerptStamp":stamp(&excerpt["text"])}),
            )
        }
        _ => Err("须明确原文依据或人工填写依据".into()),
    }
}
fn fetch(db: &Connection, id: &str, key: &str) -> Reply {
    let row = db
        .query_row(
            "SELECT body,revision FROM proposals WHERE proposal_id=?1 AND matter_id=?2",
            params![key, id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, u64>(1)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("待核庭期不存在或不属于此案")?;
    let body: Value = serde_json::from_str(&row.0).map_err(error)?;
    if body["id"] != id
        || body["proposalId"] != key
        || body["revision"] != row.1
        || !matches!(body["status"].as_str(), Some("pending" | "withdrawn"))
    {
        return Err("待核庭期存储内容异常".into());
    }
    Ok(body)
}
fn formal(m: &Value, branch: &Value) -> Vec<Value> {
    m["events"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|e| e["branchId"] == *branch && e["kind"] == "庭审")
        .cloned()
        .collect()
}
const MAX_HISTORY: usize = 128;

fn candidate_field(
    p: &Value,
    old: Option<&Value>,
    key: &str,
    max: usize,
) -> Result<Option<Value>, String> {
    let Some(v) = p
        .get(key)
        .or_else(|| old.and_then(|o| o["preview"].get(key)))
    else {
        return Ok(None);
    };
    if v.is_null() {
        return Ok(Some(Value::Null));
    }
    let text = v.as_str().ok_or("地点和备注须为文本或空值")?;
    if text.trim().is_empty()
        || text.len() > max
        || text
            .chars()
            .any(|c| c.is_control() && !(key == "notes" && matches!(c, '\n' | '\r' | '\t')))
    {
        return Err("地点或备注无效、过长或含控制字符；未知时用 null".into());
    }
    Ok(Some(v.clone()))
}
fn snapshot(p: &Value, rev: &Value, legacy: bool) -> Value {
    let mut v = json!({"revision":rev,"previewStamp":p["stamp"],"title":p["title"],
        "start":p["start"],"end":p["end"],"location":p["location"],"notes":p["notes"],
        "locationRecorded":p.get("location").is_some(),"notesRecorded":p.get("notes").is_some(),
        "locationBasis":p["locationBasis"],"notesBasis":p["notesBasis"],
        "source":p["source"],"sourceDigest":stamp(&p["source"]),"legacy":legacy});
    v["snapshotStamp"] = json!(stamp(&v));
    v
}
fn source_identity(source: &Value) -> String {
    // Multiple excerpts from the same file version are not two notifications.
    if source["kind"] == "file" {
        stamp(&json!(["file", source["path"], source["version"]]))
    } else {
        stamp(source)
    }
}
fn history(row: &Value) -> Result<(Vec<Value>, bool), String> {
    let revision = row["revision"].as_u64().ok_or("提议修订不可核验")?;
    let current = snapshot(&row["preview"], &row["revision"], false);
    if let Some(rows) = row.get("sourceHistory") {
        let rows = rows
            .as_array()
            .filter(|r| !r.is_empty() && r.len() <= MAX_HISTORY)
            .ok_or("提议来源历史不可核验")?;
        let complete = row["historyCoverageComplete"]
            .as_bool()
            .ok_or("提议来源历史标识缺失")?;
        let mut last = 0;
        for item in rows {
            let rev = item["revision"]
                .as_u64()
                .filter(|r| *r > last && *r <= revision)
                .ok_or("提议来源历史修订异常")?;
            let mut signed = item.clone();
            signed
                .as_object_mut()
                .ok_or("来源历史快照异常")?
                .remove("snapshotStamp");
            if item["snapshotStamp"] != stamp(&signed)
                || item["sourceDigest"] != stamp(&item["source"])
                || (complete && rev != last + 1)
            {
                return Err("提议来源历史摘要或修订异常".into());
            }
            last = rev;
        }
        if row["status"] == "pending" && (last != revision || rows.last() != Some(&current)) {
            return Err("提议来源历史当前修订不匹配".into());
        }
        if row["status"] == "pending" {
            let expected = &row["preview"]["priorHistoryStamp"];
            if rows.len() > 1 && expected != &stamp(&json!([&rows[..rows.len() - 1], complete])) {
                return Err("提议历史与已确认预览不匹配".into());
            }
        }
        return Ok((rows.clone(), complete));
    }
    // Older rows contain at most an immediate predecessor. Do not
    // infer a missing origin or describe a legacy snapshot as complete.
    let mut known = Vec::new();
    let p = &row["preview"]["priorProposal"];
    if p["revision"]
        .as_u64()
        .is_some_and(|r| r.checked_add(1) == Some(revision))
        && p["source"].is_object()
        && p["stamp"].is_string()
    {
        known.push(snapshot(p, &p["revision"], true));
    }
    known.push(current);
    Ok((known, false))
}
fn preview(root: &Path, p: &Value, m: &Value, old: Option<&Value>, strict: bool) -> Reply {
    let id = field(p, "id")?;
    let branch = field(p, "branchId")?;
    if !writable(m) || !branch_exists(m, &p["branchId"]) {
        return Err("案卷只读、已归档或程序不匹配".into());
    }
    let title = bounded(p, "title", 600)?;
    if title.chars().count() > 200 || title.chars().any(char::is_control) {
        return Err("庭期标题无效或过长".into());
    }
    let start = parse_time(p, "start")?;
    let end = parse_time(p, "end")?;
    if matches!((&start,&end), (Some(a),Some(b)) if a >= b) {
        return Err("结束时间须晚于开始时间".into());
    }
    let missing: Vec<_> = [("start", start.is_none()), ("end", end.is_none())]
        .into_iter()
        .filter_map(|(k, missing)| missing.then_some(k))
        .collect();
    let events = formal(m, &p["branchId"]);
    let event = if p["eventId"].is_null() {
        Value::Null
    } else {
        let key = field(p, "eventId")?;
        events
            .iter()
            .find(|e| e["id"] == key)
            .ok_or("所选原案庭期不存在或不属于此程序")?
            .clone()
    };
    let source = evidence(root, id, m, &p["source"], strict)?;
    if let Some(old) = old {
        if old["status"] != "pending"
            || old["revision"] != revision(p)?
            || old["preview"]["branchId"] != branch
            || old["preview"]["eventId"] != p["eventId"]
        {
            return Err("已撤回、版本已变化或提议绑定不一致，须重新读取".into());
        }
    }
    let mut out = json!({"id":id,"branchId":branch,"eventId":p["eventId"],"kind":"庭审","title":title,"start":start,"end":end,"source":source,"missing":missing,"matterRevision":m["revision"],"formalOriginal":event,"formalHearings":events,"priorProposal":old.map(|o|json!({"proposalId":o["proposalId"],"revision":o["revision"],"stamp":o["preview"]["stamp"],"title":o["preview"]["title"],"start":o["preview"]["start"],"end":o["preview"]["end"],"source":o["preview"]["source"]}))});
    for (key, max) in [("location", 1024), ("notes", 4096)] {
        let basis = format!("{key}Basis");
        if let Some(v) = candidate_field(p, old, key, max)? {
            if p.get(key).is_some() {
                let rev = old
                    .and_then(|o| o["revision"].as_u64())
                    .unwrap_or(0)
                    .checked_add(1)
                    .filter(|r| *r <= MAX_REVISION)
                    .ok_or("提议修订号超限")?;
                out[&basis] = json!({"kind":if v.is_null() {"owner-cleared"} else {"owner-entered"},
                    "revision":rev,"sourceContextDigest":stamp(&source)});
            } else if let Some(prior) = old.and_then(|o| o["preview"].get(&basis)) {
                out[&basis] = prior.clone();
            }
            out[key] = v;
        }
        if let Some(v) = old.and_then(|o| o["preview"].get(key)) {
            out["priorProposal"][key] = v.clone();
        }
        if let Some(v) = old.and_then(|o| o["preview"].get(&basis)) {
            out["priorProposal"][&basis] = v.clone();
        }
    }
    if let Some(old) = old {
        let (items, complete) = history(old)?;
        if items.len() >= MAX_HISTORY {
            return Err("待核庭期来源历史已达上限，请保留现有记录并另建提议".into());
        }
        out["priorHistoryStamp"] = json!(stamp(&json!([items, complete])));
    }
    out["stamp"] = json!(stamp(&out));
    Ok(out)
}
fn decorate(root: &Path, m: &Value, mut row: Value) -> Value {
    // Readback is diagnostic only: a changed source will never silently rebind a proposal.
    let p = &row["preview"];
    let branch = &p["branchId"];
    let source = &p["source"];
    let source_status = if source["kind"] == "manual" {
        "manual"
    } else {
        let version = source["version"].as_str().unwrap_or("");
        let path = source["path"].as_str().unwrap_or("");
        match ledger(root, "matter.files", &json!({"id":row["id"]}))
            .and_then(|fm| suitagent_reader::verify_reference(&fm, path, version))
        {
            Ok(()) => "unchanged",
            Err(_) => "unverified",
        }
    };
    let formal_changed = !branch_exists(m, branch)
        || m["revision"] != p["matterRevision"]
        || json!(formal(m, branch)) != p["formalHearings"];
    row["sourceStatus"] = json!(source_status);
    row["matterChanged"] = json!(formal_changed);
    row["readonly"] = json!(!writable(m));
    row
}
fn request<'a>(p: &'a Value) -> Result<&'a str, String> {
    let id = bounded(p, "requestId", 160)?;
    if id.chars().any(char::is_control) {
        return Err("请求号无效".into());
    }
    if p["confirm"] != true {
        return Err("须本人核对后明确确认".into());
    }
    Ok(id)
}
fn prior(tx: &Transaction<'_>, request: &str, fingerprint: &str) -> Result<Option<Value>, String> {
    let old = tx
        .query_row(
            "SELECT fingerprint,response FROM receipts WHERE request_id=?1",
            [request],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(error)?;
    match old {
        Some((f, r)) if f == fingerprint => Ok(Some(serde_json::from_str(&r).map_err(error)?)),
        Some(_) => Err("请求号已用于不同意图，请重新核对并使用新请求号".into()),
        None => Ok(None),
    }
}
fn inspect_store(root: &Path) -> Result<Option<Connection>, String> {
    // Prevent sidecar creation or journal recovery before opening the draft DB.
    let path = root.join(STORE);
    if !path.try_exists().map_err(error)? && !path.is_symlink() {
        return Ok(None);
    }
    if path.is_symlink() || !path.is_file() {
        return Err("尚无可核验的待核庭期库".into());
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        match std::fs::symlink_metadata(root.join(format!("{STORE}{suffix}"))) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err("待核庭期库存在未确认辅助文件".into()),
        }
    }
    let mut header = [0u8; 20];
    use std::io::Read;
    std::fs::File::open(&path)
        .and_then(|mut f| f.read_exact(&mut header))
        .map_err(error)?;
    if &header[..16] != b"SQLite format 3\0" || header[18] != 1 || header[19] != 1 {
        return Err("待核庭期库格式或日志模式不可核验".into());
    }
    open(root, false)
}

fn verify_snapshot_source(root: &Path, id: &str, m: &Value, source: &Value) -> Result<(), String> {
    match source["kind"].as_str() {
        Some("manual") => {
            bounded(source, "note", 4096)?;
        }
        Some("file") => {
            let path = field(source, "path")?;
            let version = field(source, "version")?;
            let excerpt = suitagent_reader::execute(
                root,
                m,
                "file.excerpt",
                &json!({"id":id,"path":path,"version":version,"page":source["page"]}),
            )?;
            if excerpt["version"] != version
                || excerpt["page"] != source["page"]
                || source["excerptStamp"] != stamp(&excerpt["text"])
                || excerpt["text"].as_str().is_none_or(|s| {
                    !s.contains(
                        source["quote"]
                            .as_str()
                            .filter(|q| !q.is_empty())
                            .unwrap_or("\0"),
                    )
                })
            {
                return Err("原通知版本或引文已变化，请重新核对".into());
            }
        }
        _ => return Err("原依据不可核验".into()),
    };
    Ok(())
}

// Never route this preview through the ordinary ledger query: those
// queries may recover an interrupted formal write.
fn decision_preview(root: &Path, p: &Value) -> Reply {
    keys(
        p,
        &[
            "id",
            "proposalId",
            "revision",
            "action",
            "targetEventId",
            "targetRevision",
        ],
    )?;
    let id = field(p, "id")?;
    let key = proposal_id(p)?;
    let db = inspect_store(root)?.ok_or("尚无待核庭期")?;
    let row = fetch(&db, id, key)?;
    if row["status"] != "pending" || row["revision"] != revision(p)? {
        return Err("待核庭期已变化或撤回，请重新核对".into());
    }
    let action = field(p, "action")?;
    let targeted = matches!(action, "reschedule" | "cancel");
    let dates = matches!(action, "register" | "reschedule" | "separate");
    if !targeted && !matches!(action, "register" | "separate" | "dismiss" | "defer") {
        return Err("未知决定类型".into());
    }
    if !targeted && (p.get("targetEventId").is_some() || p.get("targetRevision").is_some()) {
        return Err("此决定不得选择正式日程".into());
    }
    let m = suitagent_ledger::inspect_matter(root, id)?;
    let v = &row["preview"];
    let mut signed = v.clone();
    signed
        .as_object_mut()
        .ok_or("原预览不可核验")?
        .remove("stamp");
    if v["stamp"] != stamp(&signed)
        || v["id"] != id
        || v["kind"] != "庭审"
        || v["matterRevision"] != m["revision"]
        || !branch_exists(&m, &v["branchId"])
    {
        return Err("原提议、原案或程序已变化，请重新预览核对".into());
    }
    let events = formal(&m, &v["branchId"]);
    if v["formalHearings"] != json!(events) {
        return Err("原正式庭期已变化，请重新预览核对".into());
    }
    let source = &v["source"];
    verify_snapshot_source(root, id, &m, source)?;
    let (source_history, history_complete) = history(&row)?;
    let target = if targeted {
        let target_id = field(p, "targetEventId")?;
        let target_rev = p["targetRevision"]
            .as_u64()
            .filter(|r| *r > 0 && *r <= MAX_REVISION)
            .ok_or("须明确目标及当前正式日程修订")?;
        if !v["eventId"].is_null() && v["eventId"] != target_id {
            return Err("提议与所选正式庭期绑定不一致".into());
        }
        let target = events
            .iter()
            .find(|e| e["id"] == target_id && e["revision"] == target_rev)
            .ok_or("目标不属于此案此程序庭审，或修订已变化")?;
        Some(target)
    } else {
        None
    };
    let start = v["start"].as_str();
    let end = v["end"].as_str();
    let mut matches = Vec::new();
    let mut conflicts = 0usize;
    for event in &events {
        let same_start = start.is_some_and(|s| event["start"] == s);
        let overlap = matches!((start,end,event["start"].as_str(),event["end"].as_str()),
            (Some(a),Some(b),Some(c),Some(d)) if a < d && c < b);
        let is_target = target.is_some_and(|t| t["id"] == event["id"]);
        if (same_start || overlap) && !is_target {
            conflicts += 1;
        }
        matches.push(
            json!({"event":event,"boundTarget":v["eventId"] == event["id"],
            "selectedTarget":is_target, "sameStart":same_start,"overlap":overlap,
            "sameTitle":event["title"] == v["title"],
            "locationComparison":"unavailable", "notificationComparison":"unavailable"}),
        );
    }
    let mut blockers = vec![
        "formal-decision-not-implemented",
        "workspace-refresh-not-verified",
    ];
    if dates {
        if start.is_none() || end.is_none() {
            blockers.push("explicit-dates-required");
        }
        if action == "register" && !v["eventId"].is_null() {
            blockers.push("bound-original-requires-review");
        }
        if action == "register" && conflicts > 0 {
            blockers.push("possible-duplicate-requires-explicit-separate-or-reschedule");
        }
        if action == "register" && !events.is_empty() {
            blockers.push("existing-hearings-require-review");
        }
        if action == "reschedule" && conflicts > 0 {
            blockers.push("other-hearing-time-conflict");
        }
        if action == "separate" && conflicts > 0 {
            blockers.push("separate-hearing-time-conflict");
        }
    }
    let mut sources = std::collections::HashSet::new();
    let mut historical_unverified = false;
    let mut verified_files = std::collections::HashSet::new();
    let mut checks = std::collections::HashMap::new();
    let mut history_view = Vec::new();
    for mut item in source_history {
        let identity = source_identity(&item["source"]);
        sources.insert(identity.clone());
        let digest = stamp(&item["source"]);
        let valid = *checks
            .entry(digest)
            .or_insert_with(|| verify_snapshot_source(root, id, &m, &item["source"]).is_ok());
        let source_status = if item["source"]["kind"] == "manual" && valid {
            "manual"
        } else if item["source"]["kind"] == "file" && valid {
            verified_files.insert(identity);
            "unchanged"
        } else {
            historical_unverified = true;
            "historical-unverified"
        };
        item["sourceStatus"] = json!(source_status);
        history_view.push(item);
    }
    let has_two_sources = verified_files.len() >= 2;
    if targeted && (!has_two_sources || !history_complete || historical_unverified) {
        blockers.push("two-notification-history-not-available");
    }
    if historical_unverified {
        blockers.push("historical-source-not-currently-verified");
    }
    let previous = history_view
        .iter()
        .rev()
        .skip(1)
        .find(|s| source_identity(&s["source"]) != source_identity(source))
        .cloned();
    let mut changes = Vec::new();
    if let Some(old) = &previous {
        for key in ["title", "start", "end", "location", "notes"] {
            let different = if old[key].is_null() || v[key].is_null() {
                Value::Null
            } else {
                json!(old[key] != v[key])
            };
            changes
                .push(json!({"field":key,"before":old[key],"after":v[key],"different":different}));
        }
    }
    let metadata_missing: Vec<_> = ["location", "notes"]
        .into_iter()
        .filter(|k| v[*k].is_null())
        .collect();
    let after = if dates {
        json!({"id":target.map(|t| &t["id"]),"branchId":v["branchId"],
        "kind":"庭审","title":v["title"],"start":v["start"],"end":v["end"],
        "notes":target.map(|t| &t["notes"]),"remindAt":target.map(|t| &t["remindAt"])})
    } else {
        Value::Null
    };
    let mut out = json!({"id":id,"proposalId":key,"revision":row["revision"],"matterRevision":m["revision"],
        "action":action,"previewOnly":true,"canApply":false,"proposalStamp":v["stamp"],
        "source":source,"priorProposal":v["priorProposal"],"missing":v["missing"],
        "before":target,"after":after,"possibleTargets":matches,"blockers":blockers,
        "location":v["location"],"candidateNotes":v["notes"],"metadataMissing":metadata_missing,
        "notesComparison":{"formalNotes":target.map(|t| &t["notes"]),"candidateNotes":v["notes"],
        "candidateLocation":v["location"],"mergeStatus":"not-performed"},
        "metadataBasis":{"location":v["locationBasis"],"notes":v["notesBasis"],"interpretation":"owner-entered-not-inferred"},
        "sourceHistory":history_view,"previousDistinctSource":previous,"sourceChanges":changes,
        "sourceHistoryComplete":history_complete && has_two_sources && !historical_unverified,"historyCoverageComplete":history_complete,
        "distinctSourceCount":sources.len(),"verifiedFileSourceCount":verified_files.len()});
    out["stamp"] = json!(stamp(&out));
    Ok(out)
}

// Reconcile evidence of an independently recorded formal event, not an
// instruction to execute or adopt a pending proposal.
fn inspect_decision_receipt(root: &Path, p: &Value) -> Reply {
    keys(
        p,
        &[
            "id",
            "proposalId",
            "revision",
            "proposalStamp",
            "action",
            "requestId",
            "event",
        ],
    )?;
    let id = field(p, "id")?;
    let key = proposal_id(p)?;
    let req = bounded(p, "requestId", 160)?;
    if req.chars().any(char::is_control) {
        return Err("请求号无效".into());
    }
    let db = inspect_store(root)?.ok_or("尚无待核庭期")?;
    let row = fetch(&db, id, key)?;
    if row["status"] != "pending" || row["revision"] != revision(p)? {
        return Err("提议修订已变化，请重新核对".into());
    }
    let v = &row["preview"];
    let mut signed = v.clone();
    signed
        .as_object_mut()
        .ok_or("原提议不可核验")?
        .remove("stamp");
    if v["stamp"] != stamp(&signed)
        || v["stamp"] != field(p, "proposalStamp")?
        || v["id"] != id
        || v["kind"] != "庭审"
    {
        return Err("提议绑定或摘要不可核验".into());
    }
    let action = field(p, "action")?;
    let targeted = matches!(action, "reschedule" | "cancel");
    if !matches!(action, "register" | "separate" | "reschedule" | "cancel") {
        return Err("仅可核对已有正式庭期登记、另场、改期或取消的台账回执".into());
    }
    let event = &p["event"];
    if action == "cancel" {
        keys(event, &["id", "revision"])?;
    } else {
        keys(
            event,
            &[
                "id", "revision", "branchId", "title", "kind", "start", "end", "notes", "remindAt",
            ],
        )?;
        for field in ["branchId", "title", "kind", "start", "end"] {
            if !event[field].is_string() || event[field] != v[field] {
                return Err("原请求与候选日期、标题或程序不一致".into());
            }
        }
        if event["start"].is_null() || event["end"].is_null() {
            return Err("日期缺项不能核为已登记".into());
        }
        for field in ["notes", "remindAt"] {
            if event.get(field).is_some_and(|x| !x.is_string()) {
                return Err("原请求的备注或提醒格式不明确".into());
            }
        }
        if event["notes"]
            .as_str()
            .is_some_and(|x| x.chars().count() > 10000)
            || event["remindAt"]
                .as_str()
                .is_some_and(|x| !x.is_empty() && x.len() != 16)
        {
            return Err("原请求备注或提醒超出正式日程格式".into());
        }
    }
    let events = v["formalHearings"].as_array().ok_or("原正式庭期不可核验")?;
    let target = if targeted {
        let eid = field(event, "id")?;
        let rev = event["revision"]
            .as_u64()
            .filter(|r| *r > 0 && *r <= MAX_REVISION)
            .ok_or("正式日程修订不可核验")?;
        if !v["eventId"].is_null() && v["eventId"] != eid {
            return Err("所选正式日程与候选绑定不一致".into());
        }
        Some(
            events
                .iter()
                .find(|e| {
                    e["id"] == eid
                        && e["revision"] == rev
                        && e["branchId"] == v["branchId"]
                        && e["kind"] == "庭审"
                })
                .ok_or("目标不属于原案原程序原修订")?,
        )
    } else {
        if event.get("id").is_some() || event["revision"] != 0 || !v["eventId"].is_null() {
            return Err("新场次不得带已有目标或正式修订".into());
        }
        None
    };
    let ledger_op = if action == "cancel" {
        "matter.event.delete"
    } else {
        "matter.event.save"
    };
    let args =
        json!({"actor":"我","id":id,"revision":v["matterRevision"],"requestId":req,"event":event});
    let evidence = suitagent_ledger::inspect_event_receipt(root, ledger_op, &args)?;
    let receipt_state = evidence["state"].as_str().ok_or("回执状态不可核验")?;
    let mut out = json!({"id":id,"proposalId":key,"revision":row["revision"],"proposalStamp":v["stamp"],
        "requestId":req,"action":action,"receiptState":receipt_state,"reason":evidence["reason"],
        "status":"needs_review","canApply":false,"adoptionConfirmed":false,"previewOnly":true,
        "sourceStatus":"unverified","eventSetVerified":false});
    if receipt_state != "receipt-confirmed" {
        if let Some(value) = evidence.get("observedFileState") {
            out["observedFileState"] = value.clone();
        }
        return Ok(out);
    }
    let current = &evidence["current"];
    let prior = &evidence["prior"];
    if prior["id"] != id
        || prior["revision"] != v["matterRevision"]
        || !branch_exists(prior, &v["branchId"])
        || json!(formal(prior, &v["branchId"])) != v["formalHearings"]
        || evidence["before"] != target.cloned().unwrap_or(Value::Null)
    {
        out["reason"] = json!("proposal-original-snapshot-mismatch");
        return Ok(out);
    }
    // Only expose matched event evidence, never the current/prior matter
    // objects or a different request's payload.
    out["eventSetVerified"] = json!(true);
    out["receiptRevision"] = evidence["receiptRevision"].clone();
    out["before"] = evidence["before"].clone();
    out["after"] = evidence["after"].clone();
    out["comparedEventCounts"] = evidence["comparedEventCounts"].clone();
    out["eventComparisonBasis"] = json!("verified-ledger-prior-bytes-and-exact-receipt");
    let (snapshots, coverage_complete) = history(&row)?;
    let mut files = std::collections::HashSet::new();
    let mut complete = coverage_complete;
    let mut checks = std::collections::HashMap::new();
    for item in snapshots {
        let source = &item["source"];
        let valid = *checks
            .entry(stamp(source))
            .or_insert_with(|| verify_snapshot_source(root, id, current, source).is_ok());
        if !valid {
            complete = false;
        } else if source["kind"] == "file" {
            files.insert(source_identity(source));
        }
    }
    let source = &v["source"];
    if verify_snapshot_source(root, id, current, source).is_err() {
        out["reason"] = json!("source-version-unverified");
        return Ok(out);
    }
    if source["kind"] != "file" {
        out["sourceStatus"] = json!("manual");
        out["reason"] = json!("source-manually-entered");
        return Ok(out);
    }
    out["sourceStatus"] = json!("current-file-verified");
    if !complete || (targeted && files.len() < 2) {
        out["reason"] = json!("source-history-unverified");
        return Ok(out);
    }
    out["status"] = json!("receipt-evidence-matched");
    out["reason"] = json!("exact-intent-result-and-current-source");
    Ok(out)
}

// This projection displays stored evidence, not the decision/receipt proof.
// Never use the ordinary readback (matter.get/matter.files may recover writes).
fn inspection_source(source: &Value) -> Reply {
    match source["kind"].as_str() {
        Some("manual") => Ok(json!({"kind":"manual","note":bounded(source,"note",4096)?})),
        Some("file") => {
            let page = if source["page"].is_null() {
                Value::Null
            } else {
                json!(source["page"]
                    .as_u64()
                    .filter(|n| *n > 0 && *n <= MAX_REVISION)
                    .ok_or("原通知页码不可核验")?)
            };
            let path = bounded(source, "path", 1024)?;
            if path.contains('\\')
                || Path::new(path)
                    .components()
                    .any(|p| !matches!(p, std::path::Component::Normal(_)))
            {
                return Err("原通知相对路径不可核验".into());
            }
            Ok(json!({"kind":"file","path":path,
                "version":bounded(source,"version",256)?,"page":page,
                "quote":bounded(source,"quote",4096)?,
                "excerptStamp":bounded(source,"excerptStamp",256)?}))
        }
        _ => Err("原通知依据不可核验".into()),
    }
}

fn inspection_fields(p: &Value, historical: bool) -> Reply {
    let start = parse_time(p, "start")?;
    let end = parse_time(p, "end")?;
    if matches!((&start,&end),(Some(a),Some(b)) if a >= b) {
        return Err("待核庭期日期不可核验".into());
    }
    let mut out = json!({"title":bounded(p,"title",600)?,"start":start,"end":end,
        "source":inspection_source(&p["source"])?});
    for (field_name, max) in [("location", 1024), ("notes", 4096)] {
        let recorded_key = format!("{field_name}Recorded");
        let basis_key = format!("{field_name}Basis");
        let recorded = if historical {
            p[&recorded_key]
                .as_bool()
                .ok_or("来源历史录入标识不可核验")?
        } else {
            p.get(field_name).is_some()
        };
        let v = &p[field_name];
        if !v.is_null() {
            let s = bounded(p, field_name, max)?;
            if !recorded
                || s.chars().any(|c| {
                    c.is_control() && !(field_name == "notes" && matches!(c, '\n' | '\r' | '\t'))
                })
            {
                return Err("来源记录内容不可核验".into());
            }
        }
        out[field_name] = v.clone();
        out[&recorded_key] = json!(recorded);
        let basis = &p[&basis_key];
        out[&basis_key] = if basis.is_null() {
            Value::Null
        } else {
            let kind = field(basis, "kind")?;
            if !matches!(kind, "owner-cleared" | "owner-entered") {
                return Err("录入依据不可核验".into());
            }
            let rev = revision(basis)?;
            json!({"kind":kind,"revision":rev,"sourceContextDigest":bounded(basis,"sourceContextDigest",256)?})
        };
    }
    Ok(out)
}

fn inspection_row(root: &Path, id: &str, m: &Value, row: &Value) -> Reply {
    let key = proposal_id(row)?;
    let rev = revision(row)?;
    let v = &row["preview"];
    let mut signed = v.clone();
    signed
        .as_object_mut()
        .ok_or("原预览不可核验")?
        .remove("stamp");
    if v["stamp"] != stamp(&signed)
        || v["id"] != id
        || v["kind"] != "庭审"
        || !v["formalHearings"].is_array()
        || v["matterRevision"]
            .as_u64()
            .filter(|n| *n <= MAX_REVISION)
            .is_none()
    {
        return Err("待核庭期预览不可核验".into());
    }
    let branch = field(v, "branchId")?;
    let branch_available = branch_exists(m, &v["branchId"]);
    let matter_changed = !branch_available
        || m["revision"] != v["matterRevision"]
        || json!(formal(m, &v["branchId"])) != v["formalHearings"];
    let mut preview = inspection_fields(v, false)?;
    let missing: Vec<_> = ["start", "end"]
        .into_iter()
        .filter(|name| preview[name].is_null())
        .collect();
    if v["missing"] != json!(missing) {
        return Err("待核庭期缺项与原预览不一致".into());
    }
    let original = &v["formalOriginal"];
    preview["formalOriginal"] = if original.is_null() {
        if !v["eventId"].is_null() {
            return Err("原正式目标不可核验".into());
        }
        Value::Null
    } else {
        if original["id"] != v["eventId"]
            || original["branchId"] != branch
            || original["kind"] != "庭审"
            || !v["formalHearings"].as_array().unwrap().contains(original)
        {
            return Err("原正式目标不可核验".into());
        }
        json!({"id":field(original,"id")?,"revision":revision(original)?,
            "title":bounded(original,"title",600)?,"start":parse_time(original,"start")?,
            "end":parse_time(original,"end")?})
    };
    preview["id"] = json!(id);
    preview["branchId"] = json!(branch);
    preview["eventId"] = v["eventId"].clone();
    preview["kind"] = json!("庭审");
    preview["missing"] = json!(missing);
    preview["matterRevision"] = v["matterRevision"].clone();
    preview["stamp"] = v["stamp"].clone();

    let source_status = if preview["source"]["kind"] == "manual" {
        "manual"
    } else if verify_snapshot_source(root, id, m, &v["source"]).is_ok() {
        "verified-current-file"
    } else {
        // A stored quote may be visible as history, never as current proof.
        "unverified"
    };
    let mut source_history = Vec::new();
    let mut complete = false;
    if row.get("sourceHistory").is_some() {
        let (items, coverage) = history(row)?;
        let last = items.last().ok_or("来源历史不可核验")?;
        let expected_rev = if row["status"] == "withdrawn" {
            rev.checked_sub(1).ok_or("撤回修订不可核验")?
        } else {
            rev
        };
        if last["revision"] != expected_rev
            || *last != snapshot(v, &json!(expected_rev), false)
            || (items.len() > 1
                && v["priorHistoryStamp"] != stamp(&json!([&items[..items.len() - 1], coverage])))
        {
            return Err("来源历史与已保存预览不一致".into());
        }
        for item in items {
            let mut projected = inspection_fields(&item, true)?;
            projected["revision"] = item["revision"].clone();
            projected["previewStamp"] = json!(bounded(&item, "previewStamp", 256)?);
            projected["snapshotStamp"] = json!(bounded(&item, "snapshotStamp", 256)?);
            projected["sourceDigest"] = json!(bounded(&item, "sourceDigest", 256)?);
            projected["legacy"] = json!(item["legacy"].as_bool().ok_or("历史来源标识不可核验")?);
            projected["sourceStatus"] = json!("historical-not-rechecked");
            source_history.push(projected);
        }
        complete = coverage;
    }
    // Legacy rows lacking a persisted history retain their saved preview.
    // Do not synthesize an origin or a source at the withdrawal revision.
    let previous = &v["priorProposal"];
    let previous_preview = if !complete && previous.is_object() {
        if previous["proposalId"] != key || revision(previous)? >= rev {
            return Err("原提议历史不可核验".into());
        }
        let mut projected = inspection_fields(previous, false)?;
        projected["revision"] = previous["revision"].clone();
        projected["previewStamp"] = json!(bounded(previous, "stamp", 256)?);
        projected["sourceStatus"] = json!("historical-not-rechecked");
        projected
    } else {
        Value::Null
    };
    Ok(
        json!({"id":id,"proposalId":key,"revision":rev,"status":row["status"],
        "preview":preview,"sourceStatus":source_status,"matterChanged":matter_changed,
        "branchAvailable":branch_available,"sourceHistory":source_history,
        "historyCoverageComplete":complete,"previousPreview":previous_preview}),
    )
}

fn inspect_proposals(root: &Path, p: &Value) -> Reply {
    keys(
        p,
        &["id", "matterRevision", "expectedWorkspace", "expectedDemo"],
    )?;
    let id = field(p, "id")?;
    let rev = p["matterRevision"]
        .as_u64()
        .filter(|n| *n <= MAX_REVISION)
        .ok_or("请核对当前案卷修订")?;
    let m = suitagent_ledger::inspect_bound_matter(root, id)?;
    if m["id"] != id || m["revision"] != rev {
        return Err("案卷修订已变化，请刷新后核对".into());
    }
    // A fresh proposal store need not be created. Limit the shown records
    // and serialized result; never truncate the history of a shown proposal.
    const MAX_ROWS: usize = 100;
    const MAX_BYTES: usize = 16 * 1024 * 1024;
    let mut items = Vec::new();
    let mut truncated = false;
    let mut bytes = 0usize;
    // A missing main store accompanied by an auxiliary file is not an empty
    // proposal list. Do not alter the older inspection operations' contract.
    for suffix in ["-wal", "-shm", "-journal"] {
        match std::fs::symlink_metadata(root.join(format!("{STORE}{suffix}"))) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err("待核庭期库存在未确认辅助文件".into()),
        }
    }
    if let Some(db) = inspect_store(root)? {
        let mut stmt=db.prepare("SELECT proposal_id FROM proposals WHERE matter_id=?1 ORDER BY rowid DESC LIMIT 101")
            .map_err(error)?;
        let iter = stmt
            .query_map([id], |r| r.get::<_, String>(0))
            .map_err(error)?;
        for key in iter {
            if items.len() == MAX_ROWS {
                truncated = true;
                break;
            }
            let raw = fetch(&db, id, &key.map_err(error)?)?;
            let projected = inspection_row(root, id, &m, &raw)?;
            bytes = bytes
                .checked_add(serde_json::to_vec(&projected).map_err(error)?.len())
                .ok_or("待核庭期核对结果过长")?;
            if bytes > MAX_BYTES {
                if items.is_empty() {
                    return Err("单项待核庭期历史过长，请先核对原记录".into());
                }
                truncated = true;
                break;
            }
            items.push(projected);
        }
    }
    let pending = items.iter().filter(|r| r["status"] == "pending").count();
    Ok(
        json!({"id":id,"matterRevision":rev,"pending":pending,"items":items,"truncated":truncated,
        "previewOnly":true,"canApply":false,"adoptionConfirmed":false}),
    )
}

pub(crate) fn execute(root: &Path, op: &str, p: &Value) -> Reply {
    if op == "calendar.proposal.inspect" {
        return inspect_proposals(root, p);
    }
    if op == "calendar.proposal.decision.receipt.inspect" {
        return inspect_decision_receipt(root, p);
    }
    if op == "calendar.proposal.decision.preview" {
        return decision_preview(root, p);
    }
    let mut allowed = INPUTS.to_vec();
    match op {
        "calendar.proposal.preview" => allowed.extend(["proposalId", "revision"]),
        "calendar.proposal.stage" => allowed.extend(["requestId", "stamp", "confirm"]),
        "calendar.proposal.revise" => {
            allowed.extend(["proposalId", "revision", "requestId", "stamp", "confirm"])
        }
        "calendar.proposal.get" => allowed = vec!["id", "proposalId"],
        "calendar.proposal.list" => allowed = vec!["id"],
        "calendar.proposal.withdraw" => {
            allowed = vec!["id", "proposalId", "revision", "requestId", "confirm"]
        }
        _ => return Err("未知待核庭期操作".into()),
    }
    keys(p, &allowed)?;
    let id = field(p, "id")?;
    let m = if op == "calendar.proposal.preview" {
        suitagent_ledger::inspect_matter(root, id)?
    } else {
        read(root, id)?
    };
    if op == "calendar.proposal.list" {
        let Some(db) = open(root, false)? else {
            return Ok(json!({"pending":0,"items":[]}));
        };
        let mut stmt = db
            .prepare("SELECT proposal_id FROM proposals WHERE matter_id=?1 ORDER BY rowid DESC")
            .map_err(error)?;
        let iter = stmt
            .query_map([id], |r| r.get::<_, String>(0))
            .map_err(error)?;
        let mut items = Vec::new();
        for key in iter {
            items.push(decorate(root, &m, fetch(&db, id, &key.map_err(error)?)?));
        }
        let pending = items.iter().filter(|v| v["status"] == "pending").count();
        return Ok(json!({"pending":pending,"items":items}));
    }
    if op == "calendar.proposal.get" {
        let key = proposal_id(p)?;
        let db = open(root, false)?.ok_or("尚无待核庭期")?;
        return Ok(decorate(root, &m, fetch(&db, id, key)?));
    }
    if op == "calendar.proposal.preview" {
        let old = if p.get("proposalId").is_some() || p.get("revision").is_some() {
            let db = inspect_store(root)?.ok_or("尚无待核庭期")?;
            Some(fetch(&db, id, proposal_id(p)?)?)
        } else {
            None
        };
        return preview(root, p, &m, old.as_ref(), true);
    }
    let req = request(p)?;
    let fingerprint = stamp(&json!([op, p]));
    let mut db = open(root, true)?.ok_or("无法打开待核庭期库")?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    if let Some(reply) = prior(&tx, req, &fingerprint)? {
        return Ok(reply);
    }
    let old = if op == "calendar.proposal.stage" {
        None
    } else {
        let old = fetch(&tx, id, proposal_id(p)?)?;
        if old["revision"] != revision(p)? || old["status"] != "pending" {
            return Err("待核庭期已变更或撤回，请重新读取".into());
        }
        Some(old)
    };
    let mut row = if op == "calendar.proposal.withdraw" {
        let mut row = old.clone().ok_or("待核庭期不存在")?;
        row["status"] = json!("withdrawn");
        row
    } else {
        let current = preview(root, p, &m, old.as_ref(), false)?;
        if current["stamp"] != field(p, "stamp")? {
            return Err("预览或来源已变化，请重新预览核对".into());
        }
        let key = old
            .as_ref()
            .and_then(|o| o["proposalId"].as_str())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("calendar-proposal-{}", Uuid::new_v4()));
        json!({"id":id,"proposalId":key,"status":"pending","preview":current,"revision":old.as_ref().and_then(|o|o["revision"].as_u64()).unwrap_or(0)})
    };
    let next = row["revision"]
        .as_u64()
        .and_then(|v| v.checked_add(1))
        .filter(|v| *v <= MAX_REVISION)
        .ok_or("提议修订号超限")?;
    row["revision"] = json!(next);
    if op != "calendar.proposal.withdraw" {
        let (mut items, complete) = match old.as_ref() {
            Some(old) => history(old)?,
            None => (Vec::new(), true),
        };
        if items.len() >= MAX_HISTORY {
            return Err("待核庭期来源历史已达上限".into());
        }
        items.push(snapshot(&row["preview"], &row["revision"], false));
        row["sourceHistory"] = json!(items);
        row["historyCoverageComplete"] = json!(complete);
    }
    let key = proposal_id(&row)?;
    tx.execute("INSERT INTO proposals(proposal_id,matter_id,revision,body) VALUES(?1,?2,?3,?4) ON CONFLICT(proposal_id) DO UPDATE SET revision=excluded.revision,body=excluded.body",params![key,id,next,row.to_string()]).map_err(error)?;
    if op != "calendar.proposal.withdraw" && row["preview"]["source"]["kind"] == "file" {
        let source = &row["preview"]["source"];
        let files = ledger(root, "matter.files", &json!({"id":id}))?;
        suitagent_reader::verify_reference(
            &files,
            field(source, "path")?,
            field(source, "version")?,
        )?;
    }
    tx.execute(
        "INSERT INTO receipts(request_id,fingerprint,response) VALUES(?1,?2,?3)",
        params![req, fingerprint, row.to_string()],
    )
    .map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(row)
}
