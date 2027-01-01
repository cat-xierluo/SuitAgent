//! Local display choices, never permissions. The workspace gate serializes writers.
use super::{error, Reply};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

const PAGES: [&str; 8] = [
    "home",
    "today",
    "cases",
    "projects",
    "files",
    "calendar",
    "agents",
    "legal-tools",
];
const STORE: &str = "preferences.sqlite";

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Sidebar {
    revision: u64,
    hidden: Vec<String>,
    show_recent: bool,
}

impl Default for Sidebar {
    fn default() -> Self {
        Self {
            revision: 0,
            hidden: vec![],
            show_recent: true,
        }
    }
}

impl Sidebar {
    fn public(&self) -> Value {
        json!({"revision": self.revision, "hidden": self.hidden,
            "showRecent": self.show_recent, "available": PAGES})
    }

    fn validate(&self) -> Result<(), String> {
        if self.revision > 9_007_199_254_740_991 {
            return Err("侧栏版本无效。".into());
        }
        if self.hidden.len() > PAGES.len()
            || self
                .hidden
                .iter()
                .enumerate()
                .any(|(i, id)| !PAGES.contains(&id.as_str()) || self.hidden[..i].contains(id))
        {
            return Err("只能收起已列出的业务入口，每个入口填写一次。设置和更多始终保留。".into());
        }
        Ok(())
    }

    // A first write interrupted before COMMIT can leave a zero-byte file or
    // an empty SQLite database. Never silently initialize an unrelated schema.
    fn uninitialized(db: &Connection) -> Result<bool, String> {
        db.query_row("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
            r.get(0)
        })
        .map_err(error)
    }

    fn load(db: &Connection) -> Result<Self, String> {
        let raw: Option<String> = db
            .query_row(
                "SELECT value FROM preferences WHERE key='sidebar.v1'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        let Some(raw) = raw else {
            return Ok(Self::default());
        };
        let settings: Self =
            serde_json::from_str(&raw).map_err(|_| "无法读取侧栏偏好，请核对本机设置。")?;
        settings.validate()?;
        Ok(settings)
    }
}

// Listing cases, opening the app and reading defaults must not create the store.
pub(crate) fn read(root: &Path) -> Reply {
    let path = root.join(STORE);
    if !path.try_exists().map_err(error)? && !path.is_symlink() {
        return Ok(Sidebar::default().public());
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(error)?;
    if Sidebar::uninitialized(&db)? {
        return Ok(Sidebar::default().public());
    }
    Ok(Sidebar::load(&db)?.public())
}

pub(crate) fn update(root: &Path, p: &Value) -> Reply {
    let revision = p["revision"].as_u64().ok_or("请先读取侧栏当前版本。")?;
    if p.as_object().is_none_or(|o| {
        o.keys()
            .any(|k| !matches!(k.as_str(), "revision" | "hidden" | "showRecent"))
    }) {
        return Err("未识别的侧栏字段，请核对 settings.sidebar.update 参数。".into());
    }
    let hidden: Option<Vec<String>> = p
        .get("hidden")
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|_| "hidden 需要入口标识数组。")?;
    let recent = p
        .get("showRecent")
        .map(|v| v.as_bool().ok_or("showRecent 需要布尔值。"))
        .transpose()?;
    if hidden.is_none() && recent.is_none() {
        return Err("请提供 hidden 或 showRecent。".into());
    }
    let mut desired = Sidebar {
        revision,
        hidden: hidden.clone().unwrap_or_default(),
        show_recent: recent.unwrap_or(true),
    };
    desired.validate()?;
    desired
        .hidden
        .sort_by_key(|id| PAGES.iter().position(|k| id == k));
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
    if Sidebar::uninitialized(&tx)? {
        tx.execute_batch("CREATE TABLE preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .map_err(error)?;
    }
    let old = Sidebar::load(&tx)?;
    if old.revision != revision {
        return Err("侧栏设置已在别处更改。请重新读取后再调整。".into());
    }
    if hidden.is_none() {
        desired.hidden.clone_from(&old.hidden);
    }
    if recent.is_none() {
        desired.show_recent = old.show_recent;
    }
    if desired != old {
        desired.revision += 1;
        desired.validate()?;
        let raw = serde_json::to_string(&desired).map_err(error)?;
        tx.execute(
            "INSERT INTO preferences(key,value) VALUES ('sidebar.v1',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![raw],
        ).map_err(error)?;
    }
    tx.commit().map_err(error)?;
    Ok(desired.public())
}
