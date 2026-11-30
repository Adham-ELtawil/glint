/**
 * Glint's audio equalizer: ten bands on the Web Audio API, wired to the one
 * `<video>` element. Presets and the gain maths are plain functions; the
 * graph is built only the first time the equalizer is turned on, so people
 * who never use it keep the element's own, untouched audio path.
 */

/** Band centres in Hz (ISO 10-band). */
export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;
/** Width of the peaking bands (about one octave). */
export const EQ_Q = 1.41;

export type EqPresetId = "flat" | "bass" | "vocal" | "movie" | "treble" | "custom";

export interface EqPreset {
  id: Exclude<EqPresetId, "custom">;
  label: string;
  gains: number[];
}

export const EQ_PRESETS: readonly EqPreset[] = [
  { id: "flat", label: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: "bass", label: "Bass Boost", gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { id: "vocal", label: "Vocal", gains: [-2, -2, -1, 0, 2, 4, 4, 3, 1, 0] },
  { id: "movie", label: "Movie", gains: [4, 3, 1, 0, 0, 1, 2, 2, 1, 0] },
  { id: "treble", label: "Treble", gains: [0, 0, 0, 0, 0, 1, 2, 4, 5, 6] },
];

export interface EqSettings {
  enabled: boolean;
  preset: EqPresetId;
  /** One gain per band, in dB. */
  gains: number[];
}

export function defaultEq(): EqSettings {
  return { enabled: false, preset: "flat", gains: EQ_BANDS.map(() => 0) };
}

/** Within ±12 dB, on a 0.5 dB grid; anything odd is 0. */
export function clampGain(db: number): number {
  if (typeof db !== "number" || !Number.isFinite(db)) return 0;
  const limited = Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, db));
  const rounded = Math.round(limited * 2) / 2;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function sameGains(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** The preset these gains are exactly, or "custom". */
export function presetFor(gains: readonly number[]): EqPresetId {
  return EQ_PRESETS.find((preset) => sameGains(preset.gains, gains))?.id ?? "custom";
}

/** A preset's gains; "custom" keeps the given gains. */
export function presetGains(id: EqPresetId, custom: readonly number[]): number[] {
  const preset = EQ_PRESETS.find((item) => item.id === id);
  if (preset) return [...preset.gains];
  return EQ_BANDS.map((_, index) => clampGain(custom[index] ?? 0));
}

/** A stored or edited setting, made safe: ten clamped gains and a preset that matches them. */
export function normalizeEq(raw: unknown): EqSettings {
  const fallback = defaultEq();
  if (!raw || typeof raw !== "object") return fallback;
  const record = raw as Partial<Record<keyof EqSettings, unknown>>;
  const source = Array.isArray(record.gains) ? record.gains : [];
  const gains = EQ_BANDS.map((_, index) => clampGain(Number(source[index] ?? 0)));
  return {
    enabled: record.enabled === true,
    preset: presetFor(gains),
    gains,
  };
}

/** "Off", "Bass Boost", "Custom"… for the settings menu. */
export function eqLabel(settings: EqSettings): string {
  if (!settings.enabled) return "Off";
  return EQ_PRESETS.find((preset) => preset.id === settings.preset)?.label ?? "Custom";
}

/**
 * The equalizer's combined response at `frequency`, in dB: the ten filters
 * in series, with the coefficients the Web Audio spec gives each filter type
 * (shelves use slope 1; peaking bands use `EQ_Q`).
 */
export function responseDb(
  gains: readonly number[],
  frequency: number,
  sampleRate = 48000,
): number {
  let total = 0;
  const w = (2 * Math.PI * frequency) / sampleRate;
  EQ_BANDS.forEach((centre, band) => {
    const gain = gains[band] ?? 0;
    if (!gain) return;
    total += biquadDb(filterType(band), centre, gain, w, sampleRate);
  });
  return total;
}

function biquadDb(
  type: BiquadFilterType,
  centre: number,
  gain: number,
  w: number,
  sampleRate: number,
): number {
  const A = Math.pow(10, gain / 40);
  const w0 = (2 * Math.PI * Math.min(centre, sampleRate / 2)) / sampleRate;
  const cos = Math.cos(w0);
  let b: [number, number, number];
  let a: [number, number, number];
  if (type === "peaking") {
    const alpha = Math.sin(w0) / (2 * EQ_Q);
    b = [1 + alpha * A, -2 * cos, 1 - alpha * A];
    a = [1 + alpha / A, -2 * cos, 1 - alpha / A];
  } else {
    const k = 2 * Math.sqrt(A) * (Math.sin(w0) / Math.SQRT2);
    if (type === "lowshelf") {
      b = [
        A * (A + 1 - (A - 1) * cos + k),
        2 * A * (A - 1 - (A + 1) * cos),
        A * (A + 1 - (A - 1) * cos - k),
      ];
      a = [A + 1 + (A - 1) * cos + k, -2 * (A - 1 + (A + 1) * cos), A + 1 + (A - 1) * cos - k];
    } else {
      b = [
        A * (A + 1 + (A - 1) * cos + k),
        -2 * A * (A - 1 + (A + 1) * cos),
        A * (A + 1 + (A - 1) * cos - k),
      ];
      a = [A + 1 - (A - 1) * cos + k, 2 * (A - 1 - (A + 1) * cos), A + 1 - (A - 1) * cos - k];
    }
  }
  return 20 * Math.log10(magnitude(b, w) / magnitude(a, w));
}

/** |c0 + c1·e^-jw + c2·e^-2jw| */
function magnitude(c: [number, number, number], w: number): number {
  const re = c[0] + c[1] * Math.cos(w) + c[2] * Math.cos(2 * w);
  const im = -c[1] * Math.sin(w) - c[2] * Math.sin(2 * w);
  return Math.hypot(re, im);
}

/** 20 Hz – 20 kHz, 1/12 octave apart. */
const PROBE_FREQUENCIES = Array.from({ length: 121 }, (_, i) => 20 * Math.pow(2, i / 12));

/**
 * Pre-gain that leaves headroom for the loudest point of the combined
 * response (neighbouring boosts add up), so boosted bands reshape the sound
 * instead of clipping it. Rounded to 0.1 dB.
 */
export function autoPreampDb(gains: readonly number[], sampleRate = 48000): number {
  if (!gains.some((gain) => gain > 0)) return 0;
  const peak = Math.max(
    0,
    ...PROBE_FREQUENCIES.filter((f) => f < sampleRate / 2).map((f) =>
      responseDb(gains, f, sampleRate),
    ),
  );
  return peak === 0 ? 0 : -Math.ceil(peak * 10) / 10;
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function filterType(band: number): BiquadFilterType {
  if (band === 0) return "lowshelf";
  if (band === EQ_BANDS.length - 1) return "highshelf";
  return "peaking";
}

/** How long gain changes glide, in seconds (avoids clicks while dragging). */
const GLIDE = 0.015;

/**
 * The Web Audio graph: element → pre-gain → 10 filters → [limiter] → speakers.
 *
 * - `createMediaElementSource` can be called only once per element and can't
 *   be undone, so nothing is created until the equalizer is first turned on.
 *   After that, "off" routes the element straight to the speakers.
 * - Glint's media is CORS-enabled (loopback server with
 *   `Access-Control-Allow-Origin` and `crossOrigin = "anonymous"`, or a blob
 *   URL), otherwise the source would output silence.
 * - The speakers get as many channels as they have (up to 8), so 5.1 stays
 *   5.1. The limiter (a DynamicsCompressor) can only carry 2 channels, so it
 *   is used only for stereo output; the pre-gain alone prevents clipping.
 */
export class EqualizerGraph {
  private context: AudioContext | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private preamp: GainNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private routed: "eq" | "bypass" | null = null;
  private failed = false;
  private sampleRate = 48000;

  constructor(
    private readonly element: HTMLMediaElement,
    private readonly createContext: () => AudioContext = () =>
      new AudioContext({ latencyHint: "interactive" }),
  ) {}

  /** Whether the Web Audio graph exists (the equalizer was turned on at least once). */
  get active(): boolean {
    return this.context != null;
  }

  /** The channel count the speakers get (for tests and diagnostics). */
  get outputChannels(): number {
    return this.context?.destination.channelCount ?? 0;
  }

  apply(settings: EqSettings): void {
    try {
      if (!settings.enabled) {
        if (this.context) this.route("bypass");
        return;
      }
      if (!this.build()) return;
      const ctx = this.context!;
      const now = ctx.currentTime;
      this.filters.forEach((filter, band) => setParam(filter.gain, settings.gains[band] ?? 0, now));
      setParam(this.preamp!.gain, dbToGain(autoPreampDb(settings.gains, this.sampleRate)), now);
      this.route("eq");
      this.resume();
    } catch (error) {
      this.warn(error);
    }
  }

  /** Browsers start an AudioContext suspended until playback; nudge it. */
  resume(): void {
    const ctx = this.context;
    if (ctx && ctx.state === "suspended") {
      ctx.resume().catch(() => {
        // Tried again on the next play.
      });
    }
  }

  private build(): boolean {
    if (this.context) return true;
    if (this.failed) return false;
    let ctx: AudioContext | null = null;
    try {
      ctx = this.createContext();
      const destination = ctx.destination;
      if (destination.maxChannelCount > 2) {
        try {
          destination.channelCount = Math.min(destination.maxChannelCount, 8);
          destination.channelInterpretation = "speakers";
        } catch {
          // Keep stereo output.
        }
      }
      const preamp = ctx.createGain();
      const filters = EQ_BANDS.map((frequency, band) => {
        const filter = ctx!.createBiquadFilter();
        filter.type = filterType(band);
        filter.frequency.value = frequency;
        filter.Q.value = EQ_Q;
        filter.gain.value = 0;
        return filter;
      });
      let limiter: DynamicsCompressorNode | null = null;
      if (destination.channelCount <= 2) {
        limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -1;
        limiter.knee.value = 0;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.25;
      }
      // The fixed part of the chain: pre-gain → filters → limiter → speakers.
      let node: AudioNode = preamp;
      for (const filter of filters) {
        node.connect(filter);
        node = filter;
      }
      if (limiter) {
        node.connect(limiter);
        node = limiter;
      }
      node.connect(destination);
      // Last, because it can't be undone: from here the element's sound only
      // reaches the speakers through this context.
      this.source = ctx.createMediaElementSource(this.element);
      this.preamp = preamp;
      this.filters = filters;
      this.context = ctx;
      this.sampleRate = ctx.sampleRate || 48000;
      return true;
    } catch (error) {
      this.failed = true;
      this.warn(error);
      if (ctx && !this.source) void ctx.close?.().catch(() => {});
      return false;
    }
  }

  private route(to: "eq" | "bypass"): void {
    if (!this.context || !this.source || this.routed === to) return;
    this.source.disconnect();
    this.source.connect(to === "eq" ? this.preamp! : this.context.destination);
    this.routed = to;
  }

  private warned = false;
  private warn(error: unknown): void {
    if (this.warned) return;
    this.warned = true;
    console.warn("Glint equalizer unavailable:", error);
  }
}

function setParam(param: AudioParam, value: number, now: number): void {
  try {
    param.setTargetAtTime(value, now, GLIDE);
  } catch {
    param.value = value;
  }
}
