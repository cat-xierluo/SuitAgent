//! Private, manually maintained proceeding contacts. This desktop-only store
//! is deliberately outside matter ledgers and shared CLI/agent operations.
mod identity;

use super::{ledger, Reply, Workspace};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, Metadata, OpenOptions},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const STORE: &str = ".case-contacts";
const UNAVAILABLE: &str = "私人程序信息不可用，请核对工作区及案卷。";
const UNSUPPORTED: &str = "当前平台尚未核验私人程序信息存储权限，功能暂不可用。";
const STORAGE: &str = "私人程序信息存储不可用，请核对本机工作区。";
const CONFLICT: &str = "私人程序信息已变更，请重新读取。";
const IDENTITY: &str = "私人程序信息绑定无法核验，未采用其他工作区或案卷的数据。";

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fields {
    court_case_no: String,
    court: String,
    judge_name: String,
    judge_phone: String,
    clerk_name: String,
    clerk_phone: String,
}
impl Fields {
    fn validate(&self) -> Result<(), String> {
        for (value, limit) in [
            (&self.court_case_no, 160),
            (&self.court, 200),
            (&self.judge_name, 100),
            (&self.judge_phone, 80),
            (&self.clerk_name, 100),
            (&self.clerk_phone, 80),
        ] {
            if value.chars().count() > limit || value.chars().any(char::is_control) {
                return Err("私人程序信息字段过长或含无效字符。".into());
            }
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Get {
    id: String,
    branch_id: String,
    matter_path: String,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Save {
    id: String,
    branch_id: String,
    matter_path: String,
    matter_token: String,
    revision: u64,
    request_id: String,
    fields: Fields,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Search {
    id: String,
    matter_path: String,
    number: String,
}
fn parse<T: serde::de::DeserializeOwned>(p: Value) -> Result<T, String> {
    serde_json::from_value(p).map_err(|_| "私人程序信息参数无效。".into())
}
fn valid_id(id: &str) -> Result<(), String> {
    if Uuid::parse_str(id).is_err() {
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}
fn available(root: &Path, id: &str, expected_path: &str) -> Result<(Value, String), String> {
    valid_id(id)?;
    let m = ledger(root, "matter.get", &json!({"id":id})).map_err(|_| UNAVAILABLE)?;
    if m["id"] != id || m["path"] != expected_path || m["writable"] != true || !m["error"].is_null()
    {
        return Err(UNAVAILABLE.into());
    }
    let path = Path::new(m["path"].as_str().ok_or(IDENTITY)?);
    let bound = identity::read(path, true).ok_or(IDENTITY)?;
    Ok((m, bound))
}
fn workspace_binding(root: &Path) -> Result<(String, String), String> {
    Ok((
        identity::read(root, true).ok_or(IDENTITY)?,
        identity::read(&root.join("ledger.sqlite"), false).ok_or(IDENTITY)?,
    ))
}
fn editable(m: &Value, branch: &str) -> Result<bool, String> {
    valid_id(branch)?;
    let b = m["branches"]
        .as_array()
        .and_then(|rows| rows.iter().find(|b| b["id"] == branch))
        .ok_or(UNAVAILABLE)?;
    Ok(m["status"] != "archived" && b["done"] == false)
}
fn hidden_or_reparse(md: &Metadata) -> bool {
    if md.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if md.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}
fn platform_supported(target: &str) -> bool {
    matches!(target, "linux" | "macos")
}
fn private_metadata(path: &Path, dir: bool) -> Result<bool, String> {
    if !platform_supported(std::env::consts::OS) {
        return Err(UNSUPPORTED.into());
    }
    let md = match fs::symlink_metadata(path) {
        Ok(md) => md,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(STORAGE.into()),
    };
    if hidden_or_reparse(&md) || (dir && !md.is_dir()) || (!dir && !md.is_file()) {
        return Err(STORAGE.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if md.uid() != unsafe { libc::geteuid() }
            || md.mode() & 0o077 != 0
            || (!dir && md.nlink() != 1)
        {
            return Err(STORAGE.into());
        }
    }
    Ok(true)
}
fn hash(tag: &str, value: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(tag.as_bytes());
    digest.update([0]);
    digest.update(value);
    format!("{:x}", digest.finalize())
}
fn matter_token(id: &str, branch: &str, identity: &str) -> String {
    // Fixed framing via JSON: an opaque freshness receipt, NOT an authorization secret.
    hash(
        "case-contacts-matter-v1",
        json!([id, branch, identity]).to_string().as_bytes(),
    )
}
fn local_storage_home(home: &Path) -> Result<PathBuf, String> {
    let home = dunce::canonicalize(home).map_err(|_| STORAGE)?;
    identity::read(&home, true).ok_or(STORAGE)?;
    Ok(home)
}
fn location(home: &Path, root: &Path) -> Result<(PathBuf, PathBuf), String> {
    // Use the installation's private data directory, not a dossier or generic
    // workspace export. Moving/copying a workspace is not a profile migration.
    let home = local_storage_home(home)?;
    let scope = root.to_str().ok_or(STORAGE)?;
    let dir = home.join(STORE);
    let db = dir.join(format!(
        ".{}.sqlite",
        hash("case-contacts-path-v1", scope.as_bytes())
    ));
    Ok((dir, db))
}
fn open(
    home: &Path,
    root: &Path,
    binding: &(String, String),
    write: bool,
) -> Result<Option<Connection>, String> {
    if &workspace_binding(root)? != binding {
        return Err(IDENTITY.into());
    }
    let (dir, path) = location(home, root)?;
    if !private_metadata(&dir, true)? {
        if !write {
            return Ok(None);
        }
        let mut options = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            options.mode(0o700);
        }
        options.create(&dir).map_err(|_| STORAGE)?;
        private_metadata(&dir, true)?;
    }
    // A separate bind/mount for the actual app-data store must also provide
    // the same supported local object identity, not merely a local workspace.
    identity::read(&dir, true).ok_or(STORAGE)?;
    let new_file = !private_metadata(&path, false)?;
    if new_file {
        if !write {
            return Ok(None);
        }
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options.open(&path).map_err(|_| STORAGE)?;
        private_metadata(&path, false)?;
    }
    identity::read(&path, false).ok_or(STORAGE)?;
    // Refuse unexpected sidecar identities before opening SQLite. The private
    // directory contains rollback journals; we never export the store.
    for suffix in ["-journal", "-wal", "-shm"] {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        if private_metadata(Path::new(&name), false)? {
            identity::read(Path::new(&name), false).ok_or(STORAGE)?;
        }
    }
    let flags = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let db = Connection::open_with_flags(&path, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)
        .map_err(|_| STORAGE)?;
    let empty: bool = db
        .query_row("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
            r.get(0)
        })
        .map_err(|_| STORAGE)?;
    if empty && !new_file {
        return Err(STORAGE.into());
    }
    if empty && new_file && write {
        db.execute_batch(
            "BEGIN IMMEDIATE;
             CREATE TABLE scope(slot INTEGER PRIMARY KEY CHECK(slot=1), root_identity TEXT NOT NULL, ledger_identity TEXT NOT NULL);
             CREATE TABLE profiles(matter_id TEXT NOT NULL, branch_id TEXT NOT NULL, matter_identity TEXT NOT NULL, revision INTEGER NOT NULL, fields TEXT NOT NULL, PRIMARY KEY(matter_id,branch_id));
             CREATE TABLE receipts(request_id TEXT PRIMARY KEY, matter_id TEXT NOT NULL, branch_id TEXT NOT NULL, intent_hash TEXT NOT NULL, revision INTEGER NOT NULL);",
        ).map_err(|_| STORAGE)?;
        db.execute(
            "INSERT INTO scope VALUES(1,?1,?2)",
            params![binding.0, binding.1],
        )
        .map_err(|_| STORAGE)?;
        db.execute_batch("COMMIT").map_err(|_| STORAGE)?;
    }
    let saved: (String, String) = db
        .query_row(
            "SELECT root_identity,ledger_identity FROM scope WHERE slot=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| IDENTITY)?;
    if &saved != binding || &workspace_binding(root)? != binding {
        return Err(IDENTITY.into());
    }
    Ok(Some(db))
}
fn stored(
    db: Option<&Connection>,
    id: &str,
    branch: &str,
    matter_identity: &str,
) -> Result<(u64, Fields), String> {
    let Some(db) = db else {
        return Ok((0, Fields::default()));
    };
    let row: Option<(String, u64, String)> = db
        .query_row(
            "SELECT matter_identity,revision,fields FROM profiles WHERE matter_id=?1 AND branch_id=?2",
            params![id, branch],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|_| STORAGE)?;
    match row {
        None => Ok((0, Fields::default())),
        Some((saved_identity, revision, fields)) => {
            if saved_identity != matter_identity {
                return Err(IDENTITY.into());
            }
            let parsed: Fields = serde_json::from_str(&fields).map_err(|_| STORAGE)?;
            parsed.validate().map_err(|_| STORAGE)?;
            Ok((revision, parsed))
        }
    }
}
fn response(
    id: &str,
    branch: &str,
    revision: u64,
    fields: Fields,
    editable: bool,
    identity: &str,
) -> Value {
    json!({"id":id,"branchId":branch,"revision":revision,"fields":fields,"editable":editable,
        "matterToken":matter_token(id,branch,identity)})
}
fn get(ws: &Workspace, p: Get, binding: &(String, String)) -> Reply {
    let (m, matter_identity) = available(&ws.root, &p.id, &p.matter_path)?;
    let can_edit = editable(&m, &p.branch_id)?;
    let db = open(&ws.home, &ws.root, binding, false)?;
    let (revision, fields) = stored(db.as_ref(), &p.id, &p.branch_id, &matter_identity)?;
    if verify_current(
        ws,
        &p.id,
        &p.branch_id,
        &p.matter_path,
        binding,
        &matter_identity,
    )? != can_edit
    {
        return Err(CONFLICT.into());
    }
    Ok(response(
        &p.id,
        &p.branch_id,
        revision,
        fields,
        can_edit,
        &matter_identity,
    ))
}
fn save(ws: &Workspace, p: Save, binding: &(String, String)) -> Reply {
    let (m, matter_identity) = available(&ws.root, &p.id, &p.matter_path)?;
    if p.matter_token != matter_token(&p.id, &p.branch_id, &matter_identity) {
        return Err(IDENTITY.into());
    }
    if !editable(&m, &p.branch_id)? {
        return Err("案卷或程序已结束，私人程序信息只读。".into());
    }
    valid_id(&p.request_id)?;
    p.fields.validate()?;
    if p.revision >= 9_007_199_254_740_991 {
        return Err("私人程序信息版本无效。".into());
    }
    // Receipts retain only the hash of the exact intent and committed revision,
    // not old contact values. A later edit never replays a superseded profile.
    let intent = hash(
        "case-contacts-request-v1",
        &serde_json::to_vec(&p).map_err(|_| STORAGE)?,
    );
    let mut db = open(&ws.home, &ws.root, binding, true)?.ok_or(STORAGE)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| STORAGE)?;
    let prior: Option<(String, String, String, u64)> = tx
        .query_row(
            "SELECT matter_id,branch_id,intent_hash,revision FROM receipts WHERE request_id=?1",
            [&p.request_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|_| STORAGE)?;
    let (revision, old) = stored(Some(&tx), &p.id, &p.branch_id, &matter_identity)?;
    if let Some((id, branch, previous, committed)) = prior {
        if id != p.id || branch != p.branch_id || previous != intent {
            return Err("私人程序信息请求号已用于其他操作。".into());
        }
        if revision != committed || old != p.fields {
            return Err(CONFLICT.into());
        }
        if !verify_current(
            ws,
            &p.id,
            &p.branch_id,
            &p.matter_path,
            binding,
            &matter_identity,
        )? {
            return Err(UNAVAILABLE.into());
        }
        return Ok(response(
            &p.id,
            &p.branch_id,
            revision,
            old,
            true,
            &matter_identity,
        ));
    }
    if revision != p.revision {
        return Err(CONFLICT.into());
    }
    let next = revision + 1;
    let fields = serde_json::to_string(&p.fields).map_err(|_| STORAGE)?;
    tx.execute(
        "INSERT INTO profiles(matter_id,branch_id,matter_identity,revision,fields) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(matter_id,branch_id) DO UPDATE SET revision=excluded.revision,fields=excluded.fields",
        params![p.id,p.branch_id,matter_identity,next,fields],
    ).map_err(|_| STORAGE)?;
    tx.execute(
        "INSERT INTO receipts VALUES(?1,?2,?3,?4,?5)",
        params![p.request_id, p.id, p.branch_id, intent, next],
    )
    .map_err(|_| STORAGE)?;
    if !verify_current(
        ws,
        &p.id,
        &p.branch_id,
        &p.matter_path,
        binding,
        &matter_identity,
    )? {
        return Err(UNAVAILABLE.into());
    }
    tx.commit().map_err(|_| STORAGE)?;
    Ok(response(
        &p.id,
        &p.branch_id,
        next,
        p.fields,
        true,
        &matter_identity,
    ))
}
fn search(ws: &Workspace, p: Search, binding: &(String, String)) -> Reply {
    let (m, matter_identity) = available(&ws.root, &p.id, &p.matter_path)?;
    if p.number.trim().is_empty()
        || p.number.chars().count() > 160
        || p.number.chars().any(char::is_control)
    {
        return Err("请输入原样案号查询内容。".into());
    }
    let db = open(&ws.home, &ws.root, binding, false)?;
    let mut hits = Vec::new();
    for b in m["branches"].as_array().ok_or(UNAVAILABLE)? {
        let branch = b["id"].as_str().ok_or(UNAVAILABLE)?;
        let (_, fields) = stored(db.as_ref(), &p.id, branch, &matter_identity)?;
        // Raw, literal search. The result is only a candidate to explicitly
        // select, not a new identity, binding, or contact copy.
        if fields.court_case_no.contains(&p.number) {
            hits.push(json!({"id":p.id,"branchId":branch,"name":b["name"],"courtCaseNo":fields.court_case_no}));
        }
    }
    let (latest, latest_identity) = available(&ws.root, &p.id, &p.matter_path)?;
    if &workspace_binding(&ws.root)? != binding
        || latest_identity != matter_identity
        || latest["branches"] != m["branches"]
    {
        return Err(IDENTITY.into());
    }
    Ok(json!(hits))
}

fn verify_current(
    ws: &Workspace,
    id: &str,
    branch: &str,
    expected_path: &str,
    binding: &(String, String),
    matter_identity: &str,
) -> Result<bool, String> {
    let (latest, latest_identity) = available(&ws.root, id, expected_path)?;
    if &workspace_binding(&ws.root)? != binding || latest_identity != matter_identity {
        return Err(IDENTITY.into());
    }
    editable(&latest, branch)
}

fn scope_token(root: &Path, binding: &(String, String)) -> Option<String> {
    Some(hash(
        "case-contacts-scope-v1",
        &serde_json::to_vec(&(root.to_str()?, binding)).ok()?,
    ))
}

impl Workspace {
    /// Dedicated desktop path only: deliberately not registered in generic
    /// Workspace::call/invoke, CLI/SDK capabilities, delegated grants or agents.
    /// The owner must explicitly choose the current workspace and procedure.
    pub fn desktop_case_contact_scope(&self) -> Option<String> {
        if self.demo || !platform_supported(std::env::consts::OS) {
            return None;
        }
        local_storage_home(&self.home).ok()?;
        scope_token(&self.root, &workspace_binding(&self.root).ok()?)
    }

    pub fn desktop_case_contacts(
        &self,
        workspace: &str,
        scope: &str,
        action: &str,
        params: Value,
    ) -> Reply {
        if !platform_supported(std::env::consts::OS) {
            return Err(UNSUPPORTED.into());
        }
        if self.demo
            || self.root.to_str() != Some(workspace)
            || self.desktop_case_contact_scope().as_deref() != Some(scope)
        {
            return Err(UNAVAILABLE.into());
        }
        let _gate = self.gate().map_err(|_| UNAVAILABLE)?;
        let binding = workspace_binding(&self.root)?;
        if scope_token(&self.root, &binding).as_deref() != Some(scope) {
            return Err(UNAVAILABLE.into());
        }
        match action {
            "get" => get(self, parse(params)?, &binding),
            "save" => save(self, parse(params)?, &binding),
            "search" => search(self, parse(params)?, &binding),
            _ => Err("私人程序信息操作无效。".into()),
        }
    }
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod tests;

#[cfg(test)]
#[test]
fn private_storage_requires_a_supported_permission_boundary() {
    assert!(platform_supported("linux"));
    assert!(platform_supported("macos"));
    for target in ["windows", "freebsd", "unknown"] {
        assert!(!platform_supported(target));
    }
}
