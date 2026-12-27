//! Edit mode backend: filmstrip thumbnails and clip export.
//!
//! The original file is never modified; exports always write a new file next
//! to it. Every command only touches the registered open media file.

pub mod export;
pub mod filmstrip;
pub mod mp4join;
pub mod naming;
pub mod preview;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::commands::AppState;
use crate::ffmpeg::args::video_encoder;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    pub job_id: String,
    pub percent: f64,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug)]
struct ActiveExport {
    cancel: Arc<AtomicBool>,
}

/// One export at a time; the flag cancels the running ffmpeg.
#[derive(Debug, Default, Clone)]
pub struct EditorState {
    active: Arc<Mutex<Option<ActiveExport>>>,
    strips: Arc<filmstrip::StripCache>,
    previews: Arc<preview::PreviewCache>,
}

fn missing_ffmpeg() -> String {
    "Glint's FFmpeg is missing. Reinstall Glint to export clips.".into()
}

/// A strip of `count` JPEG frames across the open video, as base64 JPEGs.
/// Editing still works when this fails; the timeline keeps its placeholder.
#[tauri::command]
pub async fn editor_filmstrip(
    state: State<'_, AppState>,
    editor: State<'_, EditorState>,
    path: String,
    count: usize,
) -> Result<Vec<String>, String> {
    let media = state.media.clone();
    let tools = state.tools.clone();
    let (Some(file), Some(ffmpeg), Some(ffprobe)) = (
        media.registered_path(Path::new(&path)),
        tools.ffmpeg.clone(),
        tools.ffprobe.clone(),
    ) else {
        if media.registered_path(Path::new(&path)).is_none() {
            return Err("Open the video first.".into());
        }
        return Err(missing_ffmpeg());
    };
    let count = filmstrip::clamp_count(count);
    let version = filmstrip::file_version(&file).unwrap_or((0, 0));
    let key = filmstrip::cache_key(&file, version.0, version.1, count);
    if let Some(hit) = editor.strips.get(&key) {
        return Ok(hit);
    }
    let strips = editor.strips.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let probe = crate::ffmpeg::probe::run(&ffprobe, &file)?;
        if probe.video.is_none() {
            return Err("That file has no video to show.".to_string());
        }
        let args = filmstrip::filmstrip_args(&file, probe.duration, count);
        let stream = filmstrip::run_ffmpeg(&ffmpeg, &args)?;
        let mut frames = filmstrip::split_jpegs(&stream);
        if frames.is_empty() {
            return Err("Couldn't read frames from that video.".to_string());
        }
        frames.truncate(count);
        // Fewer frames than asked: repeat the last one so the strip is full.
        while frames.len() < count {
            if let Some(last) = frames.last().cloned() {
                frames.push(last);
            } else {
                break;
            }
        }
        let encoded: Vec<String> = frames
            .iter()
            .map(|frame| base64::engine::general_purpose::STANDARD.encode(frame))
            .collect();
        strips.put(key, encoded.clone());
        Ok(encoded)
    })
    .await
    .map_err(|_| "Couldn't read frames from that video.".to_string())?
}

/// Small preview frames across the whole file (base64 JPEGs in time order,
/// `interval` seconds apart), so a playhead drag can show the nearest
/// picture at once instead of seeking the real video on every move.
/// Editing still works when this fails; drags keep their seek preview.
#[tauri::command]
pub async fn editor_preview_frames(
    state: State<'_, AppState>,
    editor: State<'_, EditorState>,
    path: String,
) -> Result<preview::PreviewFrames, String> {
    let media = state.media.clone();
    let tools = state.tools.clone();
    let (Some(file), Some(ffmpeg), Some(ffprobe)) = (
        media.registered_path(Path::new(&path)),
        tools.ffmpeg.clone(),
        tools.ffprobe.clone(),
    ) else {
        if media.registered_path(Path::new(&path)).is_none() {
            return Err("Open the video first.".into());
        }
        return Err(missing_ffmpeg());
    };
    let version = filmstrip::file_version(&file).unwrap_or((0, 0));
    let key = preview::preview_cache_key(&file, version.0, version.1);
    if let Some(hit) = editor.previews.get(&key) {
        return Ok(hit);
    }
    let previews = editor.previews.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // One generation per file version: later callers for the same file
        // wait on the running one instead of starting a second ffmpeg.
        let slot = match previews.begin(&key) {
            preview::PreviewAcquire::Cached(hit) => return Ok(hit),
            preview::PreviewAcquire::Follower(slot) => return slot.wait(),
            preview::PreviewAcquire::Leader(slot) => slot,
        };
        let result = (|| {
            let probe = crate::ffmpeg::probe::run(&ffprobe, &file)?;
            if probe.video.is_none() {
                return Err("That file has no video to show.".to_string());
            }
            let interval = preview::preview_interval(probe.duration);
            let args = preview::preview_args(&file, probe.duration);
            let stream =
                filmstrip::run_ffmpeg_with_timeout(&ffmpeg, &args, preview::PREVIEW_TIMEOUT)?;
            let mut frames = filmstrip::split_jpegs(&stream);
            if frames.is_empty() {
                return Err("Couldn't read frames from that video.".to_string());
            }
            frames.truncate(preview::preview_count(probe.duration, interval));
            let encoded: Vec<String> = frames
                .iter()
                .map(|frame| base64::engine::general_purpose::STANDARD.encode(frame))
                .collect();
            Ok(preview::PreviewFrames {
                frames: encoded,
                interval,
            })
        })();
        previews.finish(&key, &slot, result.clone());
        result
    })
    .await
    .map_err(|_| "Couldn't read frames from that video.".to_string())?
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSegmentDto {
    pub start: f64,
    pub end: f64,
}

/// Starts an export and returns its job id; progress arrives as
/// `editor-export-progress` events. Only one export runs at a time.
#[tauri::command]
pub async fn editor_export(
    app: AppHandle,
    state: State<'_, AppState>,
    editor: State<'_, EditorState>,
    path: String,
    segments: Vec<ExportSegmentDto>,
    mode: String,
    audio_track: Option<usize>,
) -> Result<String, String> {
    let mode = export::CutMode::parse(&mode)?;
    let mut ranges = Vec::with_capacity(segments.len());
    for segment in &segments {
        ranges.push(export::Segment {
            start: segment.start,
            end: segment.end,
        });
    }
    export::check_shape(&ranges)?;
    let Some(file) = state.media.registered_path(Path::new(&path)) else {
        return Err("Open the video first.".into());
    };
    let (Some(ffmpeg), Some(ffprobe)) = (state.tools.ffmpeg.clone(), state.tools.ffprobe.clone())
    else {
        return Err(missing_ffmpeg());
    };
    let job_id = uuid::Uuid::new_v4().simple().to_string();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = editor.active.lock().expect("editor state");
        if active.is_some() {
            return Err("An export is already running.".into());
        }
        active.replace(ActiveExport {
            cancel: cancel.clone(),
        });
    }
    let editor_handle = editor.inner().clone();
    let worker_id = job_id.clone();
    std::thread::Builder::new()
        .name("glint-export".into())
        .spawn(move || {
            run_export(
                app,
                &editor_handle,
                ffmpeg,
                ffprobe,
                file,
                ranges,
                mode,
                audio_track,
                worker_id,
                cancel,
            );
        })
        .map_err(|_| "Couldn't start the export.".to_string())?;
    Ok(job_id)
}

#[allow(clippy::too_many_arguments)]
fn run_export(
    app: AppHandle,
    editor: &EditorState,
    ffmpeg: PathBuf,
    ffprobe: PathBuf,
    file: PathBuf,
    ranges: Vec<export::Segment>,
    mode: export::CutMode,
    audio_track: Option<usize>,
    job_id: String,
    cancel: Arc<AtomicBool>,
) {
    let emit = |percent: f64, state: &str, output_path: Option<String>, message: Option<String>| {
        let _ = app.emit(
            "editor-export-progress",
            ExportProgress {
                job_id: job_id.clone(),
                percent,
                state: state.to_string(),
                output_path,
                message,
            },
        );
    };
    emit(1.0, "running", None, None);
    let outcome = export_blocking(
        &ffmpeg,
        &ffprobe,
        &file,
        &ranges,
        mode,
        audio_track,
        &job_id,
        &cancel,
        |percent| {
            emit(percent.max(1.0), "running", None, None);
        },
    );
    match outcome {
        Ok((target, fallback)) => {
            let mut message = format!("Saved {}", display_name(&target));
            if fallback {
                message.push_str(" (precise cut)");
            }
            emit(
                100.0,
                "done",
                Some(target.to_string_lossy().into_owned()),
                Some(message),
            );
        }
        Err(err) if err == "canceled" => {
            emit(0.0, "canceled", None, Some("Export canceled.".into()));
        }
        Err(err) => {
            emit(0.0, "error", None, Some(err));
        }
    }
    editor.active.lock().expect("editor state").take();
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("clip.mp4")
        .to_string()
}

#[allow(clippy::too_many_arguments)]
fn export_blocking(
    ffmpeg: &Path,
    ffprobe: &Path,
    file: &Path,
    ranges: &[export::Segment],
    mode: export::CutMode,
    audio_track: Option<usize>,
    job_id: &str,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(f64),
) -> Result<(PathBuf, bool), String> {
    if cancel.load(Ordering::Relaxed) {
        return Err("canceled".into());
    }
    if !file.is_file() {
        return Err("That video is gone.".into());
    }
    let plan = export::prepare_job(ffprobe, file, ranges, mode, audio_track)?;
    let encoder = video_encoder();
    let dir = plan.target.parent().unwrap_or_else(|| Path::new("."));
    // `Drop` removes every temp, so errors, cancels and panics below never
    // leave fragments behind; success paths just return and let it sweep the
    // (already moved-away) leftovers.
    let mut temps = TempFiles { paths: Vec::new() };
    let mut done_before = 0.0;
    let mut raws: Vec<Vec<u8>> = Vec::new();
    for (index, segment) in plan.segments.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err("canceled".into());
        }
        let len = segment.end - segment.start;
        let temp = export::temp_for(dir, job_id, index);
        temps.push(temp.clone());
        let args = match plan.mode {
            export::CutMode::Fast => export::fast_segment_args(
                &plan.input,
                segment.start,
                len,
                plan.audio,
                plan.hevc_tag,
                plan.fragmented,
                &temp,
            ),
            export::CutMode::Precise => export::precise_segment_args(
                &plan.input,
                segment.start,
                len,
                plan.audio,
                &encoder,
                plan.deinterlace,
                plan.fragmented,
                &temp,
            ),
        };
        export::run_segment(
            ffmpeg,
            &args,
            len,
            done_before,
            plan.total_len,
            cancel,
            &mut on_progress,
        )?;
        done_before += len;
        if plan.fragmented {
            // Read early so a later failure can't leave fragments behind.
            let bytes =
                std::fs::read(&temp).map_err(|_| "Couldn't export the clip.".to_string())?;
            raws.push(bytes);
        }
    }
    // Join stays below 100: only the final "done" event reports 100.
    on_progress(96.0);
    if cancel.load(Ordering::Relaxed) {
        return Err("canceled".into());
    }
    let filename = plan
        .input
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "Couldn't save the clip there.".to_string())?;
    let target = if plan.fragmented {
        // The join holds every segment in memory; re-check the flag around
        // it so a cancel during a long join still stops before persisting.
        let joined = mp4join::join_fragmented(&raws)?;
        if cancel.load(Ordering::Relaxed) {
            return Err("canceled".into());
        }
        let joined_temp = dir.join(format!(".glint-export-{job_id}-joined.mp4"));
        std::fs::write(&joined_temp, &joined).map_err(|_| {
            "Couldn't save the clip next to the video. The folder may be read-only.".to_string()
        })?;
        temps.push(joined_temp.clone());
        if cancel.load(Ordering::Relaxed) {
            return Err("canceled".into());
        }
        persist_until_free(dir, filename, &joined_temp, plan.target.clone(), cancel)?
    } else if let Some(first) = temps.paths.first().cloned() {
        persist_until_free(dir, filename, &first, plan.target.clone(), cancel)?
    } else {
        return Err("Couldn't export the clip.".into());
    };
    on_progress(98.0);
    Ok((target, plan.precise_fallback))
}

/// Claims `first` for `src`, retrying with the next free name when another
/// export (or the user) took it after planning. Never overwrites: see
/// [`naming::persist_noclobber`].
fn persist_until_free(
    dir: &Path,
    filename: &str,
    src: &Path,
    first: PathBuf,
    cancel: &AtomicBool,
) -> Result<PathBuf, String> {
    let mut target = first;
    // Bound the retries: each pass either persists or finds a free name, so
    // this only spins under a pathological create/delete race next door.
    for _ in 0..10_000 {
        if cancel.load(Ordering::Relaxed) {
            return Err("canceled".into());
        }
        match naming::persist_noclobber(src, &target) {
            Ok(()) => return Ok(target),
            Err(err) if err == "That clip name is taken." => {
                target = naming::first_free_name(dir, filename, |p| p.exists())?;
            }
            Err(err) => return Err(err),
        }
    }
    Err("Too many clips next to that video already.".into())
}

/// Owns an export's temp files; `Drop` deletes them, so error, cancel and
/// panic paths need no per-site cleanup.
struct TempFiles {
    paths: Vec<PathBuf>,
}

impl TempFiles {
    fn push(&mut self, path: PathBuf) {
        self.paths.push(path);
    }
}

impl Drop for TempFiles {
    fn drop(&mut self) {
        remove_temps(&self.paths);
    }
}

fn remove_temps(temps: &[PathBuf]) {
    for temp in temps {
        let _ = std::fs::remove_file(temp);
    }
}

/// Stops the running export; its temp files go and the original is untouched.
#[tauri::command]
pub async fn editor_cancel_export(editor: State<'_, EditorState>) -> Result<(), String> {
    let active = editor.active.lock().expect("editor state");
    if let Some(job) = active.as_ref() {
        job.cancel.store(true, Ordering::Relaxed);
        Ok(())
    } else {
        Err("No export is running.".into())
    }
}
