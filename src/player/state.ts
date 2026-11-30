import type { Chapter } from "./chapters";
import { defaultEq, type EqSettings } from "./equalizer";

/** A subtitle choice in the menu: a file next to the video, or a track inside it. */
export interface SubtitleChoice {
  id: string;
  label: string;
  /** Inside the video file (extracted on first use). */
  embedded?: boolean;
  /** Listed, but Glint can't show it (image subtitles). */
  disabled?: boolean;
  /** Why it is disabled. */
  note?: string | null;
  /** Being read from the video file. */
  loading?: boolean;
}

export interface AudioChoice {
  index: number;
  label: string;
  /** Language tag, for "Prefer … in every video". */
  language: string | null;
  disabled: boolean;
}

export type PlayerPhase = "empty" | "loading" | "ready" | "error";

export interface PlayerState {
  phase: PlayerPhase;
  playing: boolean;
  ended: boolean;
  buffering: boolean;
  currentTime: number;
  duration: number;
  buffered: { start: number; end: number }[];
  volume: number;
  muted: boolean;
  rate: number;
  filename: string | null;
  chapterTitle: string | null;
  chapters: Chapter[];
  hasNext: boolean;
  nextFilename: string | null;
  tracks: SubtitleChoice[];
  activeTrackId: string | null;
  captionsOn: boolean;
  errorTitle: string | null;
  errorBody: string | null;
  fullscreen: boolean;
  theater: boolean;
  resumeLabel: string | null;
  /** True while Space is held for temporary 2x playback. */
  boosting: boolean;
  /** "Converting audio…" etc. while the file plays through Glint's ffmpeg. */
  convertNote: string | null;
  /** Seconds the subtitles are shifted by (G / H); positive is later. */
  subtitleDelay: number;
  /** Audio tracks inside the file; the menu shows them when there are two or more. */
  audioTracks: AudioChoice[];
  activeAudioTrack: number | null;
  /** True while Glint reopens the file with another audio track. */
  switchingAudio: boolean;
  /** Preferred audio language for every video (a tag such as "ara"), or null. */
  audioLanguage: string | null;
  equalizer: EqSettings;
}

export type FlashEffect =
  | { kind: "play" }
  | { kind: "pause" }
  | { kind: "seek"; direction: -1 | 1; label: string }
  | { kind: "volume"; label: string }
  | { kind: "rate"; label: string }
  | { kind: "subtitle"; label: string }
  | { kind: "audio"; label: string };

export function initialState(): PlayerState {
  return {
    phase: "empty",
    playing: false,
    ended: false,
    buffering: false,
    currentTime: 0,
    duration: 0,
    buffered: [],
    volume: 1,
    muted: false,
    rate: 1,
    filename: null,
    chapterTitle: null,
    chapters: [],
    hasNext: false,
    nextFilename: null,
    tracks: [],
    activeTrackId: null,
    captionsOn: true,
    errorTitle: null,
    errorBody: null,
    fullscreen: false,
    theater: false,
    resumeLabel: null,
    boosting: false,
    convertNote: null,
    subtitleDelay: 0,
    audioTracks: [],
    activeAudioTrack: null,
    switchingAudio: false,
    audioLanguage: null,
    equalizer: defaultEq(),
  };
}
