//! Protocol v1. Looking up a command never opens a workspace or calls a provider.
use serde_json::{json, Value};
use std::{
    env,
    io::{self, Read},
    path::PathBuf,
    process::ExitCode,
};
use suitagent_kernel::{
    is_inspection_operation, is_operation, CallError, Identity, Workspace, PROTOCOL, VERSION,
};
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, CallError>;
const MAX_INPUT: u64 = 64 * 1024 * 1024;
const CATALOG: &str = include_str!("../../../sdk/commands.v1.json");

fn envelope(op: &str, result: Value) -> Value {
    json!({"ok":true,"protocol":PROTOCOL,"version":VERSION,"op":op,"result":result})
}
fn usage(message: &str) -> CallError {
    CallError::new("usage", message)
}
fn unknown() -> CallError {
    CallError::new(
        "unknown_operation",
        "未知操作。用 suitagent schema 查看本版命令，或用 capabilities 查看当前授权。",
    )
}

#[derive(Default)]
struct Options {
    demo: bool,
    delegated: bool,
    custom: Option<PathBuf>,
    help: bool,
    version: bool,
    json: bool,
    schema: bool,
    op: String,
    payload: Option<String>,
}
fn check_protocol(v: &str) -> Result<()> {
    if v == PROTOCOL.to_string() {
        Ok(())
    } else {
        Err(CallError::new(
            "unsupported_protocol",
            format!("仅支持协议 {PROTOCOL}。请检查调用方和 CLI 的版本。"),
        ))
    }
}
fn parse(args: Vec<String>) -> Result<Options> {
    let mut o = Options {
        help: args.is_empty(),
        ..Default::default()
    };
    let mut tokens = vec![];
    let mut iter = args.into_iter();
    let mut protocol_set = false;
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--demo" => o.demo = true,
            "--delegated" => o.delegated = true,
            "--json" => o.json = true,
            "--version" | "-V" => o.version = true,
            "--help" | "-h" => o.help = true,
            "--protocol" => {
                if protocol_set {
                    return Err(usage("请只指定一次协议版本。"));
                }
                check_protocol(&iter.next().ok_or_else(|| usage("请填写协议版本。"))?)?;
                protocol_set = true;
            }
            v if v.starts_with("--protocol=") => {
                if protocol_set {
                    return Err(usage("请只指定一次协议版本。"));
                }
                check_protocol(&v["--protocol=".len()..])?;
                protocol_set = true;
            }
            "--workspace" => {
                if o.custom.is_some() {
                    return Err(usage("请只指定一个工作区。"));
                }
                let path = iter
                    .next()
                    .filter(|s| !s.starts_with('-') && !s.is_empty())
                    .ok_or_else(|| usage("--workspace 需要绝对路径。"))?;
                o.custom = Some(PathBuf::from(path));
            }
            "-" | "--stdin" => tokens.push("-".to_owned()),
            v if v.starts_with('-') => return Err(usage("无效选项。用 --help 查看支持的选项。")),
            _ => tokens.push(arg),
        }
    }
    if tokens.first().is_some_and(|s| s == "call") {
        tokens.remove(0);
    }
    if tokens.first().is_some_and(|s| s == "schema") {
        tokens.remove(0);
        o.schema = true;
    }
    if tokens.first().is_some_and(|s| s == "help") {
        tokens.remove(0);
        o.help = true;
    }
    if tokens.last().is_some_and(|s| s == "help") {
        tokens.pop();
        o.help = true;
    }
    if tokens
        .last()
        .is_some_and(|s| s == "-" || !s.chars().all(|c| c.is_ascii_alphabetic() || c == '.'))
    {
        o.payload = tokens.pop();
    }
    if tokens
        .iter()
        .any(|s| s.is_empty() || !s.chars().all(|c| c.is_ascii_alphabetic() || c == '.'))
    {
        return Err(usage("一次只接受一个 JSON 对象，放在操作名之后。"));
    }
    o.op = tokens.join(".");
    if o.version && (!o.op.is_empty() || o.schema || o.payload.is_some()) {
        return Err(usage("--version 不能与业务操作合用。"));
    }
    if o.payload.is_none() && !o.op.is_empty() && !is_operation(&o.op) && !o.op.contains('.') {
        o.help = true;
    }
    if !o.version && !o.schema && !o.help && o.op.is_empty() {
        return Err(usage("缺少操作，使用 --help 查看用法"));
    }
    Ok(o)
}

fn describe(o: &Options) -> Result<Option<Value>> {
    let catalog: serde_json::Map<String, Value> = serde_json::from_str(CATALOG)
        .map_err(|_| CallError::new("catalog_error", "本版命令说明不可用。"))?;
    let prefix = format!("{}.", o.op);
    let exact = catalog.contains_key(&o.op);
    let entries: serde_json::Map<_, _> = catalog
        .into_iter()
        .filter(|(name, _)| {
            o.op.is_empty() || name == &o.op || (!exact && name.starts_with(&prefix))
        })
        .collect();
    if entries.is_empty() {
        return Err(unknown());
    }
    if o.schema || o.json {
        return Ok(Some(envelope(
            "schema",
            json!({
                "scope":"catalog","protocol":PROTOCOL,"commands":entries,
                "authorization":"capabilities",
                "input":"json-object","stdin":"-","maxInputBytes":MAX_INPUT,
            }),
        )));
    }
    println!("SuitAgent {VERSION} · CLI 协议 v{PROTOCOL}");
    if o.op.is_empty() {
        println!("用法  suitagent [--demo | --workspace 绝对路径] [--delegated] [--protocol 1] 操作 [JSON | -]
      suitagent --demo matter list
suitagent --demo mcp serve      使用专用凭证开启受限 stdio 服务（收案或消息，凭证不可混用）
      suitagent --demo matter.get '{{\"id\":\"…\"}}'
      suitagent --demo work.record -     从标准输入读取 JSON
      suitagent schema agent             以 JSON 查看一组操作及字段
      suitagent project patch --help     查看单个操作
      suitagent capabilities             核对当前身份与可用操作

分组  matter / branch / work / receipt / client / project
      library / file / doc / draft / calendar / reminders
      agent / connection / grant / app

业务结果默认输出 JSON。成功写入 stdout，失败写入 stderr 并退出 2。
密钥只允许用 connection.save - 传入。设置 SUITAGENT_GRANT 后自动使用受托身份。
为助理追加 --delegated，可在凭证缺失时停止。--demo 使用独立虚构工作区。
用 suitagent --help --json 查看完整目录。");
    } else {
        for (name, entry) in entries {
            println!(
                "{name}    {}",
                entry["summary"].as_str().unwrap_or_default()
            );
            if exact {
                println!("  suitagent {} -", name.replace('.', " "));
                for (k, label) in [("required", "必填"), ("optional", "可选")] {
                    if let Some(fields) = entry[k].as_array() {
                        if !fields.is_empty() {
                            println!(
                                "  {label}    {}",
                                fields
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .collect::<Vec<_>>()
                                    .join(", ")
                            );
                        }
                    }
                }
                println!("  返回    {}", entry["result"].as_str().unwrap_or_default());
                if let Some(notes) = entry["notes"].as_str() {
                    println!("  提示    {notes}")
                }
            }
        }
        println!("用 schema 查询机器可读的字段说明。执行前用 capabilities 核对授权。");
    }
    Ok(None)
}

fn payload(input: Option<String>) -> Result<Value> {
    let Some(input) = input else {
        return Ok(json!({}));
    };
    let bytes = if input == "-" {
        let mut buf = Zeroizing::new(Vec::new());
        io::stdin()
            .take(MAX_INPUT + 1)
            .read_to_end(&mut buf)
            .map_err(|_| CallError::new("invalid_payload", "无法读取标准输入。"))?;
        buf
    } else {
        Zeroizing::new(input.into_bytes())
    };
    if bytes.len() > MAX_INPUT as usize {
        return Err(CallError::new("invalid_payload", "输入超过 64 MiB"));
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|e| {
        CallError::new(
            "invalid_json",
            format!("JSON 无效，请检查第 {} 行第 {} 列。", e.line(), e.column()),
        )
    })?;
    if !value.is_object() {
        return Err(CallError::new("invalid_payload", "参数必须是 JSON 对象"));
    }
    Ok(value)
}

fn run(args: Vec<String>) -> Result<Option<Value>> {
    if args.len() == 2 && args[0] == "--suitagent-demo-oa" {
        suitagent_kernel::serve_oa(&args[1])
            .map_err(|_| CallError::new("operation_failed", "无法启动模拟系统"))?;
        return Ok(None);
    }
    let o = parse(args)?;
    if o.op == "mcp.serve" && !o.help && !o.schema {
        if !o.demo || o.json || o.custom.is_some() || o.payload.is_some() {
            return Err(usage(
                "仅支持演示工作区的 stdio 交接，请使用 suitagent --demo mcp serve。",
            ));
        }
        suitagent_kernel::serve_assistant().map_err(|_| {
            CallError::new(
                "access_denied",
                "演练交接不可用，请核对本机工作区和专用授权。",
            )
        })?;
        return Ok(None);
    }
    if o.version {
        if o.json {
            return Ok(Some(envelope(
                "version",
                json!({"product":"SuitAgent","version":VERSION,"protocol":PROTOCOL,"supportedProtocols":[PROTOCOL]}),
            )));
        }
        println!("SuitAgent {VERSION}");
        return Ok(None);
    }
    if o.help || o.schema {
        return describe(&o);
    }
    if !is_operation(&o.op) {
        return Err(unknown());
    }
    if o.demo && o.custom.is_some() {
        return Err(usage("演示与指定工作区不能同时使用"));
    }
    let who = match env::var_os("SUITAGENT_GRANT") {
        Some(s) => Identity::Delegated(
            s.into_string()
                .map_err(|_| CallError::new("access_denied", "凭证编码无效"))?,
        ),
        None if o.delegated => {
            return Err(CallError::new(
                "access_denied",
                "受托调用缺少 SUITAGENT_GRANT",
            ))
        }
        None => Identity::Owner,
    };
    if matches!(who, Identity::Delegated(_)) && o.custom.is_some() {
        return Err(CallError::new("access_denied", "受托调用不可切换路径"));
    }
    let from_stdin = o.payload.as_deref() == Some("-");
    let params = payload(o.payload)?;
    if o.op == "connection.save" {
        if params.get("key").is_some() && !from_stdin {
            return Err(CallError::new(
                "credential_input",
                "密钥不能放进命令行。请使用 connection.save - 从标准输入提供 JSON。",
            ));
        }
        if params["keyMode"] == "session" {
            return Err(CallError::new(
                "credential_input",
                "命令行进程结束后不会保留密钥。请在桌面暂存，或明确选择系统凭据库。",
            ));
        }
    }
    let workspace = if is_inspection_operation(&o.op) {
        Workspace::from_env_inspection(o.demo, o.custom)
    } else {
        Workspace::from_env(o.demo, o.custom)
    }
    .map_err(|e| CallError::new("workspace_unavailable", e))?;
    let result = workspace.invoke(&who, &o.op, params)?;
    Ok(Some(envelope(&o.op, result)))
}
fn main() -> ExitCode {
    let args = env::args_os()
        .skip(1)
        .map(|v| {
            v.into_string()
                .map_err(|_| usage("命令参数需要使用 UTF-8。"))
        })
        .collect::<Result<Vec<_>>>();
    match args.and_then(run) {
        Ok(v) => {
            if let Some(json) = v {
                println!("{json}")
            };
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!(
                "{}",
                json!({"ok":false,"protocol":PROTOCOL,"version":VERSION,"code":e.code,"error":e.message})
            );
            ExitCode::from(2)
        }
    }
}
