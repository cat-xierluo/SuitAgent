//! Read-only evidence inspection for a single explicitly identified event request.
//! Never opens the ordinary recovery path; the caller must hold the workspace gate.
use super::*;

fn state(status: &str, reason: &str) -> Value {
    json!({"state":status,"reason":reason})
}

// A finalized event write has both a prior snapshot and the actual bytes
// saved in history_content. A missing or inconsistent historical snapshot
// cannot establish the before/after event-set comparison.
fn prior_snapshot(
    c: &Connection,
    id: &str,
    rev: u64,
    current: &Matter,
    current_hash: &str,
) -> R<Option<Matter>> {
    if current.revision == rev {
        if file_hash(&Path::new(&current.path).join(FILE))?.as_deref() == Some(current_hash) {
            let bytes = fs::read(Path::new(&current.path).join(FILE)).map_err(err)?;
            let actual = document(&bytes)?.matter;
            if hash(&bytes) == current_hash && serial(&actual)? == serial(current)? {
                return Ok(Some(actual));
            }
            return Ok(None);
        }
    }
    let history = c.query_row(
        "SELECT h.snapshot,h.hash,b.content,b.hash FROM history h JOIN history_content b USING(matter_id,revision) WHERE h.matter_id=?1 AND h.revision=?2",
        params![id,rev], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,Vec<u8>>(2)?,r.get::<_,String>(3)?)),
    ).optional().map_err(err)?;
    let Some((snapshot, expected, bytes, content_hash)) = history else {
        return Ok(None);
    };
    if expected.is_empty() || expected != content_hash || hash(&bytes) != expected {
        return Ok(None);
    }
    let old = parse_matter(&snapshot)?;
    let original = document(&bytes)?.matter;
    if old.id != id
        || old.revision != rev
        || original.id != id
        || original.revision != rev
        || serial(&old)? != serial(&original)?
    {
        return Ok(None);
    }
    Ok(Some(old))
}

fn checked_result(
    old: &Matter,
    result: &Matter,
    op: &str,
    p: &Value,
) -> R<Option<(Option<Hearing>, Option<Hearing>)>> {
    validate_matter(old)?;
    validate_matter(result)?;
    let Some(next) = old.revision.checked_add(1) else {
        return Ok(None);
    };
    if result.revision != next || result.id != old.id || result.path != old.path {
        return Ok(None);
    }
    let event = &p["event"];
    let old_target = event["id"]
        .as_str()
        .and_then(|id| old.events.iter().find(|e| e.id == id))
        .cloned();
    let mut expected = old.clone();
    // The existing validator determines the precise event transformation.
    // A newly registered event receives its generated ID from the saved receipt,
    // never from the caller or a guessed title/time.
    if set_event(&mut expected, p, op == "matter.event.delete").is_err() {
        return Ok(None);
    }
    if old_target.is_none() && op == "matter.event.save" {
        let Some(created) = result.events.last() else {
            return Ok(None);
        };
        if old.events.iter().any(|e| e.id == created.id) {
            return Ok(None);
        }
        let Some(last) = expected.events.last_mut() else {
            return Ok(None);
        };
        last.id = created.id.clone();
    }
    expected.revision = next;
    expected.updated_at = result.updated_at.clone();
    expected.writable = true;
    expected.error = None;
    if serial(&expected)? != serial(result)? {
        return Ok(None);
    }
    let after = if op == "matter.event.delete" {
        None
    } else if let Some(before) = &old_target {
        result.events.iter().find(|e| e.id == before.id).cloned()
    } else {
        result.events.last().cloned()
    };
    Ok(Some((old_target, after)))
}

/// Inspect an exact historical event write intent. Different-case request IDs
/// are indistinguishable from absent ones. This is evidence, not adoption.
pub fn inspect_event_receipt(root: &Path, op: &str, p: &Value) -> R<Value> {
    if !matches!(op, "matter.event.save" | "matter.event.delete") || p["actor"] != "我" {
        return Err("只可核对本人明确的正式日程请求".into());
    }
    let id = required(p, "id")?;
    let request = required(p, "requestId")?;
    let old_rev = revision(p)?;
    let expected_intent = serial(&json!({"op":op,"params":p}))?;
    let c = open_inspection(root)?;
    let tx = c.unchecked_transaction().map_err(err)?;
    let (current, current_hash) = lookup(&tx, id)?;
    rebind::require_files(&tx, &current, &current_hash)?;
    let bound: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM directory_identity WHERE matter_id=?1) OR EXISTS(SELECT 1 FROM directory_stable_identity WHERE matter_id=?1)",
        [id], |r|r.get(0)
    ).map_err(err)?;
    if !bound {
        return Ok(state("unknown", "directory-identity-unverified"));
    }
    let receipt = tx
        .query_row(
            "SELECT intent,op,revision,result FROM receipts WHERE request_id=?1 AND matter_id=?2",
            params![request, id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, u64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()
        .map_err(err)?;
    let pending = tx.query_row(
        "SELECT intent,op,revision,old_hash,new_hash,path FROM pending WHERE request_id=?1 AND matter_id=?2",
        params![request,id], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,u64>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?)),
    ).optional().map_err(err)?;
    let Some(next) = old_rev.checked_add(1) else {
        return Ok(state("conflict", "revision-overflow"));
    };
    if let Some((intent, pending_op, rev, old_hash, new_hash, path)) = pending {
        if receipt.is_some()
            || intent != expected_intent
            || pending_op != op
            || rev != next
            || path != current.path
        {
            return Ok(state("conflict", "intent-mismatch"));
        }
        let conflict: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pending_conflicts WHERE request_id=?1)",
                [request],
                |r| r.get(0),
            )
            .map_err(err)?;
        if conflict {
            return Ok(state("conflict", "pending-conflict"));
        }
        let actual = file_hash(&Path::new(&current.path).join(FILE))?;
        let observed = if actual.as_deref() == Some(old_hash.as_str()) {
            "old"
        } else if actual.as_deref() == Some(new_hash.as_str()) {
            "new"
        } else {
            "unknown"
        };
        // Even exact pending bytes are not a finalized receipt; never recover.
        return Ok(
            json!({"state":"pending","reason":"ledger-pending","observedFileState":observed}),
        );
    }
    let Some((intent, stored_op, rev, saved)) = receipt else {
        return Ok(state("absent", "no-matching-request"));
    };
    if intent != expected_intent || stored_op != op || rev != next {
        return Ok(state("conflict", "intent-mismatch"));
    }
    // Current directory and ledger still need to be verifiable before using
    // the historical result or giving the reader a case path.
    let current_pending: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pending WHERE matter_id=?1)",
            [id],
            |r| r.get(0),
        )
        .map_err(err)?;
    if current_pending
        || current.status == "archived"
        || !view(current.clone(), &current_hash).writable
    {
        return Ok(state("unknown", "current-ledger-unverified"));
    }
    let rebound: bool=tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM receipts WHERE matter_id=?1 AND op IN ('matter.rebind','matter.adopt') AND revision>?2)",
        params![id,old_rev],|r|r.get(0)
    ).map_err(err)?;
    if rebound {
        return Ok(state("unknown", "case-binding-changed"));
    }
    let Some(old) = prior_snapshot(&tx, id, old_rev, &current, &current_hash)? else {
        return Ok(state("unknown", "prior-ledger-unverified"));
    };
    let result = parse_matter(&saved)?;
    if current.revision < next {
        return Ok(state("unknown", "receipt-revision-not-current"));
    }
    let Some(written) = prior_snapshot(&tx, id, next, &current, &current_hash)? else {
        return Ok(state("unknown", "result-ledger-unverified"));
    };
    if serial(&written)? != serial(&result)? {
        return Ok(state("conflict", "receipt-result-bytes-mismatch"));
    }
    // Check the saved result against the exact original bytes, not merely
    // a request ID and a coincidentally equal event title/date.
    if old.path != current.path {
        return Ok(state("unknown", "case-path-changed"));
    }
    let Some((before, after)) = checked_result(&old, &result, op, p)? else {
        return Ok(state("conflict", "result-mismatch"));
    };
    Ok(
        json!({"state":"receipt-confirmed","reason":"exact-intent-and-result",
        "current":current,"prior":old,"receiptRevision":result.revision,
        "before":before,"after":after,"comparedEventCounts":[old.events.len(),result.events.len()]}),
    )
}
