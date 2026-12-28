//! 案卷整理标注：独立于可重建的正文缓存。
use super::{
    case_root, excluded_metadata, excluded_name, extension, open_case_file, param, path_string,
    resolve,
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::Read,
    path::Path,
    time::{Duration, UNIX_EPOCH},
};
use walkdir::WalkDir;

// Enumeration and read budgets are independent; verification uses bounded streaming memory.
const ENTRIES: usize = 5000;
const BYTES: u64 = 64 * 1024 * 1024;
const DEEP_BYTES: u64 = 1024 * 1024 * 1024;
const FILE_BYTES: u64 = 300 * 1024 * 1024;
const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS annotations (matter TEXT NOT NULL,path TEXT NOT NULL,version TEXT,revision INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(matter,path)); CREATE TABLE IF NOT EXISTS views (matter TEXT NOT NULL,name TEXT NOT NULL,revision INTEGER NOT NULL,filter TEXT NOT NULL,PRIMARY KEY(matter,name));";

fn err<E: std::fmt::Display>(e: E) -> String {
    format!("案卷整理数据库错误：{e}")
}
fn valid_path(s: &str, root_ok: bool) -> Result<(), String> {
    if (s.is_empty() && !root_ok)
        || s.starts_with('/')
        || s.contains('\\')
        || s.contains('\0')
        || (!s.is_empty()
            && s.split('/')
                .any(|x| x.is_empty() || x == "." || x == ".." || excluded_name(x.as_ref())))
    {
        return Err("案卷相对路径不合法".into());
    }
    Ok(())
}
fn db(workspace: &Path, write: bool) -> Result<Connection, String> {
    let root = fs::canonicalize(workspace).map_err(|_| "工作区不可访问")?;
    let path = root.join("library.sqlite");
    if !path.exists() {
        if !write {
            let c = Connection::open_in_memory().map_err(err)?;
            c.execute_batch(SCHEMA).map_err(err)?;
            return Ok(c);
        }
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&path) {
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(err(e)),
        }
    }
    let md = fs::symlink_metadata(&path).map_err(err)?;
    if excluded_metadata(&md) || !md.is_file() {
        return Err("整理数据库路径不安全".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if md.nlink() != 1 || md.mode() & 0o077 != 0 || md.uid() != unsafe { libc::geteuid() } {
            return Err("整理数据库必须仅本机所有者可访问，且不能是硬链接".into());
        }
    }
    #[cfg(windows)]
    {
        let file = fs::File::open(&path).map_err(err)?;
        if windows_identity(&file)?.2 != 1 {
            return Err("整理数据库不能是硬链接".into());
        }
    }
    let flags = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    let c = Connection::open_with_flags(path, flags).map_err(err)?;
    c.busy_timeout(Duration::from_secs(2)).map_err(err)?;
    if write {
        c.execute_batch(SCHEMA).map_err(err)?;
    }
    Ok(c)
}
fn hardlinked(md: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        md.is_file() && md.nlink() != 1
    }
    #[cfg(not(unix))]
    {
        let _ = md;
        false
    }
}
fn mode_readable(md: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if md.is_dir() {
            md.mode() & 0o111 != 0
        } else {
            md.mode() & 0o444 != 0
        }
    }
    #[cfg(not(unix))]
    {
        let _ = md;
        true
    }
}
fn check_access(root: &Path, path: &str) -> Result<(), String> {
    let mut cursor = root.to_path_buf();
    if !mode_readable(&fs::symlink_metadata(&cursor).map_err(err)?) {
        return Err("案件目录无法读取".into());
    }
    for part in path.split('/') {
        cursor.push(part);
        let md = fs::symlink_metadata(&cursor).map_err(|_| "路径不可读取")?;
        if excluded_metadata(&md) || !mode_readable(&md) {
            return Err("路径不可读取或包含链接".into());
        }
    }
    Ok(())
}
#[cfg(windows)]
fn windows_identity(file: &fs::File) -> Result<(u32, u64, u32), String> {
    let info = crate::windows_files::info(file)?;
    Ok((
        info.volume,
        ((info.index_high as u64) << 32) | info.index_low as u64,
        info.links,
    ))
}
/// Validate intake attachments without loading their bodies into the editor.
/// This is the same streaming check and byte ceiling used during material selection.
pub fn verify_selection<'a>(
    matter: &Value,
    files: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> Result<(), String> {
    let root = case_root(matter)?;
    let mut left = DEEP_BYTES;
    for (path, version) in files {
        if fingerprint(&root, path, &mut left)? != version {
            return Err("原件已换版，请重新选件核对。".into());
        }
    }
    Ok(())
}

fn fingerprint(root: &Path, path: &str, budget: &mut u64) -> Result<String, String> {
    valid_path(path, false)?;
    check_access(root, path)?;
    resolve(root, path)?;
    let mut f = open_case_file(root, path)?;
    let before = f.metadata().map_err(err)?;
    #[cfg(windows)]
    let identity = {
        let identity = windows_identity(&f)?;
        if identity.2 != 1 {
            return Err("文件为硬链接".into());
        }
        identity
    };
    if !before.is_file() || hardlinked(&before) {
        return Err("文件不可读或为硬链接".into());
    }
    if before.len() > FILE_BYTES || before.len() > *budget {
        return Err("超过本次核验预算".into());
    }
    *budget -= before.len();
    let mut hasher = Sha256::new();
    let mut remaining = before.len();
    let mut buffer = [0u8; 64 * 1024];
    while remaining > 0 {
        let limit = (remaining as usize).min(buffer.len());
        let n = match f.read(&mut buffer[..limit]) {
            Ok(0) => return Err("文件核验时发生变化".into()),
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(err(e)),
        };
        hasher.update(&buffer[..n]);
        remaining -= n as u64;
    }
    let after = f.metadata().map_err(err)?;
    if before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || hardlinked(&after)
    {
        return Err("文件核验时发生变化".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.ino() != after.ino()
            || before.dev() != after.dev()
            || before.ctime() != after.ctime()
            || before.ctime_nsec() != after.ctime_nsec()
        {
            return Err("文件核验时发生变化".into());
        }
    }
    #[cfg(windows)]
    if windows_identity(&f)? != identity {
        return Err("文件核验时发生变化".into());
    }
    // Ensure the path still names the opened file, rather than an externally replaced inode.
    let current = fs::metadata(resolve(root, path)?).map_err(err)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if current.ino() != after.ino() || current.dev() != after.dev() || hardlinked(&current) {
            return Err("文件核验时发生变化".into());
        }
    }
    #[cfg(windows)]
    if windows_identity(&open_case_file(root, path)?)? != identity {
        return Err("文件核验时发生变化".into());
    }
    #[cfg(not(unix))]
    {
        if current.len() != after.len() || current.modified().ok() != after.modified().ok() {
            return Err("文件核验时发生变化".into());
        }
    }
    Ok(format!("sha256:{:x}", hasher.finalize()))
}
#[derive(Clone)]
struct Annotation {
    version: Option<String>,
    revision: i64,
    data: Value,
}
fn annotations(c: &Connection, id: &str) -> Result<BTreeMap<String, Annotation>, String> {
    let mut q = c
        .prepare("SELECT path,version,revision,data FROM annotations WHERE matter=?1 ORDER BY path")
        .map_err(err)?;
    let rows = q
        .query_map([id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(err)?;
    let mut out = BTreeMap::new();
    for row in rows {
        let (path, version, revision, data) = row.map_err(err)?;
        let data = serde_json::from_str(&data).map_err(err)?;
        out.insert(
            path,
            Annotation {
                version,
                revision,
                data,
            },
        );
    }
    Ok(out)
}
fn item(
    path: &str,
    md: Option<&fs::Metadata>,
    v: Option<String>,
    a: Option<&Annotation>,
    state: &str,
) -> Value {
    let name = path.rsplit('/').next().unwrap_or(path);
    let mut result = json!({"path":path,"name":name,"isDir":md.map(|m|m.is_dir()).unwrap_or(false),"extension":extension(Path::new(path)),"size":md.filter(|m|m.is_file()).map(|m|m.len()),"modified":md.and_then(|m|m.modified().ok()).and_then(|t|t.duration_since(UNIX_EPOCH).ok()).map(|d|d.as_millis() as u64).unwrap_or(0),"version":v,"favorite":false,"tags":[],"groups":[],"note":"","state":state,"linkedVersion":a.and_then(|x|x.version.clone()),"revision":a.map(|x|x.revision).unwrap_or(0)});
    if let Some(a) = a {
        for key in ["favorite", "tags", "groups", "note"] {
            result[key] = a.data[key].clone();
        }
    }
    result
}
fn scan(c: &Connection, root: &Path, id: &str, deep: bool) -> Result<Value, String> {
    let ann = annotations(c, id)?;
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let mut hashes: HashMap<String, Vec<String>> = HashMap::new();
    let mut budget = if deep { DEEP_BYTES } else { BYTES };
    let mut skipped = 0usize;
    let mut truncated = false;
    let mut complete = true;
    // Count every yielded entry, including excluded ones, before deciding whether to descend.
    let mut walker = WalkDir::new(root)
        .min_depth(1)
        .follow_links(false)
        .into_iter();
    let mut entries = Vec::new();
    let mut visited = 0usize;
    while let Some(entry) = walker.next() {
        visited += 1;
        if visited > ENTRIES {
            truncated = true;
            complete = false;
            break;
        }
        let entry = match entry {
            Ok(e) => e,
            Err(_) => {
                skipped += 1;
                complete = false;
                continue;
            }
        };
        if excluded_name(entry.file_name()) {
            if entry.file_type().is_dir() {
                walker.skip_current_dir();
            }
            continue;
        }
        let Some(path) = path_string(root, entry.path()) else {
            skipped += 1;
            complete = false;
            if entry.file_type().is_dir() {
                walker.skip_current_dir();
            }
            continue;
        };
        let md = match fs::symlink_metadata(entry.path()) {
            Ok(m) => m,
            Err(_) => {
                skipped += 1;
                complete = false;
                if entry.file_type().is_dir() {
                    walker.skip_current_dir();
                }
                continue;
            }
        };
        if excluded_metadata(&md) || !mode_readable(&md) || (!md.is_file() && !md.is_dir()) {
            skipped += 1;
            complete = false;
            if entry.file_type().is_dir() {
                walker.skip_current_dir();
            }
            continue;
        }
        entries.push((path, md));
    }
    // Allocate the limited read budget to previously linked material first.
    entries.sort_by(|a, b| {
        ann.contains_key(&b.0)
            .cmp(&ann.contains_key(&a.0))
            .then_with(|| a.0.cmp(&b.0))
    });
    for (path, md) in entries {
        seen.insert(path.clone());
        let v = if md.is_file() {
            match fingerprint(root, &path, &mut budget) {
                Ok(v) => Some(v),
                Err(_) => {
                    complete = false;
                    None
                }
            }
        } else {
            None
        };
        if let Some(v) = &v {
            hashes.entry(v.clone()).or_default().push(path.clone());
        }
        let a = ann.get(&path);
        let state = if md.is_file() && v.is_none() {
            "unverified"
        } else if let Some(a) = a {
            if md.is_dir() || a.version != v {
                "changed"
            } else {
                "ok"
            }
        } else {
            "ok"
        };
        items.push(item(&path, Some(&md), v, a, state));
    }
    for (path, a) in &ann {
        if !seen.contains(path) {
            // Absence is checked independently of the scan and hash budgets.
            let missing = absent(root, path).unwrap_or(false);
            let mut i = item(
                path,
                None,
                None,
                Some(a),
                if missing { "missing" } else { "unverified" },
            );
            if missing && complete {
                if let Some(v) = &a.version {
                    if let Some(paths) = hashes.get(v) {
                        if paths.len() == 1 && !ann.contains_key(&paths[0]) {
                            i["suggestedPath"] = json!(paths[0]);
                        }
                    }
                }
            }
            items.push(i);
        }
    }
    items.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    let mut q = c
        .prepare("SELECT name,filter,revision FROM views WHERE matter=?1 ORDER BY name")
        .map_err(err)?;
    let rows = q
        .query_map([id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .map_err(err)?;
    let mut views = Vec::new();
    for r in rows {
        let (name, filter, revision) = r.map_err(err)?;
        let filter: Value = serde_json::from_str(&filter).map_err(err)?;
        views.push(json!({"name":name,"filter":filter,"revision":revision}));
    }
    Ok(json!({"items":items,"views":views,"skipped":skipped,"truncated":truncated}))
}
fn rev(v: &Value) -> Result<i64, String> {
    v.as_i64()
        .filter(|x| *x >= 0)
        .ok_or_else(|| "修订号不合法".into())
}
fn data(v: &Value) -> Result<Value, String> {
    let favorite = v
        .get("favorite")
        .and_then(Value::as_bool)
        .ok_or("星标不合法")?;
    for k in ["tags", "groups"] {
        let a = v
            .get(k)
            .and_then(Value::as_array)
            .ok_or("标签或分组不合法")?;
        if a.len() > 100
            || a.iter().any(|x| {
                x.as_str()
                    .map(|s| s.is_empty() || s.len() > 256)
                    .unwrap_or(true)
            })
        {
            return Err("标签或分组不合法".into());
        }
    }
    let note = v
        .get("note")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 65536)
        .ok_or("备注不合法")?;
    Ok(json!({"favorite":favorite,"tags":v["tags"],"groups":v["groups"],"note":note}))
}
fn stored(c: &Connection, id: &str, path: &str) -> Result<Option<Annotation>, String> {
    let row: Option<(Option<String>, i64, String)> = c
        .query_row(
            "SELECT version,revision,data FROM annotations WHERE matter=?1 AND path=?2",
            params![id, path],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(err)?;
    row.map(|(version, revision, d)| {
        Ok(Annotation {
            version,
            revision,
            data: serde_json::from_str(&d).map_err(err)?,
        })
    })
    .transpose()
}
/// Query the stored association before a move. This does not inspect the case file;
/// the caller must verify the actual source version and authorize the move independently.
pub fn annotation_revision(
    workspace: &Path,
    id: &str,
    path: &str,
    version: &str,
) -> Result<Option<i64>, String> {
    if id.is_empty() {
        return Err("案件标识不合法".into());
    }
    valid_path(path, false)?;
    let expected = supplied_version(&Value::String(version.to_owned()))?;
    match stored(&db(workspace, false)?, id, path)? {
        None => Ok(None),
        Some(a) if a.version == expected => Ok(Some(a.revision)),
        Some(_) => Err("原标注版本与待移动文件不一致，须先核对".into()),
    }
}
// Only a genuinely absent component proves absence; inaccessible or linked ancestors do not.
fn absent(root: &Path, path: &str) -> Result<bool, String> {
    valid_path(path, false)?;
    let mut cursor = root.to_path_buf();
    if !mode_readable(&fs::symlink_metadata(&cursor).map_err(err)?) {
        return Err("案件目录无法读取".into());
    }
    for part in path.split('/') {
        cursor.push(part);
        match fs::symlink_metadata(&cursor) {
            Ok(md) if excluded_metadata(&md) || !mode_readable(&md) => {
                return Err("原路径含链接或不可用项目".into())
            }
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(true),
            Err(_) => return Err("原文件状态无法核实".into()),
        }
    }
    Ok(false)
}
fn current(root: &Path, path: &str, budget: &mut u64) -> Result<Option<String>, String> {
    valid_path(path, false)?;
    check_access(root, path)?;
    let resolved = resolve(root, path)?;
    let md = fs::symlink_metadata(&resolved).map_err(err)?;
    if md.is_dir() {
        Err("目录本身不支持标注，请选择具体文件".into())
    } else {
        fingerprint(root, path, budget).map(Some)
    }
}
fn supplied_version(v: &Value) -> Result<Option<String>, String> {
    match v {
        Value::Null => Ok(None),
        Value::String(s)
            if s.len() == 71
                && s.starts_with("sha256:")
                && s[7..]
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) =>
        {
            Ok(Some(s.clone()))
        }
        _ => Err("文件版本不合法".into()),
    }
}
fn filter(v: &Value) -> Result<Value, String> {
    for k in ["query", "tag", "group", "extension", "scope"] {
        if v.get(k)
            .and_then(Value::as_str)
            .filter(|s| s.len() <= 4096)
            .is_none()
        {
            return Err("筛选条件不合法".into());
        }
    }
    valid_path(v["scope"].as_str().unwrap(), true)?;
    if v.get("favorite").and_then(Value::as_bool).is_none() {
        return Err("筛选条件不合法".into());
    }
    Ok(v.clone())
}
/// Caller must perform the local-owner authorization before invoking this module.
pub fn execute(workspace: &Path, matter: &Value, op: &str, p: &Value) -> Result<Value, String> {
    let id = param(p, "id")?;
    if id.is_empty() || matter.get("id").and_then(Value::as_str) != Some(id) {
        return Err("案件标识不匹配".into());
    }
    let root = case_root(matter)?;
    if fs::canonicalize(workspace)
        .map_err(|_| "工作区不可访问")?
        .starts_with(&root)
    {
        return Err("工作区不能位于案卷目录中".into());
    }
    if op == "library.scan" {
        let deep = match p.get("deep") {
            None | Some(Value::Bool(false)) => false,
            Some(Value::Bool(true)) => true,
            _ => return Err("deep 必须为布尔值".into()),
        };
        return scan(&db(workspace, false)?, &root, id, deep);
    }
    if matter.get("writable").and_then(Value::as_bool) != Some(true) {
        return Err("此案件只读，无法修改整理标注".into());
    }
    let mut c = db(workspace, true)?;
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let mut budget = DEEP_BYTES;
    let result = match op {
        "library.annotate" => {
            let entries = p
                .get("items")
                .and_then(Value::as_array)
                .filter(|x| !x.is_empty() && x.len() <= 500)
                .ok_or("请选择要标注的项目")?;
            let mut paths = HashSet::new();
            for e in entries {
                let path = param(e, "path")?;
                if !paths.insert(path) {
                    return Err("同一路径不能重复提交".into());
                }
                let expected = supplied_version(e.get("version").ok_or("缺少文件版本")?)?;
                let revision = rev(&e["revision"])?;
                let next = revision.checked_add(1).ok_or("修订号溢出")?;
                let payload = data(e)?;
                let old = stored(&tx, id, path)?;
                if old.as_ref().map(|x| x.revision).unwrap_or(0) != revision {
                    return Err("标注已被修改，请刷新后重试".into());
                }
                let now = current(&root, path, &mut budget)?;
                if now != expected || old.as_ref().is_some_and(|x| x.version != now) {
                    return Err("文件已换版或未核验，请先明确确认关联".into());
                }
                tx.execute("INSERT INTO annotations VALUES (?1,?2,?3,?4,?5) ON CONFLICT(matter,path) DO UPDATE SET version=excluded.version,revision=excluded.revision,data=excluded.data",params![id,path,now,next,payload.to_string()]).map_err(err)?;
            }
            json!({"updated":entries.len()})
        }
        "library.relink" => {
            let path = param(p, "path")?;
            let target = param(p, "target")?;
            valid_path(path, false)?;
            valid_path(target, false)?;
            let old = stored(&tx, id, path)?.ok_or("原标注不存在")?;
            if old.revision != rev(&p["revision"])? {
                return Err("标注已被修改，请刷新后重试".into());
            }
            let v = supplied_version(p.get("version").ok_or("缺少文件版本")?)?
                .ok_or("目标必须是文件")?;
            if current(&root, target, &mut budget)? != Some(v.clone()) {
                return Err("目标文件已换版".into());
            }
            if path != target && stored(&tx, id, target)?.is_some() {
                return Err("目标已有标注".into());
            }
            if path == target {
                if old.version.as_ref() == Some(&v) {
                    return Err("文件版本未变，无需重新关联".into());
                }
            } else {
                if old.version.as_ref() != Some(&v) {
                    return Err("跨路径关联须与原标注版本一致".into());
                }
                match current(&root, path, &mut budget) {
                    Ok(existing) if existing == old.version => {
                        return Err("原文件仍存在且版本未变".into())
                    }
                    Ok(None) => return Err("原文件路径已变成文件夹，不能关联".into()),
                    Ok(Some(_)) => (),
                    Err(_) => {
                        if !absent(&root, path)? {
                            return Err("原文件状态无法核实".into());
                        }
                    }
                }
            }
            tx.execute(
                "DELETE FROM annotations WHERE matter=?1 AND path=?2",
                params![id, path],
            )
            .map_err(err)?;
            tx.execute(
                "INSERT INTO annotations VALUES (?1,?2,?3,?4,?5)",
                params![
                    id,
                    target,
                    v,
                    old.revision.checked_add(1).ok_or("修订号溢出")?,
                    old.data.to_string()
                ],
            )
            .map_err(err)?;
            json!({"updated":1})
        }
        "library.view.save" => {
            let name = param(p, "name")?;
            if name.trim().is_empty() || name.len() > 256 {
                return Err("视图名称不合法".into());
            }
            let f = filter(&p["filter"])?;
            let revision = rev(&p["revision"])?;
            let existing: Option<i64> = tx
                .query_row(
                    "SELECT revision FROM views WHERE matter=?1 AND name=?2",
                    params![id, name],
                    |r| r.get(0),
                )
                .optional()
                .map_err(err)?;
            if existing.unwrap_or(0) != revision {
                return Err("视图已被修改，请刷新后重试".into());
            }
            tx.execute("INSERT INTO views VALUES (?1,?2,?3,?4) ON CONFLICT(matter,name) DO UPDATE SET revision=excluded.revision,filter=excluded.filter",params![id,name,revision.checked_add(1).ok_or("修订号溢出")?,f.to_string()]).map_err(err)?;
            json!({"updated":1})
        }
        "library.view.delete" => {
            let name = param(p, "name")?;
            let revision = rev(&p["revision"])?;
            if tx
                .execute(
                    "DELETE FROM views WHERE matter=?1 AND name=?2 AND revision=?3",
                    params![id, name, revision],
                )
                .map_err(err)?
                != 1
            {
                return Err("视图不存在或已被修改".into());
            }
            json!({"updated":1})
        }
        _ => return Err("未知案卷整理操作".into()),
    };
    tx.commit().map_err(err)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        path::PathBuf,
        sync::atomic::{AtomicUsize, Ordering},
    };
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    struct Fixture {
        base: PathBuf,
        root: PathBuf,
        workspace: PathBuf,
        matter: Value,
    }
    impl Fixture {
        fn new() -> Self {
            let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../target/library-tests")
                .join(format!(
                    "suitagent-library-{}-{}",
                    std::process::id(),
                    NEXT.fetch_add(1, Ordering::SeqCst)
                ));
            let root = base.join("case");
            let workspace = base.join("workspace");
            fs::create_dir_all(&root).unwrap();
            fs::create_dir_all(&workspace).unwrap();
            let matter = json!({"id":"a","path":root,"writable":true});
            Self {
                base,
                root,
                workspace,
                matter,
            }
        }
        fn call(&self, op: &str, p: Value) -> Result<Value, String> {
            execute(&self.workspace, &self.matter, op, &p)
        }
        fn scan(&self) -> Value {
            self.call("library.scan", json!({"id":"a"})).unwrap()
        }
        fn put(&self, name: &str, s: &str) {
            fs::write(self.root.join(name), s).unwrap()
        }
        fn at(&self, path: &str) -> Value {
            self.scan()["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|i| i["path"] == path)
                .unwrap()
                .clone()
        }
        fn annotate(&self, path: &str, version: Value, revision: i64) -> Result<Value, String> {
            self.call("library.annotate",json!({"id":"a","items":[{"path":path,"version":version,"revision":revision,"favorite":true,"tags":["证据"],"groups":["庭审"],"note":"待核"}]}))
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }
    #[test]
    fn library_scan_annotation_version_and_isolation() {
        let f = Fixture::new();
        f.put("甲.txt", "原件");
        let v = f.at("甲.txt")["version"].clone();
        f.annotate("甲.txt", v.clone(), 0).unwrap();
        let i = f.at("甲.txt");
        assert_eq!(i["revision"], 1);
        assert_eq!(i["state"], "ok");
        assert!(f.annotate("甲.txt", v.clone(), 0).is_err());
        f.put("甲.txt", "修改");
        let changed = f.at("甲.txt");
        assert_eq!(changed["state"], "changed");
        assert!(f.annotate("甲.txt", changed["version"].clone(), 1).is_err());
        f.call("library.relink",json!({"id":"a","path":"甲.txt","target":"甲.txt","version":changed["version"],"revision":1})).unwrap();
        assert_eq!(f.at("甲.txt")["state"], "ok");
        let other = json!({"id":"b","path":f.root,"writable":true});
        let s = execute(&f.workspace, &other, "library.scan", &json!({"id":"b"})).unwrap();
        assert_eq!(s["items"][0]["revision"], 0);
        let ro = json!({"id":"a","path":f.root,"writable":false});
        assert!(execute(&f.workspace, &ro, "library.annotate", &json!({"id":"a"})).is_err());
        assert!(execute(&f.workspace, &ro, "library.scan", &json!({"id":"a"})).is_ok());
    }
    #[test]
    fn library_move_ambiguity_and_atomic_batch() {
        let f = Fixture::new();
        f.put("甲.txt", "同内容");
        f.put("乙.txt", "其他");
        let a = f.at("甲.txt");
        let b = f.at("乙.txt");
        let entries = json!({"id":"a","items":[{"path":"甲.txt","version":a["version"],"revision":0,"favorite":true,"tags":[],"groups":[],"note":""},{"path":"乙.txt","version":b["version"],"revision":2,"favorite":true,"tags":[],"groups":[],"note":""}]});
        assert!(f.call("library.annotate", entries).is_err());
        assert_eq!(f.at("甲.txt")["revision"], 0);
        f.annotate("甲.txt", a["version"].clone(), 0).unwrap();
        fs::rename(f.root.join("甲.txt"), f.root.join("丙.txt")).unwrap();
        assert_eq!(f.at("甲.txt")["suggestedPath"], "丙.txt");
        f.put("丁.txt", "同内容");
        assert!(f.at("甲.txt").get("suggestedPath").is_none());
        let target = f.at("丙.txt");
        f.call("library.relink",json!({"id":"a","path":"甲.txt","target":"丙.txt","version":target["version"],"revision":1})).unwrap();
        assert_eq!(f.at("丙.txt")["note"], "待核");
        assert!(f.annotate("../outside", Value::Null, 0).is_err());
    }
    #[test]
    fn library_views_and_budgets() {
        let f = Fixture::new();
        let filter =
            json!({"query":"证据","tag":"","group":"","extension":"","favorite":false,"scope":""});
        f.call(
            "library.view.save",
            json!({"id":"a","name":"证据","filter":filter,"revision":0}),
        )
        .unwrap();
        assert!(f
            .call(
                "library.view.save",
                json!({"id":"a","name":"证据","filter":filter,"revision":0})
            )
            .is_err());
        assert_eq!(f.scan()["views"][0]["revision"], 1);
        assert!(f
            .call(
                "library.view.delete",
                json!({"id":"a","name":"证据","revision":2})
            )
            .is_err());
        f.call(
            "library.view.delete",
            json!({"id":"a","name":"证据","revision":1}),
        )
        .unwrap();
        let big = fs::File::create(f.root.join("大文件")).unwrap();
        big.set_len(FILE_BYTES + 1).unwrap();
        assert_eq!(f.at("大文件")["state"], "unverified");
    }
    #[cfg(unix)]
    #[test]
    fn library_hardlinks_and_symlinks_are_not_inherited() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        f.put("原件", "内容");
        let v = f.at("原件")["version"].clone();
        f.annotate("原件", v, 0).unwrap();
        fs::rename(f.root.join("原件"), f.root.join("目标")).unwrap();
        symlink(f.root.join("目标"), f.root.join("原件")).unwrap();
        let target = f.at("目标");
        assert!(f.call("library.relink",json!({"id":"a","path":"原件","target":"目标","version":target["version"],"revision":1})).is_err());
        fs::hard_link(f.root.join("目标"), f.root.join("另一份")).unwrap();
        assert_eq!(f.at("目标")["state"], "unverified");
    }
    #[test]
    fn library_deep_streaming_priority_and_missing() {
        let f = Fixture::new();
        f.put("标注小件", "虚构材料");
        let small = f.at("标注小件")["version"].clone();
        f.annotate("标注小件", small.clone(), 0).unwrap();
        let above_old_limit = fs::File::create(f.root.join("中等扫描件")).unwrap();
        above_old_limit.set_len(17 * 1024 * 1024).unwrap();
        let medium = f.at("中等扫描件")["version"].clone();
        assert!(medium.is_string());
        f.annotate("中等扫描件", medium.clone(), 0).unwrap();
        let huge = fs::File::create(f.root.join("更大扫描件")).unwrap();
        huge.set_len(BYTES + 1).unwrap();
        assert_eq!(f.at("更大扫描件")["state"], "unverified");
        assert_eq!(f.at("标注小件")["state"], "ok");
        fs::remove_file(f.root.join("标注小件")).unwrap();
        assert_eq!(f.at("标注小件")["state"], "missing");
        let deep = f
            .call("library.scan", json!({"id":"a", "deep":true}))
            .unwrap();
        let big = deep["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["path"] == "更大扫描件")
            .unwrap();
        assert_eq!(big["state"], "ok");
        let big_version = big["version"].clone();
        f.annotate("更大扫描件", big_version.clone(), 0).unwrap();
        assert_eq!(
            annotation_revision(
                &f.workspace,
                "a",
                "更大扫描件",
                big_version.as_str().unwrap()
            )
            .unwrap(),
            Some(1)
        );
        assert!(
            annotation_revision(&f.workspace, "a", "更大扫描件", small.as_str().unwrap()).is_err()
        );
        assert_eq!(
            annotation_revision(&f.workspace, "a", "不存在", small.as_str().unwrap()).unwrap(),
            None
        );
        fs::rename(f.root.join("更大扫描件"), f.root.join("移动扫描件")).unwrap();
        f.call("library.relink", json!({"id":"a","path":"更大扫描件","target":"移动扫描件","version":big_version,"revision":1})).unwrap();
        assert!(f
            .call("library.scan", json!({"id":"a", "deep":"yes"}))
            .is_err());
    }
    #[test]
    fn no_path_only_labels_on_directories() {
        let f = Fixture::new();
        fs::create_dir(f.root.join("收件")).unwrap();
        assert!(f.annotate("收件", Value::Null, 0).is_err());
    }
    #[test]
    fn library_relink_rejects_other_content_and_directory_replacement() {
        let f = Fixture::new();
        f.put("旧", "甲");
        f.put("新", "乙");
        let a = f.at("旧")["version"].clone();
        let b = f.at("新")["version"].clone();
        f.annotate("旧", a.clone(), 0).unwrap();
        fs::remove_file(f.root.join("旧")).unwrap();
        assert!(f
            .call(
                "library.relink",
                json!({"id":"a","path":"旧","target":"新","version":b,"revision":1})
            )
            .is_err());
        f.put("相同", "甲");
        fs::create_dir(f.root.join("旧")).unwrap();
        assert_eq!(f.at("旧")["state"], "changed");
        assert!(f
            .call(
                "library.relink",
                json!({"id":"a","path":"旧","target":"相同","version":a,"revision":1})
            )
            .is_err());
    }
    #[cfg(unix)]
    #[test]
    fn library_unreadable_and_linked_directories_stay_unverified() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let f = Fixture::new();
        fs::create_dir(f.root.join("目录")).unwrap();
        f.put("目录/原件", "甲");
        let v = f.at("目录/原件")["version"].clone();
        f.annotate("目录/原件", v.clone(), 0).unwrap();
        fs::set_permissions(f.root.join("目录"), fs::Permissions::from_mode(0o0)).unwrap();
        assert_eq!(f.at("目录/原件")["state"], "unverified");
        fs::set_permissions(f.root.join("目录"), fs::Permissions::from_mode(0o700)).unwrap();
        fs::rename(f.root.join("目录"), f.root.join("移动目录")).unwrap();
        symlink(f.root.join("移动目录"), f.root.join("目录")).unwrap();
        assert_eq!(f.at("目录/原件")["state"], "unverified");
        assert!(f.call("library.relink",json!({"id":"a","path":"目录/原件","target":"移动目录/原件","version":v,"revision":1})).is_err());
    }
    #[test]
    fn library_hidden_entries_are_bounded_and_do_not_skip_siblings() {
        let f = Fixture::new();
        f.put(".hidden", "不可见");
        f.put("可见", "可见");
        assert_eq!(f.at("可见")["state"], "ok");
        for i in 0..=ENTRIES {
            fs::write(f.root.join(format!(".隐藏{i}")), "").unwrap();
        }
        assert_eq!(f.scan()["truncated"], true);
    }
}
