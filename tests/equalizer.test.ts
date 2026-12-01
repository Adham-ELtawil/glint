import { describe, expect, it, vi } from "vitest";
import {
  autoPreampDb,
  clampGain,
  dbToGain,
  filterFrequency,
  defaultEq,
  EQ_BANDS,
  EQ_PRESETS,
  eqLabel,
  EqualizerGraph,
  filterType,
  normalizeEq,
  presetFor,
  presetGains,
  LIMITER_ALLOWANCE_DB,
  limiterMakeupDb,
  responseDb,
} from "../src/player/equalizer";
import { EQ_STORAGE_KEY, loadEq, saveEq } from "../src/player/eq-store";
import { memoryStorage } from "../src/player/resume-store";

describe("equalizer settings", () => {
  it("has ten bands and the five presets in menu order", () => {
    expect(EQ_BANDS).toHaveLength(10);
    expect(EQ_PRESETS.map((preset) => preset.label)).toEqual([
      "Flat",
      "Bass Boost",
      "Vocal",
      "Movie",
      "Treble",
    ]);
    for (const preset of EQ_PRESETS) expect(preset.gains).toHaveLength(10);
  });

  it("clamps gains to ±15 dB on a half-dB grid", () => {
    expect(clampGain(20)).toBe(15);
    expect(clampGain(-40)).toBe(-15);
    expect(clampGain(3.3)).toBe(3.5);
    expect(clampGain(Number.NaN)).toBe(0);
    expect(Object.is(clampGain(-0.1), 0)).toBe(true);
  });

  it("recognises presets from their gains", () => {
    expect(presetFor([9, 8, 6, 3, 0, 0, 0, 0, 0, 0])).toBe("bass");
    expect(presetFor([9, 8, 6, 3, 0, 0, 0, 0, 0, 1])).toBe("custom");
    expect(presetGains("treble", [])).toEqual([0, 0, 0, 0, 0, 1, 3, 6, 8, 9]);
    expect(presetGains("custom", [1, 50])).toEqual([1, 15, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("normalizes stored settings", () => {
    expect(normalizeEq(null)).toEqual(defaultEq());
    expect(normalizeEq("junk")).toEqual(defaultEq());
    const loaded = normalizeEq({ enabled: true, preset: "bass", gains: [1, "x", 99] });
    expect(loaded.gains).toEqual([1, 0, 15, 0, 0, 0, 0, 0, 0, 0]);
    expect(loaded.preset).toBe("custom");
    expect(
      normalizeEq({ enabled: true, preset: "custom", gains: [6, 5, 2, 0, 0, 2, 3, 3, 2, 0] }),
    ).toMatchObject({ preset: "movie", enabled: true });
  });

  it("labels the menu row", () => {
    expect(eqLabel(defaultEq())).toBe("Off");
    expect(eqLabel({ enabled: true, preset: "vocal", gains: [] })).toBe("Vocal");
    expect(eqLabel({ enabled: true, preset: "custom", gains: [] })).toBe("Custom");
  });

  it("follows the Web Audio filter response", () => {
    const one = [0, 0, 0, 0, 0, 6, 0, 0, 0, 0];
    expect(responseDb(one, 1000)).toBeCloseTo(6, 5);
    expect(responseDb(one, 100)).toBeCloseTo(0, 1);
    // The end bands are shelves cornered half an octave inwards, so their
    // own frequency gets most of the gain and everything beyond gets it all.
    expect(filterFrequency(0)).toBeCloseTo(32 * Math.SQRT2, 5);
    expect(filterFrequency(9)).toBeCloseTo(16000 / Math.SQRT2, 5);
    expect(filterFrequency(4)).toBe(500);
    const low = [6, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    expect(responseDb(low, 32 * Math.SQRT2)).toBeCloseTo(3, 1);
    expect(responseDb(low, 32)).toBeGreaterThan(4.5);
    expect(responseDb(low, 5)).toBeCloseTo(6, 1);
    const high = [0, 0, 0, 0, 0, 0, 0, 0, 0, 6];
    expect(responseDb(high, 16000)).toBeGreaterThan(5);
    expect(
      responseDb(
        EQ_BANDS.map(() => 0),
        440,
      ),
    ).toBe(0);
  });

  it("protects multichannel output fully from neighbouring boosts", () => {
    const bass = presetGains("bass", []);
    const peak = Math.max(...[20, 30, 40, 50, 60, 80, 100].map((f) => responseDb(bass, f)));
    expect(peak).toBeGreaterThan(8);
    expect(autoPreampDb(bass)).toBeCloseTo(-peak, 0);
    expect(autoPreampDb([-3, -2, 0])).toBe(0);
    expect(Object.is(autoPreampDb(EQ_BANDS.map(() => 0)), 0)).toBe(true);
    for (const preset of EQ_PRESETS) {
      const pre = autoPreampDb(preset.gains);
      for (let f = 20; f < 20000; f *= 1.03) {
        expect(responseDb(preset.gains, f) + pre).toBeLessThan(0.2);
      }
    }
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3);
  });

  it("takes back the compressor's built-in makeup gain", () => {
    // threshold -1 dB, ratio 20: 0 dBFS comes out at -0.95 dB; makeup 0.6 × 0.95.
    expect(limiterMakeupDb()).toBeCloseTo(0.57, 2);
  });

  it("lets boosts through on stereo, where the limiter catches peaks", () => {
    // Only what goes past LIMITER_ALLOWANCE_DB is taken back, so a boost is
    // louder than Off instead of everything else getting quieter.
    const bass = presetGains("bass", []);
    const pre = autoPreampDb(bass, 48000, LIMITER_ALLOWANCE_DB);
    const peak = Math.max(...[20, 30, 40, 50, 60, 80, 100].map((f) => responseDb(bass, f)));
    expect(pre).toBeCloseTo(-(peak - LIMITER_ALLOWANCE_DB), 0);
    expect(autoPreampDb([3, 3, 0, 0, 0, 0, 0, 0, 0, 0], 48000, LIMITER_ALLOWANCE_DB)).toBe(0);
  });

  it("has presets strong enough to hear", () => {
    const net = (id: Parameters<typeof presetGains>[0], f: number) =>
      responseDb(presetGains(id, []), f) +
      autoPreampDb(presetGains(id, []), 48000, LIMITER_ALLOWANCE_DB);
    // Bass Boost: lows clearly up, the rest not far below Off; ≥ 9 dB tilt.
    expect(net("bass", 64)).toBeGreaterThan(5);
    expect(net("bass", 32)).toBeGreaterThan(3);
    expect(net("bass", 50) - net("bass", 2000)).toBeGreaterThan(9);
    expect(net("treble", 8000)).toBeGreaterThan(5);
    expect(net("treble", 16000)).toBeGreaterThan(3);
    expect(net("treble", 8000) - net("treble", 100)).toBeGreaterThan(9);
    expect(net("vocal", 1500) - net("vocal", 50)).toBeGreaterThan(7);
    expect(net("flat", 1000)).toBe(0);
  });

  it("uses shelves at the ends and peaking bands between", () => {
    expect(filterType(0)).toBe("lowshelf");
    expect(filterType(5)).toBe("peaking");
    expect(filterType(9)).toBe("highshelf");
  });

  it("saves and loads the setting for every video", () => {
    const storage = memoryStorage();
    expect(loadEq(storage)).toEqual(defaultEq());
    saveEq(storage, { enabled: true, preset: "bass", gains: presetGains("bass", []) });
    expect(JSON.parse(storage.getItem(EQ_STORAGE_KEY)!).enabled).toBe(true);
    expect(loadEq(storage)).toMatchObject({ enabled: true, preset: "bass" });
    storage.setItem(EQ_STORAGE_KEY, "{not json");
    expect(loadEq(storage)).toEqual(defaultEq());
  });
});

/** Just enough of Web Audio to check how the graph is wired. */
class FakeNode {
  outputs: FakeNode[] = [];
  constructor(readonly name: string) {}
  connect(node: FakeNode): FakeNode {
    this.outputs.push(node);
    return node;
  }
  disconnect(): void {
    this.outputs = [];
  }
}
class FakeParam {
  value = 0;
  setTargetAtTime(value: number): void {
    this.value = value;
  }
}
class FakeContext {
  state = "suspended";
  currentTime = 0;
  resume = vi.fn(async () => {
    this.state = "running";
  });
  sources = 0;
  compressors = 0;
  destination: FakeNode & {
    maxChannelCount: number;
    channelCount: number;
    channelInterpretation: string;
  };
  constructor(maxChannels: number) {
    this.destination = Object.assign(new FakeNode("speakers"), {
      maxChannelCount: maxChannels,
      channelCount: 2,
      channelInterpretation: "speakers",
    });
  }
  createMediaElementSource() {
    this.sources++;
    return new FakeNode("source");
  }
  createGain() {
    return Object.assign(new FakeNode("preamp"), { gain: new FakeParam() });
  }
  createBiquadFilter() {
    return Object.assign(new FakeNode("filter"), {
      type: "",
      frequency: new FakeParam(),
      Q: new FakeParam(),
      gain: new FakeParam(),
    });
  }
  splitters: number[] = [];
  mergers: number[] = [];
  createChannelSplitter(n: number) {
    this.splitters.push(n);
    return new FakeNode("splitter");
  }
  createChannelMerger(n: number) {
    this.mergers.push(n);
    return new FakeNode("merger");
  }
  createDynamicsCompressor() {
    this.compressors++;
    return Object.assign(new FakeNode("limiter"), {
      threshold: new FakeParam(),
      knee: new FakeParam(),
      ratio: new FakeParam(),
      attack: new FakeParam(),
      release: new FakeParam(),
    });
  }
}

function chainFrom(node: FakeNode): string[] {
  const names: string[] = [];
  let current: FakeNode | undefined = node;
  while (current) {
    names.push(current.name);
    current = current.outputs[0];
  }
  return names;
}

describe("EqualizerGraph", () => {
  const bass = { enabled: true, preset: "bass" as const, gains: presetGains("bass", []) };

  it("creates nothing until the equalizer is turned on", () => {
    const create = vi.fn(() => new FakeContext(2) as unknown as AudioContext);
    const graph = new EqualizerGraph({} as HTMLMediaElement, create);
    graph.apply(defaultEq());
    expect(create).not.toHaveBeenCalled();
    expect(graph.active).toBe(false);
  });

  it("wires source → pre-gain → 10 filters → limiter → speakers for stereo", () => {
    let ctx!: FakeContext;
    const graph = new EqualizerGraph({} as HTMLMediaElement, () => {
      ctx = new FakeContext(2);
      return ctx as unknown as AudioContext;
    });
    graph.apply(bass);
    expect(graph.active).toBe(true);
    const source = (graph as unknown as { source: FakeNode }).source;
    expect(chainFrom(source)).toEqual([
      "source",
      "preamp",
      ...Array(10).fill("filter"),
      "limiter",
      "speakers",
    ]);
    const preamp = source.outputs[0] as FakeNode & { gain: FakeParam };
    expect(preamp.gain.value).toBeCloseTo(
      dbToGain(autoPreampDb(bass.gains, 48000, LIMITER_ALLOWANCE_DB) - limiterMakeupDb()),
      5,
    );
    expect(ctx.resume).toHaveBeenCalled();
  });

  it("keeps 5.1 output and limits each channel on its own", () => {
    let ctx!: FakeContext;
    const graph = new EqualizerGraph({} as HTMLMediaElement, () => {
      ctx = new FakeContext(6);
      return ctx as unknown as AudioContext;
    });
    graph.apply(bass);
    expect(ctx.destination.channelCount).toBe(6);
    expect(graph.outputChannels).toBe(6);
    // A compressor carries at most 2 channels, so 5.1 is split into six
    // mono limiters and merged back, instead of having no limiter.
    expect(ctx.compressors).toBe(6);
    expect(ctx.splitters).toEqual([6]);
    expect(ctx.mergers).toEqual([6]);
    const source = (graph as unknown as { source: FakeNode }).source;
    const preamp = source.outputs[0] as FakeNode & { gain: FakeParam };
    // Same headroom rule as stereo, so 5.1 isn't quieter than stereo.
    expect(preamp.gain.value).toBeCloseTo(
      dbToGain(autoPreampDb(bass.gains, 48000, LIMITER_ALLOWANCE_DB) - limiterMakeupDb()),
      5,
    );
  });

  it("bypasses when turned off and reconnects once when back on", () => {
    let ctx!: FakeContext;
    const graph = new EqualizerGraph({} as HTMLMediaElement, () => {
      ctx = new FakeContext(2);
      return ctx as unknown as AudioContext;
    });
    graph.apply(bass);
    const source = (graph as unknown as { source: FakeNode }).source;
    graph.apply({ ...bass, enabled: false });
    expect(source.outputs.map((node) => node.name)).toEqual(["speakers"]);
    graph.apply(bass);
    graph.apply(bass);
    expect(source.outputs.map((node) => node.name)).toEqual(["preamp"]);
    expect(ctx.sources).toBe(1);
  });

  it("leaves the audio alone if Web Audio can't start", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const graph = new EqualizerGraph({} as HTMLMediaElement, () => {
      throw new Error("no audio device");
    });
    expect(() => graph.apply(bass)).not.toThrow();
    expect(() => graph.apply(bass)).not.toThrow();
    expect(graph.active).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
