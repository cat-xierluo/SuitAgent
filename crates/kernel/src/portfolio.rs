//! Personal portfolio preferences; no case records are stored here.
use super::{error, Reply};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

const KEYS: [&str; 6] = ["name", "stage", "blocker", "next", "owner", "date"];
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Sort {
    key: String,
    direction: i8,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    filter: String,
    view: String,
    query: String,
    owner: String,
    kind: String,
    issue: String,
    sort: Vec<Sort>,
    columns: Vec<String>,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct View {
    id: String,
    name: String,
    config: Config,
}
#[derive(Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Store {
    revision: u64,
    views: Vec<View>,
    default_id: Option<String>,
}
impl Store {
    fn validate(&self) -> Result<(), String> {
        if self.revision > 9_007_199_254_740_991 || self.views.len() > 100 {
            return Err("视图数量或版本无效。".into());
        }
        for (i, v) in self.views.iter().enumerate() {
            let c = &v.config;
            if v.id.is_empty()
                || v.id.len() > 80
                || !v
                    .id
                    .chars()
                    .all(|x| x.is_ascii_alphanumeric() || x == '-' || x == '_')
                || v.name.trim().is_empty()
                || v.name.chars().count() > 80
                || self.views[..i]
                    .iter()
                    .any(|x| x.id == v.id || x.name.trim() == v.name.trim())
            {
                return Err("视图标识或名称无效或重复。".into());
            }
            if !["active", "all", "attention", "watching", "archived", "mine"]
                .contains(&c.filter.as_str())
                || !["matter", "followup"].contains(&c.view.as_str())
                || !["", "诉讼", "非诉"].contains(&c.kind.as_str())
                || !["", "blocked", "unaccepted", "error"].contains(&c.issue.as_str())
                || c.query.chars().count() > 500
                || c.owner.chars().count() > 200
            {
                return Err("视图筛选条件无效。".into());
            }
            if c.columns.len() > 5
                || c.columns
                    .iter()
                    .enumerate()
                    .any(|(j, k)| !KEYS[1..].contains(&k.as_str()) || c.columns[..j].contains(k))
                || c.sort.len() > 6
                || c.sort.iter().enumerate().any(|(j, s)| {
                    !KEYS.contains(&s.key.as_str())
                        || ![-1, 1].contains(&s.direction)
                        || c.sort[..j].iter().any(|x| x.key == s.key)
                })
            {
                return Err("视图列或排序无效。".into());
            }
        }
        if self
            .default_id
            .as_ref()
            .is_some_and(|id| !self.views.iter().any(|v| &v.id == id))
        {
            return Err("默认视图不存在。".into());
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
fn load(db: &Connection) -> Result<Store, String> {
    let raw: Option<String> = db
        .query_row(
            "SELECT value FROM preferences WHERE key='portfolio.views.v1'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    let state: Store = match raw {
        Some(raw) => {
            serde_json::from_str(&raw).map_err(|_| "无法读取个人视图，请核对本机设置。")?
        }
        None => Store::default(),
    };
    state.validate()?;
    Ok(state)
}
pub(crate) fn read(root: &Path) -> Reply {
    let path = root.join("preferences.sqlite");
    if !path.try_exists().map_err(error)? && !path.is_symlink() {
        return Ok(json!(Store::default()));
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    Ok(json!(if empty(&db)? {
        Store::default()
    } else {
        load(&db)?
    }))
}
pub(crate) fn update(root: &Path, p: &Value) -> Reply {
    let mut desired: Store =
        serde_json::from_value(p.clone()).map_err(|_| "视图参数无效，请先读取当前版本。")?;
    desired.validate()?;
    let mut db = Connection::open_with_flags(
        root.join("preferences.sqlite"),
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
    if old.revision != desired.revision {
        return Err("个人视图已在别处更改，请重新读取后再操作。".into());
    }
    if old != desired {
        desired.revision = desired.revision.checked_add(1).ok_or("视图版本无效。")?;
        desired.validate()?;
        tx.execute("INSERT INTO preferences(key,value) VALUES ('portfolio.views.v1',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![serde_json::to_string(&desired).map_err(error)?]).map_err(error)?;
    }
    tx.commit().map_err(error)?;
    Ok(json!(desired))
}
