use chrono::{Local, NaiveDate, NaiveDateTime};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
};
use uuid::Uuid;
mod event_receipts;
pub use event_receipts::inspect_event_receipt;
mod rebind;
mod stable_identity;

const FILE: &str = "案卷台账.json";
const VERSION: u32 = 1;
type R<T> = Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn uid() -> String {
    Uuid::new_v4().to_string()
}
fn now() -> String {
    Local::now().format("%Y-%m-%dT%H:%M").to_string()
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Branch {
    id: String,
    name: String,
    stage: String,
    blocker: String,
    next: String,
    owner: String,
    review_at: String,
    due: String,
    done: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RecordEntry {
    id: String,
    branch_id: String,
    note: String,
    minutes: u64,
    created_at: String,
    actor: String,
    request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reference: Option<Reference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    review: Option<Review>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reference {
    path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    quote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    paragraph: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Engagement {
    contract: String,
    payment: String,
    firm: String,
}
impl Default for Engagement {
    fn default() -> Self {
        Self {
            contract: "待核".into(),
            payment: "待核".into(),
            firm: "待核".into(),
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Matter {
    id: String,
    name: String,
    client: String,
    kind: String,
    status: String,
    accepted: bool,
    #[serde(default)]
    engagement: Engagement,
    path: String,
    revision: u64,
    writable: bool,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    error: Option<String>,
    updated_at: String,
    branches: Vec<Branch>,
    records: Vec<RecordEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    events: Vec<Hearing>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Document {
    schema: u32,
    matter: Matter,
}

fn required<'a>(p: &'a Value, key: &str) -> R<&'a str> {
    let s = p
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("缺少或无效字段: {key}"))?;
    if s.trim().is_empty() {
        return Err(format!("字段不能为空: {key}"));
    }
    Ok(s)
}
fn optional(p: &Value, key: &str) -> R<Option<String>> {
    match p.get(key) {
        None => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        _ => Err(format!("字段类型无效: {key}")),
    }
}
fn boolean(p: &Value, key: &str) -> R<Option<bool>> {
    match p.get(key) {
        None => Ok(None),
        Some(Value::Bool(v)) => Ok(Some(*v)),
        _ => Err(format!("字段类型无效: {key}")),
    }
}
fn revision(p: &Value) -> R<u64> {
    p.get("revision")
        .and_then(Value::as_u64)
        .ok_or_else(|| "缺少或无效字段: revision".into())
}
fn date(s: &str) -> R<()> {
    if s.is_empty() {
        return Ok(());
    }
    let valid = if s.len() == 10 {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
    } else if s.len() == 16 {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M").is_ok()
    } else {
        false
    };
    if valid {
        Ok(())
    } else {
        Err("日期须为本地 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm".into())
    }
}
fn kind(s: &str) -> R<()> {
    if s == "诉讼" || s == "非诉" {
        Ok(())
    } else {
        Err("无效 kind".into())
    }
}
fn name_component(s: &str) -> R<()> {
    let bad = s.trim() != s
        || s.is_empty()
        || s.ends_with('.')
        || s.chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c));
    let upper = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && matches!(upper.as_bytes()[3], b'1'..=b'9'));
    if bad || reserved || s == "." || s == ".." {
        Err("名称不能作为跨平台文件夹名".into())
    } else {
        Ok(())
    }
}
fn path_arg(s: &str) -> R<PathBuf> {
    let p = Path::new(s);
    if !p.is_absolute()
        || p.components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return Err("路径必须是无穿越的绝对路径".into());
    }
    if safe_metadata(p)?.is_none() {
        return Err("路径不存在".into());
    }
    fs::canonicalize(p).map_err(err)
}
fn pathstr(p: &Path) -> R<String> {
    p.to_str()
        .map(str::to_owned)
        .ok_or_else(|| "路径不是有效 UTF-8".into())
}
fn serial<T: Serialize>(v: &T) -> R<String> {
    serde_json::to_string(v).map_err(err)
}
fn parse_matter(s: &str) -> R<Matter> {
    serde_json::from_str(s).map_err(err)
}

fn parse_reference(p: &Value) -> R<Option<Reference>> {
    let Some(v) = p.get("reference") else {
        return Ok(None);
    };
    let r: Reference = serde_json::from_value(v.clone()).map_err(err)?;
    let path = Path::new(&r.path);
    if r.path.is_empty()
        || r.path.len() > 1024
        || r.path.contains('\\')
        || r.path.contains(':')
        || r.path.chars().any(char::is_control)
        || path.is_absolute()
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
        || r.path
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == "..")
    {
        return Err("reference 路径无效".into());
    }
    if r.page == Some(0)
        || r.quote.as_ref().is_some_and(|x| x.len() > 4096)
        || r.version.as_ref().is_some_and(|x| x.len() > 256)
        || r.paragraph.as_ref().is_some_and(|x| x.len() > 1024)
    {
        return Err("reference 字段无效或过长".into());
    }
    Ok(Some(r))
}
fn valid_id(s: &str) -> bool {
    Uuid::parse_str(s).is_ok()
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Review {
    action: String,
    subject: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    next: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    owner: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    review_at: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Hearing {
    id: String,
    matter_id: String,
    branch_id: String,
    title: String,
    kind: String,
    start: String,
    end: String,
    notes: String,
    remind_at: String,
    revision: u64,
}
impl Hearing {
    fn validate(&self, m: &Matter) -> R<()> {
        if !valid_id(&self.id)
            || self.revision < 1
            || self.matter_id != m.id
            || !m.branches.iter().any(|b| b.id == self.branch_id)
        {
            return Err("正式日程与案件、程序不匹配".into());
        }
        if self.title.trim().is_empty()
            || self.title.chars().count() > 200
            || !matches!(self.kind.as_str(), "庭审" | "期限")
            || self.notes.chars().count() > 10000
        {
            return Err("正式日程须有标题、类型，备注不超过一万字".into());
        }
        let valid = |t: &str| t.len() == 16 && date(t).is_ok();
        if !valid(&self.start)
            || !valid(&self.end)
            || self.end <= self.start
            || (!self.remind_at.is_empty()
                && (!valid(&self.remind_at) || self.remind_at > self.start))
        {
            return Err("请核对开始、结束与提醒时间".into());
        }
        Ok(())
    }
}
fn set_event(m: &mut Matter, p: &Value, remove: bool) -> R<()> {
    let event = &p["event"];
    let key = optional(event, "id")?.unwrap_or_default();
    let rev = revision(event)?;
    let index = m.events.iter().position(|x| x.id == key);
    if !key.is_empty() && index.is_none() {
        return Err("原案日程不存在".into());
    }
    if let Some(i) = index {
        if m.events[i].revision != rev {
            return Err("日程已更新，请回原案核对".into());
        }
        if remove {
            m.events.remove(i);
            return Ok(());
        }
    } else if rev != 0 || remove {
        return Err("无有效日程可更新".into());
    }
    let entry = Hearing {
        id: if key.is_empty() { uid() } else { key },
        matter_id: m.id.clone(),
        branch_id: required(event, "branchId")?.into(),
        title: required(event, "title")?.into(),
        kind: required(event, "kind")?.into(),
        start: required(event, "start")?.into(),
        end: required(event, "end")?.into(),
        notes: optional(event, "notes")?.unwrap_or_default(),
        remind_at: optional(event, "remindAt")?.unwrap_or_default(),
        revision: rev.checked_add(1).ok_or("日程修订号已溢出")?,
    };
    entry.validate(m)?;
    if let Some(i) = index {
        m.events[i] = entry
    } else {
        m.events.push(entry)
    }
    Ok(())
}
fn check_review(r: &RecordEntry, older: &[RecordEntry], used: &mut HashSet<String>) -> R<()> {
    let Some(review) = &r.review else {
        return Ok(());
    };
    if !matches!(review.action.as_str(), "提交" | "退回" | "通过" | "摘录")
        || review.subject.trim().is_empty()
        || review.subject.chars().count() > 400
        || r.reference.is_none()
    {
        return Err("复核缺少标题、有效操作或原文引用".into());
    }
    if let Some(date_str) = &review.review_at {
        date(date_str)?;
    }
    if let Some(id) = &review.parent_id {
        let prev = older
            .iter()
            .find(|t| t.id == *id && t.branch_id == r.branch_id)
            .ok_or("原复核记录不存在或不属于此程序")?;
        let before = prev.review.as_ref().ok_or("所选记录不是复核项")?;
        if !used.insert(id.clone()) {
            return Err("原复核已处理，请查看最新版本".into());
        }
        if !matches!(
            (before.action.as_str(), review.action.as_str()),
            ("提交", "通过" | "退回" | "提交") | ("退回", "提交")
        ) {
            return Err("此项已处理，不能重复决定".into());
        }
        if before.action == "提交" && review.action == "提交" {
            let old = prev.reference.as_ref().ok_or("原件引用缺失")?;
            let new = r.reference.as_ref().ok_or("新版引用缺失")?;
            if new.path != old.path || old.version == new.version || new.version.is_none() {
                return Err("只可对同一文件核对新版后重新提交".into());
            }
        }
        if review.action != "提交"
            && serde_json::to_value(&prev.reference).map_err(err)?
                != serde_json::to_value(&r.reference).map_err(err)?
        {
            return Err("复核对象已变化，请核对原件后再提交".into());
        }
    } else if !matches!(review.action.as_str(), "提交" | "摘录") {
        return Err("请指明复核的是哪一次提交".into());
    }
    if review.action == "退回"
        && (review.owner.as_deref().unwrap_or("").trim().is_empty()
            || review.review_at.as_deref().unwrap_or("").is_empty())
    {
        return Err("退回须指定接手人和回看日期".into());
    }
    Ok(())
}
fn validate_matter(m: &Matter) -> R<()> {
    if !valid_id(&m.id)
        || m.revision == 0
        || kind(&m.kind).is_err()
        || !matches!(m.status.as_str(), "active" | "watching" | "archived")
    {
        return Err("台账格式无效或版本不兼容".into());
    }
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for b in &m.branches {
        if !valid_id(&b.id)
            || b.name.trim().is_empty()
            || !ids.insert(&b.id)
            || !names.insert(&b.name)
            || date(&b.review_at).is_err()
            || date(&b.due).is_err()
        {
            return Err("台账分支无效".into());
        }
    }
    let mut keys = HashSet::new();
    for event in &m.events {
        event.validate(m)?;
        if !keys.insert(&event.id) {
            return Err("重复日程".into());
        }
    }
    let mut used = HashSet::new();
    for (i, r) in m.records.iter().enumerate() {
        check_review(r, &m.records[i + 1..], &mut used)?;
        if !keys.insert(&r.id) || !valid_id(&r.id) || !ids.contains(&r.branch_id) {
            return Err("台账工作记录无效".into());
        }
        if let Some(reference) = &r.reference {
            parse_reference(&json!({"reference":reference}))?;
        }
    }
    for x in [
        &m.engagement.contract,
        &m.engagement.payment,
        &m.engagement.firm,
    ] {
        if !matches!(x.as_str(), "待核" | "未完成" | "已完成" | "不适用") {
            return Err("无效 engagement 状态".into());
        }
    }
    Ok(())
}
#[cfg(unix)]
fn private_dir(path: &Path) -> R<()> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new().mode(0o700).create(path).map_err(err)
}
#[cfg(not(unix))]
fn private_dir(path: &Path) -> R<()> {
    fs::create_dir(path).map_err(err)
}
fn private_file(path: &Path) -> R<fs::File> {
    let mut o = OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(path).map_err(err)
}
fn safe_metadata(path: &Path) -> R<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => Err("拒绝符号链接台账或目录".into()),
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err(e)),
    }
}
fn writable_mode(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path)
            .map(|m| m.permissions().mode() & 0o222 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        fs::metadata(path)
            .map(|m| !m.permissions().readonly())
            .unwrap_or(false)
    }
}
fn sync_dir(path: &Path) -> R<()> {
    #[cfg(not(unix))]
    let _ = path;
    #[cfg(unix)]
    {
        fs::File::open(path)
            .and_then(|f| f.sync_all())
            .map_err(err)?;
    }
    Ok(())
}
#[cfg(target_os = "macos")]
fn rename_noreplace(from: &Path, to: &Path) -> R<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let a = CString::new(from.as_os_str().as_bytes()).map_err(err)?;
    let b = CString::new(to.as_os_str().as_bytes()).map_err(err)?;
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_EXCL) } != 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    Ok(())
}
#[cfg(target_os = "linux")]
fn rename_noreplace(from: &Path, to: &Path) -> R<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let a = CString::new(from.as_os_str().as_bytes()).map_err(err)?;
    let b = CString::new(to.as_os_str().as_bytes()).map_err(err)?;
    if unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            a.as_ptr(),
            libc::AT_FDCWD,
            b.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    } != 0
    {
        return Err(err(std::io::Error::last_os_error()));
    }
    Ok(())
}
#[cfg(target_os = "macos")]
fn exchange(from: &Path, to: &Path) -> R<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let a = CString::new(from.as_os_str().as_bytes()).map_err(err)?;
    let b = CString::new(to.as_os_str().as_bytes()).map_err(err)?;
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } != 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    Ok(())
}
#[cfg(target_os = "linux")]
fn exchange(from: &Path, to: &Path) -> R<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let a = CString::new(from.as_os_str().as_bytes()).map_err(err)?;
    let b = CString::new(to.as_os_str().as_bytes()).map_err(err)?;
    if unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            a.as_ptr(),
            libc::AT_FDCWD,
            b.as_ptr(),
            libc::RENAME_EXCHANGE,
        )
    } != 0
    {
        return Err(err(std::io::Error::last_os_error()));
    }
    Ok(())
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn exchange(_: &Path, _: &Path) -> R<()> {
    Err("系统不支持安全更新台账".into())
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn rename_noreplace(_: &Path, _: &Path) -> R<()> {
    Err("系统不支持安全创建案卷目录".into())
}

fn document(bytes: &[u8]) -> R<Document> {
    let d: Document =
        serde_json::from_slice(bytes).map_err(|_| "台账格式无效或版本不兼容".to_string())?;
    if d.schema != VERSION {
        return Err("台账格式无效或版本不兼容".into());
    }
    validate_matter(&d.matter)?;
    Ok(d)
}
fn db(root: &Path, op: &str, p: &Value) -> R<Connection> {
    if !root.is_dir() {
        return Err("工作区不存在".into());
    }
    let dbpath = root.join("ledger.sqlite");
    if safe_metadata(&dbpath)?.is_none() {
        let file = private_file(&dbpath)?;
        file.sync_all().map_err(err)?;
        sync_dir(root)?;
    }
    if !writable_mode(&dbpath) {
        return Err("台账数据库只读".into());
    }
    let c = Connection::open(&dbpath).map_err(err)?;
    c.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS directory_identity(matter_id TEXT PRIMARY KEY, identity TEXT NOT NULL); CREATE TABLE IF NOT EXISTS directory_stable_identity(matter_id TEXT PRIMARY KEY, identity TEXT NOT NULL); CREATE TABLE IF NOT EXISTS matters(id TEXT PRIMARY KEY,path TEXT NOT NULL UNIQUE, snapshot TEXT NOT NULL, hash TEXT NOT NULL); CREATE TABLE IF NOT EXISTS receipts(request_id TEXT PRIMARY KEY,intent TEXT NOT NULL,op TEXT NOT NULL,matter_id TEXT NOT NULL,revision INTEGER NOT NULL,result TEXT NOT NULL); CREATE TABLE IF NOT EXISTS pending(request_id TEXT PRIMARY KEY,intent TEXT NOT NULL,op TEXT NOT NULL,matter_id TEXT NOT NULL,revision INTEGER NOT NULL,path TEXT NOT NULL,old_hash TEXT NOT NULL,new_hash TEXT NOT NULL,content BLOB NOT NULL,result TEXT NOT NULL); CREATE TABLE IF NOT EXISTS history(matter_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(matter_id,revision)); CREATE TABLE IF NOT EXISTS pending_conflicts(request_id TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS history_content(matter_id TEXT NOT NULL, revision INTEGER NOT NULL, content BLOB NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(matter_id,revision));").map_err(err)?;
    // An original-location recovery must inspect pending writes before anything
    // can replay them. Other operations retain the existing recovery behavior.
    let original_rebind = matches!(op, "matter.rebind" | "matter.rebind.preview")
        && c.query_row(
            "SELECT EXISTS(SELECT 1 FROM matters WHERE id=?1 AND path=?2)",
            params![
                p.get("id").and_then(Value::as_str),
                p.get("path").and_then(Value::as_str)
            ],
            |r| r.get::<_, bool>(0),
        )
        .map_err(err)?;
    if !original_rebind {
        recover(&c)?;
    }
    Ok(c)
}
fn file_hash(path: &Path) -> R<Option<String>> {
    if safe_metadata(path)?.is_none() {
        return Ok(None);
    }
    match fs::read(path) {
        Ok(b) => Ok(Some(hash(&b))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err(e)),
    }
}
fn finalize(c: &Connection, request: &str) -> R<()> {
    c.execute_batch("BEGIN IMMEDIATE").map_err(err)?;
    let r = (|| -> R<()> {
        c.execute("INSERT OR IGNORE INTO history(matter_id,revision,snapshot,hash) SELECT id,json_extract(snapshot, '$.revision'),snapshot,hash FROM matters WHERE id=(SELECT matter_id FROM pending WHERE request_id=?1) AND hash != ''", [request]).map_err(err)?;
        c.execute("INSERT INTO matters(id,path,snapshot,hash) SELECT matter_id,path,result,new_hash FROM pending WHERE request_id=?1 ON CONFLICT(id) DO UPDATE SET path=excluded.path,snapshot=excluded.snapshot,hash=excluded.hash",[request]).map_err(err)?;
        c.execute("INSERT INTO receipts(request_id,intent,op,matter_id,revision,result) SELECT request_id,intent,op,matter_id,revision,result FROM pending WHERE request_id=?1",[request]).map_err(err)?;
        let (m, h) = lookup(
            c,
            &c.query_row(
                "SELECT matter_id FROM pending WHERE request_id=?1",
                [request],
                |r| r.get::<_, String>(0),
            )
            .map_err(err)?,
        )?;
        rebind::verify_bound(c, &m)?;
        c.execute("DELETE FROM pending WHERE request_id=?1", [request])
            .map_err(err)?;
        rebind::remember(c, &m, &h)?;
        Ok(())
    })();
    match r {
        Ok(()) => c.execute_batch("COMMIT").map_err(err),
        Err(e) => {
            let _ = c.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}
fn recover(c: &Connection) -> R<()> {
    let mut stmt = c
        .prepare("SELECT request_id,path,old_hash,new_hash FROM pending")
        .map_err(err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    drop(stmt);
    for (id, path, old, new) in rows {
        let conflict: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pending_conflicts WHERE request_id=?1)",
                [&id],
                |r| r.get(0),
            )
            .map_err(err)?;
        if conflict {
            continue;
        }
        let dir = Path::new(&path);
        if safe_metadata(dir).ok().flatten().is_some() {
            if let Ok(Some(actual)) = file_hash(&dir.join(FILE)) {
                if actual == new {
                    let temp = dir.join(format!(".suitagent-write-{}.tmp", hash(id.as_bytes())));
                    let displaced = file_hash(&temp);
                    if !old.is_empty()
                        && !matches!(displaced, Ok(None))
                        && !matches!(displaced, Ok(Some(ref h)) if *h == old)
                    {
                        let _ =
                            c.execute("INSERT OR IGNORE INTO pending_conflicts VALUES(?1)", [&id]);
                        continue;
                    }
                    if sync_dir(dir).is_err() || dir.parent().map(sync_dir).transpose().is_err() {
                        continue;
                    }
                    let _ = finalize(c, &id);
                }
            }
        }
    }
    Ok(())
}
fn lookup(c: &Connection, id: &str) -> R<(Matter, String)> {
    c.query_row("SELECT snapshot,hash FROM matters WHERE id=?1", [id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })
    .optional()
    .map_err(err)?
    .ok_or_else(|| "案卷不存在".into())
    .and_then(|(m, h)| Ok((parse_matter(&m)?, h)))
}
fn view(mut m: Matter, expected: &str) -> Matter {
    let path = Path::new(&m.path);
    let issue = if safe_metadata(path).ok().flatten().is_none() || !path.is_dir() {
        Some("案卷目录不可用，当前只读")
    } else if !writable_mode(path) || (!expected.is_empty() && !writable_mode(&path.join(FILE))) {
        Some("案卷目录或台账只读")
    } else if expected.is_empty() {
        Some("旧案尚未接管，当前只读")
    } else {
        match file_hash(&path.join(FILE)) {
            Ok(Some(h)) if h == expected => None,
            _ => Some("台账缺失或已被外部修改，当前只读"),
        }
    };
    m.writable = issue.is_none();
    m.error = issue.map(str::to_owned);
    m
}
fn view_pending(c: &Connection, m: Matter, expected: &str) -> Matter {
    let mut m = view(m, expected);
    if rebind::verify_bound(c, &m).is_err() {
        m.writable = false;
        m.error = Some("案卷目录身份已变化，请核对原件及副本".into());
    }
    let pending = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pending WHERE matter_id=?1)",
            [&m.id],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(true);
    if pending {
        m.writable = false;
        m.error = Some("案卷存在未确认请求，请人工核对".into());
    }
    m
}
fn branch(name: String) -> Branch {
    Branch {
        id: uid(),
        name,
        stage: String::new(),
        blocker: String::new(),
        next: String::new(),
        owner: String::new(),
        review_at: String::new(),
        due: String::new(),
        done: false,
    }
}
fn apply_branch(b: &mut Branch, p: &Value) -> R<()> {
    if let Some(x) = optional(p, "name")? {
        if x.trim().is_empty() {
            return Err("分支名称不能为空".into());
        }
        b.name = x;
    }
    for (key, target) in [
        ("stage", &mut b.stage),
        ("next", &mut b.next),
        ("owner", &mut b.owner),
        ("reviewAt", &mut b.review_at),
        ("due", &mut b.due),
        ("blocker", &mut b.blocker),
    ] {
        if let Some(x) = optional(p, key)? {
            if key == "reviewAt" || key == "due" {
                date(&x)?;
            }
            *target = x;
        }
    }
    if let Some(x) = boolean(p, "done")? {
        b.done = x;
    }
    Ok(())
}
fn save(c: &Connection, op: &str, p: &Value, intent: &str, m: &Matter, old: &str) -> R<Value> {
    let request = required(p, "requestId")?;
    rebind::verify_bound(c, m)?;
    let path = Path::new(&m.path);
    let dest = path.join(FILE);
    if safe_metadata(path)?.is_none()
        || !path.is_dir()
        || !writable_mode(path)
        || (!old.is_empty() && !writable_mode(&dest))
    {
        return Err("案卷目录或台账不可用，当前只读".into());
    }
    if file_hash(&dest)?.as_deref().unwrap_or("") != old {
        return Err("台账已被外部修改或出现，拒绝覆盖".into());
    }
    let bytes = serde_json::to_vec_pretty(&Document {
        schema: VERSION,
        matter: m.clone(),
    })
    .map_err(err)?;
    let result = serial(m)?;
    let new = hash(&bytes);
    if !old.is_empty() {
        let previous = fs::read(&dest).map_err(err)?;
        if hash(&previous) != old {
            return Err("台账已被外部修改，拒绝覆盖".into());
        }
        c.execute("INSERT OR IGNORE INTO history_content(matter_id,revision,content,hash) VALUES(?1,?2,?3,?4)", params![m.id,m.revision-1,previous,old]).map_err(err)?;
    }
    c.execute(
        "INSERT INTO pending VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![request, intent, op, m.id, m.revision, m.path, old, new, bytes, result],
    )
    .map_err(err)?;
    let temp = path.join(format!(".suitagent-write-{}.tmp", hash(request.as_bytes())));
    let write_result = (|| -> R<()> {
        let mut f = private_file(&temp)?;
        f.write_all(&bytes).map_err(err)?;
        f.sync_all().map_err(err)?;
        if file_hash(&dest)?.as_deref().unwrap_or("") != old {
            return Err("台账已被外部修改或出现，拒绝覆盖".into());
        }
        if old.is_empty() {
            fs::hard_link(&temp, &dest)
                .map_err(|e| format!("无法创建台账（已有文件或文件系统不支持）: {e}"))?;
            fs::remove_file(&temp).map_err(err)?;
        } else {
            exchange(&temp, &dest)?;
            // The displaced inode is retained if a concurrent writer won the race.
            if file_hash(&temp)?.as_deref() != Some(old) {
                c.execute(
                    "INSERT OR IGNORE INTO pending_conflicts VALUES(?1)",
                    [request],
                )
                .map_err(err)?;
                if file_hash(&dest)?.as_deref() == Some(new.as_str()) {
                    let _ = exchange(&temp, &dest);
                }
                return Err(format!(
                    "并发修改冲突，保留交换文件 {}，请人工核对",
                    temp.display()
                ));
            }
            fs::remove_file(&temp).map_err(err)?;
        }
        #[cfg(unix)]
        {
            fs::File::open(path)
                .and_then(|f| f.sync_all())
                .map_err(err)?;
        }
        Ok(())
    })();
    if let Err(e) = write_result {
        return Err(format!("写入未确认，请重试原请求或核对: {e}"));
    }
    finalize(c, request)?;
    serde_json::to_value(m).map_err(err)
}
fn resume_create(c: &Connection, request: &str) -> R<Value> {
    let (path,id,bytes,new,result): (String,String,Vec<u8>,String,String) = c.query_row("SELECT path,matter_id,content,new_hash,result FROM pending WHERE request_id=?1 AND op='matter.create'",[request],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).map_err(err)?;
    let dest = Path::new(&path);
    let parent = dest.parent().ok_or("案卷路径无父目录")?;
    let temp = parent.join(format!(".suitagent-create-{id}"));
    if safe_metadata(dest)?.is_some() {
        return Err("目标目录已存在，创建状态不明，请人工核对".into());
    }
    match safe_metadata(&temp)? {
        None => {
            private_dir(&temp)?;
            sync_dir(parent)?;
        }
        Some(m) if m.is_dir() => (),
        _ => return Err("创建暂存目录无效".into()),
    }
    let staged = temp.join(FILE);
    match file_hash(&staged)? {
        None => {
            let part = temp.join(format!(".write-{}", uid()));
            let mut f = private_file(&part)?;
            f.write_all(&bytes).map_err(err)?;
            f.sync_all().map_err(err)?;
            fs::hard_link(&part, &staged).map_err(err)?;
            fs::remove_file(part).map_err(err)?;
            sync_dir(&temp)?;
        }
        Some(h) if h == new => (),
        _ => return Err("创建暂存台账已变化，请人工核对".into()),
    }
    rename_noreplace(&temp, dest).map_err(|e| format!("无法安全创建案卷目录，请核对: {e}"))?;
    sync_dir(parent)?;
    finalize(c, request)?;
    serde_json::from_str(&result).map_err(err)
}
fn register(c: &Connection, op: &str, p: &Value, intent: &str, m: &Matter, h: &str) -> R<Value> {
    let req = required(p, "requestId")?;
    let result = serial(m)?;
    c.execute_batch("BEGIN IMMEDIATE").map_err(err)?;
    let r = (|| -> R<()> {
        c.execute(
            "INSERT INTO matters(id,path,snapshot,hash) VALUES(?1,?2,?3,?4)",
            params![m.id, m.path, result, h],
        )
        .map_err(err)?;
        c.execute(
            "INSERT INTO receipts VALUES(?1,?2,?3,?4,?5,?6)",
            params![req, intent, op, m.id, m.revision, result],
        )
        .map_err(err)?;
        rebind::remember(c, m, h)?;
        Ok(())
    })();
    match r {
        Ok(()) => c.execute_batch("COMMIT").map_err(err)?,
        Err(e) => {
            let _ = c.execute_batch("ROLLBACK");
            return Err(e);
        }
    }
    serde_json::to_value(m).map_err(err)
}

fn open_inspection(root: &Path) -> R<Connection> {
    use std::io::Read;
    let path = root.join("ledger.sqlite");
    if !safe_metadata(&path)?.is_some_and(|m| m.is_file()) {
        return Err("暂无可核对的台账".into());
    }
    // A read-only SQLite connection can still require WAL sidecars. The
    // existing ledger uses rollback journaling; refuse uncertain states.
    for name in [
        "ledger.sqlite-wal",
        "ledger.sqlite-shm",
        "ledger.sqlite-journal",
    ] {
        if safe_metadata(&root.join(name))?.is_some() {
            return Err("台账存在未确认辅助文件，请先核对".into());
        }
    }
    let mut header = [0u8; 20];
    fs::File::open(&path)
        .and_then(|mut f| f.read_exact(&mut header))
        .map_err(err)?;
    if &header[..16] != b"SQLite format 3\0" || header[18] != 1 || header[19] != 1 {
        return Err("台账格式或日志模式不可核验".into());
    }
    Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(err)
}

/// Inspect an existing matter without initializing, remembering or recovering any
/// ledger state. The caller must hold the same workspace gate as execute.
pub fn inspect_matter(root: &Path, id: &str) -> R<Value> {
    inspect_matter_with_binding(root, id, false)
}

/// The case proposal inspection needs an already recorded directory identity.
/// Do not remember an old case based on the file hash while inspecting it.
pub fn inspect_bound_matter(root: &Path, id: &str) -> R<Value> {
    inspect_matter_with_binding(root, id, true)
}

fn inspect_matter_with_binding(root: &Path, id: &str, require_bound: bool) -> R<Value> {
    let c = open_inspection(root)?;
    let tx = c.unchecked_transaction().map_err(err)?;
    let (m, h) = lookup(&tx, id)?;
    if require_bound {
        let bound: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM directory_identity WHERE matter_id=?1) OR EXISTS(SELECT 1 FROM directory_stable_identity WHERE matter_id=?1)",
            [id], |r| r.get(0),
        ).map_err(err)?;
        if !bound {
            return Err("原案目录身份尚未登记核验，请先核对原卷".into());
        }
    }
    rebind::require_files(&tx, &m, &h)?;
    let m = view_pending(&tx, m, &h);
    if !m.writable || m.status == "archived" {
        return Err("台账、目录或待确认请求不可核验".into());
    }
    serde_json::to_value(m).map_err(err)
}

/// Execute one serialized operation. The caller must serialize writers for the workspace.
pub fn execute(root: &Path, op: &str, p: &Value) -> R<Value> {
    if !p.is_object() {
        return Err("参数必须是对象".into());
    }
    let c = db(root, op, p)?;
    match op {
        "matter.list" => {
            let mut stmt = c
                .prepare("SELECT snapshot,hash FROM matters ORDER BY rowid")
                .map_err(err)?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(err)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(err)?;
            let mut out = Vec::new();
            for (m, h) in rows {
                let m = parse_matter(&m)?;
                rebind::remember(&c, &m, &h)?;
                out.push(view_pending(&c, m, &h));
            }
            return serde_json::to_value(out).map_err(err);
        }
        "matter.get" | "matter.files" => {
            let (m, h) = lookup(&c, required(p, "id")?)?;
            rebind::remember(&c, &m, &h)?;
            // Internal only. The portfolio may show the last known ledger, never files
            // from another directory occupying the same location.
            if op == "matter.files" {
                rebind::require_files(&c, &m, &h)?;
            }
            return serde_json::to_value(view_pending(&c, m, &h)).map_err(err);
        }
        "matter.rebind.preview" => return rebind::preview(&c, p),
        "receipt.get" => {
            let req = required(p, "requestId")?;
            let pending: bool = c
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM pending WHERE request_id=?1)",
                    [req],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if pending {
                return Err("请求落盘状态不明，请人工核对".into());
            }
            return c.query_row("SELECT matter_id,revision,op,result FROM receipts WHERE request_id=?1",[req],|r|Ok((r.get::<_,String>(0)?,r.get::<_,u64>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?))).optional().map_err(err)?.ok_or_else(||"回执不存在".to_string()).and_then(|(id,rev,operation,result)|Ok(json!({"id":id,"requestId":req,"revision":rev,"op":operation,"result":serde_json::from_str::<Value>(&result).map_err(err)?})));
        }
        "matter.create"
        | "matter.connect"
        | "matter.rebind"
        | "matter.adopt"
        | "matter.update"
        | "branch.add"
        | "branch.update"
        | "work.record"
        | "matter.event.save"
        | "matter.event.delete" => (),
        _ => return Err(format!("未知操作: {op}")),
    }
    let req = required(p, "requestId")?;
    let actor = required(p, "actor")?;
    let intent = serial(&json!({"op":op,"params":p}))?;
    if let Some((prior, result)) = c
        .query_row(
            "SELECT intent,result FROM receipts WHERE request_id=?1",
            [req],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(err)?
    {
        if prior != intent {
            return Err("请求号已用于不同意图".into());
        }
        return serde_json::from_str(&result).map_err(err);
    }
    if let Some((prior, pending_op, matter_id, path, old, new)) = c
        .query_row(
            "SELECT intent,op,matter_id,path,old_hash,new_hash FROM pending WHERE request_id=?1",
            [req],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            },
        )
        .optional()
        .map_err(err)?
    {
        if prior != intent {
            return Err("请求号已用于不同意图".into());
        }
        let conflict: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pending_conflicts WHERE request_id=?1)",
                [req],
                |r| r.get(0),
            )
            .map_err(err)?;
        if conflict {
            return Err("并发修改冲突，请人工核对".into());
        }
        if pending_op == "matter.create" {
            return resume_create(&c, req);
        }
        let dir = Path::new(&path);
        if !dir.is_dir() {
            return Err("请求落盘状态不明，请人工核对".into());
        }
        match file_hash(&dir.join(FILE)) {
            Ok(Some(h)) if h == old && h != new => {
                let temp = dir.join(format!(".suitagent-write-{}.tmp", hash(req.as_bytes())));
                match file_hash(&temp) {
                    Ok(None) => (),
                    Ok(Some(h)) if h == new => {
                        fs::remove_file(&temp).map_err(err)?;
                    }
                    _ => return Err("暂存文件状态不明，请人工核对".into()),
                }
                c.execute("DELETE FROM pending WHERE request_id=?1", [req])
                    .map_err(err)?;
            }
            _ => return Err("请求落盘状态不明，请人工核对".into()),
        }
        let _ = matter_id;
    }
    if let Some(id) = p.get("id").and_then(Value::as_str) {
        if !valid_id(id) {
            return Err("无效案卷 ID".into());
        }
        let pending: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pending WHERE matter_id=?1)",
                [id],
                |r| r.get(0),
            )
            .map_err(err)?;
        if pending {
            return Err("该案卷存在状态不明的请求，请人工核对".into());
        }
    }
    if op == "matter.rebind" {
        return rebind::apply(&c, p, &intent);
    }
    if op == "matter.create" {
        let name = required(p, "name")?;
        name_component(name)?;
        let client = optional(p, "client")?.ok_or_else(|| "缺少字段: client".to_string())?;
        let k = required(p, "kind")?;
        kind(k)?;
        let bn = required(p, "branchName")?;
        let base = match optional(p, "baseDir")? {
            Some(s) => path_arg(&s)?,
            None => {
                let path = root.join("案卷");
                if safe_metadata(&path)?.is_none() {
                    private_dir(&path)?;
                    sync_dir(root)?;
                }
                if safe_metadata(&path)?.is_none() || !path.is_dir() {
                    return Err("案卷基目录无效".into());
                }
                fs::canonicalize(path).map_err(err)?
            }
        };
        if !base.is_dir() {
            return Err("基目录不是文件夹".into());
        }
        let dir = base.join(name);
        let dir_string = pathstr(&dir)?;
        let pending: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pending WHERE path=?1)",
                [&dir_string],
                |r| r.get(0),
            )
            .map_err(err)?;
        if pending {
            return Err("目标目录存在未确认请求，请人工核对".into());
        }
        if safe_metadata(&dir)?.is_some() {
            return Err("无法创建专属文件夹（不采用现有目录）".into());
        }
        let m = Matter {
            id: uid(),
            name: name.into(),
            client,
            kind: k.into(),
            status: "active".into(),
            accepted: false,
            engagement: Engagement::default(),
            path: pathstr(&dir)?,
            revision: 1,
            writable: true,
            error: None,
            updated_at: now(),
            branches: vec![branch(bn.into())],
            records: vec![],
            events: vec![],
        };
        let bytes = serde_json::to_vec_pretty(&Document {
            schema: VERSION,
            matter: m.clone(),
        })
        .map_err(err)?;
        let result = serial(&m)?;
        c.execute(
            "INSERT INTO pending VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                req,
                intent,
                op,
                m.id,
                m.revision,
                m.path,
                "",
                hash(&bytes),
                bytes,
                result
            ],
        )
        .map_err(err)?;
        return resume_create(&c, req);
    }
    if op == "matter.connect" {
        let dir = path_arg(required(p, "path")?)?;
        if !dir.is_dir() {
            return Err("连接目标不是文件夹".into());
        }
        let ps = pathstr(&dir)?;
        let pending: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pending WHERE path=?1)",
                [&ps],
                |r| r.get(0),
            )
            .map_err(err)?;
        if pending {
            return Err("目标目录存在未确认请求，请人工核对".into());
        }
        if let Some((s, h)) = c
            .query_row(
                "SELECT snapshot,hash FROM matters WHERE path=?1",
                [&ps],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(err)?
        {
            let m = parse_matter(&s)?;
            rebind::verify_bound(&c, &m)?;
            rebind::remember(&c, &m, &h)?;
            let m = view_pending(&c, m, &h);
            let result = serial(&m)?;
            c.execute(
                "INSERT INTO receipts VALUES(?1,?2,?3,?4,?5,?6)",
                params![req, intent, op, m.id, m.revision, result],
            )
            .map_err(err)?;
            return serde_json::to_value(m).map_err(err);
        }
        let target = dir.join(FILE);
        safe_metadata(&target)?;
        return match fs::read(&target) {
            Ok(bytes) => {
                let mut m = document(&bytes)?.matter;
                let existing: Option<String> = c
                    .query_row("SELECT path FROM matters WHERE id=?1", [&m.id], |r| {
                        r.get(0)
                    })
                    .optional()
                    .map_err(err)?;
                if existing.is_some() {
                    return Err(
                        "该案卷 ID 已连接其他目录；若原目录已移动，请使用重新定位并核对案卷".into(),
                    );
                }
                m.path = ps;
                m.writable = writable_mode(&dir) && writable_mode(&target);
                m.error = if m.writable {
                    None
                } else {
                    Some("案卷目录或台账只读".into())
                };
                register(&c, op, p, &intent, &m, &hash(&bytes))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let display = dir
                    .file_name()
                    .and_then(|x| x.to_str())
                    .unwrap_or("旧案")
                    .to_string();
                let m = Matter {
                    id: uid(),
                    name: display,
                    client: String::new(),
                    kind: "诉讼".into(),
                    status: "active".into(),
                    accepted: false,
                    engagement: Engagement::default(),
                    path: ps,
                    revision: 0,
                    writable: false,
                    error: Some("旧案尚未接管，当前只读".into()),
                    updated_at: String::new(),
                    branches: vec![],
                    records: vec![],
                    events: vec![],
                };
                register(&c, op, p, &intent, &m, "")
            }
            Err(e) => Err(err(e)),
        };
    }
    let (mut m, h) = lookup(&c, required(p, "id")?)?;
    if revision(p)? != m.revision {
        return Err(format!("修订冲突：当前 {}", m.revision));
    }
    if op == "matter.adopt" {
        if !h.is_empty() || m.revision != 0 {
            return Err("仅可接管未接管的只读旧案".into());
        }
        if !Path::new(&m.path).is_dir() || !writable_mode(Path::new(&m.path)) {
            return Err("案卷目录不可用，当前只读".into());
        }
        m.name = required(p, "name")?.into();
        m.client = optional(p, "client")?.ok_or_else(|| "缺少字段: client".to_string())?;
        m.kind = required(p, "kind")?.into();
        kind(&m.kind)?;
        m.branches = vec![branch(required(p, "branchName")?.into())];
        m.revision = 1;
        m.updated_at = now();
        m.writable = true;
        m.error = None;
        return save(&c, op, p, &intent, &m, "");
    }
    if !view(m.clone(), &h).writable {
        return Err("案卷不可写：目录缺失或台账已被外部修改".into());
    }
    match op {
        "matter.update" => {
            if let Some(x) = optional(p, "name")? {
                if x.trim().is_empty() {
                    return Err("名称不能为空".into());
                }
                m.name = x;
            }
            if let Some(x) = optional(p, "client")? {
                m.client = x;
            }
            if let Some(x) = optional(p, "status")? {
                if !matches!(x.as_str(), "active" | "watching" | "archived") {
                    return Err("无效 status".into());
                }
                m.status = x;
            }
            if let Some(x) = boolean(p, "accepted")? {
                m.accepted = x;
            }
            if let Some(v) = p.get("engagement") {
                let o = v.as_object().ok_or("engagement 须为对象")?;
                for (k, v) in o {
                    let value = v.as_str().ok_or("engagement 状态须为字符串")?;
                    if !matches!(value, "待核" | "未完成" | "已完成" | "不适用") {
                        return Err("无效 engagement 状态".into());
                    }
                    match k.as_str() {
                        "contract" => &mut m.engagement.contract,
                        "payment" => &mut m.engagement.payment,
                        "firm" => &mut m.engagement.firm,
                        _ => return Err("无效 engagement 字段".into()),
                    }
                    .clone_from(&value.to_string());
                }
            }
        }
        "branch.add" => {
            let mut b = branch(required(p, "name")?.into());
            apply_branch(&mut b, p)?;
            if m.branches.iter().any(|x| x.name == b.name) {
                return Err("分支名称重复".into());
            }
            m.branches.push(b);
        }
        "matter.event.save" | "matter.event.delete" => {
            set_event(&mut m, p, op == "matter.event.delete")?
        }
        "branch.update" | "work.record" => {
            let bid = required(p, "branchId")?;
            if let Some(name) = optional(p, "name")? {
                if op == "branch.update" && m.branches.iter().any(|x| x.id != bid && x.name == name)
                {
                    return Err("分支名称重复".into());
                }
            }
            let b = m
                .branches
                .iter_mut()
                .find(|b| b.id == bid)
                .ok_or_else(|| "分支不存在".to_string())?;
            if op == "branch.update" {
                apply_branch(b, p)?;
            } else {
                let note = required(p, "note")?.to_string();
                let minutes = p
                    .get("minutes")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| "minutes 须为非负整数".to_string())?;
                // work.record has no branch-name field.
                let mut branch_params = p.clone();
                branch_params.as_object_mut().unwrap().remove("name");
                let mut review = p
                    .get("review")
                    .map(|v| serde_json::from_value::<Review>(v.clone()).map_err(err))
                    .transpose()?;
                if let Some(r) = &review {
                    if r.action == "退回" || r.action == "提交" {
                        let owner = r.owner.as_deref().unwrap_or("我");
                        if owner.trim().is_empty() {
                            return Err("请指定接手人".into());
                        }
                        branch_params["owner"] = json!(owner);
                        branch_params["reviewAt"] = json!(r.review_at.as_deref().unwrap_or(""));
                        branch_params["stage"] = json!(if r.action == "退回" {
                            "退回补充"
                        } else {
                            "待复核"
                        });
                        branch_params["done"] = json!(false);
                        if optional(p, "next")?.unwrap_or_default().trim().is_empty() {
                            branch_params["next"] = json!(format!(
                                "{}{}",
                                if r.action == "退回" {
                                    "补充"
                                } else {
                                    "复核"
                                },
                                r.subject
                            ));
                        }
                    } else if r.action == "通过" {
                        branch_params["stage"] = json!("已复核");
                        branch_params["reviewAt"] = json!("");
                        if optional(p, "next")?.unwrap_or_default().trim().is_empty() {
                            branch_params["next"] = json!("确认后续安排");
                        }
                    }
                }
                if let Some(r) = review.as_mut() {
                    r.next = optional(&branch_params, "next")?;
                }
                apply_branch(b, &branch_params)?;
                m.records.insert(
                    0,
                    RecordEntry {
                        id: uid(),
                        branch_id: bid.into(),
                        note,
                        minutes,
                        created_at: now(),
                        actor: actor.into(),
                        request_id: req.into(),
                        reference: parse_reference(p)?,
                        review,
                    },
                );
                if m.records[0]
                    .review
                    .as_ref()
                    .is_some_and(|r| r.action != "摘录")
                {
                    // One branch can carry several live reviews. Completing one
                    // must never hide the earlier follow-up of another item.
                    let retired: HashSet<_> = m
                        .records
                        .iter()
                        .filter_map(|r| r.review.as_ref()?.parent_id.as_ref())
                        .collect();
                    let live = m
                        .records
                        .iter()
                        .filter(|r| r.branch_id == bid && !retired.contains(&r.id))
                        .filter_map(|r| r.review.as_ref())
                        .filter(|r| matches!(r.action.as_str(), "提交" | "退回"))
                        .min_by_key(|r| {
                            let at = r
                                .review_at
                                .as_deref()
                                .filter(|s| !s.is_empty())
                                .unwrap_or("9999-12-31");
                            (at.to_string(), r.action != "提交")
                        });
                    if let Some(r) = live {
                        b.stage = if r.action == "提交" {
                            "待复核"
                        } else {
                            "退回补充"
                        }
                        .into();
                        b.next = r
                            .next
                            .clone()
                            .unwrap_or_else(|| format!("跟进{}", r.subject));
                        b.review_at = r.review_at.clone().unwrap_or_default();
                        b.owner = r.owner.clone().unwrap_or_else(|| "我".into());
                        b.done = false;
                    }
                }
            }
        }
        _ => unreachable!(),
    }
    m.revision = m
        .revision
        .checked_add(1)
        .ok_or_else(|| "修订号溢出".to_string())?;
    m.updated_at = now();
    m.writable = true;
    m.error = None;
    validate_matter(&m)?;
    save(&c, op, p, &intent, &m, &h)
}
