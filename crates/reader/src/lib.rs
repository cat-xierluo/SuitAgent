mod cache;
mod docx;
pub mod library;
pub mod organize;
#[cfg(windows)]
mod windows_files {
    use std::{ffi::c_void, fs::File, os::windows::io::AsRawHandle};
    #[repr(C)]
    pub(super) struct FileTime {
        pub(super) low: u32,
        pub(super) high: u32,
    }
    #[repr(C)]
    pub(super) struct FileInfo {
        pub(super) attributes: u32,
        pub(super) created: FileTime,
        pub(super) accessed: FileTime,
        pub(super) written: FileTime,
        pub(super) volume: u32,
        pub(super) size_high: u32,
        pub(super) size_low: u32,
        pub(super) links: u32,
        pub(super) index_high: u32,
        pub(super) index_low: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(handle: *mut c_void, info: *mut FileInfo) -> i32;
    }
    pub(super) fn info(file: &File) -> Result<FileInfo, String> {
        let mut v = std::mem::MaybeUninit::uninit();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), v.as_mut_ptr()) } == 0 {
            return Err("无法核验文件身份".into());
        }
        Ok(unsafe { v.assume_init() })
    }
}

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Component, Path, PathBuf},
};
use walkdir::WalkDir;

const MAX_READ: u64 = 24 * 1024 * 1024;
const MAX_SEARCH: u64 = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 2000;

fn is_link_or_reparse(md: &fs::Metadata) -> bool {
    if md.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if md.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}
fn excluded_name(name: &std::ffi::OsStr) -> bool {
    let name = name.to_string_lossy();
    name.starts_with('.') || name == "案卷台账.json"
}
fn excluded_metadata(md: &fs::Metadata) -> bool {
    if is_link_or_reparse(md) {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if md.file_attributes() & 0x2 != 0 {
            return true;
        }
    }
    false
}
fn case_root(m: &Value) -> Result<PathBuf, String> {
    let p = m
        .get("path")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("案件目录未设置")?;
    let md = fs::symlink_metadata(p).map_err(|_| "案件目录不可访问")?;
    if is_link_or_reparse(&md) {
        return Err("案件目录不能是符号链接或重解析点".into());
    }
    let root = fs::canonicalize(p).map_err(|_| "案件目录不可访问")?;
    if !root.is_dir() {
        return Err("案件目录不是文件夹".into());
    }
    Ok(root)
}
fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    if rel.contains('\\') || rel.contains('\0') {
        return Err("文件路径不合法".into());
    }
    let mut out = root.to_path_buf();
    for c in Path::new(rel).components() {
        match c {
            Component::Normal(s) => {
                if excluded_name(s) {
                    return Err("不允许读取隐藏项目或案卷台账".into());
                }
                out.push(s);
                let md = fs::symlink_metadata(&out).map_err(|_| "文件不存在或无法读取")?;
                if excluded_metadata(&md) {
                    return Err("不允许读取隐藏项目、符号链接或重解析点".into());
                }
            }
            _ => return Err("文件路径不合法".into()),
        }
    }
    let canonical = fs::canonicalize(&out).map_err(|_| "文件不存在或无法读取")?;
    if !canonical.starts_with(root) {
        return Err("文件超出案件目录".into());
    }
    Ok(canonical)
}
fn path_string(root: &Path, p: &Path) -> Option<String> {
    let rel = p.strip_prefix(root).ok()?;
    let mut parts = Vec::new();
    for c in rel.components() {
        parts.push(c.as_os_str().to_str()?);
    }
    Some(parts.join("/"))
}
fn extension(p: &Path) -> String {
    p.extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_lowercase()
}
fn version(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}
#[cfg(unix)]
fn open_case_file(root: &Path, rel: &str) -> Result<fs::File, String> {
    use std::os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::OpenOptionsExt},
    };
    let mut current = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(root)
        .map_err(|_| "无法打开案件目录")?;
    let components: Vec<_> = Path::new(rel).components().collect();
    if components.is_empty() {
        return Err("所选项目不是文件".into());
    }
    for (i, component) in components.iter().enumerate() {
        let Component::Normal(name) = component else {
            return Err("文件路径不合法".into());
        };
        if excluded_name(name) {
            return Err("不允许读取隐藏项目或案卷台账".into());
        }
        let name = std::ffi::CString::new(name.as_bytes()).map_err(|_| "文件路径不合法")?;
        let flags = libc::O_RDONLY
            | libc::O_NOFOLLOW
            | libc::O_CLOEXEC
            | libc::O_NONBLOCK
            | if i + 1 < components.len() {
                libc::O_DIRECTORY
            } else {
                0
            };
        // Every component is opened relative to an already-open directory without following links.
        let fd = unsafe { libc::openat(current.as_raw_fd(), name.as_ptr(), flags) };
        if fd < 0 {
            return Err("文件不存在、无法读取或包含符号链接".into());
        }
        current = unsafe { fs::File::from_raw_fd(fd) };
    }
    Ok(current)
}
#[cfg(not(unix))]
fn open_case_file(root: &Path, rel: &str) -> Result<fs::File, String> {
    let path = resolve(root, rel)?;
    fs::File::open(path).map_err(|_| "无法打开文件".into())
}
fn read_limited(root: &Path, rel: &str, max: u64) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let file = open_case_file(root, rel)?;
    let metadata = file.metadata().map_err(|_| "无法读取文件")?;
    if !metadata.is_file() {
        return Err("所选项目不是文件".into());
    }
    if metadata.len() > max {
        return Err(format!("文件超过 {} MB，暂不支持读取", max / 1024 / 1024));
    }
    let mut bytes = Vec::new();
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取文件")?;
    if bytes.len() as u64 > max {
        return Err("文件过大，暂不支持读取".into());
    }
    Ok(bytes)
}
fn param<'a>(p: &'a Value, k: &str) -> Result<&'a str, String> {
    p.get(k)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("缺少参数 {k}"))
}
fn pagination(p: &Value) -> (usize, usize) {
    let offset = p
        .get("offset")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(100_000) as usize;
    let limit = p
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(100)
        .clamp(1, 200) as usize;
    (offset, limit)
}
fn snippet(text: &str, query: &str) -> Option<String> {
    // Unicode case folding can change byte offsets; search exact first, then lowercased chars.
    let chars: Vec<char> = text.chars().collect();
    let needle: Vec<char> = query.chars().flat_map(char::to_lowercase).collect();
    let mut lowered = String::new();
    let mut map = Vec::new();
    for (i, c) in chars.iter().enumerate() {
        for lc in c.to_lowercase() {
            lowered.push(lc);
            map.extend(std::iter::repeat_n(i, lc.len_utf8()));
        }
    }
    let pos = lowered.find(&needle.iter().collect::<String>())?;
    let at = *map.get(pos)?;
    Some(
        chars[at.saturating_sub(35)..(at + query.chars().count() + 65).min(chars.len())]
            .iter()
            .collect(),
    )
}
/// Search verifies current bytes and uses the app-data root only for a disposable extraction cache.
pub fn reference_version(m: &Value, path: &str) -> Result<String, String> {
    let dir = case_root(m)?;
    let bytes = read_limited(&dir, path, MAX_READ)?;
    Ok(version(&bytes))
}

pub fn verify_reference(m: &Value, path: &str, expected: &str) -> Result<(), String> {
    if reference_version(m, path)? != expected {
        return Err("原件已换版。保留意见，重新打开当前文件并核对后再提交。".into());
    }
    Ok(())
}

pub fn execute(data_root: &Path, matter: &Value, op: &str, p: &Value) -> Result<Value, String> {
    let id = param(p, "id")?;
    if matter.get("id").and_then(Value::as_str) != Some(id) {
        return Err("案件标识不匹配".into());
    }
    let root = case_root(matter)?;
    match op {
        "file.list" => {
            let dir = resolve(&root, p.get("path").and_then(Value::as_str).unwrap_or(""))?;
            if !dir.is_dir() {
                return Err("所选项目不是文件夹".into());
            }
            let mut entries = Vec::new();
            let mut skipped = 0;
            let mut visited = 0;
            let mut truncated = false;
            for item in fs::read_dir(dir).map_err(|_| "无法读取文件夹")? {
                visited += 1;
                if visited > 5000 {
                    truncated = true;
                    break;
                }
                let item = match item {
                    Ok(x) => x,
                    Err(_) => {
                        skipped += 1;
                        continue;
                    }
                };
                if excluded_name(&item.file_name()) {
                    continue;
                }
                let metadata = match fs::symlink_metadata(item.path()) {
                    Ok(x) => x,
                    Err(_) => {
                        skipped += 1;
                        continue;
                    }
                };
                if excluded_metadata(&metadata) {
                    skipped += 1;
                    continue;
                }
                let ty = match item.file_type() {
                    Ok(x) => x,
                    Err(_) => {
                        skipped += 1;
                        continue;
                    }
                };
                if ty.is_symlink() || !(ty.is_dir() || ty.is_file()) {
                    skipped += 1;
                    continue;
                }
                let path = match path_string(&root, &item.path()) {
                    Some(x) => x,
                    None => {
                        skipped += 1;
                        continue;
                    }
                };
                let name = item.file_name().to_string_lossy().into_owned();
                entries.push(json!({"path":path,"name":name,"isDir":ty.is_dir(),"extension":extension(&item.path()),"size":Some(metadata.len())}));
                if entries.len() >= MAX_ENTRIES {
                    truncated = true;
                    break;
                }
            }
            entries.sort_by(|a, b| {
                b["isDir"]
                    .as_bool()
                    .cmp(&a["isDir"].as_bool())
                    .then_with(|| a["name"].as_str().cmp(&b["name"].as_str()))
            });
            let total = entries.len();
            let (offset, limit) = pagination(p);
            Ok(
                json!({"entries":entries.into_iter().skip(offset).take(limit).collect::<Vec<_>>(),"total":total,"offset":offset,"limit":limit,"truncated":truncated,"skipped":skipped}),
            )
        }
        "file.read" => {
            let rel = param(p, "path")?;
            let path = resolve(&root, rel)?;
            let bytes = read_limited(&root, rel, MAX_READ)?;
            let ver = version(&bytes);
            let ext = extension(&path);
            let text = if matches!(ext.as_str(), "txt" | "md" | "markdown") {
                Some(
                    String::from_utf8(bytes.clone())
                        .map_err(|_| "文本不是 UTF-8 编码，暂无法预览")?,
                )
            } else if ext == "docx" {
                docx::extract(&bytes).ok().and_then(|mut parts| parts.pop())
            } else {
                None
            };
            let kind = match ext.as_str() {
                "pdf" => "pdf",
                "png" | "jpg" | "jpeg" | "gif" | "webp" => "image",
                "txt" | "md" | "markdown" => "text",
                "docx" => "docx",
                _ => "unsupported",
            };
            Ok(
                json!({"path":rel,"name":path.file_name().and_then(|s|s.to_str()).unwrap_or(""),"extension":ext,"size":bytes.len(),"version":ver,"kind":kind,"text":text,"base64":if matches!(kind,"pdf"|"image") { Some(STANDARD.encode(&bytes)) } else { None }}),
            )
        }
        "file.excerpt" => {
            let rel = param(p, "path")?;
            let path = resolve(&root, rel)?;
            let bytes = read_limited(&root, rel, MAX_READ)?;
            let ver = version(&bytes);
            if !p["version"].is_null() && p["version"].as_str() != Some(ver.as_str()) {
                return Err("材料已换版，重新核对原件后再提取。".into());
            }
            let page = if p["page"].is_null() {
                1
            } else {
                p["page"]
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                    .filter(|&n| n > 0)
                    .ok_or("页码必须是正整数")?
            };
            let (kind, mut parts) = match extension(&path).as_str() {
                "pdf" => (
                    "pdf",
                    std::panic::catch_unwind(|| {
                        pdf_extract::extract_text_from_mem_by_pages(&bytes)
                    })
                    .ok()
                    .and_then(Result::ok)
                    .ok_or("PDF 正文无法提取，请打开原件核对")?,
                ),
                "docx" => (
                    "docx",
                    docx::extract(&bytes).map_err(|_| "无法提取 Word 正文")?,
                ),
                "txt" | "md" | "markdown" => (
                    "text",
                    vec![String::from_utf8(bytes).map_err(|_| "仅支持 UTF-8 文本")?],
                ),
                _ => {
                    return Err("仅可提取 PDF 文字层、Word 正文或纯文本，请人工核对其他材料".into())
                }
            };
            let count = parts.len();
            if page > count || (kind != "pdf" && page != 1) {
                return Err(format!("页码超出范围。当前可读取 {count} 页或段组"));
            }
            let content = parts.swap_remove(page - 1);
            let body = content.trim();
            if body.is_empty() {
                return Err("该页没有可提取的文字，请核对原件。尚未进行 OCR。".into());
            }
            Ok(
                json!({"path":rel,"version":ver,"text":body,"page":(kind=="pdf").then_some(page),"pages":count,"kind":kind}),
            )
        }
        "file.search" => {
            let query = param(p, "query")?.trim();
            if query.is_empty() {
                return Err("请输入检索内容".into());
            }
            if query.chars().count() > 200 {
                return Err("检索内容过长".into());
            }
            let (offset, limit) = pagination(p);
            let cache = cache::Cache::open(data_root, &root, id);
            let mut hits = Vec::new();
            let mut scanned = 0;
            let mut visited = 0;
            let mut skipped = 0;
            let mut truncated = false;
            for entry in WalkDir::new(&root)
                .follow_links(false)
                .sort_by_file_name()
                .into_iter()
                .filter_entry(|e| {
                    if e.depth() == 0 {
                        return true;
                    }
                    if excluded_name(e.file_name()) {
                        return false;
                    }
                    match fs::symlink_metadata(e.path()) {
                        Ok(md) => !excluded_metadata(&md),
                        Err(_) => true,
                    }
                })
            {
                visited += 1;
                if visited > 5000 {
                    truncated = true;
                    break;
                }
                let e = match entry {
                    Ok(e) => e,
                    Err(_) => {
                        skipped += 1;
                        continue;
                    }
                };
                if e.depth() == 0 {
                    continue;
                }
                if e.file_type().is_symlink() {
                    skipped += 1;
                    continue;
                }
                if !e.file_type().is_file() {
                    continue;
                }
                if scanned >= MAX_ENTRIES {
                    truncated = true;
                    break;
                }
                scanned += 1;
                let rel = match path_string(&root, e.path()) {
                    Some(x) => x,
                    None => {
                        skipped += 1;
                        continue;
                    }
                };
                // Revalidate every component before reading, rather than trusting traversal.
                let path = match resolve(&root, &rel) {
                    Ok(x) => x,
                    Err(_) => {
                        skipped += 1;
                        continue;
                    }
                };
                let name_hit = snippet(&rel, query);
                let ext = extension(&path);
                let can_text = matches!(ext.as_str(), "pdf" | "txt" | "md" | "markdown" | "docx");
                if !can_text && name_hit.is_none() {
                    continue;
                }
                let bytes = match read_limited(&root, &rel, MAX_SEARCH) {
                    Ok(x) => x,
                    Err(_) => {
                        if let Some(s) = name_hit {
                            hits.push(json!({"path":rel,"page":null,"quote":s,"version":null,"matchType":"name"}));
                        }
                        skipped += 1;
                        continue;
                    }
                };
                let ver = version(&bytes);
                if let Some(s) = name_hit {
                    hits.push(
                        json!({"path":rel,"page":null,"quote":s,"version":ver,"matchType":"name"}),
                    );
                }
                let format_key = if ext == "docx" { "docx-body-v2" } else { &ext };
                let pages = if !can_text {
                    Vec::new()
                } else if let Some(pages) =
                    cache.as_ref().and_then(|cache| cache.get(&ver, format_key))
                {
                    pages
                } else {
                    let extracted = if ext == "pdf" {
                        std::panic::catch_unwind(|| {
                            pdf_extract::extract_text_from_mem_by_pages(&bytes)
                        })
                        .ok()
                        .and_then(Result::ok)
                        .filter(|x| !x.iter().all(|s| s.trim().is_empty()))
                    } else if ext == "docx" {
                        docx::extract(&bytes).ok()
                    } else {
                        String::from_utf8(bytes).ok().map(|s| vec![s])
                    };
                    match extracted {
                        Some(pages) => {
                            if let Some(cache) = &cache {
                                cache.put(&ver, format_key, &pages);
                            }
                            pages
                        }
                        None => {
                            skipped += 1;
                            Vec::new()
                        }
                    }
                };
                for (i, page) in pages.iter().enumerate() {
                    if hits.len() >= 5000 {
                        truncated = true;
                        break;
                    }
                    if let Some(s) = snippet(page, query) {
                        hits.push(json!({"path":rel,"page":if ext == "pdf" { Some(i+1) } else { None },"quote":s,"version":ver,"matchType":"text"}));
                    }
                }
                if hits.len() >= 5000 {
                    truncated = true;
                    break;
                }
            }
            let total = hits.len();
            Ok(
                json!({"hits":hits.into_iter().skip(offset).take(limit).collect::<Vec<_>>(),"total":total,"offset":offset,"limit":limit,"scanned":scanned,"skipped":skipped,"truncated":truncated}),
            )
        }
        _ => Err("不支持的文件操作".into()),
    }
}
