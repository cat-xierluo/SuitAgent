//! Demo-only message inbox. The caller must hold the workspace gate and enforce owner identity.
use super::{agents, error, field, ledger, Reply, Workspace};
use chrono::{Duration, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

fn db(ws: &Workspace) -> Result<Connection, String> {
    if !ws.demo {
        return Err("仅演示区支持消息渠道".into());
    }
    let c = Connection::open_with_flags(
        ws.root.join("channels.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    c.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS bindings (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, data TEXT NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS messages (receipt TEXT PRIMARY KEY, binding_id TEXT NOT NULL, scope TEXT NOT NULL UNIQUE, request_id TEXT NOT NULL, text_hash TEXT NOT NULL, data TEXT NOT NULL, staged TEXT);").map_err(error)?;
    Ok(c)
}
fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
fn parse(s: String) -> Reply {
    serde_json::from_str(&s).map_err(error)
}
fn keys(p: &Value, allowed: &[&str]) -> Result<(), String> {
    let m = p.as_object().ok_or("参数必须是对象")?;
    if m.keys().any(|k| !allowed.contains(&k.as_str())) {
        return Err("含未知字段".into());
    }
    Ok(())
}
fn text<'a>(p: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    let s = field(p, key)?;
    if s.chars().count() > max
        || s.chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err(format!("{key} 无效"));
    }
    Ok(s)
}
fn confirm(p: &Value) -> Result<(), String> {
    if p["confirm"] != true {
        Err("须本人明确确认".into())
    } else {
        Ok(())
    }
}
fn binding(c: &Connection, id: &str) -> Reply {
    let (s, expires, revoked): (String, i64, bool) = c
        .query_row(
            "SELECT data,expires,revoked FROM bindings WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("授权不存在")?;
    let mut b = parse(s)?;
    b["active"] = json!(!revoked && expires > Utc::now().timestamp());
    b["revoked"] = json!(revoked);
    Ok(b)
}
fn authorized(c: &Connection, token: &str) -> Reply {
    if !token.starts_with("sa-channel-") || token.len() != 75 {
        return Err("授权无效".into());
    }
    let id: String = c
        .query_row(
            "SELECT id FROM bindings WHERE token_hash=?1",
            [hash(token)],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
        .ok_or("授权无效")?;
    let b = binding(c, &id)?;
    if b["active"] != true {
        return Err("授权无效或已失效".into());
    }
    Ok(b)
}
fn checked_matter(ws: &Workspace, b: &Value, revision: u64) -> Reply {
    let m = ledger(&ws.root, "matter.files", &json!({"id":field(b,"id")?}))?;
    if m["revision"].as_u64() != Some(revision)
        || m["status"] != "active"
        || m["writable"] != true
        || !m["error"].is_null()
    {
        return Err("案卷已变化、暂停或不可用".into());
    }
    if !m["branches"].as_array().is_some_and(|rows| {
        rows.iter()
            .any(|r| r["id"] == b["branchId"] && r["done"] != true)
    }) {
        return Err("程序不存在或已结束".into());
    }
    Ok(m)
}
fn receipt(m: &Value) -> Value {
    json!({"receiptId":m["receiptId"],"state":m["state"]})
}
fn scope(b: &Value, request: &str) -> Result<String, String> {
    let v = if b["kind"] == "feishu" {
        json!([
            "feishu",
            b["peer"]["tenantKey"],
            b["peer"]["appId"],
            request
        ])
    } else {
        json!(["claw", b["bindingId"], request])
    };
    Ok(hash(&v.to_string()))
}
fn get_message(c: &Connection, id: &str) -> Result<(Value, Option<String>), String> {
    let (data, staged): (String, Option<String>) = c
        .query_row(
            "SELECT data,staged FROM messages WHERE receipt=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("来件不存在")?;
    Ok((parse(data)?, staged))
}
fn incoming(ws: &Workspace, c: &Connection, b: &Value, p: &Value) -> Reply {
    let req = text(p, "requestId", 160)?;
    let body = text(p, "text", 4000)?;
    let bid = field(b, "bindingId")?;
    let key = scope(b, req)?;
    let previous: Option<(String, String, String)> = c
        .query_row(
            "SELECT binding_id,text_hash,data FROM messages WHERE scope=?1",
            [&key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((owner, digest, data)) = previous {
        if owner != bid || digest != hash(body) {
            return Err("请求号冲突".into());
        }
        return existing_receipt(ws, c, data);
    }
    let total: i64 = c
        .query_row("SELECT count(*) FROM messages", [], |r| r.get(0))
        .map_err(error)?;
    let per: i64 = c
        .query_row(
            "SELECT count(*) FROM messages WHERE binding_id=?1",
            [bid],
            |r| r.get(0),
        )
        .map_err(error)?;
    if total >= 10000 || per >= 1000 {
        return Err("收件箱已满".into());
    }
    let rid = Uuid::new_v4().to_string();
    let m = json!({"bindingId":bid,"receiptId":rid,"revision":1,"text":body,"receivedAt":Utc::now().to_rfc3339(),"state":"pending"});
    c.execute(
        "INSERT INTO messages VALUES(?1,?2,?3,?4,?5,?6,NULL)",
        params![rid, bid, key, req, hash(body), m.to_string()],
    )
    .map_err(error)?;
    Ok(receipt(&m))
}
// Query the existing task directly, so recovery does not create a new task after revocation.
fn assigned(ws: &Workspace, request: &str) -> Reply {
    let path = ws.root.join("agents.sqlite");
    if !path.try_exists().map_err(error)? {
        return Ok(Value::Null);
    }
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    let data: Option<String> = c
        .query_row(
            "SELECT data FROM tasks WHERE request_id=?1",
            [request],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    data.map(parse)
        .transpose()
        .map(|v| v.unwrap_or(Value::Null))
}
// A task can have been committed immediately before the app stopped. Derive the
// receipt from that exact task, without writing during reads or re-running it.
// The owning workspace gate excludes an in-flight assignment during this lookup.
fn visible_message(ws: &Workspace, c: &Connection, mut m: Value, staged: Option<String>) -> Reply {
    if let ("pending", Some(intent)) = (m["state"].as_str().unwrap_or(""), staged) {
        let request = format!("channel-{}", field(&m, "receiptId")?);
        let task = assigned(ws, &request)?;
        if task.is_null() {
            return Ok(m);
        }
        let b = binding(c, field(&m, "bindingId")?)?;
        let instruction = parse(intent)?["instruction"].clone();
        if task["id"] != b["id"]
            || task["branchId"] != b["branchId"]
            || task["roleId"] != b["roleId"]
            || task["prompt"] != instruction
        {
            return Err("交办恢复不匹配".into());
        }
        m["state"] = json!("queued");
        m["instruction"] = instruction;
        m["taskId"] = json!(field(&task, "taskId")?);
        m["revision"] = json!(m["revision"]
            .as_u64()
            .and_then(|r| r.checked_add(1))
            .ok_or("来件修订无效")?);
    }
    Ok(m)
}
fn existing_receipt(ws: &Workspace, c: &Connection, data: String) -> Reply {
    let message = parse(data)?;
    let (_, staged) = get_message(c, field(&message, "receiptId")?)?;
    Ok(receipt(&visible_message(ws, c, message, staged)?))
}

// Snapshot reads never initialize an inbox or expose message text.
pub(crate) fn pending_count(ws: &Workspace) -> Result<u64, String> {
    let path = ws.root.join("channels.sqlite");
    if !ws.demo || !path.try_exists().map_err(error)? {
        return Ok(0);
    }
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    let mut count:u64=c.query_row("SELECT count(*) FROM messages WHERE staged IS NULL AND json_extract(data,'$.state')='pending'", [],|r|r.get(0)).map_err(error)?;
    let mut q=c.prepare("SELECT data,staged FROM messages WHERE staged IS NOT NULL AND json_extract(data,'$.state')='pending'").map_err(error)?;
    let mut rows = q.query([]).map_err(error)?;
    while let Some(r) = rows.next().map_err(error)? {
        if visible_message(
            ws,
            &c,
            parse(r.get(0).map_err(error)?)?,
            r.get(1).map_err(error)?,
        )?["state"]
            == "pending"
        {
            count += 1;
        }
    }
    Ok(count)
}

pub(crate) fn kind(ws: &Workspace, token: &str) -> Result<String, String> {
    let c = db(ws)?;
    Ok(field(&authorized(&c, token)?, "kind")?.to_string())
}
pub(crate) fn receive(ws: &Workspace, token: &str, op: &str, p: &Value) -> Reply {
    let c = db(ws)?;
    let b = authorized(&c, token)?;
    match op {
        "status" => {
            keys(p, &["requestId"])?;
            let req = text(p, "requestId", 160)?;
            let row: Option<(String, String)> = c
                .query_row(
                    "SELECT binding_id,data FROM messages WHERE scope=?1",
                    [scope(&b, req)?],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(error)?;
            let (bid, data) = row.ok_or("请求不存在")?;
            if bid != field(&b, "bindingId")? {
                return Err("请求不存在".into());
            }
            existing_receipt(ws, &c, data)
        }
        "submit" if b["kind"] == "claw" => {
            keys(p, &["requestId", "text"])?;
            incoming(ws, &c, &b, p)
        }
        "feishu" if b["kind"] == "feishu" => {
            keys(
                p,
                &[
                    "requestId",
                    "text",
                    "appId",
                    "tenantKey",
                    "openId",
                    "chatId",
                    "chatType",
                    "senderType",
                    "messageType",
                ],
            )?;
            for k in ["appId", "tenantKey", "openId", "chatId"] {
                if text(p, k, 200)? != field(&b["peer"], k)? {
                    return Err("消息来源不匹配".into());
                }
            }
            if p["chatType"] != "p2p" || p["senderType"] != "user" || p["messageType"] != "text" {
                return Err("消息类型不允许".into());
            }
            incoming(ws, &c, &b, p)
        }
        _ => Err("操作不允许".into()),
    }
}
pub(crate) fn manage(ws: &Workspace, op: &str, p: &Value) -> Reply {
    let c = db(ws)?;
    match op {
        "channel.list" => {
            keys(p, &[])?;
            let mut q = c
                .prepare("SELECT id FROM bindings ORDER BY rowid DESC")
                .map_err(error)?;
            let ids = q
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(error)?;
            let bindings = ids
                .iter()
                .map(|id| binding(&c, id))
                .collect::<Result<Vec<_>, _>>()?;
            let mut q = c
                .prepare("SELECT data,staged FROM messages ORDER BY rowid DESC")
                .map_err(error)?;
            let mut messages = Vec::new();
            let mut rows = q.query([]).map_err(error)?;
            while let Some(r) = rows.next().map_err(error)? {
                messages.push(visible_message(
                    ws,
                    &c,
                    parse(r.get(0).map_err(error)?)?,
                    r.get(1).map_err(error)?,
                )?);
            }
            Ok(json!({"bindings":bindings,"messages":messages}))
        }
        "channel.bind" => {
            keys(
                p,
                &[
                    "kind", "label", "id", "branchId", "roleId", "revision", "hours", "confirm",
                    "peer",
                ],
            )?;
            confirm(p)?;
            let k = text(p, "kind", 20)?;
            if !matches!(k, "claw" | "feishu") {
                return Err("渠道无效".into());
            }
            let label = text(p, "label", 50)?;
            let id = text(p, "id", 160)?;
            let branch = text(p, "branchId", 160)?;
            let role = text(p, "roleId", 20)?;
            if !matches!(role, "manager" | "writer" | "research") {
                return Err("岗位无效".into());
            }
            let hours = p["hours"]
                .as_i64()
                .filter(|n| (1..=24).contains(n))
                .ok_or("有效期无效")?;
            if k == "claw" && p.get("peer").is_some() {
                return Err("此渠道不接受 peer".into());
            }
            if k == "feishu" {
                let peer = p.get("peer").ok_or("缺少 peer")?;
                keys(peer, &["appId", "tenantKey", "chatId", "openId"])?;
                for key in ["appId", "tenantKey", "chatId", "openId"] {
                    let value = text(peer, key, 200)?;
                    if value.chars().any(|c| c.is_whitespace() || c.is_control()) {
                        return Err("私聊标识不能包含空白".into());
                    }
                }
            }
            let rev = p["revision"].as_u64().ok_or("缺少修订号")?;
            let bid = Uuid::new_v4().to_string();
            let token = format!(
                "sa-channel-{}{}",
                Uuid::new_v4().simple(),
                Uuid::new_v4().simple()
            );
            let expires = Utc::now() + Duration::hours(hours);
            let mut b = json!({"bindingId":bid,"kind":k,"label":label,"id":id,"branchId":branch,"roleId":role,"expiresAt":expires.to_rfc3339(),"active":true,"revoked":false});
            if k == "feishu" {
                b["peer"] = p["peer"].clone();
            }
            checked_matter(ws, &b, rev)?;
            let count: i64 = c
                .query_row("SELECT count(*) FROM bindings", [], |r| r.get(0))
                .map_err(error)?;
            if count >= 1000 {
                return Err("授权数量已达上限".into());
            }
            c.execute(
                "INSERT INTO bindings VALUES(?1,?2,?3,?4,0)",
                params![bid, hash(&token), b.to_string(), expires.timestamp()],
            )
            .map_err(error)?;
            Ok(json!({"binding":b,"token":token}))
        }
        "channel.revoke" => {
            keys(p, &["bindingId", "confirm"])?;
            confirm(p)?;
            let id = text(p, "bindingId", 160)?;
            if c.execute("UPDATE bindings SET revoked=1 WHERE id=?1", [id])
                .map_err(error)?
                == 0
            {
                return Err("授权不存在".into());
            }
            Ok(json!({"revoked":true}))
        }
        "channel.simulate" => {
            keys(p, &["bindingId", "requestId", "text"])?;
            let b = binding(&c, text(p, "bindingId", 160)?)?;
            if b["active"] != true {
                return Err("授权失效".into());
            }
            incoming(ws, &c, &b, p)
        }
        "channel.decide" => {
            keys(
                p,
                &[
                    "receiptId",
                    "revision",
                    "decision",
                    "confirm",
                    "matterRevision",
                    "instruction",
                ],
            )?;
            confirm(p)?;
            let rid = text(p, "receiptId", 160)?;
            let rev = p["revision"].as_u64().ok_or("缺少修订号")?;
            let decision = text(p, "decision", 20)?;
            if !matches!(decision, "queue" | "dismiss") {
                return Err("决定无效".into());
            }
            if decision == "dismiss"
                && (p.get("matterRevision").is_some() || p.get("instruction").is_some())
            {
                return Err("忽略不接受交办内容".into());
            }
            let instruction = if decision == "queue" {
                Some(text(p, "instruction", 2000)?)
            } else {
                None
            };
            let matter_rev = if decision == "queue" {
                Some(p["matterRevision"].as_u64().ok_or("缺少案卷修订")?)
            } else {
                None
            };
            let (mut m, staged) = get_message(&c, rid)?;
            let intent = json!({"instruction":instruction,"matterRevision":matter_rev}).to_string();
            if m["state"] != "pending" {
                if m["revision"].as_u64() == rev.checked_add(1)
                    && ((decision == "dismiss" && m["state"] == "dismissed")
                        || (decision == "queue"
                            && m["state"] == "queued"
                            && staged.as_deref() == Some(intent.as_str())))
                {
                    return Ok(m);
                }
                return Err("来件状态已变化".into());
            }
            if m["revision"].as_u64() != Some(rev) {
                return Err("来件已变化".into());
            }
            let request = format!("channel-{rid}");
            let existing = assigned(ws, &request)?;
            if decision == "dismiss" {
                if !existing.is_null() {
                    return Err("交办已生成，请先恢复来件状态".into());
                }
                m["state"] = json!("dismissed");
            } else {
                let b = binding(&c, field(&m, "bindingId")?)?;
                let task = if !existing.is_null() {
                    if staged.as_deref() != Some(intent.as_str())
                        || existing["id"] != b["id"]
                        || existing["branchId"] != b["branchId"]
                        || existing["roleId"] != b["roleId"]
                        || existing["prompt"] != json!(instruction)
                    {
                        return Err("交办恢复不匹配".into());
                    }
                    existing
                } else {
                    if b["active"] != true {
                        return Err("授权已撤销或过期".into());
                    }
                    checked_matter(ws, &b, matter_rev.unwrap())?;
                    c.execute(
                        "UPDATE messages SET staged=?1 WHERE receipt=?2",
                        params![intent, rid],
                    )
                    .map_err(error)?;
                    agents::execute(
                        &ws.root,
                        "agent.assign",
                        &json!({"id":b["id"],"branchId":b["branchId"],"roleId":b["roleId"],"prompt":instruction.unwrap(),"requestId":request,"expectedMatterRevision":matter_rev.unwrap()}),
                    )?
                };
                m["state"] = json!("queued");
                m["instruction"] = json!(instruction.unwrap());
                m["taskId"] = json!(field(&task, "taskId")?);
            }
            m["revision"] = json!(rev.checked_add(1).ok_or("修订超限")?);
            c.execute(
                "UPDATE messages SET data=?1 WHERE receipt=?2",
                params![m.to_string(), rid],
            )
            .map_err(error)?;
            Ok(m)
        }
        _ => Err("未知渠道操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn setup() -> (TempDir, Workspace, Value) {
        let dir = tempfile::tempdir().unwrap();
        let ws = Workspace::new(dir.path().to_path_buf(), true, None).unwrap();
        let m = ledger(&ws.root, "matter.create", &json!({"name":"虚构案","client":"虚构客户","kind":"诉讼","branchName":"一审","requestId":"create","actor":"我"})).unwrap();
        (dir, ws, m)
    }
    fn bind(ws: &Workspace, m: &Value, kind: &str) -> Value {
        let mut p = json!({"kind":kind,"label":"测试","id":m["id"],"branchId":m["branches"][0]["id"],"roleId":"research","revision":m["revision"],"hours":1,"confirm":true});
        if kind == "feishu" {
            p["peer"] =
                json!({"appId":"app","tenantKey":"tenant","chatId":"chat","openId":"sender"});
        }
        manage(ws, "channel.bind", &p).unwrap()
    }
    #[test]
    fn claw_queue_replay_revoke_and_isolation() {
        let (_dir, ws, m) = setup();
        let b = bind(&ws, &m, "claw");
        let token = b["token"].as_str().unwrap();
        let bid = b["binding"]["bindingId"].as_str().unwrap();
        assert_eq!(kind(&ws, token).unwrap(), "claw");
        assert!(receive(
            &ws,
            token,
            "submit",
            &json!({"requestId":"r","text":"原文","extra":1})
        )
        .is_err());
        let r = receive(
            &ws,
            token,
            "submit",
            &json!({"requestId":"r","text":"原文"}),
        )
        .unwrap();
        assert_eq!(
            r,
            receive(
                &ws,
                token,
                "submit",
                &json!({"requestId":"r","text":"原文"})
            )
            .unwrap()
        );
        assert!(receive(
            &ws,
            token,
            "submit",
            &json!({"requestId":"r","text":"不同"})
        )
        .is_err());
        let p = json!({"receiptId":r["receiptId"],"revision":1,"decision":"queue","confirm":true,"matterRevision":m["revision"],"instruction":"本人指令"});
        let done = manage(&ws, "channel.decide", &p).unwrap();
        assert_eq!(done["instruction"], "本人指令");
        assert_eq!(done["text"], "原文");
        assert_eq!(done, manage(&ws, "channel.decide", &p).unwrap());
        assert_eq!(
            receive(&ws, token, "status", &json!({"requestId":"r"})).unwrap(),
            json!({"receiptId":r["receiptId"],"state":"queued"})
        );
        let later = receive(
            &ws,
            token,
            "submit",
            &json!({"requestId":"later","text":"待处理"}),
        )
        .unwrap();
        manage(
            &ws,
            "channel.revoke",
            &json!({"bindingId":bid,"confirm":true}),
        )
        .unwrap();
        assert!(receive(&ws, token, "status", &json!({"requestId":"r"})).is_err());
        assert!(manage(&ws,"channel.decide",&json!({"receiptId":later["receiptId"],"revision":1,"decision":"queue","confirm":true,"matterRevision":m["revision"],"instruction":"本人指令"})).is_err());
        assert_eq!(manage(&ws,"channel.decide",&json!({"receiptId":later["receiptId"],"revision":1,"decision":"dismiss","confirm":true})).unwrap()["state"],"dismissed");
        let personal = Workspace::new(
            tempfile::tempdir().unwrap().path().to_path_buf(),
            false,
            None,
        )
        .unwrap();
        assert!(manage(&personal, "channel.list", &json!({})).is_err());
    }
    #[test]
    fn feishu_cross_binding_and_source_checks() {
        let (_dir, ws, m) = setup();
        let a = bind(&ws, &m, "feishu");
        let b = bind(&ws, &m, "feishu");
        let token = a["token"].as_str().unwrap();
        let mut p = json!({"requestId":"platform-message","text":"虚构来件","appId":"app","tenantKey":"tenant","chatId":"chat","openId":"sender","chatType":"p2p","senderType":"user","messageType":"text"});
        receive(&ws, token, "feishu", &p).unwrap();
        assert!(receive(&ws, b["token"].as_str().unwrap(), "feishu", &p).is_err());
        assert!(receive(
            &ws,
            b["token"].as_str().unwrap(),
            "status",
            &json!({"requestId":"platform-message"})
        )
        .is_err());
        p["chatType"] = json!("group");
        assert!(receive(&ws, token, "feishu", &p).is_err());
    }
    #[test]
    fn interrupted_assignment_recovers_after_revocation() {
        let (_dir, ws, m) = setup();
        let b = bind(&ws, &m, "claw");
        let r = receive(
            &ws,
            b["token"].as_str().unwrap(),
            "submit",
            &json!({"requestId":"one","text":"原文"}),
        )
        .unwrap();
        let rid = r["receiptId"].as_str().unwrap();
        let request = format!("channel-{rid}");
        let intent = json!({"instruction":"本人指令","matterRevision":m["revision"]}).to_string();
        let c = db(&ws).unwrap();
        c.execute(
            "UPDATE messages SET staged=?1 WHERE receipt=?2",
            params![intent, rid],
        )
        .unwrap();
        let t=agents::execute(&ws.root,"agent.assign",&json!({"id":m["id"],"branchId":m["branches"][0]["id"],"roleId":"research","prompt":"本人指令","requestId":request,"expectedMatterRevision":m["revision"]})).unwrap();
        manage(
            &ws,
            "channel.revoke",
            &json!({"bindingId":b["binding"]["bindingId"],"confirm":true}),
        )
        .unwrap();
        let listed = manage(&ws, "channel.list", &json!({})).unwrap();
        assert_eq!(listed["messages"][0]["state"], "queued");
        assert_eq!(listed["messages"][0]["taskId"], t["taskId"]);
        assert_eq!(pending_count(&ws).unwrap(), 0);
        let result=manage(&ws,"channel.decide",&json!({"receiptId":rid,"revision":1,"decision":"queue","confirm":true,"matterRevision":m["revision"],"instruction":"本人指令"})).unwrap();
        assert_eq!(result["taskId"], t["taskId"]);
    }
    #[test]
    fn a_failed_intent_without_a_task_can_be_replaced_by_the_owner() {
        let (_dir, ws, m) = setup();
        assert_eq!(pending_count(&ws).unwrap(), 0);
        assert!(!ws.root.join("channels.sqlite").exists());
        let b = bind(&ws, &m, "claw");
        let result = receive(
            &ws,
            b["token"].as_str().unwrap(),
            "submit",
            &json!({"requestId":"again","text":"外部原话"}),
        )
        .unwrap();
        let id = result["receiptId"].as_str().unwrap();
        let staged = json!({"instruction":"未写入的交办","matterRevision":m["revision"]});
        db(&ws)
            .unwrap()
            .execute(
                "UPDATE messages SET staged=?1 WHERE receipt=?2",
                params![staged.to_string(), id],
            )
            .unwrap();
        assert_eq!(pending_count(&ws).unwrap(), 1);
        assert!(assigned(&ws, &format!("channel-{id}")).unwrap().is_null());
        let recovered=manage(&ws,"channel.decide",&json!({"receiptId":id,"revision":1,"decision":"queue","confirm":true,"matterRevision":m["revision"],"instruction":"复核过的指令"})).unwrap();
        assert_eq!(recovered["instruction"], "复核过的指令");
        assert_eq!(pending_count(&ws).unwrap(), 0);
    }
    #[test]
    fn stale_revision_and_closed_matter_rejected_but_inbox_stays_readable() {
        let (_dir, ws, m) = setup();
        let b = bind(&ws, &m, "claw");
        let token = b["token"].as_str().unwrap();
        let r = receive(
            &ws,
            token,
            "submit",
            &json!({"requestId":"stale","text":"虚构"}),
        )
        .unwrap();
        let changed = ledger(&ws.root, "branch.update", &json!({"id":m["id"],"branchId":m["branches"][0]["id"],"revision":m["revision"],"requestId":"advance","actor":"我","next":"已签入"})).unwrap();
        let mut decide = json!({"receiptId":r["receiptId"],"revision":1,"decision":"queue","confirm":true,"matterRevision":m["revision"],"instruction":"核对"});
        assert!(manage(&ws, "channel.decide", &decide).is_err());
        let after = receive(
            &ws,
            token,
            "submit",
            &json!({"requestId":"after","text":"新来件"}),
        )
        .unwrap();
        decide["matterRevision"] = changed["revision"].clone();
        assert_eq!(
            manage(&ws, "channel.decide", &decide).unwrap()["state"],
            "queued"
        );
        ledger(&ws.root, "matter.update", &json!({"id":m["id"],"revision":changed["revision"],"requestId":"archive","actor":"我","status":"archived"})).unwrap();
        let p = json!({"receiptId":after["receiptId"],"revision":1,"decision":"queue","confirm":true,"matterRevision":changed["revision"],"instruction":"核对"});
        assert!(manage(&ws, "channel.decide", &p).is_err());
        assert_eq!(
            manage(&ws, "channel.list", &json!({})).unwrap()["messages"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert!(!manage(&ws, "channel.list", &json!({}))
            .unwrap()
            .to_string()
            .contains(token));
    }
}
