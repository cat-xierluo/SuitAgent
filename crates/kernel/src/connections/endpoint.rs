//! Recognise a pasted endpoint without sending a request. The configured
//! origin is part of the credential slot and cannot change on redirects.
use super::{wire, Profile};
use crate::{field, Reply};
use reqwest::{
    blocking::{Client, RequestBuilder},
    header::{HeaderValue, CONTENT_TYPE},
    redirect::Policy,
    Url,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    io::Read,
    time::{Duration, Instant},
};

pub(super) fn presets() -> Value {
    let rows = [
        (
            "magpie",
            "Magpie",
            "http://127.0.0.1:3425/v1",
            "chat",
            "使用自己的网关端口与访问凭据。可填 group/组名，实际服务方由网关决定。",
        ),
        (
            "openai",
            "OpenAI",
            "https://api.openai.com/v1",
            "responses",
            "优先使用 Responses，也可选择 Chat Completions。",
        ),
        (
            "anthropic",
            "Anthropic",
            "https://api.anthropic.com/v1",
            "anthropic",
            "Claude Messages 接口。",
        ),
        (
            "gemini",
            "Google Gemini",
            "https://generativelanguage.googleapis.com/v1beta",
            "gemini",
            "使用 Google AI Studio 的 Gemini API。",
        ),
        (
            "deepseek",
            "DeepSeek",
            "https://api.deepseek.com/v1",
            "chat",
            "兼容 Chat Completions。",
        ),
        (
            "qwen",
            "阿里云百炼",
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "chat",
            "北京地域通用入口。按业务空间与地域调整。",
        ),
        (
            "kimi",
            "Kimi",
            "https://api.moonshot.cn/v1",
            "chat",
            "月之暗面中国区的兼容接口。",
        ),
        (
            "zhipu",
            "智谱 GLM",
            "https://open.bigmodel.cn/api/paas/v4",
            "chat",
            "智谱通用接口。编码套餐请核对应地址。",
        ),
        (
            "ollama",
            "Ollama",
            "http://127.0.0.1:11434/v1",
            "chat",
            "本机兼容接口。只在确认模型在本机运行后交办敏感内容。",
        ),
        (
            "custom",
            "自定义",
            "",
            "chat",
            "可粘贴基础地址或完整调用地址。支持 HTTPS 或本机回环地址。",
        ),
    ];
    Value::Array(rows.into_iter().map(|(id,name,url,protocol,hint)| json!({"id":id,"name":name,"baseUrl":url,"protocol":protocol,"hint":hint})).collect())
}

fn strip_path(path: &str) -> (&str, Option<&'static str>) {
    for (suffix, protocol) in [
        ("/chat/completions", "chat"),
        ("/responses", "responses"),
        ("/messages", "anthropic"),
    ] {
        if let Some(base) = path.strip_suffix(suffix) {
            return (base, Some(protocol));
        }
    }
    if let Some((base, model)) = path.rsplit_once("/models/") {
        if model.ends_with(":generateContent") || model.ends_with(":streamGenerateContent") {
            return (base, Some("gemini"));
        }
    }
    (path.strip_suffix("/models").unwrap_or(path), None)
}
pub(super) fn inspect(p: &Value) -> Reply {
    let invalid = "请填写不带账号、参数或密钥的 HTTPS 地址。本机可用 http://127.0.0.1:端口。";
    let raw = field(p, "baseUrl")?.trim();
    if raw.len() > 480
        || !raw.is_ascii()
        || raw
            .bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
        || raw.contains(['?', '#', '@', '\\', '%'])
        || raw.split('/').any(|x| matches!(x, "." | ".."))
    {
        return Err(invalid.into());
    }
    let (scheme, rest) = raw.split_once("://").ok_or(invalid)?;
    if !matches!(scheme, "http" | "https")
        || rest.is_empty()
        || rest.starts_with('/')
        || rest.contains("//")
    {
        return Err(invalid.into());
    }
    let mut u = Url::parse(raw).map_err(|_| invalid)?;
    let typed_host = rest.split('/').next().unwrap_or("");
    if !u.username().is_empty()
        || u.password().is_some()
        || u.port() == Some(0)
        || typed_host.ends_with(':')
    {
        return Err(invalid.into());
    }
    let mut host = u.host_str().ok_or(invalid)?.to_owned();
    if host.ends_with('.') || host.starts_with('.') || host.contains("..") {
        return Err(invalid.into());
    }
    let local = matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]");
    if local
        && ![
            host.clone(),
            format!("{host}:{}", u.port_or_known_default().ok_or(invalid)?),
        ]
        .iter()
        .any(|x| x.eq_ignore_ascii_case(typed_host))
    {
        return Err(invalid.into());
    }
    if u.scheme() != "https" && !local {
        return Err(invalid.into());
    }
    if host == "localhost" {
        host = "127.0.0.1".into();
        u.set_host(Some(&host)).map_err(|_| invalid)?;
    }
    let (path, inferred) = strip_path(u.path().trim_end_matches('/'));
    if !path
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"/-._~".contains(&b))
        || path.contains("//")
        || path
            .split('/')
            .any(|v| v.starts_with("sk-") || v.starts_with("AIza") || v.len() > 100)
    {
        return Err(invalid.into());
    }
    let requested = p
        .get("protocol")
        .map(|v| v.as_str().ok_or("协议格式无效"))
        .transpose()?
        .unwrap_or("auto");
    let deepseek_default =
        host == "api.deepseek.com" && u.scheme() == "https" && u.port().is_none();
    let protocol = match requested {
        "auto" => inferred.unwrap_or(match host.as_str() {
            "api.anthropic.com" => "anthropic",
            "generativelanguage.googleapis.com" => "gemini",
            "api.openai.com" => "responses",
            "api.deepseek.com" if deepseek_default && path == "/anthropic/v1" => "anthropic",
            "api.minimax.cn" | "api.minimax.io" | "api-us.minimax.io"
                if path == "/anthropic/v1" && u.port().is_none() =>
            {
                "anthropic"
            }
            _ if path.ends_with("/v1beta") => "gemini",
            _ if path.ends_with("/anthropic") => "anthropic",
            _ => "chat",
        }),
        "chat" | "responses" | "anthropic" | "gemini" => requested,
        _ => return Err("未支持的接口协议。".into()),
    };
    if let Some(suffix) = inferred {
        if suffix != protocol {
            return Err("地址末尾的接口与所选协议不符，请修改或选择自动识别。".into());
        }
    }
    let path = if path.is_empty() {
        // DeepSeek documents root-path Chat Completions and Responses. An
        // explicitly supplied /v1 stays distinct (including credential slots).
        if deepseek_default && matches!(protocol, "chat" | "responses") {
            String::new()
        } else if protocol == "gemini" {
            "/v1beta".to_owned()
        } else {
            "/v1".to_owned()
        }
    } else if protocol == "anthropic" && path.ends_with("/anthropic") {
        format!("{path}/v1")
    } else {
        path.to_owned()
    };
    let origin = u.origin().ascii_serialization();
    let base = format!("{origin}{path}");
    if base.len() > 480 || !origin.is_ascii() {
        return Err(invalid.into());
    }
    let mut inspected = json!({"baseUrl":base,"protocol":protocol,"host":host,"local":local});
    if let Some(guidance) = super::provider_guidance::lookup(&base, protocol) {
        inspected["providerGuidance"] = guidance;
    }
    Ok(inspected)
}

pub(super) fn check(profile: &Profile) -> Result<(), String> {
    let parsed = inspect(&json!({"baseUrl":profile.base_url,"protocol":profile.protocol}))?;
    if parsed["baseUrl"] != profile.base_url
        || parsed["protocol"] != profile.protocol
        || (profile.key_mode == "none" && parsed["local"] != true)
    {
        return Err("连接地址或认证方式已变化，请重新保存。".into());
    }
    Ok(())
}
fn transport_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "等待回复超时，服务可能已收到请求。请先核对用量，系统不会自动重发。"
    } else if e.is_connect() {
        "无法连接，请检查服务地址、端口与证书。"
    } else {
        "服务连接中断，未自动重试。请核实后再操作。"
    }
    .into()
}

fn echoed(v: &Value, key: &str) -> bool {
    match v {
        Value::String(s) => super::contains_secret(s, key),
        Value::Array(items) => items.iter().any(|v| echoed(v, key)),
        Value::Object(fields) => fields
            .iter()
            .any(|(name, v)| super::contains_secret(name, key) || echoed(v, key)),
        _ => false,
    }
}

struct Transport<'a> {
    profile: &'a Profile,
    key: Option<&'a str>,
    client: Client,
}
impl<'a> Transport<'a> {
    fn new(profile: &'a Profile, key: Option<&'a str>) -> Result<Self, String> {
        check(profile)?;
        if key.is_some() != (profile.key_mode != "none") {
            return Err("缺少连接凭据，请重新填写。".into());
        }
        let client = Client::builder()
            .timeout(Duration::from_secs(110))
            .connect_timeout(Duration::from_secs(10))
            .no_proxy()
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .build()
            .map_err(|_| "无法初始化受保护的连接。")?;
        Ok(Self {
            profile,
            key,
            client,
        })
    }

    fn fetch(&self, mut builder: RequestBuilder) -> Reply {
        if self.profile.protocol == "anthropic" {
            builder = builder.header("anthropic-version", "2023-06-01");
        }
        if let Some(key) = self.key {
            let (name, secret) = match self.profile.protocol.as_str() {
                "anthropic" => ("x-api-key", HeaderValue::from_str(key)),
                "gemini" => ("x-goog-api-key", HeaderValue::from_str(key)),
                _ => (
                    "authorization",
                    HeaderValue::from_str(&format!("Bearer {key}")),
                ),
            };
            let mut secret = secret.map_err(|_| "密钥包含无效字符。")?;
            secret.set_sensitive(true);
            builder = builder.header(name, secret);
        }
        let r = builder.send().map_err(transport_error)?;
        if !r.status().is_success() {
            let code = r.status().as_u16();
            let msg = match code {
                300..=399 => "服务要求跳转。为保护密钥已停止，请改填最终地址。",
                401 | 403 => "认证失败，请检查密钥、账户权限和模型授权。",
                404 | 405 => "找不到接口。请检查协议和地址。不支持模型列表时可直接填模型 ID。",
                408 | 504 => "请求超时，服务可能已收到。请先查看用量。",
                429 => "当前限流或额度不足，请稍后再试。",
                500..=599 => "上游服务暂时不可用，未自动重试。",
                _ => "请求未成功，请检查模型和接口协议。",
            };
            return Err(format!("HTTP {code} · {msg}"));
        }
        const LIMIT: u64 = 2 * 1024 * 1024;
        let mut raw = Vec::new();
        r.take(LIMIT + 1)
            .read_to_end(&mut raw)
            .map_err(|_| "回复不完整。请先核实请求状态。")?;
        if raw.len() as u64 > LIMIT {
            return Err("回复过大，已停止读取。".into());
        }
        let value: Value = serde_json::from_slice(&raw)
            .map_err(|_| "未收到可识别的 JSON，请核对网址是否为 API 地址。")?;
        if let Some(key) = self.key {
            if echoed(&value, key) {
                return Err("服务返回了认证内容，已拒绝显示与保存。".into());
            }
        }
        Ok(value)
    }
}
pub(super) struct ModelDirectory {
    pub(super) models: Vec<String>,
    pub(super) lifecycle: BTreeMap<String, wire::ModelLifecycle>,
    pub(super) capabilities: BTreeMap<String, wire::ModelCapabilities>,
    pub(super) shutdown_dates: BTreeMap<String, Option<String>>,
}

pub(super) fn list(p: &Profile, key: Option<&str>) -> Result<ModelDirectory, String> {
    let t = Transport::new(p, key)?;
    list_pages(p, |url, remaining| {
        t.fetch(t.client.get(url).timeout(remaining))
    })
}

pub(super) fn list_pages(
    p: &Profile,
    mut fetch: impl FnMut(Url, Duration) -> Result<Value, String>,
) -> Result<ModelDirectory, String> {
    let mut ids = Vec::new();
    let mut lifecycle = BTreeMap::new();
    let mut capabilities = BTreeMap::new();
    let mut shutdown_dates = BTreeMap::new();
    let openai_standard = p.kind == "api"
        && matches!(p.protocol.as_str(), "chat" | "responses")
        && p.base_url == "https://api.openai.com/v1";
    let kimi_standard =
        p.kind == "api" && p.protocol == "chat" && p.base_url == "https://api.moonshot.cn/v1";
    let gemini_standard = p.kind == "api"
        && p.protocol == "gemini"
        && p.base_url == "https://generativelanguage.googleapis.com/v1beta";
    let anthropic_standard = p.kind == "api"
        && p.protocol == "anthropic"
        && p.base_url == "https://api.anthropic.com/v1";
    let mut seen = HashSet::new();
    let mut cursors = HashSet::new();
    let mut cursor = None::<String>;
    let started = Instant::now();
    for _ in 0..12 {
        let mut url = Url::parse(&format!("{}/models", p.base_url)).map_err(|_| "模型地址无效")?;
        if let Some(s) = cursor.as_deref() {
            let parameter = match p.protocol.as_str() {
                "gemini" => "pageToken",
                "anthropic" => "after_id",
                _ => "after",
            };
            url.query_pairs_mut().append_pair(parameter, s);
        }
        let remaining = Duration::from_secs(30)
            .checked_sub(started.elapsed())
            .ok_or("读取模型列表超时。可手动填写模型 ID。")?;
        let page = fetch(url, remaining)?;
        // A conventional unpaginated compatible list is supported initially,
        // but a continuation response must explicitly say when it is complete.
        if cursor.is_some()
            && matches!(p.protocol.as_str(), "chat" | "responses")
            && page.get("has_more").is_none()
        {
            return Err("模型目录未明确结束，旧目录已保留。可手动填写模型 ID。".into());
        }
        let (items, more) = wire::decode_models(&p.protocol, &page)
            .map_err(|_| "无法确认完整模型目录。旧目录已保留，请核对协议或手动填写模型 ID。")?;
        if anthropic_standard {
            // The official cursor denotes the last raw record, not the last
            // selectable model. Keep legacy unpaginated responses compatible.
            // https://platform.claude.com/docs/en/api/models/list#returns
            if page.get("has_more").is_none()
                && (cursor.is_some()
                    || page
                        .get("last_id")
                        .is_some_and(|value| !value.is_null() && value.as_str() != Some("")))
            {
                return Err("模型目录未明确结束，旧目录已保留。可手动填写模型 ID。".into());
            }
            if let Some(next) = more.as_deref() {
                let last = page
                    .get("data")
                    .and_then(Value::as_array)
                    .and_then(|rows| rows.last())
                    .and_then(|row| row.get("id"))
                    .and_then(Value::as_str);
                if last != Some(next) {
                    return Err(
                        "无法确认完整模型目录。旧目录已保留，请核对协议或手动填写模型 ID。".into(),
                    );
                }
            }
        }
        let statuses = wire::directory_lifecycle(&p.protocol, &page)
            .map_err(|_| "模型生命周期信息矛盾，旧目录已保留。")?;
        for (id, status) in statuses {
            wire::merge_lifecycle(&mut lifecycle, id, status)
                .map_err(|_| "模型生命周期信息矛盾，旧目录已保留。")?;
        }
        if kimi_standard {
            wire::merge_kimi_capabilities(&mut capabilities, &page)
                .map_err(|_| "模型目录能力声明无效或矛盾，旧目录已保留。")?;
        }
        if gemini_standard {
            wire::merge_gemini_capabilities(&mut capabilities, &page)
                .map_err(|_| "模型目录能力声明无效或矛盾，旧目录已保留。")?;
        }
        if anthropic_standard {
            wire::merge_anthropic_capabilities(&mut capabilities, &page)
                .map_err(|_| "模型目录能力声明无效或矛盾，旧目录已保留。")?;
        }
        if openai_standard {
            wire::merge_openai_shutdown_dates(&mut shutdown_dates, &p.protocol, &page)
                .map_err(|_| "模型目录停用公告日期无效或矛盾，旧目录已保留。")?;
        }
        for model in items {
            if seen.insert(model.clone()) {
                ids.push(model);
            }
            if ids.len() > 3000 {
                return Err("目录超过 3000 个模型。请直接填写模型 ID。".into());
            }
        }
        match more {
            Some(c) if cursors.insert(c.clone()) => cursor = Some(c),
            Some(_) => return Err("模型列表重复翻页，旧目录已保留。".into()),
            None => {
                if ids.is_empty() {
                    return Err("没有读到可用模型。请检查权限或手填模型 ID。".into());
                }
                // All-retired is a complete but empty selectable directory, not
                // a transport failure. Preserve the explicitly supplied IDs as
                // evidence without presenting them as new selectable models.
                ids.retain(|id| lifecycle.get(id) != Some(&wire::ModelLifecycle::Retired));
                // A missing methods field in a duplicate Gemini row cannot
                // override an explicit non-generation declaration elsewhere.
                if gemini_standard {
                    ids.retain(|id| {
                        capabilities
                            .get(id)
                            .is_none_or(wire::ModelCapabilities::generation_declaration_selectable)
                    });
                    if ids.is_empty() {
                        return Err("没有读到可用模型。请检查权限或手填模型 ID。".into());
                    }
                }
                // Retired Anthropic models and nonselectable Gemini method
                // declarations are not evidence for a selectable model.
                // Keep only evidence that belongs to the completed directory.
                capabilities.retain(|id, declaration| {
                    seen.contains(id)
                        && lifecycle.get(id) != Some(&wire::ModelLifecycle::Retired)
                        && declaration.generation_declaration_selectable()
                });
                return Ok(ModelDirectory {
                    models: ids,
                    lifecycle,
                    capabilities,
                    shutdown_dates,
                });
            }
        }
    }
    Err("模型目录页数超过限制。请直接填写模型 ID。".into())
}
pub(super) fn generate(
    p: &Profile,
    key: Option<&str>,
    sys: &str,
    prompt: &str,
) -> Result<(String, Option<String>), String> {
    let t = Transport::new(p, key)?;
    let (path, body) = wire::encode(&p.protocol, &p.model, sys, prompt)
        .map_err(|_| "无法按当前协议使用这个模型。")?;
    let payload = serde_json::to_vec(&body).map_err(|_| "无法组装模型输入。")?;
    let url = format!("{}/{path}", p.base_url);
    let response = t.fetch(
        t.client
            .post(url)
            .header(CONTENT_TYPE, "application/json")
            .body(payload),
    )?;
    let decoded = wire::decode(&p.protocol, &response)
        .map_err(|_| "没有收到完整的纯文本回答。请检查协议、模型能力、输出长度或服务限制。")?;
    if let Some(k) = key {
        if k.len() >= 6 && k != "magpie" && decoded.0.contains(k) {
            return Err("已拒绝含认证内容的答复。".into());
        }
    }
    Ok(decoded)
}
