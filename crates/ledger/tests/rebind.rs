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

// Probe the filesystem independently. A missing identity in our database on
// a local APFS volume must still fail the test, even if capture has regressed.
#[cfg(target_os = "macos")]
fn local_apfs_fixture() -> Option<W> {
    use std::os::fd::AsRawFd;

    let w = W::new();
    let directory = fs::File::open(&w.0).unwrap();
    let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: the directory stays open and fstatfs initializes the output on success.
    let result = unsafe { libc::fstatfs(directory.as_raw_fd(), info.as_mut_ptr()) };
    assert_eq!(result, 0, "{}", std::io::Error::last_os_error());
    // SAFETY: the call above succeeded.
    let info = unsafe { info.assume_init() };
    let name: Vec<_> = info
        .f_fstypename
        .iter()
        .copied()
        .take_while(|&x| x != 0)
        .map(|c| c as u8)
        .collect();
    if name != b"apfs"
        || info.f_flags & libc::MNT_LOCAL as u32 == 0
        || info.f_flags & (libc::MNT_RDONLY | libc::MNT_SNAPSHOT) as u32 != 0
    {
        eprintln!("SKIP: original-location recovery requires writable local APFS");
        return None;
    }
    Some(w)
}

// A synthetic prior mount changes only the workspace binding, never the case.
#[cfg(target_os = "macos")]
#[test]
fn apfs_original_location_requires_confirmation_and_revalidates() {
    let Some(w) = local_apfs_fixture() else {
        return;
    };
    let m = w.create("原位恢复虚构案");
    let id = m["id"].as_str().unwrap();
    let path = PathBuf::from(m["path"].as_str().unwrap());
    let ledger = path.join("案卷台账.json");
    let original = fs::read(&ledger).unwrap();
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    let identity: String = c
        .query_row(
            "SELECT identity FROM directory_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    let stable: String = c
        .query_row(
            "SELECT identity FROM directory_stable_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .expect("test requires local APFS persistent identity");
    let parts: Vec<_> = identity.split(':').collect();
    let fake = format!(
        "unix:{}:{}",
        parts[1].parse::<u64>().unwrap() + 1000,
        parts[2]
    );
    c.execute(
        "UPDATE directory_identity SET identity=?1 WHERE matter_id=?2",
        rusqlite::params![fake, id],
    )
    .unwrap();
    assert_eq!(w.call("matter.get", json!({"id":id}))["writable"], false);
    let pre = w.preview(&m, &path);
    assert_eq!(pre["identityStatus"], "unknown");
    let mut args = W::args(&pre);
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    args["acceptUnverified"] = json!(true);
    let mut stale = args.clone();
    stale["hash"] = json!("stale");
    assert!(execute(&w.0, "matter.rebind", &stale).is_err());
    stale = args.clone();
    stale["revision"] = json!(2);
    assert!(execute(&w.0, "matter.rebind", &stale).is_err());
    c.execute(
        "INSERT INTO pending VALUES('pending','intent','work.record',?1,2,?2,'a','b',x'00','{}')",
        rusqlite::params![id, m["path"].as_str().unwrap()],
    )
    .unwrap();
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    c.execute("DELETE FROM pending WHERE request_id='pending'", [])
        .unwrap();
    c.execute(
        "UPDATE directory_stable_identity SET identity='apfs:drift' WHERE matter_id=?1",
        [id],
    )
    .unwrap();
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    c.execute(
        "UPDATE directory_stable_identity SET identity=?1 WHERE matter_id=?2",
        rusqlite::params![stable, id],
    )
    .unwrap();
    fs::write(&ledger, b"changed").unwrap();
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    fs::write(&ledger, &original).unwrap();
    let hardlink = w.0.join("hardlink");
    fs::hard_link(&ledger, &hardlink).unwrap();
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    fs::remove_file(hardlink).unwrap();
    let result = w.call("matter.rebind", args.clone());
    assert_eq!(w.call("matter.rebind", args.clone()), result);
    assert_eq!(fs::read(&ledger).unwrap(), original);
    assert_eq!(w.call("matter.get", json!({"id":id}))["writable"], true);
    args["requestId"] = json!("another");
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
}

#[cfg(target_os = "macos")]
#[test]
fn apfs_legacy_manual_recovery_and_conflicts() {
    let Some(w) = local_apfs_fixture() else {
        return;
    };
    let m = w.create("旧身份虚构案");
    let other = w.create("另一虚构案");
    let id = m["id"].as_str().unwrap();
    let other_id = other["id"].as_str().unwrap();
    let path = PathBuf::from(m["path"].as_str().unwrap());
    let ledger = path.join("案卷台账.json");
    let bytes = fs::read(&ledger).unwrap();
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    let identity: String = c
        .query_row(
            "SELECT identity FROM directory_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    let stable: String = c
        .query_row(
            "SELECT identity FROM directory_stable_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    let pieces: Vec<_> = identity.split(':').collect();
    let prior = format!(
        "unix:{}:{}",
        pieces[1].parse::<u64>().unwrap() + 1000,
        pieces[2]
    );
    c.execute(
        "UPDATE directory_identity SET identity=?1 WHERE matter_id=?2",
        rusqlite::params![prior, id],
    )
    .unwrap();
    c.execute(
        "DELETE FROM directory_stable_identity WHERE matter_id=?1",
        [id],
    )
    .unwrap();
    // Changed device must never acquire historical evidence from the current object.
    w.call("matter.get", json!({"id":id}));
    let count: i64 = c
        .query_row(
            "SELECT count(*) FROM directory_stable_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
    let pre = w.preview(&m, &path);
    assert_eq!(pre["identityStatus"], "legacy");
    assert!(pre.get("confirmOriginalId").is_none());
    let mut args = W::args(&pre);
    args["acceptUnverified"] = json!(true);
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    args["confirmOriginalId"] = json!("wrong-case");
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    args["confirmOriginalId"] = json!(id);
    // Evidence added after preview changes its proof even when it describes the same object.
    c.execute(
        "INSERT INTO directory_stable_identity(matter_id,identity) VALUES(?1,?2)",
        rusqlite::params![id, stable],
    )
    .unwrap();
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    c.execute(
        "DELETE FROM directory_stable_identity WHERE matter_id=?1",
        [id],
    )
    .unwrap();
    // A different bound case cannot claim the same stable object.
    c.execute(
        "UPDATE directory_stable_identity SET identity=?1 WHERE matter_id=?2",
        rusqlite::params![stable, other_id],
    )
    .unwrap();
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    c.execute(
        "DELETE FROM directory_stable_identity WHERE matter_id=?1",
        [other_id],
    )
    .unwrap();
    let parked = w.0.join("original");
    fs::rename(&path, &parked).unwrap();
    fs::create_dir(&path).unwrap();
    fs::copy(parked.join("案卷台账.json"), path.join("案卷台账.json")).unwrap();
    assert!(execute(&w.0, "matter.rebind", &args).is_err());
    fs::remove_dir_all(&path).unwrap();
    fs::rename(&parked, &path).unwrap();
    assert_eq!(w.call("matter.rebind", args)["path"], m["path"]);
    assert_eq!(fs::read(ledger).unwrap(), bytes);
    let saved: String = c
        .query_row(
            "SELECT identity FROM directory_stable_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(saved, stable);
}

#[cfg(target_os = "macos")]
#[test]
fn stable_backfill_only_for_verified_bound_case_and_conflicts_block_reads_and_moves() {
    let Some(w) = local_apfs_fixture() else {
        return;
    };
    let m = w.create("稳定身份虚构案");
    let id = m["id"].as_str().unwrap();
    let path = PathBuf::from(m["path"].as_str().unwrap());
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    let stable: String = c
        .query_row(
            "SELECT identity FROM directory_stable_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    c.execute(
        "DELETE FROM directory_stable_identity WHERE matter_id=?1",
        [id],
    )
    .unwrap();
    w.call("matter.get", json!({"id":id}));
    let restored: String = c
        .query_row(
            "SELECT identity FROM directory_stable_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stable, restored);
    // A hard-linked ledger cannot be used to backfill identity evidence.
    c.execute(
        "DELETE FROM directory_stable_identity WHERE matter_id=?1",
        [id],
    )
    .unwrap();
    let linked = w.0.join("虚构硬链接");
    fs::hard_link(path.join("案卷台账.json"), &linked).unwrap();
    w.call("matter.get", json!({"id":id}));
    let count: i64 = c
        .query_row(
            "SELECT count(*) FROM directory_stable_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
    fs::remove_file(linked).unwrap();
    w.call("matter.get", json!({"id":id}));
    // Same inode and device, but a different volume UUID in the saved evidence.
    let mut parts: Vec<_> = stable.split(':').collect();
    parts[1] = "00000000000000000000000000000001";
    let fake = parts.join(":");
    c.execute(
        "UPDATE directory_stable_identity SET identity=?1 WHERE matter_id=?2",
        rusqlite::params![fake, id],
    )
    .unwrap();
    assert_eq!(w.call("matter.get", json!({"id":id}))["writable"], false);
    assert!(execute(&w.0, "matter.files", &json!({"id":id})).is_err());
    assert!(execute(&w.0, "work.record", &json!({"id":id,"revision":1,"branchId":m["branches"][0]["id"],"note":"虚构","minutes":1,"requestId":"blocked","actor":"测试"})).is_err());
    let moved = w.0.join("移动的虚构卷");
    fs::rename(&path, &moved).unwrap();
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":id,"revision":1,"path":moved})
    )
    .is_err());
}

#[cfg(unix)]
#[test]
fn legacy_unix_identity_can_relocate_after_upgrade_if_original_disappeared() {
    let w = W::new();
    let m = w.create("升级前移动的虚构案");
    let id = m["id"].as_str().unwrap();
    let old = PathBuf::from(m["path"].as_str().unwrap());
    let moved = w.0.join("旧案移动后");
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    let unix: String = c
        .query_row(
            "SELECT identity FROM directory_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    c.execute(
        "DELETE FROM directory_stable_identity WHERE matter_id=?1",
        [id],
    )
    .unwrap();
    fs::rename(&old, &moved).unwrap();
    // The old database is first accessed after the folder has already moved.
    let pre = w.preview(&m, &moved);
    assert_eq!(pre["identityStatus"], "matched");
    let count: i64 = c
        .query_row(
            "SELECT count(*) FROM directory_stable_identity WHERE matter_id=?1",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
    let parts: Vec<_> = unix.split(':').collect();
    let other_device = format!("unix:{}:{}", parts[1].parse::<u64>().unwrap() + 1, parts[2]);
    let other_inode = format!("unix:{}:{}", parts[1], parts[2].parse::<u64>().unwrap() + 1);
    for different in [&other_device, &other_inode] {
        c.execute(
            "UPDATE directory_identity SET identity=?1 WHERE matter_id=?2",
            rusqlite::params![different, id],
        )
        .unwrap();
        assert!(execute(
            &w.0,
            "matter.rebind.preview",
            &json!({"id":id,"revision":1,"path":moved})
        )
        .is_err());
    }
    c.execute(
        "UPDATE directory_identity SET identity=?1 WHERE matter_id=?2",
        rusqlite::params![unix, id],
    )
    .unwrap();
    fs::create_dir(&old).unwrap();
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":id,"revision":1,"path":moved})
    )
    .is_err());
    assert!(execute(&w.0, "matter.rebind", &W::args(&pre)).is_err());
    fs::remove_dir(&old).unwrap();
    let copy = w.0.join("字节相同副本");
    fs::create_dir(&copy).unwrap();
    fs::copy(moved.join("案卷台账.json"), copy.join("案卷台账.json")).unwrap();
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":id,"revision":1,"path":copy})
    )
    .is_err());
    let ledger = moved.join("案卷台账.json");
    let bytes = fs::read(&ledger).unwrap();
    fs::write(&ledger, b"changed").unwrap();
    assert!(execute(&w.0, "matter.rebind", &W::args(&pre)).is_err());
    fs::write(&ledger, &bytes).unwrap();
    assert_eq!(
        w.call("matter.rebind", W::args(&pre))["path"],
        moved.to_str().unwrap()
    );
}

#[test]
fn original_location_must_equal_canonical_registered_path_exactly() {
    let w = W::new();
    let m = w.create("路径精确核对虚构案");
    let id = m["id"].as_str().unwrap();
    let path = m["path"].as_str().unwrap();
    let c = rusqlite::Connection::open(w.0.join("ledger.sqlite")).unwrap();
    let with_slash = format!("{path}/");
    assert!(execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":id,"revision":1,"path":with_slash})
    )
    .is_err());
    // Simulate a legacy noncanonical registered path: it must not become a move.
    c.execute(
        "UPDATE matters SET path=?1,snapshot=json_set(snapshot,'$.path',?1) WHERE id=?2",
        rusqlite::params![with_slash, id],
    )
    .unwrap();
    let error = execute(
        &w.0,
        "matter.rebind.preview",
        &json!({"id":id,"revision":1,"path":with_slash}),
    )
    .unwrap_err();
    assert!(error.contains("规范路径"), "{error}");
}
