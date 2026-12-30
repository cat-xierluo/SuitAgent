//! Fixed, user-trusted external CLI launchers. These are not an OS sandbox.
//! Sources: https://developers.openai.com/codex/noninteractive and
//! https://code.claude.com/docs/en/cli-reference. CLI versions can differ;
//! unsupported flags fail without retries. SuitAgent must require both explicit
//! path enablement and per-send confirmation before calling `run`.

mod result;
pub(super) mod update;
pub(super) mod version;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

const TOOLS: &[(&str, &str)] = &[
    ("codex", "Codex CLI"),
    ("claude", "Claude Code"),
    ("pi", "Pi"),
    ("gemini", "Gemini CLI"),
    ("opencode", "OpenCode"),
    ("dsh", "DSH"),
    ("orca", "Orca"),
    ("magpie", "Magpie"),
];
const DISABLED: &str = "仅发现：尚无固定启动器";
const CODEX_DETAIL: &str = "外部程序有独立权限，可能联网。仅启用可信路径并逐次确认。Codex 忽略用户配置，不继承自定义 CODEX_HOME 或环境凭据，使用默认位置的认证，模型和服务来源可能不同于平时。脚本依赖的解释器及其他外部依赖不在程序指纹内，PATH 受限，可能无法启动。旧版本不支持参数时直接失败。";
const CLAUDE_DETAIL: &str = "外部程序有独立权限，可能联网。仅启用可信路径并逐次确认。Claude 使用其默认登录来源，不继承环境凭据。用户、项目和本地设置及自定义扩展受到限制，但组织的受管策略及受管插件钩子仍可能生效。脚本依赖的解释器及其他外部依赖不在程序指纹内，PATH 受限，可能无法启动。旧版本不支持参数时直接失败。";
const MAX_BINARY_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Debug)]
struct Candidate {
    id: &'static str,
    label: &'static str,
    path: PathBuf,
    runnable_file: bool,
    detail: &'static str,
}

fn safe_directory(path: &Path, home: Option<&Path>, cwd: Option<&Path>) -> bool {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return false;
    }
    let canonical = match fs::canonicalize(path) {
        Ok(p) => p,
        Err(_) => return false,
    };
    if cwd.is_some_and(|c| c.parent().is_some() && Some(c) != home && canonical.starts_with(c)) {
        return false;
    }
    // Do not probe arbitrary locations inside the home directory, which may
    // include case files or personal application configuration.
    if let Some(h) = home {
        if canonical.starts_with(h)
            && ![h.join(".local/bin"), h.join(".opencode/bin")]
                .iter()
                .filter_map(|p| fs::canonicalize(p).ok())
                .any(|p| canonical == p)
        {
            return false;
        }
    }
    let metadata = match fs::metadata(&canonical) {
        Ok(m) if m.is_dir() => m,
        _ => return false,
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o022 != 0 {
            return false;
        }
    }
    let _ = metadata;
    true
}

fn search_dirs() -> Vec<PathBuf> {
    let home = dirs::home_dir().and_then(|p| fs::canonicalize(p).ok());
    let cwd = std::env::current_dir()
        .ok()
        .and_then(|p| fs::canonicalize(p).ok());
    let mut dirs = Vec::new();
    if let Some(h) = &home {
        dirs.extend([h.join(".local/bin"), h.join(".opencode/bin")]);
    }
    #[cfg(unix)]
    dirs.extend(
        ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
            .iter()
            .map(PathBuf::from),
    );
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    let mut seen = HashSet::new();
    dirs.into_iter()
        .filter(|p| safe_directory(p, home.as_deref(), cwd.as_deref()))
        .filter(|p| fs::canonicalize(p).ok().is_some_and(|p| seen.insert(p)))
        .collect()
}

fn filenames(id: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        vec![
            format!("{id}.exe"),
            format!("{id}.com"),
            format!("{id}.cmd"),
            format!("{id}.bat"),
        ]
    }
    #[cfg(not(windows))]
    {
        vec![id.to_owned()]
    }
}

fn candidate(id: &'static str, label: &'static str, path: PathBuf) -> Option<Candidate> {
    let metadata = fs::metadata(&path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    #[cfg(unix)]
    let executable = {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    };
    #[cfg(windows)]
    let executable = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("exe") || e.eq_ignore_ascii_case("com"));
    #[cfg(not(any(unix, windows)))]
    let executable = false;
    let detail = if executable && id == "codex" {
        CODEX_DETAIL
    } else if executable && id == "claude" {
        CLAUDE_DETAIL
    } else if executable {
        DISABLED
    } else {
        "仅发现：不是可直接执行的文件或缺少执行权限。Windows 的 .cmd/.bat 不支持执行"
    };
    Some(Candidate {
        id,
        label,
        path: fs::canonicalize(&path).ok()?,
        runnable_file: executable,
        detail,
    })
}

fn find_candidates(dirs: &[PathBuf]) -> Vec<Candidate> {
    TOOLS
        .iter()
        .filter_map(|&(id, label)| {
            let mut first = None;
            for dir in dirs {
                for name in filenames(id) {
                    if let Some(found) = candidate(id, label, dir.join(name)) {
                        if found.runnable_file {
                            return Some(found);
                        }
                        if first.is_none() {
                            first = Some(found);
                        }
                    }
                }
            }
            first
        })
        .collect()
}

// These locations are searched only for display. They are never added to the
// executable search path or PATH, and discovery does not grant enablement.
#[cfg(windows)]
fn discovery_only_dirs(home: Option<&Path>, cwd: Option<&Path>) -> Vec<PathBuf> {
    let Some(home) = home else { return Vec::new() };
    [
        home.join("AppData/Roaming/npm"),
        home.join("AppData/Local/Programs/Claude"),
    ]
    .into_iter()
    .filter_map(|p| fs::canonicalize(p).ok())
    .filter(|p| p.starts_with(home) && p.is_dir())
    .filter(|p| {
        !cwd.is_some_and(|c| c.parent().is_some() && Some(c) != Some(home) && p.starts_with(c))
    })
    .collect()
}

fn discover_candidates(trusted: &[PathBuf], display_only: &[PathBuf]) -> Vec<Candidate> {
    let mut result = find_candidates(trusted);
    for mut c in find_candidates(display_only) {
        if result.iter().any(|old| old.id == c.id) {
            continue;
        }
        c.runnable_file = false;
        c.detail =
            "仅发现：此目录未获准启动。Windows 的 .cmd/.bat 不支持执行。请安装到受支持的可信目录。";
        result.push(c);
    }
    result
}

pub(super) fn discover() -> Vec<Value> {
    #[cfg(windows)]
    let display_only = discovery_only_dirs(
        dirs::home_dir()
            .and_then(|p| fs::canonicalize(p).ok())
            .as_deref(),
        std::env::current_dir()
            .ok()
            .and_then(|p| fs::canonicalize(p).ok())
            .as_deref(),
    );
    #[cfg(not(windows))]
    let display_only = Vec::new();
    discover_candidates(&search_dirs(), &display_only)
        .into_iter()
        .map(|c| {
            json!({
                "id": c.id, "label": c.label, "path": c.path.to_string_lossy(),
                "canRun": c.runnable_file && matches!(c.id, "codex" | "claude"), "detail": c.detail,
            })
        })
        .collect()
}

// Include both the resolved path and bytes, so a replacement or redirect
// requires a fresh confirmation. Hashing does not execute the candidate.
fn fingerprint(path: &Path) -> Result<(PathBuf, String), String> {
    fingerprint_checked(path, None)
}

fn fingerprint_checked(path: &Path, expected: Option<&Path>) -> Result<(PathBuf, String), String> {
    let real = fs::canonicalize(path).map_err(|_| "无法解析工具路径".to_owned())?;
    if expected.is_some_and(|p| p != real) {
        return Err("工具路径已变化".into());
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    if expected.is_some() {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(&real)
        .map_err(|_| "无法读取工具文件".to_owned())?;
    let meta = file.metadata().map_err(|_| "无法检查工具文件".to_owned())?;
    if !meta.is_file() || meta.len() > MAX_BINARY_BYTES {
        return Err("工具文件无效或超过大小上限".into());
    }
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 32768];
    let mut total = 0u64;
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| "无法读取工具文件".to_owned())?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > MAX_BINARY_BYTES {
            return Err("工具文件超过大小上限".into());
        }
        digest.update(&buffer[..n]);
    }
    if total != meta.len() {
        return Err("读取期间工具文件发生变化".into());
    }
    let after = fs::metadata(&real).map_err(|_| "工具文件已变化".to_owned())?;
    if after.len() != meta.len()
        || after.modified().ok() != meta.modified().ok()
        || fs::canonicalize(path).ok().as_deref() != Some(real.as_path())
    {
        return Err("读取期间工具文件发生变化".into());
    }
    let content = digest.finalize();
    let mut bound = Sha256::new();
    // Debug formatting preserves the platform path representation without
    // collapsing invalid Unicode bytes into the same lossy string.
    bound.update(format!("{real:?}").as_bytes());
    bound.update([0]);
    bound.update(content);
    Ok((real, format!("sha256:{:x}", bound.finalize())))
}

pub(super) fn pin(id: &str) -> Result<Value, String> {
    let c = find_candidates(&search_dirs())
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| "未发现该工具".to_owned())?;
    if !c.runnable_file {
        return Err("工具文件不可直接执行".into());
    }
    let (path, fingerprint) = fingerprint(&c.path)?;
    Ok(
        json!({"id": c.id, "label": c.label, "path": path.to_string_lossy(), "fingerprint": fingerprint, "detail": c.detail}),
    )
}

// Compare the newly discovered canonical path before opening its contents.
// A mismatch or changing path never causes the alternative to be fingerprinted.
pub(super) fn pin_expected(id: &str, expected: &str) -> Result<Option<String>, String> {
    let c = find_candidates(&search_dirs())
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| "未发现该工具".to_owned())?;
    if !c.runnable_file {
        return Err("工具文件不可直接执行".into());
    }
    let wanted = Path::new(expected);
    if c.path != wanted {
        return Ok(None);
    }
    let (_, digest) = fingerprint_checked(&c.path, Some(wanted))?;
    Ok(Some(digest))
}

/// These are instruction delimiters in one user message, not privileged
/// system-role instructions; this exact string is written to child stdin.
pub(super) fn describe(_id: &str, system: &str, prompt: &str) -> String {
    format!("[system]\n{system}\n[/system]\n[user]\n{prompt}\n[/user]\n")
}

const MAX_INPUT: usize = 1024 * 1024;
const MAX_OUTPUT: usize = 2 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(120);

fn arguments(id: &str, model: Option<&str>) -> Result<Vec<String>, String> {
    let mut args: Vec<String> = match id {
        "codex" => [
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--ignore-user-config",
            "--ignore-rules",
            "--web-search",
            "disabled",
            "--disable",
            "shell_tool",
            "--disable",
            "unified_exec",
            "--disable",
            "hooks",
            "--no-subagents",
            "--no-read-memories",
            "-c",
            "approval_policy=\"never\"",
        ]
        .iter()
        .map(|v| (*v).into())
        .collect(),
        "claude" => [
            "-p",
            "--tools",
            "",
            "--strict-mcp-config",
            "--mcp-config",
            "{\"mcpServers\":{}}",
            "--disallowedTools",
            "mcp__*",
            "--disable-slash-commands",
            "--setting-sources",
            "",
            "--no-session-persistence",
            "--output-format",
            "text",
            "--safe-mode",
            "--restricted",
            "--permission-prompts",
            "none",
            "--no-chrome",
        ]
        .iter()
        .map(|v| (*v).into())
        .collect(),
        _ => return Err("此工具尚无固定启动器".into()),
    };
    if let Some(model) = model {
        if model.is_empty()
            || model.len() > 128
            || !model
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._:/-".contains(&c))
            || model.starts_with('-')
        {
            return Err("模型标识无效".into());
        }
        args.push("--model".into());
        args.push(model.into());
    }
    if id == "codex" {
        args.push("-".into());
    }
    Ok(args)
}

fn minimal_env(cmd: &mut Command) {
    cmd.env_clear();
    // Explicit allowlist: no inherited tokens, API keys, proxy, dynamic-loader,
    // runtime injection, or application-specific variables.
    for name in [
        "HOME",
        "USERPROFILE",
        "SYSTEMROOT",
        "WINDIR",
        "APPDATA",
        "LOCALAPPDATA",
        "TMP",
        "TEMP",
        "TMPDIR",
        "LANG",
        "LC_ALL",
    ] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    if let Ok(path) = std::env::join_paths(search_dirs()) {
        cmd.env("PATH", path);
    }
}

#[cfg(windows)]
mod windows_job {
    use std::mem::{offset_of, size_of, zeroed};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command};
    use std::ptr::null;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessIdOfThread, OpenThread, ResumeThread, CREATE_SUSPENDED,
        THREAD_QUERY_LIMITED_INFORMATION, THREAD_SUSPEND_RESUME,
    };

    pub(super) struct Job(OwnedHandle);

    impl Job {
        pub(super) fn new() -> Result<Self, String> {
            // A null SECURITY_ATTRIBUTES creates a non-inheritable job handle.
            let raw = unsafe { CreateJobObjectW(null(), null()) };
            if raw.is_null() {
                return Err("无法创建进程隔离任务".into());
            }
            let job = Self(unsafe { OwnedHandle::from_raw_handle(raw.cast()) });
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = unsafe {
                SetInformationJobObject(
                    job.0.as_raw_handle().cast(),
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if ok == 0 {
                return Err("无法设置进程隔离任务".into());
            }
            Ok(job)
        }

        pub(super) fn prepare(&self, command: &mut Command) {
            // std::process does not expose the primary thread handle. Start
            // suspended so no user code runs before job assignment.
            command.creation_flags(CREATE_SUSPENDED);
        }

        pub(super) fn attach_and_resume(&self, child: &Child) -> Result<(), String> {
            let ok = unsafe {
                AssignProcessToJobObject(
                    self.0.as_raw_handle().cast(),
                    child.as_raw_handle().cast(),
                )
            };
            if ok == 0 {
                // Parent jobs can prohibit nested jobs. Never fall back to an
                // uncontained launch or try to break away from their limits.
                return Err("无法加入进程隔离任务，可能受到父进程限制".into());
            }
            let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
            if snapshot == INVALID_HANDLE_VALUE {
                return Err("无法检查外部程序线程".into());
            }
            let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot.cast()) };
            let mut entry: THREADENTRY32 = unsafe { zeroed() };
            entry.dwSize = size_of::<THREADENTRY32>() as u32;
            let mut ok = unsafe { Thread32First(snapshot.as_raw_handle().cast(), &mut entry) };
            let mut thread_id = None;
            while ok != 0 {
                if (entry.dwSize as usize)
                    < offset_of!(THREADENTRY32, th32OwnerProcessID) + size_of::<u32>()
                {
                    return Err("外部程序线程信息不完整".into());
                }
                if entry.th32OwnerProcessID == child.id()
                    && thread_id.replace(entry.th32ThreadID).is_some()
                {
                    return Err("外部程序线程状态异常".into());
                }
                entry.dwSize = size_of::<THREADENTRY32>() as u32;
                ok = unsafe { Thread32Next(snapshot.as_raw_handle().cast(), &mut entry) };
            }
            if unsafe { GetLastError() } != ERROR_NO_MORE_FILES {
                return Err("无法完整检查外部程序线程".into());
            }
            let thread_id = thread_id.ok_or("未找到外部程序线程")?;
            let raw = unsafe {
                OpenThread(
                    THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION,
                    0,
                    thread_id,
                )
            };
            if raw.is_null() {
                return Err("无法打开外部程序线程".into());
            }
            let thread = unsafe { OwnedHandle::from_raw_handle(raw.cast()) };
            if unsafe { GetProcessIdOfThread(thread.as_raw_handle().cast()) } != child.id() {
                return Err("外部程序线程已变化".into());
            }
            if unsafe { ResumeThread(thread.as_raw_handle().cast()) } != 1 {
                return Err("无法安全启动外部程序线程".into());
            }
            Ok(())
        }

        pub(super) fn terminate(&self) {
            // Closing the last job handle is an additional kill-on-close fallback.
            let _ = unsafe { TerminateJobObject(self.0.as_raw_handle().cast(), 1) };
        }

        pub(super) fn is_empty(&self) -> Result<bool, ()> {
            let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { zeroed() };
            let ok = unsafe {
                QueryInformationJobObject(
                    self.0.as_raw_handle().cast(),
                    JobObjectBasicAccountingInformation,
                    (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                    size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                    std::ptr::null_mut(),
                )
            };
            if ok == 0 {
                Err(())
            } else {
                Ok(accounting.ActiveProcesses == 0)
            }
        }
    }
}

struct ProcessTree {
    #[cfg(windows)]
    job: windows_job::Job,
}

impl ProcessTree {
    fn new() -> Result<Self, String> {
        Ok(Self {
            #[cfg(windows)]
            job: windows_job::Job::new()?,
        })
    }
    fn prepare(&self, command: &mut Command) {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        self.job.prepare(command);
        #[cfg(not(any(unix, windows)))]
        let _ = command;
    }
    fn attach(&self, child: &std::process::Child) -> Result<(), String> {
        #[cfg(windows)]
        self.job.attach_and_resume(child)?;
        #[cfg(not(windows))]
        let _ = child;
        Ok(())
    }
    fn stop(&self, child: &mut std::process::Child) -> bool {
        #[cfg(windows)]
        self.job.terminate();
        #[cfg(unix)]
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
        let _ = child.kill();
        // Termination is asynchronous. Do not wait indefinitely if the OS
        // refuses it. On Windows check the entire job, not just its parent.
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let child_done = matches!(child.try_wait(), Ok(Some(_)));
            #[cfg(windows)]
            let tree_done = self.job.is_empty().unwrap_or(false);
            #[cfg(not(windows))]
            let tree_done = true;
            if child_done && tree_done {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    fn fail(&self, child: &mut std::process::Child, message: &str) -> String {
        if self.stop(child) {
            message.to_owned()
        } else {
            format!("{message}。无法确认进程树已结束，请检查系统进程。")
        }
    }
}

fn launch(
    path: &Path,
    args: &[String],
    input: String,
    timeout: Duration,
) -> Result<String, String> {
    launch_limited(path, args, input, timeout, MAX_OUTPUT)
}

fn launch_limited(
    path: &Path,
    args: &[String],
    input: String,
    timeout: Duration,
    max_output: usize,
) -> Result<String, String> {
    if input.len() > MAX_INPUT {
        return Err("发送内容超过大小上限".into());
    }
    let temp = tempfile::tempdir().map_err(|_| "无法创建临时工作目录".to_owned())?;
    let mut command = Command::new(path);
    command
        .args(args)
        .current_dir(temp.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    minimal_env(&mut command);
    let tree = ProcessTree::new()?;
    tree.prepare(&mut command);
    let mut child = command.spawn().map_err(|_| "无法启动外部程序".to_owned())?;
    if let Err(error) = tree.attach(&child) {
        return Err(tree.fail(&mut child, &error));
    }
    let Some(mut stdin) = child.stdin.take() else {
        return Err(tree.fail(&mut child, "无法打开输入管道"));
    };
    let Some(mut stdout) = child.stdout.take() else {
        return Err(tree.fail(&mut child, "无法打开输出管道"));
    };
    let (tx, rx) = mpsc::channel();
    let input_tx = tx.clone();
    thread::spawn(move || {
        let result = stdin.write_all(input.as_bytes()).map_err(|_| ());
        drop(stdin);
        let _ = input_tx.send((true, result.map(|_| Vec::new())));
    });
    thread::spawn(move || {
        let mut output = Vec::new();
        let result = stdout
            .by_ref()
            .take((max_output + 1) as u64)
            .read_to_end(&mut output)
            .map(|_| output)
            .map_err(|_| ());
        let _ = tx.send((false, result));
    });
    let deadline = Instant::now() + timeout;
    let mut input_done = false;
    let mut output = None;
    let mut status = None;
    loop {
        while let Ok((is_input, result)) = rx.try_recv() {
            match result {
                Err(_) => {
                    return Err(tree.fail(&mut child, "外部程序输入或输出失败"));
                }
                Ok(_bytes) if is_input => input_done = true,
                Ok(bytes) => {
                    if bytes.len() > max_output {
                        return Err(tree.fail(&mut child, "外部程序输出超过大小上限"));
                    }
                    output = Some(bytes);
                }
            }
        }
        if status.is_none() {
            match child.try_wait() {
                Ok(value) => status = value,
                Err(_) => {
                    return Err(tree.fail(&mut child, "无法检查外部程序状态"));
                }
            }
        }
        if let Some(exit) = status {
            if !exit.success() {
                return Err(tree.fail(&mut child, "外部程序执行失败，请检查版本、登录状态和配置"));
            }
            if input_done && output.is_some() {
                return String::from_utf8(output.take().unwrap())
                    .map_err(|_| "外部程序输出不是有效 UTF-8".into());
            }
        }
        if Instant::now() >= deadline {
            return Err(tree.fail(&mut child, "外部程序运行超时"));
        }
        thread::sleep(Duration::from_millis(10));
    }
}

/// An explicitly selected output protocol. No generic CLI flags are accepted.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum OutputProtocol {
    Text,
    CodexJsonl,
    ClaudeJson,
}

impl OutputProtocol {
    /// Adapter support, not a claim about the installed executable's version,
    /// login state or real execution. No program is started to advertise it.
    pub(super) fn supported(harness: Option<&str>) -> Option<Self> {
        match harness {
            Some("codex") => Some(Self::CodexJsonl),
            Some("claude") => Some(Self::ClaudeJson),
            _ => None,
        }
    }

    pub(super) fn requested(p: &Value, harness: Option<&str>) -> Result<Self, String> {
        if let Some(value) = p.get("outputProtocol") {
            if let Some(mode) = Self::supported(harness) {
                if value.as_str() == mode.explicit() {
                    return Ok(mode);
                }
            }
            return Err(
                "输出协议须匹配已启用的本机助理：Codex 为 codex-jsonl，Claude 为 claude-json。"
                    .into(),
            );
        }
        Ok(Self::Text)
    }

    pub(super) fn explicit(self) -> Option<&'static str> {
        match self {
            Self::Text => None,
            Self::CodexJsonl => Some("codex-jsonl"),
            Self::ClaudeJson => Some("claude-json"),
        }
    }
}

pub(super) enum RunFailure {
    Identity(String),
    Execution(String),
}

pub(super) fn run(
    id: &str,
    expected: &str,
    system: &str,
    prompt: &str,
    model: Option<&str>,
    output: OutputProtocol,
) -> Result<String, String> {
    run_classified(id, expected, system, prompt, model, output).map_err(|e| match e {
        RunFailure::Identity(message) | RunFailure::Execution(message) => message,
    })
}

fn output_arguments(
    id: &str,
    model: Option<&str>,
    output: OutputProtocol,
) -> Result<Vec<String>, String> {
    let mut args = arguments(id, model)?;
    match output {
        OutputProtocol::Text => {}
        OutputProtocol::CodexJsonl if id == "codex" => {
            // Preserve all existing execution and isolation flags.
            args.insert(1, "--json".into());
        }
        OutputProtocol::ClaudeJson if id == "claude" => {
            // The fixed Claude launcher already selects text output. Only
            // replace that format, never introduce user-supplied extra flags.
            let i = args
                .windows(2)
                .position(|pair| pair == ["--output-format", "text"])
                .ok_or_else(|| "外部程序输出参数不匹配。".to_owned())?;
            args[i + 1] = "json".into();
        }
        _ => return Err("此程序不支持所选输出协议。".into()),
    }
    Ok(args)
}

pub(super) fn run_classified(
    id: &str,
    expected: &str,
    system: &str,
    prompt: &str,
    model: Option<&str>,
    output: OutputProtocol,
) -> Result<String, RunFailure> {
    let args = output_arguments(id, model, output).map_err(RunFailure::Execution)?;
    let c = find_candidates(&search_dirs())
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| RunFailure::Identity("未发现该工具".to_owned()))?;
    let stdout =
        run_candidate_classified(&c, expected, args, describe(id, system, prompt), TIMEOUT)?;
    let reply = match output {
        OutputProtocol::Text => return Ok(stdout),
        OutputProtocol::CodexJsonl => result::codex_jsonl(&stdout),
        OutputProtocol::ClaudeJson => result::claude_json(&stdout),
    }
    .map_err(RunFailure::Execution)?;
    // A different discovered path or changed file cannot satisfy the
    // selected identity after the structured run. Do not retry it.
    let digest = pin_expected(id, &c.path.to_string_lossy()).map_err(RunFailure::Identity)?;
    if digest.as_deref() != Some(expected) {
        return Err(RunFailure::Identity(
            "工具路径或内容已变化，请重新启用并确认".into(),
        ));
    }
    Ok(reply)
}

fn run_candidate_classified(
    c: &Candidate,
    expected: &str,
    args: Vec<String>,
    input: String,
    timeout: Duration,
) -> Result<String, RunFailure> {
    let real = validated_candidate(c, expected).map_err(RunFailure::Identity)?;
    launch(&real, &args, input, timeout).map_err(RunFailure::Execution)
}

fn validated_candidate(c: &Candidate, expected: &str) -> Result<PathBuf, String> {
    if !c.runnable_file {
        return Err("工具文件不可直接执行".into());
    }
    let (real, actual) = fingerprint(&c.path)?;
    if actual != expected {
        return Err("工具路径或内容已变化，请重新启用并确认".into());
    }
    Ok(real)
}

#[cfg(test)]
fn run_candidate(
    c: &Candidate,
    expected: &str,
    args: Vec<String>,
    input: String,
    timeout: Duration,
) -> Result<String, String> {
    let real = validated_candidate(c, expected)?;
    launch(&real, &args, input, timeout)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::{self, Write};
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn discovered_once_by_identifier() -> io::Result<()> {
        let d = tempfile::tempdir()?;
        for name in ["codex", "claude"] {
            let path = d.path().join(&filenames(name)[0]);
            File::create(&path)?.write_all(b"not a real executable")?;
            #[cfg(unix)]
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        }
        let all = find_candidates(&[d.path().to_owned(), d.path().to_owned()]);
        assert_eq!(all.iter().filter(|c| c.id == "codex").count(), 1);
        assert_eq!(all.len(), 2);
        assert!(arguments("unknown", None).is_err());
        Ok(())
    }

    #[test]
    fn display_only_candidates_do_not_become_runnable() -> io::Result<()> {
        let d = tempfile::tempdir()?;
        let trusted = d.path().join("trusted");
        let display = d.path().join("display");
        fs::create_dir(&trusted)?;
        fs::create_dir(&display)?;
        for dir in [&trusted, &display] {
            let path = dir.join(&filenames("codex")[0]);
            fs::write(&path, b"test")?;
            #[cfg(unix)]
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        }
        let only = discover_candidates(&[], std::slice::from_ref(&display));
        assert_eq!(only.len(), 1);
        assert!(!only[0].runnable_file);
        assert!(only[0].detail.contains("仅发现"));
        let both = discover_candidates(std::slice::from_ref(&trusted), &[display]);
        assert_eq!(both.len(), 1);
        assert!(both[0].runnable_file);
        assert_eq!(
            both[0].path,
            fs::canonicalize(trusted.join(&filenames("codex")[0]))?
        );
        assert!(both[0].detail.contains("CODEX_HOME"));
        assert!(CLAUDE_DETAIL.contains("受管插件钩子"));
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn windows_batch_is_discovered_but_never_runnable() -> io::Result<()> {
        let d = tempfile::tempdir()?;
        let path = d.path().join("codex.cmd");
        fs::write(&path, b"test")?;
        let found = find_candidates(&[d.path().to_owned()]);
        assert_eq!(found.len(), 1);
        assert!(!found[0].runnable_file);
        assert!(
            run_candidate(&found[0], "", vec![], String::new(), Duration::from_secs(1)).is_err()
        );
        Ok(())
    }

    #[test]
    fn checked_fingerprint_refuses_different_canonical_target_before_read() -> io::Result<()> {
        let d = tempfile::tempdir()?;
        let original = d.path().join("original");
        let other = d.path().join("other");
        fs::write(&original, b"fictional original")?;
        fs::write(&other, b"fictional alternate")?;
        let original = fs::canonicalize(original)?;
        let other = fs::canonicalize(other)?;
        assert!(fingerprint_checked(&original, Some(&original)).is_ok());
        assert_eq!(
            fingerprint_checked(&other, Some(&original)).unwrap_err(),
            "工具路径已变化"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let link = d.path().join("link");
            symlink(&other, &link)?;
            assert_eq!(
                fingerprint_checked(&link, Some(&original)).unwrap_err(),
                "工具路径已变化"
            );
        }
        Ok(())
    }

    #[test]
    fn pin_hash_changes_with_content_and_path() -> io::Result<()> {
        let d = tempfile::tempdir()?;
        let a = d.path().join("a");
        let b = d.path().join("b");
        fs::write(&a, b"first")?;
        fs::write(&b, b"first")?;
        let (_, first) = fingerprint(&a).unwrap();
        assert_ne!(first, fingerprint(&b).unwrap().1);
        fs::write(&a, b"other")?;
        assert_ne!(first, fingerprint(&a).unwrap().1);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn symlink_retarget_changes_pin() -> io::Result<()> {
        use std::os::unix::fs::symlink;
        let d = tempfile::tempdir()?;
        let first = d.path().join("first");
        let second = d.path().join("second");
        let link = d.path().join("codex");
        fs::write(&first, b"same")?;
        fs::write(&second, b"same")?;
        symlink(&first, &link)?;
        let old = fingerprint(&link).unwrap().1;
        fs::remove_file(&link)?;
        symlink(&second, &link)?;
        assert_ne!(old, fingerprint(&link).unwrap().1);
        Ok(())
    }

    #[test]
    fn refuses_relative_paths_and_cwd() {
        assert!(!safe_directory(Path::new("relative"), None, None));
        let cwd = fs::canonicalize(std::env::current_dir().unwrap()).unwrap();
        assert!(!safe_directory(&cwd, None, Some(&cwd)));
    }

    #[test]
    fn preview_is_deterministic() {
        assert_eq!(
            describe("codex", "S", "P"),
            "[system]\nS\n[/system]\n[user]\nP\n[/user]\n"
        );
    }
    fn fake() -> PathBuf {
        static DIR: std::sync::OnceLock<tempfile::TempDir> = std::sync::OnceLock::new();
        let dir = DIR.get_or_init(|| {
            let dir = tempfile::tempdir().unwrap();
            let source = dir.path().join("fake.rs");
            let bin = dir
                .path()
                .join(if cfg!(windows) { "fake.exe" } else { "fake" });
            fs::write(
                &source,
                r#"
use std::io::{self, Read, Write};
fn main() {
    let args: Vec<_> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--descendant") {
        std::thread::sleep(std::time::Duration::from_secs(2));
        std::fs::write(&args[2], b"descendant survived").unwrap();
        return;
    }
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    if let Some(marker) = input.strip_prefix("TREE:") {
        std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--descendant").arg(marker)
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null()).spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_secs(5));
        return;
    }
    if let Some(marker) = input.strip_prefix("TREE_DONE:") {
        std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--descendant").arg(marker)
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null()).spawn().unwrap();
        println!("done");
        return;
    }
    if input == "SLEEP" { std::thread::sleep(std::time::Duration::from_secs(5)); return; }
    if input == "FAIL" { eprintln!("private diagnostic"); std::process::exit(1); }
    if input == "SPAM" { let _ = io::stdout().write_all(&vec![b'x'; 2 * 1024 * 1024 + 1]); return; }
    for arg in std::env::args().skip(1) { println!("ARG:{arg}"); }
    for (k, _) in std::env::vars() { println!("ENV:{k}"); }
    println!("INPUT:{input}");
}
"#,
            )
            .unwrap();
            let status = Command::new("rustc")
                .arg("--edition=2021")
                .arg(&source)
                .arg("-o")
                .arg(&bin)
                .status()
                .unwrap();
            assert!(status.success());
            dir
        });
        dir.path()
            .join(if cfg!(windows) { "fake.exe" } else { "fake" })
    }

    #[test]
    fn fixed_args_stdin_environment_and_failure() {
        let args = arguments("codex", Some("model-1")).unwrap();
        assert!(args.windows(2).any(|v| v == ["--web-search", "disabled"]));
        assert!(args.windows(2).any(|v| v == ["--disable", "shell_tool"]));
        assert_eq!(args.last().unwrap(), "-");
        let claude = arguments("claude", None).unwrap();
        assert!(claude.windows(2).any(|v| v == ["--tools", ""]));
        assert!(claude.contains(&"--safe-mode".to_owned()));
        assert!(claude
            .windows(2)
            .any(|v| v == ["--disallowedTools", "mcp__*"]));
        assert!(arguments("codex", Some("--bad")).is_err());
        let mut command = Command::new("unused-test-executable");
        command
            .env("CODEX_HOME", "example")
            .env("API_KEY", "example");
        minimal_env(&mut command);
        assert!(!command
            .get_envs()
            .any(|(key, value)| { (key == "CODEX_HOME" || key == "API_KEY") && value.is_some() }));
        let input = describe("codex", "SYSTEM secret", "PROMPT secret");
        let result = launch(&fake(), &args, input.clone(), Duration::from_secs(3)).unwrap();
        assert!(result.contains(&input));
        assert!(!result
            .lines()
            .any(|line| line.starts_with("ENV:HARNESS_FAKE_BIN")));
        assert!(!result.lines().any(|line| line.contains("API_KEY")
            || line.contains("TOKEN")
            || line.contains("DYLD_")
            || line == "ENV:CODEX_HOME"));
        assert!(!result
            .lines()
            .filter(|line| line.starts_with("ARG:"))
            .any(|line| line.contains("secret")));
        let error = launch(&fake(), &[], "FAIL".into(), Duration::from_secs(3)).unwrap_err();
        assert!(!error.contains("private diagnostic"));
    }

    #[test]
    fn last_identity_check_and_execution_failures_are_separate() -> io::Result<()> {
        let d = tempfile::tempdir()?;
        let path = d.path().join(&filenames("codex")[0]);
        fs::copy(fake(), &path)?;
        let mut c = candidate("codex", "Codex CLI", path.clone()).unwrap();
        let pinned = fingerprint(&path).unwrap().1;
        let failed =
            run_candidate_classified(&c, &pinned, vec![], "FAIL".into(), Duration::from_secs(3));
        assert!(matches!(failed, Err(RunFailure::Execution(_))));
        fs::OpenOptions::new()
            .append(true)
            .open(&path)?
            .write_all(b"changed")?;
        let changed =
            run_candidate_classified(&c, &pinned, vec![], "FAIL".into(), Duration::from_secs(3));
        assert!(matches!(changed, Err(RunFailure::Identity(_))));
        fs::remove_file(&path)?;
        let missing =
            run_candidate_classified(&c, &pinned, vec![], "FAIL".into(), Duration::from_secs(3));
        assert!(matches!(missing, Err(RunFailure::Identity(_))));
        c.runnable_file = false;
        let not_executable =
            run_candidate_classified(&c, &pinned, vec![], "FAIL".into(), Duration::from_secs(3));
        assert!(matches!(not_executable, Err(RunFailure::Identity(_))));
        Ok(())
    }

    #[test]
    fn claude_json_uses_fixed_args_and_existing_timeout() {
        let text = output_arguments("claude", None, OutputProtocol::Text).unwrap();
        let structured = output_arguments("claude", None, OutputProtocol::ClaudeJson).unwrap();
        let mut expected = text.clone();
        let i = expected
            .windows(2)
            .position(|pair| pair == ["--output-format", "text"])
            .unwrap();
        expected[i + 1] = "json".into();
        assert_eq!(structured, expected);
        assert!(output_arguments("codex", None, OutputProtocol::ClaudeJson).is_err());
        assert!(output_arguments("claude", None, OutputProtocol::CodexJsonl).is_err());
        assert!(launch(
            &fake(),
            &structured,
            "SLEEP".into(),
            Duration::from_millis(100)
        )
        .unwrap_err()
        .contains("超时"));
    }

    #[test]
    fn timeout_and_output_limit() {
        let started = Instant::now();
        assert!(
            launch(&fake(), &[], "SLEEP".into(), Duration::from_millis(100))
                .unwrap_err()
                .contains("超时")
        );
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(launch(&fake(), &[], "SPAM".into(), Duration::from_secs(3))
            .unwrap_err()
            .contains("上限"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_cleans_descendant_on_timeout_and_success() -> io::Result<()> {
        let d = tempfile::tempdir()?;
        let timed_out = d.path().join("timeout-marker");
        let completed = d.path().join("success-marker");
        let err = launch(
            &fake(),
            &[],
            format!("TREE:{}", timed_out.display()),
            Duration::from_secs(1),
        )
        .unwrap_err();
        assert!(err.contains("超时"));
        assert!(launch(
            &fake(),
            &[],
            format!("TREE_DONE:{}", completed.display()),
            Duration::from_secs(3)
        )
        .is_ok());
        thread::sleep(Duration::from_millis(2500));
        assert!(!timed_out.exists());
        assert!(!completed.exists());
        Ok(())
    }

    #[test]
    fn rejects_changed_binary_without_running() -> io::Result<()> {
        let d = tempfile::tempdir()?;
        let executable = d.path().join(&filenames("codex")[0]);
        fs::copy(fake(), &executable)?;
        let c = candidate("codex", "Codex CLI", executable.clone()).unwrap();
        let previous = fingerprint(&executable).unwrap().1;
        let mut f = fs::OpenOptions::new().append(true).open(&executable)?;
        f.write_all(b"changed")?;
        drop(f);
        assert!(run_candidate(
            &c,
            &previous,
            arguments("codex", None).unwrap(),
            "FAIL".into(),
            Duration::from_secs(1)
        )
        .unwrap_err()
        .contains("变化"));
        Ok(())
    }
}
