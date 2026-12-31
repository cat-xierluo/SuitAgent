//! Atomic selected-cell updates. All identities are scoped to one project.
use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Change {
    row_id: String,
    #[serde(default)]
    name: Option<String>,
    values: BTreeMap<String, String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Addition {
    id: String,
    code: String,
    name: String,
    values: BTreeMap<String, String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Apply {
    pub(super) preview_id: String,
    pub(super) request_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Batch {
    pub(super) id: String,
    pub(super) revision: u64,
    #[serde(default)]
    pub(super) request_id: Option<String>,
    changes: Vec<Change>,
    additions: Vec<Addition>,
}

pub(super) fn prepare(old: &Project, input: &Batch) -> Result<(Project, Value), String> {
    if old.id != input.id || old.revision != input.revision {
        return Err("项目已被修改，请重新读取并预览".into());
    }
    if input.changes.is_empty() && input.additions.is_empty() {
        return Err("请选择至少一项变更".into());
    }
    let fields: HashSet<_> = old
        .fields
        .iter()
        .filter(|f| f.hidden != Some(true))
        .map(|f| f.id.as_str())
        .collect();
    let mut rows: HashMap<_, _> = old
        .rows
        .iter()
        .enumerate()
        .map(|(i, r)| (r.id.as_str(), i))
        .collect();
    let mut seen = HashSet::new();
    let mut next = old.clone();
    let mut cells = Vec::new();
    for change in &input.changes {
        if !seen.insert(&change.row_id) || (change.values.is_empty() && change.name.is_none()) {
            return Err("行重复或没有选择字段".into());
        }
        let index = *rows
            .get(change.row_id.as_str())
            .ok_or("项目行不存在或不属于此项目")?;
        let row = &mut next.rows[index];
        if let Some(name) = &change.name {
            if &row.name != name {
                cells.push(json!({"rowId":row.id,"code":row.code,"fieldId":"$name","before":row.name,"after":name}));
                row.name = name.clone();
            }
        }
        for (key, value) in &change.values {
            if !fields.contains(key.as_str()) {
                return Err("字段不存在或已隐藏".into());
            }
            let before = row.values.get(key).map(String::as_str).unwrap_or("");
            if before != value {
                cells.push(json!({"rowId":row.id,"code":row.code,"fieldId":key,"before":before,"after":value}));
                row.values.insert(key.clone(), value.clone());
            }
        }
    }
    for item in &input.additions {
        if rows.contains_key(item.id.as_str()) || !seen.insert(&item.id) {
            return Err("新增行 ID 重复".into());
        }
        if item.values.keys().any(|key| !fields.contains(key.as_str())) {
            return Err("字段不存在或已隐藏".into());
        }
        rows.insert(item.id.as_str(), next.rows.len());
        next.rows.push(Row {
            id: item.id.clone(),
            code: item.code.clone(),
            name: item.name.clone(),
            matter_id: String::new(),
            values: item.values.clone(),
            closed: false,
        });
    }
    if cells.is_empty() && input.additions.is_empty() {
        return Err("所选内容没有变化".into());
    }
    evolution(old, &next)?;
    validate(&next)?;
    // Preserve the v1 count; expose the validated prospective rows in input order
    // so a CLI/SDK caller can inspect the same row representation apply will save.
    let added_rows = &next.rows[old.rows.len()..];
    let preview = json!({"id":old.id,"revision":old.revision,"cells":cells,"additions":added_rows.len(),"addedRows":added_rows});
    Ok((next, preview))
}
