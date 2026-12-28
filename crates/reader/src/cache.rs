use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::Duration};

const PAYLOAD_MAX: usize = 4 * 1024 * 1024;

pub struct Cache(Connection);
impl Cache {
    pub fn open(root: &Path, case: &Path, id: &str) -> Option<Self> {
        // Cache directories are private on Unix; Windows inherits the workspace ACL.
        let root = fs::canonicalize(root).ok()?;
        let dir = root.join(".suitagent-reader");
        if !dir.exists() {
            #[cfg_attr(not(unix), allow(unused_mut))]
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            if builder.create(&dir).is_err() && !dir.exists() {
                return None;
            }
        }
        let dm = fs::symlink_metadata(&dir).ok()?;
        if super::is_link_or_reparse(&dm)
            || !dm.is_dir()
            || !fs::canonicalize(&dir).ok()?.starts_with(&root)
        {
            return None;
        }
        let mut hasher = Sha256::new();
        hasher.update(id.as_bytes());
        hasher.update([0]);
        hasher.update(case.to_string_lossy().as_bytes());
        let db = dir.join(format!("{:x}.sqlite3", hasher.finalize()));
        if !db.exists() {
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            if options.open(&db).is_err() && !db.exists() {
                return None;
            }
        }
        let meta = fs::symlink_metadata(&db).ok()?;
        if super::is_link_or_reparse(&meta) || !meta.is_file() {
            return None;
        }
        let conn = Connection::open_with_flags(
            &db,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .ok()?;
        conn.busy_timeout(Duration::from_millis(20)).ok()?;
        conn.execute_batch("PRAGMA max_page_count=16384; CREATE TABLE IF NOT EXISTS extracted_v1 (version TEXT NOT NULL, format TEXT NOT NULL, payload TEXT NOT NULL, checksum TEXT NOT NULL, PRIMARY KEY(version,format));").ok()?;
        Some(Self(conn))
    }
    pub fn get(&self, version: &str, format: &str) -> Option<Vec<String>> {
        let (payload, checksum): (String, String) = self
            .0
            .query_row(
                "SELECT payload, checksum FROM extracted_v1 WHERE version=?1 AND format=?2 AND length(CAST(payload AS BLOB)) <= 4194304",
                params![version, format],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .ok()??;
        if payload.len() > PAYLOAD_MAX || super::version(payload.as_bytes()) != checksum {
            return None;
        }
        serde_json::from_str(&payload).ok()
    }
    pub fn put(&self, version: &str, format: &str, pages: &[String]) {
        let Ok(payload) = serde_json::to_string(pages) else {
            return;
        };
        if payload.len() > PAYLOAD_MAX {
            return;
        }
        let checksum = super::version(payload.as_bytes());
        let _ = self.0.execute("INSERT OR REPLACE INTO extracted_v1 (version,format,payload,checksum) VALUES (?1,?2,?3,?4)",params![version,format,payload,checksum]);
    }
}
