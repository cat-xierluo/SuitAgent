//! Per-workspace reminder reconciliation. The caller must serialize snapshots with
//! respect to their generation and invoke this only in the authorized desktop.
use chrono::{Local, LocalResult, NaiveDate, NaiveDateTime, TimeZone, Utc};
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    time::Duration,
};

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Debug)]
struct Item {
    id: String,
    key: String,
    at: String,
    event: String,
    state: String,
    reason: String,
}

fn timestamp(at: &str) -> Result<i64, String> {
    if at.len() != 16 || at.as_bytes().get(10) != Some(&b'T') {
        return Err("提醒时间须为本地日期和分钟".into());
    }
    let dt = NaiveDateTime::parse_from_str(at, "%Y-%m-%dT%H:%M").map_err(err)?;
    match Local.from_local_datetime(&dt) {
        LocalResult::Single(t) => Ok(t.timestamp()),
        _ => Err("本地时间不存在或有歧义，待核".into()),
    }
}
fn make_id(root: &Path, key: &str, at: &str) -> String {
    let mut h = Sha256::new();
    for s in [root.to_string_lossy().as_ref(), key, at] {
        h.update((s.len() as u64).to_be_bytes());
        h.update(s.as_bytes());
    }
    format!("{:x}", h.finalize())[..16].to_owned()
}
fn add(
    desired: &mut BTreeMap<String, Item>,
    root: &Path,
    key: String,
    event: &str,
    at: &str,
    now: i64,
) -> Result<(), String> {
    if at.is_empty() {
        return Ok(());
    }
    let time = timestamp(at)?;
    if time <= now {
        return Ok(());
    }
    let id = make_id(root, &key, at);
    let item = Item {
        id: id.clone(),
        key,
        at: at.into(),
        event: event.into(),
        state: "new".into(),
        reason: String::new(),
    };
    if let Some(other) = desired.insert(id, item.clone()) {
        if other.key != item.key || other.at != item.at {
            return Err("提醒标识冲突，待核".into());
        }
        return Err("来源存在重复提醒，待核".into());
    }
    Ok(())
}
fn str_field<'a>(v: &'a Value, k: &str) -> Result<&'a str, String> {
    v.get(k)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("来源字段 {k} 无效，待核"))
}
fn date_at(s: &str) -> Result<String, String> {
    if s.is_empty() {
        return Ok(String::new());
    }
    if s.len() == 10 {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(err)?;
        Ok(format!("{s}T09:00"))
    } else {
        timestamp(s)?;
        Ok(s.into())
    }
}
// Keep the last known notifications of an offline source. An unrelated
// available matter must still be able to schedule its own new deadlines.
fn formal_source(e: &Value) -> Option<&str> {
    if matches!(e["kind"].as_str(), Some("庭审" | "期限")) {
        e["matterId"].as_str().filter(|id| !id.is_empty())
    } else {
        None
    }
}
fn plan(root: &Path, snapshot: &Value, now: i64) -> Result<BTreeMap<String, Item>, String> {
    let matters = snapshot
        .get("matters")
        .and_then(Value::as_array)
        .ok_or("案件来源不可用，待核")?;
    let events = snapshot
        .get("events")
        .and_then(Value::as_array)
        .ok_or("日程来源不可用，待核")?;
    if !snapshot.get("calendarError").is_some_and(Value::is_null) {
        return Err("日程来源离线，待核".into());
    }
    let mut desired = BTreeMap::new();
    for m in matters {
        let mid = str_field(m, "id")?;
        if mid.is_empty() || !m.get("error").is_none_or(Value::is_null) {
            return Err("案件来源离线，待核".into());
        }
        let status = str_field(m, "status")?;
        if !matches!(status, "active" | "watching" | "archived") {
            return Err("案件状态未知，待核".into());
        }
        if status == "archived" {
            continue;
        }
        for b in m
            .get("branches")
            .and_then(Value::as_array)
            .ok_or("程序来源不可用，待核")?
        {
            let bid = str_field(b, "id")?;
            if bid.is_empty() {
                return Err("程序标识无效，待核".into());
            }
            let done = b
                .get("done")
                .and_then(Value::as_bool)
                .ok_or("程序状态未知，待核")?;
            if done {
                continue;
            }
            for field in ["due", "reviewAt"] {
                let at = date_at(str_field(b, field)?)?;
                add(
                    &mut desired,
                    root,
                    format!("branch:{mid}:{bid}:{field}"),
                    "",
                    &at,
                    now,
                )?;
            }
        }
    }
    for e in events {
        let eid = str_field(e, "id")?;
        if eid.is_empty() {
            return Err("日程标识无效，待核".into());
        }
        let at = str_field(e, "remindAt")?;
        let key = match formal_source(e) {
            Some(mid) => format!("formal:{mid}:{eid}"),
            None => format!("event:{eid}"),
        };
        add(&mut desired, root, key, eid, at, now)?;
    }
    Ok(desired)
}
fn open_db(path: &Path) -> Result<Connection, String> {
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(err)?;
    c.busy_timeout(Duration::from_secs(20)).map_err(err)?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL); INSERT OR IGNORE INTO settings VALUES(1,0); CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, obj TEXT NOT NULL, at TEXT NOT NULL, event TEXT NOT NULL, state TEXT NOT NULL, reason TEXT NOT NULL);").map_err(err)?;
    Ok(c)
}
fn rows(c: &Connection) -> Result<Vec<Item>, String> {
    let mut q = c
        .prepare("SELECT id,obj,at,event,state,reason FROM reminders ORDER BY at,id")
        .map_err(err)?;
    let rs = q
        .query_map([], |r| {
            Ok(Item {
                id: r.get(0)?,
                key: r.get(1)?,
                at: r.get(2)?,
                event: r.get(3)?,
                state: r.get(4)?,
                reason: r.get(5)?,
            })
        })
        .map_err(err)?;
    rs.collect::<Result<Vec<_>, _>>().map_err(err)
}
fn put(c: &Connection, x: &Item) -> Result<(), String> {
    c.execute("INSERT INTO reminders VALUES (?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET state=excluded.state,reason=excluded.reason", params![x.id,x.key,x.at,x.event,x.state,x.reason]).map_err(err)?;
    Ok(())
}
fn set_state(c: &Connection, id: &str, state: &str, reason: &str) -> Result<(), String> {
    c.execute(
        "UPDATE reminders SET state=?2,reason=?3 WHERE id=?1",
        params![id, state, reason],
    )
    .map_err(err)?;
    Ok(())
}
fn read_list<F: FnMut(&str, &Value) -> Result<Value, String>>(
    call: &mut F,
) -> Result<BTreeSet<String>, String> {
    let v = call("notification.list", &json!({}))?;
    let ids = v
        .get("ids")
        .and_then(Value::as_array)
        .ok_or("系统列表不可用")?;
    ids.iter()
        .map(|v| {
            v.as_str()
                .map(str::to_owned)
                .ok_or_else(|| "系统列表无效".into())
        })
        .collect()
}
fn response(enabled: bool, entries: &[Item], extra: Option<&str>, now: i64) -> Value {
    let mut scheduled = 0;
    let mut pending = 0;
    let mut events = Map::new();
    for x in entries {
        let future = timestamp(&x.at).is_ok_and(|t| t > now);
        let verified = x.state == "scheduled" && future;
        if verified {
            scheduled += 1;
        } else {
            pending += 1;
        }
        if !x.event.is_empty() {
            let state = if !future {
                "expired"
            } else if verified {
                "scheduled"
            } else {
                "pending"
            };
            let reason = if !future {
                "提醒时间已过，送达情况未知"
            } else if !x.reason.is_empty() {
                &x.reason
            } else {
                "等待系统核对"
            };
            let mut v = json!({"reminderState":state,"remindAt":x.at});
            if !verified {
                v["reminderError"] = json!(reason);
            }
            let prior_pending = events
                .get(&x.event)
                .is_some_and(|prior: &Value| prior["reminderState"] != "scheduled");
            if !prior_pending {
                events.insert(x.event.clone(), v);
            }
        }
    }
    let problem = extra.is_some() || pending > 0;
    let message = if let Some(s) = extra {
        s.to_owned()
    } else if pending > 0 {
        "部分提醒待核或未排入系统".into()
    } else if enabled {
        "显示最近一次本地核对结果；不代表已经送达".into()
    } else {
        "系统提醒已关闭".into()
    };
    json!({"enabled":enabled,"scheduled":scheduled,"pending":pending,"message":message,"problem":problem,"events":events})
}

pub(crate) fn run(root: &Path, snapshot: &Value, action: &str) -> Result<Value, String> {
    run_with(
        root,
        snapshot,
        action,
        &mut suitagent_reminders::dispatch,
        Utc::now().timestamp(),
    )
}
fn run_with<F: FnMut(&str, &Value) -> Result<Value, String>>(
    root: &Path,
    snapshot: &Value,
    action: &str,
    call: &mut F,
    now: i64,
) -> Result<Value, String> {
    if !matches!(action, "enable" | "disable" | "sync" | "status") {
        return Err("未知提醒操作".into());
    }
    if snapshot.get("demo").and_then(Value::as_bool) != Some(false) {
        return Err("演示区或身份未确认，不能使用系统提醒".into());
    }
    let canonical = dunce::canonicalize(root).map_err(err)?;
    let snap_root = snapshot
        .get("workspace")
        .and_then(Value::as_str)
        .ok_or("工作区未确认")?;
    if dunce::canonicalize(snap_root).map_err(err)? != canonical {
        return Err("工作区与快照不一致".into());
    }
    let db = canonical.join("reminder-plan.sqlite");
    if !db.exists() && matches!(action, "status" | "sync" | "disable") {
        return Ok(response(false, &[], None, now));
    }
    // The desktop serializes scheduling before it loads a fresh snapshot.
    // The CLI only reads the settings and last verified result in a single snapshot.
    if action == "status" {
        let c = Connection::open_with_flags(
            &db,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
            .map_err(err)?;
        c.execute_batch("BEGIN").map_err(err)?;
        let enabled: bool = c
            .query_row("SELECT enabled FROM settings WHERE id=1", [], |r| r.get(0))
            .map_err(err)?;
        return Ok(response(enabled, &rows(&c)?, None, now));
    }
    let c = open_db(&db)?;
    let mut enabled: bool = c
        .query_row("SELECT enabled FROM settings WHERE id=1", [], |r| r.get(0))
        .map_err(err)?;
    if action == "enable" || action == "disable" {
        enabled = action == "enable";
        c.execute("UPDATE settings SET enabled=?1 WHERE id=1", [enabled])
            .map_err(err)?;
    }
    let old = rows(&c)?;
    if !enabled && old.is_empty() {
        return Ok(response(false, &[], None, now));
    }
    let mut filtered = snapshot.clone();
    let mut offline = BTreeSet::new();
    let calendar_down = enabled && !filtered["calendarError"].is_null();
    if enabled {
        if let Some(ms) = filtered["matters"].as_array_mut() {
            ms.retain(|m| {
                // A merely connected, never adopted directory has no official dates.
                if m["revision"] == 0 && m["writable"] == false {
                    return false;
                }
                if let Some(id) = m["id"].as_str() {
                    if !m["error"].is_null() {
                        offline.insert(id.to_owned());
                        return false;
                    }
                }
                true
            });
        }
        if let Some(es) = filtered["events"].as_array_mut() {
            es.retain(|e| match formal_source(e) {
                Some(mid) => !offline.contains(mid),
                None => !calendar_down,
            });
        }
        if calendar_down {
            filtered["calendarError"] = Value::Null;
        }
    }
    let incomplete = calendar_down || !offline.is_empty();
    let desired = if enabled {
        match plan(&canonical, &filtered, now) {
            Ok(v) => v,
            Err(e) => {
                for x in &old {
                    set_state(
                        &c,
                        &x.id,
                        if matches!(x.state.as_str(), "new" | "denied") {
                            &x.state
                        } else {
                            "pending"
                        },
                        "来源离线或数据不完整，待核",
                    )?;
                }
                return Ok(response(enabled, &rows(&c)?, Some(&e), now));
            }
        }
    } else {
        BTreeMap::new()
    };
    for x in &old {
        if let Some(y) = desired.get(&x.id) {
            if x.key != y.key || x.at != y.at {
                return Err("提醒标识冲突，停止对账".into());
            }
        }
    }
    // Persist every desired item before making any OS call, including items not
    // reached if an earlier operation fails or the process is interrupted.
    for x in desired.values() {
        if !old.iter().any(|o| o.id == x.id) {
            put(&c, x)?;
        }
    }
    let mut listed = match read_list(call) {
        Ok(v) => v,
        Err(_) => {
            for x in &old {
                set_state(
                    &c,
                    &x.id,
                    if matches!(x.state.as_str(), "new" | "denied") {
                        &x.state
                    } else {
                        "pending"
                    },
                    "系统列表不可用，待核",
                )?;
            }
            return Ok(response(
                enabled,
                &rows(&c)?,
                Some("系统列表不可用，提醒状态待核"),
                now,
            ));
        }
    };
    // An event may be missing from a stale snapshot. In that case defer
    // deletion until the source returns, including after a calendar read error.
    let known_keys: BTreeSet<_> = desired.values().map(|i| i.key.as_str()).collect();
    let deferred: BTreeSet<_> = old
        .iter()
        .filter(|x| {
            incomplete
                && !known_keys.contains(x.key.as_str())
                && ((calendar_down && x.key.starts_with("event:"))
                    || offline.iter().any(|m| {
                        x.key.starts_with(&format!("branch:{m}:"))
                            || x.key.starts_with(&format!("formal:{m}:"))
                    }))
        })
        .map(|x| x.id.clone())
        .collect();
    // Cancel obsolete IDs only when they were recorded by this workspace.
    for x in &old {
        if deferred.contains(&x.id) {
            let state = if matches!(x.state.as_str(), "new" | "denied") {
                &x.state
            } else {
                "pending"
            };
            set_state(&c, &x.id, state, "来源离线，保留旧安排待核")?;
            continue;
        }
        if desired.contains_key(&x.id) {
            continue;
        }
        if matches!(x.state.as_str(), "new" | "denied") {
            c.execute("DELETE FROM reminders WHERE id=?1", [&x.id])
                .map_err(err)?;
            continue;
        }
        if listed.contains(&x.id) {
            set_state(&c, &x.id, "cancelling", "撤销结果待核")?;
            let ok = call("notification.cancel", &json!({"id":x.id}))
                .ok()
                .is_some_and(|v| v["state"] == "cancelled");
            if !ok {
                set_state(&c, &x.id, "pending", "撤销未确认，待重试")?;
                continue;
            }
            match read_list(call) {
                Ok(ids) if !ids.contains(&x.id) => listed = ids,
                Ok(ids) => {
                    listed = ids;
                    set_state(&c, &x.id, "cancelling", "撤销未确认，待重试")?;
                    continue;
                }
                Err(_) => {
                    set_state(&c, &x.id, "cancelling", "撤销结果待核")?;
                    continue;
                }
            }
        }
        c.execute("DELETE FROM reminders WHERE id=?1", [&x.id])
            .map_err(err)?;
    }
    let mut order: Vec<_> = desired.values().cloned().collect();
    order.sort_by(|a, b| a.at.cmp(&b.at).then(a.id.cmp(&b.id)));
    for mut x in order {
        if listed.contains(&x.id) {
            let previous = rows(&c)?
                .into_iter()
                .find(|o| o.id == x.id)
                .ok_or("本地提醒记录缺失")?;
            if matches!(previous.state.as_str(), "new" | "denied") {
                set_state(
                    &c,
                    &x.id,
                    &previous.state,
                    "系统中存在未登记的同名提醒，待核",
                )?;
                continue;
            }
            x.state = "scheduled".into();
            x.reason.clear();
            put(&c, &x)?;
            continue;
        }
        if rows(&c)?.iter().any(|o| o.key == x.key && o.id != x.id) {
            x.reason = "旧提醒撤销未确认，暂不重复安排".into();
            put(&c, &x)?;
            continue;
        }
        // macOS has a finite queue; preserve unrelated entries and choose earliest.
        if listed.len() >= 64 {
            x.reason = "系统容量已满，尚未排入".into();
            put(&c, &x)?;
            continue;
        }
        x.state = "scheduling".into();
        x.reason = "安排结果待核".into();
        put(&c, &x)?;
        match call("notification.schedule", &json!({"id":x.id,"at":x.at})) {
            Ok(v) if v["state"] == "scheduled" => {
                listed.insert(x.id.clone());
                set_state(&c, &x.id, "pending", "等待系统列表确认")?;
            }
            Ok(v) if v["state"] == "denied" => set_state(&c, &x.id, "denied", "系统提醒权限不足")?,
            Ok(_) => set_state(&c, &x.id, "new", "系统提醒不可用，待重试")?,
            Err(_) => {
                set_state(&c, &x.id, "scheduling", "安排结果未知，待核")?;
                break;
            }
        }
    }
    match read_list(call) {
        Ok(final_ids) => {
            // Pending identifiers may survive the user disabling notifications.
            let permitted = !enabled
                || desired.is_empty()
                || call("notification.status", &json!({})).is_ok_and(|s| s["state"] == "available");
            for x in rows(&c)? {
                if deferred.contains(&x.id) {
                    continue;
                }
                if desired.contains_key(&x.id) {
                    if final_ids.contains(&x.id) && !matches!(x.state.as_str(), "new" | "denied") {
                        if permitted {
                            set_state(&c, &x.id, "scheduled", "")?;
                        } else {
                            set_state(&c, &x.id, "pending", "请核对系统通知权限")?;
                        }
                    } else if x.state == "scheduled"
                        || x.state == "scheduling"
                        || x.reason == "等待系统列表确认"
                    {
                        set_state(&c, &x.id, "pending", "系统未列出，可能容量不足或结果待核")?;
                    }
                } else if !final_ids.contains(&x.id) {
                    c.execute("DELETE FROM reminders WHERE id=?1", [&x.id])
                        .map_err(err)?;
                }
            }
            let message = if !permitted {
                Some("请检查通知权限与应用身份，勿依赖未核实的提醒")
            } else if incomplete {
                Some("部分来源离线，旧安排暂时保留，请核对")
            } else {
                None
            };
            Ok(response(enabled, &rows(&c)?, message, now))
        }
        Err(_) => {
            for x in rows(&c)? {
                set_state(
                    &c,
                    &x.id,
                    if matches!(x.state.as_str(), "new" | "denied") {
                        &x.state
                    } else {
                        "pending"
                    },
                    "系统列表不可用，待核",
                )?;
            }
            Ok(response(
                enabled,
                &rows(&c)?,
                Some("系统列表不可用，提醒状态待核"),
                now,
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[derive(Default)]
    struct Fake {
        ids: BTreeSet<String>,
        calls: Vec<String>,
        denied: bool,
        list_down: bool,
        cancel_fail: bool,
        cancel_lies: bool,
        uncertain: bool,
    }
    impl Fake {
        fn call(&mut self, op: &str, p: &Value) -> Result<Value, String> {
            self.calls.push(op.into());
            match op {
                "notification.status" => {
                    Ok(json!({"state":if self.denied{"denied"}else{"available"}}))
                }
                "notification.list" if self.list_down => Err("offline".into()),
                "notification.list" => Ok(json!({"ids":self.ids})),
                "notification.cancel" if self.cancel_fail => Err("unknown".into()),
                "notification.cancel" if self.cancel_lies => Ok(json!({"state":"cancelled"})),
                "notification.cancel" => {
                    self.ids.remove(p["id"].as_str().unwrap());
                    Ok(json!({"state":"cancelled"}))
                }
                "notification.schedule" if self.denied => Ok(json!({"state":"denied"})),
                "notification.schedule" => {
                    self.ids.insert(p["id"].as_str().unwrap().to_string());
                    if self.uncertain {
                        self.uncertain = false;
                        Err("interrupted".into())
                    } else {
                        Ok(json!({"state":"scheduled"}))
                    }
                }
                _ => panic!("unexpected OS call"),
            }
        }
    }
    fn snap(root: &Path) -> Value {
        json!({"demo":false,"workspace":root,"calendarError":null,"matters":[{"id":"m","status":"active","branches":[{"id":"b","done":false,"due":"2099-01-02","reviewAt":""}]}],"events":[{"id":"e","remindAt":"2099-01-03T10:00"}]})
    }
    fn run_fake(root: &Path, snap: &Value, action: &str, f: &mut Fake) -> Value {
        run_with(root, snap, action, &mut |op, p| f.call(op, p), 0).unwrap()
    }
    #[test]
    fn schedule_retry_status_and_disable_preserve_foreign() {
        let dir = tempfile::tempdir().unwrap();
        let s = snap(dir.path());
        let mut f = Fake::default();
        f.ids.insert("foreign".into());
        let r = run_fake(dir.path(), &s, "enable", &mut f);
        assert_eq!(r["scheduled"], 2);
        assert_eq!(r["pending"], 0);
        assert_eq!(r["events"]["e"]["reminderState"], "scheduled");
        f.calls.clear();
        run_fake(dir.path(), &s, "sync", &mut f);
        assert!(!f.calls.iter().any(|v| v == "notification.schedule"));
        f.calls.clear();
        run_fake(dir.path(), &s, "status", &mut f);
        assert!(f.calls.is_empty());
        let r = run_fake(dir.path(), &s, "disable", &mut f);
        assert_eq!(r["enabled"], false);
        assert_eq!(f.ids, BTreeSet::from(["foreign".into()]));
        f.calls.clear();
        run_fake(dir.path(), &s, "sync", &mut f);
        assert!(f.calls.is_empty());
    }
    #[test]
    fn failed_cancel_blocks_replacement_until_retry() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = snap(dir.path());
        let mut f = Fake::default();
        run_fake(dir.path(), &s, "enable", &mut f);
        s["events"][0]["remindAt"] = json!("2099-01-04T10:00");
        f.cancel_fail = true;
        f.calls.clear();
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert!(r["pending"].as_u64().unwrap() >= 1);
        assert!(!f.calls.iter().any(|c| c == "notification.schedule"));
        f.cancel_fail = false;
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert_eq!(r["scheduled"], 2);
        assert_eq!(r["pending"], 0);
    }
    #[test]
    fn denied_unknown_and_restart_are_reconciled() {
        let dir = tempfile::tempdir().unwrap();
        let s = snap(dir.path());
        let mut f = Fake {
            denied: true,
            ..Default::default()
        };
        let r = run_fake(dir.path(), &s, "enable", &mut f);
        assert_eq!(r["scheduled"], 0);
        assert_eq!(r["pending"], 2);
        assert_eq!(r["problem"], true);
        f.denied = false;
        f.uncertain = true;
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert_eq!(r["scheduled"], 1);
        assert_eq!(r["pending"], 1);
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert_eq!(r["scheduled"], 2);
        assert_eq!(f.ids.len(), 2);
        let c = open_db(&dir.path().join("reminder-plan.sqlite")).unwrap();
        let id = rows(&c).unwrap()[0].id.clone();
        set_state(&c, &id, "scheduling", "安排结果待核").unwrap();
        drop(c);
        f.calls.clear();
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert_eq!(r["scheduled"], 2);
        assert!(!f.calls.iter().any(|c| c == "notification.schedule"));
    }
    #[test]
    fn offline_and_unknown_snapshot_do_not_cancel() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = snap(dir.path());
        let mut f = Fake::default();
        run_fake(dir.path(), &s, "enable", &mut f);
        let before = f.ids.clone();
        s["calendarError"] = json!("offline");
        s["events"] = json!([]);
        f.calls.clear();
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert_eq!(r["problem"], true);
        assert_eq!(f.ids, before);
        assert!(!f
            .calls
            .iter()
            .any(|s| s == "notification.cancel" || s == "notification.schedule"));
        s["calendarError"] = Value::Null;
        s["matters"][0]["error"] = json!("offline");
        run_fake(dir.path(), &s, "sync", &mut f);
        // The personal calendar has returned and confirmed its deletion.
        assert_eq!(f.ids.len(), before.len() - 1);
        let before = f.ids.clone();
        s["matters"][0]["error"] = Value::Null;
        f.list_down = true;
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert_eq!(r["problem"], true);
        assert_eq!(f.ids, before);
    }
    #[test]
    fn demo_capacity_expired_and_bad_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = snap(dir.path());
        let mut f = Fake::default();
        s["demo"] = json!(true);
        assert!(run_with(dir.path(), &s, "enable", &mut |o, p| f.call(o, p), 0).is_err());
        assert!(f.calls.is_empty());
        s["demo"] = json!(false);
        s["workspace"] = json!("/");
        assert!(run_with(dir.path(), &s, "enable", &mut |o, p| f.call(o, p), 0).is_err());
        s = snap(dir.path());
        for n in 0..64 {
            f.ids.insert(format!("foreign{n}"));
        }
        let r = run_fake(dir.path(), &s, "enable", &mut f);
        assert_eq!(r["pending"], 2);
        assert_eq!(r["scheduled"], 0);
        let r = run_with(
            dir.path(),
            &s,
            "status",
            &mut |o, p| f.call(o, p),
            4_102_444_800,
        )
        .unwrap();
        assert_eq!(r["events"]["e"]["reminderState"], "expired");
    }
    #[test]
    fn foreign_collision_and_unconfirmed_cancel_are_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = snap(dir.path());
        let mut f = Fake::default();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let collision = make_id(&root, "event:e", "2099-01-03T10:00");
        f.ids.insert(collision.clone());
        let r = run_fake(dir.path(), &s, "enable", &mut f);
        assert_eq!(r["pending"], 1);
        assert_eq!(r["events"]["e"]["reminderState"], "pending");
        run_fake(dir.path(), &s, "disable", &mut f);
        assert!(f.ids.contains(&collision));
        f.ids.remove(&collision);
        run_fake(dir.path(), &s, "enable", &mut f);
        s["events"][0]["remindAt"] = json!("2099-01-04T10:00");
        f.cancel_lies = true;
        f.calls.clear();
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert!(r["pending"].as_u64().unwrap() > 0);
        assert!(f.ids.contains(&collision));
        assert!(!f.calls.iter().any(|c| c == "notification.schedule"));
    }
    #[test]
    fn one_unavailable_source_preserves_its_alarm_without_blocking_another() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = snap(dir.path());
        let mut f = Fake::default();
        run_fake(dir.path(), &s, "enable", &mut f);
        let before = f.ids.clone();
        s["matters"][0]["error"] = json!("offline");
        s["matters"].as_array_mut().unwrap().push(json!({"id":"new","status":"watching","branches":[{"id":"n","done":false,"due":"2099-12-01","reviewAt":""}]}));
        s["calendarError"] = json!("offline");
        s["events"] = json!([]);
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert!(f.ids.is_superset(&before));
        assert_eq!(f.ids.len(), before.len() + 1);
        assert_eq!(r["scheduled"], 1);
        assert_eq!(r["problem"], true);
        s["calendarError"] = Value::Null;
        s["matters"][0]["error"] = Value::Null;
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert_eq!(r["scheduled"], 2);
        assert_eq!(r["pending"], 0);
        f.denied = true;
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert_eq!(r["scheduled"], 0);
        assert_eq!(r["pending"], 2);
    }
    #[test]
    fn offline_a_does_not_prevent_verified_deletions_from_b_or_personal_calendar() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let mut s = snap(root);
        let a = json!({"matterId":"m","kind":"庭审","id":"a","remindAt":"2099-09-01T10:00"});
        let b = json!({"matterId":"b","kind":"期限","id":"b","remindAt":"2099-09-02T09:00"});
        s["events"].as_array_mut().unwrap().extend([a, b]);
        s["matters"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"b","status":"active","branches":[]}));
        let mut f = Fake::default();
        let r = run_fake(root, &s, "enable", &mut f);
        assert_eq!(r["scheduled"], 4);
        assert_eq!(r["events"]["b"]["remindAt"], "2099-09-02T09:00");
        s["matters"][0]["error"] = json!("offline");
        s["events"] = json!([]);
        let r = run_fake(root, &s, "sync", &mut f);
        assert_eq!(f.ids.len(), 2);
        assert_eq!(r["pending"], 2);
        assert_eq!(r["events"]["a"]["reminderState"], "pending");
        assert!(r["events"]["e"].is_null() && r["events"]["b"].is_null());
        s["matters"][0]["error"] = Value::Null;
        run_fake(root, &s, "sync", &mut f);
        assert_eq!(f.ids.len(), 1);
    }
    #[test]
    fn completed_archived_and_deleted_sources_remove_only_owned_reminders() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = snap(dir.path());
        let mut f = Fake::default();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let expected = make_id(&root, "branch:m:b:due", "2099-01-02T09:00");
        run_fake(dir.path(), &s, "enable", &mut f);
        assert!(f.ids.contains(&expected));
        s["matters"][0]["branches"][0]["done"] = json!(true);
        s["events"] = json!([]);
        let r = run_fake(dir.path(), &s, "sync", &mut f);
        assert_eq!(r["scheduled"], 0);
        assert!(f.ids.is_empty());
        s["matters"][0]["branches"][0]["done"] = json!(false);
        run_fake(dir.path(), &s, "sync", &mut f);
        assert!(f.ids.contains(&expected));
        s["matters"][0]["status"] = json!("archived");
        run_fake(dir.path(), &s, "sync", &mut f);
        assert!(f.ids.is_empty());
    }
    #[test]
    fn open_db_opens_normal_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("reminder-plan.sqlite");
        open_db(&path).unwrap();
        open_db(&path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn open_db_rejects_symlinked_database() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("elsewhere.sqlite");
        let path = dir.path().join("reminder-plan.sqlite");
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(open_db(&path).is_err());
        assert!(!target.exists());
    }

}
