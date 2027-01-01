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
