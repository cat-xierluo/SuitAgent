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

fn stable_bound(c: &Connection, id: &str) -> R<Option<String>> {
    c.query_row(
        "SELECT identity FROM directory_stable_identity WHERE matter_id=?1",
        [id],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}

pub(super) fn verify_bound(c: &Connection, m: &Matter) -> R<()> {
    let path = Path::new(&m.path);
    if path.is_dir() {
        if let Some(saved) = bound(c, &m.id)? {
            if identity(path).as_deref() != Some(saved.as_str()) {
                return Err("案卷目录身份已变化，请核对原件及副本".into());
            }
        }
    }
    if path.is_dir() {
        if let Some(saved) = stable_bound(c, &m.id)? {
            if stable_identity::read(path).as_deref() != Some(saved.as_str()) {
                return Err("案卷目录身份已变化，请核对原件及副本".into());
            }
        }
    }
    Ok(())
}

pub(super) fn require_files(c: &Connection, m: &Matter, expected: &str) -> R<()> {
    let path = Path::new(&m.path);
    if !path.is_dir() || checked_path(path, false).is_err() {
        return Err("案卷目录不可用，请核对原位置".into());
    }
    verify_bound(c, m)?;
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
    let existing = bound(c, &m.id)?;
    if existing.is_some() && stable_bound(c, &m.id)?.is_some() {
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
    if let Some(saved) = stable_bound(c, &m.id)? {
        if stable_identity::read(path).as_deref() != Some(saved.as_str()) {
            return Ok(());
        }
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
        if existing.as_deref().is_some_and(|old| old != id) {
            return Ok(());
        }
        if existing.is_some() {
            if expected.is_empty() || filesystem_info(&path.join(FILE)).map(|v| v.1) != Some(1) {
                return Ok(());
            }
            let Ok(bytes) = fs::read(path.join(FILE)) else {
                return Ok(());
            };
            let Ok(doc) = document(&bytes) else {
                return Ok(());
            };
            if doc.matter.id != m.id
                || doc.matter.revision != m.revision
                || hash(&bytes) != expected
            {
                return Ok(());
            }
        }
        let inserted = c
            .execute(
                "INSERT OR IGNORE INTO directory_identity(matter_id,identity) VALUES(?1,?2)",
                params![m.id, id],
            )
            .map_err(err)?;
        if inserted == 1 || existing.is_some() {
            if let Some(stable) = stable_identity::read(path) {
                if identity(path).as_deref() == Some(id.as_str())
                    && checked_path(path, false).is_ok()
                    && (expected.is_empty()
                        || (checked_path(&path.join(FILE), false).is_ok()
                            && filesystem_info(&path.join(FILE)).map(|v| v.1) == Some(1)
                            && file_hash(&path.join(FILE)).ok().flatten().as_deref()
                                == Some(expected)))
                {
                    c.execute("INSERT OR IGNORE INTO directory_stable_identity(matter_id,identity) SELECT ?1,?2 WHERE EXISTS(SELECT 1 FROM directory_identity WHERE matter_id=?1 AND identity=?3) AND NOT EXISTS(SELECT 1 FROM directory_stable_identity WHERE identity=?2 AND matter_id!=?1) AND NOT EXISTS(SELECT 1 FROM pending WHERE matter_id=?1)", params![m.id, stable, id]).map_err(err)?;
                }
            }
        }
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

// A missing historical persistent identity must not require a capability the old
// filesystem never had. Known evidence, however, must always be revalidated.
fn moved_status(
    saved: Option<&str>,
    actual: Option<&str>,
    previous: Option<&str>,
    current_stable: impl FnOnce() -> Option<String>,
) -> R<&'static str> {
    if let Some(stable) = previous {
        if current_stable().as_deref() != Some(stable) {
            return Err("持久目录身份不一致，请重新核对预览及副本".into());
        }
    }
    match (saved, actual) {
        (Some(saved), Some(actual)) if saved != actual => {
            Err("目标目录身份与原案卷不一致，请核对副本".into())
        }
        (Some(_), Some(_)) => Ok("matched"),
        (Some(_), None) => Err("无法核实目标目录身份，请核对原件".into()),
        _ => Ok("unknown"),
    }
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
    let requested = required(p, "path")?;
    let supplied = Path::new(requested);
    checked_path(supplied, false)?;
    if !supplied.is_dir() {
        return Err("目标不是文件夹".into());
    }
    let target = fs::canonicalize(supplied).map_err(err)?;
    let ps = pathstr(&target)?;
    // Path equality can normalize components; original-location recovery needs
    // byte-for-byte agreement between the selected, canonical and saved paths.
    let same_path = ps == m.path;
    if (same_path && requested != m.path) || (!same_path && supplied == Path::new(&m.path)) {
        return Err("原目录路径必须与已登记的规范路径完全一致".into());
    }
    if !same_path && checked_path(Path::new(&m.path), true)? {
        return Err("原案卷目录仍然存在，不能重新定位；请核对是否为副本".into());
    }
    let occupied: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM matters WHERE path=?1 AND id!=?2 UNION ALL SELECT 1 FROM pending WHERE path=?1)", params![ps, id], |r| r.get(0)).map_err(err)?;
    if occupied {
        return Err("目标目录已被其他案卷或未确认写入占用".into());
    }
    let file = target.join(FILE);
    checked_path(&file, false)?;
    let (_, links) = filesystem_info(&file).ok_or("无法核实台账硬链接状态")?;
    if links != 1 {
        return Err("台账存在硬链接，不能重新定位".into());
    }
    let actual_identity = identity(&target);
    if let Some(ref identity) = actual_identity {
        let bound_elsewhere: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM directory_identity WHERE identity=?1 AND matter_id!=?2)",
            params![identity, id], |r| r.get(0)
        ).map_err(err)?;
        if bound_elsewhere {
            return Err("目标目录已被其他案卷占用".into());
        }
    }
    let saved = bound(c, id)?;
    let mut target_identity = actual_identity.clone();
    let identity_status = if same_path {
        // Only a device-number change, never an inode change, is eligible.
        let old = saved.as_deref().ok_or("缺少原目录身份")?;
        let actual = actual_identity.as_deref().ok_or("无法核实目录身份")?;
        let parse = |s: &str| -> Option<(u64, u64)> {
            let mut parts = s.split(':');
            if parts.next()? != "unix" {
                return None;
            }
            let dev = parts.next()?.parse().ok()?;
            let ino = parts.next()?.parse().ok()?;
            if parts.next().is_some() {
                return None;
            }
            Some((dev, ino))
        };
        let (old_dev, old_ino) = parse(old).ok_or("原目录身份不可核验")?;
        let (new_dev, new_ino) = parse(actual).ok_or("目录身份不可核验")?;
        if old_dev == new_dev || old_ino == 0 || old_ino != new_ino {
            return Err("原目录身份不符合设备号变化条件".into());
        }
        let stable = stable_identity::read(&target).ok_or("无法核实本机 APFS 持久身份")?;
        let conflict: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM directory_stable_identity WHERE identity=?1 AND matter_id!=?2 UNION ALL SELECT 1 FROM directory_identity WHERE identity=?3 AND matter_id!=?2)",
            params![stable, id, old], |r| r.get(0),
        ).map_err(err)?;
        if conflict {
            return Err("原目录已绑定其他案卷".into());
        }
        let previous = stable_bound(c, id)?;
        if previous.as_ref().is_some_and(|s| s != &stable) {
            return Err("持久目录身份不一致，请核对副本".into());
        }
        // Bind the confirmation to both the old binding and the current stable proof.
        let evidence = if previous.is_some() {
            "known"
        } else {
            "legacy"
        };
        target_identity = Some(format!("{actual}|{old}|{evidence}|{stable}"));
        if previous.is_some() {
            "unknown"
        } else {
            "legacy"
        }
    } else {
        let previous = stable_bound(c, id)?;
        moved_status(
            saved.as_deref(),
            target_identity.as_deref(),
            previous.as_deref(),
            || stable_identity::read(&target),
        )?
    };
    let bytes = fs::read(&file).map_err(err)?;
    let doc = document(&bytes)?;
    if doc.matter.id != m.id || doc.matter.revision != m.revision || hash(&bytes) != expected {
        return Err("目标台账与原案卷身份、修订或内容不一致，请核对错案或副本".into());
    }
    if same_path {
        let stable = stable_identity::read(&target).ok_or("无法再次核实目录身份")?;
        let now = identity(&target).ok_or("无法再次核实目录身份")?;
        let proof = target_identity.as_deref().ok_or("缺少目录身份")?;
        if !proof.starts_with(&format!("{now}|"))
            || !proof.ends_with(&format!("|{stable}"))
            || checked_path(&file, false).is_err()
            || filesystem_info(&file).map(|v| v.1) != Some(1)
            || file_hash(&file).ok().flatten().as_deref() != Some(expected.as_str())
        {
            return Err("目录或台账在核对期间发生变化".into());
        }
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
        if identity_status != "matched" && p.get("acceptUnverified") != Some(&Value::Bool(true)) {
            return Err("无法核实目录身份，请确认未验证的目录后重试".into());
        }
        if identity_status == "legacy"
            && p.get("confirmOriginalId").and_then(Value::as_str) != Some(m.id.as_str())
        {
            return Err("旧身份缺少历史证据，请本人重新选择并确认案卷".into());
        }
        if required(p, "previousPath")? != m.path
            || required(p, "hash")? != h
            || required(p, "path")? != path
        {
            return Err("预览已过期，请重新选择并核对案卷".into());
        }
        let same_path = path == m.path;
        if same_path {
            let proof = target_identity.as_deref().ok_or("缺少目录身份")?;
            let mut parts = proof.split('|');
            let actual = parts.next().ok_or("缺少目录身份")?;
            let old = parts.next().ok_or("缺少原目录身份")?;
            let evidence = parts.next().ok_or("缺少历史身份状态")?;
            if evidence != "known" && evidence != "legacy" {
                return Err("历史身份状态无效".into());
            }
            let stable = parts.next().ok_or("缺少持久身份")?;
            if parts.next().is_some() {
                return Err("目录身份无效".into());
            }
            let changed = c.execute("UPDATE directory_identity SET identity=?1 WHERE matter_id=?2 AND identity=?3 AND NOT EXISTS(SELECT 1 FROM directory_identity WHERE identity=?1 AND matter_id!=?2)", params![actual, m.id, old]).map_err(err)?;
            if changed != 1 {
                return Err("原绑定已变化或目标已被占用".into());
            }
            c.execute("INSERT INTO directory_stable_identity(matter_id,identity) VALUES(?1,?2) ON CONFLICT(matter_id) DO UPDATE SET identity=excluded.identity", params![m.id, stable]).map_err(err)?;
        }
        m.path = path;
        m = view(m, &h);
        let result = serial(&m)?;
        c.execute(
            "UPDATE matters SET path=?1,snapshot=?2 WHERE id=?3",
            params![m.path, result, m.id],
        )
        .map_err(err)?;
        if !same_path {
            if let Some(identity) = target_identity {
                c.execute("INSERT INTO directory_identity(matter_id,identity) VALUES(?1,?2) ON CONFLICT(matter_id) DO UPDATE SET identity=excluded.identity", params![m.id,identity]).map_err(err)?;
            }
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

#[cfg(test)]
mod tests {
    use super::moved_status;

    #[test]
    fn absent_persistent_capability_is_not_required_without_history() {
        let no_capability = || -> Option<String> { panic!("unexpected persistent identity read") };
        assert_eq!(
            moved_status(Some("unix:7:42"), Some("unix:7:42"), None, no_capability).unwrap(),
            "matched"
        );
        assert!(moved_status(Some("unix:7:42"), Some("unix:8:42"), None, no_capability).is_err());
        assert!(moved_status(Some("unix:7:42"), Some("unix:7:43"), None, no_capability).is_err());
        assert!(moved_status(Some("unix:7:42"), None, None, no_capability).is_err());
        assert!(moved_status(
            Some("unix:7:42"),
            Some("unix:7:42"),
            Some("apfs:known"),
            || None
        )
        .is_err());
        assert!(moved_status(
            Some("unix:7:42"),
            Some("unix:7:42"),
            Some("apfs:known"),
            || Some("apfs:other".into())
        )
        .is_err());
    }
}
