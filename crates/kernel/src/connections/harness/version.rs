//! Explicit, short-lived informational probe for an already enabled tool.
//! The same tool trust/identity checks as generation still apply.
use super::{find_candidates, fingerprint_checked, launch_limited, search_dirs, Path, PathBuf};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(3);
const MAX_OUTPUT: usize = 4096;

pub(in crate::connections) struct Observation {
    pub state: &'static str,
    pub version: Option<String>,
}

fn unavailable(state: &'static str) -> Observation {
    Observation {
        state,
        version: None,
    }
}

fn resolve(id: &str, path: &Path, expected: &str) -> Result<PathBuf, &'static str> {
    if !matches!(id, "codex" | "claude") {
        return Err("unavailable");
    }
    let candidate = find_candidates(&search_dirs())
        .into_iter()
        .find(|c| c.id == id)
        .ok_or("missing")?;
    if !candidate.runnable_file {
        return Err("unavailable");
    }
    if candidate.path != path {
        return Err("changed");
    }
    if expected.is_empty() {
        return Err("unknown");
    }
    match fingerprint_checked(&candidate.path, Some(path)) {
        Ok((real, actual)) if actual == expected => Ok(real),
        Ok(_) => Err("changed"),
        Err(_) => Err("unknown"),
    }
}

// Do not display arbitrary program output. Only recognized vendor formats
// containing a single semver are accepted; unsupported versions remain unknown.
fn parse(id: &str, output: &str) -> Option<String> {
    let line = output.trim();
    let version = match id {
        "codex" => line.strip_prefix("codex-cli ")?,
        "claude" => line.strip_suffix(" (Claude Code)")?,
        _ => return None,
    };
    if version.len() > 128 {
        return None;
    }
    semver::Version::parse(version).ok().map(|v| v.to_string())
}

pub(in crate::connections) fn read(id: &str, path: &str, expected: &str) -> Observation {
    let wanted = Path::new(path);
    let executable = match resolve(id, wanted, expected) {
        Ok(path) => path,
        Err(state) => return unavailable(state),
    };
    let output = launch_limited(
        &executable,
        &["--version".into()],
        String::new(),
        TIMEOUT,
        MAX_OUTPUT,
    );
    // A new install or ordinary replacement during the probe invalidates that
    // observation, even when the previous tool returned a valid version.
    if let Err(state) = resolve(id, wanted, expected) {
        return unavailable(state);
    }
    match output.ok().and_then(|output| parse(id, &output)) {
        Some(version) => Observation {
            state: "read",
            version: Some(version),
        },
        None => unavailable("unknown"),
    }
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn recognizes_only_documented_single_version_format() {
        assert_eq!(
            parse("codex", "codex-cli 0.125.0\n").as_deref(),
            Some("0.125.0")
        );
        assert_eq!(
            parse("claude", "2.1.0 (Claude Code)\n").as_deref(),
            Some("2.1.0")
        );
        assert_eq!(
            parse("codex", "codex-cli 1.0.0-beta.1").as_deref(),
            Some("1.0.0-beta.1")
        );
        for line in [
            "",
            "0.125.0",
            "codex-cli not-ready",
            "codex-cli 1.2.3\nextra",
            "codex-cli 1.2",
        ] {
            assert!(parse("codex", line).is_none());
        }
        assert!(parse("claude", "2.0.0").is_none());
        assert!(parse("dsh", "dsh 1.2.3").is_none());
    }
}
