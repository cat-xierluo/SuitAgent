//! Revocable single-purpose capabilities. These are deliberately separate
//! from read/record grants: old clients must reject them, never widen access.
use super::{
    checked, digest, error, execute, field, rpc, store, strict, Reply, Snapshot, Workspace,
};
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use uuid::Uuid;

const PREFIX: &str = "sa-intake-";
const CHECK: &str = "suitagent_intake_status";
const PREPARE: &str = "suitagent_prepare_intake";

fn db(ws: &Workspace) -> Result<Connection, String> {
    let c = store(ws, "intake-handoff.sqlite", "leases")?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS leases(id TEXT PRIMARY KEY,token_hash TEXT UNIQUE NOT NULL,matter TEXT NOT NULL,label TEXT NOT NULL,expires INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,selection TEXT NOT NULL)").map_err(error)?;
    Ok(c)
}
fn request(id: &str) -> String {
    format!("assistant-intake-{id}")
}

pub(crate) fn manage(ws: &Workspace, op: &str, p: &Value) -> Reply {
    if !ws.demo {
        return Err("收案交接仅开放虚构工作区".into());
    }
    let matter = field(p, "id")?;
    let c = db(ws)?;
    match op {
        "handoff.create" => {
            strict(
                p,
                &[
                    "id",
                    "revision",
                    "branchId",
                    "attachments",
                    "label",
                    "hours",
                    "service",
                    "bindingRevision",
                ],
            )?;
            let label = checked(p, "label", 50)?;
            let hours = p["hours"]
                .as_i64()
                .filter(|n| (1..=24).contains(n))
                .ok_or("请选择 1 至 24 个整小时")?;
            let snapshot = check_selection(ws, p)?;
            if !matches_binding(p, &snapshot) {
                return Err("接入设置已变化，请刷新后重新核对目标".into());
            }
            let expires = Utc::now() + Duration::hours(hours);
            let token = format!(
                "{PREFIX}{}{}",
                Uuid::new_v4().simple(),
                Uuid::new_v4().simple()
            );
            let id = Uuid::new_v4().to_string();
            let selection = json!({"id":matter,"branchId":snapshot.branch_id,"revision":snapshot.revision,"service":snapshot.service,"bindingRevision":snapshot.binding_revision.unwrap_or(0),"attachments":snapshot.attachments});
            c.execute("INSERT INTO leases(id,token_hash,matter,label,expires,selection) VALUES(?1,?2,?3,?4,?5,?6)",
                params![id,digest(&token)?,matter,label,expires.timestamp(),selection.to_string()]).map_err(error)?;
            Ok(
                json!({"grantId":id,"token":token,"expires":expires.to_rfc3339(),"service":snapshot.service}),
            )
        }
        "handoff.list" => {
            strict(p, &["id"])?;
            super::ledger(&ws.root, "matter.get", &json!({"id":matter}))?;
            let mut q=c.prepare("SELECT id,label,expires,selection FROM leases WHERE matter=?1 AND revoked=0 AND expires>?2 ORDER BY rowid DESC").map_err(error)?;
            let mut rows = q
                .query(params![matter, Utc::now().timestamp()])
                .map_err(error)?;
            let mut values = vec![];
            while let Some(row) = rows.next().map_err(error)? {
                let id: String = row.get(0).map_err(error)?;
                let label: String = row.get(1).map_err(error)?;
                let expires: i64 = row.get(2).map_err(error)?;
                let selection: Value =
                    serde_json::from_str(&row.get::<_, String>(3).map_err(error)?)
                        .map_err(error)?;
                if selection["id"] != matter {
                    return Err("原案不匹配".into());
                }
                values.push(json!({"grantId":id,"requestId":request(&id),"label":label,"branchId":selection["branchId"],"revision":selection["revision"],"service":selection["service"],"bindingRevision":selection["bindingRevision"],"count":selection["attachments"].as_array().map(Vec::len),"expires":DateTime::from_timestamp(expires,0).ok_or("交接期限异常")?.to_rfc3339()}));
            }
            Ok(json!(values))
        }
        "handoff.revoke" => {
            strict(p, &["id", "grantId"])?;
            let id = field(p, "grantId")?;
            if c.execute(
                "UPDATE leases SET revoked=1 WHERE id=?1 AND matter=?2",
                params![id, matter],
            )
            .map_err(error)?
                != 1
            {
                return Err("本案无此交接授权".into());
            }
            Ok(json!({"grantId":id,"revoked":true}))
        }
        _ => Err("未知交接操作".into()),
    }
}

fn matches_binding(p: &Value, snapshot: &Snapshot) -> bool {
    p["service"] == snapshot.service
        && p["bindingRevision"].as_i64() == Some(snapshot.binding_revision.unwrap_or(0))
}

fn check_selection(ws: &Workspace, p: &Value) -> Result<Snapshot, String> {
    // Use the same matter, live attachment and branch checks as the lawyer.
    // Placeholders only satisfy the value validator; never persisted.
    Snapshot::new(
        ws,
        &json!({"id":p["id"],"revision":p["revision"],"branchId":p["branchId"],"attachments":p["attachments"],"fee":"待准备","scope":"待准备","counterparty":"待准备"}),
    )
}
fn granted(c: &Connection, hash: &str) -> Result<(String, Value), String> {
    let (id,matter,text):(String,String,String)=c.query_row("SELECT id,matter,selection FROM leases WHERE token_hash=?1 AND expires>?2 AND revoked=0",params![hash,Utc::now().timestamp()],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional().map_err(error)?.ok_or("交接凭证已失效")?;
    let selection: Value = serde_json::from_str(&text).map_err(error)?;
    if selection["id"] != matter {
        return Err("交接不匹配".into());
    }
    Ok((id, selection))
}
fn call(ws: &Workspace, hash: &str, name: &str, args: &Value) -> Reply {
    // One gate per call: an idle MCP connection cannot pin a grant or block
    // the owner's revocation, even if the client never disconnects.
    let _gate = ws.gate()?;
    let c = db(ws)?;
    let (id, p) = granted(&c, hash)?;
    let req = request(&id);
    let summary = |ticket: &Value| json!({"filingId":ticket["filingId"],"status":ticket["status"]});
    if name == CHECK {
        strict(args, &[])?;
        let rows = execute(
            ws,
            "filing.list",
            &json!({"id":p["id"],"branchId":p["branchId"]}),
        )?;
        let ticket = rows
            .as_array()
            .and_then(|rows| rows.iter().find(|v| v["requestId"] == req))
            .map(summary);
        let valid = check_selection(ws, &p).is_ok_and(|v| matches_binding(&p, &v));
        granted(&c, hash)?;
        return Ok(
            json!({"ticket":ticket,"current":valid,"attachmentCount":p["attachments"].as_array().map(Vec::len),"revision":p["revision"],"service":p["service"]}),
        );
    }
    strict(args, &["counterparty", "scope", "fee"])?;
    if name != PREPARE || !matches_binding(&p, &check_selection(ws, &p)?) {
        return Err("交接目标或版本已失效".into());
    }
    let params = json!({"id":p["id"],"branchId":p["branchId"],"revision":p["revision"],"attachments":p["attachments"],"requestId":req,
        "counterparty":args["counterparty"],"scope":args["scope"],"fee":args["fee"]});
    granted(&c, hash)?;
    let ticket = super::prepare_delegated(ws, &params, &c, hash)?;
    Ok(summary(&ticket))
}
pub(super) fn recheck(c: &Connection, token_hash: &str) -> Result<(), String> {
    granted(c, token_hash).map(|_| ())
}
pub fn serve_assistant() -> Result<(), String> {
    let credential = std::env::var("SUITAGENT_GRANT")
        .ok()
        .map(zeroize::Zeroizing::new);
    if let Some(value) = credential.as_ref().filter(|v| v.starts_with("sa-channel-")) {
        return crate::channel_mcp::serve(value.clone());
    }
    let token = credential
        .filter(|v| {
            v.strip_prefix(PREFIX)
                .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        })
        .ok_or("请使用演示区的专用交接凭证")?;
    let hash = digest(&*token)?;
    let ws = Workspace::from_env(true, None)?;
    {
        let _gate = ws.gate()?;
        granted(&db(&ws)?, &hash)?;
    }
    let tools = vec![
        json!({"name":CHECK,"description":"仅查看本人已选择的模拟收案是否仍可准备，以及本授权准备的原单状态","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}),
        json!({"name":PREPARE,"description":"仅草拟一次模拟收案核对单，须由律师核对确认。禁止传入案卷或附件路径。","inputSchema":{
            "type":"object","additionalProperties":false,"required":["counterparty","scope","fee"],
            "properties":{"counterparty":{"type":"string","minLength":1,"maxLength":120},"scope":{"type":"string","minLength":1,"maxLength":400},"fee":{"type":"string","minLength":1,"maxLength":100}}
        }}),
    ];
    rpc::serve("suitagent-intake-assistant", tools, |name, args| {
        call(&ws, &hash, name, args)
    })
}
