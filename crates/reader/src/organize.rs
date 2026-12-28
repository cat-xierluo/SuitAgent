//! Case-file organization. The caller must serialize this with ledger and draft writes.
use super::{case_root, excluded_metadata, param, resolve};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

fn relative(s: &str, root_allowed: bool) -> Result<(), String> {
    if s.is_empty() {
        return if root_allowed {
            Ok(())
        } else {
            Err("路径不能为空".into())
        };
    }
    for part in s.split('/') {
        let upper = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (upper.len() == 4
                && (upper.starts_with("COM") || upper.starts_with("LPT"))
                && matches!(upper.as_bytes()[3], b'1'..=b'9'));
        if part.is_empty()
            || part.starts_with('.')
            || part.trim() != part
            || part.ends_with('.')
            || part == "案卷台账.json"
            || part
                .chars()
                .any(|c| c.is_control() || "<>:\\|?*\"".contains(c))
            || reserved
        {
            return Err("路径含隐藏项、保留名或无效字符".into());
        }
    }
    Ok(())
}

/// Returns a currently existing case path; the caller must handle subsequent external changes.
pub fn reveal_path(matter: &Value, path: &str) -> Result<PathBuf, String> {
    relative(path, true)?;
    let root = case_root(matter)?;
    let result = resolve(&root, path)?;
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let mut current = root.clone();
        for component in path.split('/').filter(|s| !s.is_empty()) {
            current.push(component);
            let name =
                std::ffi::CString::new(current.as_os_str().as_bytes()).map_err(|_| "路径无效")?;
            let mut st = std::mem::MaybeUninit::<libc::stat>::uninit();
            if unsafe { libc::lstat(name.as_ptr(), st.as_mut_ptr()) } != 0
                || unsafe { st.assume_init() }.st_flags & libc::UF_HIDDEN != 0
            {
                return Err("无法定位隐藏项目".into());
            }
        }
    }
    let md = fs::symlink_metadata(&result).map_err(|_| "项目不存在")?;
    if excluded_metadata(&md) || !(md.is_file() || md.is_dir()) {
        return Err("项目不可定位".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if md.is_file() && md.nlink() != 1 {
            return Err("不允许硬链接".into());
        }
    }
    #[cfg(windows)]
    platform::verify_reveal(&root, path)?;
    Ok(result)
}

fn references(m: &Value, root: &Path, path: &str) -> Result<(), String> {
    let records = m
        .get("records")
        .and_then(Value::as_array)
        .ok_or("无法核验案件记录")?;
    for record in records {
        if let Some(r) = record.get("reference").filter(|v| !v.is_null()) {
            let referenced = r
                .get("path")
                .and_then(Value::as_str)
                .ok_or("案件引用格式异常")?;
            let same_path = referenced.to_lowercase() == path.to_lowercase();
            let same_resolved = match (
                fs::canonicalize(root.join(referenced)),
                fs::canonicalize(root.join(path)),
            ) {
                (Ok(a), Ok(b)) => {
                    a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
                }
                _ => false,
            };
            if same_path || same_resolved {
                return Err("已有案卷记录引用此文件".into());
            }
        }
    }
    Ok(())
}
fn draft_check(workspace: &Path, root: &Path, id: &str, path: &str) -> Result<(), String> {
    let dbpath = workspace.join("drafts.sqlite");
    match fs::symlink_metadata(&dbpath) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("无法核验恢复草稿".into()),
        Ok(md) if !md.is_file() || excluded_metadata(&md) => {
            return Err("恢复草稿库路径异常".into())
        }
        _ => (),
    }
    let db = Connection::open_with_flags(
        dbpath,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(|_| "无法读取恢复草稿库")?;
    let mut stmt = db
        .prepare("SELECT doc FROM drafts WHERE matter=?1")
        .map_err(|_| "无法核验恢复草稿")?;
    let docs = stmt
        .query_map([id], |r| r.get::<_, String>(0))
        .map_err(|_| "无法核验恢复草稿")?;
    let source = match fs::canonicalize(root.join(path)) {
        Ok(p) => Some(p),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err("无法核验草稿对应文件".into()),
    };
    for doc in docs {
        let doc = doc.map_err(|_| "无法核验恢复草稿")?;
        if doc.to_lowercase() == path.to_lowercase()
            || source
                .as_ref()
                .is_some_and(|s| fs::canonicalize(root.join(&doc)).ok().as_ref() == Some(s))
        {
            return Err("文件有未清理的恢复草稿".into());
        }
    }
    Ok(())
}

#[derive(Clone)]
struct Entry {
    path: String,
    target: String,
    version: String,
}
impl Entry {
    fn parse(v: &Value) -> Result<Self, String> {
        Ok(Self {
            path: param(v, "path")?.into(),
            target: param(v, "target")?.into(),
            version: param(v, "version")?.into(),
        })
    }
    fn result(&self, problem: &str, moved: Option<bool>) -> Value {
        let mut v =
            json!({"path":self.path,"target":self.target,"version":self.version,"problem":problem});
        if let Some(b) = moved {
            v["moved"] = json!(b);
        }
        v
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::{
        ffi::{CString, OsStr},
        fs::File,
        os::{
            fd::{AsRawFd, FromRawFd},
            unix::{
                ffi::OsStrExt,
                fs::{MetadataExt, OpenOptionsExt},
            },
        },
    };
    fn c(s: &OsStr) -> Result<CString, String> {
        CString::new(s.as_bytes()).map_err(|_| "路径无效".into())
    }
    fn parent(root: &Path, rel: &str) -> Result<(File, CString), String> {
        relative(rel, false)?;
        let mut dir = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(root)
            .map_err(|_| "无法打开案卷目录")?;
        let mut parts = rel.split('/').peekable();
        while let Some(part) = parts.next() {
            let name = c(OsStr::new(part))?;
            if parts.peek().is_none() {
                return Ok((dir, name));
            }
            let fd = unsafe {
                libc::openat(
                    dir.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if fd < 0 {
                return Err("目录不存在或包含链接".into());
            }
            dir = unsafe { File::from_raw_fd(fd) };
            visible(&dir)?;
        }
        Err("路径无效".into())
    }
    fn visible(file: &File) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            let mut st = std::mem::MaybeUninit::<libc::stat>::uninit();
            if unsafe { libc::fstat(file.as_raw_fd(), st.as_mut_ptr()) } != 0 {
                return Err("无法检查隐藏属性".into());
            }
            if unsafe { st.assume_init() }.st_flags & libc::UF_HIDDEN != 0 {
                return Err("不允许隐藏项目".into());
            }
        }
        let _ = file;
        Ok(())
    }
    fn writable(dir: &File) -> Result<(), String> {
        visible(dir)?;
        let md = dir.metadata().map_err(|_| "无法检查目录")?;
        if md.mode() & 0o222 == 0 {
            return Err("目录不可写".into());
        }
        if unsafe { libc::faccessat(dir.as_raw_fd(), c".".as_ptr(), libc::W_OK | libc::X_OK, 0) }
            != 0
        {
            return Err("目录不可写".into());
        }
        Ok(())
    }
    fn snapshot(dir: &File, name: &CString) -> Result<(File, fs::Metadata, String), String> {
        let fd = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
        };
        if fd < 0 {
            return Err("文件不存在或无法打开".into());
        }
        let mut f = unsafe { File::from_raw_fd(fd) };
        visible(&f)?;
        let before = f.metadata().map_err(|_| "无法读取文件")?;
        if !before.is_file() || before.nlink() != 1 || before.mode() & 0o222 == 0 {
            return Err("仅可整理可写的普通文件，不能是硬链接".into());
        }
        let mut h = Sha256::new();
        let mut buf = [0u8; 65536];
        loop {
            let n = f.read(&mut buf).map_err(|_| "读取文件失败")?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
        }
        let after = f.metadata().map_err(|_| "无法核对文件")?;
        if !same(&before, &after) {
            return Err("文件读取期间发生变化".into());
        }
        Ok((f, after, format!("sha256:{:x}", h.finalize())))
    }
    fn same(a: &fs::Metadata, b: &fs::Metadata) -> bool {
        a.dev() == b.dev()
            && a.ino() == b.ino()
            && a.nlink() == b.nlink()
            && a.len() == b.len()
            && a.mtime() == b.mtime()
            && a.mtime_nsec() == b.mtime_nsec()
            && a.ctime() == b.ctime()
            && a.ctime_nsec() == b.ctime_nsec()
    }
    fn missing(dir: &File, name: &CString) -> Result<(), String> {
        let mut st = std::mem::MaybeUninit::<libc::stat>::uninit();
        let rc = unsafe {
            libc::fstatat(
                dir.as_raw_fd(),
                name.as_ptr(),
                st.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if rc == 0 {
            return Err("目标名称已存在".into());
        }
        if std::io::Error::last_os_error().kind() != std::io::ErrorKind::NotFound {
            return Err("无法检查目标名称".into());
        }
        Ok(())
    }
    pub fn mkdir(root: &Path, path: &str) -> Result<(), String> {
        let (dir, name) = parent(root, path)?;
        writable(&dir)?;
        missing(&dir, &name)?;
        if unsafe { libc::mkdirat(dir.as_raw_fd(), name.as_ptr(), 0o755) } != 0 {
            return Err(format!(
                "创建文件夹失败：{}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
    pub fn inspect(root: &Path, e: &Entry, perform: bool) -> Result<Option<String>, String> {
        let (src, srcname) = parent(root, &e.path)?;
        let (dst, dstname) = parent(root, &e.target)?;
        writable(&src)?;
        writable(&dst)?;
        let (file, before, hash) = snapshot(&src, &srcname)?;
        if hash != e.version {
            return Err("文件已变化，请刷新后重新选择".into());
        }
        missing(&dst, &dstname)?;
        if !perform {
            return Ok(None);
        }
        let (_, current, hash2) = snapshot(&src, &srcname)?;
        if hash2 != hash
            || !same(&before, &current)
            || !same(&before, &file.metadata().map_err(|_| "无法核对文件")?)
        {
            return Err("文件已变化，请刷新后重新选择".into());
        }
        #[cfg(target_os = "macos")]
        let rc = unsafe {
            libc::renameatx_np(
                src.as_raw_fd(),
                srcname.as_ptr(),
                dst.as_raw_fd(),
                dstname.as_ptr(),
                libc::RENAME_EXCL,
            )
        };
        #[cfg(any(target_os = "linux", target_os = "android"))]
        let rc = unsafe {
            libc::renameat2(
                src.as_raw_fd(),
                srcname.as_ptr(),
                dst.as_raw_fd(),
                dstname.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "android")))]
        let rc = return Err("此平台不支持安全的无覆盖移动".into());
        if rc != 0 {
            return Err(format!("移动失败：{}", std::io::Error::last_os_error()));
        }
        // A moved item is always reported as moved even when post-check cannot verify it.
        let checked = snapshot(&dst, &dstname).ok().is_some_and(|(_, md, v)| {
            md.dev() == before.dev() && md.ino() == before.ino() && v == hash
        });
        Ok(if checked {
            None
        } else {
            Some("文件已移动，但移动后的身份或内容未能核实，请人工核对".into())
        })
    }
}
#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        ffi::c_void,
        fs::File,
        os::windows::{
            ffi::OsStrExt,
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
        ptr,
    };

    const REPARSE: u32 = 0x400;
    const HIDDEN: u32 = 0x2;
    const READONLY: u32 = 0x1;
    const BACKUP: u32 = 0x0200_0000;
    const OPEN_REPARSE: u32 = 0x0020_0000;
    use crate::windows_files::info;
    #[repr(C)]
    struct Rename {
        replace: u8,
        root: *mut c_void,
        length: u32,
        name: [u16; 1],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFinalPathNameByHandleW(
            handle: *mut c_void,
            path: *mut u16,
            len: u32,
            flags: u32,
        ) -> u32;
        fn SetFileInformationByHandle(
            handle: *mut c_void,
            class: u32,
            info: *const c_void,
            size: u32,
        ) -> i32;
    }
    fn final_path(file: &File, wanted: &Path) -> Result<(), String> {
        let n = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), ptr::null_mut(), 0, 0) };
        if n == 0 || n > 32768 {
            return Err("无法核验物理路径".into());
        }
        let mut buf = vec![0; n as usize + 1];
        let n = unsafe {
            GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
        } as usize;
        if n == 0 || n >= buf.len() {
            return Err("无法核验物理路径".into());
        }
        buf.truncate(n);
        let actual = String::from_utf16(&buf).map_err(|_| "物理路径无效")?;
        if actual.to_lowercase() != wanted.to_string_lossy().to_lowercase() {
            return Err("文件物理路径不一致".into());
        }
        Ok(())
    }
    fn pin(path: &Path, access: u32) -> Result<File, String> {
        let f = fs::OpenOptions::new()
            .access_mode(access)
            .share_mode(3)
            .custom_flags(BACKUP | OPEN_REPARSE)
            .open(path)
            .map_err(|_| "目录不可访问或不可写")?;
        let md = f.metadata().map_err(|_| "无法核验目录")?;
        if !md.is_dir() || md.file_attributes() & (REPARSE | HIDDEN) != 0 {
            return Err("目录是隐藏项或重解析点".into());
        }
        info(&f)?;
        Ok(f)
    }
    fn pin_parents(root: &Path, rel: &str, access: u32) -> Result<Vec<File>, String> {
        let mut pins = Vec::new();
        let mut path = PathBuf::new();
        for component in root.components() {
            path.push(component.as_os_str());
            if matches!(component, std::path::Component::Prefix(_)) {
                continue;
            }
            pins.push(pin(&path, 0)?);
        }
        let mut parts = rel.split('/').peekable();
        while let Some(part) = parts.next() {
            if parts.peek().is_none() {
                break;
            }
            path.push(part);
            pins.push(pin(&path, 0)?);
        }
        if access != 0 {
            pins.push(pin(&path, access)?);
        }
        Ok(pins)
    }
    fn open_file(path: &Path, exclusive: bool) -> Result<File, String> {
        let f = fs::OpenOptions::new()
            .access_mode(if exclusive {
                0x8000_0000 | 0x0001_0000
            } else {
                0x8000_0000
            })
            .share_mode(if exclusive { 0 } else { 7 })
            .custom_flags(OPEN_REPARSE)
            .open(path)
            .map_err(|_| "文件不存在、正被占用或不可写")?;
        let md = f.metadata().map_err(|_| "无法核验文件")?;
        let i = info(&f)?;
        if !md.is_file() || i.attributes & (REPARSE | HIDDEN | READONLY) != 0 || i.links != 1 {
            return Err("仅允许可写普通文件，不允许隐藏项、重解析点或硬链接".into());
        }
        final_path(&f, path)?;
        Ok(f)
    }
    pub fn verify_reveal(root: &Path, rel: &str) -> Result<(), String> {
        if rel.is_empty() {
            let _ = pin(root, 0)?;
            return Ok(());
        }
        let _pins = pin_parents(root, rel, 0)?;
        let path = root.join(rel);
        let md = fs::symlink_metadata(&path).map_err(|_| "项目不存在")?;
        if md.is_dir() {
            let f = pin(&path, 0)?;
            final_path(&f, &path)?;
        } else {
            let f = fs::OpenOptions::new()
                .access_mode(0)
                .share_mode(7)
                .custom_flags(OPEN_REPARSE)
                .open(&path)
                .map_err(|_| "无法定位文件")?;
            let i = info(&f)?;
            if !md.is_file() || i.attributes & (REPARSE | HIDDEN) != 0 || i.links != 1 {
                return Err("不允许定位隐藏项、重解析点或硬链接".into());
            }
            final_path(&f, &path)?;
        }
        Ok(())
    }
    pub fn mkdir(root: &Path, rel: &str) -> Result<(), String> {
        let _pins = pin_parents(root, rel, 4)?;
        fs::create_dir(root.join(rel)).map_err(|e| format!("创建文件夹失败：{e}"))
    }
    pub fn inspect(root: &Path, e: &Entry, perform: bool) -> Result<Option<String>, String> {
        let _srcpins = pin_parents(root, &e.path, 0)?;
        let _dstpins = pin_parents(root, &e.target, 2)?;
        let src = root.join(&e.path);
        let dst = root.join(&e.target);
        let mut file = open_file(&src, true)?;
        let before = info(&file)?;
        let mut h = Sha256::new();
        let mut buffer = [0u8; 65536];
        loop {
            let n = file.read(&mut buffer).map_err(|_| "读取文件失败")?;
            if n == 0 {
                break;
            }
            h.update(&buffer[..n]);
        }
        if format!("sha256:{:x}", h.finalize()) != e.version {
            return Err("文件已变化，请刷新后重新选择".into());
        }
        match fs::symlink_metadata(&dst) {
            Ok(_) => return Err("目标名称已存在".into()),
            Err(x) if x.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err("无法检查目标名称".into()),
        }
        if !perform {
            return Ok(None);
        }
        let wide: Vec<u16> = dst.as_os_str().encode_wide().collect();
        let bytes = wide.len().checked_mul(2).ok_or("目标路径过长")?;
        let offset = std::mem::offset_of!(Rename, name);
        let size = offset.checked_add(bytes).ok_or("目标路径过长")?;
        if size > u32::MAX as usize {
            return Err("目标路径过长".into());
        }
        let mut storage = vec![0u64; (size.max(std::mem::size_of::<Rename>()) + 7) / 8];
        let r = storage.as_mut_ptr().cast::<Rename>();
        unsafe {
            (*r).replace = 0;
            (*r).root = ptr::null_mut();
            (*r).length = bytes as u32;
            ptr::copy_nonoverlapping(
                wide.as_ptr(),
                ptr::addr_of_mut!((*r).name).cast::<u16>(),
                wide.len(),
            );
            if SetFileInformationByHandle(file.as_raw_handle(), 3, r.cast(), size as u32) == 0 {
                return Err(format!("移动失败：{}", std::io::Error::last_os_error()));
            }
        }
        let after = info(&file).ok();
        let valid = after.is_some_and(|i| {
            i.volume == before.volume
                && i.index_high == before.index_high
                && i.index_low == before.index_low
        }) && final_path(&file, &dst).is_ok();
        Ok(if valid {
            None
        } else {
            Some("文件已移动，但移动后的身份或路径未能核实，请人工核对".into())
        })
    }
}
#[cfg(not(any(unix, windows)))]
mod platform {
    use super::*;
    pub fn mkdir(_: &Path, _: &str) -> Result<(), String> {
        Err("此平台尚未实现安全创建".into())
    }
    pub fn inspect(_: &Path, _: &Entry, _: bool) -> Result<Option<String>, String> {
        Err("此平台尚未实现安全无覆盖移动".into())
    }
}

// Editor versions are siblings addressed by basename. Never orphan an
// existing history, or give another draft an unrelated target's history.
fn check_history(root: &Path, rel: &Path) -> Result<(), String> {
    if !rel
        .extension()
        .and_then(|x| x.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("docx"))
    {
        return Ok(());
    }
    let stem = rel
        .file_stem()
        .and_then(|x| x.to_str())
        .ok_or("文书名不可用")?;
    let prefix = format!("{}__suitagent_", stem.to_lowercase());
    let parent = rel.parent().and_then(|x| x.to_str()).ok_or("目录不可用")?;
    let dir = resolve(root, parent)?;
    for entry in fs::read_dir(dir).map_err(|_| "无法核对文书历史目录")? {
        let name = entry
            .map_err(|_| "无法核对文书历史")?
            .file_name()
            .to_string_lossy()
            .to_lowercase();
        if name.starts_with(&prefix) && name.ends_with(".docx") {
            return Err("文件名关联已有历史或定稿。请保留原路径，另存新稿。".into());
        }
    }
    Ok(())
}
fn check(
    workspace: &Path,
    root: &Path,
    m: &Value,
    id: &str,
    e: &Entry,
    perform: bool,
) -> Result<Option<String>, String> {
    relative(&e.path, false)?;
    relative(&e.target, false)?;
    if e.path == e.target {
        return Err("源路径与目标相同".into());
    }
    let source = Path::new(&e.path);
    let target = Path::new(&e.target);
    if source.extension() != target.extension() {
        return Err("移动或改名须保留原后缀".into());
    }
    if e.path.to_lowercase().contains("__suitagent_")
        || e.target.to_lowercase().contains("__suitagent_")
    {
        return Err("历史、定稿或内部文件不能整理".into());
    }
    check_history(root, source)?;
    check_history(root, target)?;
    references(m, root, &e.path)?;
    references(m, root, &e.target)?;
    draft_check(workspace, root, id, &e.target)?;
    draft_check(workspace, root, id, &e.path)?;
    platform::inspect(root, e, perform)
}

/// Call only for the local owner, under the same gate as ledger/draft mutations.
pub fn execute(workspace: &Path, matter: &Value, op: &str, p: &Value) -> Result<Value, String> {
    let id = param(p, "id")?;
    if matter.get("id").and_then(Value::as_str) != Some(id) {
        return Err("案件标识不匹配".into());
    }
    if matter.get("writable").and_then(Value::as_bool) != Some(true) {
        return Err("案件不可写".into());
    }
    let root = case_root(matter)?;
    match op {
        "file.mkdir" => {
            let path = param(p, "path")?;
            relative(path, false)?;
            platform::mkdir(&root, path)?;
            Ok(json!({"path":path}))
        }
        "file.plan" | "file.relocate" => {
            let raw = p
                .get("items")
                .and_then(Value::as_array)
                .filter(|v| !v.is_empty() && v.len() <= 1000)
                .ok_or("请选择 1 至 1000 个文件")?;
            let entries = raw
                .iter()
                .map(Entry::parse)
                .collect::<Result<Vec<_>, _>>()?;
            let mut sources = HashSet::new();
            let mut targets = HashSet::new();
            let mut problems = Vec::new();
            for e in &entries {
                let duplicate = !sources.insert(e.path.to_lowercase())
                    || !targets.insert(e.target.to_lowercase());
                let problem = if duplicate {
                    "批次中源路径或目标路径重复".into()
                } else {
                    check(workspace, &root, matter, id, e, false)
                        .err()
                        .unwrap_or_default()
                };
                problems.push(problem);
            }
            let can_apply = problems.iter().all(String::is_empty);
            if op == "file.plan" {
                return Ok(
                    json!({"items":entries.iter().zip(&problems).map(|(e,p)|e.result(p,None)).collect::<Vec<_>>(),"canApply":can_apply}),
                );
            }
            if !can_apply {
                return Ok(
                    json!({"items":entries.iter().zip(&problems).map(|(e,p)|e.result(if p.is_empty() {"批次预检未通过"} else {p},Some(false))).collect::<Vec<_>>()}),
                );
            }
            let items: Vec<_> = entries
                .iter()
                .map(|e| match check(workspace, &root, matter, id, e, true) {
                    Ok(problem) => e.result(problem.as_deref().unwrap_or(""), Some(true)),
                    Err(problem) => e.result(&problem, Some(false)),
                })
                .collect();
            Ok(json!({"items":items}))
        }
        _ => Err("不支持的整理操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Fixture {
        base: PathBuf,
        root: PathBuf,
        workspace: PathBuf,
        matter: Value,
    }
    impl Fixture {
        fn new() -> Self {
            let base = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../target")
                .join(format!(
                    "suitagent-organize-{}-{}",
                    std::process::id(),
                    NEXT.fetch_add(1, Ordering::Relaxed)
                ));
            let root = base.join("case");
            let workspace = base.join("workspace");
            fs::create_dir_all(root.join("归档")).unwrap();
            fs::create_dir_all(&workspace).unwrap();
            fs::write(root.join("证据.txt"), b"fictional").unwrap();
            let matter = json!({"id":"test", "path":root, "writable":true, "records":[]});
            Self {
                base,
                root,
                workspace,
                matter,
            }
        }
        fn item(&self) -> Value {
            json!({"path":"证据.txt", "target":"归档/材料.txt", "version":format!("sha256:{:x}", Sha256::digest(b"fictional"))})
        }
        fn run(&self, op: &str, item: Value) -> Value {
            execute(
                &self.workspace,
                &self.matter,
                op,
                &json!({"id":"test","items":[item]}),
            )
            .unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }
    #[test]
    #[cfg(unix)]
    fn organize_move_and_retry() {
        let f = Fixture::new();
        let item = f.item();
        assert_eq!(f.run("file.plan", item.clone())["canApply"], true);
        assert_eq!(
            f.run("file.relocate", item.clone())["items"][0]["moved"],
            true
        );
        assert_eq!(
            fs::read(f.root.join("归档/材料.txt")).unwrap(),
            b"fictional"
        );
        assert_eq!(f.run("file.relocate", item)["items"][0]["moved"], false);
    }
    #[test]
    #[cfg(unix)]
    fn organize_refuses_stale_collision_and_batch() {
        let f = Fixture::new();
        let item = f.item();
        fs::write(f.root.join("归档/材料.txt"), b"untouched").unwrap();
        assert_eq!(
            f.run("file.relocate", item.clone())["items"][0]["moved"],
            false
        );
        assert_eq!(
            fs::read(f.root.join("归档/材料.txt")).unwrap(),
            b"untouched"
        );
        fs::remove_file(f.root.join("归档/材料.txt")).unwrap();
        fs::write(f.root.join("证据.txt"), b"new version").unwrap();
        assert_eq!(f.run("file.plan", item)["canApply"], false);
    }
    #[test]
    #[cfg(unix)]
    fn organize_references_drafts_and_names() {
        let mut f = Fixture::new();
        let item = f.item();
        f.matter["records"] = json!([{"reference":{"path":"证据.txt"}}]);
        assert_eq!(f.run("file.plan", item.clone())["canApply"], false);
        f.matter["records"] = json!([]);
        let db = Connection::open(f.workspace.join("drafts.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE drafts(matter TEXT, doc TEXT); INSERT INTO drafts VALUES('test','证据.txt');").unwrap();
        assert_eq!(f.run("file.plan", item.clone())["canApply"], false);
        assert!(execute(
            &f.workspace,
            &f.matter,
            "file.mkdir",
            &json!({"id":"test","path":"CON"})
        )
        .is_err());
        assert!(reveal_path(&f.matter, "../outside").is_err());
        assert!(reveal_path(&f.matter, "").is_ok());
    }
    #[test]
    #[cfg(unix)]
    fn organize_links_and_mkdir() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let item = f.item();
        fs::hard_link(f.root.join("证据.txt"), f.root.join("硬链接.txt")).unwrap();
        assert_eq!(f.run("file.plan", item.clone())["canApply"], false);
        fs::remove_file(f.root.join("硬链接.txt")).unwrap();
        symlink(&f.root, f.root.join("链接")).unwrap();
        assert!(reveal_path(&f.matter, "链接/证据.txt").is_err());
        assert!(execute(
            &f.workspace,
            &f.matter,
            "file.mkdir",
            &json!({"id":"test","path":"链接/新建"})
        )
        .is_err());
        assert!(execute(
            &f.workspace,
            &f.matter,
            "file.mkdir",
            &json!({"id":"test","path":"新建"})
        )
        .is_ok());
    }
    #[test]
    #[cfg(unix)]
    fn organize_batch_rejected_before_any_move() {
        let f = Fixture::new();
        fs::write(f.root.join("另一份.txt"), b"other").unwrap();
        let a = f.item();
        let b = json!({"path":"另一份.txt", "target":"归档/另一份.txt", "version":"sha256:stale"});
        let result = execute(
            &f.workspace,
            &f.matter,
            "file.relocate",
            &json!({"id":"test","items":[a,b]}),
        )
        .unwrap();
        assert_eq!(result["items"][0]["moved"], false);
        assert_eq!(result["items"][1]["moved"], false);
        assert!(f.root.join("证据.txt").exists());
        assert!(!f.root.join("归档/材料.txt").exists());
    }
    #[test]
    #[cfg(any(unix, windows))]
    fn organize_identical_unreferenced_copy() {
        let mut f = Fixture::new();
        fs::write(f.root.join("副本.txt"), b"fictional").unwrap();
        let version = format!("sha256:{:x}", Sha256::digest(b"fictional"));
        f.matter["records"] = json!([{"reference":{"path":"证据.txt","version":version}}]);
        let original = f.item();
        assert_eq!(f.run("file.plan", original)["canApply"], false);
        let copy = json!({"path":"副本.txt","target":"归档/副本.txt","version":version});
        assert_eq!(f.run("file.plan", copy.clone())["canApply"], true);
        assert_eq!(f.run("file.relocate", copy)["items"][0]["moved"], true);
        assert_eq!(fs::read(f.root.join("证据.txt")).unwrap(), b"fictional");
    }
}
