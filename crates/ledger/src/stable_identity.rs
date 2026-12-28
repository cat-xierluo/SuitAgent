//! macOS local APFS identity evidence. None means the volume cannot be trusted.
#[cfg(target_os = "macos")]
pub(super) fn read(path: &std::path::Path) -> Option<String> {
    use std::os::macos::fs::MetadataExt as DarwinMetadataExt;
    use std::os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    };
    let f = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW_ANY | libc::O_CLOEXEC)
        .open(path)
        .ok()?;
    let m = f.metadata().ok()?;
    let mut fs: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstatfs(f.as_raw_fd(), &mut fs) } != 0 {
        return None;
    }
    let kind = unsafe { std::ffi::CStr::from_ptr(fs.f_fstypename.as_ptr()) };
    if kind.to_bytes() != b"apfs"
        || fs.f_flags & libc::MNT_LOCAL as u32 == 0
        || fs.f_flags & (libc::MNT_RDONLY | libc::MNT_SNAPSHOT) as u32 != 0
        || m.ino() == 0
        || m.st_birthtime() <= 0
    {
        return None;
    }
    #[repr(C)]
    struct Attrs {
        len: u32,
        returned: libc::attribute_set_t,
        caps: libc::vol_capabilities_attr_t,
        uuid: [u8; 16],
    }
    let mut attrs: Attrs = unsafe { std::mem::zeroed() };
    let mut request: libc::attrlist = unsafe { std::mem::zeroed() };
    request.bitmapcount = libc::ATTR_BIT_MAP_COUNT as u16;
    request.commonattr = libc::ATTR_CMN_RETURNED_ATTRS;
    request.volattr = libc::ATTR_VOL_INFO | libc::ATTR_VOL_CAPABILITIES | libc::ATTR_VOL_UUID;
    if unsafe {
        libc::fgetattrlist(
            f.as_raw_fd(),
            &mut request as *mut _ as *mut _,
            &mut attrs as *mut _ as *mut _,
            std::mem::size_of::<Attrs>(),
            0,
        )
    } != 0
        || attrs.len as usize != std::mem::size_of::<Attrs>()
        || attrs.returned.volattr & (libc::ATTR_VOL_UUID | libc::ATTR_VOL_CAPABILITIES)
            != (libc::ATTR_VOL_UUID | libc::ATTR_VOL_CAPABILITIES)
        || attrs.caps.capabilities[0] & attrs.caps.valid[0] & libc::VOL_CAP_FMT_PERSISTENTOBJECTIDS
            == 0
        || attrs.uuid == [0; 16]
    {
        return None;
    }
    let uuid: String = attrs.uuid.iter().map(|b| format!("{b:02x}")).collect();
    Some(format!(
        "apfs:{uuid}:{}:{}:{}",
        m.ino(),
        m.st_birthtime(),
        m.st_birthtime_nsec()
    ))
}
#[cfg(not(target_os = "macos"))]
pub(super) fn read(_: &std::path::Path) -> Option<String> {
    None
}
