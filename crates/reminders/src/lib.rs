//! Local scheduled notifications. Call from a worker thread in the signed app process.
//! The caller must treat any error after scheduling as an unknown outcome and reconcile via list.
use chrono::{Local, LocalResult, NaiveDateTime, TimeZone, Utc};
#[cfg(any(test, not(any(target_os = "macos", target_os = "windows"))))]
use serde_json::json;
use serde_json::Value;
use std::sync::Mutex;

static DISPATCH_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq)]
enum Operation<'a> {
    Schedule { id: &'a str, unix_seconds: i64 },
    Cancel { id: &'a str },
    List,
    Status,
}

fn parse<'a>(op: &str, p: &'a Value, now: i64) -> Result<Operation<'a>, String> {
    if !p.is_object() {
        return Err("parameters must be an object".into());
    }
    let id = || -> Result<&'a str, String> {
        let id = p
            .get("id")
            .and_then(Value::as_str)
            .ok_or("id must be a string")?;
        if id.is_empty()
            || id.len() > 16
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        {
            return Err("id must be 1–16 ASCII letters, digits, '_' or '-'".into());
        }
        Ok(id)
    };
    match op {
        "notification.schedule" => {
            let id = id()?;
            let at = p
                .get("at")
                .and_then(Value::as_str)
                .ok_or("at must be a string")?;
            let b = at.as_bytes();
            if b.len() != 16
                || b[4] != b'-'
                || b[7] != b'-'
                || b[10] != b'T'
                || b[13] != b':'
                || !b
                    .iter()
                    .enumerate()
                    .all(|(i, c)| matches!(i, 4 | 7 | 10 | 13) || c.is_ascii_digit())
            {
                return Err("at must be YYYY-MM-DDTHH:mm local time".into());
            }
            let naive = NaiveDateTime::parse_from_str(at, "%Y-%m-%dT%H:%M")
                .map_err(|_| "invalid local date/time")?;
            let datetime = match Local.from_local_datetime(&naive) {
                LocalResult::Single(d) => d,
                LocalResult::None => {
                    return Err("local time does not exist in the current time zone".into())
                }
                LocalResult::Ambiguous(_, _) => {
                    return Err("local time is ambiguous in the current time zone".into())
                }
            };
            let unix_seconds = datetime.timestamp();
            if unix_seconds <= now {
                return Err("at must be in the future".into());
            }
            Ok(Operation::Schedule { id, unix_seconds })
        }
        "notification.cancel" => Ok(Operation::Cancel { id: id()? }),
        "notification.list" => Ok(Operation::List),
        "notification.status" => Ok(Operation::Status),
        _ => Err("unknown notification operation".into()),
    }
}

trait Backend {
    fn call(&mut self, operation: Operation<'_>) -> Result<Value, String>;
}
fn execute<B: Backend>(backend: &mut B, op: &str, p: &Value, now: i64) -> Result<Value, String> {
    backend.call(parse(op, p, now)?)
}

/// Schedule is the only operation that may request notification permission.
/// Call from a background thread; errors following an OS call may mean the outcome is unknown.
pub fn dispatch(op: &str, p: &Value) -> Result<Value, String> {
    let _guard = DISPATCH_LOCK
        .lock()
        .map_err(|_| "notification dispatch lock poisoned")?;
    execute(&mut Native, op, p, Utc::now().timestamp())
}

struct Native;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "macos")]
impl Backend for Native {
    fn call(&mut self, operation: Operation<'_>) -> Result<Value, String> {
        use std::ffi::{CStr, CString};
        use std::os::raw::c_char;
        unsafe extern "C" {
            fn suitagent_notification(
                op: *const c_char,
                id: *const c_char,
                unix_seconds: i64,
            ) -> *mut c_char;
            fn suitagent_notification_free(result: *mut c_char);
        }
        let (op, id, timestamp) = match operation {
            Operation::Schedule { id, unix_seconds } => ("schedule", id, unix_seconds),
            Operation::Cancel { id } => ("cancel", id, 0),
            Operation::List => ("list", "", 0),
            Operation::Status => ("status", "", 0),
        };
        let op = CString::new(op).unwrap();
        let id = CString::new(id).map_err(|_| "invalid id")?;
        unsafe {
            let ptr = suitagent_notification(op.as_ptr(), id.as_ptr(), timestamp);
            if ptr.is_null() {
                return Err("native notification adapter failed to allocate a result; outcome may be unknown".into());
            }
            let response = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            suitagent_notification_free(ptr);
            let value: Value = serde_json::from_str(&response)
                .map_err(|_| "invalid native notification result; outcome may be unknown")?;
            if let Some(err) = value.get("error").and_then(Value::as_str) {
                return Err(err.to_owned());
            }
            Ok(value)
        }
    }
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
impl Backend for Native {
    fn call(&mut self, op: Operation<'_>) -> Result<Value, String> {
        if matches!(op, Operation::List) {
            return Err("notifications unavailable on this platform; pending list unknown".into());
        }
        Ok(json!({"state":"unavailable","reason":"unsupported_platform"}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct Mock {
        entries: BTreeMap<String, i64>,
        allow: bool,
        calls: usize,
    }
    impl Backend for Mock {
        fn call(&mut self, op: Operation<'_>) -> Result<Value, String> {
            self.calls += 1;
            Ok(match op {
                Operation::Status => json!({"state":if self.allow {"available"} else {"denied"}}),
                Operation::List => json!({"ids":self.entries.keys().collect::<Vec<_>>()}),
                Operation::Schedule { id, unix_seconds } if self.allow => {
                    self.entries.insert(id.into(), unix_seconds);
                    json!({"state":"scheduled","id":id})
                }
                Operation::Schedule { .. } => json!({"state":"denied"}),
                Operation::Cancel { id } => {
                    self.entries.remove(id);
                    json!({"state":"cancelled","id":id})
                }
            })
        }
    }
    #[test]
    fn mock_schedule_replace_list_cancel() {
        let mut m = Mock {
            allow: true,
            ..Default::default()
        };
        let run = |m: &mut Mock, op, v| execute(m, op, &v, 0).unwrap();
        assert_eq!(
            run(
                &mut m,
                "notification.schedule",
                json!({"id":"r_1","at":"2099-01-02T12:30"})
            )["state"],
            "scheduled"
        );
        run(
            &mut m,
            "notification.schedule",
            json!({"id":"r_1","at":"2099-01-02T13:30"}),
        );
        assert_eq!(
            run(&mut m, "notification.list", json!({})),
            json!({"ids":["r_1"]})
        );
        assert_eq!(
            run(&mut m, "notification.cancel", json!({"id":"r_1"}))["state"],
            "cancelled"
        );
        assert_eq!(
            run(&mut m, "notification.list", json!({})),
            json!({"ids":[]})
        );
    }
    #[test]
    fn denied_never_schedules() {
        let mut m = Mock::default();
        let result = execute(
            &mut m,
            "notification.schedule",
            &json!({"id":"a","at":"2099-01-02T12:30"}),
            0,
        )
        .unwrap();
        assert_eq!(result["state"], "denied");
        assert!(m.entries.is_empty());
    }
    #[test]
    fn daylight_saving_rejects_nonexistent_and_ambiguous_times() {
        if std::env::var("TZ").as_deref() != Ok("America/New_York") {
            return;
        }
        let nonexistent = json!({"id":"x", "at":"2030-03-10T02:30"});
        let ambiguous = json!({"id":"x", "at":"2030-11-03T01:30"});
        assert!(parse("notification.schedule", &nonexistent, 0)
            .unwrap_err()
            .contains("does not exist"));
        assert!(parse("notification.schedule", &ambiguous, 0)
            .unwrap_err()
            .contains("ambiguous"));
        let normal = json!({"id":"x", "at":"2030-03-10T03:30"});
        assert!(parse("notification.schedule", &normal, 0).is_ok());
    }
    #[test]
    fn invalid_input_never_reaches_native() {
        let mut m = Mock::default();
        for p in [
            json!({"id":"bad\"id","at":"2099-01-02T12:30"}),
            json!({"id":"x","at":"2099-02-30T12:30"}),
            json!({"id":"x","at":"2099-01-02T12:30Z"}),
            json!({"id":"x","at":"2000-01-02T12:30"}),
            json!({"id":"12345678901234567","at":"2099-01-02T12:30"}),
        ] {
            assert!(execute(&mut m, "notification.schedule", &p, Utc::now().timestamp()).is_err());
        }
        assert!(execute(&mut m, "notification.list", &json!([]), 0).is_err());
        assert!(execute(&mut m, "invalid", &json!({}), 0).is_err());
        assert_eq!(m.calls, 0);
    }
}
