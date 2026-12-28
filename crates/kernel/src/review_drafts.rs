//! Private, workspace-local unfinished review opinions. A draft never writes the ledger.
use super::{error, field, ledger, Reply};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;

const STORE: &str = "review-drafts.sqlite";

fn open(root: &Path, write: bool) -> Result<Option<Connection>, String> {
    let path = root.join(STORE);
    if !write && !path.try_exists().map_err(error)? && !path.is_symlink() {
        return Ok(None);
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
    if empty && write {
        db.execute_batch("CREATE TABLE review_drafts (draft_id TEXT PRIMARY KEY, matter_id TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL)").map_err(error)?;
    }
    if empty && !write {
        return Ok(None);
    }
    Ok(Some(db))
}
fn draft_id(p: &Value) -> Result<&str, String> {
    let id = field(p, "draftId")?;
    if !id.starts_with("review-draft-") || uuid::Uuid::parse_str(&id[13..]).is_err() {
        return Err("草稿标识无效".into());
    }
    Ok(id)
}
fn matter(root: &Path, id: &str) -> Reply {
    ledger(root, "matter.get", &json!({"id":id}))
}
fn state(root: &Path, m: &Value, d: &Value) -> Result<&'static str, String> {
    let rows = m["records"].as_array().ok_or("案卷记录无法读取")?;
    if rows.iter().any(|r| r["requestId"] == d["draftId"]) {
        return Ok("submitted");
    }
    if m["writable"] != true || m["status"] == "archived" {
        return Ok("readonly");
    }
    if !m["branches"]
        .as_array()
        .is_some_and(|b| b.iter().any(|x| x["id"] == d["branchId"]))
    {
        return Ok("changed");
    }
    if let Some(parent) = d["recordId"].as_str().filter(|x| !x.is_empty()) {
        let Some(original) = rows
            .iter()
            .find(|r| r["id"] == parent && r["branchId"] == d["branchId"])
        else {
            return Ok("changed");
        };
        let rebased = d["action"] == "提交"
            && original["reference"]["path"] == d["reference"]["path"]
            && original["reference"]["version"] != d["reference"]["version"];
        if (original["reference"] != d["reference"] && !rebased)
            || !matches!(original["review"]["action"].as_str(), Some("提交" | "退回"))
            || rows.iter().any(|r| r["review"]["parentId"] == parent)
        {
            return Ok("handled");
        }
    }
    let files = ledger(root, "matter.files", &json!({"id":d["id"]}))?;
    let r = &d["reference"];
    if suitagent_reader::verify_reference(&files, field(r, "path")?, field(r, "version")?).is_err()
    {
        return Ok("changed");
    }
    Ok("ready")
}
fn valid(d: &Value) -> Result<(), String> {
    draft_id(d)?;
    field(d, "id")?;
    field(d, "branchId")?;
    let r = &d["reference"];
    field(r, "path")?;
    field(r, "version")?;
    if d["recordId"].as_str().unwrap_or("").is_empty()
        && r["quote"].as_str().unwrap_or("").trim().is_empty()
        && r["paragraph"].as_str().unwrap_or("").trim().is_empty()
    {
        return Err("新复核草稿须绑定精确引文".into());
    }
    if !matches!(
        d["action"].as_str(),
        Some("提交" | "退回" | "通过" | "摘录")
    ) {
        return Err("复核动作无效".into());
    }
    let fields = d["fields"].as_object().ok_or("草稿内容无效")?;
    if fields.iter().any(|(k, v)| {
        !matches!(
            k.as_str(),
            "subject" | "note" | "owner" | "reviewAt" | "next"
        ) || v.as_str().is_none_or(|s| s.len() > 24000)
    }) {
        return Err("草稿字段无效或过长".into());
    }
    if d.to_string().len() > 100_000 {
        return Err("草稿过长".into());
    }
    Ok(())
}
pub(crate) fn execute(root: &Path, op: &str, p: &Value) -> Reply {
    let allowed: &[&str] = match op {
        "review.draft.list" => &["id"],
        "review.draft.delete" => &["id", "draftId", "revision"],
        "review.draft.put" => &[
            "id",
            "draftId",
            "revision",
            "branchId",
            "recordId",
            "reference",
            "action",
            "fields",
        ],
        _ => return Err("未知复核草稿操作".into()),
    };
    if p.as_object()
        .is_none_or(|o| o.keys().any(|key| !allowed.contains(&key.as_str())))
    {
        return Err("复核草稿包含未识别字段或身份字段。".into());
    }
    let id = field(p, "id")?;
    let m = matter(root, id)?;
    if op == "review.draft.list" {
        let Some(db) = open(root, false)? else {
            return Ok(json!([]));
        };
        let mut stmt = db
            .prepare(
                "SELECT body, revision FROM review_drafts WHERE matter_id=?1 ORDER BY rowid DESC",
            )
            .map_err(error)?;
        let rows = stmt
            .query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, u64>(1)?)))
            .map_err(error)?;
        let mut out = Vec::new();
        for row in rows {
            let (raw, rev) = row.map_err(error)?;
            let mut d: Value = serde_json::from_str(&raw).map_err(error)?;
            valid(&d)?;
            if d["id"] != id {
                return Err("草稿所属案卷异常".into());
            }
            let status = state(root, &m, &d)?;
            if status != "submitted" {
                d["revision"] = json!(rev);
                d["state"] = json!(status);
                out.push(d);
            }
        }
        return Ok(json!(out));
    }
    let key = draft_id(p)?;
    let revision = p["revision"].as_u64().ok_or("请提供草稿版本")?;
    let mut db = open(root, true)?.ok_or("无法打开草稿库")?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let old: Option<(String, u64, String)> = tx
        .query_row(
            "SELECT matter_id, revision, body FROM review_drafts WHERE draft_id=?1",
            [key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((mid, rev, _)) = &old {
        if mid != id || *rev != revision {
            return Err("草稿已在别处更改或不属于此案，请重新打开并核对。".into());
        }
    } else if revision != 0 {
        return Err("草稿已删除，请重新读取。".into());
    }
    if op == "review.draft.delete" {
        if old.is_none() {
            return Err("草稿不存在".into());
        }
        tx.execute(
            "DELETE FROM review_drafts WHERE draft_id=?1 AND revision=?2",
            params![key, revision],
        )
        .map_err(error)?;
        tx.commit().map_err(error)?;
        return Ok(json!({"deleted":true}));
    }
    if op != "review.draft.put" {
        return Err("未知复核草稿操作".into());
    }
    let d = json!({"draftId":key,"id":id,"branchId":p["branchId"],"recordId":p["recordId"],"reference":p["reference"],"action":p["action"],"fields":p["fields"]});
    valid(&d)?;
    if let Some((_, _, raw)) = old {
        let before: Value = serde_json::from_str(&raw).map_err(error)?;
        for k in ["id", "branchId", "recordId", "reference"] {
            if before[k] != d[k] {
                return Err("草稿绑定的案件、程序、原件、复核或动作不能变更。".into());
            }
        }
        match state(root, &m, &d)? {
            "submitted" => return Err("此草稿已提交，请查看工作记录。".into()),
            "readonly" => return Err("案卷只读，不能更改草稿。".into()),
            _ => {}
        }
    } else if state(root, &m, &d)? != "ready" {
        return Err("原件或复核状态已变化，请重新核对。".into());
    }
    let next = revision
        .checked_add(1)
        .filter(|n| *n <= 9_007_199_254_740_991)
        .ok_or("草稿版本超限")?;
    tx.execute("INSERT INTO review_drafts(draft_id,matter_id,revision,body) VALUES(?1,?2,?3,?4) ON CONFLICT(draft_id) DO UPDATE SET revision=excluded.revision,body=excluded.body", params![key,id,next,d.to_string()]).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(json!({"draftId":key,"revision":next}))
}
