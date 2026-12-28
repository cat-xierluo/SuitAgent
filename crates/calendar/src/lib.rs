use chrono::NaiveDateTime;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;

fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("缺少或无效的字段：{key}"))
}
fn revision(v: &Value) -> Result<i64, String> {
    v.get("revision")
        .and_then(Value::as_i64)
        .filter(|n| *n >= 0)
        .ok_or_else(|| "修订版本无效".into())
}
fn time(s: &str) -> bool {
    s.len() == 16 && NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").is_ok()
}
fn check_binding(
    matters: &Value,
    matter_id: &str,
    branch_id: &str,
    require_branch: bool,
) -> Result<(), String> {
    if matter_id.is_empty() {
        return if branch_id.is_empty() {
            Ok(())
        } else {
            Err("未选择案件，不能关联程序".into())
        };
    }
    if require_branch && branch_id.is_empty() {
        return Err("关联案件必须指定程序".into());
    }
    let list = matters.as_array().ok_or("案件列表不可用")?;
    let matches: Vec<_> = list
        .iter()
        .filter(|m| m.get("id").and_then(Value::as_str) == Some(matter_id))
        .collect();
    if matches.len() != 1 {
        return Err("关联案件不存在或不唯一，请检查案件库".into());
    }
    let m = matches[0];
    if m.get("writable").and_then(Value::as_bool) != Some(true) {
        return Err("关联案件不可写，请检查权限".into());
    }
    let path = m
        .get("path")
        .and_then(Value::as_str)
        .filter(|p| !p.is_empty())
        .ok_or("关联案卷路径不可用")?;
    if !Path::new(path).is_dir() || std::fs::read_dir(path).is_err() {
        return Err("关联案卷无法读取，可能已移卷；请先恢复关联".into());
    }
    let actual = std::fs::canonicalize(path).map_err(|_| "无法核验案卷路径")?;
    if list
        .iter()
        .filter(|item| {
            item.get("path")
                .and_then(Value::as_str)
                .and_then(|other| std::fs::canonicalize(other).ok())
                .as_ref()
                == Some(&actual)
        })
        .count()
        != 1
    {
        return Err("案卷路径绑定不唯一，请先检查案件库".into());
    }
    if std::fs::metadata(path)
        .map_err(|_| "无法核验关联案卷权限")?
        .permissions()
        .readonly()
    {
        return Err("关联案卷不可写，请检查权限".into());
    }
    if !branch_id.is_empty() {
        let branches = m
            .get("branches")
            .and_then(Value::as_array)
            .ok_or("案件程序不可用")?;
        if branches
            .iter()
            .filter(|b| b.get("id").and_then(Value::as_str) == Some(branch_id))
            .count()
            != 1
        {
            return Err("关联程序不存在或不唯一".into());
        }
    }
    Ok(())
}
fn canonical_entry(p: &Value, id: &str, rev: i64, matters: &Value) -> Result<Value, String> {
    let title = text(p, "title")?.trim();
    if title.is_empty() || title.chars().count() > 200 {
        return Err("请填写不超过 200 字的日程名称".into());
    }
    let kind = text(p, "kind")?;
    if !["庭审", "期限", "咨询", "写作", "所务", "其他"].contains(&kind) {
        return Err("日程类型无效".into());
    }
    let matter = text(p, "matterId")?;
    let branch = text(p, "branchId")?;
    check_binding(matters, matter, branch, true)?;
    if !matter.is_empty()
        && ["庭审", "期限"].contains(&kind)
        && p.get("fromMatter").and_then(Value::as_bool) != Some(true)
    {
        return Err("关联案件的正式庭期和期限请在原案维护".into());
    }
    let start = text(p, "start")?;
    let end = text(p, "end")?;
    let remind = text(p, "remindAt")?;
    if !time(start) || !time(end) || end <= start {
        return Err("请填写有效的开始和结束时间，结束须晚于开始".into());
    }
    if !remind.is_empty() && !time(remind) {
        return Err("提醒时间格式无效".into());
    }
    let notes = text(p, "notes")?;
    if notes.chars().count() > 10000 {
        return Err("备注过长".into());
    }
    Ok(
        json!({"id":id,"title":title,"kind":kind,"matterId":matter,"branchId":branch,"start":start,"end":end,"notes":notes,"remindAt":remind,"revision":rev}),
    )
}

/// 独立工作区日程；案内正式日期始终由案件模块维护。
pub fn execute(root: &Path, matters: &Value, op: &str, p: &Value) -> Result<Value, String> {
    if !["calendar.list", "calendar.save", "calendar.delete"].contains(&op) {
        return Err("不支持的日历操作".into());
    }
    std::fs::create_dir_all(root).map_err(|e| format!("无法打开应用数据目录：{e}"))?;
    let mut conn = Connection::open_with_flags(
        root.join("calendar.sqlite3"),
        rusqlite::OpenFlags::default() | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(|e| format!("无法打开日历：{e}"))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| format!("日历操作失败：{e}"))?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, op TEXT NOT NULL, input TEXT NOT NULL, output TEXT NOT NULL);").map_err(|e| format!("无法初始化日历：{e}"))?;
    if op == "calendar.list" {
        let mut stmt = conn
            .prepare("SELECT data FROM events ORDER BY json_extract(data,'$.start'), id")
            .map_err(|e| format!("日历操作失败：{e}"))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| format!("日历操作失败：{e}"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(
                serde_json::from_str::<Value>(&row.map_err(|e| format!("日历操作失败：{e}"))?)
                    .map_err(|e| format!("日历数据损坏：{e}"))?,
            );
        }
        return Ok(Value::Array(out));
    }
    let request_id = text(p, "requestId")?;
    if request_id.trim().is_empty() || request_id.len() > 256 {
        return Err("请求标识无效".into());
    }
    let input = serde_json::to_string(p).map_err(|e| format!("日历操作失败：{e}"))?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("日历操作失败：{e}"))?;
    let prior: Option<(String, String, String)> = tx
        .query_row(
            "SELECT op,input,output FROM requests WHERE id=?1",
            [request_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("日历操作失败：{e}"))?;
    if let Some((prior_op, prior_input, output)) = prior {
        if prior_op != op || prior_input != input {
            return Err("请求标识已用于其他操作".into());
        }
        return serde_json::from_str(&output).map_err(|e| e.to_string());
    }
    let supplied_id = match p.get("id") {
        None => "",
        Some(Value::String(id)) => id.as_str(),
        _ => return Err("日程标识无效".into()),
    };
    let rev = revision(p)?;
    let existing: Option<(i64, String)> = if supplied_id.is_empty() {
        None
    } else {
        tx.query_row(
            "SELECT revision,data FROM events WHERE id=?1",
            [supplied_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("日历操作失败：{e}"))?
    };
    if !supplied_id.is_empty() && existing.is_none() {
        return Err("日程不存在或已删除，请刷新".into());
    }
    if let Some((old_rev, old_data)) = &existing {
        if *old_rev != rev {
            return Err("日程已被修改，请刷新后重试".into());
        }
        let old: Value =
            serde_json::from_str(old_data).map_err(|e| format!("日历数据损坏：{e}"))?;
        check_binding(
            matters,
            text(&old, "matterId")?,
            text(&old, "branchId")?,
            false,
        )?;
        if !text(&old, "matterId")?.is_empty()
            && ["庭审", "期限"].contains(&text(&old, "kind")?)
            && p.get("fromMatter").and_then(Value::as_bool) != Some(true)
        {
            return Err("关联案件的正式庭期和期限请在原案维护".into());
        }
    } else if rev != 0 || op == "calendar.delete" {
        return Err("新日程版本无效或缺少日程标识".into());
    }
    let output = if op == "calendar.save" {
        let id = if supplied_id.is_empty() {
            Uuid::new_v4().to_string()
        } else {
            supplied_id.to_owned()
        };
        let next_rev = rev.checked_add(1).ok_or("修订版本溢出")?;
        let entry = canonical_entry(p, &id, next_rev, matters)?;
        let data = serde_json::to_string(&entry).map_err(|e| format!("日历操作失败：{e}"))?;
        if existing.is_some() {
            tx.execute(
                "UPDATE events SET revision=?1,data=?2 WHERE id=?3",
                params![next_rev, data, id],
            )
            .map_err(|e| format!("日历操作失败：{e}"))?;
        } else {
            tx.execute(
                "INSERT INTO events(id,revision,data) VALUES(?1,?2,?3)",
                params![id, next_rev, data],
            )
            .map_err(|e| format!("日历操作失败：{e}"))?;
        }
        entry
    } else {
        tx.execute("DELETE FROM events WHERE id=?1", [supplied_id])
            .map_err(|e| format!("日历操作失败：{e}"))?;
        json!({"id":supplied_id,"deleted":true})
    };
    tx.execute(
        "INSERT INTO requests(id,op,input,output) VALUES(?1,?2,?3,?4)",
        params![request_id, op, input, output.to_string()],
    )
    .map_err(|e| format!("日历操作失败：{e}"))?;
    tx.commit().map_err(|e| format!("保存日历失败：{e}"))?;
    Ok(output)
}

/// Validate a confirmed external move using the same binding and field rules as
/// a normal personal-calendar edit. The caller must commit it atomically with
/// the exchange decision and must compare the stored revision under a lock.
pub fn validate_exchange_move(
    old: &Value,
    start: &str,
    end: &str,
    matters: &Value,
) -> Result<Value, String> {
    let id = text(old, "id")?;
    let rev = revision(old)?;
    check_binding(
        matters,
        text(old, "matterId")?,
        text(old, "branchId")?,
        false,
    )?;
    if ["庭审", "期限"].contains(&text(old, "kind")?) {
        return Err("正式庭期和期限请回原案核对".into());
    }
    let mut next = old.clone();
    next["start"] = json!(start);
    next["end"] = json!(end);
    let reminder = text(old, "remindAt")?;
    if !reminder.is_empty() {
        let parse = |s: &str| {
            NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M")
                .map_err(|_| "原提醒时间无效".to_string())
        };
        let delta = parse(start)? - parse(text(old, "start")?)?;
        let moved = parse(reminder)?
            .checked_add_signed(delta)
            .ok_or("提醒时间超出范围")?;
        next["remindAt"] = json!(moved.format("%Y-%m-%dT%H:%M").to_string());
    }
    canonical_entry(
        &next,
        id,
        rev.checked_add(1).ok_or("修订版本溢出")?,
        matters,
    )
}
