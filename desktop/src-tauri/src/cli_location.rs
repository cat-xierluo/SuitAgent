use serde_json::{json, Value};
use std::path::{Path, PathBuf};

// The portable packages keep the CLI beside the .app or desktop executable.
// Never search the user's PATH, run a candidate, or accept a path from WebView.
pub(super) fn package_dir<'a>(exe: &'a Path, platform: &str) -> Option<&'a Path> {
    let dir = exe.parent()?;
    let package = if platform == "macos"
        && dir.ends_with("Contents/MacOS")
        && dir.ancestors().nth(2)?.extension()? == "app"
    {
        dir.ancestors().nth(3)?
    } else {
        dir
    };
    Some(package)
}

fn sibling(exe: &Path, platform: &str) -> Option<PathBuf> {
    let package = package_dir(exe, platform)?;
    Some(package.join(if platform == "windows" {
        "suitagent.exe"
    } else {
        "suitagent"
    }))
}

fn executable(path: &Path) -> bool {
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    true
}

fn display_path(path: &Path) -> Option<String> {
    let text = path.to_str()?;
    if !path.is_absolute() || text.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')) {
        return None;
    }
    #[cfg(windows)]
    return Some(super::dunce_compat(path));
    #[cfg(not(windows))]
    Some(text.to_owned())
}

#[tauri::command]
pub(super) fn cli_location() -> Value {
    let platform = match std::env::consts::OS {
        "macos" => "macos",
        "windows" => "windows",
        _ => "other",
    };
    let cli = std::env::current_exe()
        .ok()
        .and_then(|exe| sibling(&exe, platform))
        .filter(|p| executable(p))
        .and_then(|p| display_path(&p));
    let home = super::Workspace::data_home()
        .as_deref()
        .and_then(display_path);
    json!({ "platform": platform, "executable": cli, "home": home })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_locates_known_siblings() {
        let root = std::env::temp_dir().join("Suit Agent's files");
        let app = root.join("SuitAgent.app/Contents/MacOS/suitagent-desktop");
        assert_eq!(sibling(&app, "macos"), Some(root.join("suitagent")));
        let debug = root.join("suitagent-desktop");
        assert_eq!(sibling(&debug, "macos"), Some(root.join("suitagent")));
        assert_eq!(sibling(&debug, "windows"), Some(root.join("suitagent.exe")));
        assert!(display_path(&root).is_some());
        assert!(display_path(&root.join("one\ntwo")).is_none());
        assert!(display_path(Path::new("relative")).is_none());
        assert!(!executable(&std::env::temp_dir()));
    }
}
