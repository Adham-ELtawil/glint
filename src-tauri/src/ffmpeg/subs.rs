//! Embedded subtitle tracks: which ones the bundled ffmpeg can turn into
//! WebVTT, the command that does it, and a small on-disk cache so a track is
//! only extracted once.
//!
//! Subtitles are spread through the whole file, so extracting one means
//! reading the file from start to end (demuxing only, no decoding). That is
//! seconds on an SSD but can be much longer for a big file on a slow disk,
//! hence the cache.

use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};

use super::probe::{SubtitleKind, SubtitleStream};

/// Largest WebVTT Glint accepts from one track. Real subtitle tracks are well
/// under 2 MB; anything bigger is a broken or hostile file.
pub const MAX_VTT_BYTES: u64 = 16 * 1024 * 1024;

/// Most files kept in the subtitle cache folder.
pub const CACHE_FILES: usize = 300;

/// Subtitle codecs an ffmpeg build can decode, from `ffmpeg -decoders`.
///
/// Each line looks like ` S..... subrip` or ` S..... srt   (codec subrip)`;
/// both the decoder name and the codec it decodes are collected, because
/// ffprobe reports codec names.
pub fn parse_subtitle_decoders(listing: &str) -> HashSet<String> {
    let mut names = HashSet::new();
    for line in listing.lines() {
        let mut words = line.split_whitespace();
        let (Some(flags), Some(name)) = (words.next(), words.next()) else {
            continue;
        };
        if !flags.starts_with('S') || flags.len() != 6 || name == "=" {
            continue;
        }
        names.insert(name.to_string());
        if let Some(start) = line.find("(codec ") {
            let rest = &line[start + "(codec ".len()..];
            if let Some(end) = rest.find(')') {
                names.insert(rest[..end].trim().to_string());
            }
        }
    }
    names
}

/// Runs `ffmpeg -decoders` once and returns the subtitle codecs it can decode.
pub fn query_subtitle_decoders(ffmpeg: &Path) -> HashSet<String> {
    let output = super::process::std_command(ffmpeg)
        .args(["-hide_banner", "-decoders"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output();
    match output {
        Ok(output) => parse_subtitle_decoders(&String::from_utf8_lossy(&output.stdout)),
        Err(_) => HashSet::new(),
    }
}

/// Whether Glint can show this track: text, and a decoder in the bundled build.
pub fn extractable(stream: &SubtitleStream, decoders: &HashSet<String>) -> bool {
    stream.kind == SubtitleKind::Text && decoders.contains(&stream.codec)
}

/// ffmpeg arguments that write subtitle track `index` (`0:s:<index>`) as
/// WebVTT to stdout. No `-copyts`: cue times come out relative to the file's
/// start, the same timeline the player uses.
pub fn extract_args(path: &Path, index: usize) -> Vec<String> {
    let mut args: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin", "-i"]
        .into_iter()
        .map(String::from)
        .collect();
    args.push(path.to_string_lossy().into_owned());
    args.push("-map".into());
    args.push(format!("0:s:{index}"));
    args.extend(["-c:s", "webvtt", "-f", "webvtt", "pipe:1"].map(String::from));
    args
}

/// Runs the extraction. Blocking; call it off the UI thread.
pub fn extract(ffmpeg: &Path, path: &Path, index: usize) -> Result<String, String> {
    let mut child = super::process::std_command(ffmpeg)
        .args(extract_args(path, index))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|err| format!("Couldn't start ffmpeg: {err}"))?;
    super::process::adopt_std(&child);
    let mut text = String::new();
    let read = child
        .stdout
        .take()
        .ok_or_else(|| "Couldn't read the subtitles.".to_string())?
        .take(MAX_VTT_BYTES + 1)
        .read_to_string(&mut text);
    if read.is_err() || text.len() as u64 > MAX_VTT_BYTES {
        let _ = child.kill();
        let _ = child.wait();
        return Err("That subtitle track couldn't be read.".into());
    }
    let status = child
        .wait()
        .map_err(|_| "That subtitle track couldn't be read.".to_string())?;
    if !status.success() || !text.trim_start().starts_with("WEBVTT") {
        return Err("That subtitle track couldn't be read.".into());
    }
    Ok(text)
}

/// Cache file name for one track of one file version: FNV-1a over the path,
/// size, modification time and track, so an edited file is extracted again.
pub fn cache_key(path: &Path, size: u64, modified_nanos: u128, index: usize) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut feed = |bytes: &[u8]| {
        for byte in bytes {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    feed(path.to_string_lossy().as_bytes());
    feed(&[0]);
    feed(&size.to_le_bytes());
    feed(&modified_nanos.to_le_bytes());
    feed(&(index as u64).to_le_bytes());
    format!("{hash:016x}.vtt")
}

/// Extracted subtitle tracks, kept between runs in the app cache folder.
#[derive(Debug, Clone)]
pub struct SubtitleCache {
    dir: PathBuf,
}

impl SubtitleCache {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    /// The cache file for this version of `path` (size and modification
    /// time). Take it before extracting and store under the same name, so a
    /// file replaced meanwhile never gets the old file's subtitles.
    pub fn entry(&self, path: &Path, index: usize) -> Option<PathBuf> {
        let meta = std::fs::metadata(path).ok()?;
        let modified = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        Some(self.dir.join(cache_key(path, meta.len(), modified, index)))
    }

    pub fn get(&self, path: &Path, index: usize) -> Option<String> {
        self.read(&self.entry(path, index)?)
    }

    /// A cached track: a plain file (not a link) of at most `MAX_VTT_BYTES`.
    pub fn read(&self, entry: &Path) -> Option<String> {
        let meta = std::fs::symlink_metadata(entry).ok()?;
        if !meta.is_file() || meta.len() > MAX_VTT_BYTES {
            return None;
        }
        let mut text = String::new();
        std::fs::File::open(entry)
            .ok()?
            .take(MAX_VTT_BYTES + 1)
            .read_to_string(&mut text)
            .ok()?;
        if text.len() as u64 > MAX_VTT_BYTES || !text.starts_with("WEBVTT") {
            return None;
        }
        // Touch it, so pruning keeps recently used tracks.
        let _ = std::fs::OpenOptions::new()
            .append(true)
            .open(entry)
            .and_then(|f| f.set_modified(std::time::SystemTime::now()));
        Some(text)
    }

    pub fn put(&self, path: &Path, index: usize, vtt: &str) {
        if let Some(entry) = self.entry(path, index) {
            self.write(&entry, vtt);
        }
    }

    /// Stores a track: written to a temporary file of its own, then renamed
    /// into place, so readers never see half a file.
    pub fn write(&self, entry: &Path, vtt: &str) {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        if std::fs::create_dir_all(&self.dir).is_err() {
            return;
        }
        let unique = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let partial = entry.with_extension(format!("{}-{unique}.part", std::process::id()));
        let written = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&partial)
            .and_then(|mut file| std::io::Write::write_all(&mut file, vtt.as_bytes()));
        if written.is_err() || std::fs::rename(&partial, entry).is_err() {
            let _ = std::fs::remove_file(&partial);
        }
        self.prune(CACHE_FILES);
    }

    /// Keeps the `keep` most recently used tracks.
    pub fn prune(&self, keep: usize) {
        let Ok(entries) = std::fs::read_dir(&self.dir) else {
            return;
        };
        let hour_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        let mut files: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            let Some(modified) = entry.metadata().ok().and_then(|m| m.modified().ok()) else {
                continue;
            };
            match path.extension().and_then(|ext| ext.to_str()) {
                Some("vtt") => files.push((modified, path)),
                // Left behind by a write that never finished.
                Some("part") if modified < hour_ago => {
                    let _ = std::fs::remove_file(path);
                }
                _ => {}
            }
        }
        if files.len() <= keep {
            return;
        }
        files.sort_by_key(|a| std::cmp::Reverse(a.0));
        for (_, path) in files.into_iter().skip(keep) {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LISTING: &str = "Decoders:
 V..... = Video
 A..... = Audio
 S..... = Subtitle
 ------
 V....D h264                 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10
 A....D aac                  AAC (Advanced Audio Coding)
 S..... ssa                  (codec ass) ASS (Advanced SubStation Alpha) subtitle
 S..... ass                  ASS (Advanced SubStation Alpha) subtitle
 S..... mov_text             3GPP Timed Text subtitle
 S..... srt                  (codec subrip) SubRip subtitle
 S..... subrip               SubRip subtitle
 S..... webvtt               WebVTT subtitle
";

    #[test]
    fn reads_the_subtitle_decoders() {
        let names = parse_subtitle_decoders(LISTING);
        for name in ["ass", "ssa", "mov_text", "subrip", "srt", "webvtt"] {
            assert!(names.contains(name), "{name}");
        }
        assert!(!names.contains("h264"));
        assert!(!names.contains("aac"));
        assert!(!names.contains("="));
    }

    fn stream(codec: &str) -> SubtitleStream {
        SubtitleStream {
            codec: codec.into(),
            language: None,
            title: None,
            default: false,
            forced: false,
            kind: SubtitleKind::of(codec),
        }
    }

    #[test]
    fn only_text_tracks_with_a_decoder_are_extractable() {
        let names = parse_subtitle_decoders(LISTING);
        assert!(extractable(&stream("subrip"), &names));
        assert!(extractable(&stream("ass"), &names));
        assert!(extractable(&stream("mov_text"), &names));
        assert!(!extractable(&stream("hdmv_pgs_subtitle"), &names));
        // The glint2 build had no mov_text decoder.
        let old: HashSet<String> = ["subrip", "ass"].map(String::from).into();
        assert!(!extractable(&stream("mov_text"), &old));
    }

    #[test]
    fn extract_args_map_one_subtitle_track_to_webvtt() {
        let line = extract_args(Path::new("/v/movie.mkv"), 2).join(" ");
        assert_eq!(
            line,
            "-hide_banner -loglevel error -nostdin -i /v/movie.mkv -map 0:s:2 -c:s webvtt -f webvtt pipe:1"
        );
        assert!(!line.contains("-copyts"));
    }

    #[test]
    fn cache_keys_change_with_the_file_and_track() {
        let a = cache_key(Path::new("/v/a.mkv"), 10, 5, 0);
        assert_eq!(a, cache_key(Path::new("/v/a.mkv"), 10, 5, 0));
        assert_ne!(a, cache_key(Path::new("/v/a.mkv"), 10, 5, 1));
        assert_ne!(a, cache_key(Path::new("/v/a.mkv"), 11, 5, 0));
        assert_ne!(a, cache_key(Path::new("/v/a.mkv"), 10, 6, 0));
        assert_ne!(a, cache_key(Path::new("/v/b.mkv"), 10, 5, 0));
        assert!(a.ends_with(".vtt"));
    }

    #[test]
    fn the_cache_round_trips_and_prunes() {
        let root = std::env::temp_dir().join(format!("glint-subs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let video = root.join("v.mkv");
        std::fs::write(&video, b"x").unwrap();
        let cache = SubtitleCache::new(root.join("cache"));
        assert!(cache.get(&video, 0).is_none());
        cache.put(&video, 0, "WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n");
        assert!(cache.get(&video, 0).unwrap().contains("Hi"));
        assert!(cache.get(&video, 1).is_none());
        for index in 1..5 {
            cache.put(&video, index, "WEBVTT\n");
        }
        cache.prune(2);
        let left = std::fs::read_dir(root.join("cache")).unwrap().count();
        assert_eq!(left, 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// With `GLINT_FFMPEG_DIR` (the bundled build) and `GLINT_TEST_SUBS`, a
    /// file whose first two subtitle tracks are SubRip and ASS.
    #[test]
    fn extracts_real_tracks_with_the_bundled_ffmpeg() {
        let (Some(ffmpeg), Ok(media)) = (
            crate::ffmpeg::tool_path("ffmpeg"),
            std::env::var("GLINT_TEST_SUBS"),
        ) else {
            return;
        };
        let path = PathBuf::from(media);
        let srt = extract(&ffmpeg, &path, 0).unwrap();
        assert!(srt.starts_with("WEBVTT"));
        assert!(srt.contains("00:01.000 --> 00:03.000"));
        let ass = extract(&ffmpeg, &path, 1).unwrap();
        assert!(ass.contains("<b>Bold</b>"));
        assert!(!ass.contains("\\pos"));
        assert!(extract(&ffmpeg, &path, 9).is_err());
    }
}
