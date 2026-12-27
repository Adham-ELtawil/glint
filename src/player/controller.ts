import type {
  AudioTrackInfo,
  MediaSource,
  OpenedMedia,
  PlaylistItem,
  StreamSource,
} from "../model/media";
import type { PlaybackBackend, SubtitleCueTrack } from "./backend";
import {
  clampGain,
  EQ_BANDS,
  eqLabel,
  normalizeEq,
  presetFor,
  presetGains,
  type EqPresetId,
  type EqSettings,
} from "./equalizer";
import { loadEq, saveEq } from "./eq-store";
import { chapterAt, normalizeEmbeddedChapters, parseChapters, type Chapter } from "./chapters";
import { describeMediaError, describeUnsupported, droppedAudioNote } from "./errors";
import { clampRate, formatRate, stepRate } from "./rates";
import { createResumeStore, resumePosition, type ResumeStore } from "./resume-store";
import type { ShortcutAction } from "./shortcuts";
import { clampSubtitleDelay, formatSubtitleDelay, shiftVtt, srtToVtt } from "./subtitles";
import { clamp01, clampTime, formatTime } from "./time";
import { initialState, type FlashEffect, type PlayerState } from "./state";
import {
  audioTrackLabel,
  defaultEmbeddedSubtitle,
  languageName,
  preferredAudioTrack,
  subtitleTrackLabel,
  subtitleUnsupportedNote,
} from "./tracks";

export interface PlayerSink {
  onState(state: PlayerState): void;
  onFlash(effect: FlashEffect): void;
  onTitle(filename: string | null): void;
  onFullscreen(on: boolean): void;
  onTheater(on: boolean): void;
  /** Called whenever the position is saved, for watch history. */
  onProgress?(id: string, position: number, duration: number): void;
  /** The source being played, including a retry through ffmpeg (seek-bar previews). */
  onSource?(source: MediaSource): void;
}

interface PreparedTrack extends SubtitleCueTrack {
  id: string;
  /** Subtitle stream inside the video (`0:s:<n>`); its cues are read on first use. */
  embeddedIndex?: number;
  /** False until an embedded track's cues have been read. */
  loaded?: boolean;
  loading?: boolean;
  disabled?: boolean;
  note?: string | null;
}

/** How to play the open file with another audio track (from Rust). */
export interface AudioChoice {
  stream: StreamSource | null;
  fallback: StreamSource | null;
  transcode: StreamSource | null;
  audioTrack: number;
}

/** The desktop app's access to the tracks inside a file. Absent in the browser build. */
export interface TrackApi {
  selectAudioTrack(path: string, index: number): Promise<AudioChoice>;
  /** WebVTT for subtitle stream `index` of the file. */
  extractSubtitle(path: string, index: number): Promise<string>;
}

export interface ControllerOptions {
  tracks?: TrackApi;
  /** Where the equalizer setting lives (localStorage in the app). */
  eqStorage?: Pick<Storage, "getItem" | "setItem">;
}

/** What to keep when the same file is reopened with another audio track. */
interface Carry {
  time: number;
  paused: boolean;
  captionsOn: boolean;
  activeTrackId: string | null;
  /** Subtitle files opened by hand, which aren't part of `OpenedMedia`. */
  added: PreparedTrack[];
}

/** The same source playing another audio track. */
export function withAudioChoice(source: MediaSource, choice: AudioChoice): MediaSource {
  return {
    ...source,
    stream: choice.stream,
    fallback: choice.fallback,
    transcode: choice.transcode,
    audioTrack: choice.audioTrack,
    droppedAudio: null,
  };
}

const embeddedId = (index: number) => `embedded:${index}`;

const SEEK_BURST_MS = 850;
const SAVE_INTERVAL_MS = 2000;
/** Playback speed while Space is held, like YouTube's press-and-hold. */
export const BOOST_RATE = 2;
/** How long after playback starts to check that a native file shows a picture. */
export const PICTURE_CHECK_MS = 2500;
const PICTURE_CHECK_TRIES = 4;

/** The brief note shown when a file plays through Glint's converter. */
export function convertNoteFor(stream: StreamSource | null | undefined): string | null {
  if (!stream) return null;
  if (stream.mode === "audio") return "Converting audio…";
  if (stream.mode === "video") return "Converting video…";
  return "Converting…";
}

/**
 * Owns playback policy: resume, per-file volume and speed, captions, chapters,
 * and keyboard actions. It does not touch the DOM or the filesystem.
 */
export class PlayerController {
  private media: OpenedMedia | null = null;
  private tracks: PreparedTrack[] = [];
  private chapters: Chapter[] = [];
  private captionsOn: boolean;
  private activeTrackId: string | null = null;
  private fullscreen = false;
  private theater = false;
  private resumeLabel: string | null = null;
  private opening = false;
  private forcedError = false;
  private errorTitle: string | null = null;
  private errorBody: string | null = null;
  private generation = 0;
  private lastSave = 0;
  private seekBurst = { direction: 0 as -1 | 0 | 1, amount: 0, at: 0 };
  /** Rate and paused state to restore when a held-Space boost ends. */
  private boost: { rate: number; paused: boolean } | null = null;
  private convertNote: string | null = null;
  /** Seconds the subtitles are shifted by for this file (G / H). */
  private subtitleDelay = 0;
  private pictureTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: () => void;
  private audioTracks: AudioTrackInfo[] = [];
  private activeAudio: number | null = null;
  private switchingAudio = false;
  /** Embedded subtitle cues already read, by `<file id>#<track>`; kept for the open file. */
  private vttCache = new Map<string, string>();
  private eq: EqSettings;
  private readonly trackApi: TrackApi | null;
  private readonly eqStorage: Pick<Storage, "getItem" | "setItem"> | null;

  constructor(
    private readonly backend: PlaybackBackend,
    private readonly store: ResumeStore,
    private readonly sink: PlayerSink,
    options: ControllerOptions = {},
  ) {
    const prefs = store.prefs();
    this.trackApi = options.tracks ?? null;
    this.eqStorage = options.eqStorage ?? null;
    this.eq = this.eqStorage ? loadEq(this.eqStorage) : normalizeEq(null);
    this.captionsOn = prefs.captions;
    this.backend.setVolume(prefs.volume);
    this.backend.setMuted(prefs.muted);
    this.backend.setRate(prefs.rate);
    this.backend.setEqualizer?.(this.eq);
    this.unsubscribe = backend.subscribe(() => this.onBackend());
    this.publish();
  }

  getState(): PlayerState {
    return this.buildState();
  }

  playlist(): PlaylistItem[] {
    return this.media?.playlist ?? [];
  }

  peekNext(): PlaylistItem | null {
    const items = this.playlist();
    const index = this.indexOfCurrent();
    if (index < 0 || index + 1 >= items.length) return null;
    return items[index + 1];
  }

  async open(media: OpenedMedia, carry: Carry | null = null): Promise<void> {
    this.persistPosition();
    this.boost = null;
    this.clearPictureCheck();
    const generation = ++this.generation;
    if (!carry) this.switchingAudio = false;
    if (this.media?.source.id !== media.source.id) this.vttCache.clear();
    this.media = media;
    this.audioTracks = media.audioTracks ?? [];
    this.activeAudio = media.source.audioTrack ?? null;
    this.sink.onSource?.(media.source);
    this.convertNote = media.source.droppedAudio
      ? droppedAudioNote(media.source.droppedAudio)
      : convertNoteFor(media.source.stream);
    this.resumeLabel = null;
    this.errorTitle = null;
    this.errorBody = null;
    this.forcedError = false;
    this.chapters = [];
    this.tracks = [];
    this.activeTrackId = null;
    this.subtitleDelay = 0;
    this.opening = true;
    this.publish();
    this.sink.onTitle(media.source.filename);

    const prefs = this.store.prefs();
    const memory = this.store.file(media.source.id);
    const volume = memory?.volume ?? prefs.volume;
    const muted = memory?.muted ?? prefs.muted;
    const rate = memory?.rate ?? prefs.rate;
    this.backend.setVolume(volume);
    this.backend.setMuted(muted);
    this.backend.setRate(rate);

    // Glint has no decoder for this file: say so plainly instead of trying.
    if (media.source.unsupported) {
      const copy = describeUnsupported(media.source.filename, media.source.unsupported);
      this.backend.pause();
      this.forcedError = true;
      this.publishError(copy.title, copy.body);
      return;
    }

    // Start with the track picked for this file before, or the preferred language.
    if (!carry && this.trackApi && media.source.path) {
      const wanted = preferredAudioTrack(this.audioTracks, memory?.audioTrack, prefs.audioLanguage);
      if (wanted != null && wanted !== this.activeAudio) {
        try {
          const choice = await this.trackApi.selectAudioTrack(media.source.path, wanted);
          if (generation !== this.generation) return;
          media = { ...media, source: withAudioChoice(media.source, choice) };
          this.media = media;
          this.activeAudio = choice.audioTrack;
          this.sink.onSource?.(media.source);
          this.convertNote = convertNoteFor(media.source.stream);
        } catch {
          if (generation !== this.generation) return;
          // Keep the file's own track.
        }
      }
    }

    try {
      await this.backend.load(media.source);
    } catch {
      if (generation !== this.generation) return;
      if (this.canFallBack(media)) {
        await this.fallBack(media);
        return;
      }
      this.opening = false;
      const snapshot = this.backend.getSnapshot();
      const copy = describeMediaError({
        filename: media.source.filename,
        code: snapshot.errorCode,
        extension: media.source.extension,
        detail: snapshot.errorDetail,
      });
      this.publishError(copy.title, copy.body);
      return;
    }
    if (generation !== this.generation) return;
    // Loaded, but the video track can't be decoded (no size): only the audio
    // would play. Chromium does this for HEVC without a decoder.
    if (
      this.nextAttempt(media)?.source.stream?.hasVideo &&
      this.backend.videoHealth?.().width === 0
    ) {
      await this.fallBack(media);
      return;
    }

    // Re-apply rate after load: HTML5's load() resets playbackRate to defaultPlaybackRate.
    this.backend.setRate(rate);

    const duration = this.backend.getSnapshot().duration;
    if (carry) {
      // Same file, another audio track: carry on where it was.
      if (carry.time > 0) this.backend.seek(clampTime(carry.time, duration));
    } else {
      const resumeAt = resumePosition(memory?.position ?? null, duration);
      if (resumeAt != null) {
        this.backend.seek(resumeAt);
        this.resumeLabel = `Resumed at ${formatTime(resumeAt, duration >= 3600)}`;
      }
    }

    const sidecarChapters = parseChapters(media.chaptersText, media.chaptersFormat);
    const embeddedChapters = normalizeEmbeddedChapters(media.embeddedChapters);
    this.chapters = sidecarChapters.length > 0 ? sidecarChapters : embeddedChapters;

    const sidecars: PreparedTrack[] = media.subtitles.map((file) => ({
      id: file.id,
      label: file.label,
      vtt: file.format === "srt" ? srtToVtt(file.content) : file.content,
      loaded: true,
    }));
    const embedded = media.embeddedSubtitles ?? [];
    this.tracks = [
      ...sidecars,
      ...(carry?.added ?? []),
      ...embedded.map((info): PreparedTrack => {
        const id = embeddedId(info.index);
        const cached = this.vttCache.get(`${media.source.id}#${info.index}`);
        return {
          id,
          label: subtitleTrackLabel(info),
          vtt: cached ?? "",
          embeddedIndex: info.index,
          loaded: cached != null,
          disabled: !info.supported,
          note: subtitleUnsupportedNote(info),
        };
      }),
    ];
    this.subtitleDelay = clampSubtitleDelay(memory?.subtitleDelay ?? 0);
    this.captionsOn = carry ? carry.captionsOn : prefs.captions;
    // A file next to the video wins; else the file's own default track. A
    // forced-only track is never turned on by itself.
    const fallbackIndex = defaultEmbeddedSubtitle(embedded);
    const initial = carry
      ? this.tracks.find((track) => track.id === carry.activeTrackId && !track.disabled)
      : (sidecars[0] ??
        (fallbackIndex != null
          ? this.tracks.find((track) => track.id === embeddedId(fallbackIndex))
          : undefined));
    if (this.captionsOn && initial) {
      this.activeTrackId = initial.id;
      this.showTrack(initial);
    } else {
      this.activeTrackId = null;
      this.backend.setSubtitles(null);
    }

    this.opening = false;
    this.publish();
    // An audio-track switch while paused stays paused.
    if (!carry?.paused) {
      try {
        await this.backend.play();
      } catch {
        // Autoplay can be blocked outside the desktop webview. The paused
        // state keeps the control-bar play button, the same as YouTube desktop.
      }
    }
    if (generation !== this.generation) return;
    this.publish();
    if (this.nextAttempt(media)?.source.stream?.hasVideo) {
      this.schedulePictureCheck(generation, media, PICTURE_CHECK_TRIES);
    }
  }

  /**
   * What to try when a file fails or shows no picture: a native file is
   * retried through ffmpeg (copying what it can), and an HEVC stream the PC
   * can't decode is retried with the video converted to H.264.
   */
  private nextAttempt(media: OpenedMedia): OpenedMedia | null {
    if (this.backend.kind !== "html5") return null;
    const source = media.source;
    let next: typeof source | null = null;
    // A native HEVC file that fails means no HEVC decoder, so copying it won't help.
    if (!source.stream && source.fallback && !source.transcode) {
      next = { ...source, stream: source.fallback, fallback: null };
    } else if (source.transcode && source.stream?.mode !== "video") {
      next = { ...source, stream: source.transcode, fallback: null, transcode: null };
    }
    return next ? { ...media, source: next } : null;
  }

  private canFallBack(media: OpenedMedia): boolean {
    return this.nextAttempt(media) != null;
  }

  private async fallBack(media: OpenedMedia): Promise<void> {
    const retry = this.nextAttempt(media);
    if (!retry) return;
    // Don't let the failed attempt overwrite the saved position.
    this.media = null;
    await this.open(retry);
  }

  /**
   * WebView2 can "play" a file without ever showing a frame. Once playback is
   * under way, a file with a video track but no decoded picture is reopened
   * the next way (see `nextAttempt`).
   */
  private schedulePictureCheck(generation: number, media: OpenedMedia, tries: number): void {
    this.clearPictureCheck();
    this.pictureTimer = setTimeout(() => {
      this.pictureTimer = null;
      if (generation !== this.generation || this.media !== media) return;
      const health = this.backend.videoHealth?.();
      if (!health) return;
      const snapshot = this.backend.getSnapshot();
      if (snapshot.status === "error" || snapshot.status === "ended") return;
      if (snapshot.status !== "playing" || snapshot.currentTime < 0.5) {
        if (tries > 1) this.schedulePictureCheck(generation, media, tries - 1);
        return;
      }
      if (health.width === 0 || health.frames === 0) void this.fallBack(media);
    }, PICTURE_CHECK_MS);
  }

  private clearPictureCheck(): void {
    if (this.pictureTimer != null) clearTimeout(this.pictureTimer);
    this.pictureTimer = null;
  }

  handleShortcut(action: ShortcutAction): void {
    switch (action.type) {
      case "toggle-play":
        this.togglePlay();
        break;
      case "seek":
        this.seekBy(action.delta);
        break;
      case "seek-ratio":
        this.seekRatio(action.ratio);
        break;
      case "seek-start":
        this.seekTo(0);
        break;
      case "seek-end":
        this.seekTo(this.backend.getSnapshot().duration);
        break;
      case "volume":
        this.nudgeVolume(action.delta);
        break;
      case "toggle-mute":
        this.toggleMute();
        break;
      case "toggle-fullscreen":
        this.toggleFullscreen();
        break;
      case "toggle-captions":
        this.toggleCaptions();
        break;
      case "toggle-theater":
        this.toggleTheater();
        break;
      case "cycle-rate":
        this.cycleRate(action.direction);
        break;
      case "next":
        break;
      case "subtitle-delay":
        this.nudgeSubtitleDelay(action.delta);
        break;
      case "escape":
        if (this.fullscreen) this.setFullscreen(false);
        break;
      default:
        break;
    }
  }

  togglePlay(): void {
    if (!this.canControl()) return;
    const status = this.backend.getSnapshot().status;
    if (status === "ended") {
      this.backend.seek(0);
      void this.backend.play();
      this.resumeLabel = null;
      this.sink.onFlash({ kind: "play" });
      this.publish();
      return;
    }
    if (status === "playing") {
      this.backend.pause();
      this.persistPosition(true);
      this.sink.onFlash({ kind: "pause" });
    } else {
      void this.backend.play();
      this.sink.onFlash({ kind: "play" });
    }
    this.publish();
  }

  seekBy(delta: number): void {
    if (!this.canControl()) return;
    const snapshot = this.backend.getSnapshot();
    this.seekTo(snapshot.currentTime + delta, false);
    const direction: -1 | 1 = delta < 0 ? -1 : 1;
    const now = Date.now();
    if (this.seekBurst.direction === direction && now - this.seekBurst.at < SEEK_BURST_MS) {
      this.seekBurst.amount += Math.abs(delta);
    } else {
      this.seekBurst.direction = direction;
      this.seekBurst.amount = Math.abs(delta);
    }
    this.seekBurst.at = now;
    const unit = this.seekBurst.amount === 1 ? "second" : "seconds";
    this.sink.onFlash({
      kind: "seek",
      direction,
      label: `${this.seekBurst.amount} ${unit}`,
    });
  }

  seekRatio(ratio: number): void {
    if (!this.canControl()) return;
    const duration = this.backend.getSnapshot().duration;
    this.seekTo(duration * clamp01(ratio));
  }

  seekTo(time: number, clearResume = true, options: { preview?: boolean } = {}): void {
    if (!this.canControl()) return;
    const duration = this.backend.getSnapshot().duration;
    this.backend.seek(clampTime(time, duration));
    if (clearResume) this.resumeLabel = null;
    // A preview seek only shows a frame while dragging: it never saves the
    // resume position. The caller ends the drag with a normal seek, which
    // saves exactly once.
    if (options.preview) return;
    this.persistPosition(true);
    this.publish();
  }

  /** Preview-only seek for drags: moves the picture without saving resume. */
  previewSeek(time: number): void {
    this.seekTo(time, false, { preview: true });
  }

  /** True while the backend is still landing the previous seek. */
  isSeeking(): boolean {
    return this.backend.getSnapshot().seeking;
  }

  setVolume(volume: number): void {
    const next = clamp01(volume);
    this.backend.setVolume(next);
    if (next === 0) this.backend.setMuted(true);
    else if (this.backend.getSnapshot().muted) this.backend.setMuted(false);
    this.persistAudio();
    this.publish();
  }

  nudgeVolume(delta: number): void {
    const snapshot = this.backend.getSnapshot();
    const next = clamp01(snapshot.volume + delta);
    this.setVolume(next);
    const after = this.backend.getSnapshot();
    const label =
      after.muted || after.volume === 0 ? "Muted" : `${Math.round(after.volume * 100)}%`;
    this.sink.onFlash({ kind: "volume", label });
  }

  toggleMute(): void {
    const snapshot = this.backend.getSnapshot();
    if (snapshot.muted || snapshot.volume === 0) {
      if (snapshot.volume === 0) this.backend.setVolume(0.5);
      this.backend.setMuted(false);
      const volume = this.backend.getSnapshot().volume;
      this.sink.onFlash({ kind: "volume", label: `${Math.round(volume * 100)}%` });
    } else {
      this.backend.setMuted(true);
      this.sink.onFlash({ kind: "volume", label: "Muted" });
    }
    this.persistAudio();
    this.publish();
  }

  /** Space held down: play at 2x until {@link endBoost}. */
  startBoost(): void {
    if (this.boost || !this.canControl()) return;
    const snapshot = this.backend.getSnapshot();
    if (snapshot.status === "ended") return;
    this.boost = { rate: snapshot.rate, paused: snapshot.status !== "playing" };
    this.backend.setRate(BOOST_RATE);
    if (this.boost.paused) void this.backend.play();
    this.resumeLabel = null;
    this.publish();
  }

  /** Space released: restore the speed and paused state from before the hold. */
  endBoost(): void {
    const boost = this.boost;
    if (!boost) return;
    this.boost = null;
    this.backend.setRate(boost.rate);
    if (boost.paused && this.backend.getSnapshot().status === "playing") {
      this.backend.pause();
      this.persistPosition(true);
    }
    this.publish();
  }

  isBoosting(): boolean {
    return this.boost != null;
  }

  setRate(rate: number): void {
    this.boost = null;
    const next = clampRate(rate);
    this.backend.setRate(next);
    this.persistAudio();
    this.publish();
  }

  cycleRate(direction: -1 | 1): void {
    if (this.boost) {
      this.backend.setRate(this.boost.rate);
      this.boost = null;
    }
    const next = stepRate(this.backend.getSnapshot().rate, direction);
    this.backend.setRate(next);
    this.persistAudio();
    this.sink.onFlash({ kind: "rate", label: formatRate(next) });
    this.publish();
  }

  toggleCaptions(): void {
    if (this.tracks.length === 0) return;
    this.captionsOn = !this.captionsOn;
    this.store.setCaptions(this.captionsOn);
    if (this.captionsOn) {
      const usable = this.tracks.filter((item) => !item.disabled);
      const track = usable.find((item) => item.id === this.activeTrackId) ?? usable[0];
      if (!track) {
        this.captionsOn = false;
        this.store.setCaptions(false);
        this.sink.onFlash({ kind: "subtitle", label: "No subtitles Glint can show" });
        this.publish();
        return;
      }
      this.activeTrackId = track.id;
      this.showTrack(track);
    } else {
      this.backend.setSubtitles(null);
    }
    this.publish();
  }

  selectTrack(id: string | null): void {
    if (id == null) {
      this.captionsOn = false;
      this.activeTrackId = null;
      this.store.setCaptions(false);
      this.backend.setSubtitles(null);
      this.publish();
      return;
    }
    const track = this.tracks.find((item) => item.id === id);
    if (!track || track.disabled) return;
    this.activeTrackId = track.id;
    this.captionsOn = true;
    this.store.setCaptions(true);
    this.showTrack(track);
    this.publish();
  }

  /**
   * G / H: shows subtitles earlier or later by `delta` seconds. The delay
   * belongs to this file and is saved with it.
   */
  nudgeSubtitleDelay(delta: number): void {
    if (!this.media || this.buildPhase() === "error") return;
    const track = this.captionsOn
      ? this.tracks.find((item) => item.id === this.activeTrackId)
      : undefined;
    if (!track) {
      const label = this.tracks.length > 0 ? "Captions are off" : "No subtitles";
      this.sink.onFlash({ kind: "subtitle", label });
      return;
    }
    this.subtitleDelay = clampSubtitleDelay(this.subtitleDelay + delta);
    this.showTrack(track);
    this.store.updateFile(this.media.source.id, { subtitleDelay: this.subtitleDelay });
    this.sink.onFlash({
      kind: "subtitle",
      label: `Subtitle delay ${formatSubtitleDelay(this.subtitleDelay)}`,
    });
    this.publish();
  }

  /** Hands a track to the backend with the current delay applied. */
  private showTrack(track: PreparedTrack): void {
    if (track.loaded === false) {
      // Embedded: read it first; it shows once its cues arrive.
      this.backend.setSubtitles(null);
      void this.loadEmbedded(track);
      return;
    }
    if (this.subtitleDelay === 0) {
      this.backend.setSubtitles(track);
      return;
    }
    // A new id makes the backend load the shifted cues instead of reusing the old ones.
    this.backend.setSubtitles({
      ...track,
      id: `${track.id}#delay=${this.subtitleDelay}`,
      vtt: shiftVtt(track.vtt, this.subtitleDelay),
    });
  }

  /** Reads an embedded subtitle track through the bundled ffmpeg, then shows it if still chosen. */
  private async loadEmbedded(track: PreparedTrack): Promise<void> {
    const media = this.media;
    const path = media?.source.path;
    if (track.loading || track.embeddedIndex == null || !media) return;
    if (!this.trackApi || !path) {
      track.disabled = true;
      track.note = "Not available here";
      this.dropTrack(track, "These subtitles can't be shown here");
      return;
    }
    const generation = this.generation;
    track.loading = true;
    this.publish();
    try {
      const vtt = await this.trackApi.extractSubtitle(path, track.embeddedIndex);
      if (generation !== this.generation || this.media !== media) return;
      track.loading = false;
      track.loaded = true;
      track.vtt = vtt;
      this.vttCache.set(`${media.source.id}#${track.embeddedIndex}`, vtt);
      if (this.captionsOn && this.activeTrackId === track.id) this.showTrack(track);
      this.publish();
    } catch {
      if (generation !== this.generation || this.media !== media) return;
      track.loading = false;
      track.disabled = true;
      track.note = "Couldn't read this track";
      this.dropTrack(track, "Couldn't read these subtitles");
    }
  }

  /** Turns captions off when the track that failed was the one showing. */
  private dropTrack(track: PreparedTrack, message: string): void {
    if (this.activeTrackId === track.id) {
      this.activeTrackId = null;
      // Off for now (the menu shows Off), but the saved preference stays.
      this.captionsOn = false;
      this.backend.setSubtitles(null);
      this.sink.onFlash({ kind: "subtitle", label: message });
    }
    this.publish();
  }

  addSubtitle(track: SubtitleCueTrack): void {
    const prepared: PreparedTrack = { ...track, loaded: true };
    this.tracks = [...this.tracks.filter((item) => item.id !== track.id), prepared];
    this.selectTrack(track.id);
  }

  /**
   * Plays another audio track of the open file. Glint reopens the file with
   * that track (through ffmpeg unless it is the one the webview plays itself)
   * and carries on at the same time, paused or playing as before.
   */
  async selectAudioTrack(index: number): Promise<void> {
    const media = this.media;
    const path = media?.source.path;
    if (!media || !path || !this.trackApi || this.switchingAudio) return;
    if (index === this.activeAudio) return;
    const track = this.audioTracks.find((item) => item.index === index);
    if (!track?.playable) return;
    this.switchingAudio = true;
    this.publish();
    let choice: AudioChoice;
    try {
      choice = await this.trackApi.selectAudioTrack(path, index);
    } catch {
      // Another file opened meanwhile: that open reset the flag.
      if (this.media !== media) return;
      this.switchingAudio = false;
      this.sink.onFlash({ kind: "audio", label: "Couldn't switch the audio track" });
      this.publish();
      return;
    }
    if (this.media !== media) return;
    // Taken now, not before the request, so a seek or pause meanwhile counts.
    const snapshot = this.backend.getSnapshot();
    const sidecarIds = new Set(media.subtitles.map((file) => file.id));
    const carry: Carry = {
      time: snapshot.status === "ended" ? 0 : snapshot.currentTime,
      paused: snapshot.status !== "playing",
      captionsOn: this.captionsOn,
      activeTrackId: this.activeTrackId,
      added: this.tracks.filter(
        (track) => track.embeddedIndex == null && !sidecarIds.has(track.id),
      ),
    };
    this.store.updateFile(media.source.id, { audioTrack: index });
    this.sink.onFlash({ kind: "audio", label: audioTrackLabel(track) });
    try {
      await this.open({ ...media, source: withAudioChoice(media.source, choice) }, carry);
    } finally {
      this.switchingAudio = false;
      this.publish();
    }
  }

  /** "Prefer this language in every video", or null to stop preferring one. */
  setAudioLanguage(language: string | null): void {
    this.store.setAudioLanguage(language);
    const name = languageName(language);
    this.sink.onFlash({
      kind: "audio",
      label: name ? `${name} audio preferred` : "No preferred audio language",
    });
    this.publish();
  }

  setEqualizerEnabled(on: boolean): void {
    this.updateEq({ ...this.eq, enabled: on });
    this.sink.onFlash({ kind: "audio", label: `Equalizer ${on ? eqLabel(this.eq) : "off"}` });
  }

  setEqualizerPreset(id: EqPresetId): void {
    const gains = presetGains(id, this.eq.gains);
    this.updateEq({ enabled: true, preset: id, gains });
    this.sink.onFlash({ kind: "audio", label: `Equalizer: ${eqLabel(this.eq)}` });
  }

  /** One band, in dB; the preset becomes whichever preset the gains now match. */
  setEqualizerGain(band: number, db: number): void {
    if (band < 0 || band >= EQ_BANDS.length) return;
    const gains = [...this.eq.gains];
    gains[band] = clampGain(db);
    this.updateEq({ enabled: true, preset: presetFor(gains), gains });
  }

  resetEqualizer(): void {
    this.updateEq({ ...this.eq, preset: "flat", gains: presetGains("flat", this.eq.gains) });
  }

  private updateEq(next: EqSettings): void {
    this.eq = normalizeEq(next);
    if (this.eqStorage) saveEq(this.eqStorage, this.eq);
    this.backend.setEqualizer?.(this.eq);
    this.publish();
  }

  toggleFullscreen(): void {
    this.setFullscreen(!this.fullscreen);
  }

  setFullscreen(on: boolean): void {
    if (this.fullscreen === on) return;
    this.fullscreen = on;
    this.sink.onFullscreen(on);
    this.publish();
  }

  noteFullscreen(on: boolean): void {
    if (this.fullscreen === on) return;
    this.fullscreen = on;
    this.publish();
  }

  toggleTheater(): void {
    this.setTheater(!this.theater);
  }

  setTheater(on: boolean): void {
    if (this.theater === on) return;
    this.theater = on;
    this.sink.onTheater(on);
    this.publish();
  }

  noteTheater(on: boolean): void {
    if (this.theater === on) return;
    this.theater = on;
    this.publish();
  }

  showFailure(body: string): void {
    this.backend.pause();
    this.forcedError = true;
    this.opening = false;
    this.errorTitle = "Couldn't open that file";
    this.errorBody = body;
    this.publish();
  }

  startOver(): void {
    if (!this.canControl()) return;
    this.backend.seek(0);
    this.resumeLabel = null;
    this.persistPosition(true);
    this.publish();
  }

  persist(): void {
    this.persistPosition(true);
    this.persistAudio();
  }

  destroy(): void {
    this.clearPictureCheck();
    this.persist();
    this.unsubscribe();
    this.backend.destroy();
  }

  private onBackend(): void {
    const snapshot = this.backend.getSnapshot();
    if (!this.media) {
      this.publish();
      return;
    }
    if (snapshot.status === "error") {
      if (!this.opening && this.canFallBack(this.media)) {
        void this.fallBack(this.media);
        return;
      }
      const copy = describeMediaError({
        filename: this.media.source.filename,
        code: snapshot.errorCode,
        extension: this.media.source.extension,
        detail: snapshot.errorDetail,
      });
      this.publishError(copy.title, copy.body);
      return;
    }
    const now = Date.now();
    if (snapshot.status === "playing" && now - this.lastSave > SAVE_INTERVAL_MS) {
      this.persistPosition();
    }
    this.publish();
  }

  private persistPosition(force = false): void {
    if (!this.media) return;
    const snapshot = this.backend.getSnapshot();
    if (snapshot.status === "idle" || snapshot.status === "loading") return;
    const now = Date.now();
    if (!force && now - this.lastSave < SAVE_INTERVAL_MS) return;
    this.lastSave = now;
    this.store.updateFile(this.media.source.id, { position: snapshot.currentTime });
    this.sink.onProgress?.(this.media.source.id, snapshot.currentTime, snapshot.duration);
  }

  /** The file that is loaded, if any. */
  currentId(): string | null {
    return this.media?.source.id ?? null;
  }

  /** Pause and save, e.g. when the home screen covers the player. */
  suspend(): void {
    if (this.backend.getSnapshot().status === "playing") this.backend.pause();
    this.persist();
    this.publish();
  }

  /**
   * Pause without a flash or a resume save, for an editor scrub that will
   * resume (or not) when the drag ends. Unlike `suspend()`, this only
   * pauses: it never writes the position the drag is about to leave.
   */
  pausePlayback(): void {
    if (!this.canControl()) return;
    if (this.backend.getSnapshot().status !== "playing") return;
    this.backend.pause();
    this.publish();
  }

  /** Resume after `suspend()`. */
  resumePlayback(): void {
    if (!this.canControl()) return;
    if (this.backend.getSnapshot().status === "ended") return;
    void this.backend.play().catch(() => {});
    this.publish();
  }

  private persistAudio(): void {
    const snapshot = this.backend.getSnapshot();
    // A held-Space boost is temporary, so the saved speed is the one underneath it.
    const rate = this.boost?.rate ?? snapshot.rate;
    const patch = { volume: snapshot.volume, muted: snapshot.muted, rate };
    if (this.media) this.store.updateFile(this.media.source.id, patch);
    else this.store.setDefaults(patch);
  }

  private canControl(): boolean {
    return this.media != null && !this.opening && this.buildPhase() === "ready";
  }

  private buildPhase(): PlayerState["phase"] {
    if (this.forcedError) return "error";
    if (!this.media) return "empty";
    if (this.opening) return "loading";
    const status = this.backend.getSnapshot().status;
    if (status === "error") return "error";
    if (status === "loading" || status === "idle") return "loading";
    return "ready";
  }

  private publishError(title: string, body: string): void {
    this.errorTitle = title;
    this.errorBody = body;
    this.opening = false;
    this.publish();
  }

  private publish(): void {
    this.sink.onState(this.buildState());
  }

  private indexOfCurrent(): number {
    if (!this.media) return -1;
    return this.media.playlist.findIndex((item) => item.id === this.media?.source.id);
  }

  private buildState(): PlayerState {
    const snapshot = this.backend.getSnapshot();
    const base = initialState();
    const phase = this.buildPhase();
    const next = this.peekNext();
    const playing = snapshot.status === "playing";
    return {
      ...base,
      phase,
      playing,
      ended: snapshot.status === "ended",
      buffering: phase === "loading" || (playing && snapshot.buffering),
      currentTime: snapshot.currentTime,
      duration: snapshot.duration,
      buffered: snapshot.buffered,
      volume: snapshot.volume,
      muted: snapshot.muted || snapshot.volume === 0,
      rate: snapshot.rate,
      filename: this.media?.source.filename ?? null,
      chapterTitle: chapterAt(this.chapters, snapshot.currentTime)?.title ?? null,
      chapters: this.chapters,
      hasNext: next != null,
      nextFilename: next?.filename ?? null,
      tracks: this.tracks.map((track) => ({
        id: track.id,
        label: track.label,
        embedded: track.embeddedIndex != null,
        disabled: track.disabled ?? false,
        note: track.note ?? null,
        loading: track.loading ?? false,
      })),
      activeTrackId: this.captionsOn ? this.activeTrackId : null,
      captionsOn: this.captionsOn && this.activeTrackId != null,
      errorTitle: phase === "error" ? this.errorTitle : null,
      errorBody: phase === "error" ? this.errorBody : null,
      fullscreen: this.fullscreen,
      theater: this.theater,
      resumeLabel: this.resumeLabel,
      boosting: this.boost != null,
      convertNote: phase === "ready" ? this.convertNote : null,
      subtitleDelay: this.subtitleDelay,
      audioTracks: this.audioTracks.map((track) => ({
        index: track.index,
        label: audioTrackLabel(track),
        language: track.language,
        disabled: !track.playable,
      })),
      activeAudioTrack: this.activeAudio,
      switchingAudio: this.switchingAudio,
      audioLanguage: this.store.prefs().audioLanguage ?? null,
      equalizer: this.eq,
    };
  }
}

export function createController(
  backend: PlaybackBackend,
  sink: PlayerSink,
  store: ResumeStore = createResumeStore(localStorage),
  options: ControllerOptions = {},
): PlayerController {
  return new PlayerController(backend, store, sink, options);
}
