//! Filmstrip thumbnails: a strip of small JPEGs across the whole file.
//!
//! One ffmpeg pass writes `count` evenly spaced frames as concatenated JPEGs
//! to a pipe; the stream is split at JPEG SOI/EOI markers (the mjpeg encoder
//! writes no EXIF, and entropy data uses FF 00 stuffing, so FFD8..FFD9 pairs
//! are frame boundaries). Results are cached per file version and count.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How many frames the frontend may ask for in one strip.
pub const MIN_FRAMES: usize = 4;
pub const MAX_FRAMES: usize = 40;
/// A strip that takes longer than this is abandoned (ffmpeg is killed).
pub const STRIP_TIMEOUT: Duration = Duration::from_secs(60);

pub fn clamp_count(count: usize) -> usize {
    count.clamp(MIN_FRAMES, MAX_FRAMES)
}

/// Evenly spaced thumbnails: `count` frames over `duration` seconds.
pub fn filmstrip_args(path: &Path, duration: f64, count: usize) -> Vec<String> {
    let count = clamp_count(count);
    let duration = if duration.is_finite() && duration > 0.0 {
        duration
    } else {
        1.0
    };
    let mut args: Vec<String> = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-skip_frame",
        "nokey",
        "-i",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    args.push(path.to_string_lossy().into_owned());
    args.extend(["-map", "0:v:0", "-an", "-sn", "-dn"].map(String::from));
    args.push("-vf".into());
    args.push(format!("fps={}/{duration:.3},scale=160:-2", count.min(60)));
    args.push("-frames:v".into());
    args.push(count.to_string());
    args.extend(["-q:v", "6", "-f", "image2pipe", "pipe:1"].map(String::from));
    args
}

/// Splits concatenated JPEG bytes at SOI (FFD8) .. EOI (FFD9) pairs.
pub fn split_jpegs(stream: &[u8]) -> Vec<Vec<u8>> {
    let mut frames = Vec::new();
    let mut index = 0;
    while index + 1 < stream.len() {
        // Next frame starts at the next SOI marker.
        let mut start: Option<usize> = None;
        let mut at = index;
        while at + 1 < stream.len() {
            if stream[at] == 0xFF && stream[at + 1] == 0xD8 {
                start = Some(at);
                break;
            }
            at += 1;
        }
        let Some(begin) = start else { break };
        // It ends at the first EOI marker after that.
        let mut end: Option<usize> = None;
        let mut at = begin + 2;
        while at + 1 < stream.len() {
            if stream[at] == 0xFF && stream[at + 1] == 0xD9 {
                end = Some(at + 2);
                break;
            }
            at += 1;
        }
        let Some(finish) = end else { break };
        frames.push(stream[begin..finish].to_vec());
        index = finish;
    }
    frames
}

/// Cache key: the file's identity plus the frame count.
pub fn cache_key(path: &Path, size: u64, modified_ms: u64, count: usize) -> String {
    format!("{}|{size}|{modified_ms}|{count}", path.to_string_lossy())
}

#[derive(Debug, Default)]
pub struct StripCache {
    inner: Mutex<HashMap<String, Vec<String>>>,
}

impl StripCache {
    pub fn get(&self, key: &str) -> Option<Vec<String>> {
        self.inner.lock().expect("strip cache").get(key).cloned()
    }

    pub fn put(&self, key: String, frames: Vec<String>) {
        self.inner.lock().expect("strip cache").insert(key, frames);
    }
}

/// File identity for the cache: size and mtime, so a replaced file re-strips.
pub fn file_version(path: &Path) -> Option<(u64, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;
    Some((meta.len(), modified))
}

/// Runs ffmpeg and captures its JPEG stream. Blocking; callers use a worker.
/// Abandoned (and the process killed) past `STRIP_TIMEOUT`.
pub fn run_ffmpeg(ffmpeg: &Path, args: &[String]) -> Result<Vec<u8>, String> {
    run_ffmpeg_with_timeout(ffmpeg, args, STRIP_TIMEOUT)
}

/// [`run_ffmpeg`] with a caller-chosen limit, for larger frame sets.
/// Stdout is drained while ffmpeg runs: a full pipe must never hold the
/// process open until the timeout (a preview set is megabytes of JPEGs).
pub fn run_ffmpeg_with_timeout(
    ffmpeg: &Path,
    args: &[String],
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    let mut child = super::super::ffmpeg::process::std_command(ffmpeg)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|err| format!("Couldn't start ffmpeg: {err}"))?;
    super::super::ffmpeg::process::adopt_std(&child);
    let stdout = child.stdout.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            pipe.read_to_end(&mut bytes).map(|_| bytes)
        })
    });
    // Stderr is drained too, so a chatty failure cannot block on its pipe.
    let stderr = child.stderr.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = pipe.read_to_end(&mut bytes);
        })
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child
            .try_wait()
            .map_err(|err| format!("ffmpeg failed: {err}"))?
        {
            Some(status) => break status,
            None => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Reading that video took too long.".into());
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    };
    if let Some(reader) = stderr {
        let _ = reader.join();
    }
    let stream = match stdout {
        Some(reader) => reader
            .join()
            .map_err(|_| "ffmpeg failed: reading its output panicked".to_string())?
            .map_err(|err| format!("ffmpeg failed: {err}"))?,
        None => Vec::new(),
    };
    if !status.success() {
        return Err("Couldn't read frames from that video.".into());
    }
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg(payload: &[u8]) -> Vec<u8> {
        [vec![0xFF, 0xD8], payload.to_vec(), vec![0xFF, 0xD9]].concat()
    }

    #[test]
    fn splits_concatenated_frames() {
        let a = jpeg(&[1, 2, 3]);
        let b = jpeg(&[4, 5]);
        let stream = [a.clone(), b.clone()].concat();
        let frames = split_jpegs(&stream);
        assert_eq!(frames, vec![a, b]);
    }

    #[test]
    fn stuffed_bytes_do_not_split() {
        // Entropy data escapes FF as FF 00; only FFD8 starts and FFD9 ends.
        let frame = jpeg(&[0xFF, 0x00, 0xD8, 0x00, 0xFF, 0x00]);
        let frames = split_jpegs(&frame);
        assert_eq!(frames.len(), 1);
    }

    #[test]
    fn clamps_the_frame_count() {
        assert_eq!(clamp_count(0), MIN_FRAMES);
        assert_eq!(clamp_count(100), MAX_FRAMES);
        assert_eq!(clamp_count(12), 12);
    }

    #[test]
    fn strip_args_use_one_pass() {
        let args = filmstrip_args(Path::new("/v/a.mp4"), 60.0, 12);
        let line = args.join(" ");
        assert!(line.contains("-skip_frame nokey -i /v/a.mp4"));
        assert!(line.contains("-map 0:v:0 -an -sn -dn"));
        assert!(line.contains("fps=12/60.000,scale=160:-2"));
        assert!(line.contains("-frames:v 12"));
        assert!(line.ends_with("-f image2pipe pipe:1"));
        assert!(!line.contains("-ss"));
    }
}
