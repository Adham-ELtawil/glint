//! End to end: two precise segments joined by the Rust MP4 joiner.
//!
//! Needs an ffmpeg with `testsrc` to build the source plus an ffprobe next
//! to it (the system pair on Linux; `GLINT_FFMPEG_DIR` overrides). Without
//! them the test passes without doing anything, so Windows reviewers with
//! only the bundled build still get a green suite.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

use glint_lib::editor::{export, mp4join};

fn tool(name: &str) -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("GLINT_FFMPEG_DIR") {
        let candidate = PathBuf::from(dir).join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let file = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    let exe = std::env::current_exe().ok()?;
    let next_to_test = exe.parent()?.join(&file);
    if next_to_test.is_file() {
        return Some(next_to_test);
    }
    // A system ffmpeg for generating the source (bundled has no testsrc).
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(&file);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn run(program: &Path, args: &[OsString], cwd: &Path) -> Result<(), String> {
    let output = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .output()
        .map_err(|err| format!("couldn't start {}: {err}", program.display()))?;
    if !output.status.success() {
        return Err(format!(
            "{} failed: {}",
            program.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

fn probe_duration(ffprobe: &Path, file: &Path) -> Result<f64, String> {
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
        ])
        .arg(file)
        .output()
        .map_err(|err| format!("couldn't start ffprobe: {err}"))?;
    if !output.status.success() {
        return Err("ffprobe couldn't read the join.".into());
    }
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<f64>()
        .map_err(|_| "ffprobe couldn't read the join.".to_string())
}

#[test]
fn precise_segments_join_to_the_kept_duration() {
    let (Some(ffmpeg), Some(ffprobe)) = (tool("ffmpeg"), tool("ffprobe")) else {
        eprintln!("editor_join: no ffmpeg/ffprobe pair, skipping");
        return;
    };
    let dir = std::env::temp_dir().join(format!("glint-join-{}-{}", std::process::id(), 1));
    std::fs::create_dir_all(&dir).expect("scratch dir");
    let source = dir.join("source.mp4");
    // mpeg4 + aac so both the bundled and the system build can cut it.
    let generated = Command::new(&ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x240:rate=25:duration=8",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=8",
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
            "-shortest",
        ])
        .arg(&source)
        .output();
    let Ok(generated) = generated else {
        eprintln!("editor_join: couldn't run ffmpeg, skipping");
        let _ = std::fs::remove_dir_all(&dir);
        return;
    };
    if !generated.status.success() {
        eprintln!("editor_join: no testsrc in this ffmpeg, skipping");
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }

    let result: Result<(), String> = (|| {
        let ranges = [
            export::Segment {
                start: 1.0,
                end: 3.0,
            },
            export::Segment {
                start: 5.0,
                end: 6.5,
            },
        ];
        let plan = export::prepare_job(&ffprobe, &source, &ranges, export::CutMode::Precise, None)?;
        assert!(plan.fragmented);
        let mut raws = Vec::new();
        for (index, segment) in plan.segments.iter().enumerate() {
            let out = dir.join(format!("seg{index}.mp4"));
            let args = export::precise_segment_args(
                &plan.input,
                segment.start,
                segment.end - segment.start,
                plan.audio,
                "mpeg4",
                plan.deinterlace,
                true,
                &out,
            );
            run(&ffmpeg, &args, &dir)?;
            raws.push(std::fs::read(&out).map_err(|_| "segment went missing".to_string())?);
        }
        let joined = mp4join::join_fragmented(&raws)?;
        std::fs::write(&plan.target, &joined).map_err(|_| "couldn't write the join".to_string())?;
        let duration = probe_duration(&ffprobe, &plan.target)?;
        let want = 2.0 + 1.5;
        assert!(
            (duration - want).abs() < 0.3,
            "joined {duration}s, wanted {want}s"
        );
        // The whole join decodes without errors.
        run(
            &ffmpeg,
            &[
                OsString::from("-hide_banner"),
                OsString::from("-loglevel"),
                OsString::from("error"),
                OsString::from("-nostdin"),
                OsString::from("-i"),
                plan.target.as_os_str().to_owned(),
                OsString::from("-f"),
                OsString::from("null"),
                OsString::from("-"),
            ],
            &dir,
        )?;
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(result.is_ok(), "{result:?}");
}

fn decode_clean(ffmpeg: &Path, file: &Path, cwd: &Path) -> Result<(), String> {
    // `ffmpeg -v error -i join -f null -` prints decode problems to stderr
    // while still exiting zero; a clean join prints nothing.
    let output = Command::new(ffmpeg)
        .args(["-hide_banner", "-v", "error", "-nostdin", "-i"])
        .arg(file)
        .args(["-f", "null", "-"])
        .current_dir(cwd)
        .output()
        .map_err(|err| format!("couldn't start {}: {err}", ffmpeg.display()))?;
    if !output.status.success() {
        return Err(format!(
            "decode failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let trimmed = stderr.trim();
    assert!(
        trimmed.is_empty(),
        "joined file does not decode cleanly: {trimmed}"
    );
    Ok(())
}

fn probe_streams(ffprobe: &Path, file: &Path) -> Result<(f64, f64), String> {
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=duration",
            "-of",
            "csv=p=0",
        ])
        .arg(file)
        .output()
        .map_err(|err| format!("couldn't start ffprobe: {err}"))?;
    if !output.status.success() {
        return Err("ffprobe couldn't read video duration.".into());
    }
    let video: f64 = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .map_err(|_| "ffprobe couldn't read video duration.".to_string())?;
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=duration",
            "-of",
            "csv=p=0",
        ])
        .arg(file)
        .output()
        .map_err(|err| format!("couldn't start ffprobe: {err}"))?;
    if !output.status.success() {
        return Err("ffprobe couldn't read audio duration.".into());
    }
    let audio: f64 = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .map_err(|_| "ffprobe couldn't read audio duration.".to_string())?;
    Ok((video, audio))
}

fn probe_pts_list(ffprobe: &Path, file: &Path, stream: &str) -> Result<Vec<f64>, String> {
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            stream,
            "-show_entries",
            "frame=pts_time",
            "-of",
            "csv=p=0",
        ])
        .arg(file)
        .output()
        .map_err(|err| format!("couldn't start ffprobe: {err}"))?;
    if !output.status.success() {
        return Err("ffprobe couldn't list frames.".into());
    }
    let mut out = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let line = line.trim().trim_end_matches(',').trim();
        if line.is_empty() || line == "pts_time" {
            continue;
        }
        // ffprobe prints "N/A" when a timestamp is missing; skip those.
        if line == "N/A" {
            continue;
        }
        let value: f64 = line
            .parse()
            .map_err(|_| "ffprobe couldn't parse pts_time.".to_string())?;
        out.push(value);
    }
    if out.is_empty() {
        return Err("ffprobe found no frames.".into());
    }
    Ok(out)
}

fn probe_frame_duration(ffprobe: &Path, file: &Path) -> Result<f64, String> {
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=avg_frame_rate",
            "-of",
            "csv=p=0",
        ])
        .arg(file)
        .output()
        .map_err(|err| format!("couldn't start ffprobe: {err}"))?;
    if !output.status.success() {
        return Err("ffprobe couldn't read frame rate.".into());
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let text = text.trim_end_matches(',').trim().to_string();
    let mut parts = text.split('/');
    let num: f64 = parts
        .next()
        .unwrap_or("25")
        .trim()
        .parse()
        .map_err(|_| "ffprobe couldn't parse frame rate.".to_string())?;
    let den: f64 = parts
        .next()
        .unwrap_or("1")
        .trim()
        .parse()
        .map_err(|_| "ffprobe couldn't parse frame rate.".to_string())?;
    if num > 0.0 && den >= 0.0 {
        Ok(den / num)
    } else {
        Err("ffprobe couldn't parse frame rate.".into())
    }
}

fn assert_pts_continuous(pts: &[f64], frame_dur: f64, case: &str) {
    // Every consecutive decoded presentation timestamp must move forward by
    // at most 2.5 frame durations (plus 5 ms of container rounding), joins
    // included. Only the very last step is forgiven: the final frame of an
    // export may overhang its kept range by a few frames of stream-copy
    // rounding, which is the harmless tail at the end of the playback.
    let limit = 2.5 * frame_dur + 0.005;
    for (index, window) in pts.windows(2).enumerate() {
        let prev = window[0];
        let cur = window[1];
        assert!(
            cur + 0.001 >= prev,
            "{case}: presentation went backwards {prev:.6} -> {cur:.6}"
        );
        if index + 1 == pts.len() - 1 {
            continue;
        }
        let gap = cur - prev;
        assert!(
            gap <= limit,
            "{case}: frozen gap {prev:.6} -> {cur:.6} (gap {gap:.3}s > {limit:.3}s)"
        );
    }
}

fn make_source(ffmpeg: &Path, dir: &Path, source: &Path) -> Result<(), String> {
    // 60 s of H.264 with B-frames and a keyframe every 2 s, like real
    // footage. `testsrc`/`sine` need the system ffmpeg; the bundled build
    // has neither.
    let generated = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x240:rate=30:duration=60",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=60",
            "-c:v",
            "libx264",
            "-g",
            "60",
            "-keyint_min",
            "60",
            "-bf",
            "2",
            "-c:a",
            "aac",
            "-shortest",
        ])
        .arg(source)
        .output()
        .map_err(|_| "couldn't run ffmpeg".to_string())?;
    if !generated.status.success() {
        return Err("no testsrc/libx264 in this ffmpeg".into());
    }
    let _ = dir;
    Ok(())
}

fn join_cases() -> Vec<(&'static str, Vec<export::Segment>, f64)> {
    vec![
        (
            "single-0-20",
            vec![export::Segment {
                start: 0.0,
                end: 20.0,
            }],
            20.0,
        ),
        (
            "single-5-10",
            vec![export::Segment {
                start: 5.0,
                end: 10.0,
            }],
            5.0,
        ),
        (
            "two",
            vec![
                export::Segment {
                    start: 0.0,
                    end: 20.0,
                },
                export::Segment {
                    start: 30.0,
                    end: 60.0,
                },
            ],
            50.0,
        ),
        (
            "three",
            vec![
                export::Segment {
                    start: 5.0,
                    end: 10.0,
                },
                export::Segment {
                    start: 15.0,
                    end: 18.0,
                },
                export::Segment {
                    start: 40.0,
                    end: 50.5,
                },
            ],
            18.5,
        ),
    ]
}

#[allow(clippy::too_many_arguments)]
fn check_join(
    ffmpeg: &Path,
    ffprobe: &Path,
    dir: &Path,
    mode: &str,
    case: &str,
    target: &Path,
    want: f64,
    frame_dur: f64,
    source_first: f64,
    starts_at_zero: bool,
    duration_slack: f64,
) -> Result<(), String> {
    decode_clean(ffmpeg, target, dir)?;
    let duration = probe_duration(ffprobe, target)?;
    assert!(
        (duration - want).abs() < duration_slack,
        "{mode} {case}: joined {duration}s, wanted {want}s"
    );
    let (video, audio) = probe_streams(ffprobe, target)?;
    assert!(
        (video - audio).abs() < 0.15,
        "{mode} {case}: A/V out of sync (video {video}s, audio {audio}s)"
    );
    let video_pts = probe_pts_list(ffprobe, target, "v:0")?;
    assert_pts_continuous(&video_pts, frame_dur, &format!("{mode} {case}"));
    let audio_pts = probe_pts_list(ffprobe, target, "a:0")?;
    assert!(
        !audio_pts.is_empty(),
        "{mode} {case}: no audio frames decoded"
    );
    assert_pts_continuous(&audio_pts, frame_dur, &format!("{mode} {case} audio"));
    let video_first = video_pts.first().copied().unwrap_or(0.0);
    let audio_first = audio_pts.first().copied().unwrap_or(0.0);
    assert!(
        (video_first - audio_first).abs() < 0.15,
        "{mode} {case}: A/V start out of sync (video {video_first:.3}s, audio {audio_first:.3}s)"
    );
    if starts_at_zero {
        assert!(
            (video_first - source_first).abs() < 0.10,
            "{mode} {case}: first video frame {video_first:.3}s is not the source first frame {source_first:.3}s"
        );
    }
    Ok(())
}

/// Fast stream-copy cuts with B-frames, joined by the Rust MP4 joiner.
///
/// Builds a 60 s H.264/AAC file with a keyframe every 2 s (B-frames on, like
/// real footage), cuts it with `fast_segment_args` (input seeking, as the
/// exporter does), joins the fragments and requires a clean decode with a
/// duration close to the requested sum. Catches the old failure where output
/// seeking froze the first ~2 s of every range, and the join decoded a frame
/// backwards with non-monotonic dts.
#[test]
fn fast_copy_with_bframes_joins_cleanly() {
    let (Some(ffmpeg), Some(ffprobe)) = (tool("ffmpeg"), tool("ffprobe")) else {
        eprintln!("editor_join: no ffmpeg/ffprobe pair, skipping");
        return;
    };
    let dir = std::env::temp_dir().join(format!("glint-join-fast-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("scratch dir");
    let source = dir.join("source.mp4");
    if make_source(&ffmpeg, &dir, &source).is_err() {
        eprintln!("editor_join: no testsrc/libx264 in this ffmpeg, skipping");
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }

    let result: Result<(), String> = (|| {
        let frame_dur = probe_frame_duration(&ffprobe, &source)?;
        let source_video = probe_pts_list(&ffprobe, &source, "v:0")?;
        let source_first = source_video.first().copied().unwrap_or(0.0);
        for (case, ranges, want) in join_cases() {
            let plan =
                export::prepare_job(&ffprobe, &source, &ranges, export::CutMode::Fast, Some(0))?;
            assert_eq!(
                plan.mode,
                export::CutMode::Fast,
                "fast cut fell back to precise"
            );
            let mut raws = Vec::new();
            for (index, segment) in plan.segments.iter().enumerate() {
                let out = dir.join(format!("fast-{case}-{index}.mp4"));
                let args = export::fast_segment_args(
                    &plan.input,
                    segment.start,
                    segment.end - segment.start,
                    plan.audio,
                    false,
                    true,
                    &out,
                );
                run(&ffmpeg, &args, &dir)?;
                raws.push(std::fs::read(&out).map_err(|_| "segment went missing".to_string())?);
            }
            let target = dir.join(format!("fast-joined-{case}.mp4"));
            if raws.len() == 1 {
                std::fs::write(&target, &raws[0])
                    .map_err(|_| "couldn't write the join".to_string())?;
            } else {
                assert!(plan.fragmented);
                let joined = mp4join::join_fragmented(&raws)?;
                std::fs::write(&target, &joined)
                    .map_err(|_| "couldn't write the join".to_string())?;
            }
            // Fast cuts start up to one GOP early and end up to one GOP late
            // per piece; three pieces may run a few seconds past the sum.
            check_join(
                &ffmpeg,
                &ffprobe,
                &dir,
                "fast",
                case,
                &target,
                want,
                frame_dur,
                source_first,
                ranges[0].start == 0.0,
                4.0,
            )?;
        }
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(result.is_ok(), "{result:?}");
}

/// Precise re-encoded cuts with B-frames, joined by the Rust MP4 joiner.
///
/// Same 60 s H.264/AAC source and ranges as the fast test, cut with
/// `precise_segment_args` and joined the same way. Re-encoded pieces carry
/// no stream-copy overhang, so the join must land within half a second of
/// the kept duration with video and audio aligned.
#[test]
fn precise_with_bframes_joins_cleanly() {
    let (Some(ffmpeg), Some(ffprobe)) = (tool("ffmpeg"), tool("ffprobe")) else {
        eprintln!("editor_join: no ffmpeg/ffprobe pair, skipping");
        return;
    };
    let dir = std::env::temp_dir().join(format!("glint-join-precise-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("scratch dir");
    let source = dir.join("source.mp4");
    if make_source(&ffmpeg, &dir, &source).is_err() {
        eprintln!("editor_join: no testsrc/libx264 in this ffmpeg, skipping");
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }

    let result: Result<(), String> = (|| {
        let frame_dur = probe_frame_duration(&ffprobe, &source)?;
        let source_video = probe_pts_list(&ffprobe, &source, "v:0")?;
        let source_first = source_video.first().copied().unwrap_or(0.0);
        for (case, ranges, want) in join_cases() {
            let plan = export::prepare_job(
                &ffprobe,
                &source,
                &ranges,
                export::CutMode::Precise,
                Some(0),
            )?;
            let mut raws = Vec::new();
            for (index, segment) in plan.segments.iter().enumerate() {
                let out = dir.join(format!("precise-{case}-{index}.mp4"));
                let args = export::precise_segment_args(
                    &plan.input,
                    segment.start,
                    segment.end - segment.start,
                    plan.audio,
                    "libx264",
                    plan.deinterlace,
                    true,
                    &out,
                );
                run(&ffmpeg, &args, &dir)?;
                raws.push(std::fs::read(&out).map_err(|_| "segment went missing".to_string())?);
            }
            let target = dir.join(format!("precise-joined-{case}.mp4"));
            if raws.len() == 1 {
                std::fs::write(&target, &raws[0])
                    .map_err(|_| "couldn't write the join".to_string())?;
            } else {
                assert!(plan.fragmented);
                let joined = mp4join::join_fragmented(&raws)?;
                std::fs::write(&target, &joined)
                    .map_err(|_| "couldn't write the join".to_string())?;
            }
            check_join(
                &ffmpeg,
                &ffprobe,
                &dir,
                "precise",
                case,
                &target,
                want,
                frame_dur,
                source_first,
                ranges[0].start == 0.0,
                0.5,
            )?;
        }
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(result.is_ok(), "{result:?}");
}
