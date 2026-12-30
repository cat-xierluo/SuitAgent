//! Register a human edit without ever writing to the DOCX. A decision about
//! the suggestion and a verifiable change to the manuscript are separate.
use super::*;

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

// Bind the part *outside* a single selection at assignment. No other text
// from the draft is copied to the task or sent to a model.
pub(super) fn anchor(text: &str, quote: &str) -> Reply {
    let (left, right) = text.split_once(quote).ok_or("原稿选段不存在")?;
    Ok(
        json!({"before":left.len(),"after":right.len(),"left":hash(left.as_bytes()),"right":hash(right.as_bytes())}),
    )
}

fn read_change(root: &Path, m: &Value, t: &Value) -> Result<(Value, Value), String> {
    let selection = &t["correction"];
    let proof = &t["selectionProof"];
    let length = |key: &str| {
        proof[key]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .ok_or("缺少原稿定位，请重新交办")
    };
    let first = length("before")?;
    let last = length("after")?;
    let path = field(selection, "path")?;
    let file = suitagent_reader::execute(root, m, "file.read", &json!({"id":m["id"],"path":path}))?;
    let version = field(&file, "version")?;
    if version == selection["version"] {
        return Err("原卷工作稿仍是交办版本。请先修改所选文字并保存到同一路径。".into());
    }
    let context = suitagent_editor::correction_context(m, path, version)?;
    if context["parts"] != proof["context"]["parts"] {
        return Err(
            "页眉、页脚或正文外的文书部件有变化。请核对是否仍是同一份工作稿，重新选段交办。".into(),
        );
    }
    let text = file["text"].as_str().ok_or("无法提取已保存工作稿正文")?;
    let outside = "选段外的正文也有变化，无法确认本次改稿。请回稿核对并重新选段。";
    let stop = text.len().checked_sub(last).ok_or(outside)?;
    let quote = text.get(first..stop).ok_or(outside)?;
    if proof["left"] != hash(&text.as_bytes()[..first])
        || proof["right"] != hash(&text.as_bytes()[stop..])
    {
        return Err(outside.into());
    }
    if quote == selection["quote"] {
        return Err("正文未改变，不能仅凭文件版本登记更正".into());
    }
    if quote.trim().is_empty()
        || quote.trim() != quote
        || quote.contains(['\n', '\r'])
        || quote.len() > 4096
    {
        return Err("本次只支持同一段内有明确替换内容的更正，改后选段限 4096 字节。".into());
    }
    if text
        .char_indices()
        .filter(|(i, _)| text[*i..].starts_with(quote))
        .take(2)
        .count()
        != 1
    {
        return Err("改后文字不能唯一定位，请重新选择更明确的选段。".into());
    }
    let source = only_source(t)?;
    let observed = suitagent_reader::reference_version(m, field(source, "path")?).ok();
    let check = json!({"identity":context["identity"],"observed":observed});
    Ok((json!({"path":path,"quote":quote,"version":version}), check))
}

fn only_source(t: &Value) -> Result<&Value, String> {
    let [source] = t["sources"].as_array().ok_or("缺少已核依据")?.as_slice() else {
        return Err("须有且仅有一份已核依据".into());
    };
    field(source, "version")?;
    Ok(source)
}

fn preview(t: &Value, revision: u64, after: &Value, check: &Value) -> Reply {
    let mut result = json!({"id":t["id"],"taskId":t["taskId"],"revision":t["revision"],"matterRevision":revision,"branchId":t["branchId"],"decision":t["recordId"],"before":t["correction"],"after":after,"sources":t["sources"]});
    let source = only_source(t)?;
    result["fileIdentityChanged"] =
        json!(check["identity"] != t["selectionProof"]["context"]["identity"]);
    result["observedSourceVersion"] = check["observed"].clone();
    result["needsSourceConfirmation"] = json!(source["version"] != check["observed"]);
    result["stamp"] = json!(hash(json!([result, check]).to_string().as_bytes()));
    Ok(result)
}

pub(super) fn note(v: &Value) -> Result<String, String> {
    let before = &v["before"];
    let after = &v["after"];
    let reference = v["sources"]
        .as_array()
        .and_then(|rows| rows.first())
        .ok_or("更正依据缺失")?;
    let mut summary = format!("本人核定一处改稿 · {}\n原文（{}） {}\n改后（{}） {}\n依据 {} 第 {} 页（{}）\n助理任务 {} · 建议记录 {} · 核对摘要 {}",
 field(after,"path")?, field(before,"version")?, field(before,"quote")?,
 field(after,"version")?,field(after,"quote")?, field(reference,"path")?,
 reference["page"].as_u64().ok_or("缺失依据页")?,field(reference,"version")?,field(v,"taskId")?,field(v,"decision")?,field(v,"stamp")?);
    if v["fileIdentityChanged"] == true {
        summary.push_str("\n工作稿文件标识已变化，已人工核对改后文字。");
    }
    if v["needsSourceConfirmation"] == true {
        summary.push_str(&format!(
            "\n仅按原决定核定这处改稿，未采纳新依据。核对时原路径版本为 {}",
            v["observedSourceVersion"].as_str().unwrap_or("无法读取")
        ));
    }
    Ok(summary)
}

pub(super) fn recovery(c: &Connection, t: &Value, request: &str, saved: &Value) -> Reply {
    let record = saved["records"]
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["requestId"] == request))
        .ok_or("缺少改稿登记回执")?;
    let r = &record["reference"];
    let after =
        json!({"path":field(r,"path")?,"version":field(r,"version")?,"quote":field(r,"quote")?});
    let prior = revision(saved)?.checked_sub(1).ok_or("回执修订异常")?;
    // These checks were saved before the ledger commit. A later version of
    // the file must never be used to reconstruct a historical confirmation.
    let check = c
        .query_row(
            "SELECT data FROM correction_checks WHERE task_id=?1",
            [field(t, "taskId")?],
            |row| row.get(0),
        )
        .map_err(|_| "无法读取本次改稿核对记录，请人工核查")?;
    let mut v = preview(t, prior, &after, &parse(check)?)?;
    if saved["id"] != t["id"]
        || record["branchId"] != t["branchId"]
        || record["note"] != note(&v)?
        || record["actor"] != "我"
        || record["minutes"] != 0
        || after["path"] != t["correction"]["path"]
    {
        return Err("改稿回执与原任务不一致，请人工核对".into());
    }
    v["recordId"] = json!(field(record, "id")?);
    Ok(v)
}

pub(super) fn handle(c: &Connection, root: &Path, p: &Value, write: bool) -> Reply {
    let id = field(p, "id")?;
    let key = field(p, "taskId")?;
    if write && (p["confirm"] != true || p["stamp"].as_str().is_none_or(str::is_empty)) {
        return Err("请本人先核对原文、修改后文字和版本，再确认登记".into());
    }
    if p.as_object().is_none_or(|o| {
        o.keys().any(|k| {
            !matches!(k.as_str(), "id" | "taskId" | "revision")
                && !(write && matches!(k.as_str(), "confirm" | "stamp" | "acknowledgePriorSource"))
        })
    }) {
        return Err("改稿记录由已保存的工作稿生成，不接受其他参数".into());
    }
    let mut t = task(c, id, key)?;
    if !t["correction"].is_object() || t["status"] != "accepted" {
        return Err("请先逐段复核并认可本次建议".into());
    }
    let m = ledger(root, "matter.files", &json!({"id":id}))?;
    if m["id"] != id || !m["error"].is_null() || m["writable"] != true {
        return Err("当前案卷不可用，无法核定改稿或恢复登记".into());
    }
    let matches_record = |record_id: &Value, request: &str, summary: &str| {
        m["records"].as_array().is_some_and(|rows| {
            rows.iter().any(|r| {
                r["id"] == *record_id
                    && r["requestId"] == request
                    && r["branchId"] == t["branchId"]
                    && r["note"] == summary
                    && r["actor"] == "我"
            })
        })
    };
    if !matches_record(
        &t["recordId"],
        &format!("agent-accept-{key}"),
        &receipt_text(&t),
    ) {
        return Err("原案不再包含对应的建议认可记录，请先核对原案".into());
    }
    let request = format!("agent-correction-{key}");
    if !t["correctionReceipt"].is_null() {
        if !matches_record(
            &t["correctionReceipt"]["recordId"],
            &request,
            &note(&t["correctionReceipt"])?,
        ) {
            return Err("原案改稿记录不一致，请先核对原案".into());
        }
        if write
            && p["stamp"] == t["correctionReceipt"]["stamp"]
            && p["revision"] == t["correctionReceipt"]["revision"]
        {
            return Ok(t);
        }
        return Err("本次改稿已经登记，请查看任务和原案记录。".into());
    }
    if revision(p)? != revision(&t)? {
        return Err("任务已变化，请刷新后核对".into());
    }
    // If a prior process stopped after writing the ledger, use exactly the
    // original receipt even when someone subsequently edited the document.
    let prior = match ledger(root, "receipt.get", &json!({"requestId":request})) {
        Ok(r) if r["id"] == id && r["op"] == "work.record" => {
            let old = recovery(c, &t, &request, &r["result"])?;
            if !matches_record(&old["recordId"], &request, &note(&old)?) {
                return Err("原案改稿记录与回执不一致，不能恢复".into());
            }
            Some(old)
        }
        Ok(_) => return Err("改稿回执与本案不一致".into()),
        Err(e) if e == "回执不存在" => None,
        Err(e) => return Err(e),
    };
    let (v, checks) = if let Some(prior) = prior {
        (prior, None)
    } else {
        // Current-case permissions apply to new writes. Recovery only
        // restores a previously confirmed receipt and never rewrites a case.
        if m["status"] == "archived"
            || !m["branches"].as_array().is_some_and(|rows| {
                rows.iter()
                    .any(|b| b["id"] == t["branchId"] && b["done"] != true)
            })
        {
            return Err("案件已归档或程序已结束，不能新增改稿登记".into());
        }
        let (after, check) = read_change(root, &m, &t)?;
        (preview(&t, revision(&m)?, &after, &check)?, Some(check))
    };
    if !write {
        return Ok(v);
    }
    if v["stamp"] != p["stamp"] {
        return Err("稿件、案卷或建议已变，请重新核对改稿".into());
    }
    let confirmed = if let Some(check) = checks {
        if v["needsSourceConfirmation"] == true && p["acknowledgePriorSource"] != true {
            return Err(
                "认可时的原件已变化或不可读，请本人确认仅按原决定登记，不采用新版依据。".into(),
            );
        }
        c.execute("INSERT INTO correction_checks(task_id,data) VALUES(?1,?2) ON CONFLICT(task_id) DO UPDATE SET data=excluded.data",
            params![key,check.to_string()]).map_err(error)?;
        let saved = ledger(
            root,
            "work.record",
            &json!({"id":t["id"],"branchId":t["branchId"],"revision":m["revision"],"requestId":request,"actor":"我","minutes":0,"note":note(&v)?,"reference":v["after"]}),
        )?;
        recovery(c, &t, &request, &saved)?
    } else {
        v
    };
    t["correctionReceipt"] = confirmed;
    bump(&mut t);
    save(c, &t, "corrected", "本人已核对保存后的选段并登记改稿")?;
    Ok(t)
}
