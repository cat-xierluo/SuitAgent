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
    "id", "branchId", "title", "start", "end", "source", "eventId",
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
fn evidence(root: &Path, id: &str, source: &Value) -> Reply {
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
            let matter = ledger(root, "matter.files", &json!({"id":id}))?;
            let excerpt = suitagent_reader::execute(
                root,
                &matter,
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
fn preview(root: &Path, p: &Value, m: &Value, old: Option<&Value>) -> Reply {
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
    let source = evidence(root, id, &p["source"])?;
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
    // Prevent sidecar creation or journal recovery before opening the draft DB.
    let path = root.join(STORE);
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
    let db = open(root, false)?.ok_or("尚无待核庭期")?;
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
    match source["kind"].as_str() {
        Some("manual") => {
            bounded(source, "note", 4096)?;
        }
        Some("file") => {
            let path = field(source, "path")?;
            let version = field(source, "version")?;
            let excerpt = suitagent_reader::execute(
                root,
                &m,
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
    if targeted {
        blockers.push("two-notification-history-not-available");
    }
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
        "location":null,"sourceHistoryComplete":false});
    out["stamp"] = json!(stamp(&out));
    Ok(out)
}

pub(crate) fn execute(root: &Path, op: &str, p: &Value) -> Reply {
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
    let m = read(root, id)?;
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
            let db = open(root, false)?.ok_or("尚无待核庭期")?;
            Some(fetch(&db, id, proposal_id(p)?)?)
        } else {
            None
        };
        return preview(root, p, &m, old.as_ref());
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
        let mut row = old.ok_or("待核庭期不存在")?;
        row["status"] = json!("withdrawn");
        row
    } else {
        let current = preview(root, p, &m, old.as_ref())?;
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
