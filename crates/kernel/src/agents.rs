//! Owner-only assistant tasks. The caller holds the workspace gate throughout each call.
use super::{error, field, ledger, Reply};
mod correction;
mod evidence;
mod exports;
use chrono::{Local, NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::Path;
use uuid::Uuid;

// A snapshot or file preview must not bootstrap the assistant store. Only read the
// fields needed by the case overview. Never include model output in this projection.
fn existing(root: &Path) -> Result<Option<Connection>, String> {
    let path = dunce::canonicalize(root)
        .map_err(error)?
        .join("agents.sqlite");
    if !path.try_exists().map_err(error)? {
        return Ok(None);
    }
    Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map(Some)
    .map_err(error)
}
fn eligible(matters: &Value) -> Result<HashSet<&str>, String> {
    Ok(matters
        .as_array()
        .ok_or("案件列表无效")?
        .iter()
        .filter(|m| m["status"] != "archived" && m["writable"] == true && m["error"].is_null())
        .filter_map(|m| m["id"].as_str())
        .collect())
}
pub(crate) fn inbox(root: &Path, matters: &Value) -> Reply {
    let Some(c) = existing(root)? else {
        return Ok(json!([]));
    };
    let allowed = eligible(matters)?;
    let mut st=c.prepare("SELECT json_object('id',data->>'$.id','taskId',id,'prompt',data->>'$.prompt','roleName',data->>'$.roleName','branchId',data->>'$.branchId','status',data->>'$.status','revision',data->>'$.revision') FROM tasks WHERE data->>'$.status' IN ('review','queued','returned') ORDER BY rowid DESC").map_err(error)?;
    let mut rows = Vec::new();
    for row in st.query_map([], |r| r.get::<_, String>(0)).map_err(error)? {
        let task = parse(row.map_err(error)?)?;
        if allowed.contains(field(&task, "id")?) {
            rows.push(task)
        }
    }
    Ok(Value::Array(rows))
}
// A pending task can refer to a document even before its first run.
// Accepted sources are part of the record, including secondary handoff material.
pub(crate) fn pinned_paths(root: &Path, id: &str) -> Result<HashSet<String>, String> {
    let mut paths = HashSet::new();
    let Some(c) = existing(root)? else {
        return Ok(paths);
    };
    let mut st=c.prepare("SELECT reference, inherited->'$.sources', data->'$.sources', data->'$.correction' FROM tasks WHERE data->>'$.id'=?1 AND data->>'$.status'!='cancelled'").map_err(error)?;
    let mut rows = st.query([id]).map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        if let Some(r) = row.get::<_, Option<String>>(0).map_err(error)? {
            paths.insert(field(&parse(r)?, "path")?.to_lowercase());
        }
        if let Some(target) = row.get::<_, Option<String>>(3).map_err(error)? {
            let target = parse(target)?;
            if !target.is_null() {
                paths.insert(field(&target, "path")?.to_lowercase());
            }
        }
        for index in 1..=2 {
            let items = parse(row.get(index).map_err(error)?)?;
            for source in items.as_array().ok_or("任务来源格式无效")? {
                paths.insert(field(source, "path")?.to_lowercase());
            }
        }
    }
    // A rerun replaces the current sources, but earlier outcomes remain in history.
    // Keep their paths pinned for as long as the task itself is active.
    let mut history = c.prepare("SELECT outcomes.data->'$.sources' FROM outcomes JOIN tasks ON outcomes.task_id=tasks.id WHERE tasks.data->>'$.id'=?1 AND tasks.data->>'$.status'!='cancelled'").map_err(error)?;
    let mut rows = history.query([id]).map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        let items = parse(row.get(0).map_err(error)?)?;
        for source in items.as_array().ok_or("历史任务来源格式无效")? {
            paths.insert(field(source, "path")?.to_lowercase());
        }
    }
    Ok(paths)
}

fn db(root: &Path) -> Result<Connection, String> {
    let c = Connection::open_with_flags(
        dunce::canonicalize(root)
            .map_err(error)?
            .join("agents.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE
            | rusqlite::OpenFlags::SQLITE_OPEN_CREATE
            | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    c.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS export_receipts(request_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS correction_checks(task_id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS outcomes(task_id TEXT NOT NULL,revision INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(task_id,revision)); CREATE TABLE IF NOT EXISTS roles(id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, intent TEXT NOT NULL, data TEXT NOT NULL, reference TEXT, inherited TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events(task_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);").map_err(error)?;
    for (id, name, instruction) in [
        ("manager", "案管", "梳理待办、缺口和日期"),
        ("research", "研究", "提取材料并列出争议与待核问题"),
        ("writer", "文书", "依据材料拟定工作提纲"),
    ] {
        c.execute(
            "INSERT OR IGNORE INTO roles VALUES(?1,?2)",
            params![
                id,
                json!({"roleId":id,"name":name,"instruction":instruction,"revision":1}).to_string()
            ],
        )
        .map_err(error)?;
    }
    Ok(c)
}
fn parse(s: String) -> Reply {
    serde_json::from_str(&s).map_err(error)
}
fn now() -> String {
    Utc::now().to_rfc3339()
}
fn revision(p: &Value) -> Result<u64, String> {
    p["revision"]
        .as_u64()
        .ok_or_else(|| "缺少有效修订号".into())
}
fn role(c: &Connection, id: &str) -> Reply {
    c.query_row("SELECT data FROM roles WHERE id=?1", [id], |r| r.get(0))
        .optional()
        .map_err(error)?
        .ok_or_else(|| "岗位不存在".to_string())
        .and_then(parse)
}
fn task(c: &Connection, id: &str, task_id: &str) -> Reply {
    let t = c
        .query_row("SELECT data FROM tasks WHERE id=?1", [task_id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(error)?
        .ok_or_else(|| "任务不存在".to_string())
        .and_then(parse)?;
    if t["id"] != id {
        return Err("任务不属于指定案件".into());
    }
    Ok(t)
}
fn matter(root: &Path, id: &str, branch: Option<&str>) -> Reply {
    let m = ledger(root, "matter.files", &json!({"id":id}))?;
    if m["status"] == "archived" || !m["error"].is_null() || m["writable"] != true {
        return Err("案件已归档、不可用或待核，请先处理案卷状态".into());
    }
    if let Some(b) = branch {
        if !m["branches"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|r| r["id"] == b && r["done"] != true))
        {
            return Err("指定程序不存在或已结束，请先核对".into());
        }
    }
    Ok(m)
}
fn checked_task(
    c: &Connection,
    root: &Path,
    p: &Value,
    statuses: &[&str],
) -> Result<(Value, Value), String> {
    let t = task(c, field(p, "id")?, field(p, "taskId")?)?;
    if t["revision"].as_u64() != Some(revision(p)?) {
        return Err("任务已变化，请刷新后重试".into());
    }
    if !statuses.iter().any(|s| t["status"] == *s) {
        return Err("任务状态不允许此操作".into());
    }
    let m = matter(
        root,
        field(&t, "id")?,
        if p["action"] == "cancel" && statuses.contains(&"review") {
            None
        } else {
            Some(field(&t, "branchId")?)
        },
    )?;
    Ok((t, m))
}
fn save(c: &Connection, t: &Value, action: &str, detail: &str) -> Result<(), String> {
    c.execute_batch("BEGIN IMMEDIATE").map_err(error)?;
    c.execute(
        "UPDATE tasks SET data=?1 WHERE id=?2",
        params![t.to_string(), field(t, "taskId")?],
    )
    .map_err(error)?;
    c.execute(
        "INSERT INTO events VALUES(?1,?2,?3,?4)",
        params![field(t, "taskId")?, now(), action, detail],
    )
    .map_err(error)?;
    if action == "run" {
        c.execute(
            "INSERT INTO outcomes(task_id,revision,data) VALUES(?1,?2,?3)",
            params![
                field(t, "taskId")?,
                t["revision"].as_u64().ok_or("结果版本异常")?,
                t.to_string()
            ],
        )
        .map_err(error)?;
    }
    c.execute_batch("COMMIT").map_err(error)?;
    Ok(())
}
fn bump(t: &mut Value) {
    t["revision"] = json!(t["revision"].as_u64().unwrap() + 1);
    t["updatedAt"] = json!(now());
}
fn valid_ref(root: &Path, m: &Value, r: &Value) -> Result<(), String> {
    let path = field(r, "path")?;
    let version = field(r, "version")?;
    if let Some(page) = r.get("page").filter(|v| !v.is_null()) {
        if page.as_u64().filter(|x| *x > 0).is_none() {
            return Err("材料页码无效".into());
        }
    }
    suitagent_reader::verify_reference(m, path, version)?;
    // Validate the reference through the same reader boundary, never through an absolute path.
    let _ = root;
    Ok(())
}
// Match a saved, uniquely identifiable selection against the actual extracted document.
fn correction_target(root: &Path, m: &Value, target: &Value) -> Reply {
    let quote = limited(target, "quote", 4000)?;
    if quote.trim() != quote || quote.contains('\n') || quote.contains('\r') {
        return Err("请选择一段内的完整文字，不能跨段或包含首尾空白".into());
    }
    let path = field(target, "path")?;
    if !path.to_ascii_lowercase().ends_with(".docx") {
        return Err("更正目标须为已保存的 Word 工作稿".into());
    }
    let file = suitagent_reader::execute(root, m, "file.read", &json!({"id":m["id"],"path":path}))?;
    if file["version"] != target["version"] {
        return Err("工作稿已换版，请重新选段".into());
    }
    let text = file["text"].as_str().ok_or("无法提取已保存工作稿正文")?;
    if text
        .char_indices()
        .filter(|(i, _)| text[*i..].starts_with(quote))
        .take(2)
        .count()
        != 1
    {
        return Err("所选文字在已保存正文中不存在或不唯一，请重新选择更明确的一段".into());
    }
    let mut proof = correction::anchor(text, quote)?;
    proof["context"] = suitagent_editor::correction_context(m, path, field(&file, "version")?)?;
    Ok(proof)
}
fn refs(root: &Path, m: &Value, t: &Value) -> Result<(), String> {
    if !t["correction"].is_null() {
        correction_target(root, m, &t["correction"])?;
    }
    for r in t["sources"].as_array().ok_or("来源格式无效")? {
        valid_ref(root, m, r)?;
    }
    Ok(())
}
fn source(c: &Connection, task_id: &str) -> Result<(Option<Value>, Value), String> {
    let (r, h): (Option<String>, String) = c
        .query_row(
            "SELECT reference,inherited FROM tasks WHERE id=?1",
            [task_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(error)?;
    Ok((r.map(parse).transpose()?, parse(h)?))
}
fn bounded(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
const MAX_PROMPT: usize = 2000;
const MAX_FEEDBACK: usize = 1200;
const MAX_OUTPUT: usize = 12000;
fn limited<'a>(v: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    let s = field(v, key)?;
    if s.chars().count() > max
        || s.chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
    {
        return Err(format!("{key} 内容过长或包含无效字符"));
    }
    Ok(s)
}
fn optional_text<'a>(v: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    let s = v
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("缺少 {key}"))?;
    if s.chars().count() > max
        || s.chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
    {
        return Err(format!("{key} 内容过长或包含无效字符"));
    }
    Ok(s)
}
fn terms(goal: &str) -> Vec<String> {
    let cleaned: String = goal
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect();
    let mut words = Vec::new();
    for token in cleaned.split_whitespace() {
        let chars: Vec<char> = token.chars().collect();
        if chars.iter().all(|c| c.is_ascii()) {
            if (2..=80).contains(&chars.len()) {
                words.push(token.to_lowercase());
            }
        } else {
            for pair in chars.windows(2) {
                let word: String = pair.iter().collect();
                if !matches!(
                    word.as_str(),
                    "核对" | "分析" | "材料" | "问题" | "相关" | "事实" | "是否" | "请问"
                ) && !words.contains(&word)
                {
                    words.push(word);
                }
            }
        }
        if words.len() >= 80 {
            break;
        }
    }
    words.truncate(80);
    words
}
#[derive(Clone)]
struct Passage {
    text: String,
    location: usize,
    hits: Vec<String>,
}
fn around_hit(line: &str, needle: &str) -> String {
    let mut lower = String::new();
    let mut positions = Vec::new();
    let chars: Vec<char> = line.chars().collect();
    for (index, ch) in chars.iter().enumerate() {
        for lowered in ch.to_lowercase() {
            lower.push(lowered);
            positions.push(index);
        }
    }
    let Some(byte) = lower.find(needle) else {
        return bounded(line, 450);
    };
    let index = positions
        .get(lower[..byte].chars().count())
        .copied()
        .unwrap_or(0);
    let start = index.saturating_sub(80);
    chars[start..(start + 450).min(chars.len())]
        .iter()
        .collect()
}
fn find_passages(text: &str, goal: &str) -> Vec<Passage> {
    let words = terms(goal);
    let mut found = Vec::new();
    for (i, line) in text
        .split_inclusive(['\n', '。', '！', '？'])
        .take(4000)
        .enumerate()
    {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_lowercase();
        let hits: Vec<String> = words
            .iter()
            .filter(|w| lower.contains(w.as_str()))
            .take(8)
            .cloned()
            .collect();
        if !hits.is_empty() {
            found.push(Passage {
                text: around_hit(line, &hits[0]),
                location: i + 1,
                hits,
            });
        }
    }
    found.sort_by(|a, b| {
        b.hits
            .len()
            .cmp(&a.hits.len())
            .then(a.location.cmp(&b.location))
    });
    found.truncate(3);
    found
}
struct Prepared {
    input: Value,
    task: Value,
    matter: Value,
    inherited: Value,
    role: Value,
    passages: Vec<Passage>,
    notice: String,
    reference: Option<Value>,
}
fn prepared(c: &Connection, root: &Path, p: &Value) -> Result<Prepared, String> {
    let (t, m) = checked_task(c, root, p, &["queued", "returned"])?;
    current_parent(c, &t)?;
    if !t["correction"].is_null() {
        correction_target(root, &m, &t["correction"])?;
    }
    let (reference, inherited) = source(c, field(&t, "taskId")?)?;
    let mut sources = inherited["sources"].as_array().cloned().unwrap_or_default();
    if sources.len() > 16 {
        return Err("接力来源过多，请缩小范围后重新交办".into());
    }
    for r in &sources {
        valid_ref(root, &m, r)?;
    }
    let mut passages = Vec::new();
    let mut notice = String::new();
    let mut actual_ref = None;
    if let Some(r) = reference {
        let verified = valid_ref(root, &m, &r);
        if verified.is_err() && (t["status"] != "returned" || !t["correction"].is_null()) {
            verified.clone()?;
        }
        let f = suitagent_reader::execute(
            root,
            &m,
            "file.excerpt",
            &json!({"id":t["id"],"path":r["path"],"page":r.get("page")}),
        )?;
        let version = field(&f, "version")?;
        if f["path"] != r["path"] {
            return Err("阅读器返回的材料路径不匹配".into());
        }
        if version != field(&r, "version")? {
            if t["status"] != "returned" {
                return Err("材料已换版，请退回后重跑并核对来源".into());
            }
            // Do not carry an earlier quote or any inherited quote from the old version.
            if sources.iter().any(|s| s["path"] == r["path"]) {
                return Err("接力材料已换版，请先重跑上游任务后重新交办".into());
            }
            notice = "材料已换版，本次读取了新版本；请本人核对版本与内容。".into();
        } else {
            verified?;
        }
        let text = f["text"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("所选材料没有可提取正文，请核对原件")?;
        if text.chars().count() > 1_000_000 {
            return Err("所选材料正文过长，请缩小材料范围".into());
        }
        let kind = field(&f, "kind")?;
        if !matches!(kind, "pdf" | "text" | "docx") {
            return Err("阅读器返回的材料类型无效".into());
        }
        let page = if kind == "pdf" {
            Some(
                f["page"]
                    .as_u64()
                    .filter(|p| *p > 0 && *p <= f["pages"].as_u64().unwrap_or(0))
                    .ok_or("阅读器返回的页码无效")?,
            )
        } else {
            None
        };
        if kind == "pdf"
            && r.get("page")
                .and_then(Value::as_u64)
                .is_some_and(|v| Some(v) != page)
        {
            return Err("阅读器返回的页码不匹配".into());
        }
        if kind == "pdf" && r.get("page").filter(|v| !v.is_null()).is_none() && page != Some(1) {
            return Err("阅读器未返回默认第1页".into());
        }
        // For a correction, the selected draft text is the search target. Generic
        // instruction or rebind wording must not manufacture a page match.
        let search = if t["correction"].is_null() {
            format!(
                "{} {}",
                t["prompt"].as_str().unwrap_or(""),
                t["feedback"].as_str().unwrap_or("")
            )
        } else {
            field(&t["correction"], "quote")?.to_string()
        };
        passages = find_passages(text, &search);
        if let Some(selected) = r["quote"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && version == r["version"])
        {
            if let Some(pos) = text.find(selected) {
                passages.insert(
                    0,
                    Passage {
                        text: bounded(&text[pos..pos + selected.len()], 600),
                        location: text[..pos].lines().count() + 1,
                        hits: vec!["本人选段".into()],
                    },
                );
                passages.truncate(5);
            } else {
                notice = "原文提取与给定选段不一致，仅按本次读取的正文核对。".into();
            }
        }
        let mut actual = json!({"path":r["path"],"version":version});
        if let Some(page) = page {
            actual["page"] = json!(page);
        }
        if let Some(first) = passages.first() {
            actual["quote"] = json!(bounded(&first.text, 300));
        }
        sources.retain(|r| {
            r["path"] != actual["path"]
                || r["page"] != actual["page"]
                || r["version"] != actual["version"]
        });
        sources.insert(0, actual.clone());
        if sources.len() > 16 {
            return Err("接力来源过多，请缩小范围".into());
        }
        actual_ref = Some(actual);
    }
    let role = inherited
        .get("role")
        .cloned()
        .unwrap_or(role(c, field(&t, "roleId")?)?);
    let b = m["branches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == t["branchId"])
        .unwrap();
    let mut excerpts = String::new();
    for hit in &passages {
        excerpts.push_str(&format!(
            "片段{}（匹配{}）：{}\n",
            hit.location,
            hit.hits.join("、"),
            hit.text
        ));
    }
    if actual_ref.is_some() && passages.is_empty() {
        excerpts.push_str("未找到匹配词；不能据此认定材料没有相关内容，请换词或人工通读。\n");
    }
    let context = format!("岗位：{}（偏好版本 {}）\n岗位偏好：{}\n任务目标：{}\n退回意见：{}\n程序：{}；阶段：{}；下一步：{}；障碍：{}；回看：{}；期限：{}\n接力结果（待核）：{}\n指定材料匹配摘录：{}\n{}", role["name"].as_str().unwrap_or(""), role["revision"], role["instruction"].as_str().unwrap_or(""), t["prompt"].as_str().unwrap_or(""), t["feedback"].as_str().unwrap_or(""), b["name"].as_str().unwrap_or(""), b["stage"].as_str().unwrap_or(""), b["next"].as_str().unwrap_or(""), b["blocker"].as_str().unwrap_or(""), b["reviewAt"].as_str().unwrap_or(""), b["due"].as_str().unwrap_or(""), bounded(inherited["output"].as_str().unwrap_or(""), 2000), excerpts, notice);
    let locations = sources
        .iter()
        .map(|r| {
            format!(
                "{} · {}",
                display(r, "path"),
                r["page"]
                    .as_u64()
                    .map(|p| format!("第{p}页"))
                    .unwrap_or_else(|| "全文".into())
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let target = if t["correction"].is_null() {
        String::new()
    } else {
        format!(
            "\n本次仅核对工作稿 {} 版本 {} 中的选段：{}。不得自动修改或声称已核实未读内容。",
            display(&t["correction"], "path"),
            display(&t["correction"], "version"),
            display(&t["correction"], "quote")
        )
    };
    let prompt = format!("仅依据所给信息提供待本人复核的结果。不得编造事实、法律依据或结论。\n{context}{target}\n来源索引\n{locations}");
    let stamp = format!(
        "{:x}",
        Sha256::digest(
            json!({"task":t,"matterRevision":m["revision"],"sources":sources,"prompt":prompt,"system":super::ollama::SYSTEM})
                .to_string()
                .as_bytes()
        )
    );
    let input = json!({"prompt":prompt,"sourceStamp":stamp,"sources":sources,"matterRevision":m["revision"]});
    Ok(Prepared {
        input,
        task: t,
        matter: m,
        inherited,
        role,
        passages,
        notice,
        reference: actual_ref,
    })
}
fn display(v: &Value, key: &str) -> String {
    bounded(v[key].as_str().unwrap_or(""), 200)
}
fn pending_reviews(m: &Value, branch: &Value) -> Vec<String> {
    let records = m["records"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let retired: HashSet<&str> = records
        .iter()
        .filter_map(|r| r["review"]["parentId"].as_str())
        .collect();
    records
        .iter()
        .filter(|r| {
            r["branchId"] == *branch
                && matches!(r["review"]["action"].as_str(), Some("提交" | "退回"))
                && !retired.contains(r["id"].as_str().unwrap_or(""))
        })
        .take(8)
        .map(|r| {
            format!(
                "{}：{}",
                display(&r["review"], "action"),
                display(&r["review"], "subject")
            )
        })
        .collect()
}
fn local_output(prep: &Prepared) -> Result<String, String> {
    let t = &prep.task;
    let m = &prep.matter;
    let b = m["branches"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == t["branchId"])
        .unwrap();
    let mut out = String::new();
    match t["roleId"].as_str().unwrap_or("") {
        "manager" => {
            out.push_str(&format!("{}｜案管行动清单\n", display(b, "name")));
            let today = Local::now().date_naive();
            let mut actions: Vec<(u8, String)> = Vec::new();
            for (key, label) in [("due", "期限"), ("reviewAt", "回看")] {
                let value = display(b, key);
                if value.is_empty() {
                    actions.push((3, format!("补充{label}日期：台账未填写。")));
                } else if let Some(date) = value
                    .get(..10)
                    .and_then(|v| NaiveDate::parse_from_str(v, "%Y-%m-%d").ok())
                {
                    let diff = (date - today).num_days();
                    actions.push((
                        if diff < 0 {
                            0
                        } else if diff <= 3 {
                            1
                        } else {
                            2
                        },
                        format!(
                            "{label}：{value}（{}）；核对安排。",
                            if diff < 0 {
                                "已过期"
                            } else if diff <= 3 {
                                "临近"
                            } else {
                                "待跟进"
                            }
                        ),
                    ));
                } else {
                    actions.push((1, format!("{label}日期 {value} 无法判断，请人工核对。")));
                }
            }
            for (key, label) in [("next", "下一步"), ("owner", "经办人"), ("stage", "阶段")]
            {
                let value = display(b, key);
                if value.is_empty() {
                    actions.push((2, format!("补充{label}：台账未填写。")));
                } else if key == "next" {
                    actions.push((1, format!("推进下一步：{value}。")));
                }
            }
            let blocker = display(b, "blocker");
            if !blocker.is_empty() {
                actions.push((0, format!("先处理障碍：{blocker}。")));
            }
            for item in pending_reviews(m, &t["branchId"]) {
                actions.push((1, format!("处理未决复核：{item}。")));
            }
            // Queue state changes independently of the ledger and is shown live
            // in the desk. Don't freeze other assistants' transient states in a report.
            actions.sort_by_key(|a| a.0);
            for (i, (priority, action)) in actions.iter().enumerate() {
                out.push_str(&format!(
                    "{}. {}：{}\n",
                    i + 1,
                    if *priority == 0 {
                        "优先"
                    } else if *priority == 1 {
                        "近期"
                    } else {
                        "补齐"
                    },
                    action
                ));
            }
            if prep.reference.is_none() {
                out.push_str("未指定材料；本清单仅依据当前程序台账和助理任务。\n");
            }
        }
        "research" => {
            out.push_str("材料核对与待核问题\n");
            if let Some(r) = &prep.reference {
                let loc = if let Some(n) = r["page"].as_u64() {
                    format!("第{n}页")
                } else {
                    "无页码".into()
                };
                out.push_str(&format!(
                    "来源：{}（{}，版本 {}）\n",
                    display(r, "path"),
                    loc,
                    display(r, "version")
                ));
                if prep.passages.is_empty() {
                    out.push_str(if t["correction"].is_null() {
                        "未找到目标或退回意见中的匹配词；不能据此认定材料没有相关内容，请换词或人工通读。\n"
                    } else {
                        "未找到工作稿选段中的匹配词；不能据此认定材料没有相关内容，请换词或人工通读。\n"
                    });
                }
                for hit in &prep.passages {
                    out.push_str(&format!("片段{}｜命中：{}\n原文：{}\n可核实：该来源出现上述原文；含义及真实性仍需结合上下文核对。\n",hit.location,hit.hits.join("、"),hit.text));
                }
            } else {
                out.push_str("未指定材料，无法核实事实或提取原文。\n");
            }
            out.push_str("待核：核对匹配段上下文、时间、主体和相反材料；未命中部分及材料未覆盖的问题不能下结论。本结果未检索法律规定。\n");
        }
        "writer" => {
            out.push_str(&format!("{}｜律师编辑提纲\n一、任务与程序\n- 拟处理的任务：{}\n- 当前阶段：{}；下一步：{}。\n二、事实与材料（均待核）\n",display(b,"name"),bounded(t["prompt"].as_str().unwrap_or(""),600),if display(b,"stage").is_empty(){"未填写".into()}else{display(b,"stage")},if display(b,"next").is_empty(){"未填写".into()}else{display(b,"next")}));
            if prep.passages.is_empty() {
                out.push_str("- 未找到可直接引用的匹配原文；先补充或人工核对材料。\n");
            }
            for hit in &prep.passages {
                out.push_str(&format!(
                    "- 待核原文（片段{}）：{}\n",
                    hit.location, hit.text
                ));
            }
            if let Some(r) = &prep.reference {
                out.push_str(&format!(
                    "- 来源：{}{}。\n",
                    display(r, "path"),
                    r["page"]
                        .as_u64()
                        .map(|p| format!("，第{p}页"))
                        .unwrap_or_default()
                ));
            }
            let prior = prep.inherited["output"].as_str().unwrap_or("");
            if !prior.is_empty() {
                out.push_str(&format!(
                    "三、接力意见（仅供核对）\n{}\n",
                    bounded(prior, 1000)
                ));
            } else {
                out.push_str("三、接力意见\n- 未提供上一岗位结果。\n");
            }
            let feedback = display(t, "feedback");
            if !feedback.is_empty() {
                out.push_str(&format!("四、按退回意见补充\n- {}\n", feedback));
            }
            out.push_str("五、律师续写与确认\n- 明确请求或目的、逐项核对事实与证据对应关系；补齐对方观点、日期和缺失材料。\n- 待律师确认后再形成正式结论。\n");
        }
        _ => return Err("未知岗位".into()),
    }
    if t["roleId"] != "writer" {
        out.push_str(&format!(
            "本次目标：{}\n",
            bounded(t["prompt"].as_str().unwrap_or(""), 600)
        ));
        let feedback = t["feedback"].as_str().unwrap_or("");
        if !feedback.is_empty() {
            out.push_str(&format!("退回后重点核对：{}\n", bounded(feedback, 600)));
        }
    }
    if !t["correction"].is_null() {
        out.push_str(&format!("\n本次待复核的工作稿选段：{}\n建议：对照以上实际读取的来源原文和上下文，人工判断此段是否需要更正；无法据此确定时保留原文并补充材料。仅处理本稿本段，不自动改稿。\n", display(&t["correction"], "quote")));
    }
    if !prep.notice.is_empty() {
        out.push_str(&format!("{}\n", prep.notice));
    }
    out.push_str(&format!(
        "岗位：{}（交办时偏好版本 {}）；本地规则结果，待本人复核。",
        display(&prep.role, "name"),
        prep.role["revision"]
    ));
    if out.chars().count() > MAX_OUTPUT {
        return Err("本次结果过长，请缩小交办范围".into());
    }
    Ok(out)
}

pub(crate) fn model_retry(root: &Path, p: &Value) -> Result<Option<Value>, String> {
    if p["confirm"] != true {
        return Err("未确认本次输入或已变化，请重新预览后再执行。".into());
    }
    let c = db(root)?;
    if let Some(t) = replay(&c, root, p, "run", "生成结果，等待本人复核", "review")? {
        if t["engine"] == format!("ollama/{}", field(p, "model")?)
            && t["sourceStamp"] == field(p, "sourceStamp")?
            && t["modelDigest"] == field(p, "modelDigest")?
        {
            return Ok(Some(t));
        }
        return Err("当前任务已由不同输入、模型或工具执行，请查看最新结果。".into());
    }
    Ok(None)
}
pub(crate) fn model_input(root: &Path, p: &Value) -> Reply {
    Ok(prepared(&db(root)?, root, p)?.input)
}
pub(crate) fn model_finish(
    root: &Path,
    p: &Value,
    input: &Value,
    answer: &str,
    model: &str,
) -> Reply {
    if answer.trim().is_empty()
        || answer.chars().count() > MAX_OUTPUT
        || model.trim().is_empty()
        || model.chars().count() > 160
    {
        return Err("模型结果或名称为空，请重试".into());
    }
    let c = db(root)?;
    if let Some(t) = replay(&c, root, p, "run", "生成结果，等待本人复核", "review")? {
        if t["engine"] == format!("ollama/{model}")
            && t["sourceStamp"] == input["sourceStamp"]
            && t["modelDigest"] == p["modelDigest"]
            && t["output"] == answer
            && t["sources"] == input["sources"]
            && t["matterRevision"] == input["matterRevision"]
        {
            let m = matter(root, field(&t, "id")?, Some(field(&t, "branchId")?))?;
            if m["revision"] != t["matterRevision"] {
                return Err("案卷已变化，请重新核对结果".into());
            }
            refs(root, &m, &t)?;
            return Ok(t);
        }
        return Err("重试内容与已保存结果不一致".into());
    }
    let current = prepared(&c, root, p)?;
    if &current.input != input {
        return Err("案件、任务或来源已变化，请重新执行并核对".into());
    }
    finish(
        &c,
        root,
        p,
        &current.input,
        answer,
        &format!("ollama/{model}"),
        None,
    )
}
pub(crate) fn connected_finish(
    root: &Path,
    p: &Value,
    input: &Value,
    answer: &str,
    engine: &str,
    metadata: Value,
) -> Reply {
    if answer.trim().is_empty() || answer.chars().count() > MAX_OUTPUT || answer.contains('\0') {
        return Err("答复为空、包含异常字符或超过 12,000 字，未保存。请缩小范围。".into());
    }
    let c = db(root)?;
    let current = prepared(&c, root, p)?;
    if &current.input != input {
        return Err("案件、任务或来源已改变，外部结果未写入。请重新核对。".into());
    }
    finish(&c, root, p, &current.input, answer, engine, Some(metadata))
}
fn finish(
    c: &Connection,
    root: &Path,
    p: &Value,
    input: &Value,
    answer: &str,
    engine: &str,
    connection: Option<Value>,
) -> Reply {
    let (mut t, m) = checked_task(c, root, p, &["queued", "returned"])?;
    if m["revision"] != input["matterRevision"] {
        return Err("案卷已变化，请重新执行".into());
    }
    for r in input["sources"].as_array().ok_or("来源格式无效")? {
        valid_ref(root, &m, r)?;
    }
    t["basisCount"] = json!(m["records"].as_array().ok_or("记录不可用")?.len());
    t["output"] = json!(answer);
    t["sources"] = input["sources"].clone();
    t["matterRevision"] = input["matterRevision"].clone();
    t["engine"] = json!(engine);
    if let Some(meta) = connection {
        t["connection"] = meta;
    } else if let Some(map) = t.as_object_mut() {
        map.remove("connection");
    }
    t["sourceStamp"] = input["sourceStamp"].clone();
    t["modelDigest"] = if engine.starts_with("ollama/") {
        p["modelDigest"].clone()
    } else {
        Value::Null
    };
    t["status"] = json!("review");
    bump(&mut t);
    save(c, &t, "run", "生成结果，等待本人复核")?;
    Ok(t)
}

fn replay(
    c: &Connection,
    root: &Path,
    p: &Value,
    action: &str,
    detail: &str,
    status: &str,
) -> Result<Option<Value>, String> {
    let t = task(c, field(p, "id")?, field(p, "taskId")?)?;
    if t["revision"].as_u64() != revision(p)?.checked_add(1) || t["status"] != status {
        return Ok(None);
    }
    let last: Option<(String, String)> = c
        .query_row(
            "SELECT action,detail FROM events WHERE task_id=?1 ORDER BY rowid DESC LIMIT 1",
            [field(&t, "taskId")?],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    if last
        .as_ref()
        .is_some_and(|(a, d)| a == action && d == detail)
    {
        matter(
            root,
            field(&t, "id")?,
            if action == "cancel" {
                None
            } else {
                Some(field(&t, "branchId")?)
            },
        )?;
        return Ok(Some(t));
    }
    Ok(None)
}

// If two assistants finished on the same snapshot, accepting one appends a
// work record. Accept the second only if every intervening change is itself
// a verified assistant receipt. A human record, branch edit or date change
// still requires a fresh review. Ledger records are newest first.
fn same_work(c: &Connection, m: &Value, t: &Value) -> Result<bool, String> {
    if t["matterRevision"] == m["revision"] {
        return Ok(true);
    }
    let Some(diff) = m["revision"]
        .as_u64()
        .and_then(|v| v.checked_sub(t["matterRevision"].as_u64()?))
    else {
        return Ok(false);
    };
    let rows = m["records"].as_array().ok_or("案件记录不可用")?;
    if t["basisCount"].as_u64().and_then(|n| n.checked_add(diff)) != Some(rows.len() as u64) {
        return Ok(false);
    }
    for record in rows.iter().take(diff as usize) {
        let Some(id) = record["requestId"]
            .as_str()
            .and_then(|s| s.strip_prefix("agent-accept-"))
        else {
            return Ok(false);
        };
        let prior = task(c, field(m, "id")?, id)?;
        if prior["status"] != "accepted"
            || prior["recordId"] != record["id"]
            || prior["branchId"] != record["branchId"]
        {
            return Ok(false);
        }
    }
    Ok(true)
}
fn receipt_text(t: &Value) -> String {
    let mut note = format!(
        "岗位助理结果（{}，{}）：\n{}",
        t["roleName"].as_str().unwrap_or(""),
        t["engine"].as_str().unwrap_or(""),
        t["output"].as_str().unwrap_or("")
    );
    for s in t["sources"].as_array().unwrap() {
        note.push_str(&format!(
            "\n来源：{}；版本：{}；页码：{}",
            s["path"].as_str().unwrap_or(""),
            s["version"].as_str().unwrap_or(""),
            s["page"]
                .as_u64()
                .map(|v| v.to_string())
                .unwrap_or_else(|| "未标页".into())
        ));
    }

    if !t["correction"].is_null() {
        note.push_str(&format!(
            "\n工作稿选段：{}；版本：{}；原文：{}；仅本稿本段，未自动改稿",
            display(&t["correction"], "path"),
            display(&t["correction"], "version"),
            display(&t["correction"], "quote")
        ));
    }
    note
}

fn current_parent(c: &Connection, t: &Value) -> Result<(), String> {
    if let Some(pid) = t["parentId"].as_str() {
        let parent = task(c, field(t, "id")?, pid)?;
        let (_, copied) = source(c, field(t, "taskId")?)?;
        if !matches!(
            parent["status"].as_str(),
            Some("review" | "returned" | "accepted")
        ) || copied["output"] != bounded(parent["output"].as_str().unwrap_or(""), 2000)
            || copied["feedback"]
                != bounded(parent["feedback"].as_str().unwrap_or(""), MAX_FEEDBACK)
            || copied["sources"] != parent["sources"]
        {
            return Err("上游任务结果或意见已变，请从最新结果重新交接。".into());
        }
    }
    Ok(())
}
pub(crate) fn execute(root: &Path, op: &str, p: &Value) -> Reply {
    if !p.is_object() {
        return Err("参数必须是对象".into());
    }
    if p.to_string().len() > 32_768 {
        return Err("请求内容过长，请缩小范围".into());
    }
    if op == "agent.evidence" {
        return evidence::read(root, p);
    }
    let c = db(root)?;
    match op {
        "agent.correction.inspect" | "agent.correction.record" => {
            correction::handle(&c, root, p, op == "agent.correction.record")
        }
        "agent.list" | "agent.roles" => {
            let mut rs = c
                .prepare("SELECT data FROM roles ORDER BY rowid")
                .map_err(error)?;
            let roles = rs
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(error)?
                .map(|x| parse(x.map_err(error)?))
                .collect::<Result<Vec<_>, _>>()?;
            if op == "agent.roles" {
                return Ok(json!({"roles":roles}));
            }
            let mut st = c
                .prepare("SELECT data FROM tasks ORDER BY rowid DESC")
                .map_err(error)?;
            let matters = ledger(root, "matter.list", &json!({}))?;
            let allowed = eligible(&matters)?;
            let mut tasks = Vec::new();
            for row in st.query_map([], |r| r.get::<_, String>(0)).map_err(error)? {
                let t = parse(row.map_err(error)?)?;
                if p.get("id").is_some_and(|id| *id != t["id"]) {
                    continue;
                }
                if t["id"].as_str().is_some_and(|id| allowed.contains(id)) {
                    tasks.push(t);
                }
            }
            Ok(json!({"roles":roles,"tasks":tasks}))
        }
        "agent.role" => {
            let mut r = role(&c, field(p, "roleId")?)?;
            let name = limited(p, "name", 80)?;
            let instruction = optional_text(p, "instruction", 1200)?;
            if r["revision"].as_u64() == revision(p)?.checked_add(1)
                && r["name"] == name
                && r["instruction"] == instruction
            {
                return Ok(r);
            }
            if r["revision"].as_u64() != Some(revision(p)?) {
                return Err("岗位已变化，请刷新后重试".into());
            }
            r["name"] = json!(name);
            r["instruction"] = json!(instruction);
            r["revision"] = json!(revision(p)?.checked_add(1).ok_or("岗位版本号已到上限")?);
            c.execute(
                "UPDATE roles SET data=?1 WHERE id=?2",
                params![r.to_string(), field(p, "roleId")?],
            )
            .map_err(error)?;
            Ok(r)
        }
        "agent.assign" => {
            let id = field(p, "id")?;
            let branch = field(p, "branchId")?;
            let req = field(p, "requestId")?;
            if req.len() > 160 || req.chars().any(char::is_control) {
                return Err("请求号无效".into());
            }
            let intent = p.to_string();
            if let Some((old, data)) = c
                .query_row(
                    "SELECT intent,data FROM tasks WHERE request_id=?1",
                    [req],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()
                .map_err(error)?
            {
                if old != intent {
                    return Err("请求号已用于不同交办".into());
                }
                let t = parse(data)?;
                matter(root, id, Some(branch))?;
                return Ok(t);
            }
            let m = matter(root, id, Some(branch))?;
            if p.get("expectedMatterRevision")
                .is_some_and(|v| *v != m["revision"])
            {
                return Err("案卷已变化，请重新核对交办目标".into());
            }
            let r = role(&c, field(p, "roleId")?)?;
            let prompt = limited(p, "prompt", MAX_PROMPT)?;
            let reference = p.get("reference").filter(|v| !v.is_null());
            if let Some(x) = reference {
                if x.get("quote")
                    .is_some_and(|q| !q.is_null() && !q.is_string())
                {
                    return Err("所选文字格式无效".to_owned());
                }
                if x.get("page").is_some_and(|p| !p.is_null())
                    && !field(x, "path")?.to_ascii_lowercase().ends_with(".pdf")
                {
                    return Err("只有 PDF 文件可以指定物理页".into());
                }
                valid_ref(root, &m, x)?;
            }
            let selection_proof = if let Some(target) = p.get("correction").filter(|v| !v.is_null())
            {
                if reference.is_none() || p.get("parentId").is_some() || p["roleId"] != "research" {
                    return Err("更正复核需指定一份依据及研究岗位，不支持接力".into());
                }
                if reference
                    .and_then(|r| r["page"].as_u64())
                    .is_none_or(|page| page == 0)
                    || !reference.is_some_and(|r| {
                        r["path"]
                            .as_str()
                            .is_some_and(|path| path.to_ascii_lowercase().ends_with(".pdf"))
                    })
                {
                    return Err("更正依据须指定 PDF 原页".into());
                }
                Some(correction_target(root, &m, target)?)
            } else {
                None
            };
            if p.get("parentId").is_some() {
                limited(p, "parentId", 160)?;
            }
            let mut inherited = if let Some(pid) = p.get("parentId").and_then(Value::as_str) {
                let parent = task(&c, id, pid)?;
                if parent["branchId"] != branch
                    || !matches!(
                        parent["status"].as_str(),
                        Some("review" | "accepted" | "returned")
                    )
                    || parent["output"].as_str().unwrap_or("").is_empty()
                {
                    return Err("接力任务须来自同案同程序已有结果的任务".into());
                }
                if !same_work(&c, &m, &parent)? {
                    return Err("接力结果对应的案卷已变化，请先重跑原任务并复核".into());
                }
                refs(root, &m, &parent)?;
                json!({"output":bounded(parent["output"].as_str().unwrap_or(""),2000),"sources":parent["sources"],"feedback":bounded(parent["feedback"].as_str().unwrap_or(""),MAX_FEEDBACK)})
            } else {
                json!({"output":"","sources":[]})
            };
            inherited["role"] = r.clone();
            let task_id = Uuid::new_v4().to_string();
            let time = now();
            let mut t = json!({"taskId":task_id,"id":id,"branchId":branch,"roleId":r["roleId"],"roleName":r["name"],"prompt":prompt,"status":"queued","revision":1,"matterRevision":m["revision"],"createdAt":time,"updatedAt":time,"output":"","sources":[],"engine":"local","feedback":"","requestId":req});
            if let Some(r) = reference {
                // Quoted text enters the verified result only after reading the exact file.
                t["reference"] = json!({"path":r["path"],"version":r["version"],"page":r["page"]});
            }
            if let Some(target) = p.get("correction").filter(|v| !v.is_null()) {
                t["correction"] = json!({"path":target["path"],"version":target["version"],"quote":target["quote"]});
                t["selectionProof"] = selection_proof.ok_or("工作稿缺少定位")?;
            }
            if let Some(parent) = p.get("parentId") {
                t["parentId"] = parent.clone();
            }
            c.execute_batch("BEGIN IMMEDIATE").map_err(error)?;
            c.execute(
                "INSERT INTO tasks VALUES(?1,?2,?3,?4,?5,?6)",
                params![
                    task_id,
                    req,
                    intent,
                    t.to_string(),
                    reference.map(Value::to_string),
                    inherited.to_string()
                ],
            )
            .map_err(error)?;
            c.execute(
                "INSERT INTO events VALUES(?1,?2,'assign','明确交办')",
                params![task_id, now()],
            )
            .map_err(error)?;
            c.execute_batch("COMMIT").map_err(error)?;
            Ok(t)
        }
        "agent.run" => {
            if let Some(t) = replay(&c, root, p, "run", "生成结果，等待本人复核", "review")?
            {
                if t["engine"] != "local" {
                    return Err("当前任务已由模型执行，请查看最新结果。".into());
                }
                return Ok(t);
            }
            let prep = prepared(&c, root, p)?;
            let out = local_output(&prep)?;
            finish(&c, root, p, &prep.input, &out, "local", None)
        }
        "agent.correction.rebind" => {
            if p["confirm"] != true {
                return Err("请本人确认更换本次依据".into());
            }
            let (mut t, m) = checked_task(&c, root, p, &["review", "returned"])?;
            if t["correction"].is_null() {
                return Err("该任务不是选段更正复核".into());
            }
            let request = format!("agent-accept-{}", field(&t, "taskId")?);
            match ledger(root, "receipt.get", &json!({"requestId":request})) {
                Ok(_) => return Err("原案已有采用回执，请先恢复任务状态，不能更换依据。".into()),
                Err(e) if e == "回执不存在" => {}
                Err(e) => return Err(format!("无法核实原案回执。{e}")),
            }
            correction_target(root, &m, &t["correction"])?;
            let r = p
                .get("reference")
                .filter(|v| v.is_object())
                .ok_or("请选择新版依据")?;
            if r["page"].as_u64().filter(|p| *p > 0).is_none()
                || !field(r, "path")?.to_ascii_lowercase().ends_with(".pdf")
            {
                return Err("请指定 PDF 依据及原页".into());
            }
            valid_ref(root, &m, r)?;
            let excerpt = suitagent_reader::execute(
                root,
                &m,
                "file.excerpt",
                &json!({"id":t["id"],"path":r["path"],"version":r["version"],"page":r["page"]}),
            )?;
            if excerpt["page"] != r["page"] {
                return Err("依据页码不匹配".into());
            }
            let (previous, _) = source(&c, field(&t, "taskId")?)?;
            if previous.as_ref() == Some(r) {
                return Err("所选依据未变化".into());
            }
            let detail = format!(
                "本人更换依据：{} → {}",
                previous.map(|x| x.to_string()).unwrap_or_default(),
                r
            );
            t["reference"] = json!({"path":r["path"],"version":r["version"],"page":r["page"]});
            t["status"] = json!("returned");
            t["feedback"] = json!("本人已确认更换依据，请重新核对本段。");
            bump(&mut t);
            c.execute_batch("BEGIN IMMEDIATE").map_err(error)?;
            c.execute(
                "UPDATE tasks SET data=?1,reference=?2 WHERE id=?3",
                params![t.to_string(), r.to_string(), field(&t, "taskId")?],
            )
            .map_err(error)?;
            c.execute(
                "INSERT INTO events VALUES(?1,?2,'rebind',?3)",
                params![field(&t, "taskId")?, now(), detail],
            )
            .map_err(error)?;
            c.execute_batch("COMMIT").map_err(error)?;
            Ok(t)
        }
        "agent.review" => {
            let action = field(p, "action")?;
            let detail = match p.get("feedback") {
                Some(_) => optional_text(p, "feedback", MAX_FEEDBACK)?,
                None => "",
            };
            let target = match action {
                "return" => "returned",
                "cancel" => "cancelled",
                "accept" => "accepted",
                _ => "",
            };
            if let Some(t) = replay(&c, root, p, action, detail, target)? {
                return Ok(t);
            }
            let (mut t, m) = checked_task(&c, root, p, &["review", "queued", "returned"])?;
            if t["status"] == "review" && action != "accept" {
                let request = format!("agent-accept-{}", field(&t, "taskId")?);
                match ledger(root, "receipt.get", &json!({"requestId":request})) {
                    Ok(_) => return Err("原案已写入该结果，请重新确认采用以恢复任务状态。".into()),
                    Err(e) if e == "回执不存在" => {}
                    Err(e) => return Err(format!("暂无法核实原案回执，请稍后重新核对。{e}")),
                }
            }
            match action {
                "return" => {
                    if t["status"] != "review" {
                        return Err("只有待复核结果可以退回".into());
                    }
                    t["feedback"] = json!(limited(p, "feedback", MAX_FEEDBACK)?);
                    t["status"] = json!("returned");
                }
                "cancel" => {
                    t["status"] = json!("cancelled");
                }
                "accept" => {
                    if t["status"] != "review" {
                        return Err("只有待复核结果可以采用".into());
                    }
                    let request = format!("agent-accept-{}", field(&t, "taskId")?);
                    let note = receipt_text(&t);
                    let receipt = ledger(root, "receipt.get", &json!({"requestId":request}));
                    if let Err(e) = &receipt {
                        if e != "回执不存在" {
                            return Err(format!("无法确认采用回执。{e}"));
                        }
                    }
                    let saved = if let Ok(receipt) = receipt {
                        if receipt["id"] != t["id"] || receipt["op"] != "work.record" {
                            return Err("采用回执不匹配，请人工核对".into());
                        }
                        receipt["result"].clone()
                    } else {
                        current_parent(&c, &t)?;
                        if !same_work(&c, &m, &t)? {
                            return Err("案卷已变化，请退回后重跑并重新复核".into());
                        }
                        refs(root, &m, &t)?;
                        let mut args = json!({"id":t["id"],"branchId":t["branchId"],"revision":m["revision"],"requestId":request,"actor":"我","note":note,"minutes":0});
                        if let Some(first) = t["sources"].as_array().and_then(|s| s.first()) {
                            args["reference"] = first.clone();
                        }
                        ledger(root, "work.record", &args)?
                    };
                    let record = saved["records"]
                        .as_array()
                        .and_then(|rows| rows.iter().find(|r| r["requestId"] == request))
                        .ok_or("采用已写入但回执缺少记录，请人工核对")?;
                    if record["branchId"] != t["branchId"]
                        || record["note"] != note
                        || record["minutes"] != 0
                        || record["actor"] != "我"
                    {
                        return Err("采用回执与原任务不一致，请人工核对".into());
                    }
                    t["recordId"] = record["id"].clone();
                    t["status"] = json!("accepted");
                }
                _ => return Err("未知复核操作".into()),
            }
            bump(&mut t);
            save(&c, &t, action, p["feedback"].as_str().unwrap_or(""))?;
            Ok(t)
        }
        "agent.export" => {
            use base64::{engine::general_purpose::STANDARD, Engine};
            let tracked = exports::request(p)?;
            if let Some(request) = tracked {
                if let Some(existing) = exports::replay(&c, root, p, request)? {
                    return Ok(existing);
                }
            }
            let (t, m) = checked_task(&c, root, p, &["accepted"])?;
            current_parent(&c, &t)?;
            if !same_work(&c, &m, &t)? {
                return Err("案卷已变化，不能直接生成工作稿。请根据最新案情重新交办。".into());
            }
            refs(root, &m, &t)?;
            let receipt = receipt_text(&t);
            let request = format!("agent-accept-{}", field(&t, "taskId")?);
            if !m["records"].as_array().is_some_and(|rows| {
                rows.iter().any(|r| {
                    r["id"] == t["recordId"]
                        && r["requestId"] == request
                        && r["branchId"] == t["branchId"]
                        && r["note"] == receipt
                })
            }) {
                return Err("未找到匹配的采用记录，请核对原案。".into());
            }
            let subtitle = format!("{} · 内部工作稿 · 待律师复核", field(&t, "roleName")?);
            let goal = format!("交办事项　{}", field(&t, "prompt")?);
            let footer = format!(
                "内部记录　{}　采用于 {}",
                field(&t, "recordId")?,
                field(&t, "updatedAt")?
            );
            let mut lines = vec![field(&m, "name")?, subtitle.as_str()];
            lines.extend(goal.lines());
            lines.extend(receipt.lines());
            lines.push(&footer);
            let bytes = super::sample_doc::working_doc(&lines)?;
            if let Some(request) = tracked {
                return exports::create(&c, root, &m, &t, p, request, &bytes);
            }
            // doc.create always uses exclusive creation and rejects links or paths outside the matter.
            suitagent_editor::execute(
                root,
                &m,
                "doc.create",
                &json!({"id":t["id"],"path":field(p,"path")?,"base64":STANDARD.encode(bytes)}),
            )
        }
        "agent.history" => {
            let t = task(&c, field(p, "id")?, field(p, "taskId")?)?;
            matter(root, field(&t, "id")?, None)?;
            let mut s = c
                .prepare("SELECT at,action,detail FROM events WHERE task_id=?1 ORDER BY rowid")
                .map_err(error)?;
            let events=s.query_map([field(&t,"taskId")?],|r|Ok(json!({"at":r.get::<_,String>(0)?,"action":r.get::<_,String>(1)?,"detail":r.get::<_,String>(2)?}))).map_err(error)?.collect::<Result<Vec<_>,_>>().map_err(error)?;
            let mut outcomes = c
                .prepare(
                    "SELECT data FROM outcomes WHERE task_id=?1 ORDER BY revision DESC LIMIT 50",
                )
                .map_err(error)?;
            let runs = outcomes
                .query_map([field(&t, "taskId")?], |r| r.get::<_, String>(0))
                .map_err(error)?
                .map(|j| parse(j.map_err(error)?))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(json!({"events":events,"runs":runs}))
        }
        _ => Err("不支持的助理操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    fn setup() -> (tempfile::TempDir, Value) {
        let dir = tempfile::tempdir().unwrap();
        let m=ledger(dir.path(),"matter.create",&json!({"name":"虚构案","client":"虚构","kind":"诉讼","branchName":"一审","requestId":"create","actor":"我"})).unwrap();
        (dir, m)
    }
    fn assign(root: &Path, m: &Value, req: &str, role: &str, reference: Option<Value>) -> Value {
        let mut p = json!({"id":m["id"],"branchId":m["branches"][0]["id"],"roleId":role,"prompt":"核对付款事实","requestId":req});
        if let Some(r) = reference {
            p["reference"] = r;
        }
        execute(root, "agent.assign", &p).unwrap()
    }
    fn call(root: &Path, op: &str, t: &Value, extra: Value) -> Reply {
        let mut p = json!({"id":t["id"],"taskId":t["taskId"],"revision":t["revision"]});
        for (k, v) in extra.as_object().unwrap() {
            p[k] = v.clone();
        }
        execute(root, op, &p)
    }
    #[test]
    fn agents_accept_retry_and_branch_invariants() {
        let (dir, m) = setup();
        let root = dir.path();
        let t = assign(root, &m, "one", "manager", None);
        let again = assign(root, &m, "one", "manager", None);
        assert_eq!(t, again);
        let review = call(root, "agent.run", &t, json!({})).unwrap();
        let accepted = call(root, "agent.review", &review, json!({"action":"accept"})).unwrap();
        assert_eq!(accepted["status"], "accepted");
        assert_eq!(
            accepted,
            call(root, "agent.review", &review, json!({"action":"accept"})).unwrap()
        );
        let new = ledger(root, "matter.get", &json!({"id":m["id"]})).unwrap();
        assert_eq!(new["records"].as_array().unwrap().len(), 1);
        assert_eq!(new["records"][0]["minutes"], 0);
        assert_eq!(new["branches"], m["branches"]);
        assert!(execute(
            root,
            "agent.history",
            &json!({"id":"wrong","taskId":t["taskId"]})
        )
        .is_err());
    }
    #[test]
    fn agents_stale_source_and_return() {
        let (dir, m) = setup();
        let root = dir.path();
        let path = Path::new(m["path"].as_str().unwrap()).join("材料.txt");
        fs::write(&path, "虚构付款：100元。\n待核付款日期。").unwrap();
        let version = format!("sha256:{:x}", Sha256::digest(fs::read(&path).unwrap()));
        let t = assign(
            root,
            &m,
            "two",
            "research",
            Some(json!({"path":"材料.txt","version":version})),
        );
        let review = call(root, "agent.run", &t, json!({})).unwrap();
        assert!(review["output"].as_str().unwrap().contains("虚构付款"));
        fs::write(&path, "已变更").unwrap();
        assert!(call(root, "agent.review", &review, json!({"action":"accept"})).is_err());
        let returned = call(
            root,
            "agent.review",
            &review,
            json!({"action":"return","feedback":"重新核对"}),
        )
        .unwrap();
        let rerun = call(root, "agent.run", &returned, json!({})).unwrap();
        assert!(rerun["output"].as_str().unwrap().contains("材料已换版"));
        assert!(!rerun["output"]
            .as_str()
            .unwrap()
            .contains("虚构付款：100元"));
        assert_ne!(
            rerun["sources"][0]["version"],
            review["sources"][0]["version"]
        );
    }
    #[test]
    fn agents_model_snapshot_and_handoff() {
        let (dir, m) = setup();
        let root = dir.path();
        let t = assign(root, &m, "three", "writer", None);
        let p = json!({"id":t["id"],"taskId":t["taskId"],"revision":t["revision"],"model":"test"});
        let input = model_input(root, &p).unwrap();
        let review = model_finish(root, &p, &input, "虚构草稿", "test").unwrap();
        assert_eq!(review["engine"], "ollama/test");
        assert_eq!(
            model_finish(root, &p, &input, "虚构草稿", "test").unwrap(),
            review
        );
        assert!(model_finish(root, &p, &input, "重复", "test").is_err());
        let hand=execute(root,"agent.assign",&json!({"id":m["id"],"branchId":m["branches"][0]["id"],"roleId":"research","prompt":"继续核对","requestId":"four","parentId":review["taskId"]})).unwrap();
        let result = call(root, "agent.run", &hand, json!({})).unwrap();
        assert_eq!(result["status"], "review");
    }
    #[test]
    fn agents_matter_revision_rejected_and_cancelled() {
        let (dir, m) = setup();
        let root = dir.path();
        let t = assign(root, &m, "five", "manager", None);
        let review = call(root, "agent.run", &t, json!({})).unwrap();
        ledger(root,"branch.update",&json!({"id":m["id"],"branchId":m["branches"][0]["id"],"revision":1,"requestId":"change","actor":"我","next":"补充"})).unwrap();
        assert!(call(root, "agent.review", &review, json!({"action":"accept"})).is_err());
        let cancelled = call(root, "agent.review", &review, json!({"action":"cancel"})).unwrap();
        assert!(call(root, "agent.run", &cancelled, json!({})).is_err());
    }
    #[test]
    fn agents_research_source_and_role_version() {
        let (dir, m) = setup();
        let root = dir.path();
        let path = Path::new(m["path"].as_str().unwrap()).join("来源.txt");
        fs::write(
            &path,
            "无关句。\n付款日期为虚构的六月一日。\n这是另一句。\n",
        )
        .unwrap();
        let version = format!("sha256:{:x}", Sha256::digest(fs::read(&path).unwrap()));
        let t = assign(
            root,
            &m,
            "reference",
            "research",
            Some(json!({"path":"来源.txt","version":version,"quote":"客户端伪造"})),
        );
        execute(
            root,
            "agent.role",
            &json!({"roleId":"research","name":"更名研究","instruction":"后续偏好","revision":1}),
        )
        .unwrap();
        let result = call(root, "agent.run", &t, json!({})).unwrap();
        let out = result["output"].as_str().unwrap();
        assert!(out.contains("付款日期为虚构的六月一日"));
        assert!(out.contains("命中"));
        assert!(out.contains("版本 1"));
        assert!(!out.contains("客户端伪造"));
        assert!(!out.contains("仅依据所给信息"));
        assert!(result["sources"][0]["quote"]
            .as_str()
            .unwrap()
            .contains("付款"));
        assert!(result["sources"][0]["page"].is_null());
        assert_eq!(call(root, "agent.run", &t, json!({})).unwrap(), result);
        let history = execute(
            root,
            "agent.history",
            &json!({"id":t["id"],"taskId":t["taskId"]}),
        )
        .unwrap();
        assert_eq!(history["events"].as_array().unwrap().len(), 2);
    }
    #[test]
    fn agents_roles_action_handoff_and_returns_are_bounded() {
        let (dir, m) = setup();
        let root = dir.path();
        let changed=ledger(root,"branch.update",&json!({"id":m["id"],"branchId":m["branches"][0]["id"],"revision":1,"requestId":"plan","actor":"我","next":"发送询证","blocker":"缺少凭据","due":"2000-01-01"})).unwrap();
        let other = assign(root, &changed, "pending", "research", None);
        let manager = assign(root, &changed, "manager", "manager", None);
        let a = call(root, "agent.run", &manager, json!({})).unwrap();
        let out = a["output"].as_str().unwrap();
        assert!(out.contains("缺少凭据"));
        assert!(out.contains("发送询证"));
        assert!(out.contains("已过期"));
        // The live queue may have changed by the time this report is reviewed.
        assert!(!out.contains("待执行"));
        assert!(out.contains("补充经办人"));
        let previous = call(root, "agent.run", &other, json!({})).unwrap();
        let writer=execute(root,"agent.assign",&json!({"id":changed["id"],"branchId":changed["branches"][0]["id"],"roleId":"writer","prompt":"起草询证提纲","requestId":"writer","parentId":previous["taskId"]})).unwrap();
        let mut draft = call(root, "agent.run", &writer, json!({})).unwrap();
        assert!(draft["output"].as_str().unwrap().contains("接力意见"));
        for _ in 0..8 {
            let returned = call(
                root,
                "agent.review",
                &draft,
                json!({"action":"return","feedback":"补充日期"}),
            )
            .unwrap();
            assert_eq!(
                call(
                    root,
                    "agent.review",
                    &draft,
                    json!({"action":"return","feedback":"补充日期"})
                )
                .unwrap(),
                returned
            );
            draft = call(root, "agent.run", &returned, json!({})).unwrap();
            assert!(draft["output"].as_str().unwrap().len() < 10000);
            assert!(draft["output"].as_str().unwrap().contains("补充日期"));
        }
    }
    #[test]
    fn agents_length_cross_case_and_stale_handoff() {
        let (dir, m) = setup();
        let root = dir.path();
        let t = assign(root, &m, "cross", "research", None);
        let result = call(root, "agent.run", &t, json!({})).unwrap();
        assert!(execute(root,"agent.assign",&json!({"id":m["id"],"branchId":"other","roleId":"writer","prompt":"x","requestId":"bad","parentId":t["taskId"]})).is_err());
        assert!(execute(root,"agent.assign",&json!({"id":m["id"],"branchId":m["branches"][0]["id"],"roleId":"writer","prompt":"x".repeat(2001),"requestId":"long"})).is_err());
        ledger(root,"branch.update",&json!({"id":m["id"],"branchId":m["branches"][0]["id"],"revision":1,"requestId":"move","actor":"我","next":"已改变"})).unwrap();
        assert!(execute(root,"agent.assign",&json!({"id":m["id"],"branchId":m["branches"][0]["id"],"roleId":"writer","prompt":"继续","requestId":"stale","parentId":result["taskId"]})).is_err());
    }
    #[test]
    fn receipt_interruption_cannot_turn_into_a_return_or_cancel() {
        let (dir, m) = setup();
        let root = dir.path();
        let review = call(
            root,
            "agent.run",
            &assign(root, &m, "interrupt", "manager", None),
            json!({}),
        )
        .unwrap();
        let accepted = call(root, "agent.review", &review, json!({"action":"accept"})).unwrap();
        // Simulate losing the task-side transaction after a successful ledger commit.
        let c = db(root).unwrap();
        c.execute(
            "UPDATE tasks SET data=?1 WHERE id=?2",
            params![review.to_string(), review["taskId"].as_str().unwrap()],
        )
        .unwrap();
        c.execute("DELETE FROM events WHERE action='accept'", [])
            .unwrap();
        drop(c);
        assert!(call(root, "agent.review", &review, json!({"action":"cancel"})).is_err());
        assert!(call(
            root,
            "agent.review",
            &review,
            json!({"action":"return","feedback":"撤回"})
        )
        .is_err());
        let restored = call(root, "agent.review", &review, json!({"action":"accept"})).unwrap();
        assert_eq!(restored["recordId"], accepted["recordId"]);
        assert_eq!(
            ledger(root, "matter.get", &json!({"id":m["id"]})).unwrap()["records"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    #[test]
    fn matching_engine_can_recover_the_result_without_network() {
        let (dir, m) = setup();
        let root = dir.path();
        let t = assign(root, &m, "replay-model", "manager", None);
        let mut p = json!({"id":m["id"],"taskId":t["taskId"],"revision":1,"model":"demo:1","modelDigest":"one","confirm":true});
        let input = model_input(root, &p).unwrap();
        p["sourceStamp"] = input["sourceStamp"].clone();
        assert_eq!(model_retry(root, &p).unwrap(), None);
        let saved = model_finish(root, &p, &input, "内部模拟结果", "demo:1").unwrap();
        let ws =
            crate::Workspace::new(root.to_path_buf(), false, Some(root.to_path_buf())).unwrap();
        assert_eq!(
            ws.call(&crate::Identity::Owner, "agent.generate", p.clone())
                .unwrap(),
            saved
        );
        assert!(execute(root, "agent.run", &p).is_err());
        for field in ["model", "sourceStamp", "modelDigest"] {
            let mut wrong = p.clone();
            wrong[field] = json!("other");
            assert!(model_retry(root, &wrong).is_err());
        }
    }
    fn synthetic_pdf() -> Vec<u8> {
        let stream1 = "BT /F1 12 Tf 36 700 Td (payment first) Tj ET";
        let stream2 = "BT /F1 12 Tf 36 700 Td (payment second) Tj ET";
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".to_string(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>".to_string(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>".to_string(),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
            format!("<< /Length {} >>\nstream\n{}\nendstream",stream1.len(),stream1),
            format!("<< /Length {} >>\nstream\n{}\nendstream",stream2.len(),stream2),
        ];
        let mut pdf = b"%PDF-1.4\n".to_vec();
        let mut offsets = vec![0];
        for (i, obj) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, obj).as_bytes());
        }
        let xref = pdf.len();
        pdf.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes(),
        );
        for offset in offsets.iter().skip(1) {
            pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
                offsets.len(),
                xref
            )
            .as_bytes(),
        );
        pdf
    }
    #[test]
    fn agents_pdf_adapter_page_contract() {
        let (dir, m) = setup();
        let root = dir.path();
        let file = Path::new(m["path"].as_str().unwrap()).join("样本.pdf");
        fs::write(&file, synthetic_pdf()).unwrap();
        let version = format!("sha256:{:x}", Sha256::digest(fs::read(&file).unwrap()));
        let t = execute(root,"agent.assign",&json!({"id":m["id"],"branchId":m["branches"][0]["id"],"roleId":"research","prompt":"payment","requestId":"pdf","reference":{"path":"样本.pdf","version":version,"page":2,"quote":"伪造"}})).unwrap();
        let result = call(root, "agent.run", &t, json!({})).unwrap();
        assert_eq!(result["sources"][0]["page"], 2);
        assert!(result["output"].as_str().unwrap().contains("第2页"));
        assert!(result["sources"][0]["quote"]
            .as_str()
            .unwrap()
            .contains("payment"));
        assert!(!result["output"].as_str().unwrap().contains("伪造"));
        let default = assign(
            root,
            &m,
            "pdf-default",
            "research",
            Some(json!({"path":"样本.pdf","version":version})),
        );
        let result = call(root, "agent.run", &default, json!({})).unwrap();
        assert_eq!(result["sources"][0]["page"], 1);
        let invalid = assign(
            root,
            &m,
            "pdf-bad",
            "research",
            Some(json!({"path":"样本.pdf","version":version,"page":3})),
        );
        assert!(call(root, "agent.run", &invalid, json!({})).is_err());
    }
    #[test]
    fn agents_hit_in_long_line_and_unrelated_case_hidden() {
        let text = format!("{}付款记录存在", "无".repeat(700));
        let found = find_passages(&text, "核对付款");
        assert!(found[0].text.contains("付款"));
        let (dir, m) = setup();
        let root = dir.path();
        let hidden=ledger(root,"matter.create",&json!({"name":"另一虚构案","client":"","kind":"诉讼","branchName":"二审","requestId":"second","actor":"我"})).unwrap();
        let t = assign(root, &hidden, "hidden", "manager", None);
        let visible = assign(root, &m, "visible", "manager", None);
        assert!(execute(
            root,
            "agent.history",
            &json!({"id":m["id"],"taskId":t["taskId"]})
        )
        .is_err());
        ledger(root,"matter.update",&json!({"id":hidden["id"],"revision":1,"requestId":"archive","actor":"我","status":"archived"})).unwrap();
        let list = execute(root, "agent.list", &json!({})).unwrap();
        assert_eq!(list["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(list["tasks"][0]["taskId"], visible["taskId"]);
        assert!(call(root, "agent.run", &t, json!({})).is_err());
    }
}
