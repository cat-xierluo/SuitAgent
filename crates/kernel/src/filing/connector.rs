//! Binding is configuration. A prepared ticket pins the actual service, so
//! switching profiles never redirects a confirmation or an earlier receipt.
use super::{
    checked, error, field, now, rpc, store, strict, Filing, Receipt, Reply, Workspace, MOCK,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Clone, Copy)]
pub(super) struct Binding {
    id: &'static str,
    pub service: &'static str,
    pub title: &'static str,
    arg: &'static str,
    check: &'static str,
    status: &'static str,
    receive: &'static str,
    inbox: &'static str,
}

const NATIVE: Binding = Binding {
    id: "native",
    service: MOCK,
    title: "演示律所 · 业务收案",
    arg: "",
    check: "",
    status: "",
    receive: "",
    inbox: "",
};
const OA: Binding = Binding {
    id: "demo",
    service: "suitagent.oa-demo/1",
    title: "模拟律所 A · 收案",
    arg: "number",
    check: "oa_check",
    status: "oa_status",
    receive: "oa_receive",
    inbox: "demo-oa-a.sqlite",
};
const PARTNER: Binding = Binding {
    id: "partner",
    service: "suitagent.oa-partner/1",
    title: "模拟律所 B · 业务登记",
    arg: "ticket",
    check: "intake_review",
    status: "intake_track",
    receive: "intake_receive",
    inbox: "demo-oa-b.sqlite",
};
const PROFILES: [Binding; 3] = [NATIVE, OA, PARTNER];

fn by_id(id: &str) -> Result<Binding, String> {
    PROFILES
        .into_iter()
        .find(|x| x.id == id)
        .ok_or_else(|| "未内置这个连接器".into())
}
pub(super) fn known(service: &str) -> bool {
    PROFILES.iter().any(|x| x.service == service)
}
fn config(ws: &Workspace) -> Result<(Connection, i64, Binding), String> {
    let c = store(ws, "demo-connector.sqlite", "binding")?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS binding(key INTEGER PRIMARY KEY CHECK(key=1),revision INTEGER NOT NULL,profile TEXT NOT NULL); INSERT OR IGNORE INTO binding VALUES(1,0,'native')").map_err(error)?;
    let (revision, id): (i64, String) = c
        .query_row(
            "SELECT revision,profile FROM binding WHERE key=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(error)?;
    Ok((c, revision, by_id(&id)?))
}
pub(super) fn active(ws: &Workspace) -> Result<(i64, Binding), String> {
    let (_, revision, current) = config(ws)?;
    Ok((revision, current))
}
fn summary(n: i64, current: Binding) -> Value {
    let available=PROFILES.iter().map(|x|json!({"id":x.id,"title":x.title,"service":x.service,"tools":x.tools().iter().map(|v|v["name"].clone()).collect::<Vec<_>>()})).collect::<Vec<_>>();
    json!({"revision":n,"profile":current.id,"profiles":available})
}
pub(crate) fn execute(ws: &Workspace, op: &str, p: &Value) -> Reply {
    if !ws.demo {
        return Err("模拟连接器只在演示工作区开放".into());
    }
    match op {
        "connector.get" => {
            strict(p, &[])?;
            let (_, n, current) = config(ws)?;
            Ok(summary(n, current))
        }
        "connector.probe" => {
            strict(p, &["profile"])?;
            by_id(field(p, "profile")?)?.probe(ws)
        }
        "connector.bind" => {
            strict(p, &["profile", "revision"])?;
            let profile = by_id(field(p, "profile")?)?;
            let (db, n, current) = config(ws)?;
            if p["revision"] != n {
                return Err("接入设置已变化，请重新核对".into());
            }
            if current.id == profile.id {
                return Ok(summary(n, current));
            }
            if profile.id != "native" {
                profile.probe(ws)?;
            }
            if db
                .execute(
                    "UPDATE binding SET revision=revision+1,profile=?1 WHERE key=1 AND revision=?2",
                    params![profile.id, n],
                )
                .map_err(error)?
                != 1
            {
                return Err("接入设置已变化".into());
            }
            Ok(summary(n + 1, profile))
        }
        _ => Err("未知的连接器操作".into()),
    }
}

impl Binding {
    fn tools(self) -> Vec<Value> {
        if self.id == "native" {
            return vec![];
        }
        let id = self.arg;
        let key = json!({"type":"object","additionalProperties":false,
            "properties":{(id):{"type":"string","enum":["17","18","19"]}},"required":[id]});
        let ticket = json!({"type":"object","additionalProperties":false,
            "properties":{(id):{"type":"string","format":"uuid"},"stamp":{"type":"string","pattern":"^sha256:[0-9a-f]{64}$"}},"required":[id,"stamp"]});
        vec![
            json!({"name":self.check,"description":"检查虚构清册缺项","inputSchema":key}),
            json!({"name":self.status,"description":"核对清册状态或按原号查回收件结果","inputSchema":{"type":"object","oneOf":[key,ticket]}}),
            json!({"name":self.receive,"description":"模拟收件，只接收办理标识及核对摘要","inputSchema":ticket}),
        ]
    }
    fn call(self, ws: &Workspace, calls: Vec<(String, Value)>, attempted: &mut bool) -> Reply {
        rpc::exchange(
            ws,
            self.id,
            self.service.into(),
            self.tools(),
            calls,
            attempted,
        )
    }
    fn probe(self, ws: &Workspace) -> Reply {
        if self.id == "native" {
            return Err("内置演练无需探测".into());
        }
        let mut calls = Vec::new();
        let mut expected = Vec::new();
        for n in ["17", "18", "19"] {
            let args = json!({(self.arg):n});
            calls.push((self.check.into(), args.clone()));
            calls.push((self.status.into(), args));
            expected.push(json!({"code":n,"missing":if n=="19"{vec!["案卷"]}else{vec![]}}));
            expected.push(json!({"code":n,"status":if n=="19"{"缺卷"}else{"待核对"}}));
        }
        let replies = self.call(ws, calls, &mut false)?;
        if replies != json!(expected) {
            return Err("模拟服务结果与核对样本不符".into());
        }
        let rows=expected.as_chunks::<2>().0.iter().map(|pair|json!({"code":pair[0]["code"],"missing":pair[0]["missing"],"status":pair[1]["status"]})).collect::<Vec<_>>();
        Ok(
            json!({"profile":self.id,"service":self.service,"transport":"stdio","protocol":"2025-11-25","rows":rows}),
        )
    }

    fn incoming(self, ws: &Workspace, name: &str, args: &Value) -> Reply {
        let id = checked(args, self.arg, 36)?;
        if matches!(id.as_str(), "17" | "18" | "19") && name != self.receive {
            strict(args, &[self.arg])?;
            if name == self.check {
                return Ok(json!({"code":id,"missing":if id=="19"{vec!["案卷"]}else{vec![]}}));
            }
            return Ok(json!({"code":id,"status":if id=="19"{"缺卷"}else{"待核对"}}));
        }
        strict(args, &[self.arg, "stamp"])?;
        let stamp = field(args, "stamp")?;
        if name == self.check
            || id.len() != 36
            || Uuid::parse_str(&id).is_err()
            || !stamp.strip_prefix("sha256:").is_some_and(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            })
        {
            return Err("办理标识与摘要无效".into());
        }
        let db = store(ws, self.inbox, "received")?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS received(id TEXT PRIMARY KEY,stamp TEXT NOT NULL,at TEXT NOT NULL)").map_err(error)?;
        if name == self.receive {
            db.execute(
                "INSERT OR IGNORE INTO received(id,stamp,at) VALUES(?1,?2,?3)",
                params![id, stamp, now()],
            )
            .map_err(error)?;
        }
        let at: String = db
            .query_row(
                "SELECT at FROM received WHERE id=?1 AND stamp=?2",
                params![id, stamp],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?
            .ok_or("未匹配到收件记录")?;
        let r = Receipt {
            number: format!("DEMO-{}", id.replace('-', "").to_uppercase()),
            filing_id: id,
            stamp: stamp.into(),
            service: self.service.into(),
            received_at: at,
        };
        serde_json::to_value(r).map_err(error)
    }
}

pub(super) fn receipt(
    ws: &Workspace,
    f: &Filing,
    submit: bool,
    attempted: &mut bool,
) -> Result<Receipt, String> {
    let binding = PROFILES
        .iter()
        .find(|x| x.service == f.snapshot.service && x.id != "native")
        .ok_or("目标已不可用，请核对原办理号")?;
    let args = json!({(binding.arg):f.filing_id,"stamp":f.stamp});
    let name = if submit {
        binding.receive
    } else {
        binding.status
    };
    let reply = binding.call(ws, vec![(name.to_string(), args)], attempted)?;
    let receipt: Receipt =
        serde_json::from_value(reply[0].clone()).map_err(|_| "无法识别收件回复")?;
    if !f.accepts(&receipt) {
        return Err("模拟回执与办理单不符".into());
    }
    Ok(receipt)
}

pub fn serve_oa(id: &str) -> Result<(), String> {
    let binding = by_id(id)?;
    if binding.id == "native"
        || std::env::var_os("SUITAGENT_HOME").is_none()
        || std::env::var_os("SUITAGENT_GRANT").is_some()
    {
        return Err("模拟连接器缺少隔离工作区".into());
    }
    let ws = Workspace::from_env(true, None)?;
    rpc::serve(binding.service, binding.tools(), |name, args| {
        binding.incoming(&ws, name, args)
    })
}
