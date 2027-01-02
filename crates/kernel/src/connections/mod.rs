//! Connections belong to the selected workspace. A credential is never
//! returned to a renderer, encoded in the profile or shared between profiles.
mod approvals;
mod endpoint;
mod harness;
mod provider_guidance;
mod routing;
#[cfg(test)]
mod tests;
mod vault;
mod wire;

use crate::{error, field, Identity, Reply, Workspace};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path, time::Duration};
use uuid::Uuid;
use zeroize::Zeroizing;

const CHANGED: &str = "连接已修改或移除，请重新读取并确认。";
const CONFIRM: &str = "请本人确认本次操作。";

#[derive(Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Profile {
    id: String,
    revision: u64,
    name: String,
    kind: String,
    preset: String,
    protocol: String,
    base_url: String,
    key_mode: String,
    nonce: String,
    model: String,
    models: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    models_read_at: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    model_lifecycle: BTreeMap<String, wire::ModelLifecycle>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    model_capabilities: BTreeMap<String, wire::ModelCapabilities>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    model_shutdown_dates: BTreeMap<String, Option<String>>,
    status: String,
    verified_at: Option<String>,
    served_model: Option<String>,
    harness_id: String,
    path: String,
    fingerprint: String,
    detail: String,
}

fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn unique() -> String {
    Uuid::new_v4().to_string()
}
fn text<'a>(p: &'a Value, key: &str) -> Result<&'a str, String> {
    match p.get(key) {
        None => Ok(""),
        Some(v) => v
            .as_str()
            .map(str::trim)
            .ok_or_else(|| format!("请核对 {key} 格式")),
    }
}
fn confirm(p: &Value) -> Result<(), String> {
    if p["confirm"] == true {
        Ok(())
    } else {
        Err(CONFIRM.into())
    }
}
fn check_model(model: &str, protocol: &str) -> Result<(), String> {
    if !wire::model_ok(model)
        || model.starts_with('-')
        || (protocol == "gemini" && model.contains(['/', ':']))
        || model.starts_with("sk-")
        || model.starts_with("AIza")
    {
        return Err("请填写有效的模型 ID，密钥需单独填写。".into());
    }
    Ok(())
}

impl Profile {
    fn harness(&self) -> bool {
        self.kind == "harness"
    }
    fn slot(&self, root: &Path) -> String {
        // The slot is private to this origin+protocol and its canonical workspace.
        // Even if a copied connection database is edited the original key is not
        // available to another endpoint.
        digest(
            json!([
                root.to_string_lossy(),
                self.id,
                self.nonce,
                self.protocol,
                self.base_url
            ])
            .to_string(),
        )
    }
    fn credential(&self, root: &Path) -> Result<Option<Zeroizing<String>>, String> {
        if self.key_mode == "none" {
            return Ok(None);
        }
        Ok(Some(vault::get(&self.key_mode, &self.slot(root))?))
    }
    fn public(&self, root: &Path) -> Value {
        let has_key = match self.key_mode.as_str() {
            "system" => !self.nonce.is_empty() && vault::secure_supported(),
            "session" => vault::session_has(&self.slot(root)),
            _ => false,
        };
        let key_state = match self.key_mode.as_str() {
            "system" if has_key => "systemReference",
            "session" if has_key => "session",
            "none" => "none",
            _ => "missing",
        };
        let status = if key_state == "missing" {
            "saved"
        } else {
            &self.status
        };
        let mut public = json!({"id":self.id,"revision":self.revision,"kind":self.kind,"name":self.name,
        "preset":self.preset,"protocol":self.protocol,"baseUrl":self.base_url,"keyMode":self.key_mode,
        "hasKey":has_key,"keyState":key_state,"model":self.model,"models":self.models,"status":status,
        "verifiedAt":self.verified_at,"servedModel":self.served_model,
        "harnessId":self.harness_id,"path":self.path,"detail":self.detail});
        if !self.model_lifecycle.is_empty() {
            public["modelLifecycle"] = json!(self.model_lifecycle);
        }
        if !self.model_capabilities.is_empty() {
            public["modelCapabilities"] = json!(self.model_capabilities);
        }
        if !self.model_shutdown_dates.is_empty() {
            public["modelShutdownDates"] = json!(self.model_shutdown_dates);
        }
        if let Some(read_at) = &self.models_read_at {
            public["modelsReadAt"] = json!(read_at);
        }
        public
    }
    fn check_harness_identity(&self) -> Result<(), String> {
        let pin = harness::pin(&self.harness_id)?;
        if pin["fingerprint"] != self.fingerprint || pin["path"] != self.path {
            return Err("本机助理的程序已发生变化，请在设置中重新启用。".into());
        }
        Ok(())
    }
    fn apply_directory(&mut self, directory: endpoint::ModelDirectory) {
        self.models = directory.models;
        self.model_lifecycle = directory.lifecycle;
        self.model_capabilities = directory.capabilities;
        self.model_shutdown_dates = directory.shutdown_dates;
        // Time of the complete local acquisition, not provider freshness,
        // account permission or a new trial. The existing CAS below
        // publishes it together with the directory or not at all.
        self.models_read_at =
            Some(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
        if self.model.is_empty() {
            if let Some(first) = self.models.first() {
                self.model = first.clone();
            }
        }
        if self.status != "verified" {
            self.clear_test()
        }
    }
    fn check_ready(&self, root: &Path) -> Result<(), String> {
        if self.harness() {
            if !self.model.is_empty() {
                check_model(&self.model, "harness")?;
            }
            self.check_harness_identity()?;
        } else {
            check_model(&self.model, &self.protocol)?;
            if self.key_mode == "session" && !vault::session_has(&self.slot(root)) {
                return Err("本次会话还没有密钥，请先在设置中填写。".into());
            }
            endpoint::check(self)?;
        }
        Ok(())
    }
    fn check_selection(&self, model: &str) -> Result<(), String> {
        if self.model != model
            && self.model_lifecycle.get(model) == Some(&wire::ModelLifecycle::Retired)
        {
            return Err("上次完整目录明确标记此型号已退役。请刷新目录或选择其他型号。".into());
        }
        Ok(())
    }
    fn clear_test(&mut self) {
        self.verified_at = None;
        self.served_model = None;
        self.status = if self.models.is_empty() && self.model_lifecycle.is_empty() {
            "saved"
        } else {
            "listed"
        }
        .into();
    }
    fn ask(
        &self,
        root: &Path,
        system: &str,
        prompt: &str,
    ) -> Result<(String, Option<String>), String> {
        if self.harness() {
            let model = (!self.model.is_empty()).then_some(self.model.as_str());
            return Ok((
                harness::run(&self.harness_id, &self.fingerprint, system, prompt, model)?,
                None,
            ));
        }
        let key = self.credential(root)?;
        endpoint::generate(self, key.as_ref().map(|s| s.as_str()), system, prompt)
    }
}
fn db(root: &Path) -> Result<Connection, String> {
    let path = root.join("connections.sqlite");
    if path.is_symlink() {
        return Err("连接库路径异常。".into());
    }
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    c.busy_timeout(Duration::from_secs(5)).map_err(error)?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS profiles(
        id TEXT PRIMARY KEY,revision INTEGER NOT NULL,body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY,task TEXT NOT NULL,profile TEXT NOT NULL,
        stamp TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS by_task ON approvals(task,state);
        CREATE TABLE IF NOT EXISTS route_version(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL);
        INSERT OR IGNORE INTO route_version(singleton, revision) VALUES(1, 0);
        CREATE TABLE IF NOT EXISTS routes(role TEXT PRIMARY KEY, body TEXT NOT NULL);").map_err(error)?;
    Ok(c)
}
fn stored(raw: String) -> Result<Profile, String> {
    let v: Profile = serde_json::from_str(&raw).map_err(|_| "连接记录不可读。")?;
    if !matches!(v.kind.as_str(), "api" | "harness")
        || Uuid::parse_str(&v.id).is_err()
        || v.revision == 0
    {
        return Err("连接记录需要重新核对。".into());
    }
    Ok(v)
}
fn current(c: &Connection, p: &Value, task: bool) -> Result<Profile, String> {
    let (id_key, revision_key) = if task {
        ("connectionId", "connectionRevision")
    } else {
        ("id", "revision")
    };
    let id = field(p, id_key)?;
    let row: Option<String> = c
        .query_row("SELECT body FROM profiles WHERE id=?1", [id], |r| r.get(0))
        .optional()
        .map_err(error)?;
    let v = stored(row.ok_or(CHANGED)?)?;
    if v.id != id || p[revision_key] != v.revision {
        return Err(CHANGED.into());
    }
    Ok(v)
}
fn save_row(c: &Connection, v: &mut Profile) -> Result<(), String> {
    let old = v.revision;
    v.revision = v.revision.checked_add(1).ok_or("配置版本超限")?;
    let body = serde_json::to_string(v).map_err(error)?;
    let changed = if old == 0 {
        c.execute(
            "INSERT INTO profiles(id,revision,body) VALUES(?1,?2,?3)",
            params![v.id, v.revision, body],
        )
    } else {
        c.execute(
            "UPDATE profiles SET body=?1, revision=?2 WHERE id=?3 AND revision=?4",
            params![body, v.revision, v.id, old],
        )
    }
    .map_err(error)?;
    if changed != 1 {
        return Err(CHANGED.into());
    }
    Ok(())
}

fn list(root: &Path) -> Reply {
    let mut rows = vec![];
    if root.join("connections.sqlite").exists() {
        let c = db(root)?;
        let mut stmt = c
            .prepare("SELECT body FROM profiles ORDER BY rowid")
            .map_err(error)?;
        for raw in stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(error)?
        {
            rows.push(stored(raw.map_err(error)?)?.public(root));
        }
    }
    Ok(
        json!({"profiles":rows,"presets":endpoint::presets(),"secureSupported":vault::secure_supported()}),
    )
}

// Optional, owner-only snapshot for saved local assistants. No caller-supplied
// path or digest is accepted, and the database is opened strictly read-only.
fn discover_with_runtime(root: &Path) -> Reply {
    let items = harness::discover();
    let path = root.join("connections.sqlite");
    let mut states = Vec::new();
    if path.is_symlink() {
        return Err("连接库路径异常。".into());
    }
    if path.exists() {
        let c =
            Connection::open_with_flags(
                path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
            )
            .map_err(error)?;
        let mut stmt = c
            .prepare("SELECT body FROM profiles ORDER BY rowid")
            .map_err(error)?;
        for raw in stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(error)?
        {
            let v = stored(raw.map_err(error)?)?;
            if !v.harness() {
                continue;
            }
            let state = match items.iter().find(|item| item["id"] == v.harness_id) {
                None => "missing",
                Some(item) if item["canRun"] != true => "unavailable",
                Some(item) if item["path"] != v.path => "changed",
                Some(_) if v.fingerprint.is_empty() => "unknown",
                Some(_) => match harness::pin_expected(&v.harness_id, &v.path) {
                    Ok(Some(digest)) if digest == v.fingerprint => "matched",
                    Ok(_) => "changed",
                    Err(_) => "unknown",
                },
            };
            states.push(json!({"profileId":v.id,"revision":v.revision,"state":state}));
        }
    }
    Ok(json!({"items":items,"runtime":states}))
}

fn reject_key_in_metadata(v: &Profile, key: &str) -> Result<(), String> {
    if [v.name.as_str(), &v.base_url, &v.model]
        .iter()
        .any(|s| contains_secret(s, key))
    {
        return Err("请勿在连接名、地址或模型字段中填写密钥。".into());
    }
    Ok(())
}
// Check decoded strings, including keys that would be escaped in JSON. A
// short local placeholder should not spuriously match punctuation in JSON.
fn contains_secret(text: &str, key: &str) -> bool {
    text == key || (key.len() >= 6 && key != "magpie" && text.contains(key))
}

fn save(root: &Path, mut p: Value) -> Reply {
    let c = db(root)?;
    let original = if p.get("id").is_some() {
        Some(current(&c, &p, false)?)
    } else {
        None
    };
    let name = field(&p, "name")?.trim();
    let kind = field(&p, "kind")?;
    let model = text(&p, "model")?;
    if name.chars().count() > 60
        || name.chars().any(char::is_control)
        || name.starts_with("sk-")
        || name.starts_with("AIza")
    {
        return Err("请使用 1–60 个字符的连接名，不要填入密钥。".into());
    }
    if original.as_ref().is_some_and(|v| v.kind != kind) {
        return Err("请新建不同类型的连接。".into());
    }
    let mut v = original.clone().unwrap_or_else(|| Profile {
        id: unique(),
        kind: kind.into(),
        key_mode: "none".into(),
        ..Default::default()
    });
    v.name = name.into();
    v.model = model.into();
    match kind {
        "harness" => {
            if original.is_none() {
                confirm(&p)?;
                let id = field(&p, "harnessId")?;
                let shown = field(&p, "path")?;
                let detected = harness::discover()
                    .into_iter()
                    .find(|item| {
                        item["id"] == id && item["path"] == shown && item["canRun"] == true
                    })
                    .ok_or("仅能启用刚检测到且支持执行的本机助理。")?;
                let pinned = harness::pin(id)?;
                if pinned["path"] != shown {
                    return Err("程序路径已变化，请刷新后再试。".into());
                }
                v.protocol = "harness".into();
                v.harness_id = id.into();
                v.path = shown.into();
                v.detail = field(&detected, "detail")?.into();
                v.fingerprint = field(&pinned, "fingerprint")?.into();
            } else if p.get("path").is_some() || p.get("harnessId").is_some() {
                return Err("变更程序需要重新启用。".into());
            }
        }
        "api" => {
            let parsed = endpoint::inspect(&p)?;
            let preset = text(&p, "preset")?;
            v.preset = if preset.is_empty() { "custom" } else { preset }.into();
            if !endpoint::presets()
                .as_array()
                .unwrap()
                .iter()
                .any(|x| x["id"] == v.preset)
            {
                return Err("请核对供应商预设。".into());
            }
            v.protocol = field(&parsed, "protocol")?.into();
            v.base_url = field(&parsed, "baseUrl")?.into();
            v.key_mode = field(&p, "keyMode")?.into();
            match v.key_mode.as_str() {
                "system" if !vault::secure_supported() => {
                    return Err("当前系统不支持保存密钥，请使用会话。".into())
                }
                "session" | "system" => {}
                "none" if parsed["local"] == true => {}
                _ => return Err("仅本机回环连接可以不使用密钥。".into()),
            }
        }
        _ => return Err("不支持的连接类型。".into()),
    }
    if !v.model.is_empty() {
        check_model(&v.model, &v.protocol)?
    }
    let same_origin = original.as_ref().is_some_and(|old| {
        old.base_url == v.base_url
            && old.protocol == v.protocol
            && old.preset == v.preset
            && old.key_mode == v.key_mode
    });
    let new_key = match p.as_object_mut().and_then(|p| p.remove("key")) {
        None => None,
        Some(Value::String(s)) if v.key_mode != "none" => Some(Zeroizing::new(s)),
        _ => return Err("请核对密钥与存储方式。".into()),
    };
    let rotate = !same_origin || new_key.is_some();
    if rotate {
        v.models.clear();
        v.model_lifecycle.clear();
        v.model_capabilities.clear();
        v.model_shutdown_dates.clear();
        v.models_read_at = None;
        if v.key_mode == "none" {
            v.nonce.clear()
        } else if new_key.is_some() {
            v.nonce = unique()
        } else {
            return Err("新建连接或更换地址、凭据方式后必须重新填写密钥。".into());
        }
    } else {
        // Directory evidence belongs to the unchanged endpoint and credential.
        if let Some(old) = &original {
            old.check_selection(&v.model)?;
        }
        if v.key_mode == "session" && !vault::session_has(&v.slot(root)) {
            return Err("会话密钥已失效，请重新填写。".into());
        }
    }
    if rotate || original.as_ref().is_none_or(|x| x.model != v.model) {
        v.clear_test()
    }
    if let Some(key) = new_key.as_deref() {
        reject_key_in_metadata(&v, key)?;
    } else if v.key_mode == "session" {
        reject_key_in_metadata(&v, &vault::get("session", &v.slot(root))?)?;
    }
    let tx = c.unchecked_transaction().map_err(error)?;
    save_row(&tx, &mut v)?;
    let staged = v.slot(root);
    if let Some(key) = new_key.as_ref() {
        vault::put(&v.key_mode, &staged, key)?;
    }
    if let Err(e) = tx.commit() {
        if new_key.is_some() {
            let _ = vault::remove(&v.key_mode, &staged);
        }
        return Err(error(e));
    }
    if let Some(old) = original.filter(|old| rotate && old.key_mode != "none") {
        vault::remove(&old.key_mode, &old.slot(root))
            .map_err(|_| "新设置已保存，但旧凭据未能清理。请刷新并核对系统凭据库。")?;
    }
    Ok(v.public(root))
}

pub(super) fn dispatch(
    ws: &Workspace,
    who: &Identity,
    op: &str,
    p: Value,
    guard: Connection,
) -> Reply {
    if !matches!(who, Identity::Owner) {
        return Err("只有本人可管理外接服务。".into());
    }
    let root = &ws.root;
    match op {
        "connection.routes" | "connection.route" => routing::execute(root, op, &p),
        "connection.list" => list(root),
        "connection.inspect" => endpoint::inspect(&p),
        "connection.discover" if p["includeRuntime"] == true => discover_with_runtime(root),
        "connection.discover" => Ok(json!({"items":harness::discover()})),
        "connection.update.inspect" => {
            confirm(&p)?;
            if p.as_object().is_none_or(|fields| {
                fields.keys().any(|key| {
                    !["id", "revision", "confirm", "checkLatest"].contains(&key.as_str())
                })
            }) {
                return Err(
                    "版本更新核对仅接受已启用接入、修订号、本人确认与是否查询官方参考。".into(),
                );
            }
            let check_latest = match p.get("checkLatest") {
                None => false,
                Some(value) => value.as_bool().ok_or("请明确是否查询官方参考版本。")?,
            };
            let v = current(&db(root)?, &p, false)?;
            if !v.harness() {
                return Err("仅已启用的本机助理支持程序更新核对。".into());
            }
            drop(guard);
            let result =
                harness::update::inspect(&v.harness_id, &v.path, &v.fingerprint, check_latest);
            let _settle = ws.gate()?;
            if current(&db(root)?, &p, false)? != v {
                return Err(CHANGED.into());
            }
            Ok(json!({
                "profileId":v.id, "revision":v.revision, "harnessId":v.harness_id,
                "state":result.state, "current":result.current,
                "sourceHint":result.source_hint, "sourceVerified":false, "managedUpdate":false,
                "referenceChannel":result.channel, "referenceSource":result.reference_source,
                "officialReferenceVersion":result.reference,
                "checkedAt":chrono::Utc::now().to_rfc3339(),
            }))
        }
        "connection.version" => {
            confirm(&p)?;
            if p.as_object().is_none_or(|fields| {
                fields
                    .keys()
                    .any(|key| !["id", "revision", "confirm"].contains(&key.as_str()))
            }) {
                return Err("版本读取仅接受已启用接入、修订号与本人确认。".into());
            }
            let v = current(&db(root)?, &p, false)?;
            if !v.harness() {
                return Err("仅已启用的本机助理支持读取程序版本。".into());
            }
            drop(guard);
            let result = harness::version::read(&v.harness_id, &v.path, &v.fingerprint);
            let _settle = ws.gate()?;
            if current(&db(root)?, &p, false)? != v {
                return Err(CHANGED.into());
            }
            Ok(json!({
                "profileId": v.id, "revision": v.revision, "harnessId": v.harness_id,
                "state": result.state, "version": result.version,
                "checkedAt": chrono::Utc::now().to_rfc3339(),
            }))
        }
        "connection.save" => save(root, p),
        "connection.select" => {
            let c = db(root)?;
            let mut v = current(&c, &p, false)?;
            let model = text(&p, "model")?;
            if !model.is_empty() || !v.harness() {
                check_model(model, &v.protocol)?
            }
            v.check_selection(model)?;
            if v.model != model {
                v.model = model.into();
                if v.key_mode == "session" && vault::session_has(&v.slot(root)) {
                    reject_key_in_metadata(&v, &vault::get("session", &v.slot(root))?)?;
                }
                v.clear_test();
                save_row(&c, &mut v)?;
            }
            Ok(v.public(root))
        }
        "connection.remove" => {
            confirm(&p)?;
            let c = db(root)?;
            let v = current(&c, &p, false)?;
            let tx = c.unchecked_transaction().map_err(error)?;
            let removed = tx
                .execute(
                    "DELETE FROM profiles WHERE id=?1 AND revision=?2",
                    params![v.id, v.revision],
                )
                .map_err(error)?;
            if removed != 1 {
                return Err(CHANGED.into());
            }
            tx.execute(
                "DELETE FROM approvals WHERE profile=?1 AND state='pending'",
                [&v.id],
            )
            .map_err(error)?;
            tx.commit().map_err(error)?;
            if v.key_mode != "none" {
                vault::remove(&v.key_mode,&v.slot(root)).map_err(|_| format!("连接已移除，旧密钥可能仍保留在系统凭据库。请核对 SuitAgent 的凭据记录 {}。",v.slot(root)))?;
            }
            Ok(json!({"removed":true}))
        }
        "connection.models" | "connection.test" => {
            confirm(&p)?;
            let v = current(&db(root)?, &p, false)?;
            if v.harness() && op == "connection.models" {
                return Err("本机助理使用自己的模型目录。".into());
            }
            drop(guard);
            let mut updated = v.clone();
            if op == "connection.models" {
                let secret = v.credential(root)?;
                let directory = endpoint::list(&v, secret.as_ref().map(|k| k.as_str()))?;
                updated.apply_directory(directory);
            } else {
                // Opt-in only: the settings page needs a stable failure stage. Default
                // CLI/SDK callers retain the existing error/result contract.
                let classified = v.harness() && p["classifyTestFailure"] == true;
                let failure = |stage: &str, message: String| json!({"testFailure":{"stage":stage,"message":message}});
                let (reply, actual) = if classified {
                    if !v.model.is_empty() {
                        if let Err(message) = check_model(&v.model, "harness") {
                            return Ok(failure("execution", message));
                        }
                    }
                    if let Err(message) = v.check_harness_identity() {
                        return Ok(failure("identity", message));
                    }
                    let model = (!v.model.is_empty()).then_some(v.model.as_str());
                    match harness::run_classified(
                        &v.harness_id,
                        &v.fingerprint,
                        "这是一次连接测试。",
                        "仅回复 OK",
                        model,
                    ) {
                        Ok(reply) => (reply, None),
                        Err(harness::RunFailure::Identity(message)) => {
                            return Ok(failure("identity", message))
                        }
                        Err(harness::RunFailure::Execution(message)) => {
                            return Ok(failure("execution", message))
                        }
                    }
                } else {
                    v.check_ready(root)?;
                    v.ask(root, "这是一次连接测试。", "仅回复 OK")?
                };
                if reply.trim().is_empty() {
                    if classified {
                        return Ok(failure("execution", "空答复，未确认连通。".into()));
                    }
                    return Err("空答复，未确认连通。".into());
                }
                updated.status = "verified".into();
                updated.verified_at = Some(chrono::Utc::now().to_rfc3339());
                updated.served_model = actual;
            }
            let _settle = ws.gate()?;
            let c = db(root)?;
            if current(&c, &p, false)? != v {
                return Err(CHANGED.into());
            }
            save_row(&c, &mut updated)?;
            Ok(updated.public(root))
        }
        "connection.preview" | "connection.generate" | "connection.dismiss" => {
            approvals::execute(ws, op, &p, guard)
        }
        _ => Err("未知的连接操作。".into()),
    }
}
