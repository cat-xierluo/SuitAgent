use super::*;

const ID: &str = "demo-intake-check";

fn plan(ws: &Workspace, action: &str) -> Value {
    ws.desktop_extensions("plan", json!({"id":ID,"action":action}))
        .unwrap()
}
fn apply(ws: &Workspace, p: &Value) -> Reply {
    ws.desktop_extensions("apply", json!({"token":p["token"]}))
}
fn perform(ws: &Workspace, action: &str) {
    apply(ws, &plan(ws, action)).unwrap();
}
fn read(ws: &Workspace) -> Reply {
    ws.desktop_extensions("use", json!({"id":ID}))
}
fn import(ws: &Workspace, bundle: &str) -> Reply {
    ws.desktop_extensions("import", json!({"bundle":bundle}))
}
fn item(ws: &Workspace) -> Value {
    let catalog = ws.desktop_extensions("list", json!({})).unwrap();
    catalog["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == ID)
        .unwrap()
        .clone()
}
fn db(ws: &Workspace) -> Connection {
    Connection::open(ws.root.join("extensions-demo.sqlite")).unwrap()
}

#[test]
fn desktop_only_rejects_non_skill_and_untrusted_inputs() {
    let home = tempfile::tempdir().unwrap();
    let demo = Workspace::new(home.path().to_owned(), true, None).unwrap();
    let personal = Workspace::new(home.path().to_owned(), false, None).unwrap();
    assert!(!crate::is_operation("extensions.list"));
    assert_eq!(item(&personal)["installable"], false);
    assert!(personal
        .desktop_extensions("plan", json!({"action":"install","id":ID}))
        .is_err());
    for invalid in [
        json!({"id":"demo-inbox","action":"install"}),
        json!({"id":"demo-intake-kit","action":"install"}),
        json!({"id":ID,"action":"install","path":"SKILL.md"}),
        json!({"id":ID,"action":"install","version":"0.4.0"}),
        json!({"id":ID,"action":"execute"}),
        json!({"id":ID,"action":"install","permissions":["files.read"]}),
    ] {
        assert!(demo.desktop_extensions("plan", invalid).is_err());
    }
    for op in [
        "connector.test",
        "connector.authorize",
        "connector.bind",
        "plugin.install",
    ] {
        assert!(demo.desktop_extensions(op, json!({})).is_err());
    }
    let preview = plan(&demo, "install");
    assert!(apply(&personal, &preview).is_err());
    apply(&demo, &preview).unwrap();
    assert!(apply(&demo, &preview).is_err());
    perform(&demo, "enable");
    assert!(read(&personal).is_err());
    assert_eq!(item(&personal)["installed"], Value::Null);
}

#[test]
fn invalid_signature_expired_confirmation_and_replays_preserve_installed_version() {
    let home = tempfile::tempdir().unwrap();
    let ws = Workspace::new(home.path().to_owned(), true, None).unwrap();
    perform(&ws, "install");
    perform(&ws, "enable");
    let prev = read(&ws).unwrap();
    let stale = plan(&ws, "disable");
    import(&ws, LATEST).unwrap();
    assert!(apply(&ws, &stale).is_err());
    let p = plan(&ws, "update");
    db(&ws).execute("UPDATE preview SET expires=0", []).unwrap();
    assert!(apply(&ws, &p).is_err());
    let corrupted = LATEST.replace("草稿另列", "伪造说明");
    assert_ne!(corrupted, LATEST);
    for bad in [BASE, "{}", corrupted.as_str(), &"x".repeat(LIMIT + 1)] {
        assert!(import(&ws, bad).is_err());
        assert_eq!(read(&ws).unwrap(), prev);
    }
    assert_eq!(item(&ws)["canUpdate"], true);
    let conn = db(&ws);
    conn.execute("UPDATE seen SET hash='different' WHERE version='0.1.1'", [])
        .unwrap();
    assert!(import(&ws, LATEST).is_err());
    assert!(ws
        .desktop_extensions("plan", json!({"id":ID,"action":"update"}))
        .is_err());
    assert_eq!(read(&ws).unwrap(), prev);
}

#[test]
fn pin_update_restart_rollback_and_uninstall_are_scoped() {
    let home = tempfile::tempdir().unwrap();
    let reopen = || Workspace::new(home.path().to_owned(), true, None).unwrap();
    let ws = reopen();
    let other_home = tempfile::tempdir().unwrap();
    let other = Workspace::new(other_home.path().to_owned(), true, None).unwrap();
    perform(&other, "install");
    perform(&other, "enable");
    let original = read(&other).unwrap();
    assert_eq!(
        original["sha256"],
        digest(original["content"].as_str().unwrap())
    );
    import(&ws, LATEST).unwrap();
    let p = ws
        .desktop_extensions(
            "plan",
            json!({"id":ID,"action":"install","version":"0.1.0"}),
        )
        .unwrap();
    assert_eq!(p["sha256"], original["sha256"]);
    assert_eq!(p["commit"], Feed::parse(LATEST).unwrap().fingerprint);
    assert_ne!(p["sha256"], p["commit"]);
    apply(&ws, &p).unwrap();
    assert!(read(&ws).is_err());
    perform(&ws, "enable");
    assert_eq!(read(&ws).unwrap(), original);
    perform(&ws, "update");
    assert!(read(&ws).is_err());
    perform(&ws, "enable");
    drop(ws);
    let ws = reopen();
    assert_eq!(read(&ws).unwrap()["version"], "0.1.1");
    assert_eq!(item(&ws)["previous"], "0.1.0");
    perform(&ws, "rollback");
    assert!(read(&ws).is_err());
    perform(&ws, "enable");
    assert_eq!(read(&ws).unwrap(), original);
    let record = ws.root.join("示例历史.txt");
    std::fs::write(&record, "旧结果").unwrap();
    perform(&ws, "uninstall");
    assert!(read(&ws).is_err());
    assert_eq!(item(&ws)["installed"], Value::Null);
    assert_eq!(std::fs::read_to_string(&record).unwrap(), "旧结果");
    assert_eq!(read(&other).unwrap(), original);
    perform(&ws, "install");
    assert_eq!(item(&ws)["installed"], "0.1.1");
}

#[test]
fn altered_text_cannot_be_loaded_or_updated_but_can_be_removed() {
    let home = tempfile::tempdir().unwrap();
    let ws = Workspace::new(home.path().to_owned(), true, None).unwrap();
    perform(&ws, "install");
    perform(&ws, "enable");
    import(&ws, LATEST).unwrap();
    db(&ws)
        .execute(
            "UPDATE installed SET data=json_set(data,'$.current.content','modified')",
            [],
        )
        .unwrap();
    assert!(read(&ws).is_err());
    assert!(ws
        .desktop_extensions("plan", json!({"id":ID,"action":"update"}))
        .is_err());
    perform(&ws, "uninstall");
    assert!(item(&ws)["installed"].is_null());
}

#[test]
fn signed_payload_must_also_pass_host_policy() {
    let mut feed = Feed::parse(LATEST).unwrap();
    assert!(!feed.expired());
    let e = feed.entry(ID).unwrap().clone();
    feed.expires = 0;
    assert!(feed.blocked(&e, true).is_some());
    feed.expires = now() + 60;
    feed.min_client = "999.0.0".into();
    assert!(feed.blocked(&e, true).is_some());
    feed.packages[0].permissions.push("network".into());
    assert!(feed.check().is_err());
    feed.packages[0].permissions.clear();
    feed.packages[0].content.push('!');
    assert!(feed.check().is_err());
}

#[test]
fn interrupted_update_rolls_back_without_touching_the_old_document() {
    // Exit a child process after both SQL writes but before COMMIT. No Rust
    // destructors run, so reopening exercises SQLite recovery, not Drop.
    const CHILD: &str = "SUITAGENT_EXT_TEST_CHILD";
    if let Some(root) = std::env::var_os(CHILD) {
        let dir = std::path::PathBuf::from(root);
        let token = std::fs::read_to_string(dir.join("fixture.token")).unwrap();
        let mut conn = Connection::open(dir.join("demo/extensions-demo.sqlite")).unwrap();
        let tx = conn.transaction().unwrap();
        let catalog = execute(&tx, true, "apply", json!({"token":token})).unwrap();
        assert!(catalog["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == ID && item["installed"] == "0.1.1"));
        std::process::exit(86)
    }
    let home = tempfile::tempdir().unwrap();
    let ws = Workspace::new(home.path().to_owned(), true, None).unwrap();
    perform(&ws, "install");
    perform(&ws, "enable");
    import(&ws, LATEST).unwrap();
    let original = read(&ws).unwrap();
    let p = plan(&ws, "update");
    std::fs::write(
        home.path().join("fixture.token"),
        p["token"].as_str().unwrap(),
    )
    .unwrap();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "extensions::tests::interrupted_update_rolls_back_without_touching_the_old_document",
        ])
        .env(CHILD, home.path())
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(86));
    assert_eq!(read(&ws).unwrap(), original);
    assert_eq!(item(&ws)["canUpdate"], true);
    assert!(item(&ws)["previous"].is_null());
    perform(&ws, "update");
    assert_eq!(item(&ws)["installed"], "0.1.1");
}

#[test]
fn bundled_demo_contract_and_digest_are_local_and_consistent() {
    for (bundle, latest) in [(BASE, "0.1.0"), (LATEST, "0.1.1")] {
        let feed = Feed::parse(bundle).unwrap();
        assert_eq!(feed.source, "SuitAgent Demo");
        assert_eq!(feed.commit_id().len(), 64);
        let package = feed.package(ID, latest).unwrap();
        assert_eq!(package.commit, digest(&package.content));
        assert_eq!(feed.commit_id(), package.commit);
        assert!(package.content.contains("按清单逐项比对"));
        assert_eq!(package.content.contains("草稿另列"), latest == "0.1.1");
        assert_eq!(feed.entry(ID).unwrap()["name"], "材料清点练习");
        assert_eq!(feed.entry("demo-inbox").unwrap()["name"], "来件接口示例");
        assert_eq!(
            feed.entry("demo-intake-kit").unwrap()["name"],
            "清点组合示例"
        );
    }
}

#[test]
fn altered_document_and_seen_hash_together_still_fail_closed() {
    let home = tempfile::tempdir().unwrap();
    let ws = Workspace::new(home.path().to_owned(), true, None).unwrap();
    perform(&ws, "install");
    perform(&ws, "enable");
    let content = "tampered document";
    let hash = digest(content);
    let conn = db(&ws);
    conn.execute(
        "UPDATE seen SET hash=? WHERE id=? AND version='0.1.0'",
        params![hash, ID],
    )
    .unwrap();
    conn.execute("UPDATE installed SET data=json_set(data,'$.current.content',?,'$.current.sha256',?,'$.current.commit',?)", params![content, hash, hash]).unwrap();
    assert!(read(&ws).is_err());
    assert!(ws
        .desktop_extensions("plan", json!({"id":ID,"action":"enable"}))
        .is_err());
    perform(&ws, "uninstall");
}
