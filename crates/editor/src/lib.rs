//! Case-local DOCX editing. The caller resolves `matter` from its trusted registry by `p.id`.
mod drafts;
mod preflight;
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Cursor, Read, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

const MAX_BYTES: u64 = 32 * 1024 * 1024;
const MARK: &str = "__SuitAgent_";
static SERIAL: AtomicU64 = AtomicU64::new(0);

fn err(e: impl std::fmt::Display) -> String {
    format!("文书操作失败：{e}")
}
fn field<'a>(p: &'a Value, key: &str) -> Result<&'a str, String> {
    p.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("缺少参数：{key}"))
}
struct CaseRoot {
    path: PathBuf,
    #[cfg(unix)]
    metadata: fs::Metadata,
    #[cfg(windows)]
    pins: std::sync::Mutex<std::collections::HashMap<PathBuf, File>>,
}
#[cfg(unix)]
fn case_root(matter: &Value, p: &Value, write: bool) -> Result<CaseRoot, String> {
    if field(matter, "id")? != field(p, "id")? {
        return Err("案件身份不匹配".into());
    }
    if write && matter.get("writable").and_then(Value::as_bool) != Some(true) {
        return Err("此案件只读，无法保存".into());
    }
    let path = Path::new(field(matter, "path")?);
    if !path.is_absolute() {
        return Err("案件目录必须是绝对路径".into());
    }
    let meta = fs::symlink_metadata(path).map_err(err)?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("案件目录不是普通目录或是链接".into());
    }
    let canonical = fs::canonicalize(path).map_err(err)?;
    Ok(CaseRoot {
        path: canonical,
        metadata: meta,
    })
}
#[cfg(windows)]
fn pin_directory(path: &Path) -> Result<File, String> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    // Hold each directory without FILE_SHARE_DELETE, preventing rename or replacement
    // while the operation uses a path below it. Open the reparse point itself.
    let file = fs::OpenOptions::new()
        .access_mode(0)
        .share_mode(3)
        .custom_flags(0x0200_0000 | 0x0020_0000)
        .open(path)
        .map_err(err)?;
    let meta = file.metadata().map_err(err)?;
    if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
        return Err("案件路径包含重解析点或非目录".into());
    }
    windows_identity(&file)?;
    Ok(file)
}
#[cfg(windows)]
fn case_root(matter: &Value, p: &Value, write: bool) -> Result<CaseRoot, String> {
    if field(matter, "id")? != field(p, "id")? {
        return Err("案件身份不匹配".into());
    }
    if write && matter.get("writable").and_then(Value::as_bool) != Some(true) {
        return Err("此案件只读，无法保存".into());
    }
    let path = Path::new(field(matter, "path")?);
    if !path.is_absolute() {
        return Err("案件目录必须是绝对路径".into());
    }
    let mut cursor = PathBuf::new();
    let mut pins = std::collections::HashMap::new();
    for part in path.components() {
        if matches!(part, Component::ParentDir | Component::CurDir) {
            return Err("案件目录无效".into());
        }
        cursor.push(part.as_os_str());
        if matches!(part, Component::Prefix(_)) {
            continue;
        }
        pins.insert(cursor.clone(), pin_directory(&cursor)?);
    }
    let canonical = fs::canonicalize(path).map_err(err)?;
    Ok(CaseRoot {
        path: canonical,
        pins: std::sync::Mutex::new(pins),
    })
}
#[cfg(windows)]
fn pin_parent(root: &CaseRoot, rel: &Path) -> Result<(), String> {
    let mut cursor = root.path.clone();
    for part in rel.parent().unwrap_or(Path::new("")).components() {
        cursor.push(part.as_os_str());
        let mut pins = root.pins.lock().map_err(|_| "目录锁不可用".to_string())?;
        if !pins.contains_key(&cursor) {
            pins.insert(cursor.clone(), pin_directory(&cursor)?);
        }
    }
    Ok(())
}
#[cfg(not(any(unix, windows)))]
fn case_root(_matter: &Value, _p: &Value, _write: bool) -> Result<CaseRoot, String> {
    Err("此系统不支持安全文书访问".into())
}
fn relative(raw: &str) -> Result<PathBuf, String> {
    let path = Path::new(raw);
    if raw.contains('\\')
        || raw.contains('\0')
        || raw.contains(':')
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
        || path.as_os_str().is_empty()
    {
        return Err("路径必须是案件内的相对路径，不能包含链接跳转或上级目录".into());
    }
    for component in path.components() {
        let part = component.as_os_str().to_str().ok_or("路径不是有效文本")?;
        let upper = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        let device = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (upper.len() == 4
                && (upper.starts_with("COM") || upper.starts_with("LPT"))
                && matches!(upper.as_bytes()[3], b'1'..=b'9'));
        if device
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|c| c.is_control() || "<>\"|?*".contains(c))
        {
            return Err("文件名包含 Windows 禁用名称或字符".into());
        }
    }
    if path
        .extension()
        .and_then(|v| v.to_str())
        .map(|v| v.eq_ignore_ascii_case("docx"))
        != Some(true)
    {
        return Err("只支持 DOCX 文书".into());
    }
    Ok(path.to_path_buf())
}
// On Unix, walk from an identity-checked open directory using O_NOFOLLOW. File writes
// use O_EXCL and never follow a final link or replace a pre-existing file.
#[cfg(unix)]
fn parent_fd(root: &CaseRoot, rel: &Path) -> Result<(File, std::ffi::CString), String> {
    use std::os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::MetadataExt},
    };
    let c = |s: &std::ffi::OsStr| {
        std::ffi::CString::new(s.as_bytes()).map_err(|_| "路径无效".to_string())
    };
    let root_name = c(root.path.as_os_str())?;
    let raw = unsafe {
        libc::open(
            root_name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if raw < 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    let mut dir = unsafe { File::from_raw_fd(raw) };
    let opened = dir.metadata().map_err(err)?;
    if opened.dev() != root.metadata.dev() || opened.ino() != root.metadata.ino() {
        return Err("案件目录身份已变化".into());
    }
    let mut parts = rel.components().peekable();
    while let Some(part) = parts.next() {
        let name = c(part.as_os_str())?;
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
            return Err(err(std::io::Error::last_os_error()));
        }
        dir = unsafe { File::from_raw_fd(fd) };
    }
    Err("路径无效".into())
}
#[cfg(unix)]
fn open_read(root: &CaseRoot, rel: &Path) -> Result<File, String> {
    use std::os::fd::{AsRawFd, FromRawFd};
    let (dir, name) = parent_fd(root, rel)?;
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
        )
    };
    if fd < 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}
#[cfg(unix)]
fn create_file(root: &CaseRoot, rel: &Path) -> Result<File, String> {
    use std::os::fd::{AsRawFd, FromRawFd};
    let (dir, name) = parent_fd(root, rel)?;
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0o600,
        )
    };
    if fd < 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}
#[cfg(windows)]
fn open_read(root: &CaseRoot, rel: &Path) -> Result<File, String> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    pin_parent(root, rel)?;
    let file = fs::OpenOptions::new()
        .read(true)
        .share_mode(7)
        .custom_flags(0x0020_0000)
        .open(root.path.join(rel))
        .map_err(err)?;
    if file.metadata().map_err(err)?.file_attributes() & 0x400 != 0 {
        return Err("文书是重解析点".into());
    }
    windows_check_final_path(&file, &root.path.join(rel))?;
    let (_, links) = windows_identity(&file)?;
    if links != 1 {
        return Err("文书为硬链接，已拒绝访问".into());
    }
    Ok(file)
}
#[cfg(windows)]
fn create_file(root: &CaseRoot, rel: &Path) -> Result<File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    pin_parent(root, rel)?;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .share_mode(7)
        .custom_flags(0x0020_0000)
        .open(root.path.join(rel))
        .map_err(err)
}
#[cfg(not(any(unix, windows)))]
fn open_read(_root: &CaseRoot, _rel: &Path) -> Result<File, String> {
    Err("系统不支持".into())
}
#[cfg(not(any(unix, windows)))]
fn create_file(_root: &CaseRoot, _rel: &Path) -> Result<File, String> {
    Err("系统不支持".into())
}
#[cfg(windows)]
fn windows_check_final_path(file: &File, expected: &Path) -> Result<(), String> {
    use std::{
        os::windows::{ffi::OsStrExt, io::AsRawHandle},
        ptr,
    };
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFinalPathNameByHandleW(
            handle: *mut std::ffi::c_void,
            path: *mut u16,
            len: u32,
            flags: u32,
        ) -> u32;
    }
    let len = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), ptr::null_mut(), 0, 0) };
    if len == 0 || len > 32768 {
        return Err("无法确认 Windows 文书物理路径".into());
    }
    let mut buffer = vec![0u16; len as usize + 1];
    let written = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            0,
        )
    };
    if written == 0 || written as usize >= buffer.len() {
        return Err("无法确认 Windows 文书物理路径".into());
    }
    buffer.truncate(written as usize);
    let actual = String::from_utf16(&buffer).map_err(|_| "物理路径不是有效文本")?;
    let wanted = String::from_utf16(&expected.as_os_str().encode_wide().collect::<Vec<_>>())
        .map_err(|_| "路径不是有效文本")?;
    if actual.to_lowercase() != wanted.to_lowercase() {
        return Err("文书物理路径与案件路径不一致".into());
    }
    Ok(())
}
#[cfg(windows)]
fn windows_identity(file: &File) -> Result<(String, u32), String> {
    use std::os::windows::io::AsRawHandle;
    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[repr(C)]
    struct Info {
        attributes: u32,
        created: FileTime,
        accessed: FileTime,
        written: FileTime,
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
    let mut info = std::mem::MaybeUninit::<Info>::uninit();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    let info = unsafe { info.assume_init() };
    if info.attributes & 0x400 != 0 {
        return Err("文书是重解析点".into());
    }
    Ok((
        format!(
            "{:x}:{:x}{:08x}",
            info.volume, info.index_high, info.index_low
        ),
        info.links,
    ))
}
#[cfg(unix)]
fn file_identity(file: &File) -> Result<String, String> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata().map_err(err)?;
    Ok(format!("{:x}:{:x}", m.dev(), m.ino()))
}
#[cfg(windows)]
fn file_identity(file: &File) -> Result<String, String> {
    Ok(windows_identity(file)?.0)
}
#[cfg(not(any(unix, windows)))]
fn file_identity(_file: &File) -> Result<String, String> {
    Err("系统不支持".into())
}
fn read_snapshot(root: &CaseRoot, rel: &Path) -> Result<(Vec<u8>, String), String> {
    let mut f = open_read(root, rel)?;
    let meta = f.metadata().map_err(err)?;
    let id = file_identity(&f)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 {
            return Err("文书为硬链接，已拒绝访问".into());
        }
    }
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err("文书不是普通文件或超过 32 MB".into());
    }
    let mut bytes = Vec::new();
    Read::by_ref(&mut f)
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("文书超过 32 MB".into());
    }
    let after = f.metadata().map_err(err)?;
    if after.len() != meta.len() || after.modified().ok() != meta.modified().ok() {
        return Err("文书读取期间发生变化，请重试".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if after.dev() != meta.dev()
            || after.ino() != meta.ino()
            || after.nlink() != 1
            || after.ctime() != meta.ctime()
            || after.ctime_nsec() != meta.ctime_nsec()
        {
            return Err("文书读取期间身份或内容发生变化，请重试".into());
        }
    }
    let current_path = open_read(root, rel)?;
    if file_identity(&current_path)? != id {
        return Err("CONFLICT：文书读取期间文件身份已变化".into());
    }
    Ok((bytes, id))
}
fn ensure_snapshot(root: &CaseRoot, rel: &Path, expected: &str, id: &str) -> Result<(), String> {
    let (again, actual_id) = read_snapshot(root, rel)?;
    if actual_id != id || hash(&again) != expected {
        return Err("CONFLICT：检查期间文书内容或身份发生变化，请重试".into());
    }
    Ok(())
}
fn read_file(root: &CaseRoot, rel: &Path) -> Result<Vec<u8>, String> {
    Ok(read_snapshot(root, rel)?.0)
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn valid_docx(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err("文书超过 32 MB".into());
    }
    let mut zip =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "不是有效的 DOCX 文件".to_string())?;
    const EXPANDED_LIMIT: u64 = 128 * 1024 * 1024;
    if zip.len() > 10000
        || zip
            .decompressed_size()
            .is_some_and(|n| n > EXPANDED_LIMIT as u128)
    {
        return Err("文书解压后超过限制或无法确定大小".into());
    }
    // Streaming writers (including LibreOffice) use ZIP data descriptors.
    // Verify the actual bounded output against the central directory. Never
    // allocate the advertised length or hand unchecked bytes to the editor.
    let mut left = EXPANDED_LIMIT;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|_| "无法核验 DOCX 部件")?;
        let size = entry.size();
        if size > left {
            return Err("文书解压后超过限制".into());
        }
        let read = std::io::copy(&mut entry.take(size + 1), &mut std::io::sink())
            .map_err(|_| "DOCX 部件损坏")?;
        if read != size {
            return Err("DOCX 部件大小不符".into());
        }
        left -= read;
    }
    for name in ["[Content_Types].xml", "word/document.xml"] {
        let item = zip
            .by_name(name)
            .map_err(|_| "DOCX 缺少必要内容".to_string())?;
        if item.size() > MAX_BYTES {
            return Err("DOCX 内容过大".into());
        }
    }
    Ok(())
}
// Conservative loss gate: reject tracked revisions/comments and risky Word structures,
// and require every unrecognised package part to survive byte-for-byte.
fn package_parts(bytes: &[u8]) -> Result<std::collections::BTreeMap<String, Vec<u8>>, String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "UNSUPPORTED：无法核查 DOCX 结构".to_string())?;
    let mut parts = std::collections::BTreeMap::new();
    let mut total = 0u64;
    if zip.len() > 10000 {
        return Err("UNSUPPORTED：文书部件过多".into());
    }
    for index in 0..zip.len() {
        let mut entry = zip
            .by_index(index)
            .map_err(|_| "UNSUPPORTED：无法核查文书部件")?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        total = total
            .checked_add(entry.size())
            .ok_or("UNSUPPORTED：文书部件过大")?;
        if entry.size() > MAX_BYTES || total > 128 * 1024 * 1024 {
            return Err("UNSUPPORTED：文书解压后过大，无法安全核查".into());
        }
        let mut data = Vec::new();
        Read::by_ref(&mut entry)
            .take(MAX_BYTES + 1)
            .read_to_end(&mut data)
            .map_err(|_| "UNSUPPORTED：无法读取文书部件")?;
        if data.len() as u64 > MAX_BYTES || data.len() as u64 != entry.size() {
            return Err("UNSUPPORTED：文书部件过大或已截断".into());
        }
        if parts.insert(name, data).is_some() {
            return Err("UNSUPPORTED：文书存在重名部件".into());
        }
    }
    Ok(parts)
}
/// Check the very same version as the reader. Word can replace the file
/// during an ordinary save, so report identity changes separately and bind
/// supplementary content (including headers and media) to the original.
pub fn correction_context(matter: &Value, path: &str, version: &str) -> Result<Value, String> {
    let root = case_root(matter, matter, false)?;
    let rel = relative(path)?;
    let (bytes, file_id) = read_snapshot(&root, &rel)?;
    let sha = hash(&bytes);
    if version != format!("sha256:{sha}") {
        return Err("工作稿已换版，请重新核对".into());
    }
    let mut context = std::collections::BTreeMap::new();
    for (name, data) in package_parts(&bytes)? {
        let lower = name.to_ascii_lowercase();
        // Ordinary document writers rewrite formatting, metadata and the
        // root relationship. Never ignore an unknown document part.
        if matches!(
            lower.as_str(),
            "word/document.xml"
                | "word/styles.xml"
                | "word/settings.xml"
                | "word/fonttable.xml"
                | "word/websettings.xml"
                | "word/numbering.xml"
                | "_rels/.rels"
                | "[content_types].xml"
                | "docprops/core.xml"
                | "docprops/app.xml"
        ) {
            continue;
        }
        context.insert(name, hash(&data));
    }
    ensure_snapshot(&root, &rel, &sha, &file_id)?;
    let digest = hash(&serde_json::to_vec(&context).map_err(err)?);
    Ok(json!({"identity":hash(file_id.as_bytes()),"parts":digest}))
}
fn xml_tags(bytes: &[u8]) -> Result<std::collections::BTreeMap<String, usize>, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "UNSUPPORTED：正文编码无法核查")?;
    if text.contains("<!DOCTYPE") || text.contains("<!ENTITY") {
        return Err("UNSUPPORTED：正文包含无法核查的 XML 声明".into());
    }
    let mut out = std::collections::BTreeMap::new();
    for fragment in text.split('<').skip(1) {
        if fragment.starts_with(['/', '!', '?']) {
            continue;
        }
        let name = fragment
            .split(|c: char| c.is_whitespace() || c == '/' || c == '>')
            .next()
            .unwrap_or("");
        if name.is_empty() {
            return Err("UNSUPPORTED：正文 XML 无法核查".into());
        }
        let local = name.rsplit(':').next().unwrap_or(name).to_ascii_lowercase();
        *out.entry(local).or_insert(0) += 1;
    }
    Ok(out)
}
fn no_critical_loss(before: &[u8], after: &[u8]) -> Result<(), String> {
    let old = package_parts(before)?;
    let new = package_parts(after)?;
    let doc = old
        .get("word/document.xml")
        .ok_or("UNSUPPORTED：缺少正文")?;
    let edited = new
        .get("word/document.xml")
        .ok_or("UNSUPPORTED：编辑结果缺少正文")?;
    let tags = xml_tags(doc)?;
    let edited_tags = xml_tags(edited)?;
    for tag in [
        "ins",
        "del",
        "movefrom",
        "moveto",
        "movefromrangestart",
        "movetorangestart",
        "commentrangestart",
        "commentrangeend",
        "commentreference",
        "customxmlinsrangestart",
        "customxmldelrangestart",
        "trackrevisions",
        "deltext",
        "delinstrtext",
        "numberingchange",
        "cellins",
        "celldel",
        "cellmerge",
        "footnotereference",
        "endnotereference",
        "drawing",
        "altchunk",
        "object",
        "pict",
        "sdt",
    ] {
        if tags.get(tag).copied().unwrap_or(0) > 0 {
            return Err(format!(
                "UNSUPPORTED：文书含修订、批注或复杂内容（{tag}），请另存副本并使用 Word/WPS 接手"
            ));
        }
    }
    if tags.keys().any(|name| {
        name.ends_with("prchange")
            || name.starts_with("customxml")
            || name.starts_with("commentrange")
    }) {
        return Err("UNSUPPORTED：文书含修订或复杂内容，请用外部工具接手".into());
    }
    if let Some(settings) = old.get("word/settings.xml") {
        if xml_tags(settings)?.contains_key("trackrevisions") {
            return Err("UNSUPPORTED：文书启用了跟踪修订，请用外部工具接手".into());
        }
    }
    for tag in [
        "drawing",
        "tbl",
        "tr",
        "tc",
        "hyperlink",
        "sectpr",
        "footnotereference",
        "endnotereference",
        "fldchar",
        "instrtext",
        "bookmarkstart",
        "bookmarkend",
    ] {
        if tags.get(tag).copied().unwrap_or(0) != edited_tags.get(tag).copied().unwrap_or(0) {
            return Err(format!(
                "UNSUPPORTED：编辑后关键结构 {tag} 发生变化，请另存副本"
            ));
        }
    }
    for (name, data) in &old {
        let lower = name.to_ascii_lowercase();
        if lower.contains("vbaproject")
            || lower.contains("/activex/")
            || lower.starts_with("_xmlsignatures/")
        {
            return Err("UNSUPPORTED：文书包含宏、控件或数字签名，请用外部工具接手".into());
        }
        if lower.starts_with("word/comments") && lower.ends_with(".xml") {
            let comment_tags = xml_tags(data)?;
            if comment_tags.get("comment").copied().unwrap_or(0) > 0 {
                return Err("UNSUPPORTED：文书包含批注，请用外部工具接手".into());
            }
        }
        // Some writers regenerate empty separator definitions. Accept those
        // changes only for notes without body text, references or extra content.
        if matches!(
            lower.as_str(),
            "word/footnotes.xml"
                | "word/endnotes.xml"
                | "word/_rels/footnotes.xml.rels"
                | "word/_rels/endnotes.xml.rels"
        ) && new.get(name) != Some(data)
        {
            let parts = xml_tags(data)?;
            if parts.keys().any(|s| {
                matches!(
                    s.as_str(),
                    "t" | "instrtext"
                        | "hyperlink"
                        | "drawing"
                        | "object"
                        | "relationship"
                        | "pict"
                        | "sym"
                        | "tbl"
                        | "deltext"
                )
            }) {
                return Err("UNSUPPORTED：脚注、尾注或其关联内容发生改变，请另存副本".into());
            }
        }
        let rewritten = matches!(
            lower.as_str(),
            "word/document.xml"
                | "word/styles.xml"
                | "word/numbering.xml"
                | "word/settings.xml"
                | "word/fonttable.xml"
                | "word/websettings.xml"
                | "word/footnotes.xml"
                | "word/endnotes.xml"
                | "word/comments.xml"
                | "word/_rels/document.xml.rels"
                | "word/_rels/footnotes.xml.rels"
                | "word/_rels/endnotes.xml.rels"
                | "word/_rels/comments.xml.rels"
                | "word/_rels/fonttable.xml.rels"
                | "_rels/.rels"
                | "[content_types].xml"
                | "docprops/core.xml"
                | "docprops/custom.xml"
                | "docprops/app.xml"
        );
        if !rewritten && new.get(name) != Some(data) {
            return Err(format!(
                "UNSUPPORTED：编辑后重要部件 {name} 丢失或改变，请另存副本"
            ));
        }
    }
    Ok(())
}
fn incoming(p: &Value) -> Result<Vec<u8>, String> {
    let input = field(p, "base64")?;
    if input.len() > (MAX_BYTES as usize * 4 / 3 + 8) {
        return Err("文书超过 32 MB".into());
    }
    let bytes = STANDARD
        .decode(input)
        .map_err(|_| "文书数据编码无效".to_string())?;
    valid_docx(&bytes)?;
    Ok(bytes)
}
#[cfg(unix)]
fn sync_parent(root: &CaseRoot, rel: &Path) -> Result<(), String> {
    let (dir, _) = parent_fd(root, rel)?;
    dir.sync_all().map_err(err)
}
#[cfg(not(unix))]
fn sync_parent(_root: &CaseRoot, _rel: &Path) -> Result<(), String> {
    Ok(())
}
fn write_new(root: &CaseRoot, rel: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file =
        create_file(root, rel).map_err(|error| format!("创建 {} 失败，{error}", rel.display()))?;
    if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        return Err(format!(
            "保存失败，可能留下不完整的新文件，请检查 {}：{e}",
            rel.display()
        ));
    }
    sync_parent(root, rel)
        .map_err(|e| format!("{} 已写入，目录同步失败，需核对。{e}", rel.display()))?;
    Ok(())
}
/// Normalized relative path for a task-bound export intent.
pub fn export_path(raw: &str) -> Result<String, String> {
    rel_string(&relative(raw)?.components().collect::<PathBuf>())
}

// In addition to the platform file index, retain change/creation timestamps.
// An index may be reused after deletion. Conservative false negatives are
// intentional: an independently touched file is no longer the same evidence.
fn export_identity(file: &File) -> Result<Value, String> {
    let m = file.metadata().map_err(err)?;
    if !m.is_file() {
        return Err("导出不是普通文件".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if m.nlink() != 1 {
            return Err("导出身份不唯一".into());
        }
        Ok(
            json!({"fileId":file_identity(file)?,"size":m.len(),"change":[m.ctime(),m.ctime_nsec()],"modified":[m.mtime(),m.mtime_nsec()]}),
        )
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let (_, links) = windows_identity(file)?;
        if links != 1 {
            return Err("导出身份不唯一".into());
        }
        Ok(
            json!({"fileId":file_identity(file)?,"size":m.len(),"created":m.creation_time(),"modified":m.last_write_time()}),
        )
    }
    #[cfg(not(any(unix, windows)))]
    Err("此系统不支持导出身份核验".into())
}

fn export_snapshot(root: &CaseRoot, rel: &Path) -> Result<Value, String> {
    // Keep the identity pin open across the byte read; check both identities
    // and metadata before and after that read and against the current path.
    let file = open_read(root, rel)?;
    let identity = export_identity(&file)?;
    let (bytes, file_id) = read_snapshot(root, rel)?;
    if identity["fileId"] != file_id
        || identity != export_identity(&file)?
        || identity != export_identity(&open_read(root, rel)?)?
        || identity["size"] != bytes.len()
    {
        return Err("导出身份或内容发生变化".into());
    }
    Ok(
        json!({"path":rel_string(rel)?,"sha256":hash(&bytes),"size":bytes.len(),"identity":identity}),
    )
}

/// Creates once using the exclusive creation handle, never inferring the
/// identity from a pre-existing path. This is not a public RPC.
pub fn create_bound_export(
    matter: &Value,
    id: &str,
    path: &str,
    bytes: &[u8],
) -> Result<Value, String> {
    let root = case_root(matter, &json!({"id":id}), true)?;
    let rel = relative(path)?;
    valid_docx(bytes)?;
    let mut file = create_file(&root, &rel)?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(err)?;
    sync_parent(&root, &rel)?;
    let identity = export_identity(&file)?;
    let observed = export_snapshot(&root, &rel)?;
    if observed["identity"] != identity
        || observed["sha256"] != hash(bytes)
        || observed["size"] != bytes.len()
    {
        return Err("导出身份或内容无法确认，请人工核对".into());
    }
    Ok(observed)
}

/// Read-only verification of an already stored bound-export receipt.
pub fn verify_bound_export(matter: &Value, id: &str, path: &str, saved: &Value) -> bool {
    let observed = (|| {
        let root = case_root(matter, &json!({"id":id}), false)?;
        export_snapshot(&root, &relative(path)?)
    })();
    observed.is_ok_and(|v| v == *saved)
}

// Publish only after the temporary file's bytes have reached the filesystem. The
// source and destination are siblings; linkat never follows either final symlink.
#[cfg(unix)]
fn publish_snapshot(
    root: &CaseRoot,
    temp: &Path,
    target: &Path,
    file: &File,
) -> Result<(), String> {
    use std::os::{fd::AsRawFd, unix::fs::MetadataExt};
    let (dir, src) = parent_fd(root, temp)?;
    let (dst_dir, dst) = parent_fd(root, target)?;
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    let check = |stat: &mut libc::stat, name: &std::ffi::CString| unsafe {
        libc::fstatat(
            dir.as_raw_fd(),
            name.as_ptr(),
            stat,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    let expected = file.metadata().map_err(err)?;
    if check(&mut stat, &src) != 0
        || stat.st_dev as u64 != expected.dev()
        || stat.st_ino as u64 != expected.ino()
        || (stat.st_mode & libc::S_IFMT) != libc::S_IFREG
    {
        return Err("临时快照身份已变化，未发布".into());
    }
    if unsafe {
        libc::linkat(
            dir.as_raw_fd(),
            src.as_ptr(),
            dst_dir.as_raw_fd(),
            dst.as_ptr(),
            0,
        )
    } != 0
    {
        return Err(format!(
            "发布快照失败，临时文件保留在 {}：{}",
            temp.display(),
            std::io::Error::last_os_error()
        ));
    }
    // Only remove the name we created if it still identifies our opened file.
    if check(&mut stat, &src) == 0
        && stat.st_dev as u64 == expected.dev()
        && stat.st_ino as u64 == expected.ino()
    {
        if unsafe { libc::unlinkat(dir.as_raw_fd(), src.as_ptr(), 0) } != 0 {
            return Err(format!("快照已发布，但临时文件未移除：{}", temp.display()));
        }
    } else {
        return Err(format!(
            "快照已发布，临时文件身份已变化，请核对 {}",
            temp.display()
        ));
    }
    dst_dir.sync_all().map_err(|e| {
        format!(
            "完整快照已发布到 {}，但目录同步失败，请核对：{e}",
            target.display()
        )
    })
}
#[cfg(windows)]
fn publish_snapshot(
    root: &CaseRoot,
    temp: &Path,
    target: &Path,
    file: &File,
) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(old: *const u16, new: *const u16, flags: u32) -> i32;
    }
    pin_parent(root, temp)?;
    pin_parent(root, target)?;
    let current = open_read(root, temp)?;
    if file_identity(&current)? != file_identity(file)? {
        return Err("临时快照身份已变化，未发布".into());
    }
    drop(current);
    let old: Vec<u16> = root
        .path
        .join(temp)
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let new: Vec<u16> = root
        .path
        .join(target)
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    // No MOVEFILE_REPLACE_EXISTING: an existing destination is never overwritten.
    if unsafe { MoveFileExW(old.as_ptr(), new.as_ptr(), 0) } == 0 {
        return Err(format!(
            "发布快照失败，临时文件保留在 {}：{}",
            temp.display(),
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}
#[cfg(not(any(unix, windows)))]
fn publish_snapshot(
    _root: &CaseRoot,
    _temp: &Path,
    _target: &Path,
    _file: &File,
) -> Result<(), String> {
    Err("系统不支持安全发布快照".into())
}
fn write_snapshot(
    root: &CaseRoot,
    rel: &Path,
    kind: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    write_snapshot_with(root, rel, kind, |file| {
        file.write_all(bytes).and_then(|_| file.sync_all())
    })
}
fn write_snapshot_with(
    root: &CaseRoot,
    rel: &Path,
    kind: &str,
    write_and_sync: impl FnOnce(&mut File) -> std::io::Result<()>,
) -> Result<PathBuf, String> {
    let temp = unique_name(rel, "snapshot_pending", true)?;
    let target = unique_name(rel, kind, false)?;
    let mut file = create_file(root, &temp)?;
    write_and_sync(&mut file).map_err(|e| {
        format!(
            "快照写入或同步失败，未发布；临时文件保留在 {}：{e}",
            temp.display()
        )
    })?;
    publish_snapshot(root, &temp, &target, &file)?;
    Ok(target)
}
fn unique_name(rel: &Path, kind: &str, hidden: bool) -> Result<PathBuf, String> {
    let stem = base_stem(rel)?;
    let parent = rel.parent().unwrap_or(Path::new(""));
    let now: chrono::DateTime<Utc> = std::time::SystemTime::now().into();
    let n = SERIAL.fetch_add(1, Ordering::Relaxed);
    let prefix = if hidden { "." } else { "" };
    Ok(parent.join(format!(
        "{prefix}{stem}{MARK}{kind}_{}_{:x}_{n:x}.docx",
        now.format("%Y%m%dT%H%M%S%.9fZ"),
        std::process::id()
    )))
}
fn write_version(
    root: &CaseRoot,
    rel: &Path,
    kind: &str,
    hidden: bool,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    // Timestamp + PID + process serial. A collision must fail safely. Never
    // classify a write/sync failure as a collision based on the file's presence.
    let name = unique_name(rel, kind, hidden)?;
    write_new(root, &name, bytes)?;
    Ok(name)
}
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn exchange(root: &CaseRoot, target: &Path, temp: &Path) -> Result<PathBuf, String> {
    use std::os::fd::AsRawFd;
    let (dir, name) = parent_fd(root, target)?;
    let (temp_dir, temp_name) = parent_fd(root, temp)?;
    let code = unsafe {
        libc::renameatx_np(
            dir.as_raw_fd(),
            name.as_ptr(),
            temp_dir.as_raw_fd(),
            temp_name.as_ptr(),
            libc::RENAME_SWAP,
        )
    };
    if code != 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    Ok(temp.to_path_buf())
}
#[cfg(target_os = "linux")]
fn exchange(root: &CaseRoot, target: &Path, temp: &Path) -> Result<PathBuf, String> {
    use std::os::fd::AsRawFd;
    let (dir, name) = parent_fd(root, target)?;
    let (temp_dir, temp_name) = parent_fd(root, temp)?;
    let code = unsafe {
        libc::renameat2(
            dir.as_raw_fd(),
            name.as_ptr(),
            temp_dir.as_raw_fd(),
            temp_name.as_ptr(),
            libc::RENAME_EXCHANGE,
        )
    };
    if code != 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    Ok(temp.to_path_buf())
}
#[cfg(windows)]
fn exchange(root: &CaseRoot, target: &Path, temp: &Path) -> Result<PathBuf, String> {
    use std::{os::windows::ffi::OsStrExt, ptr};
    #[link(name = "kernel32")]
    extern "system" {
        fn ReplaceFileW(
            replaced: *const u16,
            replacement: *const u16,
            backup: *const u16,
            flags: u32,
            exclude: *mut std::ffi::c_void,
            reserved: *mut std::ffi::c_void,
        ) -> i32;
    }
    pin_parent(root, target)?;
    pin_parent(root, temp)?;
    let backup = unique_name(target, "replaced", true)?;
    let wide = |p: &Path| -> Vec<u16> {
        root.path
            .join(p)
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect()
    };
    let a = wide(target);
    let b = wide(temp);
    let c = wide(&backup);
    if root.path.join(&backup).exists() {
        return Err("备份路径已存在，未替换".into());
    }
    let result = unsafe {
        ReplaceFileW(
            a.as_ptr(),
            b.as_ptr(),
            c.as_ptr(),
            0,
            ptr::null_mut(),
            ptr::null_mut(),
        )
    };
    if result == 0 {
        return Err(format!(
            "Windows 替换未确认，请核对原路径、候选和备份 {}：{}",
            rel_string(&backup)?,
            std::io::Error::last_os_error()
        ));
    }
    Ok(backup)
}
#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "linux", windows)))]
fn exchange(_root: &CaseRoot, _target: &Path, _temp: &Path) -> Result<PathBuf, String> {
    Err("该系统不支持安全原子替换".into())
}
fn rel_string(path: &Path) -> Result<String, String> {
    path.to_str()
        .map(|s| s.replace('\\', "/"))
        .ok_or_else(|| "文件名不是有效文本".into())
}
fn base_stem(path: &Path) -> Result<&str, String> {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("文件名无效")?;
    Ok(stem.split(MARK).next().unwrap_or(stem))
}
fn version_info(root: &CaseRoot, rel: &Path) -> Result<Value, String> {
    let bytes = read_file(root, rel)?;
    let path = rel_string(rel)?;
    let name = rel
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("文件名无效")?;
    let mut info = json!({"path":path,"sha256":hash(&bytes),"size":bytes.len(),"final":name.contains(&format!("{MARK}final_"))});
    if name.contains(&format!("{MARK}internal_")) {
        info["internal"] = json!(true);
    }
    Ok(info)
}
#[cfg(unix)]
fn entries(
    root: &CaseRoot,
    rel_dir: &Path,
) -> Result<Vec<(std::ffi::OsString, bool, bool)>, String> {
    use std::{
        ffi::{CStr, OsString},
        os::{fd::AsRawFd, unix::ffi::OsStringExt},
    };
    let (dir, _) = parent_fd(root, &rel_dir.join("__directory_probe__"))?;
    let duplicate = unsafe { libc::dup(dir.as_raw_fd()) };
    if duplicate < 0 {
        return Err(err(std::io::Error::last_os_error()));
    }
    let stream = unsafe { libc::fdopendir(duplicate) };
    if stream.is_null() {
        unsafe {
            libc::close(duplicate);
        }
        return Err(err(std::io::Error::last_os_error()));
    }
    struct Directory(*mut libc::DIR);
    impl Drop for Directory {
        fn drop(&mut self) {
            unsafe {
                libc::closedir(self.0);
            }
        }
    }
    let guard = Directory(stream);
    let mut result = Vec::new();
    loop {
        let entry = unsafe { libc::readdir(guard.0) };
        if entry.is_null() {
            break;
        }
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
        let bytes = name.to_bytes();
        if bytes == b"." || bytes == b".." {
            continue;
        }
        let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
        if unsafe {
            libc::fstatat(
                dir.as_raw_fd(),
                name.as_ptr(),
                stat.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } != 0
        {
            continue;
        }
        let mode = unsafe { stat.assume_init() }.st_mode & libc::S_IFMT;
        result.push((
            OsString::from_vec(bytes.to_vec()),
            mode == libc::S_IFDIR,
            mode == libc::S_IFREG,
        ));
    }
    Ok(result)
}
#[cfg(not(unix))]
fn entries(
    root: &CaseRoot,
    rel_dir: &Path,
) -> Result<Vec<(std::ffi::OsString, bool, bool)>, String> {
    #[cfg(windows)]
    pin_parent(root, &rel_dir.join("__directory_probe__"))?;
    fs::read_dir(root.path.join(rel_dir))
        .map_err(err)?
        .map(|item| {
            let item = item.map_err(err)?;
            let ty = item.file_type().map_err(err)?;
            Ok((item.file_name(), ty.is_dir(), ty.is_file()))
        })
        .collect()
}
fn collect(
    root: &CaseRoot,
    dir: &Path,
    depth: usize,
    files: &mut Vec<Value>,
) -> Result<(), String> {
    if depth > 8 || files.len() >= 2000 {
        return Ok(());
    }
    for (name, is_dir, is_file) in entries(root, dir)? {
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let rel = dir.join(name);
        if is_dir {
            collect(root, &rel, depth + 1, files)?;
        } else if is_file
            && rel
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case("docx"))
                == Some(true)
        {
            files.push(json!({"path":rel_string(&rel)?}));
            if files.len() >= 2000 {
                break;
            }
        }
    }
    Ok(())
}

/// Operations: list, read, versions, create, save. `root` is reserved for host-owned data.
pub fn execute(workspace: &Path, matter: &Value, op: &str, p: &Value) -> Result<Value, String> {
    let draft = op.starts_with("draft.");
    let write = draft || matches!(op, "doc.create" | "doc.save" | "doc.snapshot");
    let root = case_root(matter, p, write)?;
    if draft {
        return drafts::execute(workspace, &root, op, p);
    }
    match op {
        "doc.list" => {
            let mut files = Vec::new();
            collect(&root, Path::new(""), 0, &mut files)?;
            files.sort_by_key(|v| v["path"].as_str().unwrap_or("").to_string());
            Ok(json!({"files":files}))
        }
        "doc.stat" => {
            let rel = relative(field(p, "path")?)?;
            let (bytes, file_id) = read_snapshot(&root, &rel)?;
            Ok(
                json!({"path":rel_string(&rel)?,"sha256":hash(&bytes),"size":bytes.len(),"fileId":file_id}),
            )
        }
        "doc.snapshot" => {
            let rel = relative(field(p, "path")?)?;
            let mode = field(p, "mode")?;
            if !matches!(mode, "final" | "internal") {
                return Err("留版类型无效".into());
            }
            let (bytes, id) = read_snapshot(&root, &rel)?;
            let sha = hash(&bytes);
            if field(p, "expectedSha256")? != sha || field(p, "expectedFileId")? != id {
                return Err("CONFLICT：文书内容或身份已变化，请重载后检查".into());
            }
            let result = preflight::inspect(&bytes);
            if mode == "final" && result["status"] != "ready" {
                return Err("UNSUPPORTED：当前稿仍有风险或无法完整检查，只能内部留版".into());
            }
            ensure_snapshot(&root, &rel, &sha, &id)?;
            // Snapshot the exact inspected bytes, never the in-memory editor's serialization.
            let path = write_snapshot(&root, &rel, mode, &bytes)?;
            Ok(
                json!({"path":rel_string(&path)?,"sha256":sha,"size":bytes.len(),"kind":mode,"inspection":result}),
            )
        }
        "doc.inspect" => {
            let rel = relative(field(p, "path")?)?;
            let (bytes, file_id) = read_snapshot(&root, &rel)?;
            let sha = hash(&bytes);
            if field(p, "expectedSha256")? != sha || field(p, "expectedFileId")? != file_id {
                return Err("CONFLICT：文书内容或身份已变化，请重载后检查".into());
            }
            let mut result = preflight::inspect(&bytes);
            ensure_snapshot(&root, &rel, &sha, &file_id)?;
            result["path"] = json!(rel_string(&rel)?);
            result["sha256"] = json!(sha);
            result["fileId"] = json!(file_id);
            Ok(result)
        }
        "doc.read" => {
            let rel = relative(field(p, "path")?)?;
            let (bytes, file_id) = read_snapshot(&root, &rel)?;
            valid_docx(&bytes)?;
            Ok(
                json!({"path":rel_string(&rel)?,"sha256":hash(&bytes),"base64":STANDARD.encode(&bytes),"size":bytes.len(),"fileId":file_id}),
            )
        }
        "doc.versions" => {
            let rel = relative(field(p, "path")?)?;
            read_snapshot(&root, &rel)?;
            let stem = base_stem(&rel)?;
            let parent = rel.parent().unwrap_or(Path::new(""));
            let original = format!("{stem}.docx");
            let prefix = format!("{stem}{MARK}");
            let mut versions = Vec::new();
            for (name, _, is_file) in entries(&root, parent)? {
                if !is_file {
                    continue;
                }
                let name = name.to_string_lossy();
                if (name.eq_ignore_ascii_case(&original)
                    || (name.starts_with(&prefix) && name.to_ascii_lowercase().ends_with(".docx")))
                    && versions.len() < 1000
                {
                    if let Ok(info) = version_info(&root, &parent.join(name.as_ref())) {
                        versions.push(info);
                    }
                }
            }
            // The timestamp follows either v_ or final_; sort both kinds together.
            versions.sort_by_key(|v| {
                let path = v["path"].as_str().unwrap_or("");
                let tail = path.rsplit_once(MARK).map(|(_, tail)| tail).unwrap_or("");
                let stamp = tail
                    .strip_prefix("v_")
                    .or_else(|| tail.strip_prefix("final_"))
                    .or_else(|| tail.strip_prefix("internal_"))
                    .unwrap_or("");
                stamp.split('_').next().unwrap_or("").to_string()
            });
            versions.reverse();
            Ok(json!({"versions":versions}))
        }
        "doc.create" => {
            let rel = relative(field(p, "path")?)?;
            let bytes = incoming(p)?;
            write_new(&root, &rel, &bytes)?;
            Ok(json!({"path":rel_string(&rel)?,"sha256":hash(&bytes),"size":bytes.len()}))
        }
        "doc.save" => {
            let rel = relative(field(p, "path")?)?;
            let bytes = incoming(p)?;
            let expected = field(p, "expectedSha256")?;
            let allow_copy = p.get("saveCopy").and_then(Value::as_bool) == Some(true);
            let is_final = p.get("final").and_then(Value::as_bool) == Some(true);
            let actual = match read_snapshot(&root, &rel) {
                Ok(snapshot) => Some(snapshot),
                Err(_e)
                    if allow_copy
                        && matches!(fs::symlink_metadata(root.path.join(&rel)), Err(ref io) if io.kind() == std::io::ErrorKind::NotFound) =>
                {
                    None
                }
                Err(e) => return Err(e),
            };
            let expected_id = p
                .get("expectedFileId")
                .and_then(Value::as_str)
                .filter(|v| !v.is_empty());
            let changed = actual
                .as_ref()
                .map(|(b, id)| hash(b) != expected || expected_id != Some(id.as_str()))
                .unwrap_or(true);
            if changed && !allow_copy {
                return Err(
                    "CONFLICT：文件内容或身份已变化，或无法确认原文件，请重载或另存副本".into(),
                );
            }
            if is_final && allow_copy {
                return Err("定稿必须来自已确认的工作稿".into());
            }
            if is_final {
                let current = &actual.as_ref().ok_or("CONFLICT：原文件不存在")?.0;
                let final_path = write_snapshot(&root, &rel, "final", current)?;
                return Ok(
                    json!({"path":rel_string(&final_path)?,"sha256":hash(current),"size":current.len(),"externalChanged":false,"kind":"final"}),
                );
            }
            if allow_copy {
                let next = write_version(&root, &rel, "copy", false, &bytes)?;
                let (_, id) = read_snapshot(&root, &next)?;
                return Ok(
                    json!({"path":rel_string(&next)?,"sha256":hash(&bytes),"size":bytes.len(),"fileId":id,"externalChanged":changed,"kind":"copy"}),
                );
            }
            let name = rel.file_name().and_then(|x| x.to_str()).unwrap_or("");
            if name.contains(&format!("{MARK}v_"))
                || name.contains(&format!("{MARK}final_"))
                || name.contains(&format!("{MARK}internal_"))
            {
                return Err("PROTECTED：历史版本和定稿不可直接覆盖，请另存副本".into());
            }
            let (current, current_id) = actual.ok_or("CONFLICT：原文件不存在")?;
            no_critical_loss(&current, &bytes)?;
            // Archive exact pre-save bytes before touching the path, and sync the candidate.
            let history = write_version(&root, &rel, "v", false, &current)?;
            // Preserve the edited bytes too: another process can replace the path just
            // after the post-swap check, or continue writing through an old handle.
            let edited_recovery = write_version(&root, &rel, "edited", true, &bytes)?;
            let temp = write_version(&root, &rel, "pending", true, &bytes)?;
            match read_snapshot(&root, &rel) {
                Ok((again, id)) if hash(&again) == expected && id == current_id => (),
                _ => {
                    return Err(format!(
                        "CONFLICT：替换前文件再次变化；当前编辑内容已保存在 {}",
                        rel_string(&temp)?
                    ))
                }
            }
            let displaced = exchange(&root, &rel, &temp).map_err(|e| {
                format!(
                    "CONFLICT：替换结果无法确认，请核对原路径和候选路径 {}。{e}",
                    rel_string(&temp).unwrap_or_default()
                )
            })?;
            if let Err(e) = sync_parent(&root, &rel) {
                return Err(format!(
                    "CONFLICT：已替换但目录同步失败；被替换文件保存在 {}，请人工核对：{e}",
                    rel_string(&displaced)?
                ));
            }
            let old = read_snapshot(&root, &displaced);
            let updated = read_snapshot(&root, &rel);
            match (old, updated) {
                (Ok((prior, prior_id)), Ok((now, now_id)))
                    if hash(&prior) == expected && prior_id == current_id && hash(&now) == hash(&bytes) => {
                    Ok(json!({"path":rel_string(&rel)?,"sha256":hash(&now),"size":now.len(),"fileId":now_id,"externalChanged":false,"kind":"saved","historyPath":rel_string(&history)?,"recoveryPath":rel_string(&displaced)?,"editedRecoveryPath":rel_string(&edited_recovery)?}))
                }
                _ => Err(format!("CONFLICT：替换瞬间发现并发变化；被替换文件保存在 {}，替换前快照保存在 {}，编辑内容保存在 {}。原路径当前内容需人工核对。", rel_string(&displaced)?, rel_string(&history)?, rel_string(&edited_recovery)?)),
            }
        }
        _ => Err(format!("未知文书操作：{op}")),
    }
}

#[cfg(all(test, unix))]
mod snapshot_tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn failed_write_and_sync_never_publish_formal_names() {
        let dir = tempfile::tempdir().unwrap();
        let matter = json!({"id":"sample", "path":dir.path(), "writable":true});
        let root = case_root(&matter, &json!({"id":"sample"}), true).unwrap();
        for fail_after_write in [false, true] {
            let result = write_snapshot_with(&root, Path::new("source.docx"), "final", |file| {
                if fail_after_write {
                    file.write_all(b"partial")?;
                }
                Err(std::io::Error::other("simulated write or sync failure"))
            });
            assert!(result.is_err());
        }
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names.len(), 2);
        assert!(names
            .iter()
            .all(|name| name.to_string_lossy().starts_with('.')));
    }

    #[test]
    fn publication_never_overwrites_existing_file_or_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let matter = json!({"id":"sample", "path":dir.path(), "writable":true});
        let root = case_root(&matter, &json!({"id":"sample"}), true).unwrap();
        let temp = Path::new(".pending.docx");
        let mut file = create_file(&root, temp).unwrap();
        file.write_all(b"complete").unwrap();
        file.sync_all().unwrap();
        fs::write(dir.path().join("existing.docx"), b"old").unwrap();
        symlink("existing.docx", dir.path().join("link.docx")).unwrap();
        for name in ["existing.docx", "link.docx"] {
            assert!(publish_snapshot(&root, temp, Path::new(name), &file).is_err());
        }
        assert_eq!(fs::read(dir.path().join("existing.docx")).unwrap(), b"old");
        assert!(fs::symlink_metadata(dir.path().join("link.docx"))
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(dir.path().join(temp)).unwrap(), b"complete");
        publish_snapshot(&root, temp, Path::new("final.docx"), &file).unwrap();
        assert_eq!(
            fs::read(dir.path().join("final.docx")).unwrap(),
            b"complete"
        );
        assert!(!dir.path().join(temp).exists());
    }
}
