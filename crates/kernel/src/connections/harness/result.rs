//! Terminal result extraction for the documented Codex exec JSONL format.
//! The existing launcher bounds stdout and checks the child exit status first;
//! this parser neither executes events nor exposes progress/reasoning/error text.
//! https://developers.openai.com/codex/noninteractive

use serde_json::Value;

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
        let event: Value = serde_json::from_str(line).map_err(|_| INVALID)?;
        match event["type"].as_str() {
            Some("error" | "turn.failed") => return Err(FAILED.into()),
            Some("thread.started") if !thread && !turn => {
                if event["thread_id"].as_str().is_none_or(str::is_empty) {
                    return Err(INVALID.into());
                }
                thread = true;
            }
            Some("turn.started") if thread && !turn => turn = true,
            Some("item.started" | "item.updated" | "item.completed") if turn => {
                let item = &event["item"];
                if item["id"].as_str().is_none_or(str::is_empty)
                    || item["type"].as_str().is_none_or(str::is_empty)
                {
                    return Err(INVALID.into());
                }
                if event["type"] == "item.completed" && item["type"] == "agent_message" {
                    // The last completed agent message is the final reply, not
                    // accumulated intermediate results; an empty final message
                    // does not make an earlier partial result successful.
                    answer = Some(item["text"].as_str().ok_or(INVALID)?.to_owned());
                }
            }
            Some("turn.completed") if turn && event["usage"].is_object() => complete = true,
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
    fn explicit_failed_turn_does_not_leak_error_payload() {
        for kind in ["error", "turn.failed"] {
            let events = format!("{BEGIN}{MESSAGE}{{\"type\":\"{kind}\",\"message\":\"private synthetic detail\"}}\n{END}");
            assert_eq!(codex_jsonl(&events).unwrap_err(), FAILED);
        }
    }
}
