#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod about;
mod cli_location;
#[cfg(feature = "fixture-qa")]
mod fixture_dialog;
mod workspace_guard;
use serde_json::{json, Value};
use suitagent_kernel::{Identity, Reply, Workspace};

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tauri::{Emitter, Manager};

/// The editor owns unsaved content. Keep its WebView alive until the user
/// saves or explicitly discards that content, including on macOS Cmd+Q.
#[tauri::command]
fn editor_dirty(state: tauri::State<'_, AtomicBool>, dirty: bool) {
    state.store(dirty, Ordering::SeqCst);
}

static PENDING: AtomicUsize = AtomicUsize::new(0);
struct Pending;
impl Pending {
    fn begin() -> Self {
        PENDING.fetch_add(1, Ordering::SeqCst);
        Self
    }
}
impl Drop for Pending {
    fn drop(&mut self) {
        PENDING.fetch_sub(1, Ordering::SeqCst);
    }
}
// Ask Finder / Explorer to select the file. Never run the selected file.
fn reveal_file(path: &std::path::Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(path)
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err("无法在 Finder 中显示原件".into());
        }
    }
    #[cfg(windows)]
    {
        let path = dunce_compat(path);
        std::process::Command::new("explorer.exe")
            .arg("/select,")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    open::that_detached(path.parent().ok_or("未取得上级目录")?).map_err(|e| e.to_string())?;
    Ok(())
}
#[cfg(windows)]
fn dunce_compat(path: &std::path::Path) -> String {
    let value = path.to_string_lossy();
    if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        value.strip_prefix(r"\\?\").unwrap_or(&value).to_string()
    }
}
fn affects_schedule(op: &str) -> bool {
    matches!(
        op,
        "matter.create"
            | "matter.update"
            | "matter.connect"
            | "matter.rebind"
            | "matter.adopt"
            | "branch.add"
            | "branch.update"
            | "work.record"
            | "calendar.save"
            | "calendar.delete"
            | "calendar.exchange.decide"
            | "matter.event.save"
            | "matter.event.delete"
    )
}
fn keep_window(app: &tauri::AppHandle) -> bool {
    let dirty = app.state::<AtomicBool>().load(Ordering::SeqCst);
    if !dirty && PENDING.load(Ordering::SeqCst) == 0 {
        return false;
    }
    if let Some(view) = app.get_webview_window("main") {
        let _ = view.unminimize();
        let _ = view.show();
        let _ = view.set_focus();
        let _ = view.emit(
            if dirty {
                "keep-draft"
            } else {
                "saving-schedule"
            },
            (),
        );
    }
    true
}

#[cfg(feature = "fixture-qa")]
#[tauri::command]
fn qa_try_close(window: tauri::WebviewWindow) -> Result<(), String> {
    let _ = fixture_home();
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
async fn dispatch(app: tauri::AppHandle, demo: bool, op: String, params: Value) -> Reply {
    let reconcile = !demo && affects_schedule(&op);
    let pending = (matches!(
        op.as_str(),
        "settings.sidebar.update"
            | "agent.role"
            | "agent.assign"
            | "agent.review"
            | "agent.generate"
            | "connection.generate"
            | "connection.test"
            | "connection.version"
            | "connection.update.inspect"
            | "connection.models"
            | "connection.save"
            | "connection.remove"
            | "agent.run"
            | "agent.export"
            | "file.import"
            | "doc.snapshot"
            | "project.report.confirm"
            | "project.report.export"
            | "project.report.preview"
            | "review.draft.delete"
            | "review.draft.put"
            | "settings.portfolio.update"
            | "settings.session.update"
            | "attention.put"
            | "agent.correction.rebind"
            | "agent.correction.record"
            | "calendar.exchange.import"
            | "calendar.exchange.export"
            | "calendar.exchange.disconnect"
            | "calendar.exchange.decide"
            | "project.batch.preview"
            | "project.batch.apply"
            | "extensions.plan"
            | "extensions.apply"
            | "extensions.import"
            | "extensions.refresh"
            | "connector.bind"
            | "channel.bind"
            | "channel.revoke"
            | "channel.simulate"
            | "channel.decide"
            | "connection.route"
            | "handoff.create"
            | "handoff.revoke"
            | "filing.prepare"
            | "filing.confirm"
            | "filing.discard"
            | "filing.reconcile"
            | "filing.record"
            | "project.create"
            | "project.save"
            | "project.patch"
            | "project.export"
    ) || (!demo
        && (reconcile || op.starts_with("reminders.") && op != "reminders.status")))
        .then(Pending::begin);
    tauri::async_runtime::spawn_blocking(move || {
        let _pending = pending;
        let ws = Workspace::from_env(demo, None)?;
        if let Some(action) = op.strip_prefix("extensions.") {
            return ws.desktop_extensions(action, params);
        }
        if let Some(action) = op.strip_prefix("reminders.") {
            if action != "status" {
                return ws.desktop_reminders(action);
            }
        }
        if op == "workspace.revealFile" {
            let file = ws.call(&Identity::Owner, "file.locate", params)?;
            let path = std::path::Path::new(file["path"].as_str().ok_or("文件不可访问")?);
            reveal_file(path)?;
            return Ok(json!({"opened":true}));
        }
        if op == "workspace.reveal" {
            let dir = if let Some(id) = params.get("id") {
                let m = ws.call(&Identity::Owner, "file.locate", json!({"id":id,"path":""}))?;
                let path = std::path::PathBuf::from(m["path"].as_str().ok_or("找不到案卷位置")?);
                if !path.is_dir() || path.is_symlink() {
                    return Err("目录已移走或不可访问".into());
                }
                path
            } else {
                ws.root
            };
            open::that_detached(dir).map_err(|e| format!("无法打开文件夹，{e}"))?;
            return Ok(json!({"opened":true}));
        }
        let saved = ws.call(&Identity::Owner, &op, params)?;
        // The business record is already committed. Never turn a notification
        // error into a failed write that would prompt the user to save again.
        if reconcile && ws.root.join("reminder-plan.sqlite").exists() {
            let problem = match ws.desktop_reminders("sync") {
                Ok(r) if r["problem"] == true => {
                    Some(r["message"].as_str().unwrap_or("请核对提醒").to_owned())
                }
                Err(e) => Some(e),
                _ => None,
            };
            if let Some(reason) = problem {
                let _ = app.emit_to("main", "reminder-issue", reason);
            }
        }
        Ok(saved)
    })
    .await
    .map_err(|e| e.to_string())?
}

// Separate IPC entry: an older desktop cannot silently ignore the expected root.
#[tauri::command]
async fn connection_scoped(
    app: tauri::AppHandle,
    demo: bool,
    workspace: String,
    op: String,
    params: Value,
) -> Reply {
    let pending = matches!(
        op.as_str(),
        "connection.test"
            | "connection.version"
            | "connection.update.inspect"
            | "connection.generate"
            | "connection.models"
            | "connection.save"
            | "connection.remove"
            | "connection.route"
            | "matter.create"
            | "file.import"
            | "agent.assign"
            | "agent.run"
            | "agent.review"
            | "agent.export"
            | "agent.generate"
            | "agent.correction.rebind"
            | "agent.correction.record"
    )
    .then(Pending::begin);
    tauri::async_runtime::spawn_blocking(move || {
        let _pending = pending;
        let ws = Workspace::from_env(demo, None)?;
        let result = match workspace_guard::call(&ws, demo, &workspace, &op, params) {
            Ok(result) => result,
            Err(error) => return workspace_guard::completed_rejection(&ws, &op, error),
        };
        if !demo && affects_schedule(&op) && ws.root.join("reminder-plan.sqlite").exists() {
            let problem = match ws.desktop_reminders("sync") {
                Ok(r) if r["problem"] == true => {
                    Some(r["message"].as_str().unwrap_or("请核对提醒").to_owned())
                }
                Err(e) => Some(e),
                _ => None,
            };
            if let Some(reason) = problem {
                let _ = app.emit_to("main", "reminder-issue", reason);
            }
        }
        Ok(json!({"workspace": ws.root, "demo": ws.demo, "result": result}))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn launch_mode() -> bool {
    std::env::args().any(|arg| arg == "--demo")
}
// Native smoke tests are built explicitly, run on a scratch fixture only and
// excluded from release binaries. No network or debugging port is required.
#[cfg(feature = "fixture-qa")]
fn fixture_home() -> std::path::PathBuf {
    let dir = std::path::PathBuf::from(std::env::var_os("SUITAGENT_HOME").expect("fixture home"));
    assert!(dir.is_absolute() && !dir.is_symlink() && launch_mode());
    assert_eq!(
        std::fs::read_to_string(dir.join(".fixture-only"))
            .unwrap()
            .trim(),
        "SuitAgent/test"
    );
    dir
}
#[cfg(feature = "fixture-qa")]
#[tauri::command]
fn qa_drop(app: tauri::AppHandle) -> Result<(), String> {
    // Exercise the real drag listener, with a fixed source in this test profile.
    let file = fixture_home().join("新交办材料.txt");
    app.emit_to(
        tauri::EventTarget::webview("main"),
        "tauri://drag-drop",
        json!({"paths":[file],"position":{"x":420,"y":320}}),
    )
    .map_err(|e| e.to_string())
}
#[cfg(feature = "fixture-qa")]
#[tauri::command]
fn qa_completed(app: tauri::AppHandle, report: Value) -> Result<(), String> {
    let out = fixture_home().join("native-result.json");
    std::fs::write(
        out,
        serde_json::to_vec_pretty(&report).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    app.exit(if report["ok"] == true { 0 } else { 1 });
    Ok(())
}
fn main() {
    let args = std::env::args_os().collect::<Vec<_>>();
    if args.get(1).is_some_and(|s| s == "--suitagent-demo-oa") {
        let Some(profile) = args.get(2).and_then(|s| s.to_str()) else {
            return;
        };
        if args.len() != 3 || suitagent_kernel::serve_oa(profile).is_err() {
            std::process::exit(2)
        }
        return;
    }
    #[cfg(feature = "fixture-qa")]
    let dialog = fixture_dialog::init();
    #[cfg(not(feature = "fixture-qa"))]
    let dialog = tauri_plugin_dialog::init();
    let builder = tauri::Builder::default()
        .manage(AtomicBool::new(false))
        .plugin(dialog)
        .on_window_event(|win, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if keep_window(win.app_handle()) {
                    api.prevent_close();
                }
            }
        });
    #[cfg(feature = "fixture-qa")]
    let builder = {
        let _ = fixture_home();
        builder
            .on_page_load(|view, payload| {
                if view.label() == "main"
                    && payload.event() == tauri::webview::PageLoadEvent::Finished
                {
                    view.eval(fixture_dialog::script()).expect("QA fixture");
                }
            })
            .invoke_handler(tauri::generate_handler![
                dispatch,
                connection_scoped,
                launch_mode,
                cli_location::cli_location,
                about::open_author_github,
                about::check_desktop_update,
                editor_dirty,
                qa_try_close,
                qa_drop,
                qa_completed
            ])
    };
    #[cfg(not(feature = "fixture-qa"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        dispatch,
        connection_scoped,
        launch_mode,
        cli_location::cli_location,
        about::open_author_github,
        about::check_desktop_update,
        editor_dirty
    ]);
    builder
        .build(tauri::generate_context!())
        .expect("启动 SuitAgent")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } = event
            {
                if keep_window(app) {
                    api.prevent_exit();
                }
            }
        });
}
