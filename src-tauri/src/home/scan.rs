//! Scans a library folder and its subfolders breadth-first, skipping hidden,
//! system, and linked entries. Depth, entry, collection, and time limits bound
//! the work on large trees. Results keep the newest videos found within those
//! limits.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::Serialize;

use crate::library::{file_name, is_video_path};

/// The folder itself is depth 0; its direct subfolders are depth 1.
pub const MAX_DEPTH: usize = 32;
/// Directory entries examined per folder before giving up.
pub const MAX_ENTRIES: usize = 300_000;
/// Videos returned per folder. The newest are kept.
pub const MAX_VIDEOS: usize = 2_000;
/// Videos gathered per folder before stopping traversal.
pub const MAX_COLLECT: usize = 50_000;
/// Time budget for traversing one library folder.
pub const MAX_SCAN_TIME: Duration = Duration::from_secs(6);

#[derive(Debug, Clone, Copy)]
pub struct ScanLimits {
    pub max_depth: usize,
    pub max_entries: usize,
    pub max_videos: usize,
    pub max_collect: usize,
    pub max_scan_time: Duration,
}

impl Default for ScanLimits {
    fn default() -> Self {
        Self {
            max_depth: MAX_DEPTH,
            max_entries: MAX_ENTRIES,
            max_videos: MAX_VIDEOS,
            max_collect: MAX_COLLECT,
            max_scan_time: MAX_SCAN_TIME,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoEntry {
    pub path: String,
    pub filename: String,
    /// Subfolder relative to the library folder, empty at the top level.
    pub subfolder: String,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderScan {
    pub path: String,
    pub name: String,
    pub exists: bool,
    /// True when a limit cut short traversal or capped the result.
    pub truncated: bool,
    pub videos: Vec<VideoEntry>,
}

pub fn scan_folder(root: &Path) -> FolderScan {
    scan_folder_with(root, &ScanLimits::default())
}

pub fn scan_folder_with(root: &Path, limits: &ScanLimits) -> FolderScan {
    let deadline = Instant::now().checked_add(limits.max_scan_time);
    let timed_out = || deadline.is_some_and(|end| Instant::now() >= end);
    let name = display_name(root);
    let mut scan = FolderScan {
        path: root.to_string_lossy().to_string(),
        name,
        exists: root.is_dir(),
        truncated: false,
        videos: Vec::new(),
    };
    if !scan.exists {
        return scan;
    }
    if limits.max_collect == 0 {
        scan.truncated = true;
        return scan;
    }
    let mut visited = 0_usize;
    let mut pending: VecDeque<(PathBuf, usize)> = VecDeque::from([(root.to_path_buf(), 0)]);
    'scan: while let Some((dir, depth)) = pending.pop_front() {
        if timed_out() {
            scan.truncated = true;
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries {
            if visited == limits.max_entries || (visited.is_multiple_of(256) && timed_out()) {
                scan.truncated = true;
                break 'scan;
            }
            visited += 1;
            let Ok(entry) = entry else {
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let path = entry.path();
            if meta.file_type().is_symlink() || is_reparse_point(&meta) || is_hidden(&path, &meta) {
                continue;
            }
            if meta.is_dir() {
                if depth < limits.max_depth {
                    pending.push_back((path, depth + 1));
                } else {
                    scan.truncated = true;
                }
                continue;
            }
            if !meta.is_file() || meta.len() == 0 || !is_video_path(&path) {
                continue;
            }
            scan.videos.push(VideoEntry {
                filename: file_name(&path),
                subfolder: relative_dir(root, &path),
                path: path.to_string_lossy().to_string(),
                size: meta.len(),
                modified_ms: modified_ms(&meta),
            });
            if scan.videos.len() == limits.max_collect {
                scan.truncated = true;
                break 'scan;
            }
        }
    }
    sort_newest_first(&mut scan.videos);
    if scan.videos.len() > limits.max_videos {
        scan.videos.truncate(limits.max_videos);
        scan.truncated = true;
    }
    scan
}

/// Newest first, the way YouTube orders an upload list. Ties fall back to
/// natural filename order so the result is stable.
pub fn sort_newest_first(videos: &mut [VideoEntry]) {
    videos.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| crate::library::natural_cmp(&a.filename, &b.filename))
            .then_with(|| a.path.cmp(&b.path))
    });
}

pub fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

pub fn modified_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn relative_dir(root: &Path, file: &Path) -> String {
    file.parent()
        .and_then(|parent| parent.strip_prefix(root).ok())
        .map(|rel| rel.to_string_lossy().to_string())
        .unwrap_or_default()
}

/// Dot files everywhere, `$RECYCLE.BIN`-style names, and on Windows anything
/// with the hidden or system attribute.
pub fn is_hidden(path: &Path, meta: &std::fs::Metadata) -> bool {
    let name = file_name(path);
    if name.starts_with('.') || name.starts_with('$') || name.starts_with('~') {
        return true;
    }
    has_hidden_attribute(meta)
}

#[cfg(windows)]
fn has_hidden_attribute(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const HIDDEN: u32 = 0x2;
    const SYSTEM: u32 = 0x4;
    meta.file_attributes() & (HIDDEN | SYSTEM) != 0
}

#[cfg(not(windows))]
fn has_hidden_attribute(_meta: &std::fs::Metadata) -> bool {
    false
}

#[cfg(windows)]
fn is_reparse_point(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const REPARSE_POINT: u32 = 0x400;
    meta.file_attributes() & REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_meta: &std::fs::Metadata) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::home::test_dir;
    use std::time::SystemTime;

    fn touch(path: &Path, bytes: &[u8], age_secs: u64) {
        std::fs::write(path, bytes).unwrap();
        let file = std::fs::File::options().write(true).open(path).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(age_secs))
            .unwrap();
    }

    fn branched_tree(label: &str) -> PathBuf {
        let root = test_dir(label);
        touch(&root.join("top.mp4"), b"v", 30);
        for (child, age) in [("First", 20), ("Second", 10)] {
            let subfolder = root.join(child);
            let nested = subfolder.join("Nested");
            std::fs::create_dir_all(&nested).unwrap();
            touch(&subfolder.join(format!("{child}.mp4")), b"v", age);
            touch(&nested.join("deep.mp4"), b"v", 1);
        }
        root
    }

    fn video_names(scan: &FolderScan) -> Vec<&str> {
        scan.videos
            .iter()
            .map(|video| video.filename.as_str())
            .collect()
    }

    #[test]
    fn lists_visible_videos_in_nested_subfolders_newest_first() {
        let root = test_dir("scan-basic");
        let sub = root.join("Series");
        let deep_subfolder = Path::new("Series").join("Season 1").join("Extras");
        let deep = root.join(&deep_subfolder);
        let hidden_dir = sub.join(".cache");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::create_dir_all(&hidden_dir).unwrap();
        std::fs::create_dir_all(root.join("$RECYCLE.BIN")).unwrap();

        touch(&root.join("old.mp4"), b"video", 300);
        touch(&root.join("new.webm"), b"video", 10);
        touch(&root.join("Clip 2.mkv"), b"video", 100);
        touch(&root.join("notes.txt"), b"text", 1);
        touch(&root.join("cover.jpg"), b"img", 1);
        touch(&root.join(".secret.mp4"), b"video", 1);
        touch(&root.join("~temp.mp4"), b"video", 1);
        touch(&root.join("empty.mp4"), b"", 1);
        touch(&root.join("NOEXT"), b"video", 1);
        touch(&sub.join("Episode 1.MP4"), b"video", 50);
        touch(&deep.join("bonus.mp4"), b"video", 5);
        touch(&hidden_dir.join("x.mp4"), b"video", 5);
        touch(&root.join("$RECYCLE.BIN").join("y.mp4"), b"video", 5);

        let scan = scan_folder(&root);
        assert!(scan.exists);
        assert!(!scan.truncated);
        assert_eq!(
            video_names(&scan),
            [
                "bonus.mp4",
                "new.webm",
                "Episode 1.MP4",
                "Clip 2.mkv",
                "old.mp4"
            ]
        );
        assert_eq!(scan.videos[0].subfolder, deep_subfolder.to_string_lossy());
        assert!(scan.videos[1].subfolder.is_empty());
        let episode = &scan.videos[2];
        assert_eq!(episode.subfolder, "Series");
        assert_eq!(episode.size, 5);
        assert!(episode.modified_ms > 0);
        assert_eq!(scan.name, display_name(&root));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_folder_reports_not_found() {
        let root = test_dir("scan-missing").join("gone");
        let scan = scan_folder(&root);
        assert!(!scan.exists);
        assert!(scan.videos.is_empty());
        assert_eq!(scan.name, "gone");
    }

    #[test]
    fn caps_depth_without_skipping_other_shallow_folders() {
        let root = branched_tree("scan-depth");
        let limits = ScanLimits {
            max_depth: 1,
            ..ScanLimits::default()
        };
        let scan = scan_folder_with(&root, &limits);
        assert!(scan.truncated);
        assert_eq!(video_names(&scan), ["Second.mp4", "First.mp4", "top.mp4"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn caps_entries_breadth_first() {
        let root = branched_tree("scan-entries");
        let limits = ScanLimits {
            max_entries: 7,
            ..ScanLimits::default()
        };
        let scan = scan_folder_with(&root, &limits);
        assert!(scan.truncated);
        assert_eq!(video_names(&scan), ["Second.mp4", "First.mp4", "top.mp4"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stops_traversal_at_the_collection_limit() {
        let root = branched_tree("scan-collect");
        let limits = ScanLimits {
            max_collect: 1,
            ..ScanLimits::default()
        };
        let scan = scan_folder_with(&root, &limits);
        assert!(scan.truncated);
        assert_eq!(video_names(&scan), ["top.mp4"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stops_at_an_expired_deadline() {
        let root = test_dir("scan-time");
        touch(&root.join("video.mp4"), b"v", 1);
        let limits = ScanLimits {
            max_scan_time: Duration::ZERO,
            ..ScanLimits::default()
        };
        let scan = scan_folder_with(&root, &limits);
        assert!(scan.truncated);
        assert!(scan.videos.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn caps_the_number_of_videos_and_keeps_the_newest() {
        let root = test_dir("scan-cap");
        for index in 0..(MAX_VIDEOS + 5) {
            touch(
                &root.join(format!("v{index}.mp4")),
                b"v",
                (MAX_VIDEOS + 5 - index) as u64,
            );
        }
        let scan = scan_folder(&root);
        assert_eq!(scan.videos.len(), MAX_VIDEOS);
        assert!(scan.truncated);
        assert_eq!(scan.videos[0].filename, format!("v{}.mp4", MAX_VIDEOS + 4));
        assert_eq!(scan.videos[MAX_VIDEOS - 1].filename, "v5.mp4");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_symlinked_folders() {
        let root = test_dir("scan-link");
        let outside = test_dir("scan-link-target");
        touch(&outside.join("elsewhere.mp4"), b"v", 1);
        std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
        std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();
        std::os::unix::fs::symlink(outside.join("elsewhere.mp4"), root.join("link.mp4")).unwrap();
        let scan = scan_folder(&root);
        assert!(scan.videos.is_empty());
        assert!(!scan.truncated);
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[cfg(unix)]
    #[test]
    fn skips_permission_denied_directories() {
        use std::os::unix::fs::PermissionsExt;

        let root = test_dir("scan-permissions");
        let restricted = root.join("Restricted");
        let sibling = root.join("Sibling").join("Nested");
        std::fs::create_dir(&restricted).unwrap();
        std::fs::create_dir_all(&sibling).unwrap();
        touch(&restricted.join("restricted.mp4"), b"v", 1);
        touch(&sibling.join("sibling.mp4"), b"v", 5);
        let original = std::fs::metadata(&restricted).unwrap().permissions();
        std::fs::set_permissions(&restricted, std::fs::Permissions::from_mode(0o000)).unwrap();
        let readable = std::fs::read_dir(&restricted).is_ok();
        let scan = scan_folder(&root);
        std::fs::set_permissions(&restricted, original).unwrap();
        let _ = std::fs::remove_dir_all(&root);

        assert!(!scan.truncated);
        let names = video_names(&scan);
        assert!(names.contains(&"sibling.mp4"));
        if !readable {
            assert_eq!(names, ["sibling.mp4"]);
        }
    }
}
