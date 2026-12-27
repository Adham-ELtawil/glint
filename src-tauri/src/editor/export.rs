//! Exporting a clip: one ffmpeg pass per kept range, then a Rust MP4 join.
//!
//! Fast cut copies the streams (start shifts to the previous keyframe);
//! precise cut re-encodes to H.264/AAC exactly on the marks. Multiple ranges
//! are written as fragmented MP4 and joined in [`super::mp4join`]; a single
//! range is moved to its final name as is. Nothing here ever touches the
//! original file, and the final name is claimed without overwriting.

use std::ffi::OsString;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use super::naming;
use crate::ffmpeg::{plan, probe};

/// One kept range, in seconds of the source file.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CutMode {
    Fast,
    Precise,
}

impl CutMode {
    pub fn parse(mode: &str) -> Result<Self, String> {
        match mode {
            "fast" => Ok(Self::Fast),
            "precise" => Ok(Self::Precise),
            _ => Err("Pick Fast or Precise cut.".into()),
        }
    }
}

/// Shape-check only; durations need a probe (see `validate_against`).
pub fn check_shape(segments: &[Segment]) -> Result<(), String> {
    if segments.is_empty() {
        return Err("Nothing to export.".into());
    }
    let mut prev_end = -1.0_f64;
    for segment in segments {
        if !segment.start.is_finite() || !segment.end.is_finite() {
            return Err("That edit has no usable ranges.".into());
        }
        if segment.start < 0.0 || segment.end <= segment.start {
            return Err("That edit has no usable ranges.".into());
        }
        if segment.start < prev_end {
            return Err("That edit has no usable ranges.".into());
        }
        prev_end = segment.end;
    }
    Ok(())
}

/// Full check against the probed duration; clamps tiny overshoots at the end.
pub fn validate_against(segments: &[Segment], duration: f64) -> Result<Vec<Segment>, String> {
    check_shape(segments)?;
    if !duration.is_finite() || duration <= 0.0 {
        return Err("That video has no readable duration.".into());
    }
    let mut out = Vec::with_capacity(segments.len());
    for segment in segments {
        if segment.start >= duration + 0.5 || segment.end > duration + 0.5 {
            return Err("That edit reaches past the video.".into());
        }
        out.push(Segment {
            start: segment.start,
            end: segment.end.min(duration),
        });
    }
    Ok(out)
}

/// Stream copy stays in MP4 for these codecs; anything else falls back to a
/// precise cut (and says so in the success notice).
pub fn fast_copyable(probe: &probe::Probe) -> bool {
    let video_ok = probe
        .video
        .as_ref()
        .is_some_and(|video| matches!(video.codec.as_str(), "h264" | "hevc" | "mpeg4" | "av1"));
    let audio_ok = probe.audio.iter().all(|audio| {
        matches!(
            audio.codec.as_str(),
            "aac" | "mp3" | "ac3" | "eac3" | "flac"
        )
    });
    video_ok && audio_ok
}

fn num(value: f64) -> String {
    format!("{value:.3}")
}

/// One stream-copy pass over `[start, start + len)`.
///
/// The seek sits before `-i` (input seeking) so the copy starts at the
/// keyframe at or before `start`. The cut may start up to one GOP early and
/// end up to one GOP late; picture and sound stay in sync with no frozen
/// frames.
pub fn fast_segment_args(
    input: &Path,
    start: f64,
    len: f64,
    audio: Option<usize>,
    hevc_tag: bool,
    fragmented: bool,
    out: &Path,
) -> Vec<OsString> {
    let mut args: Vec<OsString> = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-ss",
        &num(start),
    ]
    .into_iter()
    .map(OsString::from)
    .collect();
    args.push(OsString::from("-i"));
    args.push(input.as_os_str().to_owned());
    args.push(OsString::from("-t"));
    args.push(OsString::from(num(len)));
    args.extend(["-map", "0:v:0"].into_iter().map(OsString::from));
    if let Some(index) = audio {
        args.push(OsString::from("-map"));
        args.push(OsString::from(format!("0:a:{index}")));
    }
    args.extend(["-c", "copy"].into_iter().map(OsString::from));
    args.extend(
        ["-avoid_negative_ts", "make_zero"]
            .into_iter()
            .map(OsString::from),
    );
    args.extend(["-sn", "-dn"].into_iter().map(OsString::from));
    if hevc_tag {
        args.extend(["-tag:v", "hvc1"].into_iter().map(OsString::from));
    }
    args.extend(["-movflags"].into_iter().map(OsString::from));
    args.push(OsString::from(if fragmented {
        "frag_keyframe+empty_moov+default_base_moof"
    } else {
        "+faststart"
    }));
    args.extend(
        ["-progress", "pipe:1", "-nostats"]
            .into_iter()
            .map(OsString::from),
    );
    args.push(OsString::from("-y"));
    args.push(out.as_os_str().to_owned());
    args
}

/// One re-encode pass over `[start, start + len)`, using only the bundled
/// build's filters (`yadif`, `scale`, `format`).
#[allow(clippy::too_many_arguments)]
pub fn precise_segment_args(
    input: &Path,
    start: f64,
    len: f64,
    audio: Option<usize>,
    encoder: &str,
    deinterlace: bool,
    fragmented: bool,
    out: &Path,
) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["-hide_banner", "-loglevel", "error", "-nostdin", "-ss"]
        .into_iter()
        .map(OsString::from)
        .collect();
    args.push(OsString::from(num(start)));
    args.push(OsString::from("-i"));
    args.push(input.as_os_str().to_owned());
    args.push(OsString::from("-t"));
    args.push(OsString::from(num(len)));
    args.extend(["-map", "0:v:0"].into_iter().map(OsString::from));
    if let Some(index) = audio {
        args.push(OsString::from("-map"));
        args.push(OsString::from(format!("0:a:{index}")));
    }
    args.push(OsString::from("-c:v"));
    args.push(OsString::from(encoder));
    let mut filters = Vec::new();
    if deinterlace {
        filters.push("yadif");
    }
    filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
    filters.push("format=nv12");
    args.push(OsString::from("-vf"));
    args.push(OsString::from(filters.join(",")));
    if encoder == "h264_mf" {
        args.extend(
            ["-rate_control", "quality", "-quality", "70"]
                .into_iter()
                .map(OsString::from),
        );
    } else {
        args.extend(["-b:v", "8M"].into_iter().map(OsString::from));
    }
    if audio.is_some() {
        args.extend(
            ["-c:a", "aac", "-b:a", "192k"]
                .into_iter()
                .map(OsString::from),
        );
    } else {
        args.push(OsString::from("-an"));
    }
    args.extend(["-sn", "-dn"].into_iter().map(OsString::from));
    args.extend(["-movflags"].into_iter().map(OsString::from));
    args.push(OsString::from(if fragmented {
        "frag_keyframe+empty_moov+default_base_moof"
    } else {
        "+faststart"
    }));
    args.extend(
        ["-progress", "pipe:1", "-nostats"]
            .into_iter()
            .map(OsString::from),
    );
    args.push(OsString::from("-y"));
    args.push(out.as_os_str().to_owned());
    args
}

/// Runs one ffmpeg pass, reporting `out_time_us` progress. Returns stderr's
/// tail when ffmpeg fails, so the UI can show a short reason.
pub fn run_segment(
    ffmpeg: &Path,
    args: &[OsString],
    seg_len: f64,
    done_before: f64,
    total: f64,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(f64),
) -> Result<(), String> {
    let mut child = crate::ffmpeg::process::std_command(ffmpeg)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|err| format!("Couldn't start ffmpeg: {err}"))?;
    crate::ffmpeg::process::adopt_std(&child);
    let stdout = child.stdout.take();
    let mut reader = stdout.map(std::io::BufReader::new);
    let mut line = String::new();
    // Progress lines arrive while ffmpeg runs; the wait below ends the pass.
    if let Some(reader) = reader.as_mut() {
        loop {
            if cancel.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("canceled".into());
            }
            line.clear();
            let read = reader.read_line(&mut line);
            match read {
                Ok(0) => break,
                Ok(_) => {
                    if let Some(value) = line.strip_prefix("out_time_us=")
                        && let Ok(micros) = value.trim().parse::<f64>()
                    {
                        let current = (micros / 1_000_000.0).clamp(0.0, seg_len);
                        on_progress(((done_before + current) / total * 95.0).clamp(0.0, 95.0));
                    }
                    if line.starts_with("progress=end") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    }
    let output = child
        .wait_with_output()
        .map_err(|err| format!("ffmpeg failed: {err}"))?;
    if cancel.load(Ordering::Relaxed) {
        return Err("canceled".into());
    }
    if !output.status.success() {
        return Err(short_reason(&output.stderr));
    }
    Ok(())
}

/// Last non-empty stderr line, trimmed to a short human sentence.
pub fn short_reason(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    for line in text.lines().rev() {
        let line = line.trim();
        if line.is_empty() || line.starts_with("ffmpeg version") {
            continue;
        }
        let short: String = line.chars().take(160).collect();
        return format!("Couldn't export the clip: {short}");
    }
    "Couldn't export the clip.".into()
}

pub struct JobPlan {
    pub input: PathBuf,
    pub segments: Vec<Segment>,
    pub mode: CutMode,
    pub audio: Option<usize>,
    pub precise_fallback: bool,
    pub target: PathBuf,
    pub fragmented: bool,
    pub total_len: f64,
    pub hevc_tag: bool,
    pub deinterlace: bool,
}

/// Probes, validates, resolves the audio track and claims the output name.
/// Pure blocking work; the caller reports progress and cancellation.
///
/// `audio_track` is the frontend's active track index, which matches the
/// position in `probe.audio` one-to-one (see `playback::audio_tracks`), so it
/// doubles as ffmpeg's `0:a:N` selector used by the segment args below.
pub fn prepare_job(
    ffprobe: &Path,
    input: &Path,
    segments: &[Segment],
    mode: CutMode,
    audio_track: Option<usize>,
) -> Result<JobPlan, String> {
    let probe = probe::run(ffprobe, input)?;
    if probe.video.is_none() {
        return Err("That file has no video to export.".into());
    }
    let valid = validate_against(segments, probe.duration)?;
    let audio = match audio_track {
        Some(index) if index < probe.audio.len() => Some(index),
        Some(_) => return Err("That audio track is gone.".into()),
        None => plan::default_audio(&probe),
    };
    let mut mode = mode;
    let mut precise_fallback = false;
    if mode == CutMode::Fast && !fast_copyable(&probe) {
        mode = CutMode::Precise;
        precise_fallback = true;
    }
    let dir = input
        .parent()
        .ok_or_else(|| "Couldn't save the clip there.".to_string())?;
    let filename = input
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "Couldn't save the clip there.".to_string())?;
    if !is_writable_dir(dir) {
        return Err(
            "Couldn't save the clip next to the video. The folder may be read-only.".into(),
        );
    }
    let target = naming::first_free_name(dir, filename, |p| p.exists())?;
    let total_len: f64 = valid.iter().map(|s| s.end - s.start).sum();
    if total_len < 0.1 {
        return Err("Nothing would be left to export.".into());
    }
    let fragmented = valid.len() > 1;
    Ok(JobPlan {
        input: input.to_path_buf(),
        segments: valid,
        mode,
        audio,
        precise_fallback,
        target,
        fragmented,
        total_len,
        hevc_tag: probe.video.as_ref().is_some_and(|v| v.codec == "hevc") && mode == CutMode::Fast,
        deinterlace: probe.video.as_ref().is_some_and(|v| v.interlaced),
    })
}

fn is_writable_dir(dir: &Path) -> bool {
    // Best-effort probe: creating (then removing) a temp file is the only
    // portable writability check that respects ACLs.
    let probe_path = dir.join(format!(".glint-write-{}", std::process::id()));
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe_path)
    {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe_path);
            true
        }
        Err(_) => false,
    }
}

pub fn temp_for(dir: &Path, job_id: &str, index: usize) -> PathBuf {
    dir.join(format!(".glint-export-{job_id}-{index}.mp4"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    fn has(args: &[OsString], flag: &str) -> bool {
        args.iter().any(|a| a == OsStr::new(flag))
    }

    #[test]
    fn rejects_bad_shapes() {
        assert!(check_shape(&[]).is_err());
        assert!(
            check_shape(&[Segment {
                start: 2.0,
                end: 1.0
            }])
            .is_err()
        );
        assert!(
            check_shape(&[Segment {
                start: f64::NAN,
                end: 1.0
            }])
            .is_err()
        );
        // Overlapping ranges are rejected.
        assert!(
            check_shape(&[
                Segment {
                    start: 0.0,
                    end: 5.0
                },
                Segment {
                    start: 4.0,
                    end: 8.0
                },
            ])
            .is_err()
        );
        assert!(
            check_shape(&[
                Segment {
                    start: 0.0,
                    end: 5.0
                },
                Segment {
                    start: 5.0,
                    end: 8.0
                },
            ])
            .is_ok()
        );
    }

    #[test]
    fn validation_clamps_the_tail() {
        let valid = validate_against(
            &[Segment {
                start: 58.0,
                end: 60.4,
            }],
            60.0,
        )
        .unwrap();
        assert_eq!(valid[0].end, 60.0);
        assert!(
            validate_against(
                &[Segment {
                    start: 0.0,
                    end: 61.0
                }],
                60.0
            )
            .is_err()
        );
    }

    #[test]
    fn fast_args_keep_paths_whole() {
        // A name starting with "-" must stay one argv entry, never an option.
        let tricky = Path::new("-evil.mp4");
        let args = fast_segment_args(
            tricky,
            8.0,
            33.0,
            Some(0),
            false,
            false,
            Path::new("/v/-out.mp4"),
        );
        assert!(args.iter().any(|a| a == tricky.as_os_str()));
        assert!(args.iter().any(|a| a == OsStr::new("/v/-out.mp4")));
        assert!(has(&args, "-c"));
        assert!(has(&args, "copy"));
        assert!(has(&args, "+faststart"));
        let line = args.join(OsStr::new(" ")).to_string_lossy().into_owned();
        assert!(line.contains("-ss 8.000 -i -evil.mp4 -t 33.000"));
        assert!(line.contains("-map 0:a:0"));
        assert!(!line.contains("-c:v"));
    }

    #[test]
    fn precise_args_encode_with_safe_filters() {
        let args = precise_segment_args(
            Path::new("/v/a.mp4"),
            1.5,
            4.0,
            None,
            "mpeg4",
            true,
            true,
            Path::new("/v/out.mp4"),
        );
        let line = args.join(OsStr::new(" ")).to_string_lossy().into_owned();
        assert!(line.contains("-c:v mpeg4"));
        assert!(line.contains("-vf yadif,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=nv12"));
        assert!(line.contains("-an"));
        assert!(line.contains("frag_keyframe+empty_moov+default_base_moof"));
        assert!(!line.contains("volume"));
    }

    #[test]
    fn short_reason_stays_short() {
        let err = short_reason(b"ffmpeg version x\n[mp4 @ 0] Could not find tag\n");
        assert!(err.starts_with("Couldn't export the clip: "));
        assert!(short_reason(b"").len() < 60);
    }
}
