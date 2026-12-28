//! Per-workspace crash recovery for explicitly edited local DOCX files.
//! These snapshots are not part of the case ledger and never write the source.
use super::{err, field, hash, incoming, read_snapshot, relative, valid_docx, CaseRoot, MAX_BYTES};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Value};
use std::{fs, path::Path, time::Duration};

const STALE: &str = "恢复草稿已被另一窗口更新或清理，请先重新核对。";

fn revision(p: &Value) -> Result<i64, String> {
    p["revision"]
        .as_i64()
        .filter(|v| (0..i64::MAX).contains(v))
        .ok_or_else(|| "缺少有效的恢复草稿版本".to_string())
}

fn meta(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "draftId":r.get::<_,String>(0)?, "path":r.get::<_,String>(1)?,
        "revision":r.get::<_,i64>(2)?, "savedAt":r.get::<_,String>(3)?,
        "baseSha256":r.get::<_,String>(4)?, "baseFileId":r.get::<_,String>(5)?
    }))
}

pub(super) fn execute(
    workspace: &Path,
    root: &CaseRoot,
    op: &str,
    p: &Value,
) -> Result<Value, String> {
    let file = workspace.join("drafts.sqlite");
    if fs::symlink_metadata(&file).is_ok_and(|m| !m.is_file() || m.is_symlink()) {
        return Err("恢复库路径异常，无法存取".into());
    }
    if !file.exists() && op == "draft.list" {
        return Ok(json!({"drafts":[]}));
    }
    let id = field(p, "id")?;
    let db = Connection::open_with_flags(
        &file,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(err)?;
    db.busy_timeout(Duration::from_secs(5)).map_err(err)?;
    db.execute_batch(
        "PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS drafts(
        matter TEXT NOT NULL, doc TEXT NOT NULL, key TEXT NOT NULL, revision INTEGER NOT NULL,
        updated TEXT NOT NULL, baseline TEXT NOT NULL, identity TEXT NOT NULL, body BLOB NOT NULL,
        checksum TEXT NOT NULL, PRIMARY KEY(matter,key));",
    )
    .map_err(err)?;
    if op == "draft.list" {
        let mut q=db.prepare("SELECT key,doc,revision,updated,baseline,identity FROM drafts WHERE matter=?1 ORDER BY updated DESC").map_err(err)?;
        let items = q
            .query_map([id], meta)
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        return Ok(json!({"drafts":items}));
    }
    let key = field(p, "draftId")?;
    if !(8..=80).contains(&key.len())
        || !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("恢复草稿标识无效".into());
    }
    let rev = revision(p)?;
    if op == "draft.put" {
        let path = field(p, "path")?;
        relative(path)?;
        let base = field(p, "baseSha256")?;
        let fid = field(p, "baseFileId")?;
        if base.len() != 64 || !base.bytes().all(|b| b.is_ascii_hexdigit()) || fid.len() > 512 {
            return Err("文书原件身份无效".into());
        }
        let bytes = incoming(p)?;
        let checksum = hash(&bytes);
        let saved =
            chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now()).to_rfc3339();
        let n=if rev==0{
            db.execute("INSERT INTO drafts (matter,doc,key,revision,updated,baseline,identity,body,checksum)
             VALUES (?1,?2,?3,1,?4,?5,?6,?7,?8) ON CONFLICT(matter,key) DO NOTHING",
             params![id,path,key,saved,base,fid,bytes,checksum])
        } else {
            db.execute("UPDATE drafts SET revision=revision+1,updated=?4,body=?7,checksum=?8
             WHERE matter=?1 AND doc=?2 AND key=?3 AND baseline=?5 AND identity=?6 AND revision=?9",
             params![id,path,key,saved,base,fid,bytes,checksum,rev])
        }.map_err(err)?;
        if n != 1 {
            return Err(STALE.into());
        }
        return Ok(
            json!({"draftId":key,"path":path,"revision":rev+1,"savedAt":saved,"baseSha256":base,"baseFileId":fid}),
        );
    }
    if op == "draft.drop" {
        let n = db
            .execute(
                "DELETE FROM drafts WHERE matter=?1 AND key=?2 AND revision=?3",
                params![id, key, rev],
            )
            .map_err(err)?;
        if n != 1 {
            return Err(STALE.into());
        }
        return Ok(json!({"removed":true}));
    }
    if op != "draft.read" {
        return Err("未知恢复操作".into());
    }
    let (mut draft,bytes,checksum)=db.query_row(
        "SELECT key,doc,revision,updated,baseline,identity,body,checksum FROM drafts WHERE matter=?1 AND key=?2 AND revision=?3 AND length(body)<=?4",
        params![id,key,rev,MAX_BYTES as i64],
        |r|Ok((meta(r)?,r.get::<_,Vec<u8>>(6)?,r.get::<_,String>(7)?))
    ).map_err(|e|if matches!(e,rusqlite::Error::QueryReturnedNoRows){STALE.into()}else{err(e)})?;
    if hash(&bytes) != checksum {
        return Err("本机恢复副本校验失败，请保留现场".into());
    }
    valid_docx(&bytes)?;
    let rel = relative(field(&draft, "path")?)?;
    let unchanged = read_snapshot(root, &rel).is_ok_and(|(original, fid)| {
        draft["baseSha256"] == hash(&original) && draft["baseFileId"] == fid
    });
    draft["externalChanged"] = json!(!unchanged);
    draft["base64"] = json!(STANDARD.encode(bytes));
    Ok(draft)
}
