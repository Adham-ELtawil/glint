//! Output names for exported clips: "<stem> - clip.mp4", then " (2)", ....
//!
//! The original file is never touched; the export always lands next to it
//! under a name nothing else has.

use std::io::Write;
use std::path::{Path, PathBuf};

/// The file name without its last extension, e.g. `فيلم` for `فيلم.mkv`.
pub fn stem_of(filename: &str) -> String {
    let base = filename.rsplit(['/', '\\']).next().unwrap_or(filename);
    match base.rfind('.') {
        Some(dot) if dot > 0 => base[..dot].to_string(),
        _ => base.to_string(),
    }
}

fn clip_name(stem: &str, n: u32) -> String {
    if n <= 1 {
        format!("{stem} - clip.mp4")
    } else {
        format!("{stem} - clip ({n}).mp4")
    }
}

/// First `<stem> - clip.mp4` (then ` (2)`, …) that `exists` says is free.
/// Gives up after a sane number of tries.
pub fn first_free_name(
    dir: &Path,
    filename: &str,
    exists: impl Fn(&Path) -> bool,
) -> Result<PathBuf, String> {
    let stem = stem_of(filename);
    if stem.is_empty() {
        return Err("Couldn't name the clip for that file.".into());
    }
    for n in 1..=9999 {
        let candidate = dir.join(clip_name(&stem, n));
        if !exists(&candidate) {
            return Ok(candidate);
        }
    }
    Err("Too many clips next to that video already.".into())
}

/// Moves `tmp` to `final_path` without ever overwriting: a hard link fails
/// when the target exists (same folder, so same device), then `tmp` goes.
///
/// FAT/exFAT sticks have no hard links, so a copy fallback covers them: the
/// destination is created exclusively and `tmp`'s bytes are copied into it.
/// A file created in a gap between the check and the persist is never
/// overwritten; the caller retries with the next free name instead.
pub fn persist_noclobber(tmp: &Path, final_path: &Path) -> Result<(), String> {
    match std::fs::hard_link(tmp, final_path) {
        Ok(()) => {
            let _ = std::fs::remove_file(tmp);
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            Err("That clip name is taken.".into())
        }
        Err(err) => fallback_copy(tmp, final_path, err),
    }
}

fn fallback_copy(tmp: &Path, final_path: &Path, first: std::io::Error) -> Result<(), String> {
    // Cross-device links can't happen next to the video, but stay safe.
    // `create_new` fails when the name is taken, so a pre-existing file is
    // never truncated or replaced; on Windows `rename` would overwrite one.
    let mut exclusive = std::fs::OpenOptions::new();
    exclusive.write(true).create_new(true);
    let mut dest = match exclusive.open(final_path) {
        Ok(dest) => dest,
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err("That clip name is taken.".into());
        }
        Err(_) => return Err(format!("Couldn't save the clip: {first}")),
    };
    let copy = (|| -> std::io::Result<()> {
        let mut src = std::fs::File::open(tmp)?;
        std::io::copy(&mut src, &mut dest)?;
        dest.flush()?;
        dest.sync_all()?;
        Ok(())
    })();
    drop(dest);
    match copy {
        Ok(()) => {
            let _ = std::fs::remove_file(tmp);
            Ok(())
        }
        Err(err) => {
            // The copy failed midway (disk full, vanished tmp, ...): remove
            // the partial file, which only we could have created, and report.
            let _ = std::fs::remove_file(final_path);
            Err(format!("Couldn't save the clip: {err}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_clip_has_no_number() {
        let dir = Path::new("/v");
        let free = first_free_name(dir, "a.mp4", |_| false).unwrap();
        assert_eq!(free, dir.join("a - clip.mp4"));
    }

    #[test]
    fn taken_names_get_a_number() {
        let taken = ["/v/a - clip.mp4", "/v/a - clip (2).mp4"];
        let free = first_free_name(Path::new("/v"), "a.mp4", |p| {
            taken.contains(&p.to_str().unwrap())
        })
        .unwrap();
        assert_eq!(free, PathBuf::from("/v/a - clip (3).mp4"));
    }

    #[test]
    fn arabic_names_keep_their_stem() {
        let free = first_free_name(Path::new("/v"), "فيلم.mkv", |_| false).unwrap();
        assert_eq!(free, PathBuf::from("/v/فيلم - clip.mp4"));
    }

    #[test]
    fn persist_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("glint-naming-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let tmp = dir.join("tmp.mp4");
        let target = dir.join("a - clip.mp4");
        std::fs::write(&tmp, b"new").unwrap();
        std::fs::write(&target, b"old").unwrap();
        assert!(persist_noclobber(&tmp, &target).is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"old");
        let _ = std::fs::remove_file(&tmp);
        let target2 = dir.join("b - clip.mp4");
        std::fs::write(&tmp, b"new").unwrap();
        persist_noclobber(&tmp, &target2).unwrap();
        assert_eq!(std::fs::read(&target2).unwrap(), b"new");
        assert!(!tmp.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
