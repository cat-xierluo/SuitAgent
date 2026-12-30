//! Read an owner's historical evidence. A task status, an output and a
//! directory entry are not by themselves a verified adoption or filing.
use super::*;

const PAGE_SIZE: usize = 50;

fn version_state(root: &Path, m: &Value, sources: &Value) -> &'static str {
    match sources.as_array() {
        Some(rows) if rows.is_empty() => "none",
        Some(rows) if rows.iter().all(|r| valid_ref(root, m, r).is_ok()) => "matches_version",
        _ => "needs_review",
    }
}

fn persisted_receipt(root: &Path, request: &str) -> Result<Option<Value>, String> {
    match ledger(root, "receipt.get", &json!({"requestId":request})) {
        Ok(value) => Ok(Some(value)),
        Err(e) if e == "回执不存在" => Ok(None),
        Err(e) => Err(e),
    }
}

// Compare the exact request, task/branch, original result and current ledger
// record; neither a matching filename nor a task's claimed recordId is enough.
fn matching_record<'a>(
    m: &Value,
    t: &Value,
    receipt: &'a Value,
    request: &str,
    record_id: &Value,
    note: &str,
) -> Option<&'a Value> {
    if receipt["id"] != t["id"]
        || receipt["requestId"] != request
        || receipt["op"] != "work.record"
        || receipt["result"]["id"] != t["id"]
        || receipt["revision"] != receipt["result"]["revision"]
        || !record_id.is_string()
    {
        return None;
    }
    let mut candidates = receipt["result"]["records"]
        .as_array()?
        .iter()
        .filter(|r| r["requestId"] == request);
    let record = candidates.next()?;
    if candidates.next().is_some()
        || record["id"] != *record_id
        || record["branchId"] != t["branchId"]
        || record["note"] != note
        || record["actor"] != "我"
        || record["minutes"] != 0
    {
        return None;
    }
    let mut current = m["records"]
        .as_array()?
        .iter()
        .filter(|r| r["requestId"] == request);
    if current.next() != Some(record) || current.next().is_some() {
        return None;
    }
    Some(record)
}

pub(super) fn adoption(c: &Connection, root: &Path, m: &Value, t: &Value) -> Reply {
    let request = format!("agent-accept-{}", field(t, "taskId")?);
    let receipt = match persisted_receipt(root, &request) {
        Ok(Some(r)) => r,
        Ok(None) => {
            return Ok(
                json!({"status": if t["status"] == "accepted" || !t["recordId"].is_null()
                { "needs_review" } else { "unrecorded" }}),
            )
        }
        Err(_) => return Ok(json!({"status":"needs_review"})),
    };
    // A ledger write can finish before the task update. Reading this endpoint
    // must not restore or silently adopt that interrupted task.
    if t["status"] != "accepted" || !t["sources"].is_array() {
        return Ok(json!({"status":"needs_review"}));
    }
    if matching_record(m, t, &receipt, &request, &t["recordId"], &receipt_text(t)).is_none() {
        return Ok(json!({"status":"needs_review"}));
    }
    let accepted_revision = if t["correctionReceipt"].is_null() {
        &t["revision"]
    } else {
        &t["correctionReceipt"]["revision"]
    };
    let Some(run_revision) = accepted_revision.as_u64().and_then(|r| r.checked_sub(1)) else {
        return Ok(json!({"status":"needs_review"}));
    };
    // A historic ledger record can survive without an outcomes row in an
    // older task store. Do not claim a run revision we cannot read back.
    let outcome = c
        .query_row(
            "SELECT data FROM outcomes WHERE task_id=?1 AND revision=?2",
            params![field(t, "taskId")?, run_revision],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(error)?
        .map(parse)
        .transpose()?;
    let run_status = match outcome {
        Some(run)
            if run["taskId"] == t["taskId"]
                && run["id"] == t["id"]
                && run["branchId"] == t["branchId"]
                && run["revision"] == run_revision
                && run["status"] == "review"
                && run["sources"].is_array()
                && receipt_text(&run) == receipt_text(t) =>
        {
            "recorded"
        }
        Some(_) => "needs_review",
        None => "unrecorded",
    };
    Ok(json!({
        "status":"recorded",
        "recordId":t["recordId"],
        "requestId":request,
        "taskRevision":accepted_revision,
        "runRevision":if run_status == "recorded" {Some(run_revision)} else {None},
        "runStatus":run_status,
        "matterRevision":receipt["revision"],
        "sourceStatus":version_state(root,m,&t["sources"])
    }))
}

fn correction(c: &Connection, root: &Path, m: &Value, t: &Value, adoption: &Value) -> Reply {
    let request = format!("agent-correction-{}", field(t, "taskId")?);
    let saved = &t["correctionReceipt"];
    if t["correction"].is_null() && saved.is_null() {
        return Ok(json!({"status":"not_applicable"}));
    }
    let receipt = match persisted_receipt(root, &request) {
        Ok(Some(r)) => r,
        Ok(None) => {
            return Ok(json!({"status":if saved.is_null() {"unrecorded"} else {"needs_review"}}))
        }
        Err(_) => return Ok(json!({"status":"needs_review"})),
    };
    if adoption["status"] != "recorded"
        || !saved.is_object()
        || saved["revision"].as_u64().and_then(|r| r.checked_add(1)) != t["revision"].as_u64()
    {
        return Ok(json!({"status":"needs_review"}));
    }
    // recovery is read-only: reconstruct the historical stamp using the
    // retained confirmation-time checks, never the current manuscript.
    let mut historical = t.clone();
    historical["revision"] = saved["revision"].clone();
    let Ok(reconstructed) =
        super::correction::recovery(c, &historical, &request, &receipt["result"])
    else {
        return Ok(json!({"status":"needs_review"}));
    };
    if reconstructed != *saved {
        return Ok(json!({"status":"needs_review"}));
    }
    let Ok(note) = super::correction::note(saved) else {
        return Ok(json!({"status":"needs_review"}));
    };
    if matching_record(m, t, &receipt, &request, &saved["recordId"], &note).is_none() {
        return Ok(json!({"status":"needs_review"}));
    }
    let check: Value = parse(
        c.query_row(
            "SELECT data FROM correction_checks WHERE task_id=?1",
            [field(t, "taskId")?],
            |r| r.get(0),
        )
        .map_err(error)?,
    )?;
    let after = &saved["after"];
    let same_file =
        suitagent_editor::correction_context(m, field(after, "path")?, field(after, "version")?)
            .is_ok_and(|context| {
                context["identity"] == check["identity"] && check["identity"].is_string()
            });
    let source_status = version_state(root, m, &saved["sources"]);
    Ok(json!({
        "status":if same_file && source_status == "matches_version" {"recorded"} else {"needs_review"},
        "recordStatus":"recorded",
        "recordId":saved["recordId"],
        "requestId":request,
        "taskRevision":saved["revision"],
        "matterRevision":receipt["revision"],
        "decisionRecordId":saved["decision"],
        "before":{"path": saved["before"]["path"], "version": saved["before"]["version"]},
        "after":{"path": after["path"], "version": after["version"]},
        "fileStatus":if same_file {"matches_identity_and_version"} else {"needs_review"},
        "sourceStatus":source_status,
        "confirmedAgainstPriorSource":saved["needsSourceConfirmation"]
    }))
}

fn run_metadata(run: &Value) -> Value {
    let connection = &run["connection"];
    let mut references = Vec::new();
    if let Some(items) = run["sources"].as_array() {
        for item in items {
            references
                .push(json!({"path":item["path"],"version":item["version"],"page":item["page"]}));
        }
    }
    // The recorded transport metadata identifies a run, not proof of delivery
    // of a filing, a communication, or any other external business action.
    let receipt = if connection.is_object() {
        json!({
            "status":"metadata_only",
            "connectionId":connection["id"],
            "connectionRevision":connection["revision"],
            "kind":connection["kind"],
            "protocol":connection["protocol"],
            "model":connection["model"],
            "reportedModel":connection["reportedModel"],
            "harnessId":connection["harnessId"]
        })
    } else if run["engine"] == "local" {
        json!({"status":"not_applicable"})
    } else {
        json!({"status":"unverified"})
    };
    json!({
        "revision":run["revision"],
        "matterRevision":run["matterRevision"],
        "completedAt":run["updatedAt"],
        "engine":run["engine"],
        "sources":references,
        "externalReceipt":receipt
    })
}

pub(super) fn read(root: &Path, p: &Value) -> Reply {
    if p.as_object().is_none_or(|o| {
        o.keys()
            .any(|k| !matches!(k.as_str(), "id" | "taskId" | "beforeRevision"))
    }) {
        return Err("仅接受案件、任务与历史分页修订号".into());
    }
    let cursor = p
        .get("beforeRevision")
        .map(|v| v.as_i64().filter(|n| *n > 0).ok_or("无效的历史分页修订号"))
        .transpose()?;
    let id = field(p, "id")?;
    let task_id = field(p, "taskId")?;
    let c = existing(root)?.ok_or("任务不存在")?;
    let t = task(&c, id, task_id)?;
    let m = ledger(root, "matter.files", &json!({"id":id}))?;
    if m["id"] != id || m["writable"] != true || !m["error"].is_null() {
        return Err("案卷不可用，请先核对原案").map_err(str::to_owned);
    }
    let adopted = adoption(&c, root, &m, &t)?;
    let corrected = correction(&c, root, &m, &t, &adopted)?;
    let mut st = c.prepare("SELECT data FROM outcomes WHERE task_id=?1 AND (?2 IS NULL OR revision<?2) ORDER BY revision DESC LIMIT ?3").map_err(error)?;
    let mut runs = st
        .query_map(params![task_id, cursor, PAGE_SIZE as i64 + 1], |r| {
            r.get::<_, String>(0)
        })
        .map_err(error)?
        .map(|v| parse(v.map_err(error)?).map(|v| run_metadata(&v)))
        .collect::<Result<Vec<_>, _>>()?;
    let next = if runs.len() > PAGE_SIZE {
        runs.truncate(PAGE_SIZE);
        runs.last()
            .map(|r| r["revision"].clone())
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    Ok(json!({
        "id":id,
        "taskId":task_id,
        "taskRevision":t["revision"],
        "matterRevision":m["revision"],
        "taskStatus":t["status"],
        "adoption":adopted,
        "correction":corrected,
        "exports":super::exports::read(&c,&m,&t,&adopted)?,
        "runs":{"items":runs,"nextBeforeRevision":next}
    }))
}
