//! "Install command line tool": links `~/.local/bin/lydra` to the `lydra-cli` inside the app bundle.
use std::path::{Path, PathBuf};

/// Links `home/.local/bin/lydra` to the bundle's `Contents/MacOS/lydra-cli` and returns the link.
/// Replaces only a link that already points at an app bundle's `lydra-cli`.
pub fn install_cli(home: &Path, exe: &Path) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        return Err("install the command line tool from a release build".into());
    }
    let s = exe.to_string_lossy();
    if s.contains("/AppTranslocation/") {
        return Err("Move Lydra to Applications first.".into());
    }
    if !s.contains(".app/Contents/MacOS/") {
        return Err("Lydra is not running from an app bundle".into());
    }
    let target = exe.parent().ok_or("no app folder")?.join("lydra-cli");
    if !target.exists() {
        return Err("this build has no command line tool".into());
    }
    link(&hub::setup::cli_path(home), &target)
}

#[cfg(unix)]
fn link(link: &Path, target: &Path) -> Result<PathBuf, String> {
    let io = |e: std::io::Error| format!("cannot link {}: {:?}", link.display(), e.kind());
    std::fs::create_dir_all(link.parent().ok_or("no folder")?).map_err(io)?;
    match std::fs::symlink_metadata(link) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(io(e)),
        Ok(m) if m.file_type().is_symlink() => {
            let old = std::fs::read_link(link).map_err(io)?;
            if !old.to_string_lossy().ends_with(".app/Contents/MacOS/lydra-cli") {
                return Err("Another file is at ~/.local/bin/lydra. Remove it, then try again.".into());
            }
            std::fs::remove_file(link).map_err(io)?;
        }
        Ok(_) => return Err("Another file is at ~/.local/bin/lydra. Remove it, then try again.".into()),
    }
    std::os::unix::fs::symlink(target, link).map_err(io)?;
    Ok(link.to_path_buf())
}

#[cfg(not(unix))]
fn link(_: &Path, _: &Path) -> Result<PathBuf, String> {
    Err("macOS only".into())
}
