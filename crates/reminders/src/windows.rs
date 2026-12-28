use super::{Backend, Native, Operation};
use serde_json::{json, Value};
use windows::{
    core::HSTRING,
    Data::Xml::Dom::XmlDocument,
    Foundation::DateTime,
    Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, RPC_E_CHANGED_MODE},
        Storage::Packaging::Appx::GetCurrentPackageFullName,
        System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    },
    UI::Notifications::{
        NotificationSetting, ScheduledToastNotification, ToastNotificationManager, ToastNotifier,
    },
};
const GROUP: &str = "suitagent";

struct Apartment(bool);
impl Apartment {
    fn new() -> Result<Self, String> {
        match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
            Ok(()) => Ok(Self(true)),
            Err(e) if e.code() == RPC_E_CHANGED_MODE => Ok(Self(false)),
            Err(e) => Err(format!("WinRT initialization failed: {}", e.code())),
        }
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { RoUninitialize() }
        }
    }
}
fn winerr(error: windows::core::Error) -> String {
    format!(
        "Windows notification API failed: {}; reconcile pending notifications",
        error.code()
    )
}
fn has_identity() -> bool {
    let mut length = 0;
    let result = unsafe { GetCurrentPackageFullName(&mut length, None) };
    result == ERROR_INSUFFICIENT_BUFFER || result == ERROR_SUCCESS
}
fn pending(notifier: &ToastNotifier) -> Result<Vec<ScheduledToastNotification>, String> {
    let list = notifier.GetScheduledToastNotifications().map_err(winerr)?;
    let mut entries = Vec::new();
    for item in &list {
        if item.Group().map_err(winerr)?.to_string_lossy() == GROUP {
            entries.push(item);
        }
    }
    Ok(entries)
}
impl Backend for Native {
    fn call(&mut self, operation: Operation<'_>) -> Result<Value, String> {
        if !has_identity() {
            if matches!(operation, Operation::List) {
                return Err("Windows package identity missing; pending list unknown".into());
            }
            return Ok(json!({"state":"unavailable","reason":"package_identity_missing"}));
        }
        let _apartment = Apartment::new()?;
        let notifier = ToastNotificationManager::CreateToastNotifier().map_err(winerr)?;
        if matches!(operation, Operation::Status) {
            if notifier.Setting().map_err(winerr)? != NotificationSetting::Enabled {
                return Ok(json!({"state":"denied","reason":"notifications_disabled"}));
            }
            // A non-mutating probe avoids claiming scheduling support when the desktop
            // identity cannot enumerate scheduled toasts. AddToSchedule can still fail.
            if pending(&notifier).is_err() {
                return Ok(
                    json!({"state":"unavailable","reason":"scheduled_notification_api_unavailable"}),
                );
            }
            return Ok(json!({"state":"available"}));
        }
        if matches!(operation, Operation::List) {
            let mut ids = Vec::new();
            for item in pending(&notifier)? {
                let value = item.Tag().map_err(winerr)?.to_string_lossy();
                if !value.is_empty()
                    && value.len() <= 16
                    && value
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
                {
                    ids.push(value);
                }
            }
            ids.sort();
            return Ok(json!({"ids":ids}));
        }
        if let Operation::Cancel { id } = operation {
            for item in pending(&notifier)? {
                if item.Tag().map_err(winerr)?.to_string_lossy() == id {
                    notifier.RemoveFromSchedule(&item).map_err(winerr)?;
                }
            }
            for item in pending(&notifier)? {
                if item.Tag().map_err(winerr)?.to_string_lossy() == id {
                    return Err(
                        "cancellation not confirmed; reconcile pending notifications".into(),
                    );
                }
            }
            return Ok(json!({"state":"cancelled", "id":id}));
        }
        let Operation::Schedule { id, unix_seconds } = operation else {
            return Err("unknown notification operation".into());
        };
        if notifier.Setting().map_err(winerr)? != NotificationSetting::Enabled {
            return Ok(json!({"state":"denied","reason":"notifications_disabled"}));
        }
        if unix_seconds <= chrono::Utc::now().timestamp() {
            return Err("at must still be in the future".into());
        }
        let ticks = unix_seconds
            .checked_add(11_644_473_600)
            .and_then(|s| s.checked_mul(10_000_000))
            .ok_or("invalid notification time")?;
        let doc = XmlDocument::new().map_err(winerr)?;
        // No case details or interpolated data in lock-screen content.
        doc.LoadXml(&HSTRING::from("<toast><visual><binding template=\"ToastGeneric\"><text>SuitAgent 提醒</text><text>您有一项待处理的提醒。</text></binding></visual></toast>")).map_err(winerr)?;
        let request = ScheduledToastNotification::CreateScheduledToastNotification(
            &doc,
            DateTime {
                UniversalTime: ticks,
            },
        )
        .map_err(winerr)?;
        let tag = HSTRING::from(id);
        request.SetId(&tag).map_err(winerr)?;
        request.SetTag(&tag).map_err(winerr)?;
        request.SetGroup(&HSTRING::from(GROUP)).map_err(winerr)?;
        // The OS replaces a scheduled toast with the same Id. Reserve these IDs within the app.
        notifier.AddToSchedule(&request).map_err(winerr)?;
        Ok(json!({"state":"scheduled", "id":id}))
    }
}
