//! Workspace-local recommendations; never select a service or send a request.
use super::*;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Route {
    role_id: String,
    profile_id: String,
    profile_revision: u64,
    name: String,
    protocol: String,
    model: String,
}

fn list(c: &Connection, root: &Path) -> Reply {
    let revision: u64 = c
        .query_row(
            "SELECT revision FROM route_version WHERE singleton=1",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    let mut stmt = c
        .prepare("SELECT role,body FROM routes ORDER BY role")
        .map_err(error)?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(error)?;
    let mut routes = Vec::new();
    for row in rows {
        let (role, raw) = row.map_err(error)?;
        let route: Route = serde_json::from_str(&raw).map_err(|_| "岗位配置不可读。")?;
        if role != route.role_id || !matches!(role.as_str(), "manager" | "research" | "writer") {
            return Err("岗位配置不可读。".into());
        }
        let raw: Option<String> = c
            .query_row(
                "SELECT body FROM profiles WHERE id=?1",
                [&route.profile_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        let state = match raw {
            None => "removed",
            Some(raw) => {
                let profile = stored(raw)?;
                if profile.id != route.profile_id || profile.revision != route.profile_revision {
                    "changed"
                } else if profile.check_ready(root).is_err() {
                    "unavailable"
                } else {
                    "ready"
                }
            }
        };
        let mut value = serde_json::to_value(route).map_err(error)?;
        value["state"] = json!(state);
        routes.push(value);
    }
    Ok(json!({"revision": revision, "routes": routes}))
}

pub(super) fn execute(root: &Path, op: &str, p: &Value) -> Reply {
    let obj = p.as_object().ok_or("参数必须是对象。")?;
    if op == "connection.routes" {
        if !obj.is_empty() {
            return Err("读取岗位不接受额外字段。".into());
        }
        return list(&db(root)?, root);
    }
    if obj.keys().any(|k| {
        ![
            "revision",
            "roleId",
            "profileId",
            "profileRevision",
            "model",
            "confirm",
        ]
        .contains(&k.as_str())
    }) {
        return Err("岗位配置含未知字段。".into());
    }
    confirm(p)?;
    let revision = p
        .get("revision")
        .and_then(Value::as_u64)
        .ok_or("请核对岗位版本。")?;
    let role = p
        .get("roleId")
        .and_then(Value::as_str)
        .filter(|r| matches!(*r, "manager" | "research" | "writer"))
        .ok_or("请核对岗位。")?;
    let profile_id = p.get("profileId").ok_or("请选择服务或清除岗位。")?;
    let c = db(root)?;
    let tx = c.unchecked_transaction().map_err(error)?;
    let live: u64 = tx
        .query_row(
            "SELECT revision FROM route_version WHERE singleton=1",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    if live != revision {
        return Err("岗位配置已变化，请重新读取。".into());
    }
    if profile_id.is_null() {
        if obj.contains_key("profileRevision") || obj.contains_key("model") {
            return Err("清除岗位不接受服务版本或型号。".into());
        }
        tx.execute("DELETE FROM routes WHERE role=?1", [role])
            .map_err(error)?;
    } else {
        let id = profile_id
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("请核对服务。")?;
        let profile_revision = p
            .get("profileRevision")
            .and_then(Value::as_u64)
            .filter(|n| *n > 0)
            .ok_or("请核对服务版本。")?;
        let model = p
            .get("model")
            .and_then(Value::as_str)
            .ok_or("请核对型号。")?;
        let profile = current(&tx, &json!({"id":id,"revision":profile_revision}), false)?;
        profile.check_ready(root)?;
        if profile.harness() {
            if model != profile.model {
                return Err("本机助理仅能使用已配置的型号。".into());
            }
        } else {
            check_model(model, &profile.protocol)?;
            if model != profile.model && !profile.models.iter().any(|m| m == model) {
                return Err("请选择该服务的默认或已读取型号。".into());
            }
        }
        let route = Route {
            role_id: role.into(),
            profile_id: id.into(),
            profile_revision,
            name: profile.name,
            protocol: profile.protocol,
            model: model.into(),
        };
        tx.execute("INSERT INTO routes(role,body) VALUES(?1,?2) ON CONFLICT(role) DO UPDATE SET body=excluded.body", params![role, serde_json::to_string(&route).map_err(error)?]).map_err(error)?;
    }
    let next = revision
        .checked_add(1)
        .filter(|n| *n <= i64::MAX as u64)
        .ok_or("岗位版本超限。")?;
    tx.execute(
        "UPDATE route_version SET revision=?1 WHERE singleton=1",
        [next],
    )
    .map_err(error)?;
    tx.commit().map_err(error)?;
    list(&c, root)
}
