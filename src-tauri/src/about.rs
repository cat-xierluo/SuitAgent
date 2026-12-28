//! Portable desktop builds have no online release feed yet. Inspect one local
//! release index, never a URL, executable or path provided by the WebView.
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{ErrorKind, Read};
use std::path::Path;

const AUTHOR: &str = "https://github.com/cat-xierluo";
const INDEX: &str = "SuitAgent-latest.json";
const PRODUCT: &str = "com.suitagent.casework";
const LIMIT: u64 = 4096;

#[tauri::command]
pub(super) fn open_author_github() -> Result<(), ()> {
    #[cfg(feature = "fixture-qa")]
    {
        // An isolated smoke test must never launch the user's browser.
        std::fs::write(super::fixture_home().join("author-link.txt"), AUTHOR).map_err(|_| ())
    }
    #[cfg(not(feature = "fixture-qa"))]
    open::that_detached(AUTHOR).map_err(|_| ())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Release {
    identifier: String,
    version: String,
    platforms: Vec<String>,
}

fn version(s: &str) -> Option<[u32; 3]> {
    let mut parts = s.split('.');
    let mut value = [0; 3];
    for n in &mut value {
        let digits = parts.next()?;
        *n = digits.parse().ok()?;
        if n.to_string() != digits {
            return None;
        }
    }
    parts.next().is_none().then_some(value)
}

fn compare(bytes: &[u8], running: &str, platform: &str) -> Option<Value> {
    let index: Release = serde_json::from_slice(bytes).ok()?;
    let latest = version(&index.version)?;
    if index.identifier != PRODUCT
        || index.platforms.is_empty()
        || index.platforms.iter().any(|s| {
            s.is_empty()
                || s.len() > 48
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        })
    {
        return None;
    }
    if !index.platforms.iter().any(|s| s == platform) {
        return Some(json!({"state":"unsupported"}));
    }
    let state = match latest.cmp(&version(running)?) {
        std::cmp::Ordering::Equal => "current",
        std::cmp::Ordering::Greater => "available",
        std::cmp::Ordering::Less => "ahead",
    };
    Some(json!({"state":state,"version":index.version}))
}

// When releases are kept together, use the index alongside the version
// directories. After a standalone copy, look only beside the application.
#[cfg(any(not(feature = "fixture-qa"), test))]
fn index_path(exe: &Path, running: &str, platform: &str) -> Option<std::path::PathBuf> {
    let os = platform.split_once('-')?.0;
    let package = super::cli_location::package_dir(exe, os)?;
    let suffix = match platform {
        "macos-aarch64" => "macOS-arm64",
        "windows-x86_64" => "Windows-x64",
        _ => return None,
    };
    if package.file_name()?.to_str()? == format!("SuitAgent-{running}-{suffix}")
        && package.parent()?.file_name()?.to_str()? == running
    {
        return Some(package.parent()?.parent()?.join(INDEX));
    }
    Some(package.join(INDEX))
}

fn read_index(path: &Path, running: &str, platform: &str) -> Value {
    let invalid = || json!({"state":"invalid"});
    let unavailable = || json!({"state":"unavailable"});
    let meta = match path.symlink_metadata() {
        Ok(meta) if meta.is_file() && meta.len() <= LIMIT => meta,
        Ok(_) => return invalid(),
        Err(e) if e.kind() == ErrorKind::NotFound => return json!({"state":"missing"}),
        Err(_) => return unavailable(),
    };
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    if std::fs::File::open(path)
        .and_then(|file| file.take(LIMIT + 1).read_to_end(&mut bytes))
        .is_err()
    {
        return unavailable();
    }
    if bytes.len() as u64 > LIMIT {
        return invalid();
    }
    compare(&bytes, running, platform).unwrap_or_else(invalid)
}

#[tauri::command]
pub(super) async fn check_desktop_update() -> Value {
    let running = env!("CARGO_PKG_VERSION");
    let platform = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    #[cfg(feature = "fixture-qa")]
    let path = super::fixture_home().join(INDEX);
    #[cfg(not(feature = "fixture-qa"))]
    let path = {
        let Ok(exe) = std::env::current_exe() else {
            return json!({"state":"unavailable"});
        };
        let Some(path) = index_path(&exe, running, &platform) else {
            return json!({"state":"unsupported"});
        };
        path
    };
    tauri::async_runtime::spawn_blocking(move || read_index(&path, running, &platform))
        .await
        .unwrap_or_else(|_| json!({"state":"unavailable"}))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAC: &str = "macos-aarch64";
    const WIN: &str = "windows-x86_64";

    fn release(value: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({"identifier":PRODUCT,"version":value,"platforms":[MAC]}))
            .unwrap()
    }

    #[test]
    fn portable_and_copied_app_paths_are_bounded() {
        for (platform, exe, standalone) in [
            (MAC, "/releases/0.8.1/SuitAgent-0.8.1-macOS-arm64/SuitAgent.app/Contents/MacOS/suitagent-desktop", "/Apps/SuitAgent.app/Contents/MacOS/suitagent-desktop"),
            (WIN, "/releases/0.8.1/SuitAgent-0.8.1-Windows-x64/suitagent-desktop.exe", "/Apps/suitagent-desktop.exe"),
        ] {
            assert_eq!(index_path(Path::new(exe),"0.8.1",platform).unwrap(), Path::new("/releases").join(INDEX));
            assert_eq!(index_path(Path::new(standalone),"0.8.1",platform).unwrap(),Path::new("/Apps").join(INDEX));
        }
        assert!(index_path(
            Path::new("/Apps/suitagent-desktop"),
            "0.8.1",
            "linux-riscv64"
        )
        .is_none());
    }

    #[test]
    fn local_versions_are_compared_numerically_and_per_platform() {
        for (v, s) in [
            ("0.9.0", "current"),
            ("0.10.0", "available"),
            ("0.8.99", "ahead"),
            ("1.0.0", "available"),
        ] {
            assert_eq!(
                compare(&release(v), "0.9.0", MAC).unwrap(),
                json!({"state":s,"version":v})
            );
        }
        assert_eq!(
            compare(&release("0.10.0"), "0.9.0", WIN).unwrap(),
            json!({"state":"unsupported"})
        );
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["identifier"], PRODUCT);
        assert_eq!(config["version"], env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn malformed_versions_other_products_and_unknown_fields_are_rejected() {
        for bad in [
            "01.2.3",
            "0.9",
            "0.8.1.2",
            "0.9.0-rc.1",
            "0.9.0+4",
            "v1.2.3",
            "1.2.-3",
            "1.2.+3",
            "1.2.4294967296",
        ] {
            assert!(compare(&release(bad), "0.8.1", MAC).is_none());
        }
        for bad in [
            r#"{"identifier":"other","version":"0.9.0","platforms":["macos-aarch64"]}"#,
            r#"{"identifier":"com.suitagent.casework","version":"0.9.0","platforms":[]}"#,
            r#"{"identifier":"com.suitagent.casework","version":"0.9.0","platforms":["macos-aarch64"],"url":"unused"}"#,
            r#"{"identifier":"com.suitagent.casework","version":"0.9.0","version":"1.0.0","platforms":["macos-aarch64"]}"#,
        ] {
            assert!(compare(bad.as_bytes(), "0.8.1", MAC).is_none());
        }
    }

    #[test]
    fn bad_or_absent_local_index_never_means_up_to_date() {
        let dir = std::env::temp_dir().join(format!(
            "suitagent-index-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join(INDEX);
        let read = || read_index(&path, "0.8.1", MAC);
        assert_eq!(read(), json!({"state":"missing"}));
        assert_eq!(read_index(&dir, "0.8.1", MAC), json!({"state":"invalid"}));
        for bad in [vec![0xff], vec![b' '; LIMIT as usize + 1], b"{".to_vec()] {
            std::fs::write(&path, bad).unwrap();
            assert_eq!(read(), json!({"state":"invalid"}));
        }
        std::fs::write(&path, release("0.9.0")).unwrap();
        assert_eq!(read(), json!({"state":"available","version":"0.9.0"}));
        #[cfg(unix)]
        {
            let link = dir.join("alias");
            std::os::unix::fs::symlink(&path, &link).unwrap();
            assert_eq!(read_index(&link, "0.8.1", MAC), json!({"state":"invalid"}));
            std::fs::remove_file(link).unwrap();
        }
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
