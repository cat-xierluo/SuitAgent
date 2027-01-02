//! Desktop-only, offline-first catalog. The package is a single bounded UTF-8
//! document. No extraction, shell, installation hooks, networking or provider calls.
mod catalog;
#[cfg(test)]
mod tests;
use super::{error, field, Reply, Workspace};
use catalog::{digest, version, Feed, Package, BASE, LATEST, LIMIT};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use uuid::Uuid;

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

#[derive(Serialize, Deserialize, Clone)]
struct Installed {
    entry: Value,
    current: Package,
    previous: Option<Package>,
    enabled: bool,
}

type State = BTreeMap<String, Installed>;

fn read_state(db: &Connection) -> Result<State, String> {
    let mut q = db
        .prepare("SELECT id, data FROM installed")
        .map_err(error)?;
    let rows = q
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(error)?;
    let mut state = State::new();
    for row in rows {
        let (id, text) = row.map_err(error)?;
        let entry: Installed = serde_json::from_str(&text).map_err(|_| "已安装技能记录损坏")?;
        if id != "demo-intake-check"
            || entry.current.id != id
            || entry.entry["id"] != id
            || entry.entry["kind"] != "skill"
        {
            return Err("已安装技能标识不符".into());
        }
        state.insert(id, entry);
    }
    Ok(state)
}

fn check_package(db: &Connection, feed: &Feed, p: &Package) -> Result<(), String> {
    let sha: String = db
        .query_row(
            "SELECT hash FROM seen WHERE id=? AND version=?",
            params![p.id, p.version],
            |r| r.get(0),
        )
        .map_err(error)?;
    if sha != p.sha256
        || digest(&p.content) != sha
        || !p.permissions.is_empty()
        || feed
            .package(&p.id, &p.version)
            .ok()
            .and_then(|signed| serde_json::to_value(signed).ok())
            != serde_json::to_value(p).ok()
    {
        return Err("文档完整性检查失败，请卸载后重新安装".into());
    }
    Ok(())
}

fn register(db: &Connection, feed: &Feed) -> Result<(), String> {
    for p in &feed.packages {
        db.execute(
            "INSERT OR IGNORE INTO seen VALUES (?,?,?)",
            params![p.id, p.version, p.sha256],
        )
        .map_err(error)?;
        check_package(db, feed, p)?;
    }
    Ok(())
}

fn catalog(feed: &Feed, state: &State, demo: bool, cached: bool) -> Reply {
    let mut items = vec![];
    let removed = state
        .iter()
        .filter(|(id, _)| feed.entry(id).is_none())
        .map(|(_, i)| &i.entry);
    for e in feed.entries().chain(removed) {
        let id = field(e, "id")?;
        let latest = field(e, "version")?;
        let existing = state.get(id);
        let reason = if feed.entry(id).is_some() {
            feed.blocked(e, demo)
        } else {
            Some("已下架，仅保留本机安装")
        };
        let installed = existing.map(|i| i.current.version.as_str());
        let mut versions = feed
            .packages
            .iter()
            .filter(|p| p.id == id)
            .map(|p| version(&p.version))
            .collect::<Result<Vec<_>, _>>()?;
        versions.sort_unstable_by(|a, b| b.cmp(a));
        let can_update = reason.is_none()
            && installed
                .map(version)
                .transpose()?
                .is_some_and(|v| versions.first().is_some_and(|new| new > &v));
        let mut item = e.clone();
        let extra = json!({
            "example":id.starts_with("demo-"),"installed":installed,
            "previous":existing.and_then(|i|i.previous.as_ref()).map(|p|&p.version),
            "enabled":existing.is_some_and(|i|i.enabled),
            "installable":reason.is_none(),"reason":reason,"canUpdate":can_update,
            "changes":feed.package(id,latest).map(|p|p.changes.as_str()).unwrap_or(""),
            "versions":versions.iter().map(ToString::to_string).collect::<Vec<_>>()
        });
        item.as_object_mut()
            .ok_or("条目格式错误")?
            .extend(extra.as_object().unwrap().clone());
        items.push(item);
    }
    Ok(
        json!({"source":feed.source,"serial":feed.serial,"origin":if cached{"cached"}else{"bundled"},
        "commit":feed.fingerprint,"minClient":feed.min_client,"expired":feed.expired(),"items":items}),
    )
}

// New unsigned requests never contain paths, document bytes or capability grants.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    action: String,
    version: Option<String>,
}

fn transition(
    db: &Connection,
    feed: &Feed,
    state: &State,
    demo: bool,
    request: &Value,
) -> Result<(String, Option<Installed>, Value), String> {
    let r: Request = serde_json::from_value(request.clone()).map_err(|_| "无效的扩展操作")?;
    let id = &r.id;
    let before = state.get(id);
    if feed.expired() && !matches!(r.action.as_str(), "disable" | "uninstall") {
        return Err("目录已过期，请更新".into());
    }
    if (r.action != "install" && r.version.is_some()) || (!demo && id.starts_with("demo-")) {
        return Err("请核对当前工作区和版本".into());
    }
    let next = match r.action.as_str() {
        "install" | "update" => {
            let e = feed.entry(id).ok_or("未找到可安装的条目")?;
            if let Some(reason) = feed.blocked(e, demo) {
                return Err(reason.into());
            }
            if (r.action == "install") != before.is_none() {
                return Err("安装状态已变化，请重新加载".into());
            }
            let v = r.version.as_deref().unwrap_or(field(e, "version")?);
            let pkg = feed.package(id, v)?;
            if let Some(old) = before {
                check_package(db, feed, &old.current)?;
                if version(v)? <= version(&old.current.version)? {
                    return Err("没有可用更新".into());
                }
            }
            // Switching document contents always requires a fresh enable action.
            Some(Installed {
                entry: e.clone(),
                current: pkg.clone(),
                previous: before.map(|old| old.current.clone()),
                enabled: false,
            })
        }
        "rollback" | "enable" | "disable" => {
            let mut next = before.ok_or("尚未安装")?.clone();
            if r.action == "rollback" {
                next.current = next.previous.take().ok_or("没有上一版本")?;
                next.enabled = false;
            } else {
                let enable = r.action == "enable";
                if next.enabled == enable {
                    return Err("启用状态已变化".into());
                }
                next.enabled = enable;
            }
            Some(next)
        }
        "uninstall" if before.is_some() => None,
        _ => return Err("此操作不可用".into()),
    };
    let selected = next.as_ref().or(before).ok_or("尚未安装")?;
    let pkg = &selected.current;
    if next.is_some() && r.action != "disable" {
        check_package(db, feed, pkg)?
    }
    let preview = json!({"id":id,"version":pkg.version,"permissions":pkg.permissions,"sha256":pkg.sha256,
        "changes":pkg.changes,"action":r.action,"serial":feed.serial,"installed":before.map(|x|&x.current.version),
        "enabled":before.is_some_and(|x|x.enabled),"source":feed.source,"commit":feed.fingerprint,
        "priorChanges":before.map(|x|&x.current.changes)});
    Ok((r.id, next, preview))
}

fn sync_file() -> Result<String, String> {
    use std::io::Read;
    let Some(path) = std::env::var_os("SUITAGENT_COMMUNITY_FILE").map(std::path::PathBuf::from)
    else {
        return Ok(LATEST.to_owned());
    };
    if !path.is_absolute() || path.is_symlink() || !path.is_file() {
        return Err("本机签名目录不可用，已保留缓存".into());
    }
    let mut text = String::new();
    std::fs::File::open(&path)
        .and_then(|f| f.take(LIMIT as u64 + 1).read_to_string(&mut text))
        .map_err(|_| "无法读取本机签名目录，已保留缓存")?;
    Ok(text)
}

fn execute(db: &Connection, demo: bool, op: &str, p: Value) -> Reply {
    let input = p.as_object().ok_or("扩展参数须为对象")?;
    let keys: &[&str] = match op {
        "list" | "refresh" => &[],
        "import" => &["bundle"],
        "use" => &["id"],
        "apply" => &["token"],
        "plan" => &["id", "action", "version"],
        _ => return Err("不支持的扩展操作".into()),
    };
    if input.keys().any(|k| !keys.contains(&k.as_str())) {
        return Err("扩展参数不受支持".into());
    }
    let cache: Option<String> = db
        .query_row("SELECT bundle FROM source WHERE slot=1", [], |r| r.get(0))
        .optional()
        .map_err(error)?;
    let feed = Feed::parse(cache.as_deref().unwrap_or(BASE))?;
    let state = read_state(db)?;
    match op {
        "list" => catalog(&feed, &state, demo, cache.is_some()),
        "refresh" | "import" => {
            let data = if op == "refresh" {
                sync_file()?
            } else {
                field(&p, "bundle")?.to_owned()
            };
            let fresh = Feed::parse(&data)?;
            if fresh.expired() {
                return Err("该目录已过期".into());
            }
            if fresh.serial < feed.serial
                || (fresh.serial == feed.serial && fresh.fingerprint != feed.fingerprint)
            {
                return Err("目录序号过旧或与本机记录冲突".into());
            }
            register(db, &feed)?;
            register(db, &fresh)?;
            db.execute("INSERT OR REPLACE INTO source VALUES(1,?)", [&data])
                .map_err(error)?;
            db.execute("DELETE FROM preview", []).map_err(error)?;
            catalog(&fresh, &state, demo, true)
        }
        "use" => {
            let id = field(&p, "id")?;
            if !demo || feed.expired() {
                return Err("当前工作区或目录不可用".into());
            }
            let i = state
                .get(id)
                .filter(|i| i.enabled && (demo || !id.starts_with("demo-")))
                .ok_or("请先在当前工作区启用技能")?;
            check_package(db, &feed, &i.current)?;
            Ok(
                json!({"id":id,"name":i.entry["name"],"version":i.current.version,"sha256":i.current.sha256,"content":i.current.content}),
            )
        }
        "plan" => {
            if !matches!(p["action"].as_str(), Some("disable" | "uninstall")) {
                register(db, &feed)?;
            }
            let (_, _, mut view) = transition(db, &feed, &state, demo, &p)?;
            let token = Uuid::new_v4().to_string();
            db.execute(
                "INSERT OR REPLACE INTO preview VALUES (1,?,?,?,?)",
                params![token, now() + 300, p.to_string(), view.to_string()],
            )
            .map_err(error)?;
            view["token"] = json!(token);
            Ok(view)
        }
        "apply" => {
            let token = field(&p, "token")?;
            let (request, expected): (String, String) = db
                .query_row(
                    "SELECT request, expected FROM preview WHERE slot=1 AND token=? AND expires>?",
                    params![token, now()],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(error)?
                .ok_or("操作预览已失效，请重新确认")?;
            let (id, next, view) = transition(
                db,
                &feed,
                &state,
                demo,
                &serde_json::from_str(&request).map_err(error)?,
            )?;
            if view != serde_json::from_str::<Value>(&expected).map_err(error)? {
                return Err("扩展状态已变，请重新确认".into());
            }
            if let Some(value) = next {
                db.execute(
                    "INSERT OR REPLACE INTO installed VALUES (?,?)",
                    params![id, serde_json::to_string(&value).map_err(error)?],
                )
                .map_err(error)?;
            } else {
                db.execute("DELETE FROM installed WHERE id=?", [&id])
                    .map_err(error)?;
            }
            db.execute("DELETE FROM preview", []).map_err(error)?;
            catalog(&feed, &read_state(db)?, demo, cache.is_some())
        }
        _ => unreachable!(),
    }
}

impl Workspace {
    /// Called by the owner desktop only. Deliberately absent from CLI, grants and MCP.
    pub fn desktop_extensions(&self, op: &str, params: Value) -> Reply {
        let _gate = self.gate()?;
        let path = self.root.join("extensions-demo.sqlite");
        if path.is_symlink() {
            return Err("扩展存储路径异常".into());
        }
        let mut db = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .map_err(error)?;
        let tx = db.transaction().map_err(error)?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS source(slot INTEGER PRIMARY KEY,bundle TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS seen(id TEXT,version TEXT,hash TEXT NOT NULL,PRIMARY KEY(id,version));
        CREATE TABLE IF NOT EXISTS installed(id TEXT PRIMARY KEY,data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS preview(slot INTEGER PRIMARY KEY,token TEXT,expires INTEGER,request TEXT,expected TEXT);").map_err(error)?;
        let reply = execute(&tx, self.demo, op, params)?;
        tx.commit().map_err(error)?;
        Ok(reply)
    }
}
