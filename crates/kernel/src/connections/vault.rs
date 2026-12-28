//! Narrow, explicitly selected credential storage for SuitAgent.
//!
//! Slots are 64 lowercase hexadecimal characters, derived by the caller from
//! endpoint and scope. `session` lives only in this process; `system` uses
//! SuitAgent's own generic credential namespace and never falls back to memory.
//! Missing entries are errors on read and successful on removal. No operation
//! enumerates credentials. Platform support is a compile-time capability, not
//! a guarantee that the system store is unlocked or available.
//!
//! Dependencies: zeroize 1.8/1.9; on macOS security-framework 3.7; on Windows
//! windows-sys 0.61 with Win32_Foundation and Win32_Security_Credentials.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use zeroize::Zeroizing;

static SESSION: OnceLock<Mutex<HashMap<String, Zeroizing<String>>>> = OnceLock::new();

fn session() -> &'static Mutex<HashMap<String, Zeroizing<String>>> {
    SESSION.get_or_init(|| Mutex::new(HashMap::new()))
}

fn validate_slot(slot: &str) -> Result<(), String> {
    if slot.len() == 64
        && slot
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        Ok(())
    } else {
        Err("凭据索引无效，请重新配置。".into())
    }
}

fn validate_secret(secret: &str) -> Result<(), String> {
    if (1..=2048).contains(&secret.len()) && secret.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        Ok(())
    } else {
        Err("密钥无效，请去掉空格和换行。".into())
    }
}

pub(super) fn put(mode: &str, slot: &str, secret: &str) -> Result<(), String> {
    validate_slot(slot)?;
    validate_secret(secret)?;
    match mode {
        "session" => {
            session()
                .lock()
                .map_err(|_| "无法打开会话凭据，请重启应用。")?
                .insert(slot.to_owned(), Zeroizing::new(secret.to_owned()));
            Ok(())
        }
        "system" => system::put(slot, secret),
        _ => Err("未知的密钥存储方式。".into()),
    }
}

pub(super) fn get(mode: &str, slot: &str) -> Result<Zeroizing<String>, String> {
    validate_slot(slot)?;
    match mode {
        "session" => session()
            .lock()
            .map_err(|_| "无法打开会话凭据，请重启应用。")?
            .get(slot)
            .cloned()
            .ok_or_else(|| "会话凭据已失效，请重新填写。".into()),
        "system" => system::get(slot),
        _ => Err("未知的密钥存储方式。".into()),
    }
}

pub(super) fn remove(mode: &str, slot: &str) -> Result<(), String> {
    validate_slot(slot)?;
    match mode {
        "session" => {
            session()
                .lock()
                .map_err(|_| "无法打开会话凭据，请重启应用。")?
                .remove(slot);
            Ok(())
        }
        "system" => system::remove(slot),
        _ => Err("未知的密钥存储方式。".into()),
    }
}

/// Checks only the current process memory; it never opens a system store.
pub(super) fn session_has(slot: &str) -> bool {
    validate_slot(slot).is_ok()
        && session()
            .lock()
            .map(|entries| entries.contains_key(slot))
            .unwrap_or(false)
}

pub(super) fn secure_supported() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

// Validate retrieved values too, including externally altered or malformed data.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn decode_secret(bytes: &[u8]) -> Result<Zeroizing<String>, String> {
    let value = std::str::from_utf8(bytes).map_err(|_| "保存的凭据无效，请重新填写。")?;
    validate_secret(value).map_err(|_| "保存的凭据无效，请重新填写。")?;
    Ok(Zeroizing::new(value.to_owned()))
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    const SERVICE: &str = "com.suitagent.desktop.api-credentials.v1";
    // Security.framework errSecItemNotFound, used without an extra dependency.
    const ITEM_NOT_FOUND: i32 = -25300;

    pub(super) fn put(slot: &str, secret: &str) -> Result<(), String> {
        set_generic_password(SERVICE, slot, secret.as_bytes())
            .map_err(|_| "无法写入系统凭据库，请检查系统权限或选择仅本次会话。".into())
    }

    pub(super) fn get(slot: &str) -> Result<Zeroizing<String>, String> {
        let bytes = Zeroizing::new(
            get_generic_password(SERVICE, slot)
                .map_err(|_| "无法读取系统凭据，请检查权限或编辑接入并重新填写密钥。")?,
        );
        decode_secret(&bytes)
    }

    pub(super) fn remove(slot: &str) -> Result<(), String> {
        match delete_generic_password(SERVICE, slot) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == ITEM_NOT_FOUND => Ok(()),
            Err(_) => Err("无法移除系统凭据。".into()),
        }
    }
}

#[cfg(target_os = "windows")]
mod system {
    use super::*;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    };

    fn target(slot: &str) -> Vec<u16> {
        format!("SuitAgent/Desktop/API/v1/{slot}")
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect()
    }

    pub(super) fn put(slot: &str, secret: &str) -> Result<(), String> {
        let mut name = target(slot);
        // CredWriteW consumes the buffers synchronously and does not own them.
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: name.as_mut_ptr(),
            CredentialBlobSize: secret.len() as u32,
            CredentialBlob: secret.as_ptr() as *mut u8,
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..unsafe { std::mem::zeroed() }
        };
        if unsafe { CredWriteW(&credential, 0) } == 0 {
            Err("无法写入系统凭据库，请检查系统权限或选择仅本次会话。".into())
        } else {
            Ok(())
        }
    }

    pub(super) fn get(slot: &str) -> Result<Zeroizing<String>, String> {
        let name = target(slot);
        let mut credential: *mut CREDENTIALW = null_mut();
        if unsafe { CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) } == 0 {
            return Err("无法读取系统凭据，请检查权限或编辑接入并重新填写密钥。".into());
        }
        // The OS allocation remains valid until CredFree; copy into zeroizing memory.
        let result = unsafe {
            let entry = &*credential;
            if entry.CredentialBlobSize == 0
                || entry.CredentialBlobSize > 2048
                || entry.CredentialBlob.is_null()
            {
                Err("保存的凭据无效，请重新填写。".into())
            } else {
                let bytes = Zeroizing::new(
                    std::slice::from_raw_parts(
                        entry.CredentialBlob,
                        entry.CredentialBlobSize as usize,
                    )
                    .to_vec(),
                );
                decode_secret(&bytes)
            }
        };
        unsafe { CredFree(credential.cast()) };
        result
    }

    pub(super) fn remove(slot: &str) -> Result<(), String> {
        let name = target(slot);
        if unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) } != 0 {
            Ok(())
        } else if unsafe { GetLastError() } == ERROR_NOT_FOUND {
            Ok(())
        } else {
            Err("无法移除系统凭据。".into())
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod system {
    use super::*;
    pub(super) fn put(_: &str, _: &str) -> Result<(), String> {
        Err("此系统不支持保存系统凭据。".into())
    }
    pub(super) fn get(_: &str) -> Result<Zeroizing<String>, String> {
        Err("此系统不支持保存系统凭据。".into())
    }
    pub(super) fn remove(_: &str) -> Result<(), String> {
        Err("此系统不支持保存系统凭据。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SLOT: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const OTHER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    #[test]
    fn session_lifecycle_and_isolation() {
        assert!(!session_has(SLOT));
        put("session", SLOT, "first-key").unwrap();
        assert!(session_has(SLOT));
        assert!(!session_has(OTHER));
        assert!(get("session", OTHER).is_err());
        put("session", SLOT, "replacement").unwrap();
        assert_eq!(&**get("session", SLOT).unwrap(), "replacement");
        remove("session", SLOT).unwrap();
        remove("session", SLOT).unwrap();
        assert!(!session_has(SLOT));
        assert!(get("session", SLOT).is_err());
    }

    #[test]
    fn rejects_invalid_input_and_modes() {
        for slot in [
            "",
            "ABCDEF",
            "gggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg",
            &"a".repeat(63),
            &"a".repeat(65),
        ] {
            assert!(put("session", slot, "key").is_err());
            assert!(get("session", slot).is_err());
            assert!(remove("session", slot).is_err());
            assert!(!session_has(slot));
        }
        for secret in ["", "with space", "line\nbreak", "é", &"a".repeat(2049)] {
            assert!(put("session", SLOT, secret).is_err());
        }
        let boundary_slot = "b".repeat(64);
        assert!(put("session", &boundary_slot, &"!".repeat(2048)).is_ok());
        remove("session", &boundary_slot).unwrap();
        assert!(put("unknown", SLOT, "secret").is_err());
        assert!(get("unknown", SLOT).is_err());
        assert!(remove("unknown", SLOT).is_err());
    }
}
