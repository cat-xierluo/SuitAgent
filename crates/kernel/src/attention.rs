//! Per-workspace personal reminders; never modify the case ledger.
use super::{error, field, ledger, Reply};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;

fn open(root: &Path, write: bool) -> Result<Option<Connection>, String> {
    let path = root.join("attention.sqlite");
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
        db.execute_batch("CREATE TABLE attention(matter_id TEXT NOT NULL, branch_id TEXT NOT NULL, revision INTEGER NOT NULL, days INTEGER, decision TEXT NOT NULL, PRIMARY KEY(matter_id,branch_id))").map_err(error)?;
    }
    if empty && !write {
        return Ok(None);
    }
    Ok(Some(db))
}
pub(crate) fn list(root: &Path) -> Reply {
    let Some(db) = open(root, false)? else {
        return Ok(json!([]));
    };
    let mut s = db.prepare("SELECT matter_id,branch_id,revision,days,decision FROM attention ORDER BY matter_id,branch_id").map_err(error)?;
    let rows = s.query_map([], |r| Ok(json!({"id":r.get::<_,String>(0)?,"branchId":r.get::<_,String>(1)?,"revision":r.get::<_,u64>(2)?,"days":r.get::<_,Option<u64>>(3)?,"decision":r.get::<_,String>(4)?}))).map_err(error)?;
    rows.collect::<Result<Vec<_>, _>>()
        .map(|v| json!(v))
        .map_err(error)
}
pub(crate) fn put(root: &Path, p: &Value) -> Reply {
    if p.as_object().is_none_or(|o| {
        o.len() != 5
            || o.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "id" | "branchId" | "revision" | "days" | "decision"
                )
            })
    }) {
        return Err("个人关注参数无效".into());
    }
    let id = field(p, "id")?;
    let branch = field(p, "branchId")?;
    let rev = p["revision"]
        .as_u64()
        .filter(|v| *v < 9_007_199_254_740_991)
        .ok_or("个人关注版本无效")?;
    let days = if p["days"].is_null() {
        None
    } else {
        Some(
            p["days"]
                .as_u64()
                .filter(|d| (1..=3650).contains(d))
                .ok_or("天数须为 1 至 3650 的整数")?,
        )
    };
    let decision = p["decision"]
        .as_str()
        .filter(|s| s.len() <= 4000)
        .ok_or("待决定内容无效或过长")?
        .trim();
    let m = ledger(root, "matter.get", &json!({"id":id}))?;
    if !m["error"].is_null()
        || m["status"] == "archived"
        || !m["branches"]
            .as_array()
            .is_some_and(|v| v.iter().any(|b| b["id"] == branch && b["done"] == false))
    {
        return Err("案卷或程序不可用，请重新核对。".into());
    }
    let mut db = open(root, true)?.ok_or("无法打开个人关注")?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let old: Option<u64> = tx
        .query_row(
            "SELECT revision FROM attention WHERE matter_id=?1 AND branch_id=?2",
            params![id, branch],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if old.unwrap_or(0) != rev {
        return Err("个人关注已在别处更改，请重新读取。".into());
    }
    let next = rev + 1;
    tx.execute("INSERT INTO attention(matter_id,branch_id,revision,days,decision) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(matter_id,branch_id) DO UPDATE SET revision=excluded.revision,days=excluded.days,decision=excluded.decision",params![id,branch,next,days,decision]).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(json!({"id":id,"branchId":branch,"revision":next,"days":days,"decision":decision}))
}
