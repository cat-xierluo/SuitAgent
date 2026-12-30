//! Task-bound exports. A durable intent precedes exclusive file creation.
//! SQLite and the case filesystem are independent: ambiguous interruptions
//! are permanently pending review, never inferred or automatically retried.
use super::*;

pub(super) fn request(p: &Value) -> Result<Option<&str>, String> {
    if p.get("requestId").is_none() {
        if p.get("confirmed").is_some() {
            return Err("登记确认需同时提供请求号".into());
        }
        return Ok(None);
    }
    let request = field(p, "requestId")?;
    if request.len() > 160 || request.chars().any(char::is_control) || p["confirmed"] != true {
        return Err("登记导出需有效请求号与本人确认 confirmed=true".into());
    }
    Ok(Some(request))
}

fn status(m: &Value, t: &Value, adopted: &Value, mut saved: Value) -> Value {
    let confirmed = saved["recordStatus"] == "confirmed";
    let tied = adopted["status"] == "recorded"
        && saved["id"] == t["id"]
        && saved["taskId"] == t["taskId"]
        && saved["branchId"] == t["branchId"]
        && saved["recordId"] == adopted["recordId"];
    let matches = confirmed
        && tied
        && saved["file"]["path"] == saved["path"]
        && saved["file"]["sha256"] == saved["sha256"]
        && saved["file"]["size"] == saved["size"]
        && saved["path"].as_str().is_some_and(|path| {
            suitagent_editor::verify_bound_export(
                m,
                t["id"].as_str().unwrap_or(""),
                path,
                &saved["file"],
            )
        });
    saved["currentTaskRevision"] = t["revision"].clone();
    saved["status"] = json!(if matches { "recorded" } else { "needs_review" });
    saved["fileStatus"] = json!(if matches {
        "matches_identity_and_version"
    } else {
        "needs_review"
    });
    saved
}

pub(super) fn replay(
    c: &Connection,
    root: &Path,
    p: &Value,
    request: &str,
) -> Result<Option<Value>, String> {
    let prior = c
        .query_row(
            "SELECT data FROM export_receipts WHERE request_id=?1",
            [request],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(error)?
        .map(parse)
        .transpose()?;
    let Some(prior) = prior else { return Ok(None) };
    if prior["requestId"] != request
        || prior["id"] != p["id"]
        || prior["taskId"] != p["taskId"]
        || prior["taskRevision"].as_u64() != Some(revision(p)?)
        || prior["path"] != suitagent_editor::export_path(field(p, "path")?)?
    {
        return Err("导出请求号已用于不同意图，请人工核对".into());
    }
    let t = task(c, field(p, "id")?, field(p, "taskId")?)?;
    let m = ledger(root, "matter.files", &json!({"id":t["id"]}))?;
    if m["id"] != t["id"] || m["writable"] != true || !m["error"].is_null() {
        return Err("案卷不可用，请先核对原案".into());
    }
    let adopted = super::evidence::adoption(c, root, &m, &t)?;
    Ok(Some(status(&m, &t, &adopted, prior)))
}

pub(super) fn create(
    c: &Connection,
    root: &Path,
    m: &Value,
    t: &Value,
    p: &Value,
    request: &str,
    bytes: &[u8],
) -> Reply {
    let adopted = super::evidence::adoption(c, root, m, t)?;
    if adopted["status"] != "recorded" {
        return Err("采用回执无法核对，不能登记导出".into());
    }
    let path = suitagent_editor::export_path(field(p, "path")?)?;
    let mut saved = json!({
        "requestId":request,"id":t["id"],"taskId":t["taskId"],"branchId":t["branchId"],
        "taskRevision":t["revision"],"matterRevision":m["revision"],"recordId":adopted["recordId"],
        "path":path,"sha256":format!("{:x}",Sha256::digest(bytes)),"size":bytes.len(),
        "confirmedBy":"我","requestedAt":now(),"recordStatus":"pending"
    });
    // Independent SQLite auto-commit, synchronous=FULL. If this fails no
    // document can be created. Following failure leaves a durable intent.
    let inserted = c
        .execute(
            "INSERT INTO export_receipts VALUES(?1,?2,?3)",
            params![request, field(t, "taskId")?, saved.to_string()],
        )
        .map_err(error)?;
    if inserted != 1
        || c.query_row(
            "SELECT data FROM export_receipts WHERE request_id=?1",
            [request],
            |r| r.get::<_, String>(0),
        )
        .map_err(error)?
            != saved.to_string()
    {
        return Err("导出意图未持久登记，未创建文书".into());
    }
    let file = suitagent_editor::create_bound_export(m, field(t, "id")?, &path, bytes)
        .map_err(|e| format!("导出已登记意图，结果待人工核对；禁止同号重建：{e}"))?;
    if file["sha256"] != saved["sha256"] || file["size"] != saved["size"] {
        return Err("导出结果与已登记意图不符，请人工核对".into());
    }
    saved["file"] = file;
    saved["recordStatus"] = json!("confirmed");
    saved["completedAt"] = json!(now());
    let updated = c
        .execute(
            "UPDATE export_receipts SET data=?1 WHERE request_id=?2",
            params![saved.to_string(), request],
        )
        .map_err(|e| format!("文件可能已创建，但回执未确认；请人工核对：{e}"))?;
    if updated != 1
        || c.query_row(
            "SELECT data FROM export_receipts WHERE request_id=?1",
            [request],
            |r| r.get::<_, String>(0),
        )
        .map_err(error)?
            != saved.to_string()
    {
        return Err("文件可能已创建，但回执未确认；请人工核对".into());
    }
    Ok(status(m, t, &adopted, saved))
}

pub(super) fn read(c: &Connection, m: &Value, t: &Value, adopted: &Value) -> Reply {
    let exists = c
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='export_receipts'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map_err(error)?;
    if exists == 0 {
        return Ok(json!({"status":"unrecorded","items":[]}));
    }
    let mut st = c
        .prepare("SELECT data FROM export_receipts WHERE task_id=?1 ORDER BY rowid")
        .map_err(error)?;
    let mut items = Vec::new();
    for row in st
        .query_map([field(t, "taskId")?], |r| r.get::<_, String>(0))
        .map_err(error)?
    {
        let saved = parse(row.map_err(error)?)?;
        if saved["id"] != t["id"] || saved["taskId"] != t["taskId"] {
            return Err("导出回执与任务不符，请人工核对".into());
        }
        items.push(status(m, t, adopted, saved));
    }
    let summary = if items.is_empty() {
        "unrecorded"
    } else if items.iter().all(|item| item["status"] == "recorded") {
        "recorded"
    } else {
        "needs_review"
    };
    Ok(json!({"status":summary,"items":items}))
}
