/// Fixed, fictional DOCX for the same draft referenced by the review exercise.
/// Build it from readable source so neither a binary fixture nor a JavaScript
/// runtime is needed when a CLI user first opens the demo.
pub(super) fn sample_docx() -> Result<Vec<u8>, String> {
    working_doc(&[
        "青禾设备采购争议",
        "答复稿　·　第二版　·　虚构演示",
        "一、双方约定分批交付设备。",
        "二、对方已在送货回单上签字。",
        "三、据此，买方已签收全部设备并完成技术验收。",
        "内部待核　回单第 2 页记载的签收范围能否支持最后一句？",
    ])
}

// A simple, editable DOCX. Assistant text is always data, never XML or a relationship.
pub(super) fn working_doc(lines: &[&str]) -> Result<Vec<u8>, String> {
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut body = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#,
    );
    for (i, raw) in lines.iter().enumerate() {
        let line = raw
            .chars()
            .filter(|&ch| (ch >= ' ' || ch == '\t') && ch != '\u{fffe}' && ch != '\u{ffff}')
            .collect::<String>()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let spacing = if line.trim() != line {
            r#" xml:space="preserve""#
        } else {
            ""
        };
        let caption = i == 1 || i + 1 == lines.len();
        let align = if i < 2 { "center" } else { "left" };
        let size = if i == 0 {
            36
        } else if caption {
            22
        } else {
            28
        };
        let color = if caption { "51716B" } else { "172C35" };
        let bold = if i == 0 { "<w:b/>" } else { "" };
        body.push_str(&format!(r#"<w:p><w:pPr><w:spacing w:after="220" w:line="420" w:lineRule="auto"/><w:jc w:val="{align}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="SimSun"/>{bold}<w:color w:val="{color}"/><w:sz w:val="{size}"/></w:rPr><w:t{spacing}>{line}</w:t></w:r></w:p>"#));
    }
    body.push_str(r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>"#);
    for (name, text) in [
        (
            "[Content_Types].xml",
            r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
        ),
        (
            "_rels/.rels",
            r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#,
        ),
        ("word/document.xml", body.as_str()),
    ] {
        zip.start_file(name, options).map_err(super::error)?;
        zip.write_all(text.as_bytes()).map_err(super::error)?;
    }
    Ok(zip.finish().map_err(super::error)?.into_inner())
}
