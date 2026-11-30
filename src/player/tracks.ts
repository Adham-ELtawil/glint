import type { AudioTrackInfo, EmbeddedSubtitleInfo } from "../model/media";

/**
 * Names and choices for the audio and subtitle tracks inside a file. Pure
 * functions, so the controller and the menus share one wording.
 */

/** ISO 639-2 (three-letter, as in MKV/MP4 tags) to the two-letter code `Intl` knows. */
const ISO_639_2: Record<string, string> = {
  ara: "ar",
  chi: "zh",
  zho: "zh",
  cze: "cs",
  ces: "cs",
  dan: "da",
  dut: "nl",
  nld: "nl",
  eng: "en",
  fin: "fi",
  fre: "fr",
  fra: "fr",
  ger: "de",
  deu: "de",
  gre: "el",
  ell: "el",
  heb: "he",
  hin: "hi",
  hun: "hu",
  ind: "id",
  ita: "it",
  jpn: "ja",
  kor: "ko",
  may: "ms",
  msa: "ms",
  nor: "no",
  nob: "nb",
  per: "fa",
  fas: "fa",
  pol: "pl",
  por: "pt",
  rum: "ro",
  ron: "ro",
  rus: "ru",
  spa: "es",
  swe: "sv",
  tha: "th",
  tur: "tr",
  ukr: "uk",
  urd: "ur",
  vie: "vi",
  ben: "bn",
  tam: "ta",
  tel: "te",
  fil: "fil",
  tgl: "tl",
  slo: "sk",
  slk: "sk",
  bul: "bg",
  hrv: "hr",
  srp: "sr",
  cat: "ca",
  baq: "eu",
  eus: "eu",
  glg: "gl",
  ice: "is",
  isl: "is",
  lat: "la",
  est: "et",
  lav: "lv",
  lit: "lt",
  slv: "sl",
  mal: "ml",
  mar: "mr",
  kan: "kn",
  guj: "gu",
  pan: "pa",
};

/** A tag like `eng`, `en` or `en-US`, reduced to a comparable code (`en`). */
export function languageCode(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const lower = tag.trim().toLowerCase().replace(/_/g, "-");
  if (!lower || lower === "und" || lower === "mis" || lower === "zxx") return null;
  const base = lower.split("-")[0];
  if (base.length === 3 && ISO_639_2[base]) return ISO_639_2[base];
  return /^[a-z]{2,3}$/.test(base) ? base : null;
}

let displayNames: Intl.DisplayNames | null | undefined;

/** "English", "Arabic"… or the tag in capitals when the name is unknown. */
export function languageName(tag: string | null | undefined): string | null {
  const code = languageCode(tag);
  if (!code) return null;
  if (displayNames === undefined) {
    try {
      displayNames = new Intl.DisplayNames(["en"], { type: "language" });
    } catch {
      displayNames = null;
    }
  }
  try {
    const name = displayNames?.of(code);
    if (name && name.toLowerCase() !== code) return name;
  } catch {
    // Not a language Intl knows: fall through.
  }
  return code.toUpperCase();
}

const CODEC_NAMES: Record<string, string> = {
  aac: "AAC",
  ac3: "AC3",
  eac3: "E-AC3",
  dts: "DTS",
  truehd: "TrueHD",
  mlp: "MLP",
  opus: "Opus",
  vorbis: "Vorbis",
  flac: "FLAC",
  mp3: "MP3",
  mp2: "MP2",
  wmav2: "WMA",
  wmav1: "WMA",
  wmapro: "WMA Pro",
};

function codecName(codec: string): string {
  if (CODEC_NAMES[codec]) return CODEC_NAMES[codec];
  if (codec.startsWith("pcm_")) return "PCM";
  return codec.toUpperCase();
}

function channelName(channels: number): string | null {
  if (channels === 1) return "Mono";
  if (channels === 2) return "Stereo";
  if (channels === 6) return "5.1";
  if (channels === 8) return "7.1";
  return channels > 0 ? `${channels} ch` : null;
}

/** "English · Commentary · AC3 5.1", "Track 2 · AAC Stereo". */
export function audioTrackLabel(track: AudioTrackInfo): string {
  const parts: string[] = [languageName(track.language) ?? `Track ${track.index + 1}`];
  if (track.title && track.title !== parts[0]) parts.push(track.title);
  const format = [codecName(track.codec), channelName(track.channels)].filter(Boolean).join(" ");
  parts.push(format);
  return parts.join(" · ");
}

/** "English", "English · SDH", "Japanese (ASS)", "French · Forced". */
export function subtitleTrackLabel(track: EmbeddedSubtitleInfo): string {
  const parts: string[] = [languageName(track.language) ?? `Track ${track.index + 1}`];
  if (track.title && track.title.toLowerCase() !== parts[0].toLowerCase()) parts.push(track.title);
  if (track.forced && !/forced/i.test(track.title ?? "")) parts.push("Forced");
  let label = parts.join(" · ");
  if (track.codec === "ass" || track.codec === "ssa") label += " (ASS)";
  return label;
}

/** Why an embedded track can't be shown, for its disabled menu row. */
export function subtitleUnsupportedNote(track: EmbeddedSubtitleInfo): string | null {
  if (track.supported) return null;
  if (track.kind === "image") return "Image subtitles aren't supported yet";
  return "This subtitle format isn't supported";
}

/**
 * The audio track to start with: the one picked for this file before, else
 * the first playable track in the preferred language, else null (play the
 * file's own choice).
 */
export function preferredAudioTrack(
  tracks: AudioTrackInfo[],
  remembered: number | null | undefined,
  preferredLanguage: string | null | undefined,
): number | null {
  if (tracks.length < 2) return null;
  if (remembered != null) {
    const track = tracks.find((item) => item.index === remembered);
    if (track?.playable) return track.index;
  }
  const wanted = languageCode(preferredLanguage);
  if (wanted) {
    const matches = tracks.filter(
      (item) => item.playable && languageCode(item.language) === wanted,
    );
    const pick = matches.find((item) => item.default) ?? matches[0];
    if (pick) return pick.index;
  }
  return null;
}

/**
 * The embedded subtitle track to turn on when captions are on and there is
 * no subtitle file next to the video: the default track, else the first one,
 * never a forced-only track and never one Glint can't show.
 */
export function defaultEmbeddedSubtitle(tracks: EmbeddedSubtitleInfo[]): number | null {
  const usable = tracks.filter((track) => track.supported && !track.forced);
  return (usable.find((track) => track.default) ?? usable[0])?.index ?? null;
}
