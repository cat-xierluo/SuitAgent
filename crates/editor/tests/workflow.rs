use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Cursor, Write},
};
use suitagent_editor::execute;
use zip::{write::SimpleFileOptions, ZipWriter};

fn fixture_dir() -> tempfile::TempDir {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-data");
    fs::create_dir_all(&root).unwrap();
    tempfile::tempdir_in(root).unwrap()
}
fn doc(text: &str) -> String {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("[Content_Types].xml", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(b"<Types/>").unwrap();
    zip.start_file("word/document.xml", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(format!("<document>{text}</document>").as_bytes())
        .unwrap();
    STANDARD.encode(zip.finish().unwrap().into_inner())
}
fn call(root: &std::path::Path, matter: &Value, op: &str, p: Value) -> Result<Value, String> {
    execute(root, matter, op, &p)
}
#[test]
fn create_save_original_conflict_copy_and_final() {
    let temp = fixture_dir();
    let root = temp.path();
    let matter = json!({"id":"case-a", "path":root, "writable":true});
    let first = doc("起稿");
    let second = doc("编辑");
    let external = doc("外部修改");
    call(
        root,
        &matter,
        "doc.create",
        json!({"id":"case-a","path":"文书.docx","base64":first}),
    )
    .unwrap();
    let source = call(
        root,
        &matter,
        "doc.read",
        json!({"id":"case-a","path":"文书.docx"}),
    )
    .unwrap();
    let original = fs::read(root.join("文书.docx")).unwrap();
    let saved = call(root,&matter,"doc.save",json!({"id":"case-a","path":"文书.docx","expectedSha256":source["sha256"],"expectedFileId":source["fileId"],"base64":second})).unwrap();
    assert_eq!(saved["path"], "文书.docx");
    assert_eq!(saved["kind"], "saved");
    assert_eq!(
        fs::read(root.join(saved["historyPath"].as_str().unwrap())).unwrap(),
        original
    );
    assert_eq!(
        fs::read(root.join(saved["recoveryPath"].as_str().unwrap())).unwrap(),
        original
    );
    let reopened = call(
        root,
        &matter,
        "doc.read",
        json!({"id":"case-a","path":"文书.docx"}),
    )
    .unwrap();
    assert_eq!(reopened["base64"], second);
    assert!(call(root,&matter,"doc.save",json!({"id":"case-a","path":"文书.docx","expectedSha256":reopened["sha256"],"base64":second})).unwrap_err().contains("CONFLICT"));
    fs::write(root.join("文书.docx"), STANDARD.decode(&external).unwrap()).unwrap();
    assert!(call(root,&matter,"doc.save",json!({"id":"case-a","path":"文书.docx","expectedSha256":saved["sha256"],"expectedFileId":saved["fileId"],"base64":second})).unwrap_err().contains("CONFLICT"));
    let copy = call(root,&matter,"doc.save",json!({"id":"case-a","path":"文书.docx","expectedSha256":saved["sha256"],"expectedFileId":saved["fileId"],"base64":second,"saveCopy":true})).unwrap();
    assert_eq!(copy["externalChanged"], true);
    assert_eq!(
        fs::read(root.join("文书.docx")).unwrap(),
        STANDARD.decode(&external).unwrap()
    );
    let final_version = call(root,&matter,"doc.save",json!({"id":"case-a","path":copy["path"],"expectedSha256":copy["sha256"],"expectedFileId":copy["fileId"],"base64":second,"final":true})).unwrap();
    assert_eq!(final_version["kind"], "final");
    assert_eq!(
        fs::read(root.join(final_version["path"].as_str().unwrap())).unwrap(),
        STANDARD.decode(&second).unwrap()
    );
    let versions = call(
        root,
        &matter,
        "doc.versions",
        json!({"id":"case-a","path":"文书.docx"}),
    )
    .unwrap();
    assert!(versions["versions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["final"] == true));
    let history_path = saved["historyPath"].as_str().unwrap();
    let historical = call(
        root,
        &matter,
        "doc.read",
        json!({"id":"case-a","path":history_path}),
    )
    .unwrap();
    assert!(call(root,&matter,"doc.save",json!({"id":"case-a","path":history_path,"expectedSha256":historical["sha256"],"expectedFileId":historical["fileId"],"base64":second})).unwrap_err().contains("PROTECTED"));
}
#[test]
fn denies_wrong_identity_readonly_invalid_and_escape() {
    let temp = fixture_dir();
    let root = temp.path();
    let readonly = json!({"id":"a", "path":root, "writable":false});
    assert!(call(
        root,
        &readonly,
        "doc.create",
        json!({"id":"a","path":"a.docx","base64":doc("x")})
    )
    .is_err());
    let write = json!({"id":"a", "path":root, "writable":true});
    for path in ["../逃逸.docx", "/tmp/逃逸.docx", "a\\b.docx", "a.txt"] {
        assert!(
            call(
                root,
                &write,
                "doc.create",
                json!({"id":"a","path":path,"base64":doc("x")})
            )
            .is_err(),
            "{path}"
        );
    }
    assert!(call(
        root,
        &write,
        "doc.create",
        json!({"id":"other","path":"a.docx","base64":doc("x")})
    )
    .is_err());
    assert!(call(
        root,
        &write,
        "doc.create",
        json!({"id":"a","path":"a.docx","base64":STANDARD.encode("not zip")})
    )
    .is_err());
    #[cfg(unix)]
    {
        let external = fixture_dir();
        fs::write(
            external.path().join("outside.docx"),
            STANDARD.decode(doc("外部")).unwrap(),
        )
        .unwrap();
        fs::hard_link(external.path().join("outside.docx"), root.join("hard.docx")).unwrap();
        assert!(call(
            root,
            &write,
            "doc.read",
            json!({"id":"a","path":"hard.docx"})
        )
        .unwrap_err()
        .contains("硬链接"));
        std::os::unix::fs::symlink("/tmp", root.join("外部")).unwrap();
        assert!(call(
            root,
            &write,
            "doc.create",
            json!({"id":"a","path":"外部/a.docx","base64":doc("x")})
        )
        .is_err());
    }
}

#[test]
fn deleted_source_can_be_preserved_as_copy() {
    let temp = fixture_dir();
    let root = temp.path();
    let matter = json!({"id":"a", "path":root, "writable":true});
    let _original = call(
        root,
        &matter,
        "doc.create",
        json!({"id":"a","path":"a.docx","base64":doc("初稿")}),
    )
    .unwrap();
    let original = call(root, &matter, "doc.read", json!({"id":"a","path":"a.docx"})).unwrap();
    fs::remove_file(root.join("a.docx")).unwrap();
    assert!(call(root,&matter,"doc.save",json!({"id":"a","path":"a.docx","expectedSha256":original["sha256"],"expectedFileId":original["fileId"],"base64":doc("本机修改")})).is_err());
    let saved = call(root,&matter,"doc.save",json!({"id":"a","path":"a.docx","expectedSha256":original["sha256"],"expectedFileId":original["fileId"],"base64":doc("本机修改"),"saveCopy":true})).unwrap();
    assert_eq!(saved["externalChanged"], true);
    assert!(root.join(saved["path"].as_str().unwrap()).is_file());
}

#[cfg(unix)]
#[test]
fn concurrent_symlink_swap_never_creates_outside_case() {
    use std::{os::unix::fs::symlink, thread};
    let case = fixture_dir();
    let outside = fixture_dir();
    let root = case.path().to_path_buf();
    let external = outside.path().to_path_buf();
    fs::create_dir(root.join("docs")).unwrap();
    let worker_root = root.clone();
    let worker_external = external.clone();
    let swapper = thread::spawn(move || {
        for _ in 0..200 {
            fs::rename(worker_root.join("docs"), worker_root.join("holding")).unwrap();
            symlink(&worker_external, worker_root.join("docs")).unwrap();
            thread::yield_now();
            fs::remove_file(worker_root.join("docs")).unwrap();
            fs::rename(worker_root.join("holding"), worker_root.join("docs")).unwrap();
        }
    });
    let matter = json!({"id":"a","path":root,"writable":true});
    let payload = doc("竞争测试");
    for i in 0..400 {
        let _ = call(
            &root,
            &matter,
            "doc.create",
            json!({"id":"a","path":format!("docs/{i}.docx"),"base64":payload}),
        );
    }
    swapper.join().unwrap();
    assert_eq!(fs::read_dir(external).unwrap().count(), 0);
}

#[test]
fn protected_word_content_never_overwrites() {
    fn package(xml: &str, extra: Option<(&str, &[u8])>) -> String {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, value) in [
            ("[Content_Types].xml", b"<Types/>".as_slice()),
            ("word/document.xml", xml.as_bytes()),
        ] {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(value).unwrap();
        }
        if let Some((name, data)) = extra {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        STANDARD.encode(zip.finish().unwrap().into_inner())
    }
    for (xml, extra) in [
        (
            "<w:document><w:t>改后</w:t></w:document>",
            Some((
                "word/footnotes.xml",
                b"<w:footnotes><w:footnote><w:t>keep</w:t></w:footnote></w:footnotes>".as_slice(),
            )),
        ),
        (
            "<w:document><w:t>改后</w:t></w:document>",
            Some((
                "word/endnotes.xml",
                b"<w:endnotes><w:endnote><w:t>keep</w:t></w:endnote></w:endnotes>".as_slice(),
            )),
        ),
        (
            "<w:document><w:t>改后</w:t></w:document>",
            Some((
                "word/_rels/footnotes.xml.rels",
                b"<Relationships><Relationship Id='r1'/></Relationships>".as_slice(),
            )),
        ),
        (
            "<w:document><w:ins><w:t>修订</w:t></w:ins></w:document>",
            None,
        ),
        ("<w:document><w:commentRangeStart/></w:document>", None),
        (
            "<w:document><w:t>宏</w:t></w:document>",
            Some(("word/vbaProject.bin", b"macro".as_slice())),
        ),
        (
            "<w:document><w:t>附件</w:t></w:document>",
            Some(("word/embeddings/object.bin", b"attachment".as_slice())),
        ),
        (
            "<w:document><w:t>批注</w:t></w:document>",
            Some((
                "word/comments.xml",
                b"<w:comments><w:comment/></w:comments>".as_slice(),
            )),
        ),
    ] {
        let tmp = fixture_dir();
        let root = tmp.path();
        let matter = json!({"id":"a","path":root,"writable":true});
        let source = package(xml, extra);
        let original = STANDARD.decode(&source).unwrap();
        call(
            root,
            &matter,
            "doc.create",
            json!({"id":"a","path":"a.docx","base64":source}),
        )
        .unwrap();
        let info = call(root, &matter, "doc.read", json!({"id":"a","path":"a.docx"})).unwrap();
        let edited = doc("改后");
        let err=call(root,&matter,"doc.save",json!({"id":"a","path":"a.docx","expectedSha256":info["sha256"],"expectedFileId":info["fileId"],"base64":edited})).unwrap_err();
        assert!(err.contains("UNSUPPORTED"), "{err}");
        assert_eq!(fs::read(root.join("a.docx")).unwrap(), original);
        let copy=call(root,&matter,"doc.save",json!({"id":"a","path":"a.docx","expectedSha256":info["sha256"],"expectedFileId":info["fileId"],"base64":edited,"saveCopy":true})).unwrap();
        assert_eq!(copy["kind"], "copy");
        assert_eq!(fs::read(root.join("a.docx")).unwrap(), original);
    }
}
