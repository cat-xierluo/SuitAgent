use super::{error, field, Reply};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};

const MAX_FILE: u64 = 300 * 1024 * 1024;
const MAX_TOTAL: u64 = 512 * 1024 * 1024;

fn name_for(source: &str) -> String {
    Path::new(source)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}
fn validate_name(source: &str) -> Result<String, String> {
    let p = Path::new(source);
    if !p.is_absolute() {
        return Err("请选择绝对文件路径".into());
    }
    let name = p.file_name().and_then(|v| v.to_str()).ok_or("文件名无效")?;
    let ext = p
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name.starts_with('.')
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || !matches!(
            ext.as_str(),
            "pdf"
                | "docx"
                | "txt"
                | "md"
                | "jpg"
                | "jpeg"
                | "png"
                | "tiff"
                | "tif"
                | "bmp"
                | "xlsx"
                | "csv"
                | "doc"
                | "xls"
                | "webp"
                | "rtf"
                | "heic"
                | "eml"
                | "pptx"
                | "odt"
        )
    {
        return Err("文件名或类型不支持，请在案卷目录中自行管理".into());
    }
    Ok(name.to_owned())
}
fn sources(p: &Value) -> Result<Vec<&str>, String> {
    p["sources"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 100)
        .ok_or("每次请选择 1–100 个文件")?
        .iter()
        .map(|v| v.as_str().ok_or_else(|| "文件路径必须是字符串".to_string()))
        .collect()
}
fn digest(file: &mut fs::File) -> Result<(u64, String), String> {
    file.seek(SeekFrom::Start(0)).map_err(error)?;
    let mut hash = Sha256::new();
    let size = io::copy(&mut file.take(MAX_FILE + 1), &mut hash).map_err(error)?;
    if size > MAX_FILE {
        return Err("仅接受 300 MiB 以内的普通文件".into());
    }
    Ok((size, format!("sha256:{:x}", hash.finalize())))
}

// All path components are opened without following links; directory descriptors pin
// the original directories even if another process changes a pathname concurrently.
#[cfg(unix)]
mod anchored {
    use super::*;
    use std::{
        ffi::CString,
        os::{
            fd::{AsRawFd, FromRawFd, RawFd},
            unix::ffi::OsStrExt,
        },
        path::Component,
    };
    unsafe extern "C" {
        fn openat(fd: i32, path: *const i8, flags: i32, ...) -> i32;
        fn mkdirat(fd: i32, path: *const i8, mode: u32) -> i32;
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    const FLAGS: (i32, i32, i32, i32, i32, i32) = (0x100, 0x100000, 0x1000000, 4, 0x200, 0x800);
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    const FLAGS: (i32, i32, i32, i32, i32, i32) = (0x20000, 0x10000, 0x80000, 0x800, 0x40, 0x80);
    fn c(s: &std::ffi::OsStr) -> Result<CString, String> {
        CString::new(s.as_bytes()).map_err(|_| "路径无效".into())
    }
    fn open(fd: RawFd, name: &std::ffi::OsStr, flags: i32, mode: u32) -> Result<fs::File, String> {
        let n = c(name)?;
        let out = unsafe { openat(fd, n.as_ptr(), flags | FLAGS.0 | FLAGS.2, mode) };
        if out < 0 {
            return Err(error(io::Error::last_os_error()));
        }
        Ok(unsafe { fs::File::from_raw_fd(out) })
    }
    pub fn directory(path: &Path) -> Result<fs::File, String> {
        if !path.is_absolute() {
            return Err("请选择绝对文件路径".into());
        }
        let mut dir = fs::File::open("/").map_err(error)?;
        for part in path.components() {
            match part {
                Component::RootDir => (),
                Component::Normal(n) => dir = open(dir.as_raw_fd(), n, FLAGS.1, 0)?,
                _ => return Err("路径包含不支持的组成部分".into()),
            }
        }
        Ok(dir)
    }
    // The macOS picker and CLI can return /var or /tmp. Recognize only the
    // fixed OS aliases, then pin every component of the physical path as usual.
    // Do not canonicalize a user-supplied path or follow links below the alias.
    #[cfg(target_os = "macos")]
    fn system_alias(path: &Path) -> Option<std::path::PathBuf> {
        for (alias, physical) in [("/var", "/private/var"), ("/tmp", "/private/tmp")] {
            if let Ok(relative) = path.strip_prefix(alias) {
                let target = fs::read_link(alias).ok()?;
                if target == Path::new(physical) || target == Path::new(&physical[1..]) {
                    return Some(Path::new(physical).join(relative));
                }
            }
        }
        None
    }
    pub fn source(path: &Path) -> Result<fs::File, String> {
        #[cfg(target_os = "macos")]
        let physical = system_alias(path);
        #[cfg(target_os = "macos")]
        let path = physical.as_deref().unwrap_or(path);
        let parent = directory(path.parent().ok_or("路径无效")?).map_err(|e| {
            format!("无法安全打开上级目录，请选择实际目录中的原件并检查访问权限。{e}")
        })?;
        let f = open(
            parent.as_raw_fd(),
            path.file_name().ok_or("文件名无效")?,
            FLAGS.3,
            0,
        )?;
        let md = f.metadata().map_err(error)?;
        if !md.is_file() || md.len() > MAX_FILE {
            return Err("仅接受 300 MiB 以内的普通文件".into());
        }
        Ok(f)
    }
    pub struct Dir {
        file: fs::File,
        root: std::path::PathBuf,
    }
    pub fn receipt(root_path: &Path) -> Result<Dir, String> {
        let root = directory(root_path)?;
        let name = std::ffi::OsStr::new("00 收件");
        let file = match open(root.as_raw_fd(), name, FLAGS.1, 0) {
            Ok(d) => d,
            Err(_) => {
                let n = c(name)?;
                if unsafe { mkdirat(root.as_raw_fd(), n.as_ptr(), 0o700) } != 0 {
                    let e = io::Error::last_os_error();
                    if e.kind() != io::ErrorKind::AlreadyExists {
                        return Err(error(e));
                    }
                }
                open(root.as_raw_fd(), name, FLAGS.1, 0)?
            }
        };
        Ok(Dir {
            file,
            root: root_path.to_path_buf(),
        })
    }
    pub fn verify_dir(dir: &Dir) -> Result<(), String> {
        use std::os::unix::fs::MetadataExt;
        let root = directory(&dir.root)?;
        let current = open(
            root.as_raw_fd(),
            std::ffi::OsStr::new("00 收件"),
            FLAGS.1,
            0,
        )?;
        let a = dir.file.metadata().map_err(error)?;
        let b = current.metadata().map_err(error)?;
        if a.dev() != b.dev() || a.ino() != b.ino() {
            return Err("收件目录已变化".into());
        }
        Ok(())
    }
    pub fn existing(dir: &Dir, name: &str) -> Result<Option<fs::File>, String> {
        let name = c(std::ffi::OsStr::new(name))?;
        let fd = unsafe {
            openat(
                dir.file.as_raw_fd(),
                name.as_ptr(),
                FLAGS.0 | FLAGS.2 | FLAGS.3,
            )
        };
        if fd >= 0 {
            return Ok(Some(unsafe { fs::File::from_raw_fd(fd) }));
        }
        let e = io::Error::last_os_error();
        if e.kind() == io::ErrorKind::NotFound {
            Ok(None)
        } else {
            Err("同名目标不可安全读取，原件未覆盖".into())
        }
    }
    pub fn create(dir: &Dir, name: &str) -> Result<fs::File, String> {
        verify_dir(dir)?;
        open(
            dir.file.as_raw_fd(),
            std::ffi::OsStr::new(name),
            1 | FLAGS.4 | FLAGS.5,
            0o600,
        )
        .map_err(|_| "同名文件已存在或收件目录不可用，原件未覆盖".into())
    }
    #[derive(PartialEq, Eq)]
    pub(super) struct FileStamp {
        identity: (u64, u64),
        size: u64,
        modified: (i64, i64),
        changed: (i64, i64),
    }
    pub fn snapshot(file: &fs::File) -> Result<FileStamp, String> {
        use std::os::unix::fs::MetadataExt;
        let m = file.metadata().map_err(error)?;
        Ok(FileStamp {
            identity: (m.dev(), m.ino()),
            size: m.len(),
            modified: (m.mtime(), m.mtime_nsec()),
            changed: (m.ctime(), m.ctime_nsec()),
        })
    }
}

#[cfg(windows)]
mod anchored {
    use super::*;
    use std::{
        ffi::c_void,
        os::windows::{
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
        path::{Component, PathBuf},
        ptr,
    };
    const REPARSE: u32 = 0x400;
    const OPEN_REPARSE: u32 = 0x0020_0000;
    const BACKUP: u32 = 0x0200_0000;
    #[repr(C)]
    struct FileInfo {
        attributes: u32,
        created: [u32; 2],
        accessed: [u32; 2],
        written: [u32; 2],
        volume: u32,
        size_high: u32,
        size_low: u32,
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(handle: *mut c_void, info: *mut FileInfo) -> i32;
        fn GetFinalPathNameByHandleW(
            handle: *mut c_void,
            path: *mut u16,
            len: u32,
            flags: u32,
        ) -> u32;
    }
    fn info(file: &fs::File) -> Result<FileInfo, String> {
        let mut value = std::mem::MaybeUninit::uninit();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), value.as_mut_ptr()) } == 0 {
            return Err("无法核验文件身份".into());
        }
        Ok(unsafe { value.assume_init() })
    }
    fn final_path(file: &fs::File, wanted: &Path) -> Result<(), String> {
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
        let expected = dunce::canonicalize(wanted).map_err(error)?;
        // GetFinalPathNameByHandleW uses the extended \\?\ prefix.
        let normalize = |s: &str| s.strip_prefix(r"\\?\").unwrap_or(s).to_lowercase();
        if normalize(&actual) != normalize(&expected.to_string_lossy()) {
            return Err("文件物理路径不一致".into());
        }
        Ok(())
    }
    fn pins(path: &Path) -> Result<Vec<fs::File>, String> {
        if !path.is_absolute() {
            return Err("请选择绝对文件路径".into());
        }
        let mut current = PathBuf::new();
        let mut result = Vec::new();
        for part in path.components() {
            if let Component::Prefix(prefix) = part {
                if !matches!(
                    prefix.kind(),
                    std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)
                ) {
                    return Err("仅接受本机磁盘路径".into());
                }
            }
            if matches!(part, Component::ParentDir | Component::CurDir) {
                return Err("路径包含不支持的组成部分".into());
            }
            current.push(part.as_os_str());
            if matches!(part, Component::Prefix(_)) {
                continue;
            }
            let f = fs::OpenOptions::new()
                .access_mode(0)
                .share_mode(3)
                .custom_flags(BACKUP | OPEN_REPARSE)
                .open(&current)
                .map_err(error)?;
            let md = f.metadata().map_err(error)?;
            if !md.is_dir() || md.file_attributes() & REPARSE != 0 {
                return Err("目录包含重解析点".into());
            }
            info(&f)?;
            result.push(f);
        }
        Ok(result)
    }
    fn read_file(path: &Path, share: u32) -> Result<fs::File, String> {
        let f = fs::OpenOptions::new()
            .read(true)
            .share_mode(share)
            .custom_flags(OPEN_REPARSE)
            .open(path)
            .map_err(error)?;
        let md = f.metadata().map_err(error)?;
        let id = info(&f)?;
        if !md.is_file() || id.attributes & REPARSE != 0 || md.len() > MAX_FILE {
            return Err("仅接受 300 MiB 以内的普通文件，不接受重解析点".into());
        }
        final_path(&f, path)?;
        Ok(f)
    }
    pub fn source(path: &Path) -> Result<fs::File, String> {
        let _pins = pins(path.parent().ok_or("路径无效")?)?;
        read_file(path, 1)
    }
    pub struct Dir {
        path: PathBuf,
        _pins: Vec<fs::File>,
    }
    pub fn receipt(root: &Path) -> Result<Dir, String> {
        let mut pins = pins(root)?;
        let path = root.join("00 收件");
        match fs::create_dir(&path) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(error(e)),
        }
        let f = fs::OpenOptions::new()
            .access_mode(0)
            .share_mode(3)
            .custom_flags(BACKUP | OPEN_REPARSE)
            .open(&path)
            .map_err(error)?;
        let md = f.metadata().map_err(error)?;
        if !md.is_dir() || md.file_attributes() & REPARSE != 0 {
            return Err("收件目录不可用".into());
        }
        final_path(&f, &path)?;
        pins.push(f);
        Ok(Dir { path, _pins: pins })
    }
    pub fn verify_dir(dir: &Dir) -> Result<(), String> {
        final_path(dir._pins.last().ok_or("收件目录不可用")?, &dir.path)
    }
    pub fn existing(dir: &Dir, name: &str) -> Result<Option<fs::File>, String> {
        let path = dir.path.join(name);
        match read_file(&path, 3) {
            Ok(f) => Ok(Some(f)),
            Err(e) => match fs::symlink_metadata(&path) {
                Err(m) if m.kind() == io::ErrorKind::NotFound => Ok(None),
                _ => Err(format!("同名目标不可安全读取：{e}")),
            },
        }
    }
    pub fn create(dir: &Dir, name: &str) -> Result<fs::File, String> {
        verify_dir(dir)?;
        let path = dir.path.join(name);
        let f = fs::OpenOptions::new()
            .write(true)
            .read(true)
            .create_new(true)
            .share_mode(1)
            .custom_flags(OPEN_REPARSE)
            .open(&path)
            .map_err(|_| "同名文件已存在或收件目录不可用，原件未覆盖")?;
        final_path(&f, &path).map_err(|e| format!("已创建文件但未能核验路径，请人工核对：{e}"))?;
        Ok(f)
    }
    #[derive(PartialEq, Eq)]
    pub(super) struct FileStamp {
        volume: u32,
        identity: (u32, u32),
        size: (u32, u32),
        written: (u32, u32),
    }
    pub fn snapshot(file: &fs::File) -> Result<FileStamp, String> {
        let i = info(file)?;
        Ok(FileStamp {
            volume: i.volume,
            identity: (i.index_high, i.index_low),
            size: (i.size_high, i.size_low),
            written: (i.written[0], i.written[1]),
        })
    }
}

#[cfg(not(any(unix, windows)))]
mod anchored {
    use super::*;
    pub type Dir = fs::File;
    fn unavailable<T>() -> Result<T, String> {
        Err("此系统的安全文件导入尚不可用".into())
    }
    pub fn source(_: &Path) -> Result<fs::File, String> {
        unavailable()
    }
    pub fn receipt(_: &Path) -> Result<Dir, String> {
        unavailable()
    }
    pub fn verify_dir(_: &Dir) -> Result<(), String> {
        unavailable()
    }
    pub fn existing(_: &Dir, _: &str) -> Result<Option<fs::File>, String> {
        unavailable()
    }
    pub fn create(_: &Dir, _: &str) -> Result<fs::File, String> {
        unavailable()
    }
    pub fn snapshot(_: &fs::File) -> Result<(), String> {
        unavailable()
    }
}

fn inspect(source: &str) -> Result<Value, String> {
    let name = validate_name(source)?;
    let mut f = anchored::source(Path::new(source))?;
    let length = f.metadata().map_err(error)?.len();
    let before = anchored::snapshot(&f)?;
    let (size, version) = digest(&mut f)?;
    let after = anchored::snapshot(&f)?;
    let current = anchored::snapshot(&anchored::source(Path::new(source))?)?;
    if size != length || before != after || before != current {
        return Err("源文件正在变化，请稍后再试".into());
    }
    Ok(json!({"source":source,"name":name,"size":size,"version":version}))
}
fn accept_size(total: &mut u64, size: u64) -> Result<(), String> {
    if size > MAX_TOTAL.saturating_sub(*total) {
        return Err("本批文件总量不能超过 512 MiB".into());
    }
    *total += size;
    Ok(())
}
fn inspect_batch(paths: &[&str]) -> (Vec<Value>, Vec<Value>) {
    let mut names = HashSet::new();
    let mut total = 0u64;
    let mut items = Vec::new();
    let mut rejected = Vec::new();
    for source in paths {
        let name = name_for(source);
        let result = if !names.insert(name.to_lowercase()) {
            Err("本批文件名重复，请先更名".to_string())
        } else {
            inspect(source).and_then(|v| {
                let size = v["size"].as_u64().unwrap_or(0);
                accept_size(&mut total, size)?;
                Ok(v)
            })
        };
        match result {
            Ok(item) => items.push(item),
            Err(reason) => rejected.push(json!({"name":name,"reason":reason})),
        }
    }
    (items, rejected)
}
pub(crate) fn preview(p: &Value) -> Reply {
    let paths = sources(p)?;
    let (items, rejected) = inspect_batch(&paths);
    Ok(json!({"items":items,"rejected":rejected}))
}
fn save(dir: &anchored::Dir, item: &Value) -> Reply {
    let source = item["source"].as_str().ok_or("路径无效")?;
    let name = item["name"].as_str().ok_or("文件名无效")?;
    let mut input = anchored::source(Path::new(source))?;
    let before = anchored::snapshot(&input)?;
    let (size, version) = digest(&mut input)?;
    if json!(size) != item["size"]
        || json!(version) != item["version"]
        || before != anchored::snapshot(&input)?
        || before != anchored::snapshot(&anchored::source(Path::new(source))?)?
    {
        return Err("源文件与预览不一致，请重新选择".into());
    }
    anchored::verify_dir(dir)?;
    let result = |created| json!({"path":format!("00 收件/{name}"),"created":created,"version":version,"size":size});
    if let Some(mut existing) = anchored::existing(dir, name)? {
        if !existing.metadata().map_err(error)?.is_file() {
            return Err("同名目标不是普通文件，未覆盖".into());
        }
        let identity = anchored::snapshot(&existing)?;
        let existing_digest = digest(&mut existing)?;
        let current = anchored::existing(dir, name)?.ok_or("同名目标已变化，请重试")?;
        if existing_digest == (size, version.clone())
            && identity == anchored::snapshot(&existing)?
            && identity == anchored::snapshot(&current)?
            && before == anchored::snapshot(&anchored::source(Path::new(source))?)?
        {
            anchored::verify_dir(dir)?;
            return Ok(result(false));
        }
        return Err("同名文件内容不同或已变化，原件未覆盖，请先核对".into());
    }
    // Exclusive creation fixes the destination inode before any bytes are written.
    // On any subsequent failure keep the possible partial file for manual review;
    // removing by name could delete a concurrently substituted file.
    let mut output = anchored::create(dir, name)?;
    let finish = (|| -> Result<(), String> {
        input.seek(SeekFrom::Start(0)).map_err(error)?;
        let mut hash = Sha256::new();
        let copied = io::copy(
            &mut input.take(MAX_FILE + 1),
            &mut HashWriter(&mut output, &mut hash),
        )
        .map_err(error)?;
        output
            .flush()
            .and_then(|_| output.sync_all())
            .map_err(error)?;
        if copied != size
            || format!("sha256:{:x}", hash.finalize()) != version
            || before != anchored::snapshot(&anchored::source(Path::new(source))?)?
        {
            return Err("源文件在复制时发生变化".into());
        }
        verify_target(dir, name, &output)?;
        Ok(())
    })();
    finish.map_err(|e| format!("{e}；收件目录可能留有未完成文件，请人工核对：{name}"))?;
    Ok(result(true))
}

fn verify_target(dir: &anchored::Dir, name: &str, output: &fs::File) -> Result<(), String> {
    anchored::verify_dir(dir)?;
    let identity = anchored::snapshot(output)?;
    let current = anchored::existing(dir, name)?.ok_or("目标文件已移走")?;
    if identity != anchored::snapshot(&current)? {
        return Err("目标文件已被替换".into());
    }
    Ok(())
}

struct HashWriter<'a>(&'a mut fs::File, &'a mut Sha256);
impl Write for HashWriter<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.0.write(buf)?;
        self.1.update(&buf[..n]);
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}
pub(crate) fn import(m: &Value, p: &Value) -> Reply {
    if m["writable"] != true || m["revision"] != p["revision"] {
        return Err("案卷不可写或版本已变化，请刷新后重试".into());
    }
    let paths = sources(p)?;
    let (items, mut rejected) = inspect_batch(&paths);
    if let Some(expected) = p.get("expected") {
        let expected = expected.as_array().ok_or("预览结果无效，请重新选择")?;
        if !rejected.is_empty() || expected.len() != paths.len() || *expected != items {
            return Err("文件与预览不一致，请重新选择".into());
        }
    }
    let mut saved = Vec::new();
    if !items.is_empty() {
        let dir = anchored::receipt(Path::new(field(m, "path")?))?;
        for item in &items {
            match save(&dir, item) {
                Ok(v) => saved.push(v),
                Err(reason) => rejected.push(json!({"name":item["name"],"reason":reason})),
            }
        }
    }
    Ok(json!({"saved":saved,"rejected":rejected}))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    fn setup() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(t.path()).unwrap();
        let src = base.join("输入");
        let root = base.join("案卷");
        fs::create_dir(&src).unwrap();
        fs::create_dir(&root).unwrap();
        (t, src, root)
    }
    fn params(paths: &[&Path]) -> Value {
        json!({"sources":paths.iter().map(|p| p.to_str().unwrap()).collect::<Vec<_>>()})
    }
    fn meta(root: &Path) -> Value {
        json!({"path":root.to_str().unwrap(),"writable":true,"revision":1})
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn system_tmp_alias_does_not_allow_user_links() {
        let t = tempfile::tempdir_in("/tmp").unwrap();
        let src = t.path().join("真实目录");
        fs::create_dir(&src).unwrap();
        fs::write(src.join("回单.txt"), "签收").unwrap();
        let link = t.path().join("用户链接");
        symlink(&src, &link).unwrap();
        let real = src.join("回单.txt");
        assert!(inspect(real.to_str().unwrap()).is_ok());
        assert!(inspect(link.join("回单.txt").to_str().unwrap()).is_err());
    }
    #[test]
    fn preview_import_and_duplicate_are_bound() {
        let (_t, src, root) = setup();
        let a = src.join("材料.txt");
        fs::write(&a, "虚构材料").unwrap();
        let mut p = params(&[&a]);
        let pre = preview(&p).unwrap();
        assert_eq!(pre["rejected"], json!([]));
        assert_eq!(pre["items"][0]["source"], a.to_str().unwrap());
        assert_eq!(
            pre["items"][0]["version"],
            format!("sha256:{:x}", Sha256::digest("虚构材料".as_bytes()))
        );
        p["revision"] = json!(1);
        p["expected"] = pre["items"].clone();
        let first = import(&meta(&root), &p).unwrap();
        assert_eq!(first["saved"][0]["created"], true);
        assert_eq!(first["saved"][0]["size"], "虚构材料".len());
        assert_eq!(first["saved"][0]["version"], pre["items"][0]["version"]);
        assert_eq!(
            import(&meta(&root), &p).unwrap()["saved"][0]["created"],
            false
        );
        fs::write(&a, "不同材料").unwrap();
        assert!(import(&meta(&root), &p).is_err());
        p.as_object_mut().unwrap().remove("expected");
        let rejected = import(&meta(&root), &p).unwrap();
        assert_eq!(rejected["saved"], json!([]));
        assert_eq!(rejected["rejected"].as_array().unwrap().len(), 1);
        assert_eq!(
            fs::read_to_string(root.join("00 收件/材料.txt")).unwrap(),
            "虚构材料"
        );
    }
    #[test]
    fn mixed_batch_and_links_are_rejected_without_losing_success() {
        let (_t, src, root) = setup();
        let a = src.join("一.txt");
        let bad = src.join("坏.exe");
        let link = src.join("链接.txt");
        fs::write(&a, "a").unwrap();
        fs::write(&bad, "b").unwrap();
        symlink(&a, &link).unwrap();
        let mut p = params(&[&a, &bad, &link, &a, &src]);
        p["revision"] = json!(1);
        let pre = preview(&p).unwrap();
        assert_eq!(pre["items"].as_array().unwrap().len(), 1);
        assert_eq!(pre["rejected"].as_array().unwrap().len(), 4);
        let result = import(&meta(&root), &p).unwrap();
        assert_eq!(result["saved"].as_array().unwrap().len(), 1);
        assert_eq!(result["rejected"].as_array().unwrap().len(), 4);
        let outside = src.join("外部.txt");
        fs::write(&outside, "旧").unwrap();
        fs::remove_file(root.join("00 收件/一.txt")).unwrap();
        symlink(&outside, root.join("00 收件/一.txt")).unwrap();
        let result = import(&meta(&root), &params_with_revision(&[&a])).unwrap();
        assert_eq!(result["saved"], json!([]));
        assert_eq!(fs::read_to_string(outside).unwrap(), "旧");
    }
    fn params_with_revision(paths: &[&Path]) -> Value {
        let mut p = params(paths);
        p["revision"] = json!(1);
        p
    }
    #[test]
    fn invalid_expected_and_receipt_link_never_write() {
        let (_t, src, root) = setup();
        let a = src.join("a.txt");
        fs::write(&a, "a").unwrap();
        let mut p = params_with_revision(&[&a]);
        p["expected"] = json!([]);
        assert!(import(&meta(&root), &p).is_err());
        assert!(!root.join("00 收件").exists());
        symlink(&src, root.join("00 收件")).unwrap();
        p.as_object_mut().unwrap().remove("expected");
        assert!(import(&meta(&root), &p).is_err());
        assert!(!src.join(".suitagent").exists());
    }
    #[test]
    fn size_count_and_path_limits() {
        let (_t, src, _) = setup();
        let big = src.join("big.pdf");
        fs::File::create(&big)
            .unwrap()
            .set_len(MAX_FILE + 1)
            .unwrap();
        assert_eq!(
            preview(&params(&[&big])).unwrap()["rejected"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(preview(&json!({"sources":[]})).is_err());
        assert!(preview(&json!({"sources":[12]})).is_err());
        assert!(preview(&json!({"sources":vec!["a.txt";101]})).is_err());
        assert_eq!(
            preview(&json!({"sources":["a.txt"]})).unwrap()["rejected"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    #[test]
    fn exclusive_creation_and_target_identity_recheck() {
        let (_t, _, root) = setup();
        let dir = anchored::receipt(&root).unwrap();
        let mut first = anchored::create(&dir, "竞态.txt").unwrap();
        first.write_all(b"original").unwrap();
        assert!(anchored::create(&dir, "竞态.txt").is_err());
        verify_target(&dir, "竞态.txt", &first).unwrap();
        let target = root.join("00 收件/竞态.txt");
        fs::rename(&target, root.join("00 收件/移走.txt")).unwrap();
        fs::write(&target, b"replacement").unwrap();
        assert!(verify_target(&dir, "竞态.txt", &first).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"replacement");
        fs::rename(root.join("00 收件"), root.join("移动收件")).unwrap();
        fs::create_dir(root.join("00 收件")).unwrap();
        assert!(anchored::verify_dir(&dir).is_err());
        assert!(anchored::create(&dir, "其他.txt").is_err());
        assert!(!root.join("00 收件/其他.txt").exists());
    }
    #[test]
    fn concurrent_same_name_never_overwrites() {
        let (_t, _, root) = setup();
        let dir = std::sync::Arc::new(anchored::receipt(&root).unwrap());
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let handles: Vec<_> = [b"first".as_slice(), b"second".as_slice()]
            .into_iter()
            .map(|data| {
                let dir = dir.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    match anchored::create(&dir, "同时.txt") {
                        Ok(mut f) => {
                            f.write_all(data).unwrap();
                            true
                        }
                        Err(_) => false,
                    }
                })
            })
            .collect();
        assert_eq!(
            handles
                .into_iter()
                .map(|h| h.join().unwrap())
                .filter(|won| *won)
                .count(),
            1
        );
        let content = fs::read(root.join("00 收件/同时.txt")).unwrap();
        assert!(content == b"first" || content == b"second");
    }
    #[test]
    fn batch_size_boundary() {
        let mut total = 0;
        accept_size(&mut total, 300 * 1024 * 1024).unwrap();
        accept_size(&mut total, 212 * 1024 * 1024).unwrap();
        assert_eq!(total, MAX_TOTAL);
        assert!(accept_size(&mut total, 1).is_err());
        assert_eq!(total, MAX_TOTAL);
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    #[test]
    fn preview_and_import_without_replacing_existing_file() {
        let temp = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(temp.path()).unwrap();
        let root = base.join("案卷");
        fs::create_dir(&root).unwrap();
        let input = base.join("材料.txt");
        fs::write(&input, "虚构材料").unwrap();
        let mut p = json!({"sources":[input.to_str().unwrap()], "revision": 1});
        let previewed = preview(&p).unwrap();
        assert_eq!(previewed["rejected"], json!([]));
        p["expected"] = previewed["items"].clone();
        let meta = json!({"path":root.to_str().unwrap(),"writable":true,"revision":1});
        let first = import(&meta, &p).unwrap();
        assert_eq!(first["saved"][0]["created"], true);
        assert_eq!(import(&meta, &p).unwrap()["saved"][0]["created"], false);
        fs::write(&input, "不同材料").unwrap();
        assert!(import(&meta, &p).is_err());
        assert_eq!(
            fs::read_to_string(root.join("00 收件/材料.txt")).unwrap(),
            "虚构材料"
        );
    }
}
