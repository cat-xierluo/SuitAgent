use serde_json::{json, Value};
use std::{fs, path::PathBuf};
use suitagent_ledger::execute;
use uuid::Uuid;

struct W(PathBuf);
impl W {
    fn new() -> Self {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("rebind-tests")
            .join(Uuid::new_v4().to_string());
        fs::create_dir_all(&p).unwrap();
        Self(fs::canonicalize(p).unwrap())
    }
    fn call(&self, op: &str, p: Value) -> Value {
        execute(&self.0, op, &p).unwrap()
    }
    fn create(&self, name: &str) -> Value {
        self.call("matter.create", json!({"name":name,"client":"虚构","kind":"诉讼","branchName":"一审","requestId":name,"actor":"测试"}))
    }
    fn preview(&self, m: &Value, path: &std::path::Path) -> Value {
        self.call(
            "matter.rebind.preview",
            json!({"id":m["id"],"revision":m["revision"],"path":path}),
        )
    }
    fn args(pre: &Value) -> Value {
        json!({"id":pre["id"],"revision":pre["revision"],"path":pre["path"],"previousPath":pre["previousPath"],"hash":pre["hash"],"targetIdentity":pre["targetIdentity"],"requestId":"rebind","actor":"测试"})
    }
}
impl Drop for W {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn moved_rebind_receipt_and_continue_record() {
    let w = W::new();
    let m = w.create("虚构甲");
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let new = w.0.join("新地址");
    let before = fs::read(old.join("案卷台账.json")).unwrap();
    fs::rename(&old, &new).unwrap();
    let pre = w.preview(&m, &new);
    assert_eq!(pre["identityStatus"], "matched");
    let args = W::args(&pre);
    let moved = w.call("matter.rebind", args.clone());
    assert_eq!(moved["path"], new.to_str().unwrap());
    assert_eq!(moved["revision"], m["revision"]);
    assert_eq!(fs::read(new.join("案卷台账.json")).unwrap(), before);
    assert_eq!(w.call("matter.rebind", args.clone()), moved);
    assert_eq!(
        w.call("receipt.get", json!({"requestId":"rebind"}))["result"],
        moved
    );
    let mut conflict = args;
    conflict["actor"] = json!("不同人");
    assert!(execute(&w.0, "matter.rebind", &conflict).is_err());
    let record = w.call("work.record", json!({"id":m["id"],"revision":1,"branchId":m["branches"][0]["id"],"note":"虚构记录","minutes":15,"requestId":"work","actor":"测试"}));
    assert_eq!(record["revision"], 2);
    assert_eq!(record["path"], new.to_str().unwrap());
    assert_eq!(
        w.call("matter.get", json!({"id":m["id"]}))["records"][0]["note"],
        "虚构记录"
    );
}

#[test]
fn rejects_copy_wrong_case_stale_and_restored_original() {
    let w = W::new();
    let m = w.create("虚构甲");
    let other = w.create("虚构乙");
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let copy = w.0.join("副本");
    fs::create_dir(&copy).unwrap();
    fs::copy(old.join("案卷台账.json"), copy.join("案卷台账.json")).unwrap();
    let connect = execute(
        &w.0,
        "matter.connect",
        &json!({"path":copy,"requestId":"copy","actor":"测试"}),
    )
    .unwrap_err();
    assert!(connect.contains("重新定位"));
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":m["id"],"revision":1,"path":copy})
    )
    .is_err());
    let moved = w.0.join("移动");
    fs::rename(&old, &moved).unwrap();
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":m["id"],"revision":0,"path":moved})
    )
    .is_err());
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":m["id"],"revision":1,"path":other["path"]})
    )
    .is_err());
    let pre = w.preview(&m, &moved);
    fs::create_dir(&old).unwrap();
    assert!(execute(&w.0, "matter.rebind", &W::args(&pre))
        .unwrap_err()
        .contains("仍然存在"));
    assert_eq!(
        w.call("matter.get", json!({"id":m["id"]}))["path"],
        old.to_str().unwrap()
    );
}

#[test]
fn refuses_modified_target_and_pending() {
    let w = W::new();
    let m = w.create("虚构甲");
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let new = w.0.join("移动");
    fs::rename(old, &new).unwrap();
    let pre = w.preview(&m, &new);
    fs::write(new.join("案卷台账.json"), "外部修改").unwrap();
    assert!(execute(&w.0, "matter.rebind", &W::args(&pre)).is_err());
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute("INSERT INTO pending VALUES('pending','intent','work.record',?1,2,'missing','a','b',x'00','{}')",[m["id"].as_str().unwrap()]).unwrap();
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":m["id"],"revision":1,"path":new})
    )
    .unwrap_err()
    .contains("未确认"));
}

#[cfg(unix)]
#[test]
fn rejects_symlink_ancestor() {
    use std::os::unix::fs::symlink;
    let w = W::new();
    let m = w.create("虚构甲");
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let parent = w.0.join("真实");
    fs::create_dir(&parent).unwrap();
    let new = parent.join("案卷");
    fs::rename(old, &new).unwrap();
    let alias = w.0.join("链接");
    symlink(&parent, &alias).unwrap();
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":m["id"],"revision":1,"path":alias.join("案卷")})
    )
    .unwrap_err()
    .contains("符号链接"));
}

#[test]
fn legacy_initializes_only_on_verified_original_read() {
    let w = W::new();
    let m = w.create("旧库甲");
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute("DELETE FROM directory_identity", []).unwrap();
    let bytes = fs::read(old.join("案卷台账.json")).unwrap();
    fs::write(old.join("案卷台账.json"), "坏数据").unwrap();
    w.call("matter.get", json!({"id":m["id"]}));
    let count: i64 = c
        .query_row("SELECT count(*) FROM directory_identity", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
    fs::write(old.join("案卷台账.json"), bytes).unwrap();
    w.call("matter.get", json!({"id":m["id"]}));
    let count: i64 = c
        .query_row("SELECT count(*) FROM directory_identity", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
    let new = w.0.join("移位");
    fs::rename(&old, &new).unwrap();
    assert_eq!(w.preview(&m, &new)["identityStatus"], "matched");
}

#[test]
fn unknown_identity_requires_explicit_confirmation_and_same_target() {
    let w = W::new();
    let m = w.create("旧库乙");
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute("DELETE FROM directory_identity", []).unwrap();
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let new = w.0.join("移位");
    fs::rename(old, &new).unwrap();
    let pre = w.preview(&m, &new);
    assert_eq!(pre["identityStatus"], "unknown");
    let mut args = W::args(&pre);
    assert!(execute(&w.0, "matter.rebind", &args)
        .unwrap_err()
        .contains("未验证"));
    args["acceptUnverified"] = json!(true);
    args["targetIdentity"] = Value::Null;
    assert!(execute(&w.0, "matter.rebind", &args)
        .unwrap_err()
        .contains("预览"));
    args["targetIdentity"] = pre["targetIdentity"].clone();
    assert_eq!(w.call("matter.rebind", args)["path"], new.to_str().unwrap());
}

#[test]
fn known_identity_rejects_byte_identical_copy_and_replacement_after_preview() {
    let w = W::new();
    let m = w.create("副本案");
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let copy = w.0.join("副本");
    fs::create_dir(&copy).unwrap();
    fs::copy(old.join("案卷台账.json"), copy.join("案卷台账.json")).unwrap();
    let moved = w.0.join("移位");
    fs::rename(&old, &moved).unwrap();
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":m["id"],"revision":1,"path":copy})
    )
    .unwrap_err()
    .contains("身份"));
    let pre = w.preview(&m, &moved);
    fs::rename(&moved, w.0.join("原件保留")).unwrap();
    fs::rename(copy, &moved).unwrap();
    assert!(execute(&w.0, "matter.rebind", &W::args(&pre))
        .unwrap_err()
        .contains("身份"));
}

#[cfg(unix)]
#[test]
fn rejects_hardlinked_ledger_and_preserves_bound_identity() {
    let w = W::new();
    let m = w.create("硬链接案");
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let new = w.0.join("移位");
    fs::rename(&old, &new).unwrap();
    fs::hard_link(new.join("案卷台账.json"), w.0.join("另一个链接")).unwrap();
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":m["id"],"revision":1,"path":new})
    )
    .unwrap_err()
    .contains("硬链接"));
}

#[test]
fn original_replaced_with_copy_cannot_overwrite_identity() {
    let w = W::new();
    let m = w.create("原目录替换");
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let displaced = w.0.join("原件");
    fs::rename(&old, &displaced).unwrap();
    fs::create_dir(&old).unwrap();
    fs::copy(displaced.join("案卷台账.json"), old.join("案卷台账.json")).unwrap();
    assert_eq!(
        w.call("matter.get", json!({"id":m["id"]}))["writable"],
        false
    );
    assert!(execute(&w.0,"work.record",&json!({"id":m["id"],"revision":1,"branchId":m["branches"][0]["id"],"note":"不应写入","minutes":1,"requestId":"test","actor":"测试"})).unwrap_err().contains("身份"));
    fs::remove_dir_all(old).unwrap();
    assert_eq!(w.preview(&m, &displaced)["identityStatus"], "matched");
}

#[test]
fn created_connected_adopted_and_saved_cases_acquire_workspace_identity() {
    let w = W::new();
    let m = w.create("登记身份");
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    let count = |id: &str| -> i64 {
        c.query_row(
            "SELECT count(*) FROM directory_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap()
    };
    let id = m["id"].as_str().unwrap();
    assert_eq!(count(id), 1);
    c.execute("DELETE FROM directory_identity WHERE matter_id=?1", [id])
        .unwrap();
    w.call("work.record", json!({"id":id,"revision":1,"branchId":m["branches"][0]["id"],"note":"保存","minutes":1,"requestId":"save","actor":"测试"}));
    assert_eq!(count(id), 1);
    let old = w.0.join("待接管");
    fs::create_dir(&old).unwrap();
    let connected = w.call(
        "matter.connect",
        json!({"path":old,"requestId":"connect-old","actor":"测试"}),
    );
    let old_id = connected["id"].as_str().unwrap();
    // 仅连接的旧卷也必须区分原目录和同路径的替代目录。
    assert_eq!(count(old_id), 1);
    let parked = w.0.join("临时移走");
    fs::rename(&old, &parked).unwrap();
    fs::create_dir(&old).unwrap();
    assert!(suitagent_ledger::execute(&w.0, "matter.files", &json!({"id":old_id})).is_err());
    fs::remove_dir(&old).unwrap();
    fs::rename(&parked, &old).unwrap();
    w.call("matter.adopt", json!({"id":old_id,"revision":0,"name":"接管","client":"虚构","kind":"诉讼","branchName":"一审","requestId":"adopt","actor":"测试"}));
    assert_eq!(count(old_id), 1);
    let w2 = W::new();
    w2.call(
        "matter.connect",
        json!({"path":old,"requestId":"connect-existing","actor":"测试"}),
    );
    let c2 = rusqlite::Connection::open(w2.0.join("ledger.sqlite")).unwrap();
    let n: i64 = c2
        .query_row(
            "SELECT count(*) FROM directory_identity WHERE matter_id=?1",
            [old_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 1);
}

#[test]
fn unknown_preview_cannot_be_confirmed_after_target_replaced() {
    let w = W::new();
    let m = w.create("未知身份换目录");
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    c.execute("DELETE FROM directory_identity", []).unwrap();
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let new = w.0.join("移动");
    fs::rename(old, &new).unwrap();
    let pre = w.preview(&m, &new);
    assert_eq!(pre["identityStatus"], "unknown");
    let displaced = w.0.join("原始");
    fs::rename(&new, &displaced).unwrap();
    fs::create_dir(&new).unwrap();
    fs::copy(displaced.join("案卷台账.json"), new.join("案卷台账.json")).unwrap();
    let mut args = W::args(&pre);
    args["acceptUnverified"] = json!(true);
    assert!(execute(&w.0, "matter.rebind", &args)
        .unwrap_err()
        .contains("预览"));
}
