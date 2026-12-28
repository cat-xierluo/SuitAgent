use quick_xml::{events::Event, Reader};
use std::io::{Cursor, Read};
const MAX_XML: u64 = 8 * 1024 * 1024;

pub fn extract(bytes: &[u8]) -> Result<Vec<String>, ()> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| ())?;
    if zip.len() > 1024 {
        return Err(());
    }
    let mut document = zip.by_name("word/document.xml").map_err(|_| ())?;
    if document.size() > MAX_XML {
        return Err(());
    }
    let mut xml = Vec::new();
    document
        .by_ref()
        .take(MAX_XML + 1)
        .read_to_end(&mut xml)
        .map_err(|_| ())?;
    if xml.len() as u64 > MAX_XML {
        return Err(());
    }
    extract_xml(&xml)
}

fn extract_xml(xml: &[u8]) -> Result<Vec<String>, ()> {
    let mut reader = Reader::from_reader(xml);
    let mut result = String::new();
    let mut in_text = false;
    let mut excluded = 0usize;
    loop {
        match reader.read_event().map_err(|_| ())? {
            Event::Start(e) => {
                if excluded > 0 || matches!(e.local_name().as_ref(), b"del" | b"moveFrom") {
                    excluded += 1;
                    continue;
                }
                if e.name().as_ref() == b"w:t" {
                    in_text = true;
                }
            }
            Event::End(_) if excluded > 0 => {
                excluded -= 1;
            }
            Event::End(e) => {
                if e.name().as_ref() == b"w:t" {
                    in_text = false;
                } else if e.name().as_ref() == b"w:p" {
                    result.push('\n');
                }
            }
            Event::Empty(e) if excluded == 0 => {
                if matches!(e.name().as_ref(), b"w:tab" | b"w:br" | b"w:cr") {
                    result.push(' ');
                }
            }
            Event::Text(e) if in_text && excluded == 0 => {
                result.push_str(&e.xml_content().map_err(|_| ())?)
            }
            Event::CData(e) if in_text && excluded == 0 => {
                result.push_str(&e.decode().map_err(|_| ())?)
            }
            Event::GeneralRef(e) if in_text && excluded == 0 => {
                let reference = format!("&{};", e.decode().map_err(|_| ())?);
                result.push_str(&quick_xml::escape::unescape(&reference).map_err(|_| ())?);
            }
            Event::DocType(_) => return Err(()),
            Event::Eof => break,
            _ => {}
        }
        if result.len() > MAX_XML as usize {
            return Err(());
        }
    }
    if excluded > 0 || result.trim().is_empty() {
        return Err(());
    }
    Ok(vec![result])
}

#[cfg(test)]
mod tests {
    use super::extract_xml;
    #[test]
    fn moved_deleted_and_nested_old_text_never_enter_preview() {
        let xml = "<w:p><w:moveFrom><w:r><w:t>旧地址</w:t></w:r></w:moveFrom><w:del><w:t>删除内容</w:t><w:br/></w:del><w:moveTo><w:t>现地址</w:t></w:moveTo></w:p>";
        assert_eq!(extract_xml(xml.as_bytes()).unwrap(), vec!["现地址\n"]);
    }
}
