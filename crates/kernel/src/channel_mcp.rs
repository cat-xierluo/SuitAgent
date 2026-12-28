//! Per-binding demo transport. The host's token selects one fixed set of tools.
//! This path cannot dispatch arbitrary CLI operations, expose other bindings,
//! or return owner-visible text (even if a future receipt contains more fields).
use crate::{channel, filing::rpc, Workspace};
use serde_json::json;
use uuid::Uuid;
use zeroize::Zeroizing;

const CLAW: &str = "suitagent_request_submit";
const FEISHU: &str = "suitagent_feishu_receive";
const STATUS: &str = "suitagent_request_status";

pub(crate) fn serve(token: Zeroizing<String>) -> Result<(), String> {
    let missing = "请从桌面核对授权和工作区";
    let key = token.strip_prefix("sa-channel-").ok_or(missing)?;
    if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(missing.into());
    }
    let home = Workspace::data_home().ok_or(missing)?;
    if !home.join("demo/channels.sqlite").is_file() {
        return Err(missing.into());
    }
    let ws = Workspace::new(home, true, None)?;
    let kind = {
        let _guard = ws.gate()?;
        channel::kind(&ws, &token)?
    };
    let id_spec = json!({"type":"string","minLength":1,"maxLength":160});
    let mut fields =
        json!({"requestId":id_spec, "text":{"type":"string","minLength":1,"maxLength":4000}});
    let (server, name, op, description) = match kind.as_str() {
        "claw" => (
            "suitagent-requests",
            CLAW,
            "submit",
            "投递一条待本人核对的请求。用稳定的 requestId 重试，不执行办案指令，也不返回案情。",
        ),
        "feishu" => {
            for k in ["appId", "tenantKey", "chatId", "openId"] {
                fields[k] = json!({"type":"string","minLength":1,"maxLength":200});
            }
            for (k, v) in [
                ("chatType", "p2p"),
                ("messageType", "text"),
                ("senderType", "user"),
            ] {
                fields[k] = json!({"type":"string","enum":[v]});
            }
            (
                "suitagent-feishu-inbox",
                FEISHU,
                "feishu",
                "仅供已核验事件的可信桥接进程。限已绑定的单聊文本，requestId 取平台 message_id。",
            )
        }
        _ => return Err(missing.into()),
    };
    let required: Vec<_> = fields.as_object().ok_or(missing)?.keys().collect();
    let tools = vec![
        json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":fields,"required":required,"additionalProperties":false}}),
        json!({"name":STATUS,"description":"按同一 requestId 仅查询本授权的请求状态。queued 只说明已排队。","inputSchema":{"type":"object","properties":{"requestId":id_spec},"required":["requestId"],"additionalProperties":false}}),
    ];
    rpc::serve(server, tools, |tool, args| {
        let operation = if tool == name {
            op
        } else if tool == STATUS {
            "status"
        } else {
            return Err(missing.into());
        };
        let _guard = ws.gate()?;
        let r = channel::receive(&ws, &token, operation, args)?;
        let receipt =
            Uuid::parse_str(r["receiptId"].as_str().ok_or(missing)?).map_err(|_| missing)?;
        let state = r["state"]
            .as_str()
            .filter(|x| matches!(*x, "pending" | "queued" | "dismissed"))
            .ok_or(missing)?;
        Ok(json!({"receiptId":receipt.to_string(),"state":state}))
    })
}
