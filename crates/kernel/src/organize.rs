//! A move changes one real path. Labels follow only the exact bytes we checked.
//! On a race or crash, orphaned annotations remain available for explicit relinking.
use super::{field, Reply};
use serde_json::{json, Value};
use std::path::Path;
use suitagent_reader::{library, organize};

fn label_revision(workspace: &Path, id: &str, item: &Value) -> Result<Option<i64>, String> {
    let version = field(item, "version")?;
    let from = library::annotation_revision(workspace, id, field(item, "path")?, version)?;
    if library::annotation_revision(workspace, id, field(item, "target")?, version)?.is_some() {
        return Err("目标位置还留有另一份标注，请先核对或另选文件名".into());
    }
    Ok(from)
}

pub(crate) fn organize_files(workspace: &Path, m: &Value, op: &str, p: &Value) -> Reply {
    if op == "file.mkdir" {
        return organize::execute(workspace, m, op, p);
    }
    let id = field(m, "id")?;
    let mut preview = organize::execute(workspace, m, "file.plan", p)?;
    let mut ready = preview["canApply"] == true;
    let mut labels = Vec::new();
    let pinned = super::agents::pinned_paths(workspace, id)
        .map_err(|_| "无法核对助理任务引用，请先检查工作区")?;
    let rows = preview["items"].as_array_mut().ok_or("未生成整理预览")?;
    for item in rows.iter_mut() {
        let mut revision = None;
        if item["problem"] == "" {
            let check = if pinned.contains(&field(item, "path")?.to_lowercase())
                || pinned.contains(&field(item, "target")?.to_lowercase())
            {
                Err("助理任务引用了此路径，请先核对任务和已采用记录，或另选目标。".into())
            } else {
                label_revision(workspace, id, item)
            };
            match check {
                Ok(rev) => revision = rev,
                Err(msg) => {
                    ready = false;
                    item["problem"] = json!(msg);
                }
            }
        }
        item["hasAnnotations"] = json!(revision.is_some());
        labels.push(revision);
    }
    if op == "file.plan" {
        preview["canApply"] = json!(ready);
        return Ok(preview);
    }
    if !ready {
        for item in rows {
            item["moved"] = json!(false);
            if item["problem"] == "" {
                item["problem"] = json!("其他文件未通过检查，整批未移动");
            }
        }
        return Ok(preview);
    }
    let mut result = organize::execute(workspace, m, op, p)?;
    if let Some(items) = result["items"].as_array_mut() {
        for (row, revision) in items.iter_mut().zip(labels) {
            let Some(revision) = revision else { continue };
            if row["moved"] != true || row["problem"] != "" {
                continue;
            }
            let rebind = json!({"id":id,"path":row["path"],"target":row["target"],"version":row["version"],"revision":revision});
            match library::execute(workspace, m, "library.relink", &rebind) {
                Ok(_) => row["annotationsMoved"] = json!(true),
                Err(msg) => {
                    row["annotationsMoved"] = json!(false);
                    row["problem"] =
                        json!(format!("原件已移动，标注仍在旧位置，请到待核中重连。{msg}"));
                }
            }
        }
    }
    Ok(result)
}
