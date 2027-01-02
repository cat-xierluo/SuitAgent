//! Delegations cover operations in this client. They are not an OS sandbox.
//! A process with direct access to the owner's files also has owner privileges.
use super::{error, field, ledger, Identity, Reply};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;
use uuid::Uuid;

const BASIC: &[&str] = &["capabilities", "matter.list", "matter.get"];
const RECORD: &[&str] = &["work.record", "receipt.get"];
const LOCAL: &[&str] = &[
    "app.snapshot",
    "connector.get",
    "connector.bind",
    "connector.probe",
    "channel.list",
    "channel.bind",
    "channel.simulate",
    "channel.revoke",
    "channel.decide",
    "handoff.create",
    "handoff.list",
    "handoff.revoke",
    "attention.list",
    "attention.put",
    "settings.sidebar.get",
    "settings.sidebar.update",
    "reminders.status",
    "matter.create",
    "matter.update",
    "matter.connect",
    "matter.rebind.preview",
    "matter.rebind",
    "matter.adopt",
    "branch.add",
    "branch.update",
    "client.summary",
    "filing.confirm",
    "filing.discard",
    "filing.list",
    "filing.prepare",
    "filing.reconcile",
    "filing.record",
    "doc.inspect",
    "doc.snapshot",
    "project.report.confirm",
    "project.report.export",
    "project.report.get",
    "project.report.list",
    "project.report.preview",
    "review.draft.delete",
    "review.draft.list",
    "review.draft.put",
    "settings.portfolio.get",
    "settings.portfolio.update",
    "settings.session.get",
    "settings.session.update",
    "project.batch.preview",
    "project.batch.apply",
    "project.list",
    "project.get",
    "project.create",
    "project.save",
    "project.patch",
    "project.export",
    "project.preview",
    "agent.roles",
    "agent.list",
    "agent.role",
    "agent.assign",
    "agent.correction.inspect",
    "agent.correction.rebind",
    "agent.correction.record",
    "agent.run",
    "agent.review",
    "agent.history",
    "agent.evidence",
    "agent.export",
    "agent.models",
    "agent.preview",
    "agent.generate",
    "connection.list",
    "connection.routes",
    "connection.route",
    "connection.discover",
    "connection.inspect",
    "connection.save",
    "connection.select",
    "connection.models",
    "connection.test",
    "connection.version",
    "connection.update.inspect",
    "connection.remove",
    "connection.preview",
    "connection.generate",
    "connection.dismiss",
    "grant.create",
    "grant.list",
    "grant.revoke",
    "draft.list",
    "draft.put",
    "draft.read",
    "draft.drop",
    "doc.list",
    "doc.read",
    "doc.stat",
    "doc.versions",
    "doc.create",
    "doc.save",
    "file.list",
    "file.read",
    "file.excerpt",
    "file.search",
    "file.intake",
    "file.import",
    "file.locate",
    "file.mkdir",
    "file.plan",
    "file.relocate",
    "library.scan",
    "library.annotate",
    "library.relink",
    "library.view.save",
    "library.view.delete",
    "calendar.list",
    "calendar.exchange.export",
    "calendar.exchange.import",
    "calendar.exchange.list",
    "calendar.exchange.decide",
    "calendar.exchange.disconnect",
    "calendar.save",
    "calendar.delete",
    "matter.event.save",
    "matter.event.delete",
];
pub(crate) fn known(op: &str) -> bool {
    BASIC.contains(&op) || RECORD.contains(&op) || LOCAL.contains(&op)
}

pub(crate) struct User {
    pub name: String,
    pub matter: Option<String>,
    record: bool,
}
impl User {
    pub fn operations(&self) -> Vec<&'static str> {
        let mut ops = BASIC.to_vec();
        if self.record {
            ops.extend(RECORD)
        }
        if self.matter.is_none() {
            ops.extend(LOCAL)
        }
        ops
    }
    pub fn visible(&self, mut v: Value) -> Value {
        if self.matter.is_none() {
            return v;
        }
        fn redact(v: &mut Value) {
            if let Some(map) = v.as_object_mut() {
                map.remove("path");
                if let Some(r) = map.get_mut("result") {
                    redact(r)
                }
            } else if let Some(array) = v.as_array_mut() {
                array.iter_mut().for_each(redact)
            }
        }
        redact(&mut v);
        v
    }
}
fn db(root: &Path) -> Result<Connection, String> {
    let c = Connection::open_with_flags(
        root.join("access.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY,token_hash TEXT UNIQUE NOT NULL,label TEXT NOT NULL,matter TEXT NOT NULL,record INTEGER NOT NULL,expires INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0)").map_err(error)?;
    Ok(c)
}
fn digest(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}
pub(crate) fn authorize(root: &Path, who: &Identity, op: &str, p: &Value) -> Result<User, String> {
    let user = match who {
        Identity::Owner => User {
            name: "我".into(),
            matter: None,
            record: true,
        },
        Identity::Delegated(token) => {
            if token.is_empty() {
                return Err("受托调用缺少凭证".into());
            }
            let c = db(root)?;
            let (name,id,record)=c.query_row("SELECT label,matter,record FROM grants WHERE token_hash=?1 AND revoked=0 AND expires>?2",params![digest(token),Utc::now().timestamp()],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,bool>(2)?))).optional().map_err(error)?.ok_or("授权无效、已撤回或已过期")?;
            if matches!(op, "matter.get" | "work.record") && p["id"] != id {
                return Err("当前授权不含此案".into());
            }
            if op == "work.record" {
                let fields = [
                    "id",
                    "branchId",
                    "requestId",
                    "revision",
                    "note",
                    "minutes",
                    "reviewAt",
                ];
                if p.as_object()
                    .unwrap()
                    .keys()
                    .any(|k| !fields.contains(&k.as_str()))
                {
                    return Err("登记权限仅可补工作记录、时长和回看日".into());
                }
            }
            User {
                name: format!("受托 · {name}"),
                matter: Some(id),
                record,
            }
        }
    };
    if !user.operations().contains(&op) {
        return Err("操作未开放或超出当前授权".into());
    }
    Ok(user)
}
pub(crate) fn manage(root: &Path, op: &str, p: &Value) -> Reply {
    let c = db(root)?;
    match op {
        "grant.create" => {
            let label = field(p, "label")?.trim();
            if label.chars().count() > 50 || label.chars().any(char::is_control) {
                return Err("助理名称无效".into());
            }
            let matter = field(p, "id")?;
            let m = ledger(root, "matter.get", &json!({"id":matter}))?;
            if m["writable"] != true {
                return Err("只能为已接管、可核对的案卷创建授权".into());
            }
            let record = match field(p, "scope")? {
                "read" => false,
                "record" => true,
                _ => return Err("scope 须为 read 或 record".into()),
            };
            let hours = p["hours"]
                .as_i64()
                .filter(|h| (1..=720).contains(h))
                .ok_or("有效时长须为 1–720 个整小时")?;
            let expires = Utc::now() + chrono::Duration::hours(hours);
            let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
            let id = Uuid::new_v4().to_string();
            c.execute(
                "INSERT INTO grants VALUES(?1,?2,?3,?4,?5,?6,0)",
                params![
                    id,
                    digest(&token),
                    label,
                    matter,
                    record,
                    expires.timestamp()
                ],
            )
            .map_err(error)?;
            Ok(json!({"grantId":id,"token":token,"expires":expires.to_rfc3339()}))
        }
        "grant.revoke" => {
            let id = field(p, "grantId")?;
            let changed = c
                .execute("UPDATE grants SET revoked=1 WHERE id=?1", [id])
                .map_err(error)?;
            if changed == 0 {
                return Err("授权不存在".into());
            }
            Ok(json!({"grantId":id,"revoked":true}))
        }
        "grant.list" => {
            let mut q=c.prepare("SELECT id,label,matter,record,expires FROM grants WHERE revoked=0 AND expires>?1 ORDER BY expires").map_err(error)?;
            let rows=q.query_map([Utc::now().timestamp()],|r|{
                let stamp=r.get::<_,i64>(4)?;
                Ok(json!({"grantId":r.get::<_,String>(0)?,"label":r.get::<_,String>(1)?,"id":r.get::<_,String>(2)?,
                    "scope":if r.get::<_,bool>(3)?{"record"}else{"read"},
                    "expires":DateTime::from_timestamp(stamp,0).map(|d|d.to_rfc3339())}))
            }).map_err(error)?.collect::<Result<Vec<_>,_>>().map_err(error)?;
            Ok(json!(rows))
        }
        _ => Err("未识别的授权操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn db_opens_normal_file() {
        let dir = tempfile::tempdir().unwrap();
        db(dir.path()).unwrap();
        // Reopening the existing database keeps working.
        db(dir.path()).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn db_rejects_symlinked_database() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("elsewhere.sqlite");
        std::os::unix::fs::symlink(&target, dir.path().join("access.sqlite")).unwrap();
        assert!(db(dir.path()).is_err());
        assert!(!target.exists());
    }
}
