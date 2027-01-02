//! One local approval per explicit send. The database holds only a ticket,
//! references and a digest of the preview. We never retry a send automatically.
use super::*;
use crate::{agents, ollama};

fn preview(v: &Profile, input: &Value) -> Reply {
    let prompt = field(input, "prompt")?;
    let (destination, stdin, body) = if v.harness() {
        (
            v.path.clone(),
            json!(harness::describe(&v.harness_id, ollama::SYSTEM, prompt)),
            Value::Null,
        )
    } else {
        let (route, payload) = wire::encode(&v.protocol, &v.model, ollama::SYSTEM, prompt)
            .map_err(|_| "请核对模型和协议。")?;
        (format!("{}/{route}", v.base_url), Value::Null, payload)
    };
    Ok(
        json!({"name":v.name, "destination":destination, "kind":v.kind, "protocol":v.protocol, "model":v.model,
        "system":ollama::SYSTEM, "prompt":prompt, "stdin":stdin, "body":body,
        "sources":input["sources"],"matterRevision":input["matterRevision"],"sourceStamp":input["sourceStamp"]}),
    )
}

pub(super) fn execute(ws: &Workspace, op: &str, p: &Value, guard: Connection) -> Reply {
    let root = &ws.root;
    let c = db(root)?;
    let now = chrono::Utc::now().timestamp();
    if op == "connection.dismiss" {
        let id = field(p, "approvalId")?;
        let n = c
            .execute(
                "UPDATE approvals SET state='dismissed' WHERE id=?1 AND state='pending'",
                [id],
            )
            .map_err(error)?;
        return Ok(json!({"dismissed":n==1}));
    }
    let original = current(&c, p, true)?;
    let mut v = original.clone();
    let output =
        harness::OutputProtocol::requested(p, v.harness().then_some(v.harness_id.as_str()))?;
    if let Some(value) = p.get("modelOverride") {
        let model = value.as_str().ok_or("请核对型号格式。")?;
        if v.harness() || (model != v.model && !v.models.iter().any(|m| m == model)) {
            return Err("请从当前服务已读取的型号中选择。".into());
        }
        check_model(model, &v.protocol)?;
        v.model = model.into();
    }
    v.check_ready(root)?;
    let input = agents::model_input(root, p)?;
    let task = field(p, "taskId")?;
    let key = digest(json!([field(p, "id")?, task, p["revision"]]).to_string());
    let mut shown = preview(&v, &input)?;
    // Only an explicitly selected protocol changes the preview and approval
    // digest. Old text-mode tickets remain valid; an omitted or changed protocol
    // cannot consume a JSONL ticket (or vice versa).
    if let Some(protocol) = output.explicit() {
        shown["outputProtocol"] = json!(protocol);
    }
    // Preserve existing tickets when no override was supplied. Explicit overrides
    // are part of the approval even when they equal the configured default.
    let stamp = if let Some(model) = p.get("modelOverride") {
        digest(
            json!([
                v.id,
                v.revision,
                v.fingerprint,
                v.slot(root),
                key,
                shown,
                model
            ])
            .to_string(),
        )
    } else {
        digest(json!([v.id, v.revision, v.fingerprint, v.slot(root), key, shown]).to_string())
    };
    if op == "connection.preview" {
        // Keep a small history of sent ticket IDs to avoid replay. A preview
        // contains no network operation and is replaceable before approval.
        let tx = c.unchecked_transaction().map_err(error)?;
        tx.execute("DELETE FROM approvals WHERE created < ?1 AND state IN ('dismissed','complete','pending')", [now - 86400])
            .map_err(error)?;
        // An interrupted request may have reached its destination. Do not
        // silently permit a new send, even after a restart or profile change.
        tx.execute("UPDATE approvals SET state='uncertain' WHERE task=?1 AND state='sending' AND created<=?2",params![key,now-180]).map_err(error)?;
        let pending:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM approvals WHERE task=?1 AND state='sending' AND created>?2)",params![key,now-180],|r|r.get(0)).map_err(error)?;
        if pending {
            return Err("这一版任务正在等待答复，请核对任务状态，不要重复发送。".into());
        }
        let uncertain:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM approvals WHERE task=?1 AND state IN ('sending','uncertain'))",[&key],|r|r.get(0)).map_err(error)?;
        let ticket = unique();
        tx.execute(
            "DELETE FROM approvals WHERE task=?1 AND state='pending'",
            [&key],
        )
        .map_err(error)?;
        tx.execute("INSERT INTO approvals(id,task,profile,stamp,state,created) VALUES (?1,?2,?3,?4,'pending',?5)",params![ticket,key,v.id,stamp,now]).map_err(error)?;
        tx.commit().map_err(error)?;
        shown["approvalId"] = json!(ticket);
        shown["expiresAt"] = json!(now + 600);
        shown["uncertain"] = json!(uncertain);
        return Ok(shown);
    }
    confirm(p)?;
    let ticket = field(p, "approvalId")?;
    let uncertain: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM approvals WHERE task=?1 AND state='uncertain')",
            [&key],
            |r| r.get(0),
        )
        .map_err(error)?;
    if uncertain && p["acknowledgeUncertain"] != true {
        return Err("上次请求结果不明，请先核对服务记录，再明确确认需要重新发送。".into());
    }
    if p["sourceStamp"] != input["sourceStamp"] {
        return Err("来源已变化，请重新预览。".into());
    }
    let n = c
        .execute(
            "UPDATE approvals SET state='sending',created=?5
       WHERE id=?1 AND task=?2 AND profile=?3 AND stamp=?4 AND state='pending'
       AND created BETWEEN ?6 AND ?5
       AND NOT EXISTS(SELECT 1 FROM approvals WHERE task=?2 AND state='sending' AND created>?7)",
            params![ticket, key, v.id, stamp, now, now - 600, now - 180],
        )
        .map_err(error)?;
    if n != 1 {
        return Err("本次预览已用过、已撤销、超时或内容已变化，请先检查任务。".into());
    }
    drop(c);
    drop(guard);
    let answer = v.ask(root, ollama::SYSTEM, field(&input, "prompt")?, output);
    let _settle = ws.gate()?;
    let c = db(root)?;
    let result = (|| {
        let (text, reported) = answer?;
        if original != current(&c, p, true)? {
            return Err(CHANGED.into());
        }
        let live:bool=c.query_row("SELECT EXISTS (SELECT 1 FROM approvals WHERE id=?1 AND state='sending' AND stamp=?2)",params![ticket,stamp],|r|r.get(0)).map_err(error)?;
        if !live {
            return Err(CHANGED.into());
        }
        let engine = if v.harness() {
            "本机助理"
        } else {
            "外接模型"
        };
        let model = if v.model.is_empty() {
            "默认模型"
        } else {
            &v.model
        };
        let mut metadata = json!({"id":v.id,"revision":v.revision,"kind":v.kind,"name":v.name,
                "protocol":v.protocol,"model":v.model,"reportedModel":reported,
                "host": reqwest::Url::parse(&v.base_url).ok().and_then(|u|u.host_str().map(str::to_owned)),
                "harnessId":v.harness_id});
        if let Some(protocol) = output.explicit() {
            metadata["outputProtocol"] = json!(protocol);
        }
        agents::connected_finish(
            root,
            p,
            &input,
            &text,
            &format!("{engine} · {} / {model}", v.name),
            metadata,
        )
    })();
    let state = if result.is_ok() {
        "complete"
    } else {
        "uncertain"
    };
    c.execute(
        "UPDATE approvals SET state=?1 WHERE id=?2",
        params![state, ticket],
    )
    .map_err(|_| "无法确认接收状态，请先检查任务列表。")?;
    if result.is_ok() {
        let _ = c.execute(
            "DELETE FROM approvals WHERE task=?1 AND state='uncertain'",
            [key],
        );
    }
    result
}
