use super::*;
use crate::Identity;
use std::{
    path::PathBuf,
    sync::{Arc, Barrier},
    thread,
};

struct Fixture {
    _dir: tempfile::TempDir,
    ws: Workspace,
}
impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let ws = Workspace::new(dir.path().join("home"), false, None).unwrap();
        Self { _dir: dir, ws }
    }
    fn call(&self, op: &str, args: Value) -> Value {
        self.ws.call(&Identity::Owner, op, args).unwrap()
    }
    fn create(&self, name: &str) -> Value {
        self.call("matter.create", json!({"name":name,"client":"虚构客户","kind":"诉讼","branchName":"首次执行","requestId":request()}))
    }
    fn private(&self, op: &str, args: Value) -> Reply {
        self.ws.desktop_case_contacts(
            self.ws.root.to_str().unwrap(),
            &self.ws.desktop_case_contact_scope().unwrap(),
            op,
            args,
        )
    }
}
fn request() -> String {
    Uuid::new_v4().to_string()
}
fn get_args(m: &Value, branch: &Value) -> Value {
    json!({"id":m["id"],"branchId":branch["id"],"matterPath":m["path"]})
}
fn fields(number: &str, suffix: &str) -> Value {
    // Synthetic labels and intentionally fictional phone numbers, never live contacts.
    json!({"courtCaseNo":number,"court":format!("合成法院{suffix}"),
        "judgeName":format!("合成法官{suffix}"),"judgePhone":format!("XXXX-XXXX-{suffix}"),
        "clerkName":format!("合成书记员{suffix}"),"clerkPhone":format!("XXXX-YYYY-{suffix}")})
}
fn save_args(m: &Value, profile: &Value, fields: Value, req: &str) -> Value {
    json!({"id":m["id"],"branchId":profile["branchId"],"matterPath":m["path"],
        "matterToken":profile["matterToken"],"revision":profile["revision"],"requestId":req,"fields":fields})
}
fn search_args(m: &Value, number: &str) -> Value {
    json!({"id":m["id"],"matterPath":m["path"],"number":number})
}

#[test]
fn same_type_independent_ids_raw_search_revision_replay_and_no_generic_leak() {
    let f = Fixture::new();
    let first = f.create("虚构测试案");
    let second=f.call("branch.add",json!({"id":first["id"],"revision":first["revision"],"name":"恢复执行（一）","requestId":request()}));
    let m=f.call("branch.add",json!({"id":second["id"],"revision":second["revision"],"name":"恢复执行（二）","requestId":request()}));
    let branches = m["branches"].as_array().unwrap();
    assert_ne!(branches[0]["id"], branches[1]["id"]);
    assert_ne!(branches[1]["id"], branches[2]["id"]);
    let root = f.ws.root.clone();
    let (_, store) = location(&f.ws.home, &root).unwrap();
    let initial = f.private("get", get_args(&m, &branches[0])).unwrap();
    assert_eq!(initial["revision"], 0);
    assert!(!store.exists());
    let numbers = [
        "[XXXX]虚构执XXXX号-A",
        "（XXXX）虚构执恢XXXX号-B",
        "[XXXX]虚构执恢XXXX号-C",
    ];
    let mut saved = Vec::new();
    for (i, branch) in branches.iter().enumerate() {
        let p = f.private("get", get_args(&m, branch)).unwrap();
        let args = save_args(&m, &p, fields(numbers[i], &format!("{i:03}")), &request());
        let reply = f.private("save", args.clone()).unwrap();
        assert_eq!(reply["revision"], 1);
        assert_eq!(f.private("save", args.clone()).unwrap(), reply);
        let mut conflict = args.clone();
        conflict["fields"]["court"] = "不同虚构法院".into();
        assert!(f.private("save", conflict).is_err());
        let mut stale = args.clone();
        stale["requestId"] = request().into();
        assert!(f.private("save", stale).is_err());
        saved.push((reply, args));
    }
    let hits = f.private("search", search_args(&m, "执恢")).unwrap();
    assert_eq!(hits.as_array().unwrap().len(), 2);
    assert_eq!(hits[0]["branchId"], branches[1]["id"]);
    assert_eq!(hits[1]["branchId"], branches[2]["id"]);
    assert!(hits[0].get("fields").is_none());
    assert_eq!(
        f.private("search", search_args(&m, "（XXXX）")).unwrap()[0]["branchId"],
        branches[1]["id"]
    );
    let mut corrected = fields("[XXXX]虚构执恢XXXX号-C-修订", "002");
    corrected["judgePhone"] = "XXXX-XXXX-002".into();
    let change = save_args(&m, &saved[2].0, corrected.clone(), &request());
    let new = f.private("save", change).unwrap();
    assert_eq!(new["revision"], 2);
    assert_eq!(new["fields"], corrected);
    assert_eq!(
        f.private("get", get_args(&m, &branches[0])).unwrap(),
        saved[0].0
    );
    assert_eq!(
        f.private("get", get_args(&m, &branches[1])).unwrap(),
        saved[1].0
    );
    assert!(f.private("save", saved[2].1.clone()).is_err()); // superseded receipt
    assert!(f
        .private(
            "get",
            json!({"id":m["id"],"branchId":request(),"matterPath":m["path"]})
        )
        .is_err());
    assert!(f
        .private(
            "get",
            json!({"id":m["id"],"branchId":branches[0]["id"],"matterPath":"wrong"})
        )
        .is_err());

    // Standard matter/agent/CLI and delegated outputs never contain private data.
    assert_eq!(f.call("matter.get", json!({"id":m["id"]})), m);
    let snapshot = f.call("app.snapshot", json!({}));
    for v in [
        &snapshot,
        &f.call("matter.list", json!({})),
        &f.call("agent.roles", json!({})),
    ] {
        let s = v.to_string();
        assert!(
            !s.contains("虚构执恢") && !s.contains("合成法官") && !s.contains("caseContactScope")
        );
    }
    for op in [
        "case_contacts.get",
        "caseContacts.get",
        "case.contacts.get",
        "case.contacts.save",
        "case.contacts.search",
    ] {
        assert!(!crate::is_operation(op));
        assert!(f.ws.call(&Identity::Owner, op, json!({})).is_err());
    }
    let grant = f.call(
        "grant.create",
        json!({"id":m["id"],"label":"虚构","scope":"record","hours":1}),
    );
    let delegate = Identity::Delegated(grant["token"].as_str().unwrap().into());
    assert!(f
        .ws
        .call(&delegate, "case.contacts.get", get_args(&m, &branches[0]))
        .is_err());
    assert!(!f
        .ws
        .call(&delegate, "matter.get", json!({"id":m["id"]}))
        .unwrap()
        .to_string()
        .contains("合成法官"));
    assert!(f
        .ws
        .call(
            &Identity::Owner,
            "receipt.get",
            json!({"requestId":saved[0].1["requestId"]})
        )
        .is_err());
    assert!(store.exists());
    assert!(!root.join("case-contacts.sqlite").exists());

    // Ordinary case updates don't change the workspace token or profile revisions.
    let token = f.ws.desktop_case_contact_scope().unwrap();
    let updated=f.call("work.record",json!({"id":m["id"],"branchId":branches[0]["id"],"revision":m["revision"],"requestId":request(),"note":"虚构工作记录","minutes":1}));
    assert_eq!(f.ws.desktop_case_contact_scope().unwrap(), token);
    assert_eq!(
        f.private("get", get_args(&updated, &branches[0])).unwrap(),
        saved[0].0
    );
    let done=f.call("branch.update",json!({"id":m["id"],"branchId":branches[1]["id"],"revision":updated["revision"],"requestId":request(),"done":true}));
    let read = f.private("get", get_args(&done, &branches[1])).unwrap();
    assert_eq!(read["editable"], false);
    assert!(f
        .private("save", save_args(&done, &read, blank_json(), &request()))
        .is_err());
    let archived = f.call(
        "matter.update",
        json!({"id":m["id"],"revision":done["revision"],"requestId":request(),"status":"archived"}),
    );
    let read = f.private("get", get_args(&archived, &branches[0])).unwrap();
    assert_eq!(read["editable"], false);
    assert!(f.private("save", saved[0].1.clone()).is_err()); // archived replay denied
    assert!(f
        .private(
            "save",
            save_args(&archived, &read, blank_json(), &request())
        )
        .is_err());
}
fn blank_json() -> Value {
    serde_json::to_value(Fields::default()).unwrap()
}

#[test]
fn concurrent_stale_requests_only_one_commits_and_invalid_parameters_refuse() {
    let f = Fixture::new();
    let m = f.create("虚构并发案");
    let b = &m["branches"][0];
    let initial = f.private("get", get_args(&m, b)).unwrap();
    let invalid = save_args(&m, &initial, json!({"courtCaseNo":false}), &request());
    assert!(f.private("save", invalid).is_err());
    let mut invalid = save_args(&m, &initial, fields("虚构案号XXXX", "001"), &request());
    invalid["fields"]["judgeName"] = "含\n控制".into();
    assert!(f.private("save", invalid).is_err());
    let barrier = Arc::new(Barrier::new(2));
    let mut jobs = Vec::new();
    for s in ["001", "002"] {
        let ws = f.ws.clone();
        let barrier = barrier.clone();
        let args = save_args(&m, &initial, fields("虚构案号XXXX", s), &request());
        let scope = ws.desktop_case_contact_scope().unwrap();
        jobs.push(thread::spawn(move || {
            barrier.wait();
            ws.desktop_case_contacts(ws.root.to_str().unwrap(), &scope, "save", args)
        }));
    }
    assert_eq!(
        jobs.into_iter()
            .map(|job| job.join().unwrap().is_ok())
            .filter(|ok| *ok)
            .count(),
        1
    );
    let now = f.private("get", get_args(&m, b)).unwrap();
    assert_eq!(now["revision"], 1);
}

#[test]
fn physical_workspace_replacement_copy_and_stale_scope_are_not_reused() {
    let f = Fixture::new();
    let m = f.create("虚构身份案");
    let b = &m["branches"][0];
    let old_scope = f.ws.desktop_case_contact_scope().unwrap();
    let before = f.private("get", get_args(&m, b)).unwrap();
    let saved = f
        .private(
            "save",
            save_args(
                &m,
                &before,
                fields("（XXXX）虚构执恢XXXX号", "001"),
                &request(),
            ),
        )
        .unwrap();
    let (_, store) = location(&f.ws.home, &f.ws.root).unwrap();
    let original = fs::read(&store).unwrap();
    // Copy a dossier with identical public UUIDs into a separate workspace.
    let copied_root = f._dir.path().join("other-workspace");
    let other = Workspace::new(f.ws.home.clone(), false, Some(copied_root.clone())).unwrap();
    let copied_case = copied_root.join("虚构副本");
    fs::create_dir(&copied_case).unwrap();
    fs::copy(
        Path::new(m["path"].as_str().unwrap()).join("案卷台账.json"),
        copied_case.join("案卷台账.json"),
    )
    .unwrap();
    let copied = other
        .call(
            &Identity::Owner,
            "matter.connect",
            json!({"path":copied_case,"requestId":request()}),
        )
        .unwrap();
    assert_eq!(copied["id"], m["id"]);
    assert_eq!(copied["branches"][0]["id"], b["id"]);
    let fresh = other.desktop_case_contact_scope().unwrap();
    assert_ne!(fresh, old_scope);
    assert!(other
        .desktop_case_contacts(
            other.root.to_str().unwrap(),
            &old_scope,
            "get",
            get_args(&copied, b)
        )
        .is_err());
    assert_eq!(
        other
            .desktop_case_contacts(
                other.root.to_str().unwrap(),
                &fresh,
                "get",
                get_args(&copied, b)
            )
            .unwrap()["revision"],
        0
    );
    // Same-path replacement retains UUIDs but the workspace and ledger physical
    // objects differ. Neither the old scope nor a freshly observed token reuses the store.
    let parked = f._dir.path().join("parked-original");
    fs::rename(&f.ws.root, &parked).unwrap();
    fs::create_dir(&f.ws.root).unwrap();
    fs::copy(
        parked.join("ledger.sqlite"),
        f.ws.root.join("ledger.sqlite"),
    )
    .unwrap();
    let actual = workspace_binding(&f.ws.root).unwrap();
    assert_ne!(f.ws.desktop_case_contact_scope().unwrap(), old_scope);
    assert!(f
        .ws
        .desktop_case_contacts(
            f.ws.root.to_str().unwrap(),
            &old_scope,
            "get",
            get_args(&m, b)
        )
        .is_err());
    assert!(open(&f.ws.home, &f.ws.root, &actual, false).is_err());
    assert_eq!(fs::read(&store).unwrap(), original);
    // Restoring the exact same physical original supports a new explicit read.
    let displaced = f._dir.path().join("parked-replacement");
    fs::rename(&f.ws.root, &displaced).unwrap();
    fs::rename(&parked, &f.ws.root).unwrap();
    assert_eq!(f.ws.desktop_case_contact_scope().unwrap(), old_scope);
    assert_eq!(f.private("get", get_args(&m, b)).unwrap(), saved);
}

#[test]
fn original_verified_relocation_can_retain_same_physical_identity_but_copy_cannot() {
    let f = Fixture::new();
    let m = f.create("虚构定位案");
    let b = &m["branches"][0];
    let initial = f.private("get", get_args(&m, b)).unwrap();
    let saved = f
        .private(
            "save",
            save_args(
                &m,
                &initial,
                fields("旧格式合成案号XXXX", "001"),
                &request(),
            ),
        )
        .unwrap();
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let new = f.ws.root.join("原件新目录");
    fs::rename(&old, &new).unwrap();
    assert!(f.private("get", get_args(&m, b)).is_err());
    let preview = f.call(
        "matter.rebind.preview",
        json!({"id":m["id"],"revision":m["revision"],"path":new}),
    );
    assert_eq!(preview["identityStatus"], "matched");
    let moved=f.call("matter.rebind",json!({"id":preview["id"],"revision":preview["revision"],"path":preview["path"],
        "previousPath":preview["previousPath"],"hash":preview["hash"],"targetIdentity":preview["targetIdentity"],"requestId":request()}));
    assert!(f.private("get", get_args(&m, b)).is_err()); // old snapshot path
    assert_eq!(f.private("get", get_args(&moved, b)).unwrap(), saved);
    let copy = f.ws.root.join("同UUID副本");
    fs::create_dir(&copy).unwrap();
    fs::copy(new.join("案卷台账.json"), copy.join("案卷台账.json")).unwrap();
    let parked = f.ws.root.join("原件暂移");
    fs::rename(&new, &parked).unwrap();
    assert!(f
        .ws
        .call(
            &Identity::Owner,
            "matter.rebind.preview",
            json!({"id":moved["id"],"revision":moved["revision"],"path":copy})
        )
        .is_err());
    assert!(f.private("get", get_args(&moved, b)).is_err());
    // Even if a future authorized ledger flow accepts another physical
    // directory with the same UUID, the private row rejects its identity.
    let binding = workspace_binding(&f.ws.root).unwrap();
    let db = open(&f.ws.home, &f.ws.root, &binding, false).unwrap();
    let copied_identity = identity::read(&copy, true).unwrap();
    assert!(stored(
        db.as_ref(),
        m["id"].as_str().unwrap(),
        b["id"].as_str().unwrap(),
        &copied_identity
    )
    .is_err());
}

#[cfg(target_os = "linux")]
#[test]
fn unsupported_separate_storage_home_refuses_private_scope_without_touching_case() {
    let f = Fixture::new();
    let m = f.create("虚构本机案件");
    let branch = &m["branches"][0];
    let scope = f.ws.desktop_case_contact_scope().unwrap();
    assert!(local_storage_home(&f.ws.home).is_ok());
    // Only inspect the system mount root's metadata, not its contents. Never
    // create a private store, ledger, or lock on an unsupported volume.
    let separate = Workspace {
        root: f.ws.root.clone(),
        home: PathBuf::from("/proc"),
        demo: false,
    };
    assert!(local_storage_home(&separate.home).is_err());
    assert!(separate.desktop_case_contact_scope().is_none());
    assert_eq!(
        separate.desktop_case_contacts(
            separate.root.to_str().unwrap(),
            &scope,
            "get",
            get_args(&m, branch),
        ),
        Err(UNAVAILABLE.into())
    );
    assert_eq!(
        f.private("get", get_args(&m, branch)).unwrap()["revision"],
        0
    );
    assert!(!f.ws.home.join(STORE).exists());
    assert_eq!(f.call("matter.get", json!({"id":m["id"]}))["id"], m["id"]);
}
