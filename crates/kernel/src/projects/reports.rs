//! Owner-confirmed, immutable project report snapshots. The preview is made by
//! the kernel and consumed exactly once in the same SQLite transaction as the report.
use super::{err, export, get, id, now, text, valid_date, validate, Field, Project, Row};
use crate::Reply;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    id: String,
    revision: u64,
    row_ids: Vec<String>,
    field_ids: Vec<String>,
    recipient: String,
    deadline: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Column {
    id: String,
    name: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReportRow {
    id: String,
    code: String,
    name: String,
    missing: String,
    values: BTreeMap<String, String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    project_id: String,
    project_name: String,
    revision: u64,
    recipient: String,
    deadline: String,
    columns: Vec<Column>,
    rows: Vec<ReportRow>,
    previous_id: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    id: String,
    version: u64,
    created_at: String,
    sha256: String,
    status: String,
    snapshot: Snapshot,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Id {
    id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReportId {
    id: String,
    report_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreviewId {
    preview_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Export {
    id: String,
    report_id: String,
    path: PathBuf,
}

fn init(c: &Connection) -> Result<(), String> {
    c.execute_batch("CREATE TABLE IF NOT EXISTS report_previews (id TEXT PRIMARY KEY, selection TEXT NOT NULL, snapshot TEXT NOT NULL, report_id TEXT); CREATE TABLE IF NOT EXISTS project_reports (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(project_id,version));").map_err(err)
}
fn latest(c: &Connection, project_id: &str) -> Result<Option<(String, u64)>, String> {
    let latest: Option<(String, u64, String)> = c.query_row(
        "SELECT id,version,body FROM project_reports WHERE project_id=?1 ORDER BY version DESC LIMIT 1",
        [project_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).optional().map_err(err)?;
    if let Some((id, version, body)) = latest {
        checked(&body, project_id, &id, version)?;
        Ok(Some((id, version)))
    } else {
        Ok(None)
    }
}
fn snapshot(root: &Path, c: &Connection, s: &Selection) -> Result<Snapshot, String> {
    let p = get(c, &s.id)?;
    validate(&p)?;
    if p.revision != s.revision {
        return Err("专项版本已变化，请重新预演。".into());
    }
    if !text(&s.recipient, 1024, true)
        || s.recipient.chars().any(char::is_control)
        || !valid_date(&s.deadline)
    {
        return Err("请填写有效的收件方和截止日。".into());
    }
    let fields: Vec<_> = p.fields.iter().filter(|f| f.hidden != Some(true)).collect();
    if fields.is_empty() {
        return Err("请至少显示一个字段。".into());
    }
    if s.field_ids != fields.iter().map(|f| f.id.clone()).collect::<Vec<_>>() {
        return Err("可见字段已变化，请重新预演。".into());
    }
    if s.row_ids.is_empty() || s.row_ids.len() > p.rows.len() {
        return Err("请至少选择一行。".into());
    }
    let rows: HashMap<_, _> = p.rows.iter().map(|r| (r.id.as_str(), r)).collect();
    let mut seen = HashSet::new();
    // Use the same workspace portfolio status as the project screen; never trust a
    // client-supplied missing flag or include ledger paths or progress in the report.
    let matters = suitagent_ledger::execute(root, "matter.list", &json!({}))?;
    let matters: HashMap<_, _> = matters
        .as_array()
        .ok_or("案卷状态不可读取")?
        .iter()
        .filter_map(|m| m["id"].as_str().map(|id| (id, m)))
        .collect();
    let mut selected = Vec::with_capacity(s.row_ids.len());
    for row_id in &s.row_ids {
        if !seen.insert(row_id) {
            return Err("不能重复选择同一行。".into());
        }
        let row = rows.get(row_id.as_str()).ok_or("所选行不存在。")?;
        let missing = if row.matter_id.is_empty() {
            "缺卷"
        } else if matters
            .get(row.matter_id.as_str())
            .is_none_or(|m| !m["error"].is_null())
        {
            "不可用"
        } else {
            "已关联"
        };
        selected.push(ReportRow {
            id: row.id.clone(),
            code: row.code.clone(),
            name: row.name.clone(),
            missing: missing.into(),
            values: fields
                .iter()
                .map(|f| {
                    (
                        f.id.clone(),
                        row.values.get(&f.id).cloned().unwrap_or_default(),
                    )
                })
                .collect(),
        });
    }
    Ok(Snapshot {
        project_id: p.id,
        project_name: p.name,
        revision: p.revision,
        recipient: s.recipient.clone(),
        deadline: s.deadline.clone(),
        columns: fields
            .iter()
            .map(|f| Column {
                id: f.id.clone(),
                name: f.name.clone(),
            })
            .collect(),
        rows: selected,
        previous_id: latest(c, &s.id)?.map(|v| v.0),
    })
}
fn checked(body: &str, project_id: &str, report_id: &str, version: u64) -> Result<Report, String> {
    let report: Report = serde_json::from_str(body).map_err(err)?;
    let snapshot = serde_json::to_string(&report.snapshot).map_err(err)?;
    let digest = format!("{:x}", Sha256::digest(snapshot.as_bytes()));
    if report.id != report_id
        || report.snapshot.project_id != project_id
        || report.version != version
        || report.status != "未发送"
        || report.sha256 != digest
    {
        return Err("报送版本身份或内容摘要不一致，已停止读取和导出。".into());
    }
    Ok(report)
}
fn load(c: &Connection, id: &str, report_id: &str) -> Result<Report, String> {
    if !super::id(id) || !super::id(report_id) {
        return Err("项目或报送 ID 无效".into());
    }
    let (body, version): (String, u64) = c
        .query_row(
            "SELECT body,version FROM project_reports WHERE id=?1 AND project_id=?2",
            params![report_id, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .ok_or("报送版本不存在")?;
    checked(&body, id, report_id, version)
}
fn book(report: &Report) -> Result<Vec<u8>, String> {
    let s = &report.snapshot;
    let mut key = "report_missing".to_string();
    while s.columns.iter().any(|c| c.id == key) {
        key.push('_');
    }
    let mut fields: Vec<Field> = s
        .columns
        .iter()
        .map(|c| Field {
            id: c.id.clone(),
            name: c.name.clone(),
            kind: "text".into(),
            options: None,
            required: None,
            hidden: None,
        })
        .collect();
    fields.push(Field {
        id: key.clone(),
        name: "缺卷状态".into(),
        kind: "text".into(),
        options: None,
        required: None,
        hidden: None,
    });
    let rows: Vec<Row> = s
        .rows
        .iter()
        .map(|r| {
            let mut values = r.values.clone();
            values.insert(key.clone(), r.missing.clone());
            Row {
                id: r.id.clone(),
                code: r.code.clone(),
                name: r.name.clone(),
                matter_id: String::new(),
                values,
                closed: false,
            }
        })
        .collect();
    let ids: Vec<String> = rows.iter().map(|r| r.id.clone()).collect();
    let p = Project {
        id: s.project_id.clone(),
        revision: s.revision,
        name: s.project_name.clone(),
        client: String::new(),
        kind: String::new(),
        category: String::new(),
        fields,
        rows,
        updated_at: String::new(),
    };
    export::workbook_with_summary(
        &p,
        &ids,
        Some(&[
            ("专项", s.project_name.clone()),
            ("收件方", s.recipient.clone()),
            ("截止日", s.deadline.clone()),
            ("报送版本", report.version.to_string()),
            ("状态", report.status.clone()),
            ("冻结时间", report.created_at.clone()),
            ("专项修订", s.revision.to_string()),
            ("快照SHA-256", report.sha256.clone()),
        ]),
        Some(&key),
    )
}
pub(super) fn execute(root: &Path, c: &mut Connection, op: &str, p: &Value) -> Reply {
    init(c)?;
    match op {
        "project.report.preview" => {
            let s: Selection = serde_json::from_value(p.clone()).map_err(err)?;
            let tx = c
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(err)?;
            let snap = snapshot(root, &tx, &s)?;
            let preview_id = Uuid::new_v4().to_string();
            let body = serde_json::to_string(&snap).map_err(err)?;
            tx.execute(
                "INSERT INTO report_previews(id,selection,snapshot) VALUES(?1,?2,?3)",
                params![preview_id, serde_json::to_string(&s).map_err(err)?, body],
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
            Ok(json!({"previewId":preview_id,"snapshot":snap}))
        }
        "project.report.confirm" => {
            let v: PreviewId = serde_json::from_value(p.clone()).map_err(err)?;
            if !id(&v.preview_id) {
                return Err("预演 ID 无效".into());
            }
            let tx = c
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(err)?;
            let (selection, original, report_id): (String, String, Option<String>) = tx
                .query_row(
                    "SELECT selection,snapshot,report_id FROM report_previews WHERE id=?1",
                    [&v.preview_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(err)?
                .ok_or("预演不存在，请重新预演")?;
            let s: Selection = serde_json::from_str(&selection).map_err(err)?;
            if let Some(report_id) = report_id {
                if report_id == "invalid" {
                    return Err("预演已失效，请重新预演。".into());
                }
                return serde_json::to_value(load(&tx, &s.id, &report_id)?).map_err(err);
            }
            let fresh = snapshot(root, &tx, &s);
            let matches = fresh
                .as_ref()
                .ok()
                .and_then(|v| serde_json::to_string(v).ok())
                .is_some_and(|v| v == original);
            if !matches {
                tx.execute("UPDATE report_previews SET report_id='invalid' WHERE id=?1 AND report_id IS NULL", [&v.preview_id]).map_err(err)?;
                tx.commit().map_err(err)?;
                return Err(
                    "预演后的项目、行列、案卷状态或上期版本已变化或无法核实，请重新预演。".into(),
                );
            }
            let fresh = fresh?;
            let version = latest(&tx, &s.id)?.map_or(1, |(_, n)| n + 1);
            let report = Report {
                id: Uuid::new_v4().to_string(),
                version,
                created_at: now(),
                sha256: format!("{:x}", Sha256::digest(original.as_bytes())),
                status: "未发送".into(),
                snapshot: fresh,
            };
            let body = serde_json::to_string(&report).map_err(err)?;
            tx.execute(
                "INSERT INTO project_reports(id,project_id,version,body) VALUES(?1,?2,?3,?4)",
                params![report.id, s.id, version, body],
            )
            .map_err(err)?;
            tx.execute(
                "UPDATE report_previews SET report_id=?1 WHERE id=?2 AND report_id IS NULL",
                params![report.id, v.preview_id],
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
            serde_json::to_value(report).map_err(err)
        }
        "project.report.list" => {
            let v: Id = serde_json::from_value(p.clone()).map_err(err)?;
            get(c, &v.id)?;
            let mut stmt = c
                .prepare(
                    "SELECT id,version,body FROM project_reports WHERE project_id=?1 ORDER BY version DESC",
                )
                .map_err(err)?;
            let bodies = stmt
                .query_map([&v.id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, u64>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })
                .map_err(err)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(err)?;
            let mut result = Vec::new();
            for (report_id, version, body) in bodies {
                let r = checked(&body, &v.id, &report_id, version)?;
                result.push(json!({"id":r.id,"version":r.version,"createdAt":r.created_at,"sha256":r.sha256,"status":r.status,"recipient":r.snapshot.recipient,"deadline":r.snapshot.deadline,"rowCount":r.snapshot.rows.len(),"revision":r.snapshot.revision}));
            }
            Ok(json!(result))
        }
        "project.report.get" => {
            let v: ReportId = serde_json::from_value(p.clone()).map_err(err)?;
            serde_json::to_value(load(c, &v.id, &v.report_id)?).map_err(err)
        }
        "project.report.export" => {
            let v: Export = serde_json::from_value(p.clone()).map_err(err)?;
            let r = load(c, &v.id, &v.report_id)?;
            let bytes = book(&r)?;
            export::save_bytes(&v.path, &bytes)?;
            Ok(
                json!({"path":v.path,"reportId":r.id,"sha256":r.sha256,"rowCount":r.snapshot.rows.len(),"size":bytes.len()}),
            )
        }
        _ => Err(format!("未知操作: {op}")),
    }
}
