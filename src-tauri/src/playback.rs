//! How an opened file plays: natively in the webview, or streamed through
//! ffmpeg. Kept free of Tauri so it can be tested on its own.

use std::path::Path;

use base64::Engine as _;
use serde::Serialize;

use crate::ffmpeg::Tools;
use crate::ffmpeg::args::{TIMESTAMP_PAD, thumbnail_args};
use crate::ffmpeg::plan::{
    Mode, Plan, Unsupported, VideoAction, dropped_audio, native_audio_stream, plan,
    plan_with_audio, transcode, transcode_with_audio, unsupported,
};
use crate::ffmpeg::probe::{self, Probe};
use crate::ffmpeg::process;
use crate::ffmpeg::subs;
use crate::media_server::MediaServer;

/// A fragmented-MP4 stream for the MSE player.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreamDto {
    /// Base URL; the player adds `?t=<seconds>`.
    pub url: String,
    /// `native` never appears here; one of `audio`, `remux`, `video`.
    pub mode: String,
    pub duration: f64,
    /// Seconds to subtract from stream timestamps to get the player's time
    /// (the file's start time plus ffmpeg's `-output_ts_offset` pad).
    pub time_offset: f64,
    pub has_video: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackDto {
    pub mode: String,
    /// Set when `mode` isn't `native`.
    pub stream: Option<StreamDto>,
    /// For native files: the ffmpeg remux to fall back on if the webview
    /// fails to play it after all.
    pub fallback: Option<StreamDto>,
    /// For HEVC: the same file with the video converted to H.264, for PCs
    /// that can't decode HEVC.
    pub transcode: Option<StreamDto>,
    /// Set when Glint can't decode the file at all; the player says so
    /// instead of trying (and failing with a generic error).
    pub unsupported: Option<UnsupportedDto>,
    /// A video whose audio Glint can't decode plays silently; this is the
    /// codec it left out.
    pub dropped_audio: Option<String>,
    /// Every audio stream in the file, in `-map 0:a:<index>` order.
    pub audio_tracks: Vec<AudioTrackDto>,
    /// The audio stream this playback uses (an index into `audio_tracks`).
    pub audio_track: Option<usize>,
    /// Every subtitle stream inside the file, in `-map 0:s:<index>` order.
    pub subtitle_tracks: Vec<SubtitleTrackDto>,
    /// Every chapter stream inside the file.
    pub chapter_tracks: Vec<ChapterDto>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrackDto {
    pub index: usize,
    pub codec: String,
    pub channels: u32,
    pub language: Option<String>,
    pub title: Option<String>,
    pub default: bool,
    /// Glint can play it (copy or convert).
    pub playable: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrackDto {
    pub index: usize,
    pub codec: String,
    /// `text`, `image` or `other`.
    pub kind: String,
    pub language: Option<String>,
    pub title: Option<String>,
    pub default: bool,
    pub forced: bool,
    /// Glint can turn it into WebVTT (text, and the bundled ffmpeg decodes it).
    pub supported: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChapterDto {
    pub start_time: f64,
    pub title: Option<String>,
}

/// How to play the file with another audio track, from `select_audio_track`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AudioChoiceDto {
    /// `native` means: play the file directly again (`stream` is null).
    pub mode: String,
    pub stream: Option<StreamDto>,
    pub fallback: Option<StreamDto>,
    pub transcode: Option<StreamDto>,
    pub audio_track: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UnsupportedDto {
    /// `audio` or `video`.
    pub kind: String,
    /// ffmpeg's codec name, e.g. `adpcm_yamaha`.
    pub codec: String,
}

impl From<Unsupported> for UnsupportedDto {
    fn from(value: Unsupported) -> Self {
        match value {
            Unsupported::Audio { codec } => Self {
                kind: "audio".into(),
                codec,
            },
            Unsupported::Video { codec } => Self {
                kind: "video".into(),
                codec,
            },
        }
    }
}

impl PlaybackDto {
    pub fn native() -> Self {
        Self {
            mode: Mode::Native.as_str().into(),
            stream: None,
            fallback: None,
            transcode: None,
            unsupported: None,
            dropped_audio: None,
            audio_tracks: Vec::new(),
            audio_track: None,
            subtitle_tracks: Vec::new(),
            chapter_tracks: Vec::new(),
        }
    }
}

fn audio_tracks(probe: &Probe) -> Vec<AudioTrackDto> {
    probe
        .audio
        .iter()
        .enumerate()
        .map(|(index, a)| AudioTrackDto {
            index,
            codec: a.codec.clone(),
            channels: a.channels,
            language: a.language.clone(),
            title: a.title.clone(),
            default: a.default,
            playable: plan_with_audio(probe, index).is_some(),
        })
        .collect()
}

fn subtitle_tracks(tools: &Tools, probe: &Probe) -> Vec<SubtitleTrackDto> {
    if probe.subtitles.is_empty() {
        return Vec::new();
    }
    let decoders = tools.subtitle_decoders();
    probe
        .subtitles
        .iter()
        .enumerate()
        .map(|(index, s)| SubtitleTrackDto {
            index,
            codec: s.codec.clone(),
            kind: s.kind.as_str().into(),
            language: s.language.clone(),
            title: s.title.clone(),
            default: s.default,
            forced: s.forced,
            supported: subs::extractable(s, decoders),
        })
        .collect()
}

fn chapter_tracks(probe: &Probe) -> Vec<ChapterDto> {
    probe
        .chapters
        .iter()
        .map(|chapter| ChapterDto {
            start_time: chapter.start_time,
            title: chapter.title.clone(),
        })
        .collect()
}

/// Adds the file's tracks, and which audio track `mode` plays, to a decision.
fn with_tracks(
    mut dto: PlaybackDto,
    tools: &Tools,
    probe: &Probe,
    plan: Option<&Plan>,
) -> PlaybackDto {
    dto.audio_tracks = audio_tracks(probe);
    dto.subtitle_tracks = subtitle_tracks(tools, probe);
    dto.chapter_tracks = chapter_tracks(probe);
    dto.audio_track = if probe.audio.is_empty() {
        None
    } else if dto.mode == Mode::Native.as_str() {
        native_audio_stream(probe)
    } else {
        plan.and_then(|p| p.audio).map(|a| a.stream)
    };
    dto
}

fn stream_dto(media: &MediaServer, path: &Path, probe: &Probe, plan: Plan) -> Option<StreamDto> {
    let url = media.register_stream(path, plan).ok()?;
    Some(StreamDto {
        url,
        mode: plan.mode.as_str().into(),
        duration: probe.duration,
        time_offset: probe.start_time + TIMESTAMP_PAD,
        has_video: !matches!(plan.video, VideoAction::None),
    })
}

/// Probes `path` and decides. Without ffmpeg, or if probing fails, the file
/// is handed to the webview as before. Blocking.
pub fn decide(media: &MediaServer, tools: &Tools, path: &Path) -> PlaybackDto {
    let Some(ffprobe) = tools.ffprobe.as_ref() else {
        return PlaybackDto::native();
    };
    if tools.ffmpeg.is_none() {
        return PlaybackDto::native();
    }
    let Ok(probe) = probe::run(ffprobe, path) else {
        return PlaybackDto::native();
    };
    let chosen = plan(&probe, false);
    let dto = decide_with(media, path, &probe, chosen);
    with_tracks(dto, tools, &probe, Some(&chosen))
}

/// Whether Home may play a hover preview of `path` in the webview.
///
/// ffprobe rules out HEVC and files the webview can't open itself. When it
/// can't answer (missing, or it fails on an odd file), the extension decides:
/// the webview already decoded this file for its thumbnail, and a preview that
/// fails to play just falls back to the still thumbnail.
pub fn can_preview(tools: &Tools, path: &Path) -> bool {
    let probe = tools
        .ffprobe
        .as_deref()
        .and_then(|ffprobe| probe::run(ffprobe, path).ok());
    match probe {
        Some(probe) => previewable(&probe),
        None => previewable_by_extension(path),
    }
}

fn previewable_by_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ["mp4", "m4v", "webm"]
                .iter()
                .any(|known| ext.eq_ignore_ascii_case(known))
        })
}

fn previewable(probe: &Probe) -> bool {
    probe
        .video
        .as_ref()
        .is_some_and(|video| video.codec != "hevc")
        && plan(probe, false).mode == Mode::Native
}

fn decide_with(media: &MediaServer, path: &Path, probe: &Probe, chosen: Plan) -> PlaybackDto {
    if chosen.mode == Mode::Native {
        // If the webview fails after all, the stream that replaces it keeps
        // the audio track the webview was playing (the one reported).
        let native = native_audio_stream(probe);
        let fallback = native
            .and_then(|index| plan_with_audio(probe, index))
            .unwrap_or_else(|| plan(probe, true));
        let transcode = match native {
            Some(index) => transcode_with_audio(probe, index),
            None => transcode(probe),
        };
        return PlaybackDto {
            mode: Mode::Native.as_str().into(),
            fallback: stream_dto(media, path, probe, fallback),
            transcode: transcode.and_then(|plan| stream_dto(media, path, probe, plan)),
            ..PlaybackDto::native()
        };
    }
    let transcode = transcode(probe).and_then(|plan| stream_dto(media, path, probe, plan));
    if let Some(reason) = unsupported(probe, &chosen) {
        return PlaybackDto {
            mode: chosen.mode.as_str().into(),
            unsupported: Some(reason.into()),
            ..PlaybackDto::native()
        };
    }
    match stream_dto(media, path, probe, chosen) {
        Some(stream) => PlaybackDto {
            mode: stream.mode.clone(),
            stream: Some(stream),
            transcode,
            dropped_audio: dropped_audio(probe, &chosen),
            ..PlaybackDto::native()
        },
        None => PlaybackDto::native(),
    }
}

/// How to play `path` with audio stream `index` instead. A file the webview
/// plays itself goes back to that when `index` is the stream it plays anyway;
/// any other track streams through ffmpeg with the video copied when possible.
/// Blocking (runs ffprobe).
pub fn choose_audio(
    media: &MediaServer,
    tools: &Tools,
    path: &Path,
    index: usize,
) -> Result<AudioChoiceDto, String> {
    let (Some(ffprobe), Some(_)) = (tools.ffprobe.as_ref(), tools.ffmpeg.as_ref()) else {
        return Err("Glint's FFmpeg is missing. Reinstall Glint to switch audio tracks.".into());
    };
    let probe = probe::run(ffprobe, path)?;
    choose_audio_for(media, path, &probe, index)
}

fn choose_audio_for(
    media: &MediaServer,
    path: &Path,
    probe: &Probe,
    index: usize,
) -> Result<AudioChoiceDto, String> {
    const CANT: &str = "Glint can't play that audio track.";
    let base = plan(probe, false);
    if base.mode == Mode::Native && native_audio_stream(probe) == Some(index) {
        return Ok(AudioChoiceDto {
            mode: Mode::Native.as_str().into(),
            stream: None,
            fallback: plan_with_audio(probe, index)
                .and_then(|plan| stream_dto(media, path, probe, plan)),
            transcode: transcode_with_audio(probe, index)
                .and_then(|plan| stream_dto(media, path, probe, plan)),
            audio_track: index,
        });
    }
    let chosen = plan_with_audio(probe, index).ok_or_else(|| CANT.to_string())?;
    if unsupported(probe, &chosen).is_some() {
        return Err(CANT.into());
    }
    let stream = stream_dto(media, path, probe, chosen).ok_or_else(|| CANT.to_string())?;
    Ok(AudioChoiceDto {
        mode: stream.mode.clone(),
        stream: Some(stream),
        fallback: None,
        transcode: transcode_with_audio(probe, index)
            .and_then(|plan| stream_dto(media, path, probe, plan)),
        audio_track: index,
    })
}

/// Same spot the webview grabber uses: about 10% in.
fn frame_time(duration: f64) -> f64 {
    if !duration.is_finite() || duration <= 0.0 {
        return 0.0;
    }
    let target = duration * 0.1;
    let floor = (duration / 2.0).min(1.0);
    let ceiling = (duration - 0.25).max(0.0);
    target.max(floor).min(ceiling)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameDto {
    pub data_url: String,
    pub duration: f64,
}

/// A Home thumbnail through ffmpeg, for files the webview can't decode.
pub fn grab_frame(tools: &Tools, path: &Path) -> Result<FrameDto, String> {
    let (Some(ffmpeg), Some(ffprobe)) = (tools.ffmpeg.as_ref(), tools.ffprobe.as_ref()) else {
        return Err("FFmpeg isn't available.".into());
    };
    let probe = probe::run(ffprobe, path)?;
    if probe.video.is_none() {
        return Err("No video track.".into());
    }
    let child = process::std_command(ffmpeg)
        .args(thumbnail_args(path, frame_time(probe.duration)))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|err| format!("Couldn't start ffmpeg: {err}"))?;
    process::adopt_std(&child);
    let output = child
        .wait_with_output()
        .map_err(|err| format!("ffmpeg failed: {err}"))?;
    if !output.status.success() || output.stdout.is_empty() {
        return Err("ffmpeg couldn't read a frame.".into());
    }
    Ok(FrameDto {
        data_url: format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&output.stdout)
        ),
        duration: probe.duration,
    })
}

#[cfg(test)]
mod tests {
    use super::frame_time;
    use super::*;
    use crate::ffmpeg::probe::{AudioStream, SubtitleKind, SubtitleStream, VideoStream};

    fn probe(format: &str, video: &str, audio: &[(&str, u32)]) -> Probe {
        Probe {
            format_name: format.into(),
            duration: 60.0,
            start_time: 0.0,
            video: Some(VideoStream {
                codec: video.into(),
                pix_fmt: "yuv420p".into(),
                width: 640,
                height: 360,
                interlaced: false,
                decodable: true,
            }),
            audio: audio
                .iter()
                .enumerate()
                .map(|(i, (codec, channels))| AudioStream {
                    codec: (*codec).into(),
                    channels: *channels,
                    language: Some(if i == 0 { "eng" } else { "ara" }.into()),
                    title: None,
                    default: i == 0,
                    decodable: *codec != "adpcm_yamaha",
                })
                .collect(),
            subtitles: vec![],
            chapters: vec![],
        }
    }

    #[test]
    fn home_preview_requires_a_video_playable_without_ffmpeg_or_hevc() {
        let mp4 = "mov,mp4,m4a,3gp,3g2,mj2";
        assert!(previewable(&probe(mp4, "h264", &[("aac", 2)])));
        assert!(previewable(&probe("matroska,webm", "vp9", &[("opus", 2)])));
        assert!(!previewable(&probe(mp4, "hevc", &[("aac", 2)])));
        assert!(!previewable(&probe(mp4, "h264", &[("ac3", 2)])));
        assert!(!previewable(&probe("avi", "h264", &[])));
        let mut audio_only = probe(mp4, "h264", &[("aac", 2)]);
        audio_only.video = None;
        assert!(!previewable(&audio_only));
    }

    #[test]
    fn home_preview_without_ffprobe_goes_by_extension() {
        let no_tools = Tools::new(None, None);
        assert!(can_preview(
            &no_tools,
            Path::new("C:/Videos/Screen Recording.MP4")
        ));
        assert!(can_preview(&no_tools, Path::new("a.m4v")));
        assert!(can_preview(&no_tools, Path::new("a.webm")));
        assert!(!can_preview(&no_tools, Path::new("a.mkv")));
        assert!(!can_preview(&no_tools, Path::new("a.avi")));
        assert!(!can_preview(&no_tools, Path::new("noext")));
        // An ffprobe that can't run counts as unavailable, not as "no".
        let broken = Tools::new(None, Some(std::path::PathBuf::from("/nonexistent/ffprobe")));
        assert!(can_preview(&broken, Path::new("clip.mp4")));
        assert!(!can_preview(&broken, Path::new("clip.mkv")));
    }

    fn server_and_file() -> (MediaServer, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("glint-choice-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("movie.mp4");
        std::fs::write(&file, b"not really a video").unwrap();
        // The stream route only needs a path here; nothing is played.
        let server = MediaServer::start_with(Some(file.clone())).unwrap();
        (server, file)
    }

    #[test]
    fn the_first_track_of_a_native_file_stays_native() {
        let (server, file) = server_and_file();
        let p = probe("mov,mp4,m4a,3gp,3g2,mj2", "h264", &[("aac", 2), ("aac", 2)]);
        let choice = choose_audio_for(&server, &file, &p, 0).unwrap();
        assert_eq!(choice.mode, "native");
        assert!(choice.stream.is_none());
        assert!(choice.fallback.is_some());
        assert_eq!(choice.audio_track, 0);
    }

    /// An MP4 whose second track is the enabled one: the webview plays that,
    /// and the stream that replaces it if it fails keeps it too.
    #[test]
    fn the_fallback_keeps_the_track_the_webview_plays() {
        let (server, file) = server_and_file();
        let mut p = probe("mov,mp4,m4a,3gp,3g2,mj2", "h264", &[("aac", 2), ("aac", 2)]);
        p.audio[0].default = false;
        p.audio[1].default = true;
        let dto = with_tracks(
            decide_with(&server, &file, &p, plan(&p, false)),
            &Tools::new(None, None),
            &p,
            None,
        );
        assert_eq!(dto.mode, "native");
        assert_eq!(dto.audio_track, Some(1));
        let native = choose_audio_for(&server, &file, &p, 1).unwrap();
        assert_eq!(native.mode, "native");
        assert_eq!(dto.fallback.unwrap().url, native.fallback.unwrap().url);
        let other = choose_audio_for(&server, &file, &p, 0).unwrap();
        assert!(other.stream.is_some());

        // Matroska ignores the default flag: the webview plays the first track.
        let mut mkv = probe("matroska,webm", "h264", &[("aac", 2), ("aac", 2)]);
        mkv.audio[0].default = false;
        mkv.audio[1].default = true;
        let tools = Tools::new(None, None);
        let dto = with_tracks(
            decide_with(&server, &file, &mkv, plan(&mkv, false)),
            &tools,
            &mkv,
            None,
        );
        assert_eq!(dto.audio_track, Some(0));
        let first = choose_audio_for(&server, &file, &mkv, 0).unwrap();
        assert_eq!(dto.fallback.unwrap().url, first.fallback.unwrap().url);
        assert_eq!(dto.transcode.map(|t| t.url), first.transcode.map(|t| t.url));
    }

    #[test]
    fn another_track_streams_with_its_own_url() {
        let (server, file) = server_and_file();
        let p = probe("mov,mp4,m4a,3gp,3g2,mj2", "h264", &[("aac", 2), ("ac3", 6)]);
        let first = choose_audio_for(&server, &file, &p, 0).unwrap();
        let second = choose_audio_for(&server, &file, &p, 1).unwrap();
        let stream = second.stream.unwrap();
        assert_eq!(stream.mode, "audio");
        assert_ne!(Some(stream.url.clone()), first.fallback.map(|f| f.url));
        assert_eq!(second.audio_track, 1);
        // Asking again reuses the same registered stream.
        let again = choose_audio_for(&server, &file, &p, 1).unwrap();
        assert_eq!(again.stream.unwrap().url, stream.url);
    }

    #[test]
    fn an_unplayable_track_is_refused() {
        let (server, file) = server_and_file();
        let p = probe("matroska,webm", "h264", &[("aac", 2), ("adpcm_yamaha", 1)]);
        assert!(choose_audio_for(&server, &file, &p, 1).is_err());
        assert!(choose_audio_for(&server, &file, &p, 7).is_err());
    }

    #[test]
    fn tracks_are_listed_with_what_glint_can_play() {
        let mut p = probe("matroska,webm", "h264", &[("aac", 2), ("adpcm_yamaha", 1)]);
        p.subtitles = vec![
            SubtitleStream {
                codec: "subrip".into(),
                language: Some("eng".into()),
                title: None,
                default: true,
                forced: false,
                kind: SubtitleKind::Text,
            },
            SubtitleStream {
                codec: "hdmv_pgs_subtitle".into(),
                language: None,
                title: None,
                default: false,
                forced: true,
                kind: SubtitleKind::Image,
            },
        ];
        let tools = Tools::new(None, None);
        let dto = with_tracks(PlaybackDto::native(), &tools, &p, None);
        assert_eq!(dto.audio_tracks.len(), 2);
        assert!(dto.audio_tracks[0].playable);
        assert!(!dto.audio_tracks[1].playable);
        assert_eq!(dto.audio_track, Some(0));
        assert_eq!(dto.subtitle_tracks.len(), 2);
        assert_eq!(dto.subtitle_tracks[1].kind, "image");
        assert!(dto.subtitle_tracks[1].forced);
        // No ffmpeg here, so nothing is extractable.
        assert!(!dto.subtitle_tracks[0].supported);
        let json = serde_json::to_value(&dto).unwrap();
        assert!(json["subtitleTracks"][0]["supported"].is_boolean());
        assert_eq!(json["audioTrack"], 0);
    }

    #[test]
    fn unsupported_is_camel_case_for_the_player() {
        use super::{PlaybackDto, UnsupportedDto};
        use crate::ffmpeg::plan::Unsupported;
        let mut dto = PlaybackDto::native();
        dto.unsupported = Some(UnsupportedDto::from(Unsupported::Audio {
            codec: "adpcm_yamaha".into(),
        }));
        dto.dropped_audio = Some("x".into());
        let json = serde_json::to_value(dto).unwrap();
        assert_eq!(
            json["unsupported"],
            serde_json::json!({ "kind": "audio", "codec": "adpcm_yamaha" })
        );
        assert_eq!(json["droppedAudio"], "x");
    }

    #[test]
    fn frame_time_matches_the_webview_grabber() {
        assert_eq!(frame_time(0.0), 0.0);
        assert_eq!(frame_time(100.0), 10.0);
        assert_eq!(frame_time(4.0), 1.0);
        assert!((frame_time(0.4) - 0.15).abs() < 1e-9);
    }
}
