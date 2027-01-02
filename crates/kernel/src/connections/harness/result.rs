//! Terminal result extraction for the documented Codex exec JSONL format.
//! The existing launcher bounds stdout and checks the child exit status first;
//! this parser neither executes events nor exposes progress/reasoning/error text.
//! https://developers.openai.com/codex/noninteractive

use serde::{de, Deserialize, Deserializer};
use serde_json::Value;

// Only fields used to establish the terminal reply are typed. Unknown
// metadata stays ignored, but known duplicate fields cannot be last-wins.
#[derive(Deserialize)]
struct Item {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    text: Option<Value>,
}

fn named_item<'de, D: Deserializer<'de>>(d: D) -> Result<Item, D::Error> {
    struct NamedItem;
    impl<'de> de::Visitor<'de> for NamedItem {
        type Value = Item;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("a named item object")
        }

        fn visit_map<M: de::MapAccess<'de>>(self, map: M) -> Result<Item, M::Error> {
            Item::deserialize(de::value::MapAccessDeserializer::new(map))
        }
    }
    d.deserialize_map(NamedItem)
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum Event {
    #[serde(rename = "thread.started")]
    ThreadStarted { thread_id: String },
    #[serde(rename = "turn.started")]
    TurnStarted,
    #[serde(rename = "item.started")]
    ItemStarted {
        #[serde(deserialize_with = "named_item")]
        item: Item,
    },
    #[serde(rename = "item.updated")]
    ItemUpdated {
        #[serde(deserialize_with = "named_item")]
        item: Item,
    },
    #[serde(rename = "item.completed")]
    ItemCompleted {
        #[serde(deserialize_with = "named_item")]
        item: Item,
    },
    #[serde(rename = "turn.completed")]
    TurnCompleted { usage: Value },
    #[serde(rename = "error")]
    Error,
    #[serde(rename = "turn.failed")]
    TurnFailed,
}

const INVALID: &str = "Codex 的结构化答复不完整或格式无法识别，请核对程序版本及请求记录。";
const FAILED: &str = "Codex 报告本次执行失败，请核对程序状态及请求记录。";

pub(super) fn codex_jsonl(stdout: &str) -> Result<String, String> {
    let mut thread = false;
    let mut turn = false;
    let mut complete = false;
    let mut answer = None;
    for line in stdout.lines().filter(|line| !line.trim().is_empty()) {
        if complete {
            return Err(INVALID.into());
        }
        if !line.trim_start().starts_with('{') {
            return Err(INVALID.into());
        }
        let event: Event = serde_json::from_str(line).map_err(|_| INVALID)?;
        let item_completed = matches!(&event, Event::ItemCompleted { .. });
        match event {
            Event::Error | Event::TurnFailed => return Err(FAILED.into()),
            Event::ThreadStarted { thread_id } if !thread && !turn => {
                if thread_id.is_empty() {
                    return Err(INVALID.into());
                }
                thread = true;
            }
            Event::TurnStarted if thread && !turn => turn = true,
            Event::ItemStarted { item }
            | Event::ItemUpdated { item }
            | Event::ItemCompleted { item }
                if turn =>
            {
                if item.id.is_empty() || item.kind.is_empty() {
                    return Err(INVALID.into());
                }
                if item_completed && item.kind == "agent_message" {
                    // The last completed agent message is the final reply, not
                    // accumulated intermediate results; an empty final message
                    // does not make an earlier partial result successful.
                    answer = Some(
                        item.text
                            .as_ref()
                            .and_then(Value::as_str)
                            .ok_or(INVALID)?
                            .to_owned(),
                    );
                }
            }
            Event::TurnCompleted { usage } if turn && usage.is_object() => complete = true,
            _ => return Err(INVALID.into()),
        }
    }
    if complete {
        if let Some(text) = answer.filter(|text| !text.trim().is_empty()) {
            return Ok(text);
        }
    }
    Err(INVALID.into())
}

// https://code.claude.com/docs/en/headless and the official Agent SDK
// SDKResultMessage contract. A typed envelope rejects duplicate known fields;
// unknown metadata is not retained. Older versions can omit optional counters.
#[derive(serde::Deserialize)]
struct ClaudeResult {
    #[serde(rename = "type")]
    kind: String,
    subtype: String,
    is_error: bool,
    num_turns: u64,
    result: Option<String>,
    terminal_reason: Option<String>,
    local_command: Option<String>,
    stop_reason: Option<String>,
    api_error_status: Option<u64>,
    #[serde(default)]
    result_index: u64,
    #[serde(default)]
    queued_turn_count: u64,
    #[serde(default)]
    earlier_results: Vec<serde::de::IgnoredAny>,
    deferred_tool_use: Option<serde::de::IgnoredAny>,
}

pub(super) fn claude_json(stdout: &str) -> Result<String, String> {
    const INVALID: &str = "Claude 的结构化答复不完整或格式无法识别，请核对程序版本及请求记录。";
    const FAILED: &str = "Claude 报告本次执行失败，请核对程序状态及请求记录。";
    // from_str requires precisely one JSON object with no trailing frames.
    // Serde structs may also accept positional arrays; the protocol requires
    // a named JSON object.
    if !stdout.trim_start().starts_with('{') {
        return Err(INVALID.into());
    }
    let result: ClaudeResult = serde_json::from_str(stdout).map_err(|_| INVALID)?;
    if result.kind != "result" {
        return Err(INVALID.into());
    }
    if result.is_error || result.subtype.starts_with("error_") || result.api_error_status.is_some()
    {
        return Err(FAILED.into());
    }
    if result.subtype != "success"
        // A blocked prompt or a local command can report success without a
        // model turn. Do not accept it as a generated reply.
        || result.num_turns == 0
        || result.local_command.is_some()
        || result.terminal_reason.as_deref().is_some_and(|reason| reason != "completed")
        || result.stop_reason.as_deref().is_some_and(|reason| !matches!(reason, "end_turn" | "stop_sequence"))
        || result.result_index != 0
        || result.queued_turn_count != 0
        || !result.earlier_results.is_empty()
        || result.deferred_tool_use.is_some()
    {
        return Err(INVALID.into());
    }
    result
        .result
        .filter(|text| !text.trim().is_empty() && !text.contains('\0'))
        .ok_or_else(|| INVALID.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BEGIN: &str =
        "{\"type\":\"thread.started\",\"thread_id\":\"fixture\"}\n{\"type\":\"turn.started\"}\n";
    const MESSAGE: &str = "{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"id\":\"msg\",\"text\":\"最终答复\"}}\n";
    const END: &str = "{\"type\":\"turn.completed\",\"usage\":{}}\n";

    #[test]
    fn only_last_completed_agent_message_is_returned() {
        let events = format!(
            "{BEGIN}{MESSAGE}{{\"type\":\"item.completed\",\"item\":{{\"type\":\"reasoning\",\"id\":\"r\",\"text\":\"不展示\"}}}}\n{{\"type\":\"item.completed\",\"item\":{{\"type\":\"agent_message\",\"id\":\"last\",\"text\":\"最终\\n文本\"}}}}\n{END}"
        );
        assert_eq!(codex_jsonl(&events).unwrap(), "最终\n文本");
    }

    #[test]
    fn no_success_without_single_complete_turn_and_nonempty_final_message() {
        for events in [
            format!("{BEGIN}{MESSAGE}"),
            format!("{BEGIN}{END}"),
            format!("{BEGIN}{MESSAGE}{BEGIN}{END}"),
            format!("{BEGIN}{MESSAGE}{END}{BEGIN}{MESSAGE}{END}"),
            format!("{BEGIN}{MESSAGE}unexpected\n{END}"),
            format!("{BEGIN}{MESSAGE}{{\"type\":\"new.unknown\"}}\n{END}"),
            format!("{BEGIN}{MESSAGE}{{\"type\":\"item.completed\",\"item\":{{\"type\":\"agent_message\",\"id\":\"last\",\"text\":\" \"}}}}\n{END}"),
        ] {
            assert_eq!(codex_jsonl(&events).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn named_event_fields_must_be_unambiguous() {
        for segment in [
            r#"{"type":"item.completed","item":{"id":"same","type":"agent_message","text":"one","text":"two"}}"#,
            r#"{"type":"item.completed","item":{"id":"same","id":"other","type":"agent_message","text":"answer"}}"#,
            r#"{"type":"item.completed","item":{"id":"same","type":"reasoning","type":"agent_message","text":"answer"}}"#,
            r#"{"type":"item.completed","item":["same","agent_message","answer"]}"#,
            r#"["item.completed",{"item":{"id":"same","type":"agent_message","text":"answer"}}]"#,
            r#"{"type":"item.completed","item":{"id":"same","type":"agent_message","text":"answer"},"item":{"id":"other","type":"agent_message","text":"answer"}}"#,
            r#"{"type":"item.completed","type":"item.updated","item":{"id":"same","type":"reasoning"}}"#,
        ] {
            let events = format!("{BEGIN}{MESSAGE}{segment}\n{END}");
            assert_eq!(codex_jsonl(&events).unwrap_err(), INVALID);
        }
        let malformed_start = r#"{"type":"thread.started","thread_id":"one","thread_id":"two"}"#;
        assert_eq!(
            codex_jsonl(&format!(
                "{malformed_start}\n{{\"type\":\"turn.started\"}}\n{MESSAGE}{END}"
            ))
            .unwrap_err(),
            INVALID
        );
        let malformed_end = r#"{"type":"turn.completed","usage":{},"usage":{}}"#;
        assert_eq!(
            codex_jsonl(&format!("{BEGIN}{MESSAGE}{malformed_end}")).unwrap_err(),
            INVALID
        );
        // Official event classes can carry unrelated, future-compatible metadata.
        let events = format!(
            "{BEGIN}{{\"type\":\"item.started\",\"item\":{{\"id\":\"command\",\"type\":\"command_execution\",\"status\":\"in_progress\"}}}}\n{MESSAGE}{END}"
        );
        assert_eq!(codex_jsonl(&events).unwrap(), "最终答复");
    }

    #[test]
    fn explicit_failed_turn_does_not_leak_error_payload() {
        for kind in ["error", "turn.failed"] {
            let events = format!("{BEGIN}{MESSAGE}{{\"type\":\"{kind}\",\"message\":\"private synthetic detail\"}}\n{END}");
            assert_eq!(codex_jsonl(&events).unwrap_err(), FAILED);
        }
    }
}

#[cfg(test)]
mod claude_tests {
    use super::*;
    use serde_json::json;

    fn success() -> Value {
        json!({"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"正常答复\n第二行"})
    }

    #[test]
    fn claude_success_only_extracts_final_text_and_accepts_absent_optional_fields() {
        let old = success();
        assert_eq!(claude_json(&old.to_string()).unwrap(), "正常答复\n第二行");
        let mut current = old;
        current["terminal_reason"] = json!("completed");
        current["stop_reason"] = json!("end_turn");
        current["result_index"] = json!(0);
        current["queued_turn_count"] = json!(0);
        current["earlier_results"] = json!([]);
        current["api_error_status"] = Value::Null;
        current["usage"] = json!({"synthetic_private":"不返回此内容"});
        assert_eq!(
            claude_json(&current.to_string()).unwrap(),
            "正常答复\n第二行"
        );
    }

    #[test]
    fn claude_even_success_subtype_can_be_an_error_or_incomplete() {
        for (key, value) in [
            ("is_error", json!(true)),
            ("subtype", json!("error_during_execution")),
            ("subtype", json!("unknown")),
            ("type", json!("assistant")),
            ("num_turns", json!(0)),
            ("stop_reason", json!("max_tokens")),
            ("terminal_reason", json!("hook_stopped")),
            ("terminal_reason", json!("unknown")),
            ("local_command", json!("fixture")),
            ("api_error_status", json!(401)),
            ("result_index", json!(1)),
            ("queued_turn_count", json!(1)),
            ("earlier_results", json!(["earlier reply"])),
            ("deferred_tool_use", json!({"name":"fixture"})),
            ("result", json!("  ")),
            ("result", json!("bad\u{0000}text")),
        ] {
            let mut v = success();
            v[key] = value;
            assert!(claude_json(&v.to_string()).is_err(), "{key}");
        }
    }

    #[test]
    fn claude_one_typed_envelope_required_without_duplicate_critical_fields() {
        let v = success().to_string();
        let mut missing = success();
        missing.as_object_mut().unwrap().remove("is_error");
        let dup = v.replacen(
            "\"is_error\":false",
            "\"is_error\":true,\"is_error\":false",
            1,
        );
        for bad in [
            format!("{v}\n{v}"),
            format!("{v} leftover"),
            format!("[{v}]"),
            dup,
            missing.to_string(),
        ] {
            assert!(claude_json(&bad).is_err());
        }
    }
}
