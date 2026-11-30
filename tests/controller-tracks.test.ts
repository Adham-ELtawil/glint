import { describe, expect, it, vi } from "vitest";
import type {
  AudioTrackInfo,
  EmbeddedSubtitleInfo,
  MediaSource as Source,
  OpenedMedia,
  StreamSource,
} from "../src/model/media";
import {
  emptySnapshot,
  type PlaybackBackend,
  type PlaybackSnapshot,
  type SubtitleCueTrack,
  type VideoHealth,
} from "../src/player/backend";
import { PlayerController, type AudioChoice, type TrackApi } from "../src/player/controller";
import type { EqSettings } from "../src/player/equalizer";
import { EQ_STORAGE_KEY } from "../src/player/eq-store";
import { createResumeStore, memoryStorage } from "../src/player/resume-store";
import type { FlashEffect, PlayerState } from "../src/player/state";

class FakeBackend implements PlaybackBackend {
  readonly kind = "html5" as const;
  duration = 200;
  failCode: number | null = null;
  /** Fail only files the webview would play itself (no ffmpeg stream). */
  failNative = false;
  health: VideoHealth = { width: 640, frames: 24 };
  loaded: Source[] = [];
  subtitles: string | null = null;
  private snapshot: PlaybackSnapshot = emptySnapshot();
  private listeners = new Set<() => void>();

  attach(): void {}

  async load(source: Source): Promise<void> {
    this.loaded.push(source);
    if (this.failCode != null || (this.failNative && !source.stream)) {
      this.snapshot = {
        ...this.snapshot,
        status: "error",
        errorCode: this.failCode ?? 4,
        currentTime: 0,
      };
      this.emit();
      throw new Error("unsupported");
    }
    this.snapshot = {
      ...this.snapshot,
      status: "paused",
      duration: this.duration,
      currentTime: 0,
      errorCode: null,
    };
    this.emit();
  }

  async play(): Promise<void> {
    this.snapshot = { ...this.snapshot, status: "playing" };
    this.emit();
  }

  pause(): void {
    this.snapshot = { ...this.snapshot, status: "paused" };
    this.emit();
  }

  seek(time: number): void {
    const next = Math.min(this.snapshot.duration, Math.max(0, time));
    this.snapshot = { ...this.snapshot, currentTime: next, status: "paused" };
    this.emit();
  }

  setVolume(volume: number): void {
    this.snapshot = { ...this.snapshot, volume };
    this.emit();
  }

  setMuted(muted: boolean): void {
    this.snapshot = { ...this.snapshot, muted };
    this.emit();
  }

  setRate(rate: number): void {
    this.snapshot = { ...this.snapshot, rate };
    this.emit();
  }

  eq: EqSettings | null = null;
  setEqualizer(settings: EqSettings): void {
    this.eq = settings;
  }

  setSubtitles(track: SubtitleCueTrack | null): void {
    this.subtitles = track?.vtt ?? null;
  }

  getSnapshot(): PlaybackSnapshot {
    return this.snapshot;
  }

  videoHealth(): VideoHealth {
    return this.health;
  }

  advance(time: number): void {
    this.snapshot = { ...this.snapshot, currentTime: time };
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  destroy(): void {}

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

class RecordingSink {
  state: PlayerState | null = null;
  flashes: FlashEffect[] = [];
  titles: Array<string | null> = [];
  fullscreen: boolean[] = [];
  theater: boolean[] = [];

  onState(state: PlayerState): void {
    this.state = state;
  }
  onFlash(effect: FlashEffect): void {
    this.flashes.push(effect);
  }
  onTitle(filename: string | null): void {
    this.titles.push(filename);
  }
  onFullscreen(on: boolean): void {
    this.fullscreen.push(on);
  }
  onTheater(on: boolean): void {
    this.theater.push(on);
  }
}

const FILE = "/videos/movie.mkv";

function stream(track: number): StreamSource {
  return {
    url: `http://127.0.0.1/stream/${track}`,
    mode: "audio",
    duration: 200,
    timeOffset: 10,
    hasVideo: true,
  };
}

function audio(index: number, language: string, playable = true): AudioTrackInfo {
  return {
    index,
    codec: "aac",
    channels: 2,
    language,
    title: null,
    default: index === 0,
    playable,
  };
}

function sub(index: number, extras: Partial<EmbeddedSubtitleInfo> = {}): EmbeddedSubtitleInfo {
  return {
    index,
    codec: "subrip",
    kind: "text",
    language: "eng",
    title: null,
    default: false,
    forced: false,
    supported: true,
    ...extras,
  };
}

function movie(extras: Partial<OpenedMedia> = {}): OpenedMedia {
  return {
    source: {
      id: FILE,
      path: FILE,
      url: "http://127.0.0.1/media/movie",
      filename: "movie.mkv",
      extension: "mkv",
      audioTrack: 0,
    },
    playlist: [],
    subtitles: [],
    chaptersText: null,
    chaptersFormat: null,
    audioTracks: [audio(0, "eng"), audio(1, "ara"), audio(2, "jpn", false)],
    embeddedSubtitles: [],
    ...extras,
  };
}

class FakeTracks implements TrackApi {
  audioCalls: number[] = [];
  subtitleCalls: number[] = [];
  vtt: Record<number, string> = {};
  failAudio = false;
  async selectAudioTrack(_path: string, index: number): Promise<AudioChoice> {
    this.audioCalls.push(index);
    if (this.failAudio) throw new Error("nope");
    return {
      stream: index === 0 ? null : stream(index),
      fallback: null,
      transcode: null,
      audioTrack: index,
    };
  }
  async extractSubtitle(_path: string, index: number): Promise<string> {
    this.subtitleCalls.push(index);
    const vtt = this.vtt[index];
    if (vtt == null) throw new Error("bad track");
    return vtt;
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(storage = memoryStorage()) {
  const store = createResumeStore(storage);
  const backend = new FakeBackend();
  const sink = new RecordingSink();
  const tracks = new FakeTracks();
  const player = new PlayerController(backend, store, sink, { tracks, eqStorage: storage });
  return { store, backend, sink, tracks, player, storage };
}

describe("audio tracks", () => {
  it("lists the tracks and switches, keeping the time and play state", async () => {
    const { backend, sink, tracks, player, store } = setup();
    await player.open(movie());
    expect(sink.state?.audioTracks.map((track) => track.label)).toEqual([
      "English · AAC Stereo",
      "Arabic · AAC Stereo",
      "Japanese · AAC Stereo",
    ]);
    expect(sink.state?.audioTracks[2].disabled).toBe(true);
    expect(sink.state?.activeAudioTrack).toBe(0);
    backend.advance(83);
    await player.selectAudioTrack(1);
    expect(tracks.audioCalls).toEqual([1]);
    expect(backend.loaded.at(-1)?.stream?.url).toBe("http://127.0.0.1/stream/1");
    expect(backend.getSnapshot()).toMatchObject({ currentTime: 83, status: "playing" });
    expect(sink.state?.activeAudioTrack).toBe(1);
    expect(sink.state?.switchingAudio).toBe(false);
    expect(store.file(FILE)?.audioTrack).toBe(1);
    expect(sink.flashes.at(-1)).toEqual({ kind: "audio", label: "Arabic · AAC Stereo" });
  });

  it("stays paused when switching while paused, and back to native for track 1", async () => {
    const { backend, sink, player } = setup();
    await player.open(movie());
    await player.selectAudioTrack(1);
    backend.advance(50);
    backend.pause();
    await player.selectAudioTrack(0);
    expect(backend.loaded.at(-1)?.stream ?? null).toBeNull();
    expect(backend.getSnapshot()).toMatchObject({ currentTime: 50, status: "paused" });
    expect(sink.state?.activeAudioTrack).toBe(0);
  });

  it("ignores unplayable tracks and reports a failed switch", async () => {
    const { backend, sink, tracks, player } = setup();
    await player.open(movie());
    const loads = backend.loaded.length;
    await player.selectAudioTrack(2);
    expect(tracks.audioCalls).toEqual([]);
    tracks.failAudio = true;
    await player.selectAudioTrack(1);
    expect(backend.loaded.length).toBe(loads);
    expect(sink.flashes.at(-1)).toEqual({
      kind: "audio",
      label: "Couldn't switch the audio track",
    });
    expect(sink.state?.activeAudioTrack).toBe(0);
  });

  it("reopens a file with its remembered track, else the preferred language", async () => {
    const storage = memoryStorage();
    const first = setup(storage);
    first.store.updateFile(FILE, { audioTrack: 1 });
    await first.player.open(movie());
    expect(first.tracks.audioCalls).toEqual([1]);
    expect(first.backend.loaded[0].stream?.url).toBe("http://127.0.0.1/stream/1");
    expect(first.backend.loaded).toHaveLength(1);

    const second = setup(memoryStorage());
    second.player.setAudioLanguage("ara");
    await second.player.open(movie({ source: { ...movie().source, id: "/videos/other.mkv" } }));
    expect(second.tracks.audioCalls).toEqual([1]);
    expect(second.sink.state?.audioLanguage).toBe("ara");
    expect(second.sink.state?.activeAudioTrack).toBe(1);
  });

  it("plays the file's own track when the preferred one can't be opened", async () => {
    const { backend, tracks, player, store, sink } = setup();
    store.setAudioLanguage("ara");
    tracks.failAudio = true;
    await player.open(movie());
    expect(backend.loaded).toHaveLength(1);
    expect(backend.loaded[0].stream ?? null).toBeNull();
    expect(sink.state?.activeAudioTrack).toBe(0);
  });
});

describe("audio switch edge cases", () => {
  it("uses the time at the moment the new track is ready", async () => {
    const { backend, tracks, player } = setup();
    await player.open(movie());
    backend.advance(20);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = tracks.selectAudioTrack.bind(tracks);
    tracks.selectAudioTrack = async (path, index) => {
      await gate;
      return original(path, index);
    };
    const switching = player.selectAudioTrack(1);
    backend.seek(90);
    release();
    await switching;
    expect(backend.getSnapshot().currentTime).toBe(90);
  });

  it("keeps a subtitle file opened by hand", async () => {
    const { backend, player, sink } = setup();
    await player.open(movie());
    player.addSubtitle({
      id: "/subs/extra.vtt",
      label: "extra.vtt",
      vtt: "WEBVTT\n\n00:01.000 --> 00:02.000\nX\n",
    });
    await player.selectAudioTrack(1);
    expect(sink.state?.tracks.map((track) => track.id)).toContain("/subs/extra.vtt");
    expect(sink.state?.activeTrackId).toBe("/subs/extra.vtt");
    expect(backend.subtitles).toContain("X");
  });

  it("doesn't leave the menu busy when another file opens mid-switch", async () => {
    const { tracks, player, sink } = setup();
    await player.open(movie());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = tracks.selectAudioTrack.bind(tracks);
    tracks.selectAudioTrack = async (path, index) => {
      await gate;
      return original(path, index);
    };
    const switching = player.selectAudioTrack(1);
    expect(sink.state?.switchingAudio).toBe(true);
    tracks.selectAudioTrack = original;
    await player.open(
      movie({ source: { ...movie().source, id: "/videos/next.mkv", path: "/videos/next.mkv" } }),
    );
    expect(sink.state?.switchingAudio).toBe(false);
    release();
    await switching;
    expect(sink.state?.switchingAudio).toBe(false);
    expect(sink.state?.activeAudioTrack).toBe(0);
  });
});

describe("embedded subtitles", () => {
  const WEBVTT = "WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n";

  it("lists embedded tracks after subtitle files, with image tracks disabled", async () => {
    const { sink, player } = setup();
    await player.open(
      movie({
        subtitles: [
          { id: "/videos/movie.en.srt", label: "movie.en.srt", format: "vtt", content: "WEBVTT\n" },
        ],
        embeddedSubtitles: [
          sub(0),
          sub(1, { codec: "hdmv_pgs_subtitle", kind: "image", supported: false, language: "fre" }),
        ],
      }),
    );
    const rows = sink.state!.tracks;
    expect(rows.map((row) => row.label)).toEqual(["movie.en.srt", "English", "French"]);
    expect(rows[1]).toMatchObject({ embedded: true, disabled: false });
    expect(rows[2]).toMatchObject({ disabled: true, note: "Image subtitles aren't supported yet" });
    // The file next to the video is the one shown.
    expect(sink.state?.activeTrackId).toBe("/videos/movie.en.srt");
  });

  it("reads an embedded track when picked, once, and shows it", async () => {
    const { backend, sink, tracks, player } = setup();
    tracks.vtt[0] = WEBVTT;
    player.selectTrack(null);
    await player.open(movie({ embeddedSubtitles: [sub(0)] }));
    expect(tracks.subtitleCalls).toEqual([]);
    player.selectTrack("embedded:0");
    expect(sink.state?.tracks[0].loading).toBe(true);
    await flush();
    expect(tracks.subtitleCalls).toEqual([0]);
    expect(backend.subtitles).toBe(WEBVTT);
    expect(sink.state?.tracks[0].loading).toBe(false);
    player.selectTrack(null);
    player.selectTrack("embedded:0");
    await flush();
    expect(tracks.subtitleCalls).toEqual([0]);
    expect(backend.subtitles).toBe(WEBVTT);
  });

  it("turns on the default track when captions are on, never a forced one", async () => {
    const { sink, tracks, player } = setup();
    tracks.vtt[1] = WEBVTT;
    await player.open(
      movie({ embeddedSubtitles: [sub(0, { forced: true, default: true }), sub(1)] }),
    );
    await flush();
    expect(sink.state?.activeTrackId).toBe("embedded:1");
    expect(tracks.subtitleCalls).toEqual([1]);

    const other = setup();
    await other.player.open(movie({ embeddedSubtitles: [sub(0, { forced: true })] }));
    await flush();
    expect(other.sink.state?.activeTrackId).toBeNull();
    expect(other.tracks.subtitleCalls).toEqual([]);
  });

  it("disables a track that can't be read and says so", async () => {
    const { backend, sink, player } = setup();
    await player.open(movie({ embeddedSubtitles: [sub(0)] }));
    await flush();
    expect(sink.state?.activeTrackId).toBeNull();
    expect(sink.state?.tracks[0]).toMatchObject({
      disabled: true,
      note: "Couldn't read this track",
    });
    expect(sink.state?.captionsOn).toBe(false);
    expect(backend.subtitles).toBeNull();
    expect(sink.flashes.at(-1)).toEqual({
      kind: "subtitle",
      label: "Couldn't read these subtitles",
    });
  });

  it("keeps the chosen subtitles across an audio switch without reading them again", async () => {
    const { backend, sink, tracks, player } = setup();
    tracks.vtt[0] = WEBVTT;
    await player.open(movie({ embeddedSubtitles: [sub(0)] }));
    await flush();
    await player.selectAudioTrack(1);
    await flush();
    expect(sink.state?.activeTrackId).toBe("embedded:0");
    expect(backend.subtitles).toBe(WEBVTT);
    expect(tracks.subtitleCalls).toEqual([0]);
  });
});

describe("equalizer", () => {
  it("applies and saves presets and band changes", () => {
    const { backend, sink, player, storage } = setup();
    expect(backend.eq?.enabled).toBe(false);
    player.setEqualizerPreset("bass");
    expect(backend.eq).toMatchObject({ enabled: true, preset: "bass" });
    expect(sink.state?.equalizer.preset).toBe("bass");
    player.setEqualizerGain(9, 3);
    expect(backend.eq?.preset).toBe("custom");
    expect(backend.eq?.gains[9]).toBe(3);
    player.setEqualizerEnabled(false);
    expect(backend.eq?.enabled).toBe(false);
    expect(JSON.parse(storage.getItem(EQ_STORAGE_KEY)!)).toMatchObject({ enabled: false });
    player.resetEqualizer();
    expect(backend.eq?.gains.every((gain) => gain === 0)).toBe(true);
    // A new session starts with the saved setting.
    const again = new PlayerController(
      new FakeBackend(),
      createResumeStore(storage),
      new RecordingSink(),
      {
        eqStorage: storage,
      },
    );
    expect(again.getState().equalizer.enabled).toBe(false);
    void vi;
  });
});
