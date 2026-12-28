// Only the fixture build can substitute a folder for the OS chooser. The UI,
// dispatch, identity checks and on-disk ledger all run through their normal paths.
use super::fixture_home;
use std::path::PathBuf;

fn marker() -> PathBuf {
    fixture_home().join(".fixture-reconnect")
}

#[tauri::command]
fn open(options: serde_json::Value) -> Result<String, String> {
    if options["directory"] != true || options["multiple"] != false {
        return Err("expected single-directory dialog".into());
    }
    let value = std::fs::read_to_string(marker()).map_err(|e| e.to_string())?;
    let path = PathBuf::from(&value);
    if !path.is_dir()
        || !path.starts_with(fixture_home().join("personal"))
        || path.canonicalize().ok().as_ref() != Some(&path)
    {
        return Err("expected isolated fixture folder".into());
    }
    Ok(value)
}

pub(super) fn init<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    if marker().is_file() {
        tauri::plugin::Builder::new("dialog")
            .invoke_handler(tauri::generate_handler![open])
            .build()
    } else {
        tauri_plugin_dialog::init()
    }
}

pub(super) fn script() -> &'static str {
    if marker().is_file() {
        include_str!("../../../tests/native-reconnect.js")
    } else {
        include_str!("../../../tests/native.js")
    }
}
