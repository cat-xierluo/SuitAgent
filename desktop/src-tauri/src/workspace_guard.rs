use serde_json::Value;
use suitagent_kernel::{Identity, Reply, Workspace};

// This bridge is deliberately limited to the connection workflow. It does not
// expand the operations available to the desktop owner.
fn allowed(op: &str) -> bool {
    matches!(
        op,
        "connection.list"
            | "connection.discover"
            | "connection.test"
            | "connection.version"
            | "connection.update.inspect"
            | "connection.inspect"
            | "connection.models"
            | "connection.save"
            | "connection.remove"
            | "connection.select"
            | "connection.route"
            | "connection.routes"
            | "connection.preview"
            | "connection.generate"
            | "connection.dismiss"
            | "matter.create"
            | "matter.get"
            | "receipt.get"
            | "file.import"
            | "file.intake"
            | "agent.assign"
            | "agent.list"
            | "agent.roles"
            | "agent.run"
            | "agent.review"
            | "agent.history"
            | "agent.export"
            | "agent.models"
            | "agent.preview"
            | "agent.generate"
            | "agent.correction.inspect"
            | "agent.correction.rebind"
            | "agent.correction.record"
            | "doc.stat"
            | "file.excerpt"
            | "file.list"
            | "file.read"
    )
}

pub(crate) fn call(ws: &Workspace, demo: bool, expected: &str, op: &str, params: Value) -> Reply {
    if expected.is_empty() || ws.demo != demo || ws.root.to_str() != Some(expected) {
        return Err("工作区来源不匹配，请重新核对；操作未执行。".into());
    }
    if op == "scope.probe" {
        return Ok(serde_json::json!({"protocol": 1}));
    }
    if !allowed(op) {
        return Err("此工作区操作不受支持。".into());
    }
    ws.call(&Identity::Owner, op, params)
}

pub(crate) fn completed_rejection(ws: &Workspace, op: &str, error: String) -> Reply {
    if op == "agent.assign" {
        Ok(
            serde_json::json!({"workspace": ws.root, "demo": ws.demo, "completed": true, "rejected": error}),
        )
    } else {
        Err(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn version_reference_does_not_enable_an_updater_or_arbitrary_command() {
        assert!(allowed("connection.version"));
        assert!(allowed("connection.update.inspect"));
        assert!(!allowed("connection.update.install"));
        assert!(!allowed("connection.update.run"));
    }

    #[test]
    fn version_reference_preserves_kernel_approval_and_profile_binding() {
        let root = std::env::temp_dir().join(format!(
            "workspace-version-reference-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let ws = Workspace::new(root.join("home"), false, None).unwrap();
        let expected = ws.root.to_str().unwrap();
        let profile = ws
            .call(
                &Identity::Owner,
                "connection.save",
                json!({
                    "kind":"api","name":"fictional","preset":"custom","protocol":"chat",
                    "baseUrl":"http://127.0.0.1:12345/v1","keyMode":"none","model":"fictional-model"
                }),
            )
            .unwrap();
        for op in ["connection.version", "connection.update.inspect"] {
            for confirm in [None, Some(false)] {
                let mut params = json!({"id":profile["id"],"revision":profile["revision"]});
                if let Some(confirm) = confirm {
                    params["confirm"] = json!(confirm);
                }
                let error = call(&ws, false, expected, op, params).unwrap_err();
                assert!(error.contains("本人确认"), "{op}: {error}");
            }
            for (id, revision) in [
                (json!("fictional-other"), profile["revision"].clone()),
                (
                    profile["id"].clone(),
                    json!(profile["revision"].as_u64().unwrap() + 1),
                ),
            ] {
                let error = call(
                    &ws,
                    false,
                    expected,
                    op,
                    json!({"id":id,"revision":revision,"confirm":true}),
                )
                .unwrap_err();
                assert!(error.contains("连接已修改或移除"), "{op}: {error}");
            }
            let error = call(
                &ws,
                false,
                expected,
                op,
                json!({
                    "id":profile["id"],"revision":profile["revision"],"confirm":true
                }),
            )
            .unwrap_err();
            assert!(error.contains("本机助理"), "{op}: {error}");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn wrong_root_and_mode_reject_before_business_call() {
        let root = std::env::temp_dir().join(format!(
            "workspace-guard-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let a = Workspace::new(root.join("a"), false, None).unwrap();
        let b = Workspace::new(root.join("b"), false, None).unwrap();
        let a_name = a.root.to_str().unwrap();
        for op in [
            "connection.list",
            "connection.discover",
            "connection.test",
            "connection.version",
            "connection.update.inspect",
            "connection.preview",
            "connection.generate",
            "connection.dismiss",
            "matter.create",
            "receipt.get",
            "file.intake",
            "file.import",
            "agent.assign",
            "agent.list",
        ] {
            assert!(call(&b, false, a_name, op, json!({})).is_err(), "{op}");
        }
        assert!(call(&a, true, a_name, "connection.list", json!({})).is_err());
        assert!(call(&a, false, "", "connection.list", json!({})).is_err());
        assert_eq!(
            call(&a, false, a_name, "scope.probe", json!({})).unwrap()["protocol"],
            1
        );
        assert!(call(&a, false, a_name, "workspace.reveal", json!({})).is_err());
        assert!(!a.root.join("connections.sqlite").exists());
        assert!(!b.root.join("connections.sqlite").exists());
        assert!(!b.root.join("workspace-writer.sqlite").exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn cloned_equal_profiles_do_not_defeat_root_check() {
        let root = std::env::temp_dir().join(format!(
            "workspace-cloned-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let a = Workspace::new(root.join("a"), false, None).unwrap();
        let b = Workspace::new(root.join("b"), false, None).unwrap();
        let saved = a.call(&Identity::Owner, "connection.save", json!({"kind":"api", "name":"fictional", "preset":"custom", "protocol":"chat", "baseUrl":"http://127.0.0.1:12345/v1", "keyMode":"none", "model":""})).unwrap();
        std::fs::copy(
            a.root.join("connections.sqlite"),
            b.root.join("connections.sqlite"),
        )
        .unwrap();
        let before = std::fs::read(b.root.join("connections.sqlite")).unwrap();
        for op in [
            "connection.list",
            "connection.discover",
            "connection.test",
            "connection.version",
            "connection.update.inspect",
            "connection.preview",
            "connection.generate",
            "connection.dismiss",
            "matter.create",
            "receipt.get",
            "file.intake",
            "file.import",
            "agent.assign",
            "agent.list",
        ] {
            let error = call(
                &b,
                false,
                a.root.to_str().unwrap(),
                op,
                json!({"id":saved["id"], "revision":saved["revision"]}),
            )
            .unwrap_err();
            assert!(error.contains("工作区来源不匹配"), "{op}: {error}");
        }
        assert_eq!(
            before,
            std::fs::read(b.root.join("connections.sqlite")).unwrap()
        );
        let a_read = call(
            &a,
            false,
            a.root.to_str().unwrap(),
            "connection.list",
            json!({}),
        )
        .unwrap();
        let b_read = call(
            &b,
            false,
            b.root.to_str().unwrap(),
            "connection.list",
            json!({}),
        )
        .unwrap();
        assert_eq!(a_read["profiles"][0]["id"], b_read["profiles"][0]["id"]);
        assert_eq!(
            a_read["profiles"][0]["revision"],
            b_read["profiles"][0]["revision"]
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn completed_assignment_rejection_is_bound_to_actual_workspace() {
        let root = std::env::temp_dir().join(format!(
            "workspace-rejected-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let ws = Workspace::new(root.join("home"), false, None).unwrap();
        let m = ws.call(&Identity::Owner, "matter.create", json!({"name":"虚构案","kind":"非诉","client":"虚构甲","branchName":"咨询","requestId":"create"})).unwrap();
        let changed = ws.call(&Identity::Owner, "matter.update", json!({"id":m["id"],"revision":m["revision"],"name":"虚构案更新","requestId":"update"})).unwrap();
        assert_ne!(changed["revision"], m["revision"]);
        let error = call(&ws, false, ws.root.to_str().unwrap(), "agent.assign", json!({"id":m["id"],"branchId":m["branches"][0]["id"],"roleId":"research","prompt":"虚构交办","requestId":"same-request","expectedMatterRevision":m["revision"]})).unwrap_err();
        let reply = completed_rejection(&ws, "agent.assign", error).unwrap();
        assert_eq!(reply["workspace"], ws.root.to_str().unwrap());
        assert_eq!(reply["demo"], false);
        assert_eq!(reply["completed"], true);
        assert!(reply["rejected"]
            .as_str()
            .is_some_and(|value| !value.is_empty()));
        assert!(reply.get("result").is_none());
        let tasks = call(
            &ws,
            false,
            ws.root.to_str().unwrap(),
            "agent.list",
            json!({"id":m["id"]}),
        )
        .unwrap();
        assert_eq!(tasks["tasks"].as_array().unwrap().len(), 0);
        assert!(completed_rejection(&ws, "connection.test", "fictional".into()).is_err());
        let _ = std::fs::remove_dir_all(root);
    }
}
