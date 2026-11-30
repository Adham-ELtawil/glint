import { describe, expect, it } from "vitest";
import type { AudioTrackInfo, EmbeddedSubtitleInfo } from "../src/model/media";
import { createResumeStore, memoryStorage, RESUME_STORAGE_KEY } from "../src/player/resume-store";
import {
  audioTrackLabel,
  defaultEmbeddedSubtitle,
  languageCode,
  languageName,
  preferredAudioTrack,
  subtitleTrackLabel,
  subtitleUnsupportedNote,
} from "../src/player/tracks";

function audio(index: number, extras: Partial<AudioTrackInfo> = {}): AudioTrackInfo {
  return {
    index,
    codec: "aac",
    channels: 2,
    language: null,
    title: null,
    default: index === 0,
    playable: true,
    ...extras,
  };
}

function sub(index: number, extras: Partial<EmbeddedSubtitleInfo> = {}): EmbeddedSubtitleInfo {
  return {
    index,
    codec: "subrip",
    kind: "text",
    language: null,
    title: null,
    default: false,
    forced: false,
    supported: true,
    ...extras,
  };
}

describe("track names", () => {
  it("maps MKV/MP4 language tags to names", () => {
    expect(languageCode("eng")).toBe("en");
    expect(languageCode("ara")).toBe("ar");
    expect(languageCode("fre")).toBe("fr");
    expect(languageCode("en-US")).toBe("en");
    expect(languageCode("und")).toBeNull();
    expect(languageCode("")).toBeNull();
    expect(languageName("eng")).toBe("English");
    expect(languageName("ara")).toBe("Arabic");
    expect(languageName(null)).toBeNull();
  });

  it("names audio tracks by language, title and format", () => {
    expect(audioTrackLabel(audio(0, { language: "eng", codec: "ac3", channels: 6 }))).toBe(
      "English · AC3 5.1",
    );
    expect(audioTrackLabel(audio(1, { language: "ara", title: "Commentary" }))).toBe(
      "Arabic · Commentary · AAC Stereo",
    );
    expect(audioTrackLabel(audio(2, { codec: "dts", channels: 8 }))).toBe("Track 3 · DTS 7.1");
  });

  it("names subtitle tracks and marks ASS and forced ones", () => {
    expect(subtitleTrackLabel(sub(0, { language: "eng" }))).toBe("English");
    expect(subtitleTrackLabel(sub(1, { language: "jpn", codec: "ass" }))).toBe("Japanese (ASS)");
    expect(subtitleTrackLabel(sub(2, { language: "eng", title: "SDH" }))).toBe("English · SDH");
    expect(subtitleTrackLabel(sub(3, { language: "fre", forced: true }))).toBe("French · Forced");
    expect(subtitleTrackLabel(sub(4))).toBe("Track 5");
  });

  it("explains unsupported subtitle tracks", () => {
    expect(subtitleUnsupportedNote(sub(0))).toBeNull();
    expect(
      subtitleUnsupportedNote(
        sub(0, { kind: "image", codec: "hdmv_pgs_subtitle", supported: false }),
      ),
    ).toBe("Image subtitles aren't supported yet");
    expect(subtitleUnsupportedNote(sub(0, { kind: "other", supported: false }))).toBe(
      "This subtitle format isn't supported",
    );
  });
});

describe("track choices", () => {
  const tracks = [
    audio(0, { language: "eng" }),
    audio(1, { language: "ara" }),
    audio(2, { language: "ara", default: false, title: "Commentary" }),
  ];

  it("prefers the track picked for this file, then the preferred language", () => {
    expect(preferredAudioTrack(tracks, 2, "ara")).toBe(2);
    expect(preferredAudioTrack(tracks, null, "ara")).toBe(1);
    expect(preferredAudioTrack(tracks, null, "ar")).toBe(1);
    expect(preferredAudioTrack(tracks, null, "jpn")).toBeNull();
    expect(preferredAudioTrack(tracks, null, null)).toBeNull();
    // A single track: nothing to choose.
    expect(preferredAudioTrack([audio(0, { language: "ara" })], null, "ara")).toBeNull();
  });

  it("ignores a remembered track that is gone or unplayable", () => {
    expect(preferredAudioTrack(tracks, 9, null)).toBeNull();
    const broken = [audio(0), audio(1, { playable: false, language: "ara" })];
    expect(preferredAudioTrack(broken, 1, "ara")).toBeNull();
  });

  it("never turns on a forced or unsupported subtitle track by itself", () => {
    expect(defaultEmbeddedSubtitle([sub(0, { forced: true, default: true }), sub(1)])).toBe(1);
    expect(defaultEmbeddedSubtitle([sub(0), sub(1, { default: true })])).toBe(1);
    expect(defaultEmbeddedSubtitle([sub(0, { supported: false, kind: "image" })])).toBeNull();
    expect(defaultEmbeddedSubtitle([sub(0, { forced: true })])).toBeNull();
    expect(defaultEmbeddedSubtitle([])).toBeNull();
  });
});

describe("resume store: audio choices", () => {
  it("remembers the audio track per file and forgets it on null", () => {
    const storage = memoryStorage();
    const store = createResumeStore(storage);
    store.updateFile("/v/a.mkv", { audioTrack: 2 });
    expect(store.file("/v/a.mkv")?.audioTrack).toBe(2);
    store.updateFile("/v/a.mkv", { position: 30 });
    expect(store.file("/v/a.mkv")?.audioTrack).toBe(2);
    expect(createResumeStore(storage).file("/v/a.mkv")?.audioTrack).toBe(2);
    store.updateFile("/v/a.mkv", { audioTrack: null });
    expect(store.file("/v/a.mkv")?.audioTrack).toBeUndefined();
  });

  it("keeps a global preferred audio language and rejects junk", () => {
    const storage = memoryStorage();
    const store = createResumeStore(storage);
    expect(store.prefs().audioLanguage).toBeNull();
    store.setAudioLanguage("ara");
    expect(createResumeStore(storage).prefs().audioLanguage).toBe("ara");
    store.setAudioLanguage(null);
    expect(store.prefs().audioLanguage).toBeNull();
    store.setAudioLanguage("en_US");
    expect(store.prefs().audioLanguage).toBe("en-us");
    const old = memoryStorage({
      [RESUME_STORAGE_KEY]: JSON.stringify({
        volume: 1,
        files: { a: { position: 1, audioTrack: -3 } },
        audioLanguage: "<script>",
      }),
    });
    const loaded = createResumeStore(old);
    expect(loaded.prefs().audioLanguage).toBeNull();
    expect(loaded.file("a")?.audioTrack).toBeUndefined();
  });
});
