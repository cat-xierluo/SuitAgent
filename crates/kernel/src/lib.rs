//! The only application boundary used by SuitAgent Desktop and the CLI.
//! Work that touches a ledger is serialized across processes in a private
//! per-user and per-workspace SQLite transaction. A lost response is resolved by request id.
mod access;
mod agents;
mod attachments;
mod attention;
mod calendar_exchange;
mod calendar_proposals;
mod channel;
mod channel_mcp;
mod connections;
mod extensions;
mod filing;
pub use filing::{connector::serve_oa, handoff::serve_assistant};
mod ollama;
mod organize;
mod portfolio;
mod projects;
mod reminder_plan;
mod review_drafts;
mod sample_doc;
mod seed;
mod session;
mod sidebar;
mod workbook;

use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use suitagent_ledger::execute as ledger;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const PROTOCOL: u32 = 1;

pub fn is_operation(name: &str) -> bool {
    access::known(name)
}

pub fn is_inspection_operation(name: &str) -> bool {
    matches!(
        name,
        "calendar.proposal.decision.receipt.inspect" | "calendar.proposal.inspect"
    )
}

#[derive(Debug)]
pub struct CallError {
    pub code: &'static str,
    pub message: String,
}
impl CallError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}
pub type Reply = Result<Value, String>;
pub(crate) fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(crate) fn field<'a>(p: &'a Value, k: &str) -> Result<&'a str, String> {
    p[k].as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("缺少 {k}"))
}

#[derive(Clone, Debug)]
pub struct Workspace {
    pub root: PathBuf,
    home: PathBuf,
    pub demo: bool,
}
#[derive(Clone)]
pub enum Identity {
    Owner,
    Delegated(String),
}

fn private_dir(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("请使用绝对路径".into());
    }
    if path.exists() {
        if !path.is_dir() || path.is_symlink() {
            return Err("请使用独立的本地工作区目录".into());
        }
        return Ok(());
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(error)
}
impl Workspace {
    /// Resolve the same data directory for desktop and CLI without creating it.
    pub fn data_home() -> Option<PathBuf> {
        std::env::var_os("SUITAGENT_HOME")
            .map(PathBuf::from)
            .or_else(|| dirs::data_local_dir().map(|p| p.join("com.suitagent.casework")))
    }
    pub fn from_env(demo: bool, custom: Option<PathBuf>) -> Result<Self, String> {
        let home = Self::data_home().ok_or("无法确定应用数据目录")?;
        Self::new(home, demo, custom)
    }
    pub fn new(home: PathBuf, demo: bool, custom: Option<PathBuf>) -> Result<Self, String> {
        if demo && custom.is_some() {
            return Err("演示与指定工作区不能同时使用".into());
        }
        let root = custom.unwrap_or_else(|| home.join(if demo { "demo" } else { "personal" }));
        private_dir(&home)?;
        private_dir(&root)?;
        Ok(Self {
            root: dunce::canonicalize(root).map_err(error)?,
            home,
            demo,
        })
    }

    /// An evidence inspector never initializes an uncreated CLI workspace.
    pub fn from_env_inspection(demo: bool, custom: Option<PathBuf>) -> Result<Self, String> {
        if demo && custom.is_some() {
            return Err("演示与指定工作区不能同时使用".into());
        }
        let home = Self::data_home().ok_or("无法确定应用数据目录")?;
        let root = custom.unwrap_or_else(|| home.join(if demo { "demo" } else { "personal" }));
        for path in [&home, &root] {
            if !path.is_absolute()
                || !fs::symlink_metadata(path)
                    .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
            {
                return Err("只读回执核对须使用已初始化的工作区".into());
            }
        }
        Ok(Self {
            root: dunce::canonicalize(root).map_err(error)?,
            home,
            demo,
        })
    }

    fn gate_for_inspection(&self) -> Result<Connection, String> {
        use std::io::Read;
        if self.demo
            && !fs::symlink_metadata(self.root.join(".example-ready"))
                .is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
        {
            return Err("只读回执核对不会初始化演示区".into());
        }
        for path in [
            self.home.join("writer.sqlite"),
            self.root.join("workspace-writer.sqlite"),
        ] {
            let md = fs::symlink_metadata(&path).map_err(error)?;
            if !md.is_file() || md.file_type().is_symlink() {
                return Err("只读回执核对须已有合法的工作区锁".into());
            }
            for suffix in ["-wal", "-shm", "-journal"] {
                let mut aux = path.as_os_str().to_os_string();
                aux.push(suffix);
                match fs::symlink_metadata(PathBuf::from(aux)) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                    _ => return Err("工作区锁存在未确认辅助文件".into()),
                }
            }
            // The ordinary unmodified writer locks may be empty SQLite files.
            // Reject persistent WAL or an unknown nonempty lock before opening.
            if md.len() > 0 {
                let mut header = [0u8; 20];
                fs::File::open(&path)
                    .and_then(|mut f| f.read_exact(&mut header))
                    .map_err(error)?;
                if &header[..16] != b"SQLite format 3\0" || header[18] != 1 || header[19] != 1 {
                    return Err("工作区锁格式或日志模式不可核验".into());
                }
            }
        }
        self.gate_mode(true)
    }

    /// Keep the guard connection alive, rolling back its empty transaction on
    /// drop. A crash releases the lock without a stale PID or timeout file.
    fn gate(&self) -> Result<Connection, String> {
        self.gate_mode(false)
    }

    fn gate_mode(&self, existing_only: bool) -> Result<Connection, String> {
        // Keep serializing clients of the same installation, and also lock the
        // canonical workspace when two installations point at the same root.
        let home_lock = self.home.join("writer.sqlite");
        let workspace_lock = self.root.join("workspace-writer.sqlite");
        if home_lock.is_symlink() || workspace_lock.is_symlink() {
            return Err("本地写入队列路径异常。".into());
        }
        let c = if existing_only {
            Connection::open_with_flags(
                home_lock,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE
                    | rusqlite::OpenFlags::SQLITE_OPEN_URI
                    | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
            )
        } else {
            Connection::open(home_lock)
        }
        .map_err(error)?;
        c.busy_timeout(Duration::from_secs(20)).map_err(error)?;
        let attach = if existing_only {
            // Same attached database and immediate lock, but SQLite must not
            // create either lock file if a path disappears after the preflight.
            let mut uri = reqwest::Url::from_file_path(&workspace_lock)
                .map_err(|_| "请使用有效的工作区路径。")?;
            uri.query_pairs_mut().append_pair("mode", "rw");
            uri.to_string()
        } else {
            workspace_lock
                .to_str()
                .ok_or("请使用有效的工作区路径。")?
                .to_owned()
        };
        c.execute("ATTACH DATABASE ?1 AS workspace_writer", [attach])
            .map_err(error)?;
        c.execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| format!("本地写入队列繁忙，请用原请求号重试。{e}"))?;
        Ok(c)
    }

    /// Mutating notification operations are desktop-only and never trust a
    /// client-provided event list. Read the authoritative sources after getting
    /// the scheduler lock. Never hold the ledger gate during an OS prompt.
    pub fn desktop_reminders(&self, action: &str) -> Reply {
        if self.demo || !matches!(action, "enable" | "disable" | "sync") {
            return Err("仅个人桌面工作区可管理系统提醒".into());
        }
        let guard = Connection::open(self.root.join("reminder-plan-lock.sqlite")).map_err(error)?;
        guard.busy_timeout(Duration::from_secs(20)).map_err(error)?;
        guard.execute_batch("BEGIN IMMEDIATE").map_err(error)?;
        let snapshot = if action == "disable"
            || (action == "sync" && !self.root.join("reminder-plan.sqlite").exists())
        {
            json!({"demo":false,"workspace":self.root})
        } else {
            self.call(&Identity::Owner, "app.snapshot", json!({}))?
        };
        reminder_plan::run(&self.root, &snapshot, action)
    }

    pub fn call(&self, who: &Identity, op: &str, p: Value) -> Reply {
        self.invoke(who, op, p).map_err(|e| e.message)
    }

    /// Classify at the failing boundary, independently of translated messages.
    pub fn invoke(&self, who: &Identity, op: &str, p: Value) -> Result<Value, CallError> {
        if !p.is_object() {
            return Err(CallError::new("invalid_payload", "参数必须是 JSON 对象"));
        }
        let receipt_inspection = is_inspection_operation(op);
        if receipt_inspection && !matches!(who, Identity::Owner) {
            return Err(CallError::new("access_denied", "回执核对仅限工作区本人"));
        }
        if op == "calendar.proposal.inspect" {
            // Compare the supplied scope, never resolve or open a caller's path.
            if p["expectedWorkspace"].as_str() != self.root.to_str()
                || p["expectedWorkspace"].as_str().is_none()
                || p["expectedDemo"].as_bool() != Some(self.demo)
            {
                return Err(CallError::new(
                    "workspace_unavailable",
                    "当前工作区与核对目标不一致",
                ));
            }
        }
        let gate = if receipt_inspection {
            self.gate_for_inspection()
        } else {
            self.gate()
        }
        .map_err(|e| CallError::new("workspace_unavailable", e))?;
        if self.demo && !receipt_inspection {
            seed::ensure(&self.root).map_err(|e| CallError::new("workspace_unavailable", e))?;
        }
        let user = access::authorize(&self.root, who, op, &p)
            .map_err(|e| CallError::new("access_denied", e))?;
        self.authorized(who, op, p, user, gate).map_err(|message| {
            let code = match op {
                "connection.generate" | "agent.generate" => "check_delivery",
                _ => "operation_failed",
            };
            CallError::new(code, message)
        })
    }

    fn authorized(
        &self,
        who: &Identity,
        op: &str,
        mut p: Value,
        user: access::User,
        _gate: Connection,
    ) -> Reply {
        if op.starts_with("channel.") {
            if !matches!(who, Identity::Owner) || !self.demo {
                return Err("消息渠道仅限演示区的本人使用".into());
            }
            return channel::manage(self, op, &p);
        }
        if op.starts_with("connector.") {
            return filing::connector::execute(self, op, &p);
        }
        if op.starts_with("handoff.") {
            return filing::handoff::manage(self, op, &p);
        }
        if op == "attention.list" {
            if !p.as_object().is_some_and(|o| o.is_empty()) {
                return Err("个人关注读取不接受参数".into());
            }
            return attention::list(&self.root);
        }
        if op == "attention.put" {
            return attention::put(&self.root, &p);
        }
        if op.starts_with("filing.") {
            return filing::execute(self, op, &p);
        }
        if op.starts_with("review.draft.") {
            return review_drafts::execute(&self.root, op, &p);
        }
        match op {
            "settings.session.get" => return session::read(&self.root),
            "settings.session.update" => return session::update(&self.root, &p),
            "settings.portfolio.get" => return portfolio::read(&self.root),
            "settings.portfolio.update" => return portfolio::update(&self.root, &p),
            _ => (),
        }
        if op == "settings.sidebar.get" {
            return sidebar::read(&self.root);
        }
        if op == "settings.sidebar.update" {
            return sidebar::update(&self.root, &p);
        }
        if op.starts_with("connection.") {
            return connections::dispatch(self, who, op, p, _gate);
        }
        if op.starts_with("grant.") {
            return access::manage(&self.root, op, &p);
        }
        if op == "capabilities" {
            return Ok(
                json!({"product":"SuitAgent","version":VERSION,"protocol":PROTOCOL,"demo":self.demo,
                "operations":user.operations().into_iter().filter(|op|self.demo || !["filing.","connector.","handoff.","channel."].iter().any(|prefix|op.starts_with(prefix))).collect::<Vec<_>>(),"identity":user.name,"matterId":user.matter,
                "write":"台账写入复用 requestId，更新需 revision。文书保存核对 expectedSha256 与 expectedFileId，失败请先查现状。"}),
            );
        }
        if self.demo
            && (matches!(
                op,
                "matter.connect" | "matter.rebind" | "matter.rebind.preview"
            ) || p.get("baseDir").is_some())
        {
            return Err("请在个人工作区连接外部案卷或选用自定义目录。".into());
        }
        if p.get("actor").is_some() {
            return Err("操作身份由宿主确定，请移除 actor 字段".into());
        }
        if op == "reminders.status" {
            drop(_gate);
            if self.demo {
                return Ok(
                    json!({"enabled":false,"problem":false,"scheduled":0,"pending":0,"events":{},"message":"演示区不安排系统提醒"}),
                );
            }
            return reminder_plan::run(
                &self.root,
                &json!({"demo":false,"workspace":self.root}),
                "status",
            );
        }
        if op == "project.preview" {
            use base64::{engine::general_purpose::STANDARD, Engine};
            drop(_gate);
            let input = field(&p, "base64")?;
            if input.len() > 2_796_204 {
                return Err("所选 Excel 工作簿超过 2 MiB，请拆分后导入。".into());
            }
            let sheet = p
                .get("sheet")
                .map(|name| name.as_str().ok_or("请选择工作表"))
                .transpose()?;
            let bytes = STANDARD.decode(input).map_err(|_| "工作簿编码无效")?;
            return workbook::read_xlsx(&bytes, sheet);
        }
        if op.starts_with("project.") {
            return projects::execute(&self.root, op, &p);
        }
        if op.starts_with("agent.") {
            match op {
                "agent.models" => {
                    drop(_gate);
                    return ollama::list();
                }
                "agent.preview" => {
                    let mut input = agents::model_input(&self.root, &p)?;
                    input["system"] = json!(ollama::SYSTEM);
                    return Ok(input);
                }
                "agent.generate" => {
                    let model = field(&p, "model")?;
                    let digest = field(&p, "modelDigest")?;
                    let stamp = field(&p, "sourceStamp")?;
                    if let Some(task) = agents::model_retry(&self.root, &p)? {
                        return Ok(task);
                    }
                    let input = agents::model_input(&self.root, &p)?;
                    if input["sourceStamp"] != stamp || p["confirm"] != true {
                        return Err("未确认本次输入或已变化，请重新预览后再执行。".into());
                    }
                    // Never wait on model inference while holding the shared writer lock.
                    drop(_gate);
                    let answer = ollama::generate(model, digest, field(&input, "prompt")?)?;
                    let _finish = self.gate()?;
                    access::authorize(&self.root, who, op, &p)?;
                    return agents::model_finish(&self.root, &p, &input, &answer, model);
                }
                _ => return agents::execute(&self.root, op, &p),
            }
        }
        if op.starts_with("doc.") || op.starts_with("draft.") {
            let m = ledger(&self.root, "matter.files", &json!({"id":field(&p,"id")?}))?;
            if !matches!(
                op,
                "doc.create" | "doc.save" | "doc.snapshot" | "draft.put" | "draft.drop"
            ) {
                drop(_gate);
            }
            return suitagent_editor::execute(&self.root, &m, op, &p);
        }
        if op.starts_with("library.") {
            let m = ledger(&self.root, "matter.files", &json!({"id":field(&p,"id")?}))?;
            if op == "library.scan" {
                drop(_gate);
            }
            return suitagent_reader::library::execute(&self.root, &m, op, &p);
        }
        if op == "file.intake" {
            drop(_gate);
            return attachments::preview(&p);
        }
        if op.starts_with("file.") {
            let m = ledger(&self.root, "matter.files", &json!({"id":field(&p,"id")?}))?;
            if op == "file.locate" {
                let file = suitagent_reader::organize::reveal_path(
                    &m,
                    p["path"].as_str().ok_or("需要提供相对路径")?,
                )?;
                return Ok(json!({"path":file.to_str().ok_or("文件路径无法显示")?}));
            }
            if matches!(op, "file.mkdir" | "file.plan" | "file.relocate") {
                return organize::organize_files(&self.root, &m, op, &p);
            }
            if op == "file.import" {
                if m["status"] == "archived" {
                    return Err("案件已归档，请先恢复办理再收件".into());
                }
                return attachments::import(&m, &p);
            }
            // Text extraction and PDF parsing must not occupy the writer queue.
            drop(_gate);
            return suitagent_reader::execute(&self.root, &m, op, &p);
        }
        if op.starts_with("calendar.proposal.") {
            return calendar_proposals::execute(&self.root, op, &p);
        }
        if op.starts_with("calendar.")
            || op == "app.snapshot"
            || op == "matter.list"
            || op == "client.summary"
        {
            let mut matters = ledger(&self.root, "matter.list", &json!({}))?;
            if let Some(id) = &user.matter {
                matters.as_array_mut().unwrap().retain(|m| m["id"] == *id);
            }
            if op == "matter.list" {
                return Ok(user.visible(matters));
            }
            if op == "client.summary" {
                let client = field(&p, "client")?;
                let rows: Vec<_> = matters
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|m| m["client"] == client)
                    .collect();
                let mut total = 0u64;
                let mut records = 0;
                let mut incomplete = 0;
                for m in &rows {
                    if !m["error"].is_null() {
                        incomplete += 1;
                    }
                    for r in m["records"].as_array().unwrap() {
                        total = total.saturating_add(r["minutes"].as_u64().unwrap_or(0));
                        records += 1;
                    }
                }
                return Ok(
                    json!({"client":client,"count":rows.len(),"minutes":total,"records":records,"incomplete":incomplete}),
                );
            }
            if op == "calendar.save" || op == "calendar.delete" {
                if p.get("fromMatter").is_some() {
                    return Err("请通过原案登记或更改正式日期".into());
                }
                return suitagent_calendar::execute(&self.root, &matters, op, &p);
            }
            let (mut events, calendar_error) = match suitagent_calendar::execute(
                &self.root,
                &matters,
                "calendar.list",
                &json!({}),
            ) {
                Ok(v) => (v, None),
                Err(e) if op == "app.snapshot" => (json!([]), Some(e)),
                Err(e) => return Err(e),
            };
            for m in matters.as_array().unwrap() {
                if let Some(rows) = m["events"].as_array() {
                    events.as_array_mut().unwrap().extend(rows.clone());
                }
            }
            events
                .as_array_mut()
                .unwrap()
                .sort_by(|a, b| a["start"].as_str().cmp(&b["start"].as_str()));
            if op == "calendar.list" {
                return Ok(events);
            }
            if op.starts_with("calendar.exchange.") {
                return calendar_exchange::execute(&self.root, &matters, &events, op, &p);
            }
            let (inbox, problem) = match agents::inbox(&self.root, &matters) {
                Ok(items) => (items, false),
                Err(_) => (json!([]), true),
            };
            let (sidebar, sidebar_problem) = match sidebar::read(&self.root) {
                Ok(v) => (v, false),
                Err(_) => (Value::Null, true),
            };
            let channels = if self.demo && matches!(who, Identity::Owner) {
                channel::pending_count(self).ok()
            } else {
                Some(0)
            };
            let exchange = calendar_error
                .is_none()
                .then(|| calendar_exchange::pending_count(&self.root).ok())
                .flatten();
            let (attention, attention_problem) = match attention::list(&self.root) {
                Ok(v) => (v, false),
                Err(_) => (json!([]), true),
            };
            let mut snapshot = json!({"channelPending":channels,"channelProblem":channels.is_none(),"exchangePending":exchange,"exchangeProblem":exchange.is_none(),"attention":attention,"attentionProblem":attention_problem,"version":VERSION,"demo":self.demo,"sidebar":sidebar,"sidebarProblem":sidebar_problem,"workspace":self.root,"matters":matters,"events":events,"calendarError":calendar_error,"agentInbox":inbox,"agentProblem":problem});
            // Advertise support on the existing owner snapshot, not by probing
            // a possibly older host or inspecting candidate storage.
            if op == "app.snapshot" && matches!(who, Identity::Owner) && user.matter.is_none() {
                snapshot["calendarProposalInspection"] = json!(1);
            }
            return Ok(snapshot);
        }
        if op == "receipt.get" {
            let reply = ledger(&self.root, op, &p);
            return match &user.matter {
                None => reply,
                Some(id) => reply
                    .ok()
                    .filter(|r| r["id"] == *id && r["op"] == "work.record")
                    .map(|r| user.visible(r))
                    .ok_or("回执不存在或无权查看".into()),
            };
        }
        if matches!(
            op,
            "matter.create"
                | "matter.connect"
                | "matter.rebind"
                | "matter.adopt"
                | "matter.update"
                | "branch.update"
                | "branch.add"
                | "work.record"
                | "matter.event.save"
                | "matter.event.delete"
        ) {
            let request = field(&p, "requestId")?;
            if self.demo && filing::reserved(request) {
                return Err("此请求号为模拟收案回执保留".into());
            }
            if request.starts_with("agent-accept-") || request.starts_with("agent-correction-") {
                return Err("此请求号为助理采用回执保留，请换用独立请求号".into());
            }
            if request.len() > 160 || request.chars().any(char::is_control) {
                return Err("请求号过长或包含控制字符".into());
            }
            if op == "work.record" && p.get("reference").is_some() {
                let checked = ledger(&self.root, "receipt.get", &json!({"requestId":request}));
                if checked.is_err() {
                    let id = field(&p, "id")?;
                    let m = ledger(&self.root, "matter.files", &json!({"id":id}))?;
                    let reference = &p["reference"];
                    let path = field(reference, "path")?;
                    let version = field(reference, "version")?;
                    suitagent_reader::verify_reference(&m, path, version)?;
                }
            }
            p["actor"] = json!(user.name);
        }
        ledger(&self.root, op, &p).map(|v| user.visible(v))
    }
}
