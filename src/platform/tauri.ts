import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  FfmpegFrame,
  FolderScan,
  LibraryApi,
  LibraryFolder,
  MediaInfo,
} from "../home/library";
import type {
  AudioTrackInfo,
  EmbeddedChapterInfo,
  EmbeddedSubtitleInfo,
  OpenedMedia,
  PlaylistItem,
  StreamSource,
  SubtitleFile,
  UnsupportedFormat,
} from "../model/media";
import type { AudioChoice, TrackApi } from "../player/controller";
import type { DownloadEvent, UpdateInfo, UpdaterApi } from "../update/model";
import { VIDEO_EXTENSIONS } from "../player/playlist";

interface OpenedDto {
  id: string;
  filename: string;
  path: string;
  extension: string;
  url: string;
  playlist: PlaylistDto[];
  subtitles: SubtitleDto[];
  chaptersText: string | null;
  chaptersFormat: "json" | "vtt" | null;
  playback?: PlaybackDto | null;
}

interface PlaybackDto {
  mode: "native" | "audio" | "remux" | "video";
  stream: StreamSource | null;
  fallback: StreamSource | null;
  transcode?: StreamSource | null;
  unsupported?: UnsupportedFormat | null;
  droppedAudio?: string | null;
  audioTracks?: AudioTrackInfo[];
  audioTrack?: number | null;
  subtitleTracks?: EmbeddedSubtitleInfo[];
  chapterTracks?: EmbeddedChapterInfo[];
}

interface PlaylistDto {
  id: string;
  filename: string;
  path: string;
  url: string;
}

interface SubtitleDto {
  id: string;
  filename: string;
  format: string;
  content: string;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function pickVideoPath(): Promise<string | null> {
  const selected = await open({
    title: "Open video",
    multiple: false,
    directory: false,
    filters: [{ name: "Video", extensions: [...VIDEO_EXTENSIONS] }],
  });
  return asPath(selected);
}

export async function pickSubtitlePath(): Promise<string | null> {
  const selected = await open({
    title: "Open subtitle",
    multiple: false,
    directory: false,
    filters: [{ name: "Subtitles", extensions: ["srt", "vtt"] }],
  });
  return asPath(selected);
}

export async function openPath(path: string): Promise<OpenedMedia> {
  const dto = await invoke<OpenedDto>("open_video", { path });
  return fromDto(dto);
}

export function homePreviewUrl(path: string): Promise<string | null> {
  return invoke<string | null>("home_preview_url", { path });
}

export async function readSubtitle(path: string): Promise<SubtitleFile> {
  const dto = await invoke<SubtitleDto>("read_subtitle", { path });
  const format = dto.format === "vtt" ? "vtt" : "srt";
  return { id: dto.id, label: dto.filename, format, content: dto.content };
}

/** Edit mode: filmstrip frames and clip export, through the bundled FFmpeg. */
export function editorFilmstrip(path: string, count: number): Promise<string[]> {
  return invoke<string[]>("editor_filmstrip", { path, count });
}

export interface PreviewFrames {
  frames: string[];
  interval: number;
}

export function editorPreviewFrames(path: string): Promise<PreviewFrames> {
  return invoke<PreviewFrames>("editor_preview_frames", { path });
}

export interface ExportRange {
  start: number;
  end: number;
}

export function editorExport(
  path: string,
  segments: ExportRange[],
  mode: "precise",
  audioTrack: number | null,
): Promise<string> {
  return invoke<string>("editor_export", { path, segments, mode, audioTrack });
}

export function editorCancelExport(): Promise<void> {
  return invoke<void>("editor_cancel_export");
}

/** Audio-track switching and embedded subtitles, through Rust and the bundled FFmpeg. */
export const desktopTracks: TrackApi = {
  selectAudioTrack: (path, index) => invoke<AudioChoice>("select_audio_track", { path, index }),
  extractSubtitle: (path, index) => invoke<string>("extract_subtitle", { path, index }),
};

export async function takeLaunchFiles(): Promise<string[]> {
  return invoke<string[]>("take_launch_files");
}

export async function onExternalOpen(handler: (paths: string[]) => void): Promise<() => void> {
  const unlisten = await listen<string[]>("glint-open", (event) => {
    if (event.payload.length > 0) handler(event.payload);
  });
  return unlisten;
}

export async function onFileDrop(handlers: {
  hover: (active: boolean) => void;
  drop: (paths: string[]) => void;
}): Promise<() => void> {
  const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload;
    if (payload.type === "over" || payload.type === "enter") handlers.hover(true);
    else if (payload.type === "leave") handlers.hover(false);
    else if (payload.type === "drop") {
      handlers.hover(false);
      handlers.drop(payload.paths);
    }
  });
  return unlisten;
}

export async function setWindowTitle(title: string): Promise<void> {
  await getCurrentWindow().setTitle(title);
}

export async function setFullscreen(on: boolean): Promise<void> {
  await getCurrentWindow().setFullscreen(on);
}

export async function isFullscreen(): Promise<boolean> {
  return getCurrentWindow().isFullscreen();
}

export async function setTheater(on: boolean): Promise<void> {
  const window = getCurrentWindow();
  if (on) await window.maximize();
  else await window.unmaximize();
}

export async function isTheater(): Promise<boolean> {
  return getCurrentWindow().isMaximized();
}

export async function quit(): Promise<void> {
  await getCurrentWindow().close();
}

/** Opens Glint's GitHub page in the default browser (the address is fixed in Rust). */
export async function openProjectPage(): Promise<void> {
  await invoke("open_project_page");
}

export function watchChrome(
  handler: (chrome: { fullscreen: boolean; theater: boolean }) => void,
): Promise<() => void> {
  return getCurrentWindow().onResized(async () => {
    const window = getCurrentWindow();
    const [fullscreen, theater] = await Promise.all([window.isFullscreen(), window.isMaximized()]);
    handler({ fullscreen, theater: theater && !fullscreen });
  });
}

/** The home screen's folders, scanner, and thumbnail cache, in Rust. */
export const desktopLibrary: LibraryApi = {
  available: true,
  folders: () => invoke<LibraryFolder[]>("library_folders"),
  addFolder: (path) => invoke<LibraryFolder[]>("add_library_folder", { path }),
  removeFolder: (path) => invoke<LibraryFolder[]>("remove_library_folder", { path }),
  async pickFolder(defaultPath) {
    const selected = await open({
      title: "Add a folder to Home",
      multiple: false,
      directory: true,
      defaultPath,
    });
    return asPath(selected);
  },
  scan: () => invoke<FolderScan[]>("scan_library"),
  mediaInfo: (paths) => invoke<MediaInfo[]>("media_info", { paths }),
  saveThumbnail: (path, data, duration) => invoke<void>("save_thumbnail", { path, data, duration }),
  mediaUrl: (path) => invoke<string>("media_url", { path }),
  ffmpegFrame: (path) => invoke<FfmpegFrame>("ffmpeg_frame", { path }),
};

/** Glint's updater in Rust (tauri-plugin-updater, signed GitHub releases). */
export const desktopUpdater: UpdaterApi = {
  check: () => invoke<UpdateInfo | null>("check_update"),
  async install(onEvent) {
    const channel = new Channel<DownloadEvent>();
    channel.onmessage = onEvent;
    await invoke<void>("install_update", { onEvent: channel });
  },
};

function fromDto(dto: OpenedDto): OpenedMedia {
  const playlist: PlaylistItem[] = dto.playlist.map((item) => ({
    id: item.id,
    path: item.path,
    url: item.url,
    filename: item.filename,
  }));
  return {
    source: {
      id: dto.id,
      path: dto.path,
      url: dto.url,
      filename: dto.filename,
      extension: dto.extension,
      stream: dto.playback?.stream ?? null,
      fallback: dto.playback?.fallback ?? null,
      transcode: dto.playback?.transcode ?? null,
      unsupported: dto.playback?.unsupported ?? null,
      droppedAudio: dto.playback?.droppedAudio ?? null,
      audioTrack: dto.playback?.audioTrack ?? null,
    },
    audioTracks: dto.playback?.audioTracks ?? [],
    embeddedSubtitles: dto.playback?.subtitleTracks ?? [],
    embeddedChapters: dto.playback?.chapterTracks ?? [],
    playlist,
    subtitles: dto.subtitles.map((file) => ({
      id: file.id,
      label: file.filename,
      format: file.format === "vtt" ? "vtt" : "srt",
      content: file.content,
    })),
    chaptersText: dto.chaptersText,
    chaptersFormat: dto.chaptersFormat,
  };
}

function asPath(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}
