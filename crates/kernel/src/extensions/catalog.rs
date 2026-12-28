//! Signed data, never executable entry points. Only a standalone UTF-8 SKILL.md
//! can be installed. The other types are descriptive contracts for later hosts.
use super::*;
use minisign_verify::{PublicKey, Signature};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub(super) const BASE: &str = include_str!("demo-catalog-01.json");
pub(super) const LATEST: &str = include_str!("demo-catalog-02.json");
pub(super) const LIMIT: usize = 1024 * 1024;
const KEY: &str = include_str!("demo-only.pub");
const SOURCE: &str = "SuitAgent Demo";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Feed {
    format: u32,
    pub source: String,
    pub serial: i64,
    pub expires: i64,
    commit: String,
    pub min_client: String,
    #[serde(skip)]
    pub fingerprint: String,
    registry: Registry,
    pub packages: Vec<Package>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Registry {
    schema_version: u32,
    entries: Vec<Value>,
    examples: Vec<Value>,
}

#[derive(Deserialize, serde::Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Package {
    pub id: String,
    pub version: String,
    pub content: String,
    pub sha256: String,
    pub changes: String,
    pub permissions: Vec<String>,
    pub commit: String,
}

fn oid(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn slug(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 63
        && key.as_bytes()[0].is_ascii_lowercase()
        && key
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        && !key.ends_with('-')
        && !key.contains("--")
}

pub(super) fn version(v: &str) -> Result<Version, String> {
    Version::parse(v)
        .ok()
        .filter(|n| n.pre.is_empty() && n.build.is_empty())
        .ok_or("无效扩展版本".into())
}

pub(super) fn digest(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn permissions(e: &Value) -> Result<HashSet<&str>, String> {
    let mut result = HashSet::new();
    for name in e["permissions"].as_array().ok_or("权限格式错误")? {
        let key = name.as_str().ok_or("无效的权限名")?;
        if !matches!(
            key,
            "workspace-read" | "workspace-write" | "network" | "credentials" | "external-write"
        ) || !result.insert(key)
        {
            return Err("未知或重复权限".into());
        }
    }
    Ok(result)
}

impl Feed {
    #[cfg(test)]
    pub fn commit_id(&self) -> &str {
        &self.commit
    }
    pub fn parse(data: &str) -> Result<Self, String> {
        if data.len() > LIMIT {
            return Err("目录超过 1 MiB".into());
        }
        let envelope: Envelope = serde_json::from_str(data).map_err(|_| "请选择签名演示目录")?;
        let sig = Signature::decode(&envelope.signature).map_err(|_| "目录签名无效")?;
        PublicKey::decode(KEY)
            .and_then(|key| key.verify(envelope.payload.as_bytes(), &sig, false))
            .map_err(|_| "目录签名校验未通过")?;
        let mut feed: Self =
            serde_json::from_str(&envelope.payload).map_err(|_| "无法解析演示目录")?;
        feed.fingerprint = digest(&envelope.payload);
        feed.check()?;
        Ok(feed)
    }
    pub fn entries(&self) -> impl Iterator<Item = &Value> {
        self.registry
            .entries
            .iter()
            .chain(self.registry.examples.iter())
    }
    pub fn entry(&self, id: &str) -> Option<&Value> {
        self.entries().find(|e| e["id"] == id)
    }
    pub fn package(&self, id: &str, v: &str) -> Result<&Package, String> {
        self.packages
            .iter()
            .find(|p| p.id == id && p.version == v)
            .ok_or("没有此版本的文档包".into())
    }
    pub fn expired(&self) -> bool {
        self.expires <= now()
    }

    pub fn blocked(&self, e: &Value, demo: bool) -> Option<&'static str> {
        match e["kind"].as_str() {
            Some("connector") => return Some("连接器仅提供接口预览"),
            Some("plugin") => return Some("套件仅提供成员预览"),
            Some("skill") => (),
            _ => return Some("未知类型"),
        }
        let id = e["id"].as_str()?;
        if id.starts_with("demo-") && !demo {
            return Some("仅在演示工作区提供");
        }
        if self.expired() {
            return Some("目录已过期，请更新");
        }
        if version(&self.min_client).ok() > version(crate::VERSION).ok() {
            return Some("需要更高版本的客户端");
        }
        if e["permissions"] != json!([]) {
            return Some("暂不支持申请额外权限的技能");
        }
        if self.package(id, e["version"].as_str()?).is_err() {
            return Some("暂无可安装的纯文档版本");
        }
        None
    }

    pub(super) fn check(&self) -> Result<(), String> {
        if self.format != 1
            || self.source != SOURCE
            || self.registry.schema_version != 1
            || !self.registry.entries.is_empty()
            || self.serial < 1
            || !oid(&self.commit)
        {
            return Err("目录来源或格式不受支持".into());
        }
        version(&self.min_client)?;
        let mut seen = HashSet::new();
        for (is_demo, entries) in [
            (true, &self.registry.examples),
            (false, &self.registry.entries),
        ] {
            for e in entries {
                let id = field(e, "id")?;
                let kind = field(e, "kind")?;
                version(field(e, "version")?)?;
                let declared = permissions(e)?;
                if !matches!(
                    (id, kind),
                    ("demo-intake-check", "skill")
                        | ("demo-inbox", "connector")
                        | ("demo-intake-kit", "plugin")
                ) || field(e, "license")? != "Personal Use License 1.1"
                    || !slug(id)
                    || is_demo != id.starts_with("demo-")
                    || !seen.insert(id)
                    || !matches!(kind, "skill" | "connector" | "plugin")
                    || e["directory"] != format!("{kind}s/{id}")
                {
                    return Err("扩展标识、目录或权限不一致".into());
                }
                for k in ["name", "summary", "maintainer", "license"] {
                    let s = field(e, k)?;
                    if s.chars().any(char::is_control) || s.chars().count() > 200 {
                        return Err("无效的扩展说明".into());
                    }
                }
                let extra: &[&str] = match kind {
                    "connector" => {
                        if e["transport"] != "stdio"
                            || !e["tools"]
                                .as_array()
                                .is_some_and(|a| !a.is_empty() && a.iter().all(Value::is_string))
                        {
                            return Err("连接器预留接口不完整".into());
                        }
                        if !slug(field(e, "service")?)
                            || field(e, "protocolVersion")? != "2025-11-25"
                        {
                            return Err("不支持的服务名或协议版本".into());
                        }
                        &["transport", "service", "protocolVersion", "tools"]
                    }
                    "plugin" => {
                        let members = e["members"]
                            .as_object()
                            .filter(|m| !m.is_empty())
                            .ok_or("套件缺少固定版本成员")?;
                        let mut required = HashSet::new();
                        for (key, v) in members {
                            let member = self.entry(key).ok_or("套件引用未知成员")?;
                            required.extend(permissions(member)?);
                            if member["kind"] == "plugin"
                                || member["version"] != *v
                                || is_demo != key.starts_with("demo-")
                            {
                                return Err("套件成员类型或固定版本不匹配".into());
                            }
                        }
                        if required != declared {
                            return Err("套件权限与成员不匹配".into());
                        }
                        &["members"]
                    }
                    _ => &[],
                };
                let common = [
                    "id",
                    "kind",
                    "version",
                    "name",
                    "summary",
                    "maintainer",
                    "license",
                    "permissions",
                    "directory",
                ];
                if e.as_object()
                    .ok_or("条目格式错误")?
                    .keys()
                    .any(|key| !common.contains(&key.as_str()) && !extra.contains(&key.as_str()))
                {
                    return Err("目录包含未支持字段".into());
                }
            }
        }
        let mut versions = HashSet::new();
        for p in &self.packages {
            let e = self.entry(&p.id).ok_or("文档包未登记")?;
            let content = &p.content;
            let header = content
                .strip_prefix("---\n")
                .and_then(|s| s.split_once("\n---\n"));
            let valid = header.is_some_and(|(h, b)| {
                let names = h
                    .lines()
                    .filter_map(|l| l.strip_prefix("name:"))
                    .map(str::trim)
                    .collect::<Vec<_>>();
                let mut descriptions = h
                    .lines()
                    .filter_map(|l| l.strip_prefix("description:"))
                    .map(str::trim);
                let valid_description = descriptions
                    .next()
                    .is_some_and(|d| !matches!(d, "" | "''" | "\"\"" | "|" | ">" | "null" | "~"));
                names == [p.id.as_str()]
                    && valid_description
                    && descriptions.next().is_none()
                    && !b.trim().is_empty()
            });
            if e["kind"] != "skill"
                || !versions.insert((&p.id, &p.version))
                || version(&p.version)? > version(field(e, "version")?)?
                || !oid(&p.commit)
                || p.commit != digest(content)
                || (e["version"] == p.version && self.commit != p.commit)
                || !p.permissions.is_empty()
                || !valid
                || content.len() > 64 * 1024
                || content.chars().any(|c| c.is_control() && c != '\n')
                || p.sha256 != digest(content)
            {
                return Err("技能文档、权限、版本或摘要不匹配".into());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_executable_fields_and_invalid_compositions() {
        for (id, key, value) in [
            ("demo-inbox", "command", json!("ignored")),
            ("demo-inbox", "tools", json!([{"tool":"untrusted"}])),
            (
                "demo-intake-kit",
                "members",
                json!({"demo-intake-check":"latest"}),
            ),
            (
                "demo-intake-kit",
                "members",
                json!({"demo-intake-kit":"0.1.1"}),
            ),
            ("demo-intake-kit", "permissions", json!(["network"])),
            ("demo-intake-check", "directory", json!("../other")),
        ] {
            let mut feed = Feed::parse(LATEST).unwrap();
            let entry = feed
                .registry
                .examples
                .iter_mut()
                .find(|e| e["id"] == id)
                .unwrap();
            entry[key] = value;
            assert!(feed.check().is_err());
        }
    }
}
