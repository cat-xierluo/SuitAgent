//! Owner-only, workspace-local navigation state. No document or draft contents.
use super::{error, Reply};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Component, Path};

const STORE: &str = "session.sqlite";
#[derive(Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Session {
    revision: u64,
    tabs: Vec<Tab>,
    active: Option<String>,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Tab {
    id: String,
    branch_id: Option<String>,
    section: String,
    position: Option<Position>,
    review_id: Option<String>,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Position {
    path: String,
    version: String,
    page: Option<u32>,
}
fn id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
impl Session {
    fn validate(&self) -> Result<(), String> {
        if self.revision >= 9_007_199_254_740_991 || self.tabs.len() > 50 {
            return Err("会话版本或标签数量无效".into());
        }
        for (i, t) in self.tabs.iter().enumerate() {
            if !id(&t.id)
                || self.tabs[..i].iter().any(|x| x.id == t.id)
                || t.branch_id.as_deref().is_some_and(|v| !id(v))
                || t.review_id.as_deref().is_some_and(|v| !id(v))
                || !matches!(
                    t.section.as_str(),
                    "overview" | "read" | "reviews" | "records"
                )
            {
                return Err("会话标签无效".into());
            }
            if let Some(p) = &t.position {
                let path = Path::new(&p.path);
                if p.path.len() > 1024
                    || p.path.contains('\\')
                    || p.path.contains(':')
                    || p.path.chars().any(char::is_control)
                    || path
                        .components()
                        .any(|c| !matches!(c, Component::Normal(_)))
                    || p.path.is_empty()
                    || !p.version.starts_with("sha256:")
                    || p.version.len() != 71
                    || !p.version[7..].bytes().all(|c| c.is_ascii_hexdigit())
                    || p.page.is_some_and(|n| n == 0 || n > 100_000)
                {
                    return Err("会话文件定位无效".into());
                }
            }
        }
        if self
            .active
            .as_ref()
            .is_some_and(|v| !self.tabs.iter().any(|t| &t.id == v))
        {
            return Err("当前标签不在会话内".into());
        }
        Ok(())
    }
}
fn empty(db: &Connection) -> Result<bool, String> {
    db.query_row("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
        r.get(0)
    })
    .map_err(error)
}
fn load(db: &Connection) -> Result<Session, String> {
    let raw: Option<String> = db
        .query_row(
            "SELECT value FROM preferences WHERE key='session.v1'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    let v: Session = match raw {
        Some(s) => serde_json::from_str(&s).map_err(|_| "无法读取上次工作设置")?,
        None => Session::default(),
    };
    v.validate()?;
    Ok(v)
}
pub(crate) fn read(root: &Path) -> Reply {
    let path = root.join(STORE);
    if !path.try_exists().map_err(error)? && !path.is_symlink() {
        return Ok(json!(Session::default()));
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    Ok(json!(if empty(&db)? {
        Session::default()
    } else {
        load(&db)?
    }))
}
pub(crate) fn update(root: &Path, p: &Value) -> Reply {
    let mut wanted: Session = serde_json::from_value(p.clone()).map_err(|_| "会话字段无效")?;
    wanted.validate()?;
    let mut db = Connection::open_with_flags(
        root.join(STORE),
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    if empty(&tx)? {
        tx.execute_batch("CREATE TABLE preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .map_err(error)?;
    }
    let old = load(&tx)?;
    if old.revision != wanted.revision {
        return Err("上次工作已在其他窗口更改，请重新打开应用后核对。".into());
    }
    if wanted != old {
        wanted.revision += 1;
        let raw = serde_json::to_string(&wanted).map_err(error)?;
        tx.execute("INSERT INTO preferences(key,value) VALUES ('session.v1',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![raw]).map_err(error)?;
    }
    tx.commit().map_err(error)?;
    Ok(json!(wanted))
}
