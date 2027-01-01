use super::*;
#[test]
fn pasted_endpoints_are_normalized_offline() {
    for (input, prefix, protocol) in [
        ("https://example.org", "https://example.org/v1", "chat"),
        (
            "https://example.org/relay/v1/responses/",
            "https://example.org/relay/v1",
            "responses",
        ),
        (
            "http://localhost:3425/v1/chat/completions",
            "http://127.0.0.1:3425/v1",
            "chat",
        ),
        (
            "https://api.anthropic.com/v1/messages",
            "https://api.anthropic.com/v1",
            "anthropic",
        ),
        (
            "https://generativelanguage.googleapis.com/v1beta/models/sample:generateContent",
            "https://generativelanguage.googleapis.com/v1beta",
            "gemini",
        ),
        (
            "https://example.org/proxy/models",
            "https://example.org/proxy",
            "chat",
        ),
    ] {
        let v = endpoint::inspect(&json!({"baseUrl":input})).unwrap();
        assert_eq!(v["baseUrl"], prefix);
        assert_eq!(v["protocol"], protocol);
    }
    for url in [
        "ftp://example.org",
        "http://example.org",
        "http://localhost.invalid:18081",
        "http://127.1",
        "https://example.org?key=hidden",
        "http://user@localhost",
        "https://example.org/%2e%2e",
        "http://[::1]/a/../b",
        "http://127.0.0.1:0",
        "https://example.org/#secret",
    ] {
        assert!(endpoint::inspect(&json!({"baseUrl":url})).is_err(), "{url}");
    }
}

fn workspace() -> (tempfile::TempDir, Workspace) {
    let tmp = tempfile::tempdir().unwrap();
    let ws = Workspace::new(tmp.path().join("suite"), false, None).unwrap();
    (tmp, ws)
}

#[test]
fn two_homes_share_the_canonical_workspace_lock() {
    let (tmp, ws) = workspace();
    let other = Workspace::new(tmp.path().join("other"), false, Some(ws.root.clone())).unwrap();
    let held = ws.gate().unwrap();
    let competing = Connection::open(other.root.join("workspace-writer.sqlite")).unwrap();
    competing.busy_timeout(Duration::from_millis(30)).unwrap();
    let e = competing.execute_batch("BEGIN IMMEDIATE").unwrap_err();
    assert_eq!(
        e.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy)
    );
    drop(held);
    let _active = other.gate().unwrap();
}

#[test]
fn removal_failure_keeps_the_key_and_credential_rotation_is_explicit() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let fake = format!("fake-{}", unique());
    let config = json!({"name":"会话服务","kind":"api","baseUrl":"https://example.invalid/v1","model":"demo","keyMode":"session","key":fake,"protocol":"chat"});
    let mut bad = config.clone();
    bad["model"] = json!(fake);
    assert!(call("connection.save", bad).is_err());
    let p = call("connection.save", config).unwrap();
    let id = p["id"].as_str().unwrap();
    let c = db(&ws.root).unwrap();
    let old = current(&c, &p, false).unwrap();
    assert!(p["hasKey"] == true && p["keyState"] == "session");
    let mut edit = json!({"id":id,"revision":1,"kind":"api","keyMode":"session","protocol":"chat","model":"demo","name":"变更","baseUrl":"https://other.invalid/v1"});
    assert!(call("connection.save", edit.clone()).is_err());
    assert!(call(
        "connection.select",
        json!({"id":id,"revision":1,"model":fake})
    )
    .is_err());
    assert!(!call("connection.list", json!({}))
        .unwrap()
        .to_string()
        .contains(&fake));
    edit["key"] = json!(format!("another-{}", unique()));
    let rotated = call("connection.save", edit).unwrap();
    assert_eq!(rotated["revision"], 2);
    assert!(!vault::session_has(&old.slot(&ws.root)));
    let slot = current(&c, &rotated, false).unwrap().slot(&ws.root);
    c.execute_batch(
        "CREATE TRIGGER veto BEFORE DELETE ON profiles BEGIN SELECT RAISE(ABORT,'test veto'); END;",
    )
    .unwrap();
    let remove = json!({"id":id,"revision":2,"confirm":true});
    assert!(call("connection.remove", remove.clone()).is_err());
    assert!(vault::session_has(&slot));
    assert!(current(&c, &rotated, false).is_ok());
    c.execute_batch("DROP TRIGGER veto").unwrap();
    assert!(call(
        "connection.remove",
        json!({"id":id,"revision":1,"confirm":true})
    )
    .is_err());
    assert!(vault::session_has(&slot));
    call("connection.remove", remove).unwrap();
    assert!(!vault::session_has(&slot));
    assert!(!std::fs::read(ws.root.join("connections.sqlite"))
        .unwrap()
        .windows(fake.len())
        .any(|x| x == fake.as_bytes()));
}

// The server never leaves loopback and never reads a real provider secret.
fn serve_once(body: Value) -> (String, std::thread::JoinHandle<String>) {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        time::Instant,
    };
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let handle = std::thread::spawn(move || {
        let start = Instant::now();
        let mut socket = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock
                        && start.elapsed() < Duration::from_secs(12) =>
                {
                    std::thread::sleep(Duration::from_millis(5))
                }
                Err(e) => panic!("fixture did not receive request: {e}"),
            }
        };
        socket.set_nonblocking(false).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut reader = BufReader::new(&socket);
        let mut request = String::new();
        while !request.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut request).unwrap() > 0 && request.len() < 65536);
        }
        let len = request
            .lines()
            .find_map(|s| {
                s.to_ascii_lowercase()
                    .strip_prefix("content-length:")?
                    .trim()
                    .parse::<usize>()
                    .ok()
            })
            .unwrap_or(0);
        assert!(len < 8192);
        let mut bytes = vec![0u8; len];
        reader.read_exact(&mut bytes).unwrap();
        let body = body.to_string();
        write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
        request + &String::from_utf8(bytes).unwrap()
    });
    (url, handle)
}

#[test]
fn retired_model_selection_is_bound_to_the_unchanged_session_credential() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let (url, server) = serve_once(json!({
        "data": [
            {"id": "active-model", "lifecycle": "active"},
            {"id": "retired-model", "lifecycle": "retired"}
        ],
        "has_more": false
    }));
    let key = format!("fictional-{}", unique());
    let p = call(
        "connection.save",
        json!({
            "kind": "api", "name": "虚构目录", "baseUrl": url,
            "protocol": "anthropic", "keyMode": "session", "key": key, "model": "active-model"
        }),
    )
    .unwrap();
    let directory = call(
        "connection.models",
        json!({
            "id": p["id"], "revision": p["revision"], "confirm": true
        }),
    )
    .unwrap();
    let request = server.join().unwrap();
    assert!(request.starts_with("GET /v1/models HTTP/"));
    assert_eq!(directory["modelLifecycle"]["retired-model"], "retired");
    let read_at = directory["modelsReadAt"].as_str().unwrap();
    assert!(read_at.ends_with('Z'));
    assert!(chrono::DateTime::parse_from_rfc3339(read_at).is_ok());

    let mut edit = json!({
        "id": directory["id"], "revision": directory["revision"], "kind": "api",
        "name": "虚构目录", "baseUrl": url, "protocol": "anthropic",
        "keyMode": "session", "model": "retired-model"
    });
    assert!(call("connection.save", edit.clone()).is_err());
    let saved = call("connection.list", json!({})).unwrap();
    assert_eq!(saved["profiles"][0], directory);
    assert!(!saved.to_string().contains(&key));
    let c = db(&ws.root).unwrap();
    let original = current(&c, &directory, false).unwrap();
    assert!(vault::session_has(&original.slot(&ws.root)));
    // Session loss does not make the historical directory time a current entitlement.
    vault::remove("session", &original.slot(&ws.root)).unwrap();
    let missing = call("connection.list", json!({})).unwrap();
    assert_eq!(missing["profiles"][0]["keyState"], "missing");
    assert_eq!(missing["profiles"][0]["status"], "saved");
    assert_eq!(
        missing["profiles"][0]["modelsReadAt"],
        directory["modelsReadAt"]
    );
    assert!(call(
        "connection.models",
        json!({"id": directory["id"], "revision": directory["revision"], "confirm": true}),
    )
    .is_err());
    assert_eq!(call("connection.list", json!({})).unwrap(), missing);
    edit["key"] = json!(format!("fictional-{}", unique()));
    let changed = call("connection.save", edit).unwrap();
    assert_eq!(changed["model"], "retired-model");
    assert_eq!(changed["models"], json!([]));
    assert!(changed.get("modelLifecycle").is_none());
    assert!(changed.get("modelsReadAt").is_none());
    assert_eq!(changed["status"], "saved");
    assert!(!vault::session_has(&original.slot(&ws.root)));
    call(
        "connection.remove",
        json!({
            "id": changed["id"], "revision": changed["revision"], "confirm": true
        }),
    )
    .unwrap();
}

#[test]
fn four_session_credentials_only_travel_in_the_right_headers() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    for (protocol, path, auth, response) in [
        (
            "chat",
            "chat/completions",
            "authorization: Bearer ",
            json!({"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}),
        ),
        (
            "responses",
            "responses",
            "authorization: Bearer ",
            json!({"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}),
        ),
        (
            "anthropic",
            "messages",
            "x-api-key: ",
            json!({"stop_reason":"end_turn","content":[{"type":"text","text":"OK"}]}),
        ),
        (
            "gemini",
            "models/sample:generateContent",
            "x-goog-api-key: ",
            json!({"candidates":[{"content":{"parts":[{"text":"OK"}]},"finishReason":"STOP"}]}),
        ),
    ] {
        let (url, server) = serve_once(response);
        let key = format!("fictional-{}", unique());
        let p=call("connection.save",json!({"kind":"api","name":protocol,"baseUrl":url,"keyMode":"session","key":key,"protocol":protocol,"model":"sample"})).unwrap();
        assert!(!p.to_string().contains(&key));
        let res = call(
            "connection.test",
            json!({"id":p["id"],"revision":p["revision"],"confirm":true}),
        )
        .unwrap();
        assert_eq!(res["status"], "verified");
        let request = server.join().unwrap();
        assert!(request.starts_with(&format!("POST /v1/{path} HTTP/")));
        assert_eq!(request.matches(&key).count(), 1);
        assert!(request
            .lines()
            .any(|l| l.eq_ignore_ascii_case(&format!("{auth}{key}"))));
        assert!(!request.contains("青禾"));
        assert!(!res.to_string().contains(&key));
        let raw = std::fs::read(ws.root.join("connections.sqlite")).unwrap();
        assert!(!raw.windows(key.len()).any(|x| x == key.as_bytes()));
        call(
            "connection.remove",
            json!({"id":p["id"],"revision":res["revision"],"confirm":true}),
        )
        .unwrap();
    }
}
#[test]
fn never_persist_an_echoed_key_including_json_escapes() {
    let (_tmp, ws) = workspace();
    let key = format!("test-\"-{}", unique());
    let (url, handle) =
        serve_once(json!({"data":[{"id":"harmless"}],"extra":format!("Echo {key}")}));
    let p = ws
        .call(
            &Identity::Owner,
            "connection.save",
            json!({"name":"会话","kind":"api","baseUrl":url,"keyMode":"session","key":key}),
        )
        .unwrap();
    let e = ws
        .call(
            &Identity::Owner,
            "connection.models",
            json!({"id":p["id"],"revision":1,"confirm":true}),
        )
        .unwrap_err();
    assert!(e.contains("认证内容") && !e.contains(&key));
    handle.join().unwrap();
    assert_eq!(list(&ws.root).unwrap()["profiles"][0], p);
    ws.call(
        &Identity::Owner,
        "connection.remove",
        json!({"id":p["id"],"revision":1,"confirm":true}),
    )
    .unwrap();
}

fn route_call(ws: &Workspace, who: &Identity, op: &str, p: Value) -> Reply {
    dispatch(ws, who, op, p, ws.gate().unwrap())
}

#[test]
fn routing_is_scoped_versioned_and_never_follows_changes() {
    let (_tmp, ws) = workspace();
    let (_other_tmp, other) = workspace();
    let owner = Identity::Owner;
    let call = |op, p| route_call(&ws, &owner, op, p);
    let profile = ws.call(&owner, "connection.save", json!({"kind":"api","name":"虚构服务","baseUrl":"http://127.0.0.1:12345/v1","keyMode":"none","protocol":"chat","model":"first"})).unwrap();
    let c = db(&ws.root).unwrap();
    let mut stored_profile = current(&c, &profile, false).unwrap();
    stored_profile.models = vec!["first".into(), "second".into()];
    save_row(&c, &mut stored_profile).unwrap();
    let r = json!({"revision":0,"roleId":"research","profileId":profile["id"],"profileRevision":2,"model":"second","confirm":true});
    assert_eq!(
        call("connection.routes", json!({})).unwrap(),
        json!({"revision":0,"routes":[]})
    );
    assert!(route_call(
        &ws,
        &Identity::Delegated("fictional".into()),
        "connection.routes",
        json!({})
    )
    .is_err());
    assert!(call("connection.route", json!({"revision":0,"roleId":"research","profileId":profile["id"],"profileRevision":2,"model":"other","confirm":true})).is_err());
    assert!(call(
        "connection.route",
        json!({"revision":0,"roleId":"research","profileId":null,"model":"first","confirm":true})
    )
    .is_err());
    let selected = call("connection.route", r.clone()).unwrap();
    assert_eq!(selected["routes"][0]["state"], "ready");
    assert_eq!(selected["routes"][0]["model"], "second");
    assert!(call("connection.route", r).is_err());
    assert_eq!(
        route_call(&other, &owner, "connection.routes", json!({})).unwrap()["routes"],
        json!([])
    );
    assert!(route_call(&other, &owner, "connection.route", json!({"revision":0,"roleId":"writer","profileId":profile["id"],"profileRevision":2,"model":"first","confirm":true})).is_err());
    ws.call(
        &owner,
        "connection.select",
        json!({"id":profile["id"],"revision":2,"model":"second"}),
    )
    .unwrap();
    assert_eq!(
        call("connection.routes", json!({})).unwrap()["routes"][0]["state"],
        "changed"
    );
    ws.call(
        &owner,
        "connection.remove",
        json!({"id":profile["id"],"revision":3,"confirm":true}),
    )
    .unwrap();
    let removed = call("connection.routes", json!({})).unwrap();
    assert_eq!(removed["routes"][0]["state"], "removed");
    assert_eq!(removed["routes"][0]["model"], "second");
    assert_eq!(
        call(
            "connection.route",
            json!({"revision":1,"roleId":"research","profileId":null,"confirm":true})
        )
        .unwrap(),
        json!({"revision":2,"routes":[]})
    );
}

#[test]
fn override_is_bound_to_approval_and_actual_local_request() {
    let tmp = tempfile::tempdir().unwrap();
    let ws = Workspace::new(tmp.path().join("suite"), true, None).unwrap();
    let owner = Identity::Owner;
    let call = |op, p| ws.call(&owner, op, p);
    let (url, server) = serve_once(
        json!({"model":"second","choices":[{"message":{"content":"虚构答复"},"finish_reason":"stop"}]}),
    );
    let profile = call("connection.save", json!({"kind":"api","name":"虚构服务","baseUrl":url,"keyMode":"none","protocol":"chat","model":"first"})).unwrap();
    let c = db(&ws.root).unwrap();
    let mut p = current(&c, &profile, false).unwrap();
    p.models = vec!["first".into(), "second".into()];
    save_row(&c, &mut p).unwrap();
    let matters = call("matter.list", json!({})).unwrap();
    let matter = &matters[0];
    let task = call("agent.assign", json!({"id":matter["id"],"branchId":matter["branches"][0]["id"],"roleId":"research","requestId":"fictional-routing-test","prompt":"核查虚构材料"})).unwrap();
    let args = json!({"id":task["id"],"taskId":task["taskId"],"revision":task["revision"],"connectionId":p.id,"connectionRevision":p.revision,"modelOverride":"second"});
    let preview = call("connection.preview", args.clone()).unwrap();
    assert_eq!(preview["model"], "second");
    let mut send = args.clone();
    send["approvalId"] = preview["approvalId"].clone();
    send["sourceStamp"] = preview["sourceStamp"].clone();
    send["confirm"] = json!(true);
    let mut altered = send.clone();
    altered["modelOverride"] = json!("first");
    assert!(call("connection.generate", altered).is_err());
    let mut omitted = send.clone();
    omitted.as_object_mut().unwrap().remove("modelOverride");
    assert!(call("connection.generate", omitted).is_err());
    let result = call("connection.generate", send).unwrap();
    assert_eq!(result["status"], "review");
    let request = server.join().unwrap();
    assert!(request.contains("\"model\":\"second\""));
    assert_eq!(
        current(
            &db(&ws.root).unwrap(),
            &json!({"id":p.id,"revision":p.revision}),
            false
        )
        .unwrap()
        .model,
        "first"
    );
}

#[test]
fn multiple_roles_survive_reopen_and_unavailable_credentials_do_not_fallback() {
    let (tmp, ws) = workspace();
    let owner = Identity::Owner;
    let profile = ws.call(&owner, "connection.save", json!({"kind":"api","name":"虚构服务","baseUrl":"https://example.invalid/v1","keyMode":"session","key":"fictional-session-secret","protocol":"chat","model":"alpha"})).unwrap();
    let c = db(&ws.root).unwrap();
    let mut p = current(&c, &profile, false).unwrap();
    p.models = vec!["alpha".into(), "beta".into()];
    save_row(&c, &mut p).unwrap();
    let select = |role, revision, model| {
        route_call(
            &ws,
            &owner,
            "connection.route",
            json!({"revision":revision,"roleId":role,"profileId":p.id,"profileRevision":p.revision,"model":model,"confirm":true}),
        )
    };
    select("manager", 0, "alpha").unwrap();
    select("writer", 1, "beta").unwrap();
    let reopened = Workspace::new(tmp.path().join("suite"), false, None).unwrap();
    let routes = route_call(&reopened, &owner, "connection.routes", json!({})).unwrap();
    assert_eq!(routes["revision"], 2);
    assert_eq!(routes["routes"][0]["model"], "alpha");
    assert_eq!(routes["routes"][1]["model"], "beta");
    assert!(routes["routes"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["state"] == "ready"));
    vault::remove("session", &p.slot(&ws.root)).unwrap();
    let routes = route_call(&reopened, &owner, "connection.routes", json!({})).unwrap();
    assert!(routes["routes"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["state"] == "unavailable"));
    assert_eq!(routes["routes"][1]["model"], "beta");
    assert_eq!(
        current(&c, &json!({"id":p.id,"revision":p.revision}), false)
            .unwrap()
            .model,
        "alpha"
    );
}

#[test]
fn legacy_directory_does_not_infer_acquisition_time_from_other_profile_fields() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let saved = call(
        "connection.save",
        json!({"kind":"api","name":"虚构目录","baseUrl":"http://127.0.0.1:18881/v1",
            "protocol":"chat","keyMode":"none","model":"manual-model",
            "modelsReadAt":"2000-01-01T00:00:00.000Z"}),
    )
    .unwrap();
    assert!(saved.get("modelsReadAt").is_none());
    // A pre-existing directory from the old stored profile schema has no date.
    let c = db(&ws.root).unwrap();
    let mut legacy = current(&c, &saved, false).unwrap();
    legacy.models = vec!["historical-model".into()];
    legacy.status = "verified".into();
    legacy.verified_at = Some("2026-12-01T00:00:00Z".into());
    save_row(&c, &mut legacy).unwrap();
    let raw = serde_json::to_string(&legacy).unwrap();
    assert!(!raw.contains("modelsReadAt"));
    assert!(stored(raw).unwrap().models_read_at.is_none());
    let reopened = call("connection.list", json!({})).unwrap();
    let profile = &reopened["profiles"][0];
    assert_eq!(profile["verifiedAt"], "2026-12-01T00:00:00Z");
    assert_eq!(profile["models"], json!(["historical-model"]));
    assert!(profile.get("modelsReadAt").is_none());
}

#[test]
fn kimi_catalog_declared_capabilities_survive_readback() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let saved = call("connection.save", json!({
        "kind":"api","name":"虚构标准目录","baseUrl":"https://api.moonshot.cn/v1",
        "protocol":"chat","preset":"kimi","keyMode":"session","key":"fictional-test-key","model":"manual"
    })).unwrap();
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &saved, false).unwrap();
    let directory = endpoint::list_pages(&profile, |url, _| {
        // Pure synthetic response, never open the URL.
        assert_eq!(url.as_str(), "https://api.moonshot.cn/v1/models");
        Ok(json!({"object":"list","data":[
            {"object":"model","id":"fictional-model","context_length":64000,
             "supports_image_in":false,"supports_video_in":true},
            {"object":"model","id":"unknown-model","supports_reasoning":false},
            {"object":"model","id":"no-metadata"}
        ]}))
    })
    .unwrap();
    profile.apply_directory(directory);
    save_row(&c, &mut profile).unwrap();
    let read = call("connection.list", json!({})).unwrap();
    let current = &read["profiles"][0];
    assert_eq!(
        current["models"],
        json!(["fictional-model", "unknown-model", "no-metadata"])
    );
    assert_eq!(current["model"], "manual");
    assert!(current["modelsReadAt"].is_string());
    assert_eq!(
        current["modelCapabilities"],
        json!({
            "fictional-model":{"contextWindow":64000,"supportsImageInput":false,"supportsVideoInput":true},
            "unknown-model":{"supportsReasoning":false}
        })
    );
}

#[test]
fn kimi_catalog_scope_and_pagination_are_conservative() {
    let mut profile = Profile {
        kind: "api".into(),
        base_url: "https://api.moonshot.cn/v1".into(),
        protocol: "chat".into(),
        ..Default::default()
    };
    let page = json!({"object":"list","data":[
        {"object":"model","id":"fictional-model","supports_image_in":false,
         "context_length":64000},
        {"object":"model","id":"next-id","supports_reasoning":true}
    ],"has_more":true,"last_id":"next-id"});
    let next = json!({"object":"list","data":[
        {"object":"model","id":"fictional-model","supports_video_in":false},
        {"object":"model","id":"next-id","supports_reasoning":true}
    ],"has_more":false});
    let mut seen = 0;
    let directory = endpoint::list_pages(&profile, |url, _| {
        seen += 1;
        match seen {
            1 => {
                assert_eq!(url.as_str(), "https://api.moonshot.cn/v1/models");
                Ok(page.clone())
            }
            2 => {
                assert_eq!(
                    url.as_str(),
                    "https://api.moonshot.cn/v1/models?after=next-id"
                );
                Ok(next.clone())
            }
            _ => panic!("unexpected page"),
        }
    })
    .unwrap();
    assert_eq!(seen, 2);
    assert_eq!(
        serde_json::to_value(&directory.capabilities).unwrap(),
        json!({
            "fictional-model":{"supportsImageInput":false,"supportsVideoInput":false,"contextWindow":64000},
            "next-id":{"supportsReasoning":true}
        })
    );
    let bad_page = |value: Value| {
        json!({"object":"list","data":[{"object":"model","id":"fictional-model",
            "supports_image_in":value}],"has_more":false})
    };
    for invalid in [json!(true), json!("false"), json!(0)] {
        let mut seen = false;
        let rejected = endpoint::list_pages(&profile, |_, _| {
            if seen {
                Ok(bad_page(invalid.clone()))
            } else {
                seen = true;
                Ok(page.clone())
            }
        });
        assert!(rejected.is_err());
    }
    for value in [
        json!(0),
        json!(-1),
        json!(1.25),
        json!(9_007_199_254_740_992_u64),
    ] {
        assert!(
            endpoint::list_pages(&profile, |_, _| Ok(json!({"object":"list","data":[
                {"object":"model","id":"fictional-model","context_length":value}
            ]})))
            .is_err()
        );
    }
    for malformed in [
        json!({"data":[{"id":"fictional-model","supports_image_in":true}]}),
        json!({"object":"list","data":[{"id":"fictional-model","supports_image_in":true}]}),
        json!({"object":"list","data":[{"object":"model","name":"fictional-model","supports_image_in":true}]}),
        json!({"object":"list","data":[{"object":"model","id":"fictional-model","supports_image_in":null}]}),
    ] {
        let got = endpoint::list_pages(&profile, |_, _| Ok(malformed.clone())).unwrap();
        assert!(got.capabilities.is_empty());
    }
    for (base, protocol) in [
        ("https://api.moonshot.cn:8443/v1", "chat"),
        ("https://api.moonshot.cn/v2", "chat"),
        ("https://api.moonshot.ai/v1", "chat"),
        ("https://api.kimi.com/coding/v1", "chat"),
        ("https://api.kimi.ai/coding/v1", "chat"),
        ("http://127.0.0.1:18881/v1", "chat"),
        ("https://api.moonshot.cn/v1", "responses"),
        ("https://api.moonshot.cn/v1", "anthropic"),
    ] {
        profile.base_url = base.into();
        profile.protocol = protocol.into();
        profile.preset = "kimi".into();
        let got = endpoint::list_pages(&profile, |_, _| Ok(next.clone())).unwrap();
        assert_eq!(got.models, vec!["fictional-model", "next-id"]);
        assert!(got.capabilities.is_empty(), "{base}, {protocol}");
    }
}

#[test]
fn kimi_catalog_evidence_is_atomic_and_clears_with_identity() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let config = json!({"kind":"api","name":"虚构目录","baseUrl":"https://api.moonshot.cn/v1",
        "protocol":"chat","preset":"kimi","keyMode":"session","key":"fictional-secret","model":"manual",
        "modelCapabilities":{"manual":{"supportsImageInput":true}}});
    let created = call("connection.save", config.clone()).unwrap();
    assert!(created.get("modelCapabilities").is_none());
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &created, false).unwrap();
    assert!(!serde_json::to_string(&profile)
        .unwrap()
        .contains("modelCapabilities"));
    let acquire = |p: &Profile| {
        endpoint::list_pages(p, |_, _| Ok(json!({
        "object":"list","data":[{"object":"model","id":"fictional-model","supports_image_in":false}]
    }))).unwrap()
    };
    profile.apply_directory(acquire(&profile));
    save_row(&c, &mut profile).unwrap();
    let historical = profile.public(&ws.root);
    let mut delayed = profile.clone();
    let mut edit = config.clone();
    edit.as_object_mut().unwrap().remove("key");
    edit["id"] = historical["id"].clone();
    edit["revision"] = historical["revision"].clone();
    edit["name"] = json!("普通编辑");
    let renamed = call("connection.save", edit.clone()).unwrap();
    assert_eq!(
        renamed["modelCapabilities"],
        historical["modelCapabilities"]
    );
    assert_eq!(renamed["modelsReadAt"], historical["modelsReadAt"]);
    delayed.apply_directory(acquire(&delayed));
    assert!(save_row(&c, &mut delayed).is_err());
    let read = call("connection.list", json!({})).unwrap();
    assert_eq!(read["profiles"][0], renamed);
    let current_profile = current(&c, &renamed, false).unwrap();
    assert!(
        endpoint::list_pages(&current_profile, |_, _| Err("synthetic failure".into())).is_err()
    );
    assert_eq!(
        call("connection.list", json!({})).unwrap()["profiles"][0],
        renamed
    );
    let selected = call(
        "connection.select",
        json!({"id":renamed["id"],"revision":renamed["revision"],
        "model":"fictional-model"}),
    )
    .unwrap();
    assert_eq!(selected["modelCapabilities"], renamed["modelCapabilities"]);
    assert_eq!(selected["modelsReadAt"], renamed["modelsReadAt"]);
    edit["revision"] = selected["revision"].clone();
    edit["key"] = json!("fictional-rotated-secret");
    let rotated = call("connection.save", edit.clone()).unwrap();
    assert!(rotated.get("modelCapabilities").is_none());
    assert!(rotated.get("modelsReadAt").is_none());
    let mut profile = current(&c, &rotated, false).unwrap();
    profile.apply_directory(acquire(&profile));
    save_row(&c, &mut profile).unwrap();
    edit["revision"] = json!(profile.revision);
    edit["baseUrl"] = json!("https://example.invalid/v1");
    edit["key"] = json!("fictional-new-scope");
    let moved = call("connection.save", edit).unwrap();
    assert!(moved.get("modelCapabilities").is_none());
    assert!(moved.get("modelsReadAt").is_none());
}

#[test]
fn gemini_catalog_declared_capabilities_survive_readback() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let saved = call("connection.save", json!({
        "kind":"api","name":"虚构标准目录","baseUrl":"https://generativelanguage.googleapis.com/v1beta",
        "protocol":"gemini","preset":"gemini","keyMode":"session","key":"fictional-test-key","model":"manual"
    })).unwrap();
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &saved, false).unwrap();
    let mut pages = 0;
    let directory = endpoint::list_pages(&profile, |url, _| {
        pages += 1;
        match pages {
            1 => {
                assert_eq!(url.as_str(), "https://generativelanguage.googleapis.com/v1beta/models");
                Ok(json!({"models":[
                    {"name":"models/fictional-model","inputTokenLimit":64000,
                     "supportedGenerationMethods":["generateContent","countTokens"],"thinking":false},
                    {"name":"models/embed-only","supportedGenerationMethods":["embedContent"],"inputTokenLimit":123},
                    {"name":"models/partial-model"}
                ],"nextPageToken":"synthetic-next"}))
            }
            2 => {
                assert_eq!(url.as_str(), "https://generativelanguage.googleapis.com/v1beta/models?pageToken=synthetic-next");
                Ok(json!({"models":[
                    {"name":"models/fictional-model","outputTokenLimit":2048,
                     "supportedGenerationMethods":["countTokens","generateContent"]},
                    {"name":"models/partial-model","thinking":true},
                    {"name":"models/unknown-model"}
                ]}))
            }
            _ => panic!("unexpected page"),
        }
    }).unwrap();
    assert_eq!(pages, 2);
    profile.apply_directory(directory);
    save_row(&c, &mut profile).unwrap();
    let read = call("connection.list", json!({})).unwrap();
    let current = &read["profiles"][0];
    assert_eq!(
        current["models"],
        json!(["fictional-model", "partial-model", "unknown-model"])
    );
    assert_eq!(current["model"], "manual");
    assert!(current["modelsReadAt"].is_string());
    assert_eq!(
        current["modelCapabilities"],
        json!({
            "fictional-model":{"inputTokenLimit":64000,"outputTokenLimit":2048,"supportsThinking":false,
                "generationMethods":["countTokens","generateContent"]},
            "partial-model":{"supportsThinking":true}
        })
    );
}

#[test]
fn gemini_catalog_scope_and_declared_methods_are_conservative() {
    let mut profile = Profile {
        kind: "api".into(),
        protocol: "gemini".into(),
        base_url: "https://generativelanguage.googleapis.com/v1beta".into(),
        ..Default::default()
    };
    let first = json!({"models":[{"name":"models/fictional-model","inputTokenLimit":64000,
        "supportedGenerationMethods":["generateContent","countTokens"],"thinking":false}],"nextPageToken":"next"});
    for changed in [
        json!({"name":"models/fictional-model","inputTokenLimit":32000}),
        json!({"name":"models/fictional-model","thinking":true}),
        json!({"name":"models/fictional-model","supportedGenerationMethods":["generateContent"]}),
        json!({"name":"models/fictional-model","supportedGenerationMethods":["embedContent"]}),
    ] {
        let mut seen = false;
        assert!(endpoint::list_pages(&profile, |_, _| {
            if seen {
                Ok(json!({"models":[changed.clone()]}))
            } else {
                seen = true;
                Ok(first.clone())
            }
        })
        .is_err());
    }
    for malformed in [
        json!({"inputTokenLimit":0}),
        json!({"inputTokenLimit":9_007_199_254_740_992_u64}),
        json!({"outputTokenLimit":-1}),
        json!({"outputTokenLimit":1.25}),
        json!({"thinking":"false"}),
        json!({"supportedGenerationMethods":["generateContent",false]}),
        json!({"supportedGenerationMethods":["generateContent","invalid method"]}),
    ] {
        let mut row = json!({"name":"models/fictional-model","supportedGenerationMethods":["generateContent"]});
        row.as_object_mut()
            .unwrap()
            .extend(malformed.as_object().unwrap().clone());
        assert!(
            endpoint::list_pages(&profile, |_, _| Ok(json!({"models":[row.clone()]}))).is_err()
        );
    }
    let valid = json!({"models":[
        {"name":"models/fictional-model","inputTokenLimit":123,"supportedGenerationMethods":["generateContent"],"thinking":false},
        {"name":"models/no-methods","outputTokenLimit":321},
        {"name":"models/non-selectable","supportedGenerationMethods":["embedContent"],"outputTokenLimit":0},
        {"name":"models/non-selectable"},
        {"name":"unprefixed","inputTokenLimit":999},
        {"id":"wrong-id-shape","inputTokenLimit":999},
        {"name":"models/no-evidence","inputTokenLimit":null}
    ]});
    let directory = endpoint::list_pages(&profile, |_, _| Ok(valid.clone())).unwrap();
    // Standard explicit non-generation declarations are authoritative across
    // duplicate rows; unknown-only compatible IDs remain visible.
    assert_eq!(
        directory.models,
        vec![
            "fictional-model",
            "no-methods",
            "unprefixed",
            "wrong-id-shape",
            "no-evidence"
        ]
    );
    assert_eq!(
        serde_json::to_value(directory.capabilities).unwrap(),
        json!({
            "fictional-model":{"inputTokenLimit":123,"supportsThinking":false,"generationMethods":["generateContent"]},
            "no-methods":{"outputTokenLimit":321}
        })
    );
    let wrong_envelope = json!({"data":[{"name":"models/fictional-model","inputTokenLimit":123}],
        "models":[{"name":"models/fictional-model","inputTokenLimit":123}]});
    assert!(
        endpoint::list_pages(&profile, |_, _| Ok(wrong_envelope.clone()))
            .unwrap()
            .capabilities
            .is_empty()
    );
    for (base, protocol) in [
        ("https://generativelanguage.googleapis.com/v1", "gemini"),
        (
            "https://generativelanguage.googleapis.com:8443/v1beta",
            "gemini",
        ),
        ("https://example.invalid/v1beta", "gemini"),
        ("http://127.0.0.1:18081/v1", "gemini"),
        ("https://generativelanguage.googleapis.com/v1beta", "chat"),
    ] {
        profile.base_url = base.into();
        profile.protocol = protocol.into();
        profile.preset = "gemini".into();
        assert!(endpoint::list_pages(&profile, |_, _| Ok(valid.clone()))
            .unwrap()
            .capabilities
            .is_empty());
    }
}

#[test]
fn gemini_explicit_non_generation_survives_duplicate_rows_and_pages() {
    let mut profile = Profile {
        kind: "api".into(),
        protocol: "gemini".into(),
        base_url: "https://generativelanguage.googleapis.com/v1beta".into(),
        ..Default::default()
    };
    let declared =
        json!({"name":"models/embed-only","supportedGenerationMethods":["embedContent"]});
    let unknown = json!({"name":"models/embed-only"});
    let selectable = json!({"name":"models/unknown-only"});
    for (first, second) in [
        (declared.clone(), unknown.clone()),
        (unknown.clone(), declared.clone()),
    ] {
        let same = endpoint::list_pages(&profile, |_, _| {
            Ok(json!({"models":[first.clone(),second.clone(),selectable.clone()]}))
        })
        .unwrap();
        assert_eq!(same.models, vec!["unknown-only"]);
        assert!(same.capabilities.is_empty());
        let mut page = 0;
        let split = endpoint::list_pages(&profile, |_, _| {
            page += 1;
            match page {
                1 => Ok(json!({"models":[first.clone()],"nextPageToken":"next"})),
                2 => Ok(json!({"models":[second.clone(),selectable.clone()]})),
                _ => panic!("unexpected page"),
            }
        })
        .unwrap();
        assert_eq!(split.models, vec!["unknown-only"]);
        assert!(split.capabilities.is_empty());
        assert!(endpoint::list_pages(&profile, |_, _| Ok(
            json!({"models":[first.clone(),second.clone()]})
        ))
        .is_err());
    }
    profile.base_url = "https://example.invalid/v1beta".into();
    let legacy = endpoint::list_pages(&profile, |_, _| {
        Ok(json!({"models":[declared.clone(),unknown.clone(),selectable.clone()]}))
    })
    .unwrap();
    assert_eq!(legacy.models, vec!["embed-only", "unknown-only"]);
    assert!(legacy.capabilities.is_empty());
}

#[test]
fn gemini_catalog_evidence_follows_credential_scope_and_revision() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let config = json!({"kind":"api","name":"虚构目录","baseUrl":"https://generativelanguage.googleapis.com/v1beta",
        "protocol":"gemini","preset":"gemini","keyMode":"session","key":"fictional-key","model":"manual",
        "modelCapabilities":{"manual":{"supportsThinking":true}}});
    let saved = call("connection.save", config.clone()).unwrap();
    assert!(saved.get("modelCapabilities").is_none());
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &saved, false).unwrap();
    let acquire = |p: &Profile| {
        endpoint::list_pages(p, |_, _| {
            Ok(json!({"models":[
                {"name":"models/fictional-model","thinking":false,"outputTokenLimit":2048}
            ]}))
        })
        .unwrap()
    };
    profile.apply_directory(acquire(&profile));
    save_row(&c, &mut profile).unwrap();
    let old = profile.public(&ws.root);
    let mut delayed = profile.clone();
    let mut edit = config.clone();
    edit.as_object_mut().unwrap().remove("key");
    edit["id"] = old["id"].clone();
    edit["revision"] = old["revision"].clone();
    edit["name"] = json!("普通编辑");
    let renamed = call("connection.save", edit.clone()).unwrap();
    assert_eq!(renamed["modelCapabilities"], old["modelCapabilities"]);
    assert_eq!(renamed["modelsReadAt"], old["modelsReadAt"]);
    delayed.apply_directory(acquire(&delayed));
    assert!(save_row(&c, &mut delayed).is_err());
    assert_eq!(
        call("connection.list", json!({})).unwrap()["profiles"][0],
        renamed
    );
    let mut current_profile = current(&c, &renamed, false).unwrap();
    let failed = endpoint::list_pages(&current_profile, |_, _| {
        Ok(json!({"models":[
            {"name":"models/fictional-model","thinking":false},
            {"name":"models/fictional-model","thinking":true}
        ]}))
    });
    assert!(failed.is_err());
    assert_eq!(
        call("connection.list", json!({})).unwrap()["profiles"][0],
        renamed
    );
    let legacy_directory = endpoint::list_pages(&current_profile, |_, _| {
        Ok(json!({"models":[
            {"name":"models/fictional-model"}
        ]}))
    })
    .unwrap();
    current_profile.apply_directory(legacy_directory);
    save_row(&c, &mut current_profile).unwrap();
    assert!(current_profile
        .public(&ws.root)
        .get("modelCapabilities")
        .is_none());
    current_profile.apply_directory(acquire(&current_profile));
    save_row(&c, &mut current_profile).unwrap();
    edit["revision"] = json!(current_profile.revision);
    edit["key"] = json!("fictional-rotated");
    let rotated = call("connection.save", edit.clone()).unwrap();
    assert!(rotated.get("modelCapabilities").is_none());
    assert!(rotated.get("modelsReadAt").is_none());
    let mut profile = current(&c, &rotated, false).unwrap();
    profile.apply_directory(acquire(&profile));
    save_row(&c, &mut profile).unwrap();
    edit["revision"] = json!(profile.revision);
    edit["baseUrl"] = json!("https://example.invalid/v1beta");
    edit["key"] = json!("fictional-new-scope");
    let moved = call("connection.save", edit).unwrap();
    assert!(moved.get("modelCapabilities").is_none());
    assert!(moved.get("modelsReadAt").is_none());
}

#[test]
fn anthropic_catalog_declared_capabilities_survive_readback() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let saved = call("connection.save", json!({
        "kind":"api","name":"虚构标准目录","baseUrl":"https://api.anthropic.com/v1",
        "protocol":"anthropic","preset":"anthropic","keyMode":"session","key":"fictional-test-key","model":"manual"
    })).unwrap();
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &saved, false).unwrap();
    let mut pages = 0;
    let directory = endpoint::list_pages(&profile, |url, _| {
        pages += 1;
        match pages {
            1 => {
                assert_eq!(url.as_str(), "https://api.anthropic.com/v1/models");
                Ok(json!({"data":[
                    {"type":"model","id":"active-model","lifecycle":"active","max_input_tokens":64000,
                     "capabilities":{"image_input":{"supported":false},"pdf_input":{"supported":true},
                        "thinking":{"supported":false,"types":{"disabled":{"supported":true}}}}},
                    {"type":"model","id":"retired-model","lifecycle":"retired","max_tokens":1024},
                    {"type":"model","id":"deprecated-model","lifecycle":"deprecated","retires_at":"2020-01-01T00:00:00Z",
                     "max_input_tokens":0,"max_tokens":0}
                ],"has_more":true,"last_id":"deprecated-model"}))
            }
            2 => {
                assert_eq!(url.as_str(), "https://api.anthropic.com/v1/models?after_id=deprecated-model");
                Ok(json!({"data":[
                    {"type":"model","id":"active-model","lifecycle":"active","max_tokens":2048,
                     "capabilities":{"structured_outputs":{"supported":false}}},
                    {"type":"model","id":"deprecated-model","lifecycle":"deprecated","max_tokens":1024,
                     "capabilities":null},
                    {"type":"model","id":"unknown-model"}
                ],"has_more":false}))
            }
            _ => panic!("unexpected page"),
        }
    }).unwrap();
    assert_eq!(pages, 2);
    profile.apply_directory(directory);
    save_row(&c, &mut profile).unwrap();
    let read = call("connection.list", json!({})).unwrap();
    let current = &read["profiles"][0];
    assert_eq!(
        current["models"],
        json!(["active-model", "deprecated-model", "unknown-model"])
    );
    assert_eq!(current["model"], "manual");
    assert!(current["modelsReadAt"].is_string());
    assert_eq!(
        current["modelLifecycle"],
        json!({"active-model":"active","retired-model":"retired",
        "deprecated-model":"deprecated","unknown-model":"unknown"})
    );
    assert_eq!(
        current["modelCapabilities"],
        json!({
            "active-model":{"inputTokenLimit":64000,"maxOutputTokensParameter":2048,"supportsImageInput":false,
                "supportsPdfInput":true,"supportsThinking":false,"supportsStructuredOutputs":false},
            "deprecated-model":{"maxOutputTokensParameter":1024}
        })
    );
}

#[test]
fn anthropic_catalog_scope_conflicts_and_retirement_are_conservative() {
    let mut profile = Profile {
        kind: "api".into(),
        protocol: "anthropic".into(),
        base_url: "https://api.anthropic.com/v1".into(),
        ..Default::default()
    };
    let first = json!({"data":[{"type":"model","id":"fictional-model","lifecycle":"active",
        "max_input_tokens":64000,"capabilities":{"image_input":{"supported":false}}}],
        "has_more":true,"last_id":"fictional-model"});
    for changed in [
        json!({"type":"model","id":"fictional-model","max_input_tokens":32000}),
        json!({"type":"model","id":"fictional-model","capabilities":{"image_input":{"supported":true}}}),
        json!({"type":"model","id":"fictional-model","lifecycle":"retired"}),
    ] {
        let mut seen = false;
        assert!(endpoint::list_pages(&profile, |_, _| {
            if seen {
                Ok(json!({"data":[changed.clone()],"has_more":false}))
            } else {
                seen = true;
                Ok(first.clone())
            }
        })
        .is_err());
    }
    for malformed in [
        json!({"max_input_tokens":-1}),
        json!({"max_input_tokens":9_007_199_254_740_992_u64}),
        json!({"max_tokens":1.25}),
        json!({"max_tokens":"2048"}),
        json!({"capabilities":false}),
        json!({"capabilities":{"thinking":true}}),
        json!({"capabilities":{"structured_outputs":{"supported":"false"}}}),
    ] {
        let mut row = json!({"type":"model","id":"fictional-model","lifecycle":"active"});
        row.as_object_mut()
            .unwrap()
            .extend(malformed.as_object().unwrap().clone());
        assert!(endpoint::list_pages(&profile, |_, _| Ok(json!({"data":[row.clone()]}))).is_err());
    }
    let valid = json!({"data":[
        {"type":"model","id":"fictional-model","lifecycle":"deprecated","retires_at":"2020-01-01T00:00:00Z",
            "max_input_tokens":123,"capabilities":{"thinking":{"supported":false,"types":{"disabled":{"supported":true}}},
            "pdf_input":{"supported":null},"unknown_future":{"supported":true}}},
        {"type":"model","id":"legacy-zero","max_tokens":0,"capabilities":null},
        {"id":"legacy-no-type","max_input_tokens":999},
        {"type":"other","id":"wrong-type","max_input_tokens":999},
        {"type":"model","name":"legacy-name-only","max_input_tokens":999},
        {"type":"model","id":"now-retired","max_tokens":2048},
        {"type":"model","id":"now-retired","lifecycle":"retired","capabilities":{"image_input":{"supported":"bad"}}}
    ]});
    let result = endpoint::list_pages(&profile, |_, _| Ok(valid.clone())).unwrap();
    assert_eq!(
        result.models,
        vec![
            "fictional-model",
            "legacy-zero",
            "legacy-no-type",
            "wrong-type",
            "legacy-name-only"
        ]
    );
    assert_eq!(
        result.lifecycle["fictional-model"],
        wire::ModelLifecycle::Deprecated
    );
    assert_eq!(
        result.lifecycle["now-retired"],
        wire::ModelLifecycle::Retired
    );
    assert_eq!(
        serde_json::to_value(result.capabilities).unwrap(),
        json!({
            "fictional-model":{"inputTokenLimit":123,"supportsThinking":false}
        })
    );
    let all_retired = endpoint::list_pages(&profile, |_, _| {
        Ok(json!({"data":[
            {"type":"model","id":"historical","lifecycle":"retired","max_input_tokens":64000,
                "capabilities":{"image_input":{"supported":true}}}
        ]}))
    })
    .unwrap();
    assert!(all_retired.models.is_empty());
    assert!(all_retired.capabilities.is_empty());
    assert_eq!(
        all_retired.lifecycle["historical"],
        wire::ModelLifecycle::Retired
    );
    let compatible_shape =
        json!({"models":[{"type":"model","id":"fictional-model","max_tokens":123}]});
    assert!(
        endpoint::list_pages(&profile, |_, _| Ok(compatible_shape.clone()))
            .unwrap()
            .capabilities
            .is_empty()
    );
    for (base, protocol) in [
        ("https://api.anthropic.com/v2", "anthropic"),
        ("https://api.anthropic.com:8443/v1", "anthropic"),
        ("https://example.invalid/anthropic/v1", "anthropic"),
        ("http://127.0.0.1:18081/v1", "anthropic"),
        ("https://api.anthropic.com/v1", "chat"),
    ] {
        profile.base_url = base.into();
        profile.protocol = protocol.into();
        profile.preset = "anthropic".into();
        assert!(endpoint::list_pages(&profile, |_, _| Ok(valid.clone()))
            .unwrap()
            .capabilities
            .is_empty());
    }
}

#[test]
fn anthropic_catalog_evidence_follows_credential_scope_and_revision() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let config = json!({"kind":"api","name":"虚构目录","baseUrl":"https://api.anthropic.com/v1",
        "protocol":"anthropic","preset":"anthropic","keyMode":"session","key":"fictional-key","model":"manual",
        "modelCapabilities":{"manual":{"supportsThinking":true}}});
    let saved = call("connection.save", config.clone()).unwrap();
    assert!(saved.get("modelCapabilities").is_none());
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &saved, false).unwrap();
    let acquire = |p: &Profile| {
        endpoint::list_pages(p, |_, _| {
            Ok(json!({"data":[
                {"type":"model","id":"fictional-model","lifecycle":"active","max_tokens":2048,
                    "capabilities":{"thinking":{"supported":false}}}
            ]}))
        })
        .unwrap()
    };
    profile.apply_directory(acquire(&profile));
    save_row(&c, &mut profile).unwrap();
    let old = profile.public(&ws.root);
    let mut delayed = profile.clone();
    let mut edit = config.clone();
    edit.as_object_mut().unwrap().remove("key");
    edit["id"] = old["id"].clone();
    edit["revision"] = old["revision"].clone();
    edit["name"] = json!("普通编辑");
    let renamed = call("connection.save", edit.clone()).unwrap();
    assert_eq!(renamed["modelCapabilities"], old["modelCapabilities"]);
    assert_eq!(renamed["modelsReadAt"], old["modelsReadAt"]);
    delayed.apply_directory(acquire(&delayed));
    assert!(save_row(&c, &mut delayed).is_err());
    assert_eq!(
        call("connection.list", json!({})).unwrap()["profiles"][0],
        renamed
    );
    let mut current_profile = current(&c, &renamed, false).unwrap();
    assert!(
        endpoint::list_pages(&current_profile, |_, _| Ok(json!({"data":[
            {"type":"model","id":"fictional-model","max_tokens":2048},
            {"type":"model","id":"fictional-model","max_tokens":4096}
        ]})))
        .is_err()
    );
    assert_eq!(
        call("connection.list", json!({})).unwrap()["profiles"][0],
        renamed
    );
    let all_retired = endpoint::list_pages(&current_profile, |_, _| {
        Ok(json!({"data":[
            {"type":"model","id":"fictional-model","lifecycle":"retired","max_tokens":2048}
        ]}))
    })
    .unwrap();
    current_profile.apply_directory(all_retired);
    save_row(&c, &mut current_profile).unwrap();
    let retired = current_profile.public(&ws.root);
    assert!(retired.get("modelCapabilities").is_none());
    assert_eq!(retired["modelLifecycle"]["fictional-model"], "retired");
    assert_eq!(retired["models"], json!([]));
    assert_eq!(retired["model"], "manual");
    assert!(retired["modelsReadAt"].is_string());
    current_profile.apply_directory(acquire(&current_profile));
    save_row(&c, &mut current_profile).unwrap();
    edit["revision"] = json!(current_profile.revision);
    edit["key"] = json!("fictional-rotated");
    let rotated = call("connection.save", edit.clone()).unwrap();
    assert!(rotated.get("modelCapabilities").is_none());
    assert!(rotated.get("modelsReadAt").is_none());
    let mut profile = current(&c, &rotated, false).unwrap();
    profile.apply_directory(acquire(&profile));
    save_row(&c, &mut profile).unwrap();
    edit["revision"] = json!(profile.revision);
    edit["baseUrl"] = json!("https://example.invalid/v1");
    edit["key"] = json!("fictional-new-scope");
    let moved = call("connection.save", edit).unwrap();
    assert!(moved.get("modelCapabilities").is_none());
    assert!(moved.get("modelLifecycle").is_none());
    assert!(moved.get("modelsReadAt").is_none());
}

#[test]
fn anthropic_standard_catalog_requires_complete_pagination() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let saved = call(
        "connection.save",
        json!({
            "kind":"api","name":"虚构目录","baseUrl":"https://api.anthropic.com/v1",
            "protocol":"anthropic","preset":"anthropic","keyMode":"session",
            "key":"fictional-key","model":"manual"
        }),
    )
    .unwrap();
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &saved, false).unwrap();
    profile.apply_directory(
        endpoint::list_pages(&profile, |_, _| {
            Ok(json!({
                "data":[{"id":"previous","type":"model","lifecycle":"active","max_tokens":2048}],
                "has_more":false
            }))
        })
        .unwrap(),
    );
    save_row(&c, &mut profile).unwrap();
    let previous = call("connection.list", json!({})).unwrap()["profiles"][0].clone();

    for (initial, next, requests) in [
        (
            json!({"data":[{"id":"first","type":"model"}],"last_id":"first"}),
            json!(null),
            1,
        ),
        (
            json!({"data":[{"id":"first","type":"model"}],"has_more":true,"last_id":"other"}),
            json!({"data":[{"id":"last","type":"model"}],"has_more":false}),
            1,
        ),
        (
            json!({"data":[{"id":"first","type":"model"}],"has_more":true,"last_id":"first"}),
            json!({"data":[{"id":"last","type":"model"}]}),
            2,
        ),
    ] {
        let mut count = 0;
        let result = endpoint::list_pages(&profile, |_, _| {
            count += 1;
            Ok(if count == 1 {
                initial.clone()
            } else {
                next.clone()
            })
        });
        assert!(result.is_err());
        assert_eq!(count, requests);
        assert_eq!(
            call("connection.list", json!({})).unwrap()["profiles"][0],
            previous
        );
    }
}

#[test]
fn anthropic_standard_cursor_uses_raw_final_record() {
    let mut profile = Profile {
        kind: "api".into(),
        protocol: "anthropic".into(),
        base_url: "https://api.anthropic.com/v1".into(),
        ..Default::default()
    };
    let mut calls = 0;
    let result = endpoint::list_pages(&profile, |url, _| {
        calls += 1;
        if calls == 1 {
            Ok(json!({"data":[
                {"id":"current","type":"model","max_tokens":4096},
                {"id":"historical","type":"model","lifecycle":"retired"}
            ],"has_more":true,"last_id":"historical"}))
        } else {
            assert_eq!(
                url.as_str(),
                "https://api.anthropic.com/v1/models?after_id=historical"
            );
            Ok(json!({"data":[{"id":"next","type":"model"}],"has_more":false}))
        }
    })
    .unwrap();
    assert_eq!(calls, 2);
    assert_eq!(result.models, vec!["current", "next"]);
    assert_eq!(
        result.lifecycle["historical"],
        wire::ModelLifecycle::Retired
    );
    // Compatible gateway pagination behavior is not a statement about the official API.
    profile.base_url = "https://example.invalid/v1".into();
    let mut calls = 0;
    let result = endpoint::list_pages(&profile, |_, _| {
        calls += 1;
        Ok(if calls == 1 {
            json!({"data":[{"id":"first"}],"has_more":true,"last_id":"opaque"})
        } else {
            json!({"data":[{"id":"second"}]})
        })
    })
    .unwrap();
    assert_eq!(result.models, vec!["first", "second"]);
}

#[test]
fn openai_catalog_announced_shutdown_dates_survive_readback_without_selecting() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let saved = call(
        "connection.save",
        json!({
            "kind":"api","name":"虚构标准目录","baseUrl":"https://api.openai.com/v1",
            "protocol":"responses","preset":"openai","keyMode":"session",
            "key":"fictional-test-key","model":"historical-model"
        }),
    )
    .unwrap();
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &saved, false).unwrap();
    let mut pages = 0;
    let directory = endpoint::list_pages(&profile, |url, _| {
        pages += 1;
        match pages {
            1 => {
                assert_eq!(url.as_str(), "https://api.openai.com/v1/models");
                Ok(json!({"object":"list","data":[
                    {"object":"model","id":"historical-model","shutdown_date":"2020-02-29"},
                    {"object":"model","id":"future-model","shutdown_date":"2096-02-29"},
                    {"object":"model","id":"not-announced","shutdown_date":null}
                ],"has_more":true,"last_id":"not-announced"}))
            }
            2 => {
                assert_eq!(
                    url.as_str(),
                    "https://api.openai.com/v1/models?after=not-announced"
                );
                Ok(json!({"object":"list","data":[
                    {"object":"model","id":"historical-model","shutdown_date":"2020-02-29"},
                    {"object":"model","id":"not-announced"},
                    {"object":"model","id":"unknown-date"}
                ],"has_more":false}))
            }
            _ => panic!("unexpected page"),
        }
    })
    .unwrap();
    assert_eq!(pages, 2);
    profile.apply_directory(directory);
    save_row(&c, &mut profile).unwrap();
    let read = call("connection.list", json!({})).unwrap();
    let current = &read["profiles"][0];
    assert_eq!(
        current["models"],
        json!([
            "historical-model",
            "future-model",
            "not-announced",
            "unknown-date"
        ])
    );
    assert_eq!(current["model"], "historical-model");
    assert!(current["modelsReadAt"].is_string());
    assert!(current.get("modelLifecycle").is_none());
    assert!(current.get("modelCapabilities").is_none());
    assert_eq!(
        current["modelShutdownDates"],
        json!({
            "historical-model":"2020-02-29", "future-model":"2096-02-29", "not-announced":null
        })
    );
}

#[test]
fn openai_catalog_shutdown_dates_require_exact_scope_and_consistent_calendar_values() {
    let mut profile = Profile {
        kind: "api".into(),
        protocol: "chat".into(),
        base_url: "https://api.openai.com/v1".into(),
        ..Default::default()
    };
    let first = json!({"object":"list","data":[{"object":"model","id":"fictional-model",
        "shutdown_date":"2028-02-29"}],"has_more":true,"last_id":"fictional-model"});
    for conflict in [json!("2028-03-01"), Value::Null] {
        let mut seen = false;
        assert!(endpoint::list_pages(&profile, |_, _| {
            if seen {
                Ok(json!({"object":"list","data":[{"object":"model","id":"fictional-model","shutdown_date":conflict}],"has_more":false}))
            } else {
                seen = true;
                Ok(first.clone())
            }
        }).is_err());
    }
    let null_first = json!({"object":"list","data":[{"object":"model","id":"fictional-model","shutdown_date":null}]});
    let mut seen = false;
    assert!(endpoint::list_pages(&profile, |_, _| {
        if seen { Ok(json!({"object":"list","data":first["data"],"has_more":false})) }
        else {
            seen = true;
            Ok(json!({"object":"list","data":null_first["data"],"has_more":true,"last_id":"fictional-model"}))
        }
    }).is_err());
    for invalid in [
        json!("2027-02-29"),
        json!("1900-02-29"),
        json!("2027-04-31"),
        json!("2027-00-01"),
        json!("2027-01-00"),
        json!("2027-13-01"),
        json!("2027-1-01"),
        json!("2027/01/01"),
        json!("2027-01-01T00:00:00Z"),
        json!("2027-01-01+00:00"),
        json!("2027-01-01 "),
        json!("0000-01-01"),
        json!(0),
        json!(true),
        json!({}),
    ] {
        assert!(
            endpoint::list_pages(&profile, |_, _| Ok(json!({"object":"list","data":[
                {"object":"model","id":"fictional-model","shutdown_date":invalid}
            ]})))
            .is_err()
        );
    }
    let today = chrono::Utc::now()
        .date_naive()
        .format("%Y-%m-%d")
        .to_string();
    let valid = json!({"object":"list","data":[
        {"object":"model","id":"historical","shutdown_date":"2000-02-29"},
        {"object":"model","id":"today","shutdown_date":today},
        {"object":"model","id":"future","shutdown_date":"2096-02-29"},
        {"object":"model","id":"not-announced","shutdown_date":null},
        {"object":"model","id":"unknown"},
        {"id":"legacy-untyped","shutdown_date":"2030-01-01"},
        {"object":"other","id":"wrong-type","shutdown_date":"2030-01-01"},
        {"object":"model","name":"legacy-name","shutdown_date":"2030-01-01"}
    ]});
    let got = endpoint::list_pages(&profile, |_, _| Ok(valid.clone())).unwrap();
    assert_eq!(
        got.models,
        vec![
            "historical",
            "today",
            "future",
            "not-announced",
            "unknown",
            "legacy-untyped",
            "wrong-type",
            "legacy-name"
        ]
    );
    assert!(got.lifecycle.is_empty());
    assert!(got.capabilities.is_empty());
    assert_eq!(
        serde_json::to_value(got.shutdown_dates).unwrap(),
        json!({
            "historical":"2000-02-29","today":today,"future":"2096-02-29","not-announced":null
        })
    );
    let old_shape =
        json!({"data":[{"object":"model","id":"fictional-model","shutdown_date":"2030-01-01"}]});
    assert!(endpoint::list_pages(&profile, |_, _| Ok(old_shape.clone()))
        .unwrap()
        .shutdown_dates
        .is_empty());
    for (base, protocol) in [
        ("https://api.openai.com/v2", "chat"),
        ("https://api.openai.com:8443/v1", "responses"),
        ("https://example.invalid/v1", "chat"),
        ("http://127.0.0.1:18881/v1", "responses"),
        ("https://api.openai.com/v1", "anthropic"),
        ("https://api.openai.com/v1", "gemini"),
    ] {
        profile.base_url = base.into();
        profile.protocol = protocol.into();
        profile.preset = "openai".into();
        assert!(endpoint::list_pages(&profile, |_, _| Ok(valid.clone()))
            .unwrap()
            .shutdown_dates
            .is_empty());
    }
}

#[test]
fn openai_shutdown_dates_follow_catalog_revision_and_never_gate_model_selection() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let config = json!({"kind":"api","name":"虚构目录","baseUrl":"https://api.openai.com/v1",
        "protocol":"chat","preset":"openai","keyMode":"session","key":"fictional-key","model":"future",
        "modelShutdownDates":{"future":"2050-01-01"}});
    let saved = call("connection.save", config.clone()).unwrap();
    assert!(saved.get("modelShutdownDates").is_none());
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &saved, false).unwrap();
    assert!(!serde_json::to_string(&profile)
        .unwrap()
        .contains("modelShutdownDates"));
    let today = chrono::Utc::now()
        .date_naive()
        .format("%Y-%m-%d")
        .to_string();
    let acquire = |p: &Profile| {
        endpoint::list_pages(p, |_, _| {
            Ok(json!({"object":"list","data":[
                {"object":"model","id":"historical","shutdown_date":"2000-01-01"},
                {"object":"model","id":"today","shutdown_date":today},
                {"object":"model","id":"future","shutdown_date":"2096-02-29"},
                {"object":"model","id":"not-announced","shutdown_date":null}
            ]}))
        })
        .unwrap()
    };
    profile.apply_directory(acquire(&profile));
    save_row(&c, &mut profile).unwrap();
    let mut published = profile.public(&ws.root);
    let history = published["modelShutdownDates"].clone();
    let time = published["modelsReadAt"].clone();
    for model in ["historical", "today", "future", "not-announced"] {
        published = call(
            "connection.select",
            json!({"id":published["id"],"revision":published["revision"],"model":model}),
        )
        .unwrap();
        assert_eq!(published["model"], model);
        assert_eq!(published["modelShutdownDates"], history);
        assert_eq!(published["modelsReadAt"], time);
        assert!(published.get("modelLifecycle").is_none());
    }
    let mut delayed = current(&c, &published, false).unwrap();
    let mut edit = config.clone();
    edit.as_object_mut().unwrap().remove("key");
    edit["id"] = published["id"].clone();
    edit["revision"] = published["revision"].clone();
    edit["name"] = json!("普通编辑");
    edit["model"] = json!("historical");
    let renamed = call("connection.save", edit.clone()).unwrap();
    assert_eq!(renamed["model"], "historical");
    assert_eq!(renamed["modelShutdownDates"], history);
    assert_eq!(renamed["modelsReadAt"], time);
    delayed.apply_directory(acquire(&delayed));
    assert!(save_row(&c, &mut delayed).is_err());
    let mut current_profile = current(&c, &renamed, false).unwrap();
    assert!(
        endpoint::list_pages(&current_profile, |_, _| Err("synthetic failure".into())).is_err()
    );
    assert_eq!(
        call("connection.list", json!({})).unwrap()["profiles"][0],
        renamed
    );
    let next = endpoint::list_pages(&current_profile, |_, _| {
        Ok(json!({"object":"list","data":[
            {"object":"model","id":"historical"}
        ]}))
    })
    .unwrap();
    current_profile.apply_directory(next);
    save_row(&c, &mut current_profile).unwrap();
    assert!(current_profile
        .public(&ws.root)
        .get("modelShutdownDates")
        .is_none());
    current_profile.apply_directory(acquire(&current_profile));
    save_row(&c, &mut current_profile).unwrap();
    edit["revision"] = json!(current_profile.revision);
    edit["key"] = json!("fictional-rotated-key");
    let rotated = call("connection.save", edit.clone()).unwrap();
    assert!(rotated.get("modelShutdownDates").is_none());
    assert!(rotated.get("modelsReadAt").is_none());
    let mut profile = current(&c, &rotated, false).unwrap();
    profile.apply_directory(acquire(&profile));
    save_row(&c, &mut profile).unwrap();
    edit["revision"] = json!(profile.revision);
    edit["baseUrl"] = json!("https://example.invalid/v1");
    edit["key"] = json!("fictional-new-scope");
    let moved = call("connection.save", edit).unwrap();
    assert!(moved.get("modelShutdownDates").is_none());
    assert!(moved.get("modelsReadAt").is_none());
}

#[test]
fn deepseek_root_routes_are_distinct_and_idempotent() {
    let (_tmp, ws) = workspace();
    let call = |op, p| ws.call(&Identity::Owner, op, p);
    let root = "https://api.deepseek.com";
    let legacy = "https://api.deepseek.com/v1";
    let mut config = json!({"kind":"api","name":"虚构目录","baseUrl":legacy,"protocol":"chat",
        "preset":"deepseek","keyMode":"session","key":"fictional-old-key","model":"fictional-model"});
    let saved = call("connection.save", config.clone()).unwrap();
    let c = db(&ws.root).unwrap();
    let mut profile = current(&c, &saved, false).unwrap();
    let old_slot = profile.slot(&ws.root);
    let get_directory = |p: &Profile, expected: String| {
        endpoint::list_pages(p, |url, _| {
            assert_eq!(url.as_str(), expected);
            Ok(json!({"data":[{"id":"fictional-model"}]}))
        })
        .unwrap()
    };
    profile.apply_directory(get_directory(&profile, format!("{legacy}/models")));
    profile.status = "verified".into();
    profile.verified_at = Some("2027-01-01T00:00:00Z".into());
    profile.served_model = Some("fictional-model".into());
    save_row(&c, &mut profile).unwrap();
    let published = profile.public(&ws.root);
    assert!(published["modelsReadAt"].is_string());
    config.as_object_mut().unwrap().remove("key");
    config["id"] = published["id"].clone();
    config["revision"] = published["revision"].clone();
    config["baseUrl"] = json!(format!("{legacy}/chat/completions/"));
    config["name"] = json!("普通编辑");
    let renamed = call("connection.save", config.clone()).unwrap();
    assert_eq!(renamed["baseUrl"], legacy);
    assert_eq!(renamed["modelsReadAt"], published["modelsReadAt"]);
    assert_eq!(renamed["verifiedAt"], published["verifiedAt"]);
    assert_eq!(
        current(&c, &renamed, false).unwrap().slot(&ws.root),
        old_slot
    );

    config["revision"] = renamed["revision"].clone();
    config["baseUrl"] = json!(format!("{root}/chat/completions"));
    assert!(call("connection.save", config.clone()).is_err());
    assert_eq!(
        call("connection.list", json!({})).unwrap()["profiles"][0],
        renamed
    );
    assert!(vault::session_has(&old_slot));

    config["key"] = json!("fictional-new-key");
    let moved = call("connection.save", config.clone()).unwrap();
    assert_eq!(moved["baseUrl"], root);
    assert_eq!(moved["models"], json!([]));
    assert!(moved.get("modelsReadAt").is_none());
    assert!(moved["verifiedAt"].is_null());
    assert!(moved["servedModel"].is_null());
    assert_eq!(moved["status"], "saved");
    let profile = current(&c, &moved, false).unwrap();
    let root_slot = profile.slot(&ws.root);
    assert_ne!(root_slot, old_slot);
    assert!(!vault::session_has(&old_slot));
    assert!(vault::session_has(&root_slot));
    assert!(endpoint::check(&profile).is_ok());
    assert_eq!(
        get_directory(&profile, format!("{root}/models")).models,
        vec!["fictional-model"]
    );
    config.as_object_mut().unwrap().remove("key");
    config["revision"] = moved["revision"].clone();
    config["baseUrl"] = json!(format!("{root}/"));
    let readback = call("connection.save", config.clone()).unwrap();
    assert_eq!(readback["baseUrl"], root);
    assert_eq!(
        current(&c, &readback, false).unwrap().slot(&ws.root),
        root_slot
    );
    config["revision"] = readback["revision"].clone();
    config["baseUrl"] = json!(legacy);
    assert!(call("connection.save", config.clone()).is_err());
    assert_eq!(
        call("connection.list", json!({})).unwrap()["profiles"][0],
        readback
    );
    assert!(vault::session_has(&root_slot));
    config["baseUrl"] = json!(root);
    config["protocol"] = json!("responses");
    assert!(call("connection.save", config.clone()).is_err());
    config["baseUrl"] = json!(format!("{root}/anthropic/v1"));
    config["protocol"] = json!("anthropic");
    assert!(call("connection.save", config).is_err());
    assert_eq!(
        call("connection.list", json!({})).unwrap()["profiles"][0],
        readback
    );
    assert!(vault::session_has(&root_slot));
}

#[test]
fn deepseek_documented_wire_paths_use_the_exact_normalized_base() {
    for (input, requested, base, protocol, request_path) in [
        (
            "https://api.deepseek.com/chat/completions",
            "auto",
            "https://api.deepseek.com",
            "chat",
            "chat/completions",
        ),
        (
            "https://api.deepseek.com/responses",
            "auto",
            "https://api.deepseek.com",
            "responses",
            "responses",
        ),
        (
            "https://api.deepseek.com",
            "responses",
            "https://api.deepseek.com",
            "responses",
            "responses",
        ),
        (
            "https://api.deepseek.com/anthropic/v1/messages",
            "auto",
            "https://api.deepseek.com/anthropic/v1",
            "anthropic",
            "messages",
        ),
        (
            "https://api.deepseek.com/v1/chat/completions",
            "auto",
            "https://api.deepseek.com/v1",
            "chat",
            "chat/completions",
        ),
    ] {
        let parsed = endpoint::inspect(&json!({"baseUrl":input,"protocol":requested})).unwrap();
        assert_eq!(parsed["baseUrl"], base);
        assert_eq!(parsed["protocol"], protocol);
        let profile = Profile {
            kind: "api".into(),
            base_url: base.into(),
            protocol: protocol.into(),
            model: "fictional-model".into(),
            key_mode: "session".into(),
            ..Default::default()
        };
        assert!(endpoint::check(&profile).is_ok());
        let (path, _) = wire::encode(
            protocol,
            &profile.model,
            "fictional system",
            "fictional prompt",
        )
        .unwrap();
        assert_eq!(path, request_path);
        // No provider call: inspect the actual list request constructed by list_pages.
        // The Anthropic-compatible local join is not evidence of a documented directory.
        assert!(endpoint::list_pages(&profile, |url, _| {
            assert_eq!(url.as_str(), format!("{base}/models"));
            Ok(json!({"data":[{"id":"fictional-model"}],"has_more":false}))
        })
        .is_ok());
    }
    for (input, protocol) in [
        ("https://api.deepseek.com/chat/completions", "responses"),
        ("https://api.deepseek.com/responses", "chat"),
        ("https://api.deepseek.com/anthropic/v1/messages", "chat"),
    ] {
        assert!(endpoint::inspect(&json!({"baseUrl":input,"protocol":protocol})).is_err());
    }
}
