use super::*;

// Identity is local to this workspace and never written into the case.
#[cfg(unix)]
fn filesystem_info(path: &Path) -> Option<(String, u64)> {
    use std::os::unix::fs::MetadataExt;
    let m = fs::symlink_metadata(path).ok()?;
    let id = if m.ino() == 0 {
        String::new()
    } else {
        format!("unix:{}:{}", m.dev(), m.ino())
    };
    Some((id, m.nlink()))
}

#[cfg(windows)]
fn filesystem_info(path: &Path) -> Option<(String, u64)> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    #[repr(C)]
    struct Info {
        attributes: u32,
        creation_low: u32,
        creation_high: u32,
        access_low: u32,
        access_high: u32,
        write_low: u32,
        write_high: u32,
        volume: u32,
        size_high: u32,
        size_low: u32,
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut Info) -> i32;
    }
    let f = OpenOptions::new()
        .read(true)
        .custom_flags(0x02000000 | 0x00200000)
        .open(path)
        .ok()?;
    let mut info = std::mem::MaybeUninit::<Info>::uninit();
    if unsafe { GetFileInformationByHandle(f.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return None;
    }
    let info = unsafe { info.assume_init() };
    if info.attributes & 0x400 != 0 {
        return None;
    }
    let id = if info.index_high == 0 && info.index_low == 0 {
        String::new()
    } else {
        format!(
            "windows:{}:{}:{}",
            info.volume, info.index_high, info.index_low
        )
    };
    Some((id, info.links as u64))
}
#[cfg(not(any(unix, windows)))]
fn filesystem_info(_: &Path) -> Option<(String, u64)> {
    None
}

fn identity(path: &Path) -> Option<String> {
    filesystem_info(path).map(|v| v.0).filter(|v| !v.is_empty())
}
fn bound(c: &Connection, id: &str) -> R<Option<String>> {
    c.query_row(
        "SELECT identity FROM directory_identity WHERE matter_id=?1",
        [id],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}

pub(super) fn verify_bound(c: &Connection, m: &Matter) -> R<()> {
    if let (Some(saved), Some(actual)) = (bound(c, &m.id)?, identity(Path::new(&m.path))) {
        if saved != actual {
            return Err("案卷目录身份已变化，请核对原件及副本".into());
        }
    }
    Ok(())
}

pub(super) fn require_files(c: &Connection, m: &Matter, expected: &str) -> R<()> {
    let path = Path::new(&m.path);
    if !path.is_dir() || checked_path(path, false).is_err() {
        return Err("案卷目录不可用，请核对原位置".into());
    }
    if let Some(saved) = bound(c, &m.id)? {
        if Some(saved) != identity(path) {
            return Err("案卷目录身份已变化或不可核验。请恢复原件后再读取。".into());
        }
    } else if !expected.is_empty()
        && file_hash(&path.join(FILE)).ok().flatten().as_deref() != Some(expected)
    {
        return Err("无法确认案卷目录和台账，请先核对原件".into());
    }
    Ok(())
}

// Initialize old workspaces only at the registered path and only after byte verification.
pub(super) fn remember(c: &Connection, m: &Matter, expected: &str) -> R<()> {
    if bound(c, &m.id)?.is_some() {
        return Ok(());
    }
    let pending: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pending WHERE matter_id=?1)",
            [&m.id],
            |r| r.get(0),
        )
        .map_err(err)?;
    if pending {
        return Ok(());
    }
    let path = Path::new(&m.path);
    if checked_path(path, false).is_err() || !path.is_dir() {
        return Ok(());
    }
    if expected.is_empty() {
        if !matches!(fs::symlink_metadata(path.join(FILE)),Err(e) if e.kind()==std::io::ErrorKind::NotFound)
        {
            return Ok(());
        }
    } else if checked_path(&path.join(FILE), false).is_err()
        || file_hash(&path.join(FILE)).ok().flatten().as_deref() != Some(expected)
    {
        return Ok(());
    }
    if let Some(id) = identity(path) {
        c.execute(
            "INSERT OR IGNORE INTO directory_identity(matter_id,identity) VALUES(?1,?2)",
            params![m.id, id],
        )
        .map_err(err)?;
    }
    Ok(())
}

// Inspect every existing component, including Windows junctions, without following links.
fn checked_path(path: &Path, missing_allowed: bool) -> R<bool> {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, Component::CurDir | Component::ParentDir))
    {
        return Err("路径必须是无穿越的绝对路径".into());
    }
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component.as_os_str());
        if matches!(component, Component::Prefix(_)) {
            continue;
        }
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                #[cfg(windows)]
                let reparse = {
                    use std::os::windows::fs::MetadataExt;
                    meta.file_attributes() & 0x400 != 0
                };
                #[cfg(not(windows))]
                let reparse = false;
                if meta.file_type().is_symlink() || reparse {
                    return Err("路径包含符号链接或重解析点，请选择安全目录".into());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && missing_allowed => {
                return Ok(false)
            }
            Err(e) => return Err(format!("无法核实路径 {}: {e}", current.display())),
        }
    }
    Ok(true)
}

fn check(c: &Connection, p: &Value) -> R<(Matter, String, String, Option<String>, &'static str)> {
    let id = required(p, "id")?;
    if !valid_id(id) {
        return Err("无效案卷 ID".into());
    }
    let (m, expected) = lookup(c, id)?;
    if revision(p)? != m.revision {
        return Err(format!("修订冲突：当前 {}", m.revision));
    }
    if expected.is_empty() || m.revision == 0 {
        return Err("旧案尚未接管，不能重新定位".into());
    }
    let pending: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pending WHERE matter_id=?1)",
            [id],
            |r| r.get(0),
        )
        .map_err(err)?;
    if pending {
        return Err("该案卷存在未确认写入，请人工核对".into());
    }
    if checked_path(Path::new(&m.path), true)? {
        return Err("原案卷目录仍然存在，不能重新定位；请核对是否为副本".into());
    }
    let target = Path::new(required(p, "path")?);
    checked_path(target, false)?;
    if !target.is_dir() {
        return Err("目标不是文件夹".into());
    }
    let target = fs::canonicalize(target).map_err(err)?;
    let ps = pathstr(&target)?;
    let occupied: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM matters WHERE path=?1 UNION ALL SELECT 1 FROM pending WHERE path=?1)", [&ps], |r| r.get(0)).map_err(err)?;
    if occupied {
        return Err("目标目录已被其他案卷或未确认写入占用".into());
    }
    let file = target.join(FILE);
    checked_path(&file, false)?;
    let (_, links) = filesystem_info(&file).ok_or("无法核实台账硬链接状态")?;
    if links != 1 {
        return Err("台账存在硬链接，不能重新定位".into());
    }
    let target_identity = identity(&target);
    if let Some(ref identity) = target_identity {
        let bound_elsewhere: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM directory_identity WHERE identity=?1 AND matter_id!=?2)",
            params![identity, id], |r| r.get(0)
        ).map_err(err)?;
        if bound_elsewhere {
            return Err("目标目录已被其他案卷占用".into());
        }
    }
    let identity_status = match (bound(c, id)?, &target_identity) {
        (Some(saved), Some(actual)) if saved != *actual => {
            return Err("目标目录身份与原案卷不一致，请核对副本".into())
        }
        (Some(_), Some(_)) => "matched",
        _ => "unknown",
    };
    let bytes = fs::read(&file).map_err(err)?;
    let doc = document(&bytes)?;
    if doc.matter.id != m.id || doc.matter.revision != m.revision || hash(&bytes) != expected {
        return Err("目标台账与原案卷身份、修订或内容不一致，请核对错案或副本".into());
    }
    Ok((m, expected, ps, target_identity, identity_status))
}

pub(super) fn preview(c: &Connection, p: &Value) -> R<Value> {
    let (m, h, path, target_identity, identity_status) = check(c, p)?;
    Ok(
        json!({"id":m.id,"name":m.name,"revision":m.revision,"previousPath":m.path,"path":path,"hash":h,"targetIdentity":target_identity,"identityStatus":identity_status}),
    )
}

pub(super) fn apply(c: &Connection, p: &Value, intent: &str) -> R<Value> {
    let req = required(p, "requestId")?;
    c.execute_batch("BEGIN IMMEDIATE").map_err(err)?;
    let result = (|| -> R<Value> {
        // Receipt lookup is repeated inside the write transaction for concurrent callers.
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
        let (mut m, h, path, target_identity, identity_status) = check(c, p)?;
        if p.get("targetIdentity") != Some(&json!(target_identity)) {
            return Err("目标目录身份与预览不一致，请重新核对".into());
        }
        if identity_status == "unknown" && p.get("acceptUnverified") != Some(&Value::Bool(true)) {
            return Err("无法核实目录身份，请确认未验证的目录后重试".into());
        }
        if required(p, "previousPath")? != m.path
            || required(p, "hash")? != h
            || required(p, "path")? != path
        {
            return Err("预览已过期，请重新选择并核对案卷".into());
        }
        m.path = path;
        m = view(m, &h);
        let result = serial(&m)?;
        c.execute(
            "UPDATE matters SET path=?1,snapshot=?2 WHERE id=?3",
            params![m.path, result, m.id],
        )
        .map_err(err)?;
        if let Some(identity) = target_identity {
            c.execute("INSERT INTO directory_identity(matter_id,identity) VALUES(?1,?2) ON CONFLICT(matter_id) DO UPDATE SET identity=excluded.identity", params![m.id,identity]).map_err(err)?;
        }
        c.execute(
            "INSERT INTO receipts VALUES(?1,?2,'matter.rebind',?3,?4,?5)",
            params![req, intent, m.id, m.revision, result],
        )
        .map_err(err)?;
        serde_json::to_value(m).map_err(err)
    })();
    match result {
        Ok(v) => {
            c.execute_batch("COMMIT").map_err(err)?;
            Ok(v)
        }
        Err(e) => {
            let _ = c.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}
