use serde_json::{json, Value};
use std::path::PathBuf;
use suitagent_calendar::execute;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../.local/calendar-tests")
            .join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(root.join("matter")).unwrap();
        Self(root)
    }
    fn matters(&self) -> Value {
        json!([{ "id":"m1", "path":self.0.join("matter").to_str().unwrap(), "writable":true, "branches":[{"id":"b1"}] }])
    }
    fn call(&self, matters: &Value, op: &str, p: &Value) -> Result<Value, String> {
        execute(&self.0, matters, op, p)
    }
}
fn entry(request: &str) -> Value {
    json!({"title":"咨询", "kind":"咨询", "matterId":"", "branchId":"", "start":"2027-01-05T09:00", "end":"2027-01-05T10:00", "remindAt":"2027-01-05T08:45", "notes":"虚构", "revision":0,"requestId":request})
}

#[test]
fn crud_conflicts_and_idempotency_survive_reopen() {
    let f = Fixture::new();
    let matters = f.matters();
    let request = entry("create");
    let saved = f.call(&matters, "calendar.save", &request).unwrap();
    assert_eq!(saved["revision"], 1);
    assert_eq!(saved["title"], "咨询");
    assert_eq!(f.call(&matters, "calendar.save", &request).unwrap(), saved);
    let mut duplicate = request.clone();
    duplicate["title"] = json!("不同内容");
    assert!(f.call(&matters, "calendar.save", &duplicate).is_err());
    let mut update = saved.clone();
    update["requestId"] = json!("update");
    update["start"] = json!("2027-01-05T11:00");
    update["end"] = json!("2027-01-05T12:00");
    let updated = f.call(&matters, "calendar.save", &update).unwrap();
    assert_eq!(updated["id"], saved["id"]);
    assert_eq!(updated["revision"], 2);
    update["requestId"] = json!("stale");
    assert!(f
        .call(&matters, "calendar.save", &update)
        .unwrap_err()
        .contains("已被修改"));
    assert_eq!(
        f.call(&matters, "calendar.list", &json!({})).unwrap(),
        json!([updated])
    );
    let delete = json!({"id":saved["id"],"revision":2,"requestId":"delete"});
    assert_eq!(
        f.call(&matters, "calendar.delete", &delete).unwrap(),
        json!({"id":saved["id"],"deleted":true})
    );
    assert_eq!(
        f.call(&matters, "calendar.delete", &delete).unwrap()["deleted"],
        true
    );
    assert_eq!(
        f.call(&matters, "calendar.list", &json!({})).unwrap(),
        json!([])
    );
}
#[test]
fn invalid_dates_and_failed_writes_leave_no_record() {
    let f = Fixture::new();
    let matters = f.matters();
    for (key, value) in [
        ("start", "2027-02-29T09:00"),
        ("end", "2027-01-05T09:00"),
        ("remindAt", "2027-01-05T08:99"),
    ] {
        let mut p = entry(key);
        p[key] = json!(value);
        assert!(f.call(&matters, "calendar.save", &p).is_err(), "{key}");
    }
    assert_eq!(
        f.call(&matters, "calendar.list", &json!({})).unwrap(),
        json!([])
    );
}
#[test]
fn binding_requires_unique_readable_writable_matter_and_branch() {
    let f = Fixture::new();
    let matters = f.matters();
    let mut p = entry("link");
    p["matterId"] = json!("m1");
    p["branchId"] = json!("b1");
    let saved = f.call(&matters, "calendar.save", &p).unwrap();
    let mut retry = saved.clone();
    retry["requestId"] = json!("change");
    retry["matterId"] = json!("");
    retry["branchId"] = json!("");
    assert!(f
        .call(&json!([]), "calendar.save", &retry)
        .unwrap_err()
        .contains("不存在"));
    let mut readonly = matters.clone();
    readonly[0]["writable"] = json!(false);
    assert!(f
        .call(&readonly, "calendar.save", &retry)
        .unwrap_err()
        .contains("不可写"));
    let mut missing = matters.clone();
    missing[0]["path"] = json!(f.0.join("moved").to_str().unwrap());
    assert!(f
        .call(
            &missing,
            "calendar.delete",
            &json!({"id":saved["id"],"revision":1,"requestId":"del"})
        )
        .unwrap_err()
        .contains("移卷"));
    assert!(f
        .call(&json!([matters[0], matters[0]]), "calendar.save", &retry)
        .unwrap_err()
        .contains("不唯一"));
    let mut duplicate_path = matters[0].clone();
    duplicate_path["id"] = json!("m2");
    assert!(f
        .call(
            &json!([matters[0], duplicate_path]),
            "calendar.save",
            &retry
        )
        .unwrap_err()
        .contains("绑定不唯一"));
    let mut bad = entry("bad-branch");
    bad["matterId"] = json!("m1");
    bad["branchId"] = json!("missing");
    assert!(f
        .call(&matters, "calendar.save", &bad)
        .unwrap_err()
        .contains("程序"));
    let mut formal = entry("formal");
    formal["matterId"] = json!("m1");
    formal["kind"] = json!("期限");
    formal["branchId"] = json!("b1");
    assert!(f
        .call(&matters, "calendar.save", &formal)
        .unwrap_err()
        .contains("原案"));
    let unlinked = f.call(&matters, "calendar.save", &retry).unwrap();
    assert_eq!(unlinked["matterId"], "");
}
#[test]
fn simultaneous_updates_allow_only_one_writer() {
    let f = Fixture::new();
    let matters = f.matters();
    let saved = f.call(&matters, "calendar.save", &entry("base")).unwrap();
    let mut jobs = Vec::new();
    for i in 0..2 {
        let root = f.0.clone();
        let matters = matters.clone();
        let mut update = saved.clone();
        update["requestId"] = json!(format!("update-{i}"));
        update["title"] = json!(format!("咨询 {i}"));
        jobs.push(std::thread::spawn(move || {
            execute(&root, &matters, "calendar.save", &update)
        }));
    }
    let outcomes: Vec<_> = jobs.into_iter().map(|j| j.join().unwrap()).collect();
    assert_eq!(outcomes.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        outcomes
            .iter()
            .filter(|r| r.as_ref().err().is_some_and(|e| e.contains("已被修改")))
            .count(),
        1
    );
    assert_eq!(
        f.call(&matters, "calendar.list", &json!({})).unwrap()[0]["revision"],
        2
    );
}

#[test]
fn protected_events_require_trusted_matter_for_create_update_retype_and_delete() {
    let f = Fixture::new();
    let matters = f.matters();
    for kind in ["庭审", "期限"] {
        let mut p = entry(&format!("create-{kind}"));
        p["matterId"] = json!("m1");
        p["branchId"] = json!("b1");
        p["kind"] = json!(kind);
        assert!(f
            .call(&matters, "calendar.save", &p)
            .unwrap_err()
            .contains("原案"));
        p["fromMatter"] = json!("true");
        assert!(f.call(&matters, "calendar.save", &p).is_err());
        p["fromMatter"] = json!(true);
        let saved = f.call(&matters, "calendar.save", &p).unwrap();
        assert_eq!(saved["kind"], kind);
        assert!(saved.get("fromMatter").is_none());
        assert_eq!(f.call(&matters, "calendar.save", &p).unwrap(), saved);
        let mut change = saved.clone();
        change["requestId"] = json!(format!("change-{kind}"));
        change["title"] = json!("改期");
        assert!(f.call(&matters, "calendar.save", &change).is_err());
        let mut bypass = change.clone();
        bypass["kind"] = json!("咨询");
        bypass["matterId"] = json!("");
        bypass["branchId"] = json!("");
        assert!(f.call(&matters, "calendar.save", &bypass).is_err());
        change["fromMatter"] = json!(true);
        let changed = f.call(&matters, "calendar.save", &change).unwrap();
        assert_eq!(changed["revision"], 2);
        let mut del = json!({"id":changed["id"],"revision":2,"requestId":format!("delete-{kind}")});
        assert!(f.call(&matters, "calendar.delete", &del).is_err());
        del["fromMatter"] = json!(true);
        assert_eq!(
            f.call(&matters, "calendar.delete", &del).unwrap()["deleted"],
            true
        );
    }
    let mut missing = entry("missing-branch");
    missing["matterId"] = json!("m1");
    assert!(f
        .call(&matters, "calendar.save", &missing)
        .unwrap_err()
        .contains("指定程序"));
    missing["kind"] = json!("庭审");
    missing["fromMatter"] = json!(true);
    assert!(f
        .call(&matters, "calendar.save", &missing)
        .unwrap_err()
        .contains("指定程序"));
    let mut personal = entry("personal-hearing");
    personal["kind"] = json!("庭审");
    let saved = f.call(&matters, "calendar.save", &personal).unwrap();
    let mut personal_update = saved.clone();
    personal_update["requestId"] = json!("personal-edit");
    personal_update["title"] = json!("个人安排");
    let changed = f.call(&matters, "calendar.save", &personal_update).unwrap();
    assert_eq!(
        f.call(
            &matters,
            "calendar.delete",
            &json!({"id":changed["id"],"revision":2,"requestId":"personal-delete"})
        )
        .unwrap()["deleted"],
        true
    );
}

#[test]
fn legacy_unassigned_association_can_be_repaired() {
    let f = Fixture::new();
    let matters = f.matters();
    f.call(&matters, "calendar.list", &json!({})).unwrap();
    let mut old = entry("legacy");
    old["id"] = json!("legacy");
    old["revision"] = json!(1);
    old["matterId"] = json!("m1");
    let conn = rusqlite::Connection::open(f.0.join("calendar.sqlite3")).unwrap();
    conn.execute(
        "INSERT INTO events(id,revision,data) VALUES(?1,?2,?3)",
        rusqlite::params!["legacy", 1, old.to_string()],
    )
    .unwrap();
    old["requestId"] = json!("repair");
    old["branchId"] = json!("b1");
    assert_eq!(
        f.call(&matters, "calendar.save", &old).unwrap()["branchId"],
        "b1"
    );
}
