use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf};
use suitagent_ledger::execute;
use uuid::Uuid;

struct Workspace(PathBuf);
impl Workspace {
    fn new() -> Self {
        let base = std::env::var_os("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target"));
        let p = base
            .join("ledger-synthetic-tests")
            .join(Uuid::new_v4().to_string());
        fs::create_dir_all(&p).unwrap();
        Self(p)
    }
    fn call(&self, op: &str, p: Value) -> Value {
        execute(&self.0, op, &p).unwrap()
    }
    fn create(&self) -> Value {
        self.call("matter.create",json!({"name":"合成青禾","client":"虚构客户","kind":"诉讼","branchName":"一审","requestId":"create-1","actor":"测试"}))
    }
}
fn hash(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}

#[test]
fn full_flow_revisions_retry_and_receipts() {
    let w = Workspace::new();
    let create = json!({"name":"合成青禾","client":"虚构客户","kind":"诉讼","branchName":"一审","requestId":"create-1","actor":"测试"});
    let a = w.call("matter.create", create.clone());
    assert_eq!(a["revision"], 1);
    assert_eq!(w.call("matter.create", create.clone()), a);
    let mut conflict = create;
    conflict["client"] = json!("另一意图");
    assert!(execute(&w.0, "matter.create", &conflict).is_err());
    let id = a["id"].as_str().unwrap();
    let b = a["branches"][0]["id"].as_str().unwrap();
    let old = json!({"id":id,"branchId":b,"revision":0,"requestId":"stale","actor":"测试","note":"电话","minutes":15});
    assert!(execute(&w.0, "work.record", &old)
        .unwrap_err()
        .contains("修订冲突"));
    let p = json!({"id":id,"branchId":b,"revision":1,"requestId":"record-1","actor":"测试","note":"回电","minutes":15,"next":"补材料","reviewAt":"2026-12-30T09:30"});
    let m = w.call("work.record", p.clone());
    assert_eq!(m["revision"], 2);
    assert_eq!(m["records"].as_array().unwrap().len(), 1);
    assert_eq!(m["branches"][0]["next"], "补材料");
    assert_eq!(w.call("work.record", p), m);
    let receipt = w.call("receipt.get", json!({"requestId":"record-1"}));
    assert_eq!(receipt["id"], id);
    assert_eq!(receipt["op"], "work.record");
    assert_eq!(receipt["result"], m);
    let added=w.call("branch.add",json!({"id":id,"revision":2,"requestId":"add","actor":"测试","name":"保全","due":"2027-01-01"}));
    assert_eq!(added["branches"].as_array().unwrap().len(), 2);
    let b2 = added["branches"][1]["id"].as_str().unwrap();
    let updated = w.call(
        "branch.update",
        json!({"id":id,"branchId":b2,"revision":3,"requestId":"edit","actor":"测试","done":true}),
    );
    assert_eq!(updated["branches"][1]["done"], true);
    let changed=w.call("matter.update",json!({"id":id,"revision":4,"requestId":"change","actor":"测试","status":"watching","accepted":true,"client":""}));
    assert_eq!(changed["revision"], 5);
    assert_eq!(changed["client"], "");
    assert_eq!(w.call("matter.get", json!({"id":id})), changed);
    assert_eq!(
        w.call("matter.list", json!({})).as_array().unwrap().len(),
        1
    );
    let invalid = json!({"id":id,"branchId":b,"revision":5,"requestId":"bad-date","actor":"测试","reviewAt":"2026-02-30"});
    assert!(execute(&w.0, "branch.update", &invalid).is_err());
    assert!(execute(&w.0,"matter.create",&json!({"name":"合成青禾","client":"虚构","kind":"诉讼","branchName":"一审","requestId":"duplicate","actor":"测试"})).is_err());
    assert!(execute(&w.0,"matter.create",&json!({"name":"../逃逸","client":"虚构","kind":"诉讼","branchName":"一审","requestId":"traverse","actor":"测试"})).is_err());
}

#[test]
fn connect_is_read_only_adopt_and_external_edit_protection() {
    let w = Workspace::new();
    let old = w.0.join("旧案");
    fs::create_dir(&old).unwrap();
    fs::write(old.join("原始.txt"), "原件").unwrap();
    let m = w.call(
        "matter.connect",
        json!({"path":old,"requestId":"connect","actor":"测试"}),
    );
    assert_eq!(m["writable"], false);
    assert_eq!(m["revision"], 0);
    assert_eq!(fs::read_dir(&old).unwrap().count(), 1);
    let id = m["id"].as_str().unwrap();
    let adopted=w.call("matter.adopt",json!({"id":id,"revision":0,"name":"旧案","client":"客户","kind":"非诉","branchName":"咨询","requestId":"adopt","actor":"测试"}));
    assert_eq!(adopted["revision"], 1);
    assert_eq!(fs::read_to_string(old.join("原始.txt")).unwrap(), "原件");
    let ledger = old.join("案卷台账.json");
    fs::write(&ledger, "外部修改").unwrap();
    let read = w.call("matter.get", json!({"id":id}));
    assert_eq!(read["writable"], false);
    assert!(read["error"].as_str().unwrap().contains("外部修改"));
    assert!(execute(
        &w.0,
        "matter.update",
        &json!({"id":id,"revision":1,"requestId":"fail","actor":"测试","name":"不可覆盖"})
    )
    .is_err());
    assert_eq!(fs::read_to_string(&ledger).unwrap(), "外部修改");
    fs::remove_dir_all(&old).unwrap();
    let read = w.call("matter.get", json!({"id":id}));
    assert_eq!(read["writable"], false);
    assert!(read["error"].as_str().unwrap().contains("目录"));
}

#[test]
fn recover_interrupted_after_file_before_receipt() {
    let w = Workspace::new();
    let m = w.create();
    let id = m["id"].as_str().unwrap();
    let dir = PathBuf::from(m["path"].as_str().unwrap());
    let file = dir.join("案卷台账.json");
    let old = fs::read(&file).unwrap();
    let mut doc: Value = serde_json::from_slice(&old).unwrap();
    doc["matter"]["revision"] = json!(2);
    doc["matter"]["name"] = json!("已落盘");
    let bytes = serde_json::to_vec_pretty(&doc).unwrap();
    let result = serde_json::to_string(&doc["matter"]).unwrap();
    let p = json!({"id":id,"revision":1,"requestId":"interrupted","actor":"测试","name":"已落盘"});
    let intent = serde_json::to_string(&json!({"op":"matter.update","params":p})).unwrap();
    let c = Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute(
        "INSERT INTO pending VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            "interrupted",
            intent,
            "matter.update",
            id,
            2,
            dir.to_str().unwrap(),
            hash(&old),
            hash(&bytes),
            bytes,
            result
        ],
    )
    .unwrap();
    drop(c);
    fs::write(&file, &bytes).unwrap();
    let recovered = w.call("receipt.get", json!({"requestId":"interrupted"}));
    assert_eq!(recovered["revision"], 2);
    assert_eq!(w.call("matter.update", p)["name"], "已落盘");
    assert_eq!(w.call("matter.get", json!({"id":id}))["revision"], 2);
}

#[test]
fn connect_existing_and_reject_unsupported_document() {
    let a = Workspace::new();
    let m = a.create();
    let dir = m["path"].as_str().unwrap();
    let b = Workspace::new();
    let connected = b.call(
        "matter.connect",
        json!({"path":dir,"requestId":"connect-existing","actor":"测试"}),
    );
    assert_eq!(connected["id"], m["id"]);
    assert_eq!(connected["writable"], true);
    let other = b.0.join("坏格式");
    fs::create_dir(&other).unwrap();
    fs::write(other.join("案卷台账.json"), r#"{"schema":999}"#).unwrap();
    assert!(execute(
        &b.0,
        "matter.connect",
        &json!({"path":other,"requestId":"bad","actor":"测试"})
    )
    .is_err());
    assert_eq!(fs::read_dir(other).unwrap().count(), 1);
}

#[test]
fn pending_before_write_can_be_retried_and_conflict_stops_recovery() {
    let w = Workspace::new();
    let m = w.create();
    let id = m["id"].as_str().unwrap();
    let dir = PathBuf::from(m["path"].as_str().unwrap());
    let file = dir.join("案卷台账.json");
    let bytes = fs::read(&file).unwrap();
    let p = json!({"id":id,"revision":1,"requestId":"pre-write","actor":"测试","name":"已重试"});
    let intent = serde_json::to_string(&json!({"op":"matter.update","params":p})).unwrap();
    let c = Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute(
        "INSERT INTO pending VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            "pre-write",
            intent,
            "matter.update",
            id,
            2,
            dir.to_str().unwrap(),
            hash(&bytes),
            "future-hash",
            bytes,
            serde_json::to_string(&m).unwrap()
        ],
    )
    .unwrap();
    drop(c);
    let updated = w.call("matter.update", p);
    assert_eq!(updated["name"], "已重试");
    assert_eq!(updated["revision"], 2);
    let bytes = fs::read(&file).unwrap();
    let c = Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute(
        "INSERT INTO pending VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            "uncertain",
            "{}",
            "matter.update",
            id,
            3,
            dir.to_str().unwrap(),
            hash(&bytes),
            "future-hash",
            bytes,
            serde_json::to_string(&updated).unwrap()
        ],
    )
    .unwrap();
    drop(c);
    fs::write(&file, "并发外改").unwrap();
    assert!(
        execute(&w.0, "receipt.get", &json!({"requestId":"uncertain"}))
            .unwrap_err()
            .contains("人工核对")
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), "并发外改");
}

#[test]
fn engagement_reference_validation_and_old_defaults() {
    let w = Workspace::new();
    let m = w.create();
    let id = m["id"].as_str().unwrap();
    let bid = m["branches"][0]["id"].as_str().unwrap();
    assert_eq!(
        m["engagement"],
        json!({"contract":"待核","payment":"待核","firm":"待核"})
    );
    let update = w.call("matter.update",json!({"id":id,"revision":1,"requestId":"eng","actor":"测试","accepted":false,"engagement":{"payment":"已完成"}}));
    assert_eq!(update["engagement"]["payment"], "已完成");
    assert_eq!(update["accepted"], false);
    assert!(execute(&w.0,"matter.update",&json!({"id":id,"revision":2,"requestId":"engbad","actor":"测试","engagement":{"firm":"是"}})).is_err());
    for (i, r) in [
        json!({"path":"../原件"}),
        json!({"path":"/原件"}),
        json!({"path":"C:/原件"}),
        json!({"path":"原件","page":0}),
        json!({"path":"原件","quote":"x".repeat(4097)}),
    ]
    .iter()
    .enumerate()
    {
        assert!(execute(&w.0,"work.record",&json!({"id":id,"branchId":bid,"revision":2,"requestId":format!("ref-{i}"),"actor":"测试","note":"记录","minutes":1,"reference":r})).is_err());
    }
    let recorded=w.call("work.record",json!({"id":id,"branchId":bid,"revision":2,"requestId":"ref-ok","actor":"测试","note":"记录","minutes":1,"reference":{"path":"材料/虚构.pdf","page":2,"quote":"摘要"}}));
    assert_eq!(recorded["records"][0]["reference"]["page"], 2);
    let db = Connection::open(w.0.join("ledger.sqlite")).unwrap();
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM history_content WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 2);
}

#[test]
fn pending_conflict_is_isolated_from_other_matters() {
    let w = Workspace::new();
    let m = w.create();
    let id = m["id"].as_str().unwrap();
    let other=w.call("matter.create",json!({"name":"另一合成","client":"","kind":"非诉","branchName":"咨询","requestId":"other","actor":"测试"}));
    let dir = PathBuf::from(m["path"].as_str().unwrap());
    let file = dir.join("案卷台账.json");
    let old = fs::read(&file).unwrap();
    let c = Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute(
        "INSERT INTO pending VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            "lost",
            "{}",
            "matter.update",
            id,
            2,
            dir.to_str().unwrap(),
            hash(&old),
            "other",
            old,
            serde_json::to_string(&m).unwrap()
        ],
    )
    .unwrap();
    drop(c);
    fs::write(file, "冲突").unwrap();
    assert_eq!(w.call("matter.get", json!({"id":id}))["writable"], false);
    assert!(execute(&w.0, "receipt.get", &json!({"requestId":"lost"}))
        .unwrap_err()
        .contains("人工核对"));
    let oid = other["id"].as_str().unwrap();
    assert_eq!(
        w.call(
            "matter.update",
            json!({"id":oid,"revision":1,"requestId":"other-update","actor":"测试","client":"合成"})
        )["revision"],
        2
    );
}

fn insert_create_pending(w: &Workspace, request: &str, stage: &str) -> (Value, PathBuf, PathBuf) {
    let _ = w.call("matter.list", json!({}));
    let base = w.0.join("案卷");
    fs::create_dir_all(&base).unwrap();
    let dir = base.join(format!("恢复-{request}"));
    let id = Uuid::new_v4().to_string();
    let bid = Uuid::new_v4().to_string();
    let p = json!({"name":format!("恢复-{request}"),"client":"虚构","kind":"诉讼","branchName":"一审","requestId":request,"actor":"测试"});
    let m = json!({"id":id,"name":format!("恢复-{request}"),"client":"虚构","kind":"诉讼","status":"active","accepted":false,"engagement":{"contract":"待核","payment":"待核","firm":"待核"},"path":dir,"revision":1,"writable":true,"updatedAt":"2026-12-26T09:00","branches":[{"id":bid,"name":"一审","stage":"","blocker":"","next":"","owner":"","reviewAt":"","due":"","done":false}],"records":[]});
    let bytes = serde_json::to_vec_pretty(&json!({"schema":1,"matter":m})).unwrap();
    let temp = base.join(format!(".suitagent-create-{id}"));
    let c = Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute(
        "INSERT INTO pending VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            request,
            serde_json::to_string(&json!({"op":"matter.create","params":p})).unwrap(),
            "matter.create",
            id,
            1,
            dir.to_str().unwrap(),
            "",
            hash(&bytes),
            bytes,
            serde_json::to_string(&m).unwrap()
        ],
    )
    .unwrap();
    drop(c);
    if stage == "empty-temp" || stage == "staged" {
        fs::create_dir(&temp).unwrap();
    }
    if stage == "staged" {
        fs::write(temp.join("案卷台账.json"), &bytes).unwrap();
    }
    if stage == "renamed" {
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("案卷台账.json"), &bytes).unwrap();
    }
    if stage == "foreign" {
        fs::create_dir(&dir).unwrap();
    }
    (p, dir, temp)
}

#[test]
fn create_recovers_crash_at_each_stage_without_adopting_foreign_directory() {
    for stage in ["intent", "empty-temp", "staged", "renamed", "foreign"] {
        let w = Workspace::new();
        let (p, dir, _) = insert_create_pending(&w, stage, stage);
        if stage == "foreign" {
            assert!(execute(&w.0, "matter.create", &p).is_err());
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
            assert_eq!(
                w.call("matter.list", json!({})).as_array().unwrap().len(),
                0
            );
        } else {
            let m = w.call("matter.create", p.clone());
            assert_eq!(m["revision"], 1);
            assert_eq!(w.call("matter.create", p.clone()), m);
            assert_eq!(
                w.call("receipt.get", json!({"requestId":stage}))["id"],
                m["id"]
            );
        }
        let mut altered = p;
        altered["client"] = json!("不同");
        assert!(execute(&w.0, "matter.create", &altered).is_err());
    }
}

#[cfg(unix)]
#[test]
fn unix_private_permissions_readonly_and_symlink_rejected() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let w = Workspace::new();
    let m = w.create();
    let dir = PathBuf::from(m["path"].as_str().unwrap());
    let file = dir.join("案卷台账.json");
    assert_eq!(
        fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(
        fs::metadata(w.0.join("ledger.sqlite"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    fs::set_permissions(&file, fs::Permissions::from_mode(0o400)).unwrap();
    let id = m["id"].as_str().unwrap();
    assert_eq!(w.call("matter.get", json!({"id":id}))["writable"], false);
    assert!(execute(
        &w.0,
        "matter.update",
        &json!({"id":id,"revision":1,"requestId":"readonly","actor":"测试","client":"x"})
    )
    .is_err());
    let external = w.0.join("external");
    fs::create_dir(&external).unwrap();
    symlink(&file, external.join("案卷台账.json")).unwrap();
    assert!(execute(
        &w.0,
        "matter.connect",
        &json!({"path":external,"requestId":"symlink","actor":"测试"})
    )
    .is_err());
}

#[test]
fn invalid_document_ids_duplicate_branches_and_dates_are_rejected() {
    let w = Workspace::new();
    let m = w.create();
    let file = PathBuf::from(m["path"].as_str().unwrap()).join("案卷台账.json");
    let doc: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    for i in 0..3 {
        let w2 = Workspace::new();
        let dir = w2.0.join("导入");
        fs::create_dir(&dir).unwrap();
        let mut d = doc.clone();
        match i {
            0 => d["matter"]["id"] = json!("../bad"),
            1 => {
                let b = d["matter"]["branches"][0].clone();
                d["matter"]["branches"].as_array_mut().unwrap().push(b);
            }
            _ => d["matter"]["branches"][0]["due"] = json!("2026-02-30"),
        }
        fs::write(dir.join("案卷台账.json"), serde_json::to_vec(&d).unwrap()).unwrap();
        assert!(execute(
            &w2.0,
            "matter.connect",
            &json!({"path":dir,"requestId":"import","actor":"测试"})
        )
        .is_err());
    }
}

#[test]
fn exchange_interruption_with_unexpected_displaced_file_is_quarantined() {
    let w = Workspace::new();
    let m = w.create();
    let id = m["id"].as_str().unwrap();
    let dir = PathBuf::from(m["path"].as_str().unwrap());
    let file = dir.join("案卷台账.json");
    let old = fs::read(&file).unwrap();
    let mut d: Value = serde_json::from_slice(&old).unwrap();
    d["matter"]["revision"] = json!(2);
    d["matter"]["client"] = json!("新值");
    let bytes = serde_json::to_vec_pretty(&d).unwrap();
    let p = json!({"id":id,"revision":1,"requestId":"race","actor":"测试","client":"新值"});
    let c = Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute(
        "INSERT INTO pending VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            "race",
            serde_json::to_string(&json!({"op":"matter.update","params":p})).unwrap(),
            "matter.update",
            id,
            2,
            dir.to_str().unwrap(),
            hash(&old),
            hash(&bytes),
            bytes,
            serde_json::to_string(&d["matter"]).unwrap()
        ],
    )
    .unwrap();
    drop(c);
    fs::write(&file, &bytes).unwrap();
    let displaced = dir.join(format!(".suitagent-write-{}.tmp", hash(b"race")));
    fs::write(&displaced, "并发原文").unwrap();
    assert!(execute(&w.0, "matter.update", &p)
        .unwrap_err()
        .contains("冲突"));
    assert_eq!(fs::read_to_string(displaced).unwrap(), "并发原文");
    assert!(execute(&w.0, "receipt.get", &json!({"requestId":"race"})).is_err());
}

#[test]
fn old_document_without_new_fields_defaults_safely() {
    let a = Workspace::new();
    let m = a.create();
    let dir = PathBuf::from(m["path"].as_str().unwrap());
    let file = dir.join("案卷台账.json");
    let mut d: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    d["matter"].as_object_mut().unwrap().remove("engagement");
    fs::write(file, serde_json::to_vec_pretty(&d).unwrap()).unwrap();
    let b = Workspace::new();
    let connected = b.call(
        "matter.connect",
        json!({"path":dir,"requestId":"legacy","actor":"测试"}),
    );
    assert_eq!(connected["engagement"]["contract"], "待核");
}
