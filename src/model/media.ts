/** A file Glint plays through its bundled ffmpeg (see `src-tauri/src/playback.rs`). */
export interface StreamSource {
  /** Loopback URL; `?t=<seconds>` starts the conversion anywhere in the file. */
  url: string;
  /** What ffmpeg does: convert the audio, repackage, or convert the video. */
  mode: "audio" | "remux" | "video";
  duration: number;
  /** Seconds to subtract from stream timestamps to get the file's own time. */
  timeOffset: number;
  hasVideo: boolean;
}

/** A file the HTML5 engine can try to play, plus the path a future libmpv backend would open. */
export interface MediaSource {
  /** Stable identity for resume. Canonical filesystem path in the desktop app. */
  id: string;
  /** Real filesystem path. Null when the browser preview only has a blob URL. */
  path: string | null;
  /** URL assigned to the `<video>` element (loopback media server, blob, or http). */
  url: string;
  filename: string;
  extension: string;
  /** Set when the webview can't play the file itself: play this stream instead of `url`. */
  stream?: StreamSource | null;
  /** For files that should play natively: the ffmpeg stream to fall back on if they don't. */
  fallback?: StreamSource | null;
  /** For HEVC: the video converted to H.264, for PCs that can't decode HEVC. */
  transcode?: StreamSource | null;
  /** Set when Glint has no decoder for the file's audio or video: nothing can play. */
  unsupported?: UnsupportedFormat | null;
  /** A video that plays without sound because Glint can't decode its audio (the codec). */
  droppedAudio?: string | null;
  /** The audio track (index into `OpenedMedia.audioTracks`) this source plays. */
  audioTrack?: number | null;
}

/** An audio stream inside the file (`-map 0:a:<index>`). */
export interface AudioTrackInfo {
  index: number;
  codec: string;
  channels: number;
  language: string | null;
  title: string | null;
  default: boolean;
  /** Glint can play it (copied or converted). */
  playable: boolean;
}

/** A subtitle stream inside the file (`-map 0:s:<index>`). */
export interface EmbeddedSubtitleInfo {
  index: number;
  codec: string;
  kind: "text" | "image" | "other";
  language: string | null;
  title: string | null;
  default: boolean;
  forced: boolean;
  /** Glint can show it (text, and its FFmpeg has a decoder for it). */
  supported: boolean;
}

/** A chapter stream inside the file. */
export interface EmbeddedChapterInfo {
  startTime: number;
  title: string | null;
}

/** A codec Glint's bundled ffmpeg can't decode (ffmpeg's codec name, e.g. `adpcm_yamaha`). */
export interface UnsupportedFormat {
  kind: "audio" | "video";
  codec: string;
}

export interface PlaylistItem {
  id: string;
  path: string | null;
  url: string;
  filename: string;
}

export interface SubtitleFile {
  id: string;
  label: string;
  format: "srt" | "vtt";
  content: string;
}

export interface OpenedMedia {
  source: MediaSource;
  playlist: PlaylistItem[];
  subtitles: SubtitleFile[];
  chaptersText: string | null;
  chaptersFormat: "json" | "vtt" | null;
  /** Audio streams inside the file (desktop app only). */
  audioTracks?: AudioTrackInfo[];
  /** Subtitle streams inside the file (desktop app only). */
  embeddedSubtitles?: EmbeddedSubtitleInfo[];
  /** Chapter streams inside the file (desktop app only). */
  embeddedChapters?: EmbeddedChapterInfo[];
}

export function extensionOf(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? filename;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function sourceFromItem(item: PlaylistItem): MediaSource {
  return {
    id: item.id,
    path: item.path,
    url: item.url,
    filename: item.filename,
    extension: extensionOf(item.filename),
  };
}
