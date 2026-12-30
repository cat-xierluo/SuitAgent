//! Owner-only, workspace-local receipt journal for a single explicit intake.
//! A started operation is deliberately not inferred from destination contents.
use super::{error, field, Reply};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

const STORE: &str = "intake-receipts.sqlite";

#[cfg(unix)]
fn private_file(path: &Path, write: bool) -> Result<(), String> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    if write {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)
        {
            Ok(_) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(error(e)),
        }
    }
    let m = std::fs::symlink_metadata(path).map_err(error)?;
    if !m.is_file()
        || m.file_type().is_symlink()
        || m.nlink() != 1
        || m.uid() != unsafe { libc::geteuid() }
        || m.mode() & 0o077 != 0
    {
        return Err("本机收件记录权限或身份不安全".into());
    }
    Ok(())
}
#[cfg(not(unix))]
fn private_file(_: &Path, _: bool) -> Result<(), String> {
    Err("本平台的收件记录保护尚未验证".into())
}

fn db(root: &Path, write: bool) -> Result<Option<Connection>, String> {
    let path = root.join(STORE);
    if !write && !path.try_exists().map_err(error)? && !path.is_symlink() {
        return Ok(None);
    }
    private_file(&path, write)?;
    let flags = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let c = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)
        .map_err(error)?;
    let empty: bool = c
        .query_row("SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
            r.get(0)
        })
        .map_err(error)?;
    if empty && write {
        c.execute_batch("CREATE TABLE intake_receipts(request_id TEXT PRIMARY KEY, matter_id TEXT NOT NULL, intent TEXT NOT NULL, result TEXT)").map_err(error)?;
    }
    if empty && !write {
        return Ok(None);
    }
    Ok(Some(c))
}
fn id(p: &Value) -> Result<&str, String> {
    let v = field(p, "requestId")?;
    if !v.starts_with("intake-") || uuid::Uuid::parse_str(&v[7..]).is_err() {
        return Err("收件请求号无效".into());
    }
    Ok(v)
}
fn intent(p: &Value, root: &Path) -> Result<Value, String> {
    let matter = field(p, "id")?;
    let revision = p["revision"].as_u64().ok_or("缺少案卷修订")?;
    let sources = p["sources"]
        .as_array()
        .filter(|a| a.len() == 1)
        .ok_or("带请求号收件须选一份文件")?;
    let expected = p["expected"]
        .as_array()
        .filter(|a| a.len() == 1)
        .ok_or("带请求号收件须提供一份预览")?;
    let source = sources[0]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 4096 && Path::new(s).is_absolute())
        .ok_or("来源路径无效")?;
    if expected[0]["source"] != source
        || expected[0]["name"].as_str().is_none_or(|s| s.is_empty())
        || expected[0]["size"].as_u64().is_none()
        || !expected[0]["version"]
            .as_str()
            .is_some_and(|s| s.starts_with("sha256:") && s.len() == 71)
    {
        return Err("预览身份无效")?;
    }
    Ok(
        json!({"workspace":root.to_str().ok_or("工作区路径无效")?,"id":matter,"revision":revision,"sources":sources,"expected":expected}),
    )
}
// A conservative comparison key for names whose canonical decomposition is
// covered here. Unsupported scripts remain unknown and therefore conflict.
fn filename_key(name: &str) -> Option<String> {
    let mut out = String::new();
    for ch in name.chars().flat_map(char::to_lowercase) {
        // Canonical kana decompositions retain their voiced/semi-voiced mark.
        let decomposition = match ch {
            'が' => Some(('か', '\u{3099}')),
            'ぎ' => Some(('き', '\u{3099}')),
            'ぐ' => Some(('く', '\u{3099}')),
            'げ' => Some(('け', '\u{3099}')),
            'ご' => Some(('こ', '\u{3099}')),
            'ざ' => Some(('さ', '\u{3099}')),
            'じ' => Some(('し', '\u{3099}')),
            'ず' => Some(('す', '\u{3099}')),
            'ぜ' => Some(('せ', '\u{3099}')),
            'ぞ' => Some(('そ', '\u{3099}')),
            'だ' => Some(('た', '\u{3099}')),
            'ぢ' => Some(('ち', '\u{3099}')),
            'づ' => Some(('つ', '\u{3099}')),
            'で' => Some(('て', '\u{3099}')),
            'ど' => Some(('と', '\u{3099}')),
            'ば' => Some(('は', '\u{3099}')),
            'ぱ' => Some(('は', '\u{309a}')),
            'び' => Some(('ひ', '\u{3099}')),
            'ぴ' => Some(('ひ', '\u{309a}')),
            'ぶ' => Some(('ふ', '\u{3099}')),
            'ぷ' => Some(('ふ', '\u{309a}')),
            'べ' => Some(('へ', '\u{3099}')),
            'ぺ' => Some(('へ', '\u{309a}')),
            'ぼ' => Some(('ほ', '\u{3099}')),
            'ぽ' => Some(('ほ', '\u{309a}')),
            'ゔ' => Some(('う', '\u{3099}')),
            'ガ' => Some(('カ', '\u{3099}')),
            'ギ' => Some(('キ', '\u{3099}')),
            'グ' => Some(('ク', '\u{3099}')),
            'ゲ' => Some(('ケ', '\u{3099}')),
            'ゴ' => Some(('コ', '\u{3099}')),
            'ザ' => Some(('サ', '\u{3099}')),
            'ジ' => Some(('シ', '\u{3099}')),
            'ズ' => Some(('ス', '\u{3099}')),
            'ゼ' => Some(('セ', '\u{3099}')),
            'ゾ' => Some(('ソ', '\u{3099}')),
            'ダ' => Some(('タ', '\u{3099}')),
            'ヂ' => Some(('チ', '\u{3099}')),
            'ヅ' => Some(('ツ', '\u{3099}')),
            'デ' => Some(('テ', '\u{3099}')),
            'ド' => Some(('ト', '\u{3099}')),
            'バ' => Some(('ハ', '\u{3099}')),
            'パ' => Some(('ハ', '\u{309a}')),
            'ビ' => Some(('ヒ', '\u{3099}')),
            'ピ' => Some(('ヒ', '\u{309a}')),
            'ブ' => Some(('フ', '\u{3099}')),
            'プ' => Some(('フ', '\u{309a}')),
            'ベ' => Some(('ヘ', '\u{3099}')),
            'ペ' => Some(('ヘ', '\u{309a}')),
            'ボ' => Some(('ホ', '\u{3099}')),
            'ポ' => Some(('ホ', '\u{309a}')),
            'ヴ' => Some(('ウ', '\u{3099}')),
            'ヷ' => Some(('ワ', '\u{3099}')),
            'ヸ' => Some(('ヰ', '\u{3099}')),
            'ヹ' => Some(('ヱ', '\u{3099}')),
            'ヺ' => Some(('ヲ', '\u{3099}')),
            _ => None,
        };
        if let Some((base, mark)) = decomposition {
            out.push(base);
            out.push(mark);
        } else if ch.is_ascii()
            || ('\u{4e00}'..='\u{9fff}').contains(&ch)
            || ('\u{3041}'..='\u{3096}').contains(&ch)
            || ('\u{3099}'..='\u{309a}').contains(&ch)
            || ('\u{30a1}'..='\u{30fa}').contains(&ch)
        {
            out.push(ch);
        } else {
            return None;
        }
    }
    Some(out)
}

#[cfg(test)]
mod filename_tests {
    use super::filename_key;
    #[test]
    fn kana_and_ascii_keys_are_conservative() {
        assert_ne!(
            filename_key("仮名かな.txt"),
            filename_key("totally-new.txt")
        );
        assert_ne!(filename_key("かな.txt"), filename_key("さし.txt"));
        assert_eq!(filename_key("が.txt"), filename_key("か\u{3099}.txt"));
        assert_eq!(filename_key("ガ.txt"), filename_key("カ\u{3099}.txt"));
        assert_eq!(filename_key("ば.txt"), filename_key("は\u{3099}.txt"));
        assert_eq!(filename_key("FILE.txt"), filename_key("file.txt"));
        assert_eq!(filename_key("é.txt"), None);
        let vectors: Vec<(String, String, bool)> =
            serde_json::from_str(include_str!("../../../tests/case-intake/kana-vectors.json"))
                .unwrap();
        for (a, b, equal) in vectors {
            for (left, right) in [(&a, &b), (&b, &a)] {
                let l = filename_key(&format!("{left}資料.txt")).unwrap();
                let r = filename_key(&format!("{right}資料.txt")).unwrap();
                assert_eq!(l == r, equal, "{left:?} / {right:?}");
            }
        }
        assert_eq!(filename_key("e\u{301}.txt"), None);
    }
}
fn conflict(
    root: &Path,
    c: &Connection,
    matter: &str,
    candidate: &Value,
) -> Result<Option<&'static str>, String> {
    let new_source = field(candidate, "source")?;
    let new_name = field(candidate, "name")?;
    let new_version = field(candidate, "version")?;
    if !Path::new(new_source).is_absolute()
        || new_source.len() > 4096
        || !new_version.starts_with("sha256:")
        || new_version.len() != 71
    {
        return Err("收件候选无效".into());
    }
    let mut q = c
        .prepare("SELECT intent,result FROM intake_receipts WHERE matter_id=?1")
        .map_err(error)?;
    let rows = q
        .query_map(params![matter], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(error)?;
    let mut blocker = None;
    for row in rows {
        let (raw, result) = row.map_err(error)?;
        let prior: Value = serde_json::from_str(&raw).map_err(error)?;
        if prior["workspace"] != root.to_str().ok_or("工作区路径无效")? || prior["id"] != matter
        {
            return Err("收件记录归属无法确认".into());
        }
        let item = &prior["expected"][0];
        let old_source = field(item, "source")?;
        let old_name = field(item, "name")?;
        let old_version = field(item, "version")?;
        let prior_reason = match result {
            None => Some("pending"),
            Some(raw) => {
                let receipt: Value = serde_json::from_str(&raw).map_err(error)?;
                let saved = receipt["saved"].as_array().ok_or("收件记录结果无效")?;
                let rejected = receipt["rejected"].as_array().ok_or("收件记录结果无效")?;
                if saved.len() + rejected.len() != 1 {
                    return Err("收件记录结果无效".into());
                }
                if let Some(s) = saved.first() {
                    if s["path"] != format!("00 收件/{old_name}")
                        || s["version"] != old_version
                        || s["size"] != item["size"]
                        || s["created"].as_bool().is_none()
                    {
                        return Err("收件记录结果无效".into());
                    }
                    None
                } else {
                    let r = &rejected[0];
                    if r["name"] != old_name || r["reason"].as_str().is_none_or(str::is_empty) {
                        return Err("收件记录结果无效".into());
                    }
                    // A rejected copy can leave a partial file. Keep the blocker;
                    // distinguish its recorded outcome from an unknown write.
                    Some("rejected")
                }
            }
        };
        if prior_reason.is_some()
            && (old_source == new_source
                || match (filename_key(old_name), filename_key(new_name)) {
                    (Some(a), Some(b)) => a == b,
                    _ => true,
                }
                || old_version == new_version)
        {
            if prior_reason == Some("pending") {
                return Ok(prior_reason);
            }
            blocker = prior_reason;
        }
        if prior_reason.is_none()
            && old_version == new_version
            && old_name.to_lowercase() != new_name.to_lowercase()
        {
            // A recorded rejection requires review even if another receipt is a
            // known duplicate. A genuinely unknown result takes precedence.
            if blocker.is_none() {
                blocker = Some("duplicate");
            }
        }
    }
    Ok(blocker)
}
pub(crate) fn status(root: &Path, p: &Value) -> Reply {
    let matter = field(p, "id")?;
    let request = field(p, "requestId")?;
    if request == "intake-check" {
        let candidate = p
            .get("candidate")
            .filter(|v| v.is_object())
            .ok_or("缺少收件候选")?;
        let source = field(candidate, "source")?;
        let _ = field(candidate, "name")?;
        let version = field(candidate, "version")?;
        if !Path::new(source).is_absolute()
            || source.len() > 4096
            || !version.starts_with("sha256:")
            || version.len() != 71
        {
            return Err("收件候选无效".into());
        }
        let Some(c) = db(root, false)? else {
            return Ok(json!({"intakeProtocol":1,"state":"check","blocked":false}));
        };
        let reason = conflict(root, &c, matter, candidate)?;
        return Ok(
            json!({"intakeProtocol":1,"state":"check","blocked":reason.is_some(),"reason":reason}),
        );
    }
    if request == "intake-list" {
        let Some(c) = db(root, false)? else {
            return Ok(json!({"intakeProtocol":1,"state":"list","records":[],"truncated":false}));
        };
        let mut q = c.prepare("SELECT request_id,intent,result FROM intake_receipts WHERE matter_id=?1 ORDER BY rowid DESC LIMIT 101").map_err(error)?;
        let rows = q
            .query_map(params![matter], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(error)?;
        let truncated = rows.len() > 100;
        let mut records = Vec::new();
        for (request_id, raw, result) in rows.into_iter().take(100) {
            let recorded: Value = serde_json::from_str(&raw).map_err(error)?;
            if recorded["workspace"] != root.to_str().ok_or("工作区路径无效")?
                || recorded["id"] != matter
            {
                return Err("回执工作区不匹配".into());
            }
            let result = match result {
                Some(r) => Some(serde_json::from_str::<Value>(&r).map_err(error)?),
                None => None,
            };
            records.push(json!({"requestId":request_id,"state":if result.is_some(){"completed"}else{"pending"},"intent":recorded,"result":result}));
        }
        return Ok(
            json!({"intakeProtocol":1,"state":"list","records":records,"truncated":truncated}),
        );
    }
    let req = id(p)?;
    let Some(c) = db(root, false)? else {
        return Ok(json!({"intakeProtocol":1,"state":"unknown"}));
    };
    let row: Option<(String, String, Option<String>)> = c
        .query_row(
            "SELECT matter_id,intent,result FROM intake_receipts WHERE request_id=?1",
            params![req],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(error)?;
    match row {
        None => Ok(json!({"intakeProtocol":1,"state":"unknown"})),
        Some((owner, _, _)) if owner != matter => Err("回执不存在或无权查看".into()),
        Some((_, raw, result)) => {
            let recorded: Value = serde_json::from_str(&raw).map_err(error)?;
            if recorded["workspace"] != root.to_str().ok_or("工作区路径无效")? {
                return Err("回执工作区不匹配")?;
            }
            match result {
                Some(r) => Ok(
                    json!({"intakeProtocol":1,"state":"completed","requestId":req,"intent":recorded,"result":serde_json::from_str::<Value>(&r).map_err(error)?}),
                ),
                None => Ok(
                    json!({"intakeProtocol":1,"state":"pending","requestId":req,"intent":recorded}),
                ),
            }
        }
    }
}
pub(crate) fn run(root: &Path, m: &Value, p: &Value) -> Reply {
    let req = id(p)?;
    let m_id = field(p, "id")?;
    let expected = intent(p, root)?;
    let c = db(root, true)?.ok_or("无法打开收件记录")?;
    let stored: Option<(String, String, Option<String>)> = c
        .query_row(
            "SELECT matter_id,intent,result FROM intake_receipts WHERE request_id=?1",
            params![req],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((owner, raw, result)) = stored {
        if owner != m_id || serde_json::from_str::<Value>(&raw).map_err(error)? != expected {
            return Err("请求号与原收件意图不一致")?;
        }
        return match result {
            Some(r) => serde_json::from_str(&r).map_err(error),
            None => Err("原收件结果待核，请勿重发".into()),
        };
    }
    if m["writable"] != true || m["revision"] != p["revision"] || m["status"] == "archived" {
        return Err("案卷不可写或版本已变化，请刷新后重试".into());
    }
    match conflict(root, &c, m_id, &expected["expected"][0])? {
        Some("pending") => return Err("同案来源或目标可能与未明收件重合，请先核对原请求".into()),
        Some("rejected") => {
            return Err("本案有相关拒绝回执，仍须人工核对历史与当前文件，本次未执行收件".into())
        }
        Some("duplicate") => return Err("本案有相同版本的收件记录，请先核对历史和当前文件".into()),
        Some(_) => return Err("收件记录无法核对".into()),
        None => (),
    }
    // SQLite autocommit records the exact confirmed intent before any file is created.
    let inserted = c
        .execute(
            "INSERT INTO intake_receipts(request_id,matter_id,intent,result) VALUES(?1,?2,?3,NULL)",
            params![req, m_id, expected.to_string()],
        )
        .map_err(error)?;
    if inserted != 1 {
        return Err("收件意图未能保存".into());
    }
    let result = super::attachments::import(m, p)?;
    let updated = c
        .execute(
            "UPDATE intake_receipts SET result=?2 WHERE request_id=?1 AND result IS NULL",
            params![req, result.to_string()],
        )
        .map_err(error)?;
    if updated != 1 {
        return Err("收件结果待核，请勿重发".into());
    }
    Ok(result)
}
