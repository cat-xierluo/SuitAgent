use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::{
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
use suitagent_reader::execute;
static FIXTURE_SEQUENCE: AtomicU64 = AtomicU64::new(0);
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../.local/reader-tests")
            .join(format!(
                "{}-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                FIXTURE_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
        fs::create_dir_all(root.join("case/证据")).unwrap();
        fs::write(
            root.join("case/证据/合同.txt"),
            "第一行\n两字中文合同，金额为一百元。\n最后一行",
        )
        .unwrap();
        fs::write(root.join("case/说明.md"), "# 测试\n这是虚构材料").unwrap();
        Self(root)
    }
    fn matter(&self) -> Value {
        json!({"id":"synthetic","path":self.0.join("case")})
    }
    fn call(&self, op: &str, mut p: Value) -> Result<Value, String> {
        p["id"] = json!("synthetic");
        execute(&self.0, &self.matter(), op, &p)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn list_read_search_and_version_changes() {
    let f = Fixture::new();
    let top = f.call("file.list", json!({"path":""})).unwrap();
    assert_eq!(top["total"], 2);
    assert_eq!(top["entries"][0]["name"], "证据");
    let listing = f
        .call("file.list", json!({"path":"证据","limit":1}))
        .unwrap();
    assert_eq!(listing["entries"][0]["path"], "证据/合同.txt");
    let read = f
        .call("file.read", json!({"path":"证据/合同.txt"}))
        .unwrap();
    assert_eq!(read["kind"], "text");
    assert!(read["text"].as_str().unwrap().contains("两字"));
    let found = f.call("file.search", json!({"query":"两字"})).unwrap();
    assert_eq!(found["total"], 1);
    assert_eq!(found["hits"][0]["path"], "证据/合同.txt");
    assert_eq!(found["hits"][0]["version"], read["version"]);
    let name = f.call("file.search", json!({"query":"证据"})).unwrap();
    assert_eq!(name["hits"][0]["matchType"], "name");
    fs::write(f.0.join("case/证据/合同.txt"), "新版本").unwrap();
    let changed = f
        .call("file.read", json!({"path":"证据/合同.txt"}))
        .unwrap();
    assert_ne!(read["version"], changed["version"]);
    assert!(f.call("file.search", json!({"query":"  "})).is_err());
}
#[test]
fn traversal_and_symlinks_are_rejected() {
    let f = Fixture::new();
    fs::write(f.0.join("secret.txt"), "外部").unwrap();
    for path in [
        "../secret.txt",
        "/etc/passwd",
        "证据/../../secret.txt",
        "证据\\合同.txt",
    ] {
        assert!(f.call("file.read", json!({"path":path})).is_err(), "{path}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(f.0.join("secret.txt"), f.0.join("case/链接.txt")).unwrap();
        std::os::unix::fs::symlink(f.0.join("case/证据"), f.0.join("case/目录链接")).unwrap();
        assert!(f.call("file.read", json!({"path":"链接.txt"})).is_err());
        assert!(f
            .call("file.read", json!({"path":"目录链接/合同.txt"}))
            .is_err());
        let top = f.call("file.list", json!({"path":""})).unwrap();
        assert_eq!(top["skipped"], 2);
    }
}
#[test]
fn oversized_filename_is_discoverable_but_not_previewed() {
    let f = Fixture::new();
    let path = f.0.join("case/超大.txt");
    let file = fs::File::create(&path).unwrap();
    file.set_len(25 * 1024 * 1024).unwrap();
    let result = f.call("file.search", json!({"query":"超大"})).unwrap();
    assert_eq!(result["hits"][0]["path"], "超大.txt");
    assert!(result["hits"][0]["version"].is_null());
    assert!(f
        .call("file.read", json!({"path":"超大.txt"}))
        .unwrap_err()
        .contains("过"));
}
#[test]
fn pdf_text_search_returns_original_page() {
    let f = Fixture::new();
    // Minimal two-page PDF assembled from virtual objects with a correct xref table.
    let objects=["<< /Type /Catalog /Pages 2 0 R >>".to_string(),"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".to_string(),"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>".to_string(),"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>".to_string(),"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),"<< /Length 36 >>\nstream\nBT /F1 12 Tf 30 200 Td (First) Tj ET\nendstream".to_string(),"<< /Length 37 >>\nstream\nBT /F1 12 Tf 30 200 Td (Second) Tj ET\nendstream".to_string()];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![0];
    for (i, obj) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, obj).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
    );
    for offset in offsets.iter().skip(1) {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    fs::write(f.0.join("case/双页.pdf"), pdf).unwrap();
    let result = f.call("file.search", json!({"query":"Second"})).unwrap();
    assert_eq!(result["hits"][0]["page"], 2);
    assert_eq!(result["hits"][0]["path"], "双页.pdf");
}

#[test]
fn rejects_mismatched_matter_and_broken_pdf() {
    let f = Fixture::new();
    assert!(execute(&f.0, &f.matter(), "file.list", &json!({"id":"other"})).is_err());
    fs::write(f.0.join("case/损坏.pdf"), b"%PDF-1.4 broken").unwrap();
    let result = f.call("file.search", json!({"query":"不存在"})).unwrap();
    assert_eq!(result["total"], 0);
    assert!(result["skipped"].as_u64().unwrap() >= 1);
}

#[test]
fn cache_tracks_current_directory_and_content_and_is_disposable() {
    let f = Fixture::new();
    let first = f.call("file.search", json!({"query":"两字"})).unwrap();
    let old_version = first["hits"][0]["version"].clone();
    let cache_dir = f.0.join(".suitagent-reader");
    let db = fs::read_dir(&cache_dir)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let conn = rusqlite::Connection::open(&db).unwrap();
    let rows: i64 = conn
        .query_row("SELECT count(*) FROM extracted_v1", [], |r| r.get(0))
        .unwrap();
    assert!(rows > 0);
    conn.execute("UPDATE extracted_v1 SET payload = '[\"伪造缓存\"]'", [])
        .unwrap();
    drop(conn);
    assert_eq!(
        f.call("file.search", json!({"query":"伪造缓存"})).unwrap()["total"],
        0
    );
    assert_eq!(
        f.call("file.search", json!({"query":"两字"})).unwrap()["total"],
        1
    );
    fs::rename(
        f.0.join("case/证据/合同.txt"),
        f.0.join("case/证据/迁移.txt"),
    )
    .unwrap();
    let moved = f.call("file.search", json!({"query":"两字"})).unwrap();
    assert_eq!(moved["hits"][0]["path"], "证据/迁移.txt");
    assert_eq!(moved["hits"][0]["version"], old_version);
    fs::write(f.0.join("case/证据/迁移.txt"), "完全替换的正文").unwrap();
    assert_eq!(
        f.call("file.search", json!({"query":"两字"})).unwrap()["total"],
        0
    );
    let replaced = f.call("file.search", json!({"query":"完全替换"})).unwrap();
    assert_ne!(replaced["hits"][0]["version"], old_version);
    fs::remove_file(f.0.join("case/证据/迁移.txt")).unwrap();
    assert_eq!(
        f.call("file.search", json!({"query":"完全替换"})).unwrap()["total"],
        0
    );
    // Simulate a broken cache: search still reads the source and succeeds.
    fs::write(&db, b"not a sqlite database").unwrap();
    assert_eq!(
        f.call("file.search", json!({"query":"虚构材料"})).unwrap()["total"],
        1
    );
    fs::remove_file(&db).unwrap();
    assert_eq!(
        f.call("file.search", json!({"query":"虚构材料"})).unwrap()["total"],
        1
    );
    assert!(db.exists());
}
#[test]
fn cache_is_separate_for_two_matters_with_same_id() {
    let f = Fixture::new();
    f.call("file.search", json!({"query":"两字"})).unwrap();
    let other = f.0.join("other");
    fs::create_dir_all(&other).unwrap();
    fs::write(other.join("other.txt"), "第二案件").unwrap();
    let matter = json!({"id":"synthetic","path":other});
    let result = execute(
        &f.0,
        &matter,
        "file.search",
        &json!({"id":"synthetic","query":"两字"}),
    )
    .unwrap();
    assert_eq!(result["total"], 0);
    assert_eq!(
        fs::read_dir(f.0.join(".suitagent-reader")).unwrap().count(),
        2
    );
}
#[test]
fn hidden_ledger_and_media_symlinks_are_not_exposed() {
    let f = Fixture::new();
    fs::create_dir(f.0.join("case/.suitagent")).unwrap();
    fs::write(f.0.join("case/.suitagent/秘密.txt"), "敏感测试词").unwrap();
    fs::write(f.0.join("case/案卷台账.json"), "敏感测试词").unwrap();
    fs::write(f.0.join("case/.隐藏.txt"), "敏感测试词").unwrap();
    let list = f.call("file.list", json!({})).unwrap();
    assert_eq!(list["total"], 2);
    assert_eq!(
        f.call("file.search", json!({"query":"敏感测试词"}))
            .unwrap()["total"],
        0
    );
    for p in [".suitagent/秘密.txt", "案卷台账.json", ".隐藏.txt"] {
        assert!(f.call("file.read", json!({"path":p})).is_err());
    }
    #[cfg(unix)]
    {
        fs::write(f.0.join("external.png"), b"outside").unwrap();
        fs::write(f.0.join("external.pdf"), b"outside").unwrap();
        std::os::unix::fs::symlink(f.0.join("external.png"), f.0.join("case/图片.png")).unwrap();
        std::os::unix::fs::symlink(f.0.join("external.pdf"), f.0.join("case/材料.pdf")).unwrap();
        for p in ["图片.png", "材料.pdf"] {
            assert!(f.call("file.read", json!({"path":p})).is_err());
        }
        assert_eq!(
            f.call("file.search", json!({"query":"材料.pdf"})).unwrap()["total"],
            0
        );
    }
}
fn docx(xml: &[u8]) -> Vec<u8> {
    use std::io::{Cursor, Write};
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(
        "word/document.xml",
        zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated),
    )
    .unwrap();
    zip.write_all(xml).unwrap();
    zip.finish().unwrap().into_inner()
}
#[test]
fn docx_search_handles_runs_entities_and_limits() {
    let f = Fixture::new();
    let xml = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>合同</w:t></w:r><w:r><w:t>金额 &amp; 三百</w:t></w:r></w:p></w:body></w:document>"#;
    fs::write(f.0.join("case/合同.docx"), docx(xml.as_bytes())).unwrap();
    let found = f
        .call("file.search", json!({"query":"同金额 & 三"}))
        .unwrap();
    assert_eq!(found["total"], 1);
    assert_eq!(found["hits"][0]["path"], "合同.docx");
    assert!(found["hits"][0]["page"].is_null());
    let huge = vec![b'x'; 8 * 1024 * 1024 + 1];
    fs::write(f.0.join("case/大文档.docx"), docx(&huge)).unwrap();
    let result = f
        .call("file.search", json!({"query":"未出现的词"}))
        .unwrap();
    assert!(result["skipped"].as_u64().unwrap() >= 1);
}

#[test]
fn cache_failure_and_same_size_replacement_recheck_content() {
    let f = Fixture::new();
    fs::write(f.0.join(".suitagent-reader"), "not a directory").unwrap();
    let old = f.call("file.search", json!({"query":"两字"})).unwrap();
    assert_eq!(old["total"], 1);
    let path = f.0.join("case/证据/合同.txt");
    let length = fs::metadata(&path).unwrap().len() as usize;
    fs::write(&path, vec![b'x'; length]).unwrap();
    assert_eq!(
        f.call("file.search", json!({"query":"两字"})).unwrap()["total"],
        0
    );
    let new = f.call("file.search", json!({"query":"xxxx"})).unwrap();
    assert_eq!(new["total"], 1);
    assert_ne!(new["hits"][0]["version"], old["hits"][0]["version"]);
}
#[cfg(unix)]
#[test]
fn concurrent_symlink_swap_cannot_read_outside_media() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    let case = f.0.join("case");
    let outside = f.0.join("external.png");
    fs::write(&outside, b"secret-outside").unwrap();
    let target = case.join("race.png");
    fs::write(&target, b"safe-content").unwrap();
    let thread_case = case.clone();
    let worker = std::thread::spawn(move || {
        for _ in 0..500 {
            let next = thread_case.join(".next-link");
            let _ = fs::remove_file(&next);
            symlink(&outside, &next).unwrap();
            fs::rename(&next, thread_case.join("race.png")).unwrap();
            let next = thread_case.join(".next-file");
            fs::write(&next, b"safe-content").unwrap();
            fs::rename(&next, thread_case.join("race.png")).unwrap();
        }
    });
    use base64::{engine::general_purpose::STANDARD, Engine};
    for _ in 0..1000 {
        if let Ok(read) = f.call("file.read", json!({"path":"race.png"})) {
            assert_eq!(
                STANDARD.decode(read["base64"].as_str().unwrap()).unwrap(),
                b"safe-content"
            );
        }
    }
    worker.join().unwrap();
}
