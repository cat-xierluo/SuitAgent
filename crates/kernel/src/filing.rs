//! A local intake rehearsal. The receiver has its own durable inbox.
//! The workspace gate is held until the intent and its reply have been reconciled.
//! An ambiguous reply is never grounds to deliver the same application again.
pub(crate) mod connector;
pub(crate) mod handoff;
pub(crate) mod rpc;
use super::{error, field, ledger, Reply, Workspace};
use chrono::Utc;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use uuid::Uuid;

const MOCK: &str = "suitagent.local.intake/1";
const PREFIX: &str = "filing-receipt-";
fn now() -> String {
    Utc::now().to_rfc3339()
}
fn digest(data: &impl Serialize) -> Result<String, String> {
    Ok(format!(
        "sha256:{:x}",
        Sha256::digest(serde_json::to_vec(data).map_err(error)?)
    ))
}
fn strict(p: &Value, allowed: &[&str]) -> Result<(), String> {
    if p.as_object()
        .is_none_or(|v| v.keys().any(|k| !allowed.contains(&k.as_str())))
    {
        return Err("办理参数中有未核准的字段".to_owned());
    }
    Ok(())
}
fn checked(p: &Value, key: &str, limit: usize) -> Result<String, String> {
    let v = field(p, key)?.trim();
    if v.chars().count() > limit || v.chars().any(char::is_control) {
        return Err(format!("请核对 {key} 的长度或换行"));
    }
    Ok(v.to_owned())
}
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Attachment {
    path: String,
    version: String,
}
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    id: String,
    revision: u64,
    name: String,
    client: String,
    branch_id: String,
    branch_name: String,
    counterparty: String,
    scope: String,
    fee: String,
    attachments: Vec<Attachment>,
    service: String,
    // Initial native binding is deliberately omitted to preserve 0.7 stamps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    binding_revision: Option<i64>,
    destination: String,
    account: String,
}
impl Snapshot {
    fn new(ws: &Workspace, p: &Value) -> Result<Self, String> {
        let id = checked(p, "id", 160)?;
        let branch_id = checked(p, "branchId", 160)?;
        let m = ledger(&ws.root, "matter.files", &json!({"id":id}))?;
        if m["revision"] != p["revision"]
            || m["error"].is_string()
            || m["writable"] != true
            || m["status"] == "archived"
        {
            return Err("案卷状态或修订已变化，请回原案核对后重新准备".into());
        }
        if m["accepted"] != true {
            return Err("请由本人先在原案确认受托".into());
        }
        let b = m["branches"]
            .as_array()
            .and_then(|v| {
                v.iter()
                    .find(|b| b["id"] == branch_id && b["done"] == false)
            })
            .ok_or("请选本案未办结的程序")?;
        let items = p["attachments"]
            .as_array()
            .filter(|v| (1..=6).contains(&v.len()))
            .ok_or("请选择一至六份案内材料")?;
        let mut seen = HashSet::new();
        let mut attachments = Vec::new();
        for item in items {
            strict(item, &["path", "version"])?;
            let path = field(item, "path")?.to_owned();
            if !seen.insert(path.clone()) || path.len() > 2048 || path.chars().any(char::is_control)
            {
                return Err("请检查重复或无效的材料路径".into());
            }
            let version = field(item, "version")?.to_owned();
            attachments.push(Attachment { path, version });
        }
        suitagent_reader::library::verify_selection(
            &m,
            attachments
                .iter()
                .map(|a| (a.path.as_str(), a.version.as_str())),
        )?;
        let (revision, binding) = connector::active(ws)?;
        Ok(Self {
            id,
            branch_id,
            attachments,
            revision: m["revision"].as_u64().ok_or("缺少案卷版本")?,
            name: field(&m, "name")?.into(),
            client: field(&m, "client")
                .map_err(|_| "请先在案内填写委托人")?
                .into(),
            branch_name: field(b, "name")?.into(),
            counterparty: checked(p, "counterparty", 120)?,
            scope: checked(p, "scope", 400)?,
            fee: checked(p, "fee", 100)?,
            service: binding.service.into(),
            binding_revision: (revision != 0).then_some(revision),
            destination: binding.title.into(),
            account: "演示律师".into(),
        })
    }
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Receipt {
    number: String,
    filing_id: String,
    stamp: String,
    service: String,
    received_at: String,
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Stage {
    Prepared,
    Checking,
    Received,
    Discarded,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filing {
    filing_id: String,
    request_id: String,
    prepared_at: String,
    snapshot: Snapshot,
    stamp: String,
    status: Stage,
    confirmed_at: Option<String>,
    receipt: Option<Receipt>,
    record_id: Option<String>,
}

impl Filing {
    fn stamp(&self) -> Result<String, String> {
        digest(&(&self.filing_id, &self.request_id, &self.snapshot))
    }
    fn read(raw: &str) -> Result<Self, String> {
        let f: Self = serde_json::from_str(raw).map_err(|_| "办理单损坏，请人工核对")?;
        if f.stamp != f.stamp()?
            || (f.status == Stage::Received) != f.receipt.is_some()
            || f.receipt.as_ref().is_some_and(|r| !f.accepts(r))
        {
            return Err("办理单内容与核对摘要不符".into());
        }
        Ok(f)
    }
    fn accepts(&self, r: &Receipt) -> bool {
        r.filing_id == self.filing_id
            && r.stamp == self.stamp
            && r.service == self.snapshot.service
            && connector::known(&r.service)
            && r.number == self.number()
    }
    fn number(&self) -> String {
        format!("DEMO-{}", self.filing_id.replace('-', "").to_uppercase())
    }
    fn store(&self, db: &Connection) -> Result<(), String> {
        if db
            .execute(
                "UPDATE intake SET data=?1 WHERE matter=?2 AND id=?3",
                params![
                    serde_json::to_string(self).map_err(error)?,
                    self.snapshot.id,
                    self.filing_id
                ],
            )
            .map_err(error)?
            != 1
        {
            return Err("办理单未找到，请重新核对".into());
        }
        Ok(())
    }
    fn value(&self) -> Reply {
        serde_json::to_value(self).map_err(error)
    }
}
fn store(ws: &Workspace, file: &str, table: &str) -> Result<Connection, String> {
    let path = ws.root.join(file);
    if path.is_symlink() {
        return Err("演练库不能使用链接".into());
    }
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    let other: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%' AND (type!='table' OR name!=?1))", [table], |row| row.get(0)).map_err(error)?;
    if other {
        return Err("演练库内容与用途不符，请核对工作区".into());
    }
    Ok(c)
}
fn db(ws: &Workspace) -> Result<Connection, String> {
    let c = store(ws, "intake.sqlite", "intake")?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS intake(id TEXT PRIMARY KEY, matter TEXT NOT NULL, line TEXT NOT NULL,
                     request TEXT UNIQUE NOT NULL, input_hash TEXT NOT NULL, data TEXT NOT NULL);
                     CREATE INDEX IF NOT EXISTS intake_matter ON intake(matter,line);").map_err(error)?;
    Ok(c)
}
fn list(c: &Connection, id: &str, b: Option<&str>) -> Result<Vec<Filing>, String> {
    let mut stmt=c.prepare("SELECT id, data FROM intake WHERE matter=?1 AND (?2 IS NULL OR line=?2) ORDER BY rowid DESC").map_err(error)?;
    let mut rows = stmt.query(params![id, b]).map_err(error)?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().map_err(error)? {
        let key: String = r.get(0).map_err(error)?;
        let raw: String = r.get(1).map_err(error)?;
        let f = Filing::read(&raw)?;
        if f.snapshot.id != id || f.filing_id != key || b.is_some_and(|v| v != f.snapshot.branch_id)
        {
            return Err("办理对象不符".into());
        }
        out.push(f)
    }
    Ok(out)
}

fn prepare_delegated(ws: &Workspace, p: &Value, grants: &Connection, token_hash: &str) -> Reply {
    prepare(ws, &db(ws)?, p, Some((grants, token_hash)))
}
fn prepare(ws: &Workspace, c: &Connection, p: &Value, lease: Option<(&Connection, &str)>) -> Reply {
    strict(
        p,
        &[
            "id",
            "branchId",
            "revision",
            "requestId",
            "attachments",
            "counterparty",
            "scope",
            "fee",
        ],
    )?;
    let req = checked(p, "requestId", 140)?;
    if req.starts_with("assistant-intake-")
        && lease.is_none()
        && req
            .strip_prefix("assistant-intake-")
            .is_some_and(|s| Uuid::parse_str(s).is_ok())
    {
        return Err("请使用自己的独立请求号".into());
    }
    let input = digest(p)?;
    let replay: Option<(String, String)> = c
        .query_row(
            "SELECT input_hash,data FROM intake WHERE request=?1",
            [&req],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((hash, data)) = replay {
        let f = Filing::read(&data)?;
        if input != hash
            || f.snapshot.id != p["id"].as_str().unwrap_or_default()
            || f.request_id != req
        {
            return Err("请求号已用于不同内容".into());
        }
        return f.value();
    }
    let snapshot = Snapshot::new(ws, p)?;
    for old in list(c, &snapshot.id, Some(&snapshot.branch_id))? {
        match old.status {
            Stage::Discarded => continue,
            Stage::Prepared => return Err("此程序已有核对单，请打开或撤销原单".into()),
            Stage::Checking => return Err("收件结果待核，只能按原单查回执".into()),
            Stage::Received => return Err("此程序已经模拟收件，请查原单".into()),
        }
    }
    let mut f = Filing {
        filing_id: Uuid::new_v4().to_string(),
        request_id: req,
        prepared_at: now(),
        snapshot,
        stamp: String::new(),
        status: Stage::Prepared,
        confirmed_at: None,
        receipt: None,
        record_id: None,
    };
    if let Some((grants, hash)) = lease {
        handoff::recheck(grants, hash)?;
    }
    f.stamp = f.stamp()?;
    c.execute(
        "INSERT INTO intake(id,matter,line,request,input_hash,data) VALUES(?1,?2,?3,?4,?5,?6)",
        params![
            f.filing_id,
            f.snapshot.id,
            f.snapshot.branch_id,
            f.request_id,
            input,
            serde_json::to_string(&f).map_err(error)?
        ],
    )
    .map_err(error)?;
    f.value()
}
fn inbox(ws: &Workspace) -> Result<Connection, String> {
    let c = store(ws, "demo-firm-inbox.sqlite", "receipts")?;
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, receipt TEXT NOT NULL)",
    )
    .map_err(error)?;
    Ok(c)
}
fn deliver(ws: &Workspace, f: &Filing, attempted: &mut bool) -> Result<(), String> {
    // The receiver gets only the correlation tuple. No case files leave this device.
    if f.snapshot.service != MOCK {
        connector::receipt(ws, f, true, attempted)?;
        return Ok(());
    }
    let r = Receipt {
        number: f.number(),
        filing_id: f.filing_id.clone(),
        stamp: f.stamp.clone(),
        service: MOCK.into(),
        received_at: now(),
    };
    let db = inbox(ws)?;
    let raw = serde_json::to_string(&r).map_err(error)?;
    *attempted = true;
    db.execute(
        "INSERT INTO receipts(id,receipt) VALUES(?1,?2)",
        params![f.filing_id, raw],
    )
    .map_err(error)?;
    Ok(())
}
fn reconcile(ws: &Workspace, f: &mut Filing) -> Result<(), String> {
    if f.snapshot.service != MOCK {
        f.receipt = Some(connector::receipt(ws, f, false, &mut false)?);
        f.status = Stage::Received;
        return Ok(());
    }
    let raw: Option<String> = inbox(ws)?
        .query_row(
            "SELECT receipt FROM receipts WHERE id=?1",
            [&f.filing_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    let r: Receipt = serde_json::from_str(&raw.ok_or("尚未查到回执，请人工核对，不要重投")?)
        .map_err(|_| "回执无法核对")?;
    if !f.accepts(&r) {
        return Err("模拟回执与本案、目标或核对摘要不符，请人工核对".into());
    }
    f.status = Stage::Received;
    f.receipt = Some(r);
    Ok(())
}
fn record(ws: &Workspace, f: &mut Filing, p: &Value) -> Result<(), String> {
    let receipt = f.receipt.as_ref().ok_or("尚无已核回执")?;
    let s = &f.snapshot;
    let req = format!("{PREFIX}{}", f.filing_id);
    let note = format!(
        "【本机演示】{} 模拟收件 {}，时间 {}。办理单 {}，摘要 {}。不代表律所正式立案，未向外发送。",
        s.destination, receipt.number, receipt.received_at, f.filing_id, f.stamp
    );
    let find = |m: &Value| -> Result<Option<String>, String> {
        let rec = m["records"]
            .as_array()
            .ok_or("无法核对案卷记录")?
            .iter()
            .find(|r| r["requestId"] == req);
        match rec {
            None => Ok(None),
            Some(row) if row["branchId"] == s.branch_id && row["note"] == note => {
                Ok(Some(field(row, "id")?.into()))
            }
            _ => Err("已有同号记录，请回案核对".into()),
        }
    };
    let m = ledger(&ws.root, "matter.files", &json!({"id":s.id}))?;
    if let Some(id) = find(&m)? {
        f.record_id = Some(id);
        return Ok(());
    }
    if f.record_id.is_some()
        || m["revision"] != p["revision"]
        || m["writable"] != true
        || m["status"] == "archived"
    {
        return Err("请先回原案核对修订和已有工作记录".into());
    }
    let updated = ledger(
        &ws.root,
        "work.record",
        &json!({
            "id":s.id,"branchId":s.branch_id,"revision":p["revision"],"actor":"我","requestId":req,"note":note,"minutes":0
        }),
    )?;
    f.record_id = Some(find(&updated)?.ok_or("请查回执原号，核对原案记录")?);
    Ok(())
}
pub(super) fn reserved(request: &str) -> bool {
    request
        .strip_prefix(PREFIX)
        .is_some_and(|id| id.len() == 36 && Uuid::parse_str(id).is_ok())
}
pub(super) fn execute(ws: &Workspace, op: &str, p: &Value) -> Reply {
    if !ws.demo {
        return Err("律所收案演练仅在演示工作区开放".into());
    }
    let id = field(p, "id")?;
    let c = db(ws)?;
    if op == "filing.prepare" {
        return prepare(ws, &c, p, None);
    }
    if op == "filing.list" {
        strict(p, &["id", "branchId"])?;
        ledger(&ws.root, "matter.get", &json!({"id":id}))?;
        let branch = p
            .get("branchId")
            .map(|_| field(p, "branchId"))
            .transpose()?;
        return serde_json::to_value(list(&c, id, branch)?).map_err(error);
    }
    let key = field(p, "filingId")?;
    let raw: String = c
        .query_row(
            "SELECT data FROM intake WHERE id=?1 AND matter=?2",
            params![key, id],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
        .ok_or("本案没有这张办理单")?;
    let mut f = Filing::read(&raw)?;
    if f.filing_id != key || f.snapshot.id != id {
        return Err("办理对象不符".into());
    }
    if op != "filing.reconcile" && (p["confirm"] != true || p["stamp"] != f.stamp) {
        return Err("需本人核对当前办理单和摘要并确认".into());
    }
    match op {
        "filing.confirm" => {
            strict(
                p,
                &["id", "filingId", "stamp", "confirm", "simulateInterruption"],
            )?;
            if p.get("simulateInterruption")
                .is_some_and(|v| !v.is_boolean())
            {
                return Err("请明确是否演练响应中断".into());
            }
            match f.status {
                Stage::Received => return f.value(),
                Stage::Checking => return Err("收件结果待核，只能按原单查回执".into()),
                Stage::Discarded => return Err("办理单已撤销".into()),
                Stage::Prepared => (),
            }
            let current = Snapshot::new(ws, &serde_json::to_value(&f.snapshot).map_err(error)?)?;
            if current != f.snapshot {
                return Err("案卷、目标或材料已变化，请重新核对".into());
            }
            f.status = Stage::Checking;
            f.confirmed_at = Some(now());
            f.store(&c)?;
            let mut attempted = false;
            let result = deliver(ws, &f, &mut attempted);
            if result.is_err() && !attempted {
                // No call or INSERT could have reached the receiver. Any
                // uncertain outcome stays Checking, even on timeout or EOF.
                f.status = Stage::Prepared;
                f.confirmed_at = None;
                f.store(&c)?;
                return Err("办理请求尚未发出，已保留核对单。请检查本机演练服务后重新确认".into());
            }
            if result.is_err() || p["simulateInterruption"] == true {
                return f.value();
            }
            reconcile(ws, &mut f)?;
        }
        "filing.reconcile" => {
            strict(p, &["id", "filingId"])?;
            if f.status == Stage::Received {
                return f.value();
            }
            if f.status != Stage::Checking {
                return Err("当前没有待核回执".into());
            }
            reconcile(ws, &mut f)?;
        }
        "filing.discard" => {
            strict(p, &["id", "filingId", "confirm", "stamp"])?;
            if f.status == Stage::Discarded {
                return f.value();
            }
            if f.status != Stage::Prepared {
                return Err("仅能撤销尚未确认的核对单".into());
            }
            f.status = Stage::Discarded;
        }
        "filing.record" => {
            strict(p, &["id", "filingId", "stamp", "confirm", "revision"])?;
            if p["revision"].as_u64().is_none() {
                return Err("请提供案卷修订号".into());
            }
            record(ws, &mut f, p)?;
        }
        _ => return Err("未知收案操作".into()),
    }
    f.store(&c)?;
    f.value()
}
