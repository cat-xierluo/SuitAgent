//! Workspace-local project sheets. Call only under the workspace writer gate and
//! after owner authorization; this module never changes a matter's contents.
mod batch;
mod export;
mod reports;
use super::Reply;
use chrono::{NaiveDate, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::Path,
    time::Duration,
};
use uuid::Uuid;

const MAX_BYTES: usize = 6 * 1024 * 1024;
const MAX_ROWS: usize = 3000;
const MAX_FIELDS: usize = 80;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    id: String,
    name: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    options: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    required: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hidden: Option<bool>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Row {
    id: String,
    code: String,
    name: String,
    matter_id: String,
    values: BTreeMap<String, String>,
    closed: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Project {
    id: String,
    revision: u64,
    name: String,
    client: String,
    kind: String,
    category: String,
    fields: Vec<Field>,
    rows: Vec<Row>,
    updated_at: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    request_id: String,
    name: String,
    client: String,
    kind: String,
    category: String,
    fields: Vec<Field>,
    rows: Vec<Row>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Save {
    request_id: String,
    #[serde(flatten)]
    project: Project,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Patch {
    id: String,
    revision: u64,
    request_id: String,
    row_id: String,
    values: BTreeMap<String, String>,
    closed: Option<bool>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
fn text(s: &str, max: usize, nonempty: bool) -> bool {
    s.len() <= max
        && (!nonempty || !s.trim().is_empty())
        && !s.chars().any(|c| c.is_control() && c != '\n' && c != '\t')
}
fn req(s: &str) -> Result<(), String> {
    if !text(s, 160, true) || s.chars().any(char::is_control) {
        Err("请求号无效".into())
    } else {
        Ok(())
    }
}
fn decimal(s: &str, money: bool) -> bool {
    let s = s.strip_prefix('-').unwrap_or(s);
    let mut parts = s.split('.');
    let whole = parts.next().unwrap_or("");
    let fraction = parts.next();
    !whole.is_empty()
        && whole.bytes().all(|b| b.is_ascii_digit())
        && parts.next().is_none()
        && fraction
            .map(|v| {
                !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()) && (!money || v.len() <= 2)
            })
            .unwrap_or(true)
}
fn valid_date(s: &str) -> bool {
    s.len() == 10
        && s.as_bytes()[4] == b'-'
        && s.as_bytes()[7] == b'-'
        && s.bytes()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
        && NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
}
fn validate(p: &Project) -> Result<(), String> {
    if !id(&p.id)
        || p.revision == 0
        || !text(&p.name, 1024, true)
        || !text(&p.client, 1024, false)
        || !text(&p.category, 1024, false)
        || !matches!(p.kind.as_str(), "" | "诉讼" | "非诉")
    {
        return Err("项目基本信息无效".into());
    }
    if p.fields.len() > MAX_FIELDS
        || p.rows.len() > MAX_ROWS
        || serde_json::to_vec(p).map_err(err)?.len() > MAX_BYTES
    {
        return Err("项目超出容量上限（3000 行、80 列、6 MiB）".into());
    }
    let mut fields = HashMap::new();
    let mut names = HashSet::new();
    for f in &p.fields {
        if !names.insert(f.name.trim()) {
            return Err("字段名称重复，请分别命名".into());
        }
        if !id(&f.id) || !text(&f.name, 512, true) || fields.insert(f.id.as_str(), f).is_some() {
            return Err("字段 ID 重复或字段信息无效".into());
        }
        if !matches!(
            f.kind.as_str(),
            "text" | "number" | "money" | "date" | "select" | "node"
        ) || (f.kind != "node" && f.required.is_some())
        {
            return Err(format!("字段 {} 类型或必经规则无效", f.name));
        }
        if f.kind == "select" {
            let options = f.options.as_ref().ok_or("选项字段缺少选项")?;
            let mut seen = HashSet::new();
            if options.len() > 500
                || options
                    .iter()
                    .any(|o| !text(o, 1024, true) || !seen.insert(o))
            {
                return Err("选项无效或重复".into());
            }
        } else if f.options.is_some() {
            return Err("只有选项字段可以设置选项".into());
        }
    }
    let mut ids = HashSet::new();
    let mut codes = HashSet::new();
    for r in &p.rows {
        if !id(&r.id)
            || !ids.insert(&r.id)
            || !text(&r.code, 512, true)
            || !codes.insert(&r.code)
            || !text(&r.name, 1024, true)
            || (!r.matter_id.is_empty() && !id(&r.matter_id))
        {
            return Err("行 ID、编号或名称无效，或编号重复".into());
        }
        for (k, v) in &r.values {
            let f = fields.get(k.as_str()).ok_or("行含未知字段 ID")?;
            if !text(v, 16384, false) {
                return Err("字段值过长或包含控制字符".into());
            }
            if !v.is_empty()
                && !match f.kind.as_str() {
                    "text" => true,
                    "number" => decimal(v, false),
                    "money" => decimal(v, true),
                    "date" => valid_date(v),
                    "select" => f.options.as_ref().is_some_and(|o| o.contains(v)),
                    "node" => v == "done",
                    _ => false,
                }
            {
                return Err(format!("行 {} 的字段 {} 值无效", r.code, f.name));
            }
        }
        if r.closed
            && p.fields.iter().any(|f| {
                f.kind == "node"
                    && f.required == Some(true)
                    && r.values.get(&f.id).map(String::as_str) != Some("done")
            })
        {
            return Err(format!("行 {} 尚有必经节点未完成", r.code));
        }
    }
    Ok(())
}
fn evolution(old: &Project, new: &Project) -> Result<(), String> {
    let fields: HashMap<_, _> = new.fields.iter().map(|f| (&f.id, f)).collect();
    let rows: HashMap<_, _> = new.rows.iter().map(|r| (&r.id, r)).collect();
    for f in &old.fields {
        let next = fields.get(&f.id).ok_or("不能删除已有字段，请隐藏")?;
        if f.kind != next.kind {
            return Err("不能更改已有字段类型，请新建字段并隐藏旧字段".into());
        }
    }
    for r in &old.rows {
        let next = rows.get(&r.id).ok_or("不能删除已有行")?;
        if r.closed
            && (r.code != next.code
                || r.name != next.name
                || r.matter_id != next.matter_id
                || r.values != next.values)
        {
            return Err(format!("行 {} 已办结，修改内容前请先重开并保存", r.code));
        }
    }
    if old.rows.iter().any(|r| r.closed) {
        let required = |p: &Project| {
            p.fields
                .iter()
                .filter(|f| f.kind == "node" && f.required == Some(true))
                .map(|f| f.id.clone())
                .collect::<HashSet<_>>()
        };
        if required(old) != required(new) {
            return Err("修改必经规则前请先重开已办结的行并保存".into());
        }
    }
    Ok(())
}
// New links must be verifiable. A known folder may be temporarily offline.
fn links(root: &Path, p: &Project, previous: Option<&Project>) -> Result<(), String> {
    let existing: HashMap<_, _> = previous
        .into_iter()
        .flat_map(|p| &p.rows)
        .map(|r| (&r.id, &r.matter_id))
        .collect();
    let mut seen = HashSet::new();
    for r in &p.rows {
        if r.matter_id.is_empty()
            || existing.get(&r.id).copied() == Some(&r.matter_id)
            || !seen.insert(&r.matter_id)
        {
            continue;
        }
        let matter = suitagent_ledger::execute(root, "matter.files", &json!({"id":r.matter_id}))
            .map_err(|e| format!("关联案卷不可核验: {e}"))?;
        if matter["id"].as_str() != Some(&r.matter_id)
            || matter
                .get("error")
                .is_some_and(|v| !v.is_null() && v.as_str() != Some("案卷目录或台账只读"))
        {
            return Err("关联案卷不可读或尚未核验".into());
        }
    }
    Ok(())
}
fn safe_db(root: &Path) -> Result<Connection, String> {
    let md = fs::symlink_metadata(root).map_err(err)?;
    if !md.is_dir() || md.file_type().is_symlink() {
        return Err("工作区目录无效或为链接".into());
    }
    let canonical_root = fs::canonicalize(root).map_err(err)?;
    let root = canonical_root.as_path();
    // SQLite may open any of these itself. Refuse pre-existing links and non-files.
    for name in [
        "projects.sqlite",
        "projects.sqlite-journal",
        "projects.sqlite-wal",
        "projects.sqlite-shm",
    ] {
        match fs::symlink_metadata(root.join(name)) {
            Ok(m) if m.file_type().is_symlink() || !m.is_file() => {
                return Err("项目数据库或日志不是普通文件".into())
            }
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(err(e)),
        }
    }
    let path = root.join("projects.sqlite");
    if !path.exists() {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&path) {
            Ok(f) => f.sync_all().map_err(err)?,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err("项目数据库创建冲突，请重试".into())
            }
            Err(e) => return Err(err(e)),
        }
    }
    let c = Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(err)?;
    c.busy_timeout(Duration::from_secs(20)).map_err(err)?;
    c.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS receipts (request_id TEXT PRIMARY KEY, op TEXT NOT NULL, intent TEXT NOT NULL, result TEXT NOT NULL);").map_err(err)?;
    Ok(c)
}
fn get(c: &Connection, id: &str) -> Result<Project, String> {
    if !self::id(id) {
        return Err("项目 ID 无效".into());
    }
    let body: String = c
        .query_row("SELECT body FROM projects WHERE id=?1", [id], |r| r.get(0))
        .optional()
        .map_err(err)?
        .ok_or("项目不存在")?;
    serde_json::from_str(&body).map_err(err)
}
fn summary(p: &Project) -> Value {
    json!({"id":p.id,"name":p.name,"revision":p.revision,"client":p.client,"kind":p.kind,"category":p.category,"updatedAt":p.updated_at,"rowCount":p.rows.len(),"missingCount":p.rows.iter().filter(|r| r.matter_id.is_empty()).count(),"closedCount":p.rows.iter().filter(|r| r.closed).count()})
}
fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Errors are returned as Chinese messages. `save` uses the complete last-read
/// project and `patch` merges only supplied values into one existing row. Each
/// write requires a unique requestId; identical retries return the original result.
pub(crate) fn execute(root: &Path, op: &str, p: &Value) -> Reply {
    if !p.is_object() || serde_json::to_vec(p).map_err(err)?.len() > MAX_BYTES + 8192 {
        return Err("参数无效或超出容量上限".into());
    }
    let mut c = safe_db(root)?;
    match op {
        "project.list" => {
            if p.as_object().is_some_and(|o| !o.is_empty()) {
                return Err("列表参数必须为空".into());
            }
            let mut stmt = c
                .prepare("SELECT body FROM projects ORDER BY rowid DESC")
                .map_err(err)?;
            let bodies = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(err)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(err)?;
            let mut out = Vec::with_capacity(bodies.len());
            for body in bodies {
                let project: Project = serde_json::from_str(&body).map_err(err)?;
                out.push(summary(&project));
            }
            return Ok(json!(out));
        }
        "project.batch.preview" => {
            let input: batch::Batch = serde_json::from_value(p.clone()).map_err(err)?;
            if input.request_id.is_some() {
                return Err("预览不接受请求号".into());
            }
            c.execute_batch("CREATE TABLE IF NOT EXISTS batch_previews (id TEXT PRIMARY KEY, selection TEXT NOT NULL)").map_err(err)?;
            let tx = c
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(err)?;
            let old = get(&tx, &input.id)?;
            let (_, mut preview) = batch::prepare(&old, &input)?;
            let preview_id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO batch_previews(id,selection) VALUES(?1,?2)",
                params![preview_id, serde_json::to_string(p).map_err(err)?],
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
            preview["previewId"] = json!(preview_id);
            return Ok(preview);
        }
        "project.export" => return export::write(&c, p),
        op if op.starts_with("project.report.") => return reports::execute(root, &mut c, op, p),
        "project.get" => {
            let obj = p.as_object().unwrap();
            if obj.len() != 1 {
                return Err("读取参数无效".into());
            }
            return serde_json::to_value(get(&c, p["id"].as_str().ok_or("缺少项目 ID")?)?)
                .map_err(err);
        }
        "project.create" | "project.save" | "project.patch" | "project.batch.apply" => (),
        _ => return Err(format!("未知操作: {op}")),
    }
    if op == "project.batch.apply" {
        c.execute_batch("CREATE TABLE IF NOT EXISTS batch_previews (id TEXT PRIMARY KEY, selection TEXT NOT NULL)").map_err(err)?;
    }
    let request = p["requestId"].as_str().ok_or("缺少请求号")?;
    req(request)?;
    let intent = serde_json::to_string(p).map_err(err)?;
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let receipt: Option<(String, String, String)> = tx
        .query_row(
            "SELECT op,intent,result FROM receipts WHERE request_id=?1",
            [request],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(err)?;
    if let Some((old_op, old_intent, result)) = receipt {
        if old_op != op || old_intent != intent {
            return Err("请求号已用于不同操作或参数".into());
        }
        return serde_json::from_str(&result).map_err(err);
    }
    let mut previous = None;
    let project = match op {
        "project.create" => {
            let v: Create = serde_json::from_value(p.clone()).map_err(err)?;
            req(&v.request_id)?;
            Project {
                id: Uuid::new_v4().to_string(),
                revision: 1,
                name: v.name,
                client: v.client,
                kind: v.kind,
                category: v.category,
                fields: v.fields,
                rows: v.rows,
                updated_at: now(),
            }
        }
        "project.save" => {
            let v: Save = serde_json::from_value(p.clone()).map_err(err)?;
            req(&v.request_id)?;
            let old = get(&tx, &v.project.id)?;
            if old.revision != v.project.revision {
                return Err("项目已被修改，请重新读取后再保存".into());
            }
            if old.updated_at != v.project.updated_at {
                return Err("项目更新时间与读取版本不一致".into());
            }
            evolution(&old, &v.project)?;
            let revision = old.revision.checked_add(1).ok_or("项目版本溢出")?;
            previous = Some(old);
            Project {
                revision,
                updated_at: now(),
                ..v.project
            }
        }
        "project.batch.apply" => {
            let v: batch::Apply = serde_json::from_value(p.clone()).map_err(err)?;
            req(&v.request_id)?;
            if !id(&v.preview_id) {
                return Err("预览 ID 无效".into());
            }
            let selection: String = tx
                .query_row(
                    "SELECT selection FROM batch_previews WHERE id=?1",
                    [&v.preview_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(err)?
                .ok_or("预览不存在，请重新预览")?;
            let input: batch::Batch = serde_json::from_str(&selection).map_err(err)?;
            let old = get(&tx, &input.id)?;
            let (mut new, _) = batch::prepare(&old, &input)?;
            new.revision = old.revision.checked_add(1).ok_or("项目版本溢出")?;
            new.updated_at = now();
            previous = Some(old);
            new
        }
        _ => {
            let v: Patch = serde_json::from_value(p.clone()).map_err(err)?;
            req(&v.request_id)?;
            let old = get(&tx, &v.id)?;
            if old.revision != v.revision {
                return Err("项目已被修改，请重新读取后再保存".into());
            }
            let mut new = old.clone();
            let row = new
                .rows
                .iter_mut()
                .find(|r| r.id == v.row_id)
                .ok_or("项目行不存在")?;
            for (k, value) in v.values {
                row.values.insert(k, value);
            }
            if let Some(closed) = v.closed {
                row.closed = closed;
            }
            evolution(&old, &new)?;
            new.revision = old.revision.checked_add(1).ok_or("项目版本溢出")?;
            new.updated_at = now();
            previous = Some(old);
            new
        }
    };
    validate(&project)?;
    links(root, &project, previous.as_ref())?;
    let body = serde_json::to_string(&project).map_err(err)?;
    if op == "project.create" {
        tx.execute(
            "INSERT INTO projects(id,revision,body) VALUES(?1,?2,?3)",
            params![project.id, project.revision, body],
        )
        .map_err(err)?;
    } else {
        let changed = tx
            .execute(
                "UPDATE projects SET revision=?1,body=?2 WHERE id=?3 AND revision=?4",
                params![project.revision, body, project.id, project.revision - 1],
            )
            .map_err(err)?;
        if changed != 1 {
            return Err("项目版本冲突，请重新读取".into());
        }
    }
    tx.execute(
        "INSERT INTO receipts(request_id,op,intent,result) VALUES(?1,?2,?3,?4)",
        params![request, op, intent, body],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    serde_json::to_value(project).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;
    fn fixture() -> Value {
        json!({"requestId":"create-1","name":"虚构专项","client":"甲","kind":"诉讼","category":"测试","fields":[{"id":"node1","name":"必经","type":"node","required":true},{"id":"amount","name":"金额","type":"money"},{"id":"date","name":"日期","type":"date"},{"id":"choice","name":"选项","type":"select","options":["甲","乙"]}],"rows":[{"id":"r1","code":"A1","name":"缺卷行","matterId":"","values":{"node1":"done","amount":"0"},"closed":true},{"id":"r2","code":"A2","name":"第二行","matterId":"","values":{},"closed":false}]})
    }
    fn setup() -> (TempDir, Value) {
        let d = tempfile::tempdir().unwrap();
        let v = execute(d.path(), "project.create", &fixture()).unwrap();
        (d, v)
    }
    fn save(d: &Path, v: &Value, request: &str) -> Reply {
        let mut p = v.clone();
        p["requestId"] = json!(request);
        execute(d, "project.save", &p)
    }
    #[test]
    fn retry_cas_and_roundtrip() {
        let (d, p) = setup();
        assert_eq!(execute(d.path(), "project.create", &fixture()).unwrap(), p);
        let mut conflicting = fixture();
        conflicting["name"] = json!("另一项");
        assert!(execute(d.path(), "project.create", &conflicting).is_err());
        let list = execute(d.path(), "project.list", &json!({})).unwrap();
        assert_eq!(list[0]["missingCount"], 2);
        assert_eq!(list[0]["closedCount"], 1);
        let mut changed = p.clone();
        changed["name"] = json!("更新");
        let saved = save(d.path(), &changed, "save-1").unwrap();
        assert_eq!(saved["revision"], 2);
        assert_eq!(save(d.path(), &changed, "save-1").unwrap(), saved);
        assert!(save(d.path(), &changed, "save-stale").is_err());
        assert_eq!(
            execute(d.path(), "project.get", &json!({"id":p["id"]})).unwrap(),
            saved
        );
    }
    #[test]
    fn closed_rule_requires_separate_reopen_and_preserves_rows_fields() {
        let (d, p) = setup();
        let mut q = p.clone();
        q["fields"][0]["required"] = json!(false);
        assert!(save(d.path(), &q, "rule").is_err());
        q["rows"][0]["closed"] = json!(false);
        assert!(save(d.path(), &q, "reopen-and-change").is_err());
        let patch = json!({"id":p["id"],"revision":1,"requestId":"reopen","rowId":"r1","values":{},"closed":false});
        let opened = execute(d.path(), "project.patch", &patch).unwrap();
        let mut q = opened.clone();
        q["fields"][0]["required"] = json!(false);
        q["rows"][0]["values"]["node1"] = json!("");
        let updated = save(d.path(), &q, "rule-after").unwrap();
        let mut deleted = updated.clone();
        deleted["rows"].as_array_mut().unwrap().remove(0);
        assert!(save(d.path(), &deleted, "delete-row").is_err());
        let mut deleted = updated.clone();
        deleted["fields"].as_array_mut().unwrap().remove(0);
        assert!(save(d.path(), &deleted, "delete-field").is_err());
        let mut invalid = opened.clone();
        invalid["rows"][1]["closed"] = json!(true);
        assert!(save(d.path(), &invalid, "close-incomplete").is_err());
    }
    #[test]
    fn typed_values_and_patch() {
        let (d, p) = setup();
        for (key, value) in [
            ("amount", "1.234"),
            ("amount", "1,000"),
            ("date", "2025-02-29"),
            ("choice", "丙"),
            ("node1", "yes"),
            ("unknown", "x"),
        ] {
            let patch = json!({"id":p["id"],"revision":1,"requestId":format!("invalid-{key}-{value}"),"rowId":"r2","values":{key:value}});
            assert!(
                execute(d.path(), "project.patch", &patch).is_err(),
                "{key}={value}"
            );
        }
        let patch = json!({"id":p["id"],"revision":1,"requestId":"valid","rowId":"r2","values":{"amount":"-12.30","date":"2024-02-29","choice":"甲","node1":"done"},"closed":true});
        let saved = execute(d.path(), "project.patch", &patch).unwrap();
        assert_eq!(saved["rows"][1]["closed"], true);
        assert_eq!(execute(d.path(), "project.patch", &patch).unwrap(), saved);
    }
    #[test]
    fn link_requires_workspace_identity_and_does_not_modify_case() {
        let d = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let m = suitagent_ledger::execute(d.path(),"matter.create",&json!({"requestId":"matter-1","actor":"本人","name":"虚构案件","client":"甲","kind":"诉讼","branchName":"一审"})).unwrap();
        let matter_path = std::path::PathBuf::from(m["path"].as_str().unwrap());
        let before = fs::read(matter_path.join("案卷台账.json")).unwrap();
        let mut input = fixture();
        input["rows"][0]["matterId"] = m["id"].clone();
        assert!(execute(other.path(), "project.create", &input).is_err());
        let p = execute(d.path(), "project.create", &input).unwrap();
        assert_eq!(before, fs::read(matter_path.join("案卷台账.json")).unwrap());
        fs::rename(&matter_path, matter_path.with_extension("moved")).unwrap();
        let mut p2 = p.clone();
        p2["name"] = json!("新名");
        let mut p2 = save(d.path(), &p2, "offline").unwrap();
        p2["rows"][1]["matterId"] = m["id"].clone();
        assert!(save(d.path(), &p2, "bad-link").is_err());
        p2["rows"][1]["matterId"] = json!("");
        p2["rows"][0]["matterId"] = json!("");
        assert!(save(d.path(), &p2, "edit-closed").is_err());
        let patch = json!({"id":p2["id"],"revision":2,"requestId":"other-row","rowId":"r2","values":{"amount":"0"}});
        let mut p3 = execute(d.path(), "project.patch", &patch).unwrap();
        p3["rows"][0]["closed"] = json!(false);
        let mut p4 = save(d.path(), &p3, "reopening").unwrap();
        p4["rows"][0]["matterId"] = json!("");
        assert!(save(d.path(), &p4, "unlink-offline").is_ok());
    }
    #[test]
    fn rejects_duplicate_and_oversized_input() {
        let d = tempfile::tempdir().unwrap();
        let mut input = fixture();
        input["rows"][1]["code"] = json!("A1");
        assert!(execute(d.path(), "project.create", &input).is_err());
        let mut input = fixture();
        input["fields"][1]["required"] = json!(false);
        assert!(execute(d.path(), "project.create", &input).is_err());
        let mut input = fixture();
        input["rows"] = json!((0..=MAX_ROWS).map(|i| json!({"id":format!("r{i}"),"code":format!("C{i}"),"name":"虚构","matterId":"","values":{},"closed":false})).collect::<Vec<_>>());
        assert!(execute(d.path(), "project.create", &input).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn rejects_linked_db_and_sidecars() {
        use std::os::unix::fs::symlink;
        for name in [
            "projects.sqlite",
            "projects.sqlite-journal",
            "projects.sqlite-wal",
            "projects.sqlite-shm",
        ] {
            let d = tempfile::tempdir().unwrap();
            let target = d.path().join("target");
            fs::write(&target, b"untouched").unwrap();
            symlink(&target, d.path().join(name)).unwrap();
            assert!(execute(d.path(), "project.list", &json!({})).is_err());
            assert_eq!(fs::read(target).unwrap(), b"untouched");
        }
    }
}
