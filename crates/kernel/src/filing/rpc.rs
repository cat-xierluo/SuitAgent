//! Small bounded stdio transport for the two bundled exercises and the
//! matter-specific assistant. It never interprets a shell command or an URL.
use crate::{error, Reply, VERSION};
use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

const PROTOCOL: &str = "2025-11-25";
const FRAME: u64 = 96 * 1024;
const WAIT: Duration = Duration::from_secs(20);

fn line(input: &mut impl BufRead) -> Result<Option<String>, String> {
    let mut text = String::new();
    let count = input
        .take(FRAME + 1)
        .read_line(&mut text)
        .map_err(|_| "服务报文编码错误")?;
    if count as u64 > FRAME {
        return Err("服务报文过长".into());
    }
    Ok((count > 0).then_some(text))
}
fn send(output: &mut impl Write, msg: &Value) -> Result<(), String> {
    let data = serde_json::to_vec(msg).map_err(error)?;
    if data.len() as u64 >= FRAME {
        return Err("服务报文超出约定".into());
    }
    output
        .write_all(&data)
        .and_then(|_| output.write_all(b"\n"))
        .and_then(|_| output.flush())
        .map_err(|_| "服务连接已关闭".into())
}

fn fail(id: &Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
fn ok(id: &Value, v: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"result":v})
}
fn response(value: Value, is_error: bool) -> Value {
    let mut result =
        json!({"content":[{"type":"text","text":value.to_string()}],"isError":is_error});
    if !is_error {
        result["structuredContent"] = value;
    }
    result
}

pub(crate) fn serve(
    name: &str,
    tools: Vec<Value>,
    mut call: impl FnMut(&str, &Value) -> Reply,
) -> Result<(), String> {
    let (mut input, mut output) = (io::stdin().lock(), io::stdout().lock());
    let mut phase = 0u8;
    while let Some(text) = line(&mut input)? {
        let Ok(msg) = serde_json::from_str::<Value>(&text) else {
            send(&mut output, &fail(&Value::Null, -32700, "无效的 JSON"))?;
            continue;
        };
        let id = &msg["id"];
        let method = msg["method"].as_str().unwrap_or("");
        if msg["jsonrpc"] != "2.0"
            || method.is_empty()
            || (msg.get("id").is_some() && !(id.is_string() || id.is_i64() || id.is_u64()))
        {
            send(&mut output, &fail(&Value::Null, -32600, "请求格式无效"))?;
            continue;
        }
        if msg.get("id").is_none() {
            if method == "notifications/initialized" && phase == 1 {
                phase = 2;
            }
            continue;
        }
        let empty = json!({});
        let params = msg.get("params").unwrap_or(&empty);
        let out = match method {
            "ping" => ok(id, empty.clone()),
            _ if !params.is_object() => fail(id, -32602, "参数必须是对象"),
            "initialize"
                if phase == 0
                    && params["protocolVersion"].is_string()
                    && params["capabilities"].is_object()
                    && params["clientInfo"]["name"].is_string()
                    && params["clientInfo"]["version"].is_string() =>
            {
                phase = 1;
                // MCP negotiation returns a supported revision even when the
                // requested one is unknown. Only the client can accept it.
                let chosen = match params["protocolVersion"].as_str() {
                    Some("2025-06-18") => "2025-06-18",
                    _ => PROTOCOL,
                };
                ok(
                    id,
                    json!({"protocolVersion":chosen,"capabilities":{"tools":{}},"serverInfo":{"name":name,"version":VERSION}}),
                )
            }
            "initialize" => fail(id, -32602, "初始化内容无效或重复"),
            _ if phase != 2 => fail(id, -32002, "请先完成协议协商"),
            "tools/list" if params.get("cursor").is_none() => ok(id, json!({"tools":&tools})),
            "tools/list" => fail(id, -32602, "无此分页位置"),
            "tools/call" => {
                let tool = params["name"].as_str().unwrap_or("");
                let args = params.get("arguments").unwrap_or(&empty);
                if !args.is_object() || !tools.iter().any(|v| v["name"] == tool) {
                    fail(id, -32602, "没有这个工具或调用格式无效")
                } else {
                    match call(tool, args) {
                        Ok(v) => ok(id, response(v, false)),
                        // A local path, signed request, fee or raw connector error
                        // must never become a response to the calling assistant.
                        Err(_) => ok(
                            id,
                            response(
                                json!({"error":"请求未通过。核对授权、输入、当前版本和原单状态后再操作。"}),
                                true,
                            ),
                        ),
                    }
                }
            }
            _ => fail(id, -32601, "未开放此方法"),
        };
        send(&mut output, &out)?;
    }
    Ok(())
}

struct Channel<I, O> {
    input: I,
    output: O,
    n: u32,
}
impl<I: BufRead, O: Write> Channel<I, O> {
    fn request(&mut self, method: &str, params: Value) -> Reply {
        self.n += 1;
        send(
            &mut self.output,
            &json!({"jsonrpc":"2.0","id":self.n,"method":method,"params":params}),
        )?;
        let raw = line(&mut self.input)?.ok_or("连接器提前关闭")?;
        let result: Value = serde_json::from_str(&raw).map_err(|_| "无法核对连接器响应")?;
        if result["jsonrpc"] != "2.0"
            || result["id"] != self.n
            || result.get("error").is_some()
            || !result["result"].is_object()
        {
            return Err("响应与请求不符".into());
        }
        Ok(result["result"].clone())
    }
    fn run(
        &mut self,
        service: &str,
        tools: Vec<Value>,
        calls: Vec<(String, Value)>,
        attempted: &AtomicBool,
    ) -> Reply {
        let server=self.request("initialize",json!({"protocolVersion":PROTOCOL,"capabilities":{},"clientInfo":{"name":"SuitAgent","version":VERSION}}))?;
        if server["protocolVersion"] != PROTOCOL
            || server["serverInfo"]["name"] != service
            || !server["capabilities"]["tools"].is_object()
        {
            return Err("服务或协议与绑定不符".into());
        }
        send(
            &mut self.output,
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        )?;
        let result = self.request("tools/list", json!({}))?;
        let offered = result["tools"].as_array().ok_or("连接器没有提供工具清单")?;
        if result.get("nextCursor").is_some()
            || offered.len() != tools.len()
            || tools.iter().any(|tool| {
                !offered
                    .iter()
                    .any(|v| v["name"] == tool["name"] && v["inputSchema"] == tool["inputSchema"])
            })
        {
            return Err("服务工具或字段已变化，需要重新核对".into());
        }
        let mut rows = Vec::new();
        for (name, args) in calls {
            if !tools.iter().any(|v| v["name"] == name) {
                return Err("绑定未开放此工具".into());
            }
            attempted.store(true, Ordering::Release);
            let out = self.request("tools/call", json!({"name":name,"arguments":args}))?;
            if out["isError"] != false || !out["structuredContent"].is_object() {
                return Err("服务未返回可核对的结果".into());
            }
            rows.push(out["structuredContent"].clone());
        }
        Ok(json!(rows))
    }
}

pub(super) fn exchange(
    ws: &super::Workspace,
    profile: &str,
    service: String,
    tools: Vec<Value>,
    calls: Vec<(String, Value)>,
    attempted: &mut bool,
) -> Reply {
    if !ws.demo || !matches!(profile, "demo" | "partner") {
        return Err("仅能访问本机模拟系统".into());
    }
    // Use our own executable as the isolated service. Never pass an assistant
    // token, provider variables or user-supplied paths to the command line.
    let mut cmd = Command::new(std::env::current_exe().map_err(error)?);
    cmd.env_clear()
        .env("SUITAGENT_HOME", &ws.home)
        .args(["--suitagent-demo-oa", profile])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
        for key in ["SystemRoot", "WINDIR", "TEMP", "TMP"] {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
    }
    let mut child = cmd.spawn().map_err(|_| "无法启动本机模拟连接器")?;
    let output = child.stdin.take().ok_or("无法写入连接器")?;
    let input = BufReader::new(child.stdout.take().ok_or("无法读取连接器")?);
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let sent = Arc::new(AtomicBool::new(false));
    let worker_sent = Arc::clone(&sent);
    let worker = std::thread::spawn(move || {
        let mut channel = Channel {
            input,
            output,
            n: 0,
        };
        let reply = channel.run(&service, tools, calls, &worker_sent);
        drop(channel);
        let _ = tx.send(reply);
    });
    let reply = rx
        .recv_timeout(WAIT)
        .map_err(|_| "连接器未能及时响应".to_string())
        .and_then(|v| v);
    let until = Instant::now() + Duration::from_secs(2);
    let exit_ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if reply.is_ok() && Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(10))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    // Read after join, including timeout: a racing worker can no longer send.
    *attempted = worker.join().is_err() || sent.load(Ordering::Acquire);
    let result = reply?;
    if !exit_ok {
        return Err("服务异常退出，请查原办理号".into());
    }
    Ok(result)
}
