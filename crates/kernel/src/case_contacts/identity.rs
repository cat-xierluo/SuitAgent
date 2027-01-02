//! Physical-object evidence. Never substitute a path, mutable ctime/mtime, or
//! document number for an object identity. Unsupported volumes fail closed.
use std::path::Path;

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(super) fn read(path: &Path, directory: bool) -> Option<String> {
    use std::os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    };
    use std::time::UNIX_EPOCH;
    // Reject unexpected object kinds before open, then validate the opened
    // descriptor independently. Nonblocking avoids waiting on a raced FIFO.
    let initial = std::fs::symlink_metadata(path).ok()?;
    if (directory && !initial.is_dir()) || (!directory && !initial.is_file()) {
        return None;
    }
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(
            libc::O_NOFOLLOW
                | libc::O_CLOEXEC
                | libc::O_NONBLOCK
                | if directory { libc::O_DIRECTORY } else { 0 },
        )
        .open(path)
        .ok()?;
    let md = file.metadata().ok()?;
    if md.ino() == 0
        || (directory && !md.is_dir())
        || (!directory && (!md.is_file() || md.nlink() != 1))
    {
        return None;
    }
    let created = md.created().ok()?.duration_since(UNIX_EPOCH).ok()?;
    if created.as_secs() == 0 {
        return None;
    }
    let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstatfs(file.as_raw_fd(), &mut stat) } != 0 {
        return None;
    }
    #[cfg(target_os = "linux")]
    {
        // Only known local filesystem families with physical object identity.
        // tmpfs also supports isolated synthetic tests; a recreated volume
        // cannot inherit a prior binding. Never trust network/overlay IDs.
        if !matches!(
            stat.f_type as u64,
            0xef53 | 0x58465342 | 0x9123683e | 0x01021994
        ) {
            return None;
        }
    }
    #[cfg(target_os = "macos")]
    {
        if stat.f_flags & libc::MNT_LOCAL as u32 == 0
            || stat.f_flags & libc::MNT_SNAPSHOT as u32 != 0
            || !stat
                .f_fstypename
                .iter()
                .map(|&c| c as u8)
                .take_while(|&c| c != 0)
                .eq(b"apfs".iter().copied())
        {
            return None;
        }
    }
    // Device identifiers may change after remount. Refusal is safer than
    // automatically attaching a private profile to an unconfirmed copy.
    Some(format!(
        "unix:{}:{}:{}:{}",
        md.dev(),
        md.ino(),
        created.as_secs(),
        created.subsec_nanos()
    ))
}

// No private storage on platforms without a validated owner-only local
// storage permission boundary, including Windows (DACL not yet validated).
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(super) fn read(_: &Path, _: bool) -> Option<String> {
    None
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn nonregular_identity_is_unavailable() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("not-a-regular-file");
    std::fs::create_dir(&path).unwrap();
    assert!(read(&path, false).is_none());
    let original = dir.path().join("regular");
    std::fs::write(&original, b"synthetic").unwrap();
    assert!(read(&original, false).is_some());
    let linked = dir.path().join("not-a-ledger");
    std::os::unix::fs::symlink(&original, &linked).unwrap();
    assert!(read(&linked, false).is_none());
}
