//! Stateless, non-streaming wire formats. Transport and pagination requests belong to the caller.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

pub(super) fn model_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 160
        && !s.contains("..")
        && s.split('/').all(|part| !part.is_empty() && part != ".")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/' | b':'))
        && !s.starts_with('-')
        && !s.starts_with(':')
        && !s.ends_with(':')
        && !s.starts_with("sk-")
        && !s.starts_with("AIza")
}

fn protocol_ok(protocol: &str) -> bool {
    matches!(protocol, "chat" | "responses" | "anthropic" | "gemini")
}

fn no_error(body: &Value) -> Result<(), String> {
    if !body.is_object() || body.get("error").is_some_and(|v| !v.is_null()) {
        Err("Invalid or failed upstream response".into())
    } else {
        Ok(())
    }
}

fn token(v: &Value) -> Result<String, String> {
    let s = v
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 4096 && !s.chars().any(char::is_control));
    s.map(str::to_owned)
        .ok_or_else(|| "Invalid pagination token".into())
}

fn empty_cursor(value: &Value) -> bool {
    value.is_null() || value.as_str() == Some("")
}

// Only known pagination fields carry meaning; inspect them at list level and
// in known metadata containers. An explicit pagination object must have
// understandable fields throughout. Counts refer to the unfiltered page.
fn terminal_pagination_value(key: &str, value: &Value, item_count: usize) -> Option<bool> {
    match key {
        "has_more" | "hasMore" | "more" | "has_next" | "hasNextPage" | "truncated" => {
            Some(value.as_bool() == Some(false))
        }
        "next" | "next_page" | "nextPage" | "nextPageToken" | "next_page_token" | "next_token"
        | "nextToken" | "next_cursor" | "nextCursor" | "next_url" | "nextUrl" | "nextLink"
        | "continuation_token" | "continuationToken" => Some(empty_cursor(value)),
        "total" => Some(value.as_u64() == Some(item_count as u64)),
        _ => None,
    }
}

fn unsupported_openai_pagination(body: &Value, item_count: usize) -> bool {
    let unresolved =
        |key: &str, value: &Value| terminal_pagination_value(key, value, item_count) == Some(false);
    body.as_object().is_some_and(|fields| {
        fields
            .iter()
            .any(|(key, value)| key != "has_more" && unresolved(key, value))
    }) || body
        .get("meta")
        .and_then(Value::as_object)
        .is_some_and(|fields| fields.iter().any(|(key, value)| unresolved(key, value)))
        || body
            .pointer("/links/next")
            .is_some_and(|value| !empty_cursor(value))
        || body.get("pagination").is_some_and(|value| {
            !value.as_object().is_some_and(|fields| {
                !fields.is_empty()
                    && fields.iter().all(|(key, value)| {
                        terminal_pagination_value(key, value, item_count) == Some(true)
                    })
            })
        })
}

// OpenAI's list contract uses has_more + last_id and the `after` parameter.
// https://developers.openai.com/api/reference/resources/models/methods/list
fn openai_next(body: &Value, item_count: usize) -> Result<Option<String>, String> {
    if unsupported_openai_pagination(body, item_count) {
        return Err("Unsupported pagination state".into());
    }
    let cursor = body
        .get("last_id")
        .filter(|value| !empty_cursor(value))
        .map(token)
        .transpose()?;
    match body.get("has_more") {
        None if cursor.is_some() => Err("Missing pagination state".into()),
        None | Some(Value::Bool(false)) => Ok(None),
        Some(Value::Bool(true)) => {
            let cursor = cursor.ok_or("Missing pagination token")?;
            // The documented cursor must denote the last record of this page,
            // independently of model filtering/deduplication below.
            let last = body
                .get("data")
                .and_then(Value::as_array)
                .and_then(|items| items.last())
                .and_then(|item| item.get("id"))
                .and_then(Value::as_str);
            if last != Some(cursor.as_str()) {
                return Err("Inconsistent pagination token".into());
            }
            Ok(Some(cursor))
        }
        _ => Err("Invalid pagination state".into()),
    }
}

fn directory_model_id<'a>(protocol: &str, item: &'a Value) -> Option<&'a str> {
    if let Some(methods) = item.get("supportedGenerationMethods") {
        let methods = methods.as_array()?;
        if !methods
            .iter()
            .any(|v| v.as_str() == Some("generateContent"))
        {
            return None;
        }
    }
    let id = item
        .get("id")
        .or_else(|| item.get("name"))
        .and_then(Value::as_str)?;
    let id = if protocol == "gemini" {
        id.strip_prefix("models/").unwrap_or(id)
    } else {
        id
    };
    (model_ok(id) && (protocol != "gemini" || !id.contains(['/', ':']))).then_some(id)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum ModelLifecycle {
    Active,
    Deprecated,
    Retired,
    Unknown,
}

// A lifecycle is provider-supplied evidence, not inferred from a model ID or
// a date. Anthropic documents retired separately from still-callable deprecated
// models (default official list omits retired); compatible servers may omit the
// metadata or supply additional values that must remain unknown.
// https://platform.claude.com/docs/en/api/models/list
pub(super) fn merge_lifecycle(
    directory: &mut BTreeMap<String, ModelLifecycle>,
    id: String,
    lifecycle: ModelLifecycle,
) -> Result<(), String> {
    if let Some(previous) = directory.get(&id).copied() {
        if previous == lifecycle || lifecycle == ModelLifecycle::Unknown {
            return Ok(());
        }
        if previous != ModelLifecycle::Unknown {
            return Err("Conflicting model lifecycle".into());
        }
    }
    directory.insert(id, lifecycle);
    Ok(())
}

pub(super) fn directory_lifecycle(
    protocol: &str,
    body: &Value,
) -> Result<BTreeMap<String, ModelLifecycle>, String> {
    let mut lifecycle = BTreeMap::new();
    if protocol != "anthropic" {
        return Ok(lifecycle);
    }
    let items = body
        .get("data")
        .or_else(|| body.get("models"))
        .and_then(Value::as_array)
        .ok_or("Invalid model list")?;
    for item in items {
        let Some(id) = directory_model_id(protocol, item) else {
            continue;
        };
        let status = match item.get("lifecycle").and_then(Value::as_str) {
            Some("active") => ModelLifecycle::Active,
            Some("deprecated") => ModelLifecycle::Deprecated,
            Some("retired") => ModelLifecycle::Retired,
            _ => ModelLifecycle::Unknown,
        };
        merge_lifecycle(&mut lifecycle, id.to_owned(), status)?;
    }
    Ok(lifecycle)
}

// Directory declarations, not runtime capabilities or account entitlements.
// https://platform.kimi.com/docs/api/list-models
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ModelCapabilities {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    context_window: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    supports_image_input: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    supports_video_input: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    supports_reasoning: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    input_token_limit: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    output_token_limit: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    supports_thinking: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    generation_methods: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    max_output_tokens_parameter: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    supports_pdf_input: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    supports_structured_outputs: Option<bool>,
}

impl ModelCapabilities {
    pub(super) fn generation_declaration_selectable(&self) -> bool {
        self.generation_methods
            .as_ref()
            .is_none_or(|methods| methods.iter().any(|method| method == "generateContent"))
    }
}

fn optional_field<T>(
    item: &Value,
    key: &str,
    decode: impl FnOnce(&Value) -> Option<T>,
) -> Result<Option<T>, String> {
    match item.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => decode(value)
            .map(Some)
            .ok_or("Invalid model capability".into()),
    }
}

fn merge_declaration<T: Eq>(stored: &mut Option<T>, value: Option<T>) -> Result<(), String> {
    if let Some(next) = value {
        if stored.as_ref().is_some_and(|old| old != &next) {
            return Err("Conflicting model capability".into());
        }
        *stored = Some(next);
    }
    Ok(())
}

pub(super) fn merge_kimi_capabilities(
    directory: &mut BTreeMap<String, ModelCapabilities>,
    body: &Value,
) -> Result<(), String> {
    // Do not interpret legacy or generic compatible shapes as provider evidence.
    if body["object"] != "list" {
        return Ok(());
    }
    let Some(items) = body.get("data").and_then(Value::as_array) else {
        return Ok(());
    };
    for item in items {
        if item["object"] != "model" {
            continue;
        }
        let Some(id) = directory_model_id("chat", item) else {
            continue;
        };
        if item["id"].as_str() != Some(id) {
            continue;
        }
        // Keep positive integers representable without rounding by JSON consumers.
        let context_window = optional_field(item, "context_length", |value| {
            value
                .as_u64()
                .filter(|n| *n > 0 && *n <= 9_007_199_254_740_991)
        })?;
        let supports_image_input = optional_field(item, "supports_image_in", Value::as_bool)?;
        let supports_video_input = optional_field(item, "supports_video_in", Value::as_bool)?;
        let supports_reasoning = optional_field(item, "supports_reasoning", Value::as_bool)?;
        if context_window.is_none()
            && supports_image_input.is_none()
            && supports_video_input.is_none()
            && supports_reasoning.is_none()
        {
            continue;
        }
        let declared = directory.entry(id.to_owned()).or_default();
        merge_declaration(&mut declared.context_window, context_window)?;
        merge_declaration(&mut declared.supports_image_input, supports_image_input)?;
        merge_declaration(&mut declared.supports_video_input, supports_video_input)?;
        merge_declaration(&mut declared.supports_reasoning, supports_reasoning)?;
    }
    Ok(())
}

// These limits have distinct meanings from Kimi's context length. Google
// documents the v1beta list returned at its standard Generative Language API.
// https://aistudio.google.com/api-reference/models/list-models
fn positive_json_integer(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .filter(|n| *n > 0 && *n <= 9_007_199_254_740_991)
}

fn generation_methods(value: &Value) -> Option<Vec<String>> {
    let items = value.as_array()?;
    if items.len() > 64 {
        return None;
    }
    let mut methods = Vec::with_capacity(items.len());
    for item in items {
        let method = item.as_str()?;
        if method.is_empty()
            || method.len() > 64
            || !method.as_bytes()[0].is_ascii_alphabetic()
            || !method.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            return None;
        }
        methods.push(method.to_owned());
    }
    methods.sort_unstable();
    methods.dedup();
    Some(methods)
}

pub(super) fn merge_gemini_capabilities(
    directory: &mut BTreeMap<String, ModelCapabilities>,
    body: &Value,
) -> Result<(), String> {
    // A generic compatible shape is not the official models resource.
    if body.get("data").is_some() {
        return Ok(());
    }
    let Some(items) = body.get("models").and_then(Value::as_array) else {
        return Ok(());
    };
    for item in items {
        let Some(id) = item
            .get("name")
            .and_then(Value::as_str)
            .and_then(|name| name.strip_prefix("models/"))
        else {
            continue;
        };
        if !model_ok(id) || id.contains(['/', ':']) || item.get("id").is_some() {
            continue;
        }
        let methods = optional_field(item, "supportedGenerationMethods", generation_methods)?;
        // Keep explicit method evidence until the complete directory is assembled
        // to detect a contradictory duplicate even if this row is filtered out.
        if methods.is_some() {
            let declared = directory.entry(id.to_owned()).or_default();
            merge_declaration(&mut declared.generation_methods, methods)?;
        }
        // Do not change the existing selectable-model filter or interpret limits
        // for rows the connection cannot select.
        if directory_model_id("gemini", item) != Some(id) {
            continue;
        }
        let input_token_limit = optional_field(item, "inputTokenLimit", positive_json_integer)?;
        let output_token_limit = optional_field(item, "outputTokenLimit", positive_json_integer)?;
        let supports_thinking = optional_field(item, "thinking", Value::as_bool)?;
        if input_token_limit.is_none()
            && output_token_limit.is_none()
            && supports_thinking.is_none()
        {
            continue;
        }
        let declared = directory.entry(id.to_owned()).or_default();
        merge_declaration(&mut declared.input_token_limit, input_token_limit)?;
        merge_declaration(&mut declared.output_token_limit, output_token_limit)?;
        merge_declaration(&mut declared.supports_thinking, supports_thinking)?;
    }
    Ok(())
}

// https://platform.claude.com/docs/en/api/models/list
// Only record optional fields when the response actually supplies them.
// Zero is not a positive usable token declaration; do not display it as a limit.
fn anthropic_limit(item: &Value, key: &str) -> Result<Option<u64>, String> {
    Ok(optional_field(item, key, |value| {
        value.as_u64().filter(|n| *n <= 9_007_199_254_740_991)
    })?
    .filter(|n| *n > 0))
}

fn anthropic_supported(capabilities: &Value, key: &str) -> Result<Option<bool>, String> {
    match capabilities.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(entry) if entry.is_object() => optional_field(entry, "supported", Value::as_bool),
        Some(_) => Err("Invalid model capability".into()),
    }
}

pub(super) fn merge_anthropic_capabilities(
    directory: &mut BTreeMap<String, ModelCapabilities>,
    body: &Value,
) -> Result<(), String> {
    let Some(items) = body.get("data").and_then(Value::as_array) else {
        return Ok(());
    };
    for item in items {
        if item["type"] != "model" || item["lifecycle"] == "retired" {
            continue;
        }
        let Some(id) = directory_model_id("anthropic", item) else {
            continue;
        };
        if item["id"].as_str() != Some(id) {
            continue;
        }
        let input_token_limit = anthropic_limit(item, "max_input_tokens")?;
        let max_output_tokens_parameter = anthropic_limit(item, "max_tokens")?;
        let caps = &item["capabilities"];
        if !caps.is_null() && !caps.is_object() {
            return Err("Invalid model capability".into());
        }
        let supports_image_input = anthropic_supported(caps, "image_input")?;
        let supports_pdf_input = anthropic_supported(caps, "pdf_input")?;
        let supports_thinking = anthropic_supported(caps, "thinking")?;
        let supports_structured_outputs = anthropic_supported(caps, "structured_outputs")?;
        if input_token_limit.is_none()
            && max_output_tokens_parameter.is_none()
            && supports_image_input.is_none()
            && supports_pdf_input.is_none()
            && supports_thinking.is_none()
            && supports_structured_outputs.is_none()
        {
            continue;
        }
        let declared = directory.entry(id.to_owned()).or_default();
        merge_declaration(&mut declared.input_token_limit, input_token_limit)?;
        merge_declaration(
            &mut declared.max_output_tokens_parameter,
            max_output_tokens_parameter,
        )?;
        merge_declaration(&mut declared.supports_image_input, supports_image_input)?;
        merge_declaration(&mut declared.supports_pdf_input, supports_pdf_input)?;
        merge_declaration(&mut declared.supports_thinking, supports_thinking)?;
        merge_declaration(
            &mut declared.supports_structured_outputs,
            supports_structured_outputs,
        )?;
    }
    Ok(())
}

// An announced calendar date is historical directory evidence, not a lifecycle
// status or a local-clock rule. Explicit null and absent are distinct.
// https://developers.openai.com/api/reference/resources/models/methods/list
fn shutdown_date(value: &Value) -> Result<Option<String>, String> {
    if value.is_null() {
        return Ok(None);
    }
    let date = value.as_str().ok_or("Invalid model shutdown date")?;
    let bytes = date.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes
            .iter()
            .enumerate()
            .any(|(i, byte)| i != 4 && i != 7 && !byte.is_ascii_digit())
        || date.starts_with("0000")
        || chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .ok()
            .is_none_or(|parsed| parsed.format("%Y-%m-%d").to_string() != date)
    {
        return Err("Invalid model shutdown date".into());
    }
    Ok(Some(date.to_owned()))
}

pub(super) fn merge_openai_shutdown_dates(
    directory: &mut BTreeMap<String, Option<String>>,
    protocol: &str,
    body: &Value,
) -> Result<(), String> {
    if body["object"] != "list" {
        return Ok(());
    }
    let Some(items) = body.get("data").and_then(Value::as_array) else {
        return Ok(());
    };
    for item in items {
        if item["object"] != "model" {
            continue;
        }
        let Some(id) = directory_model_id(protocol, item) else {
            continue;
        };
        if item["id"].as_str() != Some(id) {
            continue;
        }
        let Some(value) = item.get("shutdown_date") else {
            continue;
        };
        let date = shutdown_date(value)?;
        if let Some(previous) = directory.get(id) {
            if previous != &date {
                return Err("Conflicting model shutdown date".into());
            }
        } else {
            directory.insert(id.to_owned(), date);
        }
    }
    Ok(())
}

pub(super) fn decode_models(
    protocol: &str,
    body: &Value,
) -> Result<(Vec<String>, Option<String>), String> {
    if !protocol_ok(protocol) {
        return Err("Unsupported protocol".into());
    }
    no_error(body)?;
    let items = body
        .get("data")
        .or_else(|| body.get("models"))
        .and_then(Value::as_array)
        .ok_or("Invalid model list")?;
    let mut seen = HashSet::new();
    let mut models = Vec::new();
    for item in items {
        if let Some(id) = directory_model_id(protocol, item) {
            if seen.insert(id.to_owned()) {
                models.push(id.to_owned());
            }
        }
    }
    let next = if protocol == "anthropic" {
        match body.get("has_more") {
            Some(Value::Bool(true)) => Some(token(
                body.get("last_id").ok_or("Missing pagination token")?,
            )?),
            Some(Value::Bool(false)) | None => None,
            _ => return Err("Invalid pagination state".into()),
        }
    } else if protocol == "gemini" {
        match body.get("nextPageToken") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if s.is_empty() => None,
            Some(v) => Some(token(v)?),
        }
    } else {
        openai_next(body, items.len())?
    };
    Ok((models, next))
}

pub(super) fn encode(
    protocol: &str,
    model: &str,
    system: &str,
    prompt: &str,
) -> Result<(String, Value), String> {
    if !protocol_ok(protocol) {
        return Err("Unsupported protocol".into());
    }
    if !model_ok(model) || (protocol == "gemini" && model.contains(['/', ':'])) {
        return Err("Invalid model ID".into());
    }
    let (path, body) = match protocol {
        "chat" => (
            "chat/completions".to_owned(),
            json!({"model":model,"messages":[{"role":"system","content":system},{"role":"user","content":prompt}]}),
        ),
        "responses" => (
            "responses".to_owned(),
            json!({"model":model,"instructions":system,"input":prompt,"store":false}),
        ),
        "anthropic" => (
            "messages".to_owned(),
            json!({"model":model,"system":system,"messages":[{"role":"user","content":prompt}],"max_tokens":4096}),
        ),
        "gemini" => (
            format!("models/{model}:generateContent"),
            json!({"systemInstruction":{"parts":[{"text":system}]},"contents":[{"role":"user","parts":[{"text":prompt}]}]}),
        ),
        _ => unreachable!(),
    };
    Ok((path, body))
}

fn returned_model(body: &Value, field: &str) -> Option<String> {
    body.get(field)
        .and_then(Value::as_str)
        .filter(|s| model_ok(s))
        .map(str::to_owned)
}
fn text_part(v: &Value, out: &mut String) -> Result<(), String> {
    let s = v.as_str().ok_or("Invalid text content")?;
    out.push_str(s);
    Ok(())
}
fn array<'a>(v: &'a Value, key: &str) -> Result<&'a Vec<Value>, String> {
    v.get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| "Missing response content".into())
}

pub(super) fn decode(protocol: &str, body: &Value) -> Result<(String, Option<String>), String> {
    if !protocol_ok(protocol) {
        return Err("Unsupported protocol".into());
    }
    no_error(body)?;
    let mut out = String::new();
    match protocol {
        "chat" => {
            let choices = array(body, "choices")?;
            let choice = choices.first().ok_or("Missing response choice")?;
            if choice.get("finish_reason").and_then(Value::as_str) != Some("stop") {
                return Err("Response not completed".into());
            }
            let msg = choice
                .get("message")
                .filter(|v| v.is_object())
                .ok_or("Missing response message")?;
            if msg.get("refusal").is_some_and(|v| !v.is_null())
                || msg.get("function_call").is_some_and(|v| !v.is_null())
                || msg
                    .get("tool_calls")
                    .is_some_and(|v| !v.is_null() && v.as_array().is_none_or(|a| !a.is_empty()))
            {
                return Err("Unsupported or refused response".into());
            }
            match msg.get("content") {
                Some(Value::String(s)) => out.push_str(s),
                Some(Value::Array(parts)) => {
                    for p in parts {
                        if p.get("type").and_then(Value::as_str) != Some("text") {
                            return Err("Unsupported response content".into());
                        }
                        text_part(&p["text"], &mut out)?;
                    }
                }
                _ => return Err("Missing response content".into()),
            }
        }
        "responses" => {
            if body.get("status").and_then(Value::as_str) != Some("completed")
                || body.get("incomplete_details").is_some_and(|v| !v.is_null())
            {
                return Err("Response not completed".into());
            }
            for item in array(body, "output")? {
                match item.get("type").and_then(Value::as_str) {
                    Some("reasoning") => continue,
                    Some("message") => {
                        if item
                            .get("status")
                            .is_some_and(|v| v.as_str() != Some("completed"))
                            || item
                                .get("role")
                                .is_some_and(|v| v.as_str() != Some("assistant"))
                        {
                            return Err("Response not completed".into());
                        }
                        for part in array(item, "content")? {
                            if part.get("type").and_then(Value::as_str) != Some("output_text") {
                                return Err("Unsupported or refused response".into());
                            }
                            text_part(&part["text"], &mut out)?;
                        }
                    }
                    _ => return Err("Unsupported response content".into()),
                }
            }
        }
        "anthropic" => {
            if !matches!(
                body.get("stop_reason").and_then(Value::as_str),
                Some("end_turn")
            ) {
                return Err("Response not completed".into());
            }
            for part in array(body, "content")? {
                match part.get("type").and_then(Value::as_str) {
                    Some("text") => text_part(&part["text"], &mut out)?,
                    Some("thinking" | "redacted_thinking") => (),
                    _ => return Err("Unsupported response content".into()),
                }
            }
        }
        "gemini" => {
            if body
                .get("promptFeedback")
                .and_then(|p| p.get("blockReason"))
                .is_some_and(|v| !v.is_null())
            {
                return Err("Response refused".into());
            }
            let candidate = array(body, "candidates")?
                .first()
                .ok_or("Missing response choice")?;
            if candidate.get("finishReason").and_then(Value::as_str) != Some("STOP") {
                return Err("Response not completed".into());
            }
            let content = candidate.get("content").ok_or("Missing response content")?;
            for part in array(content, "parts")? {
                if part.get("functionCall").is_some() || part.get("functionResponse").is_some() {
                    return Err("Unsupported response content".into());
                }
                if part.get("thought").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                if part.get("thought").is_some_and(|v| !v.is_boolean()) {
                    return Err("Unsupported response content".into());
                }
                text_part(&part["text"], &mut out)?;
            }
        }
        _ => unreachable!(),
    }
    if out.trim().is_empty() {
        return Err("Empty response".into());
    }
    Ok((
        out,
        returned_model(
            body,
            if protocol == "gemini" {
                "modelVersion"
            } else {
                "model"
            },
        ),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ids_and_paths_are_safe() {
        for good in ["gpt-4.1", "group/model_2", "a/b-c"] {
            assert!(model_ok(good));
        }
        for bad in [
            "",
            "/a",
            "a/",
            "a//b",
            "a/./b",
            "../x",
            "x..y",
            "https://x",
            "a%2fb",
            "a?x",
            "a#x",
            "a\\b",
            "a b",
            "a\n",
            "模型",
        ] {
            assert!(!model_ok(bad), "{bad}");
        }
        assert!(model_ok(&"a".repeat(160)));
        assert!(!model_ok(&"a".repeat(161)));
        assert!(encode("gemini", "group/model", "s", "p").is_err());
        assert!(encode("chat", "../x", "s", "p").is_err());
        assert!(encode("unknown", "x", "s", "p").is_err());
    }

    #[test]
    fn request_shapes() {
        for (protocol, path) in [
            ("chat", "chat/completions"),
            ("responses", "responses"),
            ("anthropic", "messages"),
            ("gemini", "models/m:generateContent"),
        ] {
            let (p, body) = encode(protocol, "m", "system", "prompt").unwrap();
            assert_eq!(p, path);
            assert!(body.get("temperature").is_none());
            assert!(body.get("tools").is_none());
            assert!(body.to_string().contains("system"));
            assert!(body.to_string().contains("prompt"));
            if protocol == "responses" {
                assert_eq!(body["store"], false);
            }
        }
    }

    #[test]
    fn model_lists_and_pages() {
        let body = json!({"data":[{"id":"a"},{"id":"b"},{"id":"a"},{"id":"../bad"},{}],"has_more":true,"last_id":"cursor"});
        assert_eq!(
            decode_models("anthropic", &body).unwrap(),
            (
                vec!["a".to_owned(), "b".to_owned()],
                Some("cursor".to_owned())
            )
        );
        assert!(decode_models("anthropic", &json!({"data":[],"has_more":true})).is_err());
        assert!(decode_models("anthropic", &json!({"data":[],"has_more":"yes"})).is_err());
        let g = json!({"models":[{"name":"models/gemini-a","supportedGenerationMethods":["generateContent"]},{"name":"models/gemini-a"},{"name":"models/embed","supportedGenerationMethods":["embedContent"]},{"name":"models/a/b"},{"name":"models/unknown"}],"nextPageToken":"next"});
        assert_eq!(
            decode_models("gemini", &g).unwrap(),
            (
                vec!["gemini-a".to_owned(), "unknown".to_owned()],
                Some("next".to_owned())
            )
        );
        assert!(decode_models("gemini", &json!({"models":[],"nextPageToken":123})).is_err());
        assert_eq!(
            decode_models("chat", &json!({"models":[{"id":"group/a"}]}))
                .unwrap()
                .0,
            vec!["group/a"]
        );
        assert!(decode_models("responses", &json!({"error":{"message":"secret"}})).is_err());
        assert!(decode_models("chat", &json!({})).is_err());
    }

    #[test]
    fn extracts_only_completed_text() {
        let chat =
            json!({"model":"m","choices":[{"finish_reason":"stop","message":{"content":"hello"}}]});
        assert_eq!(
            decode("chat", &chat).unwrap(),
            ("hello".into(), Some("m".into()))
        );
        let responses = json!({"status":"completed","output":[{"type":"reasoning","summary":[{"text":"secret"}]},{"type":"message","status":"completed","role":"assistant","content":[{"type":"output_text","text":"a"},{"type":"output_text","text":"b"}]}]});
        assert_eq!(
            decode("responses", &responses).unwrap(),
            ("ab".into(), None)
        );
        let anthropic = json!({"stop_reason":"end_turn","content":[{"type":"thinking","thinking":"secret"},{"type":"text","text":"a"},{"type":"text","text":"b"}],"model":"../bad"});
        assert_eq!(
            decode("anthropic", &anthropic).unwrap(),
            ("ab".into(), None)
        );
        let gemini = json!({"modelVersion":"m","candidates":[{"finishReason":"STOP","content":{"parts":[{"thought":true,"text":"secret"},{"text":"a"},{"text":"b"}]}}]});
        assert_eq!(
            decode("gemini", &gemini).unwrap(),
            ("ab".into(), Some("m".into()))
        );
    }

    #[test]
    fn refuses_incomplete_tools_and_errors() {
        let cases = [
            (
                "chat",
                json!({"choices":[{"finish_reason":"length","message":{"content":"partial"}}]}),
            ),
            (
                "chat",
                json!({"choices":[{"finish_reason":"stop","message":{"content":"text","tool_calls":[{}]}}]}),
            ),
            (
                "chat",
                json!({"choices":[{"finish_reason":"stop","message":{"content":"text","refusal":"no"}}]}),
            ),
            (
                "chat",
                json!({"choices":[{"finish_reason":"stop","message":{"content":" "}}]}),
            ),
            ("responses", json!({"status":"incomplete","output":[]})),
            (
                "responses",
                json!({"status":"completed","output":[{"type":"function_call"}]}),
            ),
            (
                "responses",
                json!({"status":"completed","output":[{"type":"message","content":[{"type":"refusal","refusal":"secret"}]}]}),
            ),
            (
                "anthropic",
                json!({"stop_reason":"max_tokens","content":[{"type":"text","text":"partial"}]}),
            ),
            (
                "anthropic",
                json!({"stop_reason":"end_turn","content":[{"type":"tool_use"}]}),
            ),
            (
                "gemini",
                json!({"candidates":[{"finishReason":"MAX_TOKENS","content":{"parts":[{"text":"partial"}]}}]}),
            ),
            (
                "gemini",
                json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"functionCall":{}}]}}]}),
            ),
            ("gemini", json!({"promptFeedback":{"blockReason":"SAFETY"}})),
            ("chat", json!({"error":{"message":"secret"}})),
            ("responses", json!({})),
        ];
        for (protocol, body) in cases {
            let err = decode(protocol, &body).unwrap_err();
            assert!(!err.contains("secret"));
        }
    }
}
