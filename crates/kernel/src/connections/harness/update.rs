//! Explicit release comparison, not an updater or an authority on an install.
use super::version;
use reqwest::blocking::Client;
use reqwest::redirect::Policy;
use semver::Version;
use serde::Deserialize;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

const CODEX_LATEST: &str = "https://releases.openai.com/codex/channels/latest";
const CLAUDE_LATEST: &str = "https://downloads.claude.ai/claude-code-releases/latest";
const MAX_RESPONSE: usize = 512 * 1024;
const TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Clone, Copy)]
enum Vendor {
    Codex,
    Claude,
}

impl Vendor {
    fn from_id(id: &str) -> Option<Self> {
        match id {
            "codex" => Some(Self::Codex),
            "claude" => Some(Self::Claude),
            _ => None,
        }
    }

    fn url(self) -> &'static str {
        match self {
            Self::Codex => CODEX_LATEST,
            Self::Claude => CLAUDE_LATEST,
        }
    }
}

// The production caller supplies only the above fixed HTTPS URL. In unit
// tests this transport is also exercised against an isolated loopback fixture.
// No redirects, proxy, credential, profile data or user-provided URL.
fn request(url: &str, timeout: Duration, https_only: bool) -> Option<Vec<u8>> {
    let client = Client::builder()
        .https_only(https_only)
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy()
        .connect_timeout(timeout.min(Duration::from_secs(3)))
        .timeout(timeout)
        .user_agent("SuitAgent release reference")
        .build()
        .ok()?;
    let response = client.get(url).send().ok()?;
    if response.status() != reqwest::StatusCode::OK
        || response
            .content_length()
            .is_some_and(|n| n > MAX_RESPONSE as u64)
    {
        return None;
    }
    let mut body = Vec::new();
    response
        .take((MAX_RESPONSE + 1) as u64)
        .read_to_end(&mut body)
        .ok()?;
    (body.len() <= MAX_RESPONSE).then_some(body)
}

#[derive(Deserialize)]
struct CodexRelease {
    tag_name: String,
}

fn parse_reference(vendor: Vendor, body: &[u8]) -> Option<Version> {
    let raw = match vendor {
        Vendor::Codex => serde_json::from_slice::<CodexRelease>(body)
            .ok()?
            .tag_name
            .strip_prefix("rust-v")?
            .to_owned(),
        Vendor::Claude => std::str::from_utf8(body).ok()?.trim().to_owned(),
    };
    if raw.len() > 128 {
        return None;
    }
    let version = Version::parse(&raw).ok()?;
    // latest is a release reference, not an alpha/beta or build label.
    (version.pre.is_empty() && version.build.is_empty()).then_some(version)
}

fn latest(vendor: Vendor) -> Option<Version> {
    let body = request(vendor.url(), TIMEOUT, true)?;
    parse_reference(vendor, &body)
}

// Layout *hints* only. We do not read package-manager state, adjacent files,
// user settings, launcher contents or infer authority from a symbolic link.
fn source_hint(id: &str, path: &Path, home: &Path, version: &str) -> Option<&'static str> {
    if id == "claude" && path == home.join(".local/share/claude/versions").join(version) {
        return Some("claudeNativeLayout");
    }
    if id == "codex" {
        for target in [
            "aarch64-apple-darwin",
            "x86_64-apple-darwin",
            "aarch64-unknown-linux-musl",
            "x86_64-unknown-linux-musl",
        ] {
            if path
                == home
                    .join(".codex/packages/standalone/releases")
                    .join(format!("{version}-{target}"))
                    .join("bin/codex")
            {
                return Some("codexStandaloneLayout");
            }
        }
    }
    None
}

pub(in crate::connections) struct Observation {
    pub state: &'static str,
    pub current: Option<String>,
    pub source_hint: Option<&'static str>,
    pub channel: Option<&'static str>,
    pub reference_source: Option<&'static str>,
    pub reference: Option<String>,
}

fn empty(state: &'static str) -> Observation {
    Observation {
        state,
        current: None,
        source_hint: None,
        channel: None,
        reference_source: None,
        reference: None,
    }
}

fn inspect_with(
    vendor: Vendor,
    check_latest: bool,
    mut observe: impl FnMut() -> version::Observation,
    fetch: impl FnOnce(Vendor) -> Option<Version>,
) -> Observation {
    let first = observe();
    if first.state != "read" {
        return empty(first.state);
    }
    let Some(current) = first.version else {
        return empty("unknown");
    };
    if !check_latest {
        return Observation {
            current: Some(current),
            ..empty("notRequested")
        };
    }
    let reference = fetch(vendor);
    // Re-read the approved program after the asynchronous request. This both
    // rechecks the exact pinned identity and detects changes in the observed
    // version (including ordinary changes to a wrapper's dependencies).
    let after = observe();
    if after.state != "read" {
        return empty(after.state);
    }
    if after.version.as_deref() != Some(current.as_str()) {
        return empty("changed");
    }
    let Some(reference) = reference else {
        return Observation {
            current: Some(current),
            channel: Some("latest"),
            reference_source: Some(vendor.url()),
            ..empty("unknown")
        };
    };
    let Ok(observed) = Version::parse(&current) else {
        return empty("unknown");
    };
    let state = match reference.cmp_precedence(&observed) {
        std::cmp::Ordering::Greater => "referenceHigher",
        std::cmp::Ordering::Equal => "referenceEqual",
        std::cmp::Ordering::Less => "referenceLower",
    };
    Observation {
        state,
        current: Some(current),
        source_hint: None,
        channel: Some("latest"),
        reference_source: Some(vendor.url()),
        reference: Some(reference.to_string()),
    }
}

pub(in crate::connections) fn inspect(
    id: &str,
    path: &str,
    fingerprint: &str,
    check_latest: bool,
) -> Observation {
    let Some(vendor) = Vendor::from_id(id) else {
        return empty("unavailable");
    };
    let mut observation = inspect_with(
        vendor,
        check_latest,
        || version::read(id, path, fingerprint),
        latest,
    );
    if let (Some(current), Some(home)) = (
        observation.current.as_deref(),
        dirs::home_dir().and_then(|p| std::fs::canonicalize(p).ok()),
    ) {
        observation.source_hint = source_hint(id, Path::new(path), &home, current);
    }
    observation
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::io::Write;
    use std::net::TcpListener;
    use std::path::PathBuf;
    use std::thread;
    use std::time::Instant;

    #[test]
    fn fixed_vendor_reference_formats_and_strict_versions() {
        assert_eq!(
            Vendor::Codex.url(),
            "https://releases.openai.com/codex/channels/latest"
        );
        assert_eq!(
            Vendor::Claude.url(),
            "https://downloads.claude.ai/claude-code-releases/latest"
        );
        assert!(Vendor::from_id("dsh").is_none());
        assert_eq!(
            parse_reference(Vendor::Codex, br#"{"assets":[],"tag_name":"rust-v1.2.3"}"#),
            Version::parse("1.2.3").ok()
        );
        assert_eq!(
            parse_reference(Vendor::Claude, b"2.3.4\n"),
            Version::parse("2.3.4").ok()
        );
        for body in [
            br#"{"tag_name":"1.2.3"}"#.as_slice(),
            br#"{"tag_name":"rust-v1.2.3-alpha.1"}"#.as_slice(),
            br#"{"tag_name":"rust-v1.2.3","tag_name":"rust-v2.0.0"}"#.as_slice(),
            br#"{"tag_name":12}"#.as_slice(),
            b"unreadable".as_slice(),
        ] {
            assert!(parse_reference(Vendor::Codex, body).is_none());
        }
        for body in [
            b"".as_slice(),
            b"v1.2.3",
            b"1.2.3-beta.1",
            b"1.2.3+build",
            b"1.2.3\n2.0.0",
            b"\xff",
        ] {
            assert!(parse_reference(Vendor::Claude, body).is_none());
        }
    }

    #[test]
    fn layouts_are_only_exact_unverified_hints() {
        let home = PathBuf::from("fixture-home");
        let codex = home
            .join(".codex/packages/standalone/releases/1.2.3-x86_64-unknown-linux-musl/bin/codex");
        assert_eq!(
            source_hint("codex", &codex, &home, "1.2.3"),
            Some("codexStandaloneLayout")
        );
        assert_eq!(source_hint("codex", &codex, &home, "1.2.4"), None);
        assert_eq!(
            source_hint("codex", &home.join(".local/bin/codex"), &home, "1.2.3"),
            None
        );
        assert_eq!(
            source_hint(
                "claude",
                &home.join(".local/share/claude/versions/2.3.4"),
                &home,
                "2.3.4"
            ),
            Some("claudeNativeLayout")
        );
        assert_eq!(
            source_hint("claude", &home.join("custom/claude"), &home, "2.3.4"),
            None
        );
    }

    // The only real network traffic in these tests is a local HTTP fixture.
    // Production never receives a caller-supplied URL.
    fn fake_http(
        response: Vec<u8>,
        delay: Duration,
        timeout: Duration,
    ) -> (Option<Vec<u8>>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/latest", listener.local_addr().unwrap());
        listener.set_nonblocking(true).unwrap();
        let server = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(2);
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(e)
                        if e.kind() == std::io::ErrorKind::WouldBlock
                            && Instant::now() < deadline =>
                    {
                        thread::sleep(Duration::from_millis(5))
                    }
                    Err(e) => panic!("fixture listener: {e}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut header = Vec::new();
            let mut buf = [0u8; 512];
            while !header.ends_with(b"\r\n\r\n") && header.len() < 4096 {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                header.extend_from_slice(&buf[..n]);
            }
            thread::sleep(delay);
            let _ = stream.write_all(&response);
            String::from_utf8(header).unwrap()
        });
        let result = request(&url, timeout, false);
        (result, server.join().unwrap())
    }

    fn response(status: &str, payload: &[u8]) -> Vec<u8> {
        let mut data = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            payload.len()
        )
        .into_bytes();
        data.extend_from_slice(payload);
        data
    }

    #[test]
    fn bounded_transport_reads_only_successful_fixed_reference_response() {
        let timeout = Duration::from_secs(2);
        let (body, raw) = fake_http(response("200 OK", b"2.3.4\n"), Duration::ZERO, timeout);
        assert_eq!(
            parse_reference(Vendor::Claude, &body.unwrap()),
            Version::parse("2.3.4").ok()
        );
        let (codex, _) = fake_http(
            response("200 OK", br#"{"assets":[],"tag_name":"rust-v1.2.3"}"#),
            Duration::ZERO,
            timeout,
        );
        assert_eq!(
            parse_reference(Vendor::Codex, &codex.unwrap()),
            Version::parse("1.2.3").ok()
        );
        let headers = raw.to_ascii_lowercase();
        assert!(headers.starts_with("get /latest http/1.1\r\n"));
        assert!(!headers.contains("authorization:"));
        assert!(!headers.contains("cookie:"));
        assert!(!headers.contains("proxy-authorization:"));
        assert!(!headers.contains("2.3.4"));

        for status in [
            "403 Forbidden",
            "429 Too Many Requests",
            "500 Internal Server Error",
        ] {
            assert!(
                fake_http(response(status, b"2.3.4"), Duration::ZERO, timeout)
                    .0
                    .is_none()
            );
        }
        // The alternate loopback target must not receive a connection at all.
        let alternate = TcpListener::bind("127.0.0.1:0").unwrap();
        alternate.set_nonblocking(true).unwrap();
        let redirect = format!("HTTP/1.1 302 Found\r\nLocation: http://{}/another\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", alternate.local_addr().unwrap()).into_bytes();
        assert!(fake_http(redirect, Duration::ZERO, timeout).0.is_none());
        assert_eq!(
            alternate.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        assert!(fake_http(
            response("200 OK", &vec![b'x'; MAX_RESPONSE + 1]),
            Duration::ZERO,
            timeout
        )
        .0
        .is_none());
        // The bounded read is enforced even without Content-Length.
        let mut stream = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        stream.extend(std::iter::repeat_n(b'x', MAX_RESPONSE + 1));
        assert!(fake_http(stream, Duration::ZERO, timeout).0.is_none());
        assert!(fake_http(
            response("200 OK", b"2.3.4"),
            Duration::from_millis(500),
            Duration::from_millis(250)
        )
        .0
        .is_none());
    }

    fn read(version: &str) -> version::Observation {
        version::Observation {
            state: "read",
            version: Some(version.into()),
        }
    }

    #[test]
    fn comparison_is_only_an_official_reference_and_revalidates_local_observation() {
        let offline = inspect_with(
            Vendor::Codex,
            false,
            || read("1.0.0"),
            |_| panic!("not requested"),
        );
        assert_eq!(offline.state, "notRequested");
        assert_eq!(offline.current.as_deref(), Some("1.0.0"));
        assert!(offline.reference.is_none());
        assert!(offline.reference_source.is_none());
        for (current, reference, expected_state) in [
            ("1.0.0", "1.1.0", "referenceHigher"),
            ("1.0.0", "1.0.0", "referenceEqual"),
            ("1.1.0", "1.0.0", "referenceLower"),
            ("1.0.0-alpha.1", "1.0.0", "referenceHigher"),
            ("1.0.0+fixture", "1.0.0", "referenceEqual"),
        ] {
            let result = inspect_with(
                Vendor::Codex,
                true,
                || read(current),
                |_| Version::parse(reference).ok(),
            );
            assert_eq!(result.state, expected_state);
            assert_eq!(result.current.as_deref(), Some(current));
            assert_eq!(result.reference.as_deref(), Some(reference));
            assert_eq!(result.reference_source, Some(CODEX_LATEST));
        }
        let offline_vendor = inspect_with(Vendor::Claude, true, || read("1.0.0"), |_| None);
        assert_eq!(offline_vendor.state, "unknown");
        assert!(offline_vendor.reference.is_none());
        assert_eq!(offline_vendor.current.as_deref(), Some("1.0.0"));
        assert_eq!(offline_vendor.reference_source, Some(CLAUDE_LATEST));
        let unknown = inspect_with(
            Vendor::Codex,
            true,
            || version::Observation {
                state: "unknown",
                version: None,
            },
            |_| panic!("unidentified current"),
        );
        assert!(unknown.reference.is_none());
        assert_eq!(unknown.state, "unknown");
        for changed in [
            read("1.2.0"),
            version::Observation {
                state: "changed",
                version: None,
            },
            version::Observation {
                state: "missing",
                version: None,
            },
        ] {
            let expected = if changed.state == "read" {
                "changed"
            } else {
                changed.state
            };
            let mut observed = VecDeque::from([read("1.0.0"), changed]);
            let result = inspect_with(
                Vendor::Codex,
                true,
                || observed.pop_front().unwrap(),
                |_| Version::parse("1.2.0").ok(),
            );
            assert_eq!(result.state, expected);
            assert!(result.current.is_none());
            assert!(result.reference.is_none());
            assert!(observed.is_empty());
        }
    }
}
