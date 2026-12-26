//! `ffprobe -show_format -show_streams` as JSON, reduced to what playback needs.

use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;

#[derive(Debug, Clone, PartialEq)]
pub struct VideoStream {
    pub codec: String,
    pub pix_fmt: String,
    pub width: u32,
    pub height: u32,
    pub interlaced: bool,
    /// The bundled ffmpeg has a decoder for it (see [`has_decoder`]).
    pub decodable: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AudioStream {
    pub codec: String,
    pub channels: u32,
    pub language: Option<String>,
    pub title: Option<String>,
    pub default: bool,
    /// The bundled ffmpeg has a decoder for it (see [`has_decoder`]).
    pub decodable: bool,
}

/// Whether an embedded subtitle track can become WebVTT.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubtitleKind {
    /// SubRip, ASS/SSA, WebVTT, MP4 timed text: text Glint can show.
    Text,
    /// PGS, VobSub, DVB: pictures, which WebVTT can't carry.
    Image,
    /// Anything else (teletext, EIA-608 in a stream, unknown codecs).
    Other,
}

impl SubtitleKind {
    pub fn of(codec: &str) -> Self {
        match codec {
            "subrip" | "srt" | "ass" | "ssa" | "webvtt" | "mov_text" | "text" => Self::Text,
            "hdmv_pgs_subtitle" | "dvd_subtitle" | "dvb_subtitle" | "xsub" => Self::Image,
            _ => Self::Other,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Image => "image",
            Self::Other => "other",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SubtitleStream {
    pub codec: String,
    pub language: Option<String>,
    pub title: Option<String>,
    pub default: bool,
    /// Meant to show only foreign-language parts. Glint lists these but never
    /// turns one on by itself.
    pub forced: bool,
    pub kind: SubtitleKind,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ChapterStream {
    pub start_time: f64,
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Probe {
    /// ffprobe's demuxer list, e.g. `mov,mp4,m4a,3gp,3g2,mj2` or `matroska,webm`.
    pub format_name: String,
    pub duration: f64,
    pub start_time: f64,
    pub video: Option<VideoStream>,
    /// In file order, so index `n` is `-map 0:a:n`.
    pub audio: Vec<AudioStream>,
    pub subtitles: Vec<SubtitleStream>,
    pub chapters: Vec<ChapterStream>,
}

#[derive(Deserialize)]
struct RawProbe {
    #[serde(default)]
    streams: Vec<RawStream>,
    #[serde(default)]
    chapters: Vec<RawChapter>,
    format: Option<RawFormat>,
}

#[derive(Deserialize)]
struct RawFormat {
    format_name: Option<String>,
    duration: Option<String>,
    start_time: Option<String>,
}

#[derive(Deserialize)]
struct RawStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    pix_fmt: Option<String>,
    sample_fmt: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    channels: Option<u32>,
    field_order: Option<String>,
    duration: Option<String>,
    #[serde(default)]
    disposition: HashMap<String, i64>,
    #[serde(default)]
    tags: HashMap<String, String>,
}

#[derive(Deserialize)]
struct RawChapter {
    start_time: Option<String>,
    #[serde(default)]
    tags: HashMap<String, String>,
}

/// ffprobe only learns a stream's pixel or sample format by opening its
/// decoder, so a missing format means Glint's trimmed ffmpeg can't decode it
/// (an audio codec it wasn't built with, say). Copying the stream still works.
fn has_decoder(format: Option<&String>) -> bool {
    format.is_some_and(|f| !f.is_empty() && f != "unknown")
}

pub fn parse(json: &str) -> Result<Probe, String> {
    let raw: RawProbe =
        serde_json::from_str(json).map_err(|err| format!("Couldn't read the probe: {err}"))?;
    let format = raw.format;
    let number = |value: Option<&String>| {
        value
            .and_then(|text| text.parse::<f64>().ok())
            .filter(|n| n.is_finite())
    };
    let mut duration = format
        .as_ref()
        .and_then(|f| number(f.duration.as_ref()))
        .unwrap_or(0.0);
    let start_time = format
        .as_ref()
        .and_then(|f| number(f.start_time.as_ref()))
        .unwrap_or(0.0);
    let format_name = format
        .as_ref()
        .and_then(|f| f.format_name.clone())
        .unwrap_or_default();

    let mut video = None;
    let mut audio = Vec::new();
    let mut subtitles = Vec::new();
    let chapters = raw
        .chapters
        .into_iter()
        .filter_map(|chapter| {
            let start_time = number(chapter.start_time.as_ref())?;
            let title = chapter
                .tags
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case("title"))
                .map(|(_, value)| value.clone())
                .filter(|value| !value.is_empty());
            Some(ChapterStream { start_time, title })
        })
        .collect();
    for stream in raw.streams {
        let codec = stream.codec_name.clone().unwrap_or_default();
        let tag = |key: &str| {
            stream
                .tags
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(key))
                .map(|(_, v)| v.clone())
                .filter(|v| !v.is_empty() && v != "und")
        };
        match stream.codec_type.as_deref() {
            Some("video") => {
                // Cover art in MKV/MP4 shows up as a one-frame video stream.
                let cover = stream.disposition.get("attached_pic").copied().unwrap_or(0) != 0;
                if video.is_none() && !cover {
                    if duration <= 0.0 {
                        duration = number(stream.duration.as_ref()).unwrap_or(0.0);
                    }
                    let field = stream.field_order.clone().unwrap_or_default();
                    video = Some(VideoStream {
                        codec,
                        pix_fmt: stream.pix_fmt.clone().unwrap_or_default(),
                        width: stream.width.unwrap_or(0),
                        height: stream.height.unwrap_or(0),
                        interlaced: matches!(field.as_str(), "tt" | "bb" | "tb" | "bt"),
                        decodable: has_decoder(stream.pix_fmt.as_ref()),
                    });
                }
            }
            Some("audio") => audio.push(AudioStream {
                codec,
                channels: stream.channels.unwrap_or(2),
                language: tag("language"),
                title: tag("title"),
                default: stream.disposition.get("default").copied().unwrap_or(0) != 0,
                decodable: has_decoder(stream.sample_fmt.as_ref()),
            }),
            Some("subtitle") => {
                let flag = |name: &str| stream.disposition.get(name).copied().unwrap_or(0) != 0;
                subtitles.push(SubtitleStream {
                    kind: SubtitleKind::of(&codec),
                    default: flag("default"),
                    forced: flag("forced"),
                    codec,
                    language: tag("language"),
                    title: tag("title"),
                })
            }
            _ => {}
        }
    }
    Ok(Probe {
        format_name,
        duration,
        start_time,
        video,
        audio,
        subtitles,
        chapters,
    })
}

/// Runs ffprobe on `path`. Blocking; call it off the UI thread.
pub fn run(ffprobe: &Path, path: &Path) -> Result<Probe, String> {
    let child = super::process::std_command(ffprobe)
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            "-show_chapters",
        ])
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|err| format!("Couldn't start ffprobe: {err}"))?;
    super::process::adopt_std(&child);
    let output = child
        .wait_with_output()
        .map_err(|err| format!("ffprobe failed: {err}"))?;
    if !output.status.success() {
        return Err("ffprobe couldn't read that file.".into());
    }
    parse(&String::from_utf8_lossy(&output.stdout))
}

#[cfg(test)]
mod tests {
    use super::{SubtitleKind, parse};

    #[test]
    fn reads_streams_and_skips_cover_art() {
        let json = r#"{
          "streams": [
            {"index":0,"codec_type":"video","codec_name":"mjpeg","disposition":{"attached_pic":1}},
            {"index":1,"codec_type":"video","codec_name":"hevc","pix_fmt":"yuv420p10le","width":1920,"height":1080,"field_order":"progressive","disposition":{"default":1,"attached_pic":0}},
            {"index":2,"codec_type":"audio","codec_name":"dts","sample_fmt":"fltp","channels":6,"disposition":{"default":1},"tags":{"language":"eng","title":"Surround"}},
            {"index":3,"codec_type":"audio","codec_name":"aac","channels":2,"disposition":{"default":0},"tags":{"language":"und"}},
            {"index":4,"codec_type":"subtitle","codec_name":"subrip","tags":{"language":"ara"}}
          ],
          "format": {"format_name":"matroska,webm","duration":"5400.120000","start_time":"0.000000"}
        }"#;
        let probe = parse(json).unwrap();
        assert_eq!(probe.format_name, "matroska,webm");
        assert!((probe.duration - 5400.12).abs() < 1e-9);
        let video = probe.video.unwrap();
        assert_eq!(video.codec, "hevc");
        assert!(!video.interlaced);
        assert_eq!(probe.audio.len(), 2);
        assert_eq!(probe.audio[0].codec, "dts");
        assert_eq!(probe.audio[0].channels, 6);
        assert!(probe.audio[0].default);
        assert_eq!(probe.audio[0].language.as_deref(), Some("eng"));
        assert_eq!(probe.audio[1].language, None);
        assert_eq!(probe.subtitles[0].language.as_deref(), Some("ara"));
        assert!(probe.audio[0].decodable);
        assert!(!probe.audio[1].decodable);
    }

    #[test]
    fn a_stream_without_a_decoder_has_no_format() {
        // ffprobe from the trimmed build on an AVI with Yamaha ADPCM audio.
        let json = r#"{
          "streams": [
            {"index":0,"codec_type":"audio","codec_name":"adpcm_yamaha","channels":1},
            {"index":1,"codec_type":"audio","codec_name":"pcm_alaw","sample_fmt":"s16","channels":1},
            {"index":2,"codec_type":"audio","codec_name":"x","sample_fmt":"unknown","channels":1}
          ],
          "format": {"format_name":"avi","duration":"4.0"}
        }"#;
        let probe = parse(json).unwrap();
        assert!(!probe.audio[0].decodable);
        assert!(probe.audio[1].decodable);
        assert!(!probe.audio[2].decodable);
        let video = parse(
            r#"{"streams":[{"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p"}]}"#,
        )
        .unwrap()
        .video
        .unwrap();
        assert!(video.decodable);
    }

    #[test]
    fn reads_subtitle_flags_and_kinds() {
        let json = r#"{
          "streams": [
            {"index":0,"codec_type":"subtitle","codec_name":"subrip","disposition":{"default":1,"forced":0},"tags":{"language":"eng"}},
            {"index":1,"codec_type":"subtitle","codec_name":"ass","disposition":{"default":0,"forced":1},"tags":{"language":"jpn","title":"Signs"}},
            {"index":2,"codec_type":"subtitle","codec_name":"hdmv_pgs_subtitle","tags":{"language":"fre"}},
            {"index":3,"codec_type":"subtitle","codec_name":"mov_text"},
            {"index":4,"codec_type":"subtitle","codec_name":"dvb_teletext"}
          ]
        }"#;
        let subs = parse(json).unwrap().subtitles;
        assert_eq!(subs.len(), 5);
        assert!(subs[0].default && !subs[0].forced);
        assert_eq!(subs[0].kind, SubtitleKind::Text);
        assert!(subs[1].forced && !subs[1].default);
        assert_eq!(subs[1].title.as_deref(), Some("Signs"));
        assert_eq!(subs[2].kind, SubtitleKind::Image);
        assert_eq!(subs[3].kind, SubtitleKind::Text);
        assert_eq!(subs[4].kind, SubtitleKind::Other);
        assert!(!subs[4].default && !subs[4].forced);
    }

    #[test]
    fn reads_chapter() {
        let json = r#"{
          "chapters": [
            {"start_time": "0.000000", "tags": {"title": "Opening"}},
            {"start_time": "120.000000", "tags": {"title": "Part - 1"}},
            {"start_time": "150.000000"}
          ]
        }"#;
        let probe = parse(json).unwrap();
        assert_eq!(probe.chapters.len(), 3);
        assert_eq!(probe.chapters[0].start_time, 0.0);
        assert_eq!(probe.chapters[0].title.as_deref(), Some("Opening"));
        assert_eq!(probe.chapters[1].start_time, 120.0);
        assert_eq!(probe.chapters[1].title.as_deref(), Some("Part - 1"));
        assert_eq!(probe.chapters[2].start_time, 150.0);
        assert_eq!(probe.chapters[2].title, None);
    }

    #[test]
    fn tolerates_missing_fields() {
        let probe = parse(r#"{"streams":[{"codec_type":"audio"}]}"#).unwrap();
        assert_eq!(probe.duration, 0.0);
        assert!(probe.video.is_none());
        assert_eq!(probe.audio[0].channels, 2);
        assert!(parse("not json").is_err());
    }
}
