import { describe, expect, it, vi } from "vitest";
import {
  autoPreampDb,
  clampGain,
  dbToGain,
  defaultEq,
  EQ_BANDS,
  EQ_PRESETS,
  eqLabel,
  EqualizerGraph,
  filterType,
  normalizeEq,
  presetFor,
  presetGains,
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

  it("clamps gains to ±12 dB on a half-dB grid", () => {
    expect(clampGain(20)).toBe(12);
    expect(clampGain(-40)).toBe(-12);
    expect(clampGain(3.3)).toBe(3.5);
    expect(clampGain(Number.NaN)).toBe(0);
    expect(Object.is(clampGain(-0.1), 0)).toBe(true);
  });

  it("recognises presets from their gains", () => {
    expect(presetFor([6, 5, 4, 2, 0, 0, 0, 0, 0, 0])).toBe("bass");
    expect(presetFor([6, 5, 4, 2, 0, 0, 0, 0, 0, 1])).toBe("custom");
    expect(presetGains("treble", [])).toEqual([0, 0, 0, 0, 0, 1, 2, 4, 5, 6]);
    expect(presetGains("custom", [1, 50])).toEqual([1, 12, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("normalizes stored settings", () => {
    expect(normalizeEq(null)).toEqual(defaultEq());
    expect(normalizeEq("junk")).toEqual(defaultEq());
    const loaded = normalizeEq({ enabled: true, preset: "bass", gains: [1, "x", 99] });
    expect(loaded.gains).toEqual([1, 0, 12, 0, 0, 0, 0, 0, 0, 0]);
    expect(loaded.preset).toBe("custom");
    expect(
      normalizeEq({ enabled: true, preset: "custom", gains: [4, 3, 1, 0, 0, 1, 2, 2, 1, 0] }),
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
    // A shelf reaches its full gain well past its corner and half at it.
    const low = [6, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    expect(responseDb(low, 32)).toBeCloseTo(3, 1);
    expect(responseDb(low, 5)).toBeCloseTo(6, 1);
    expect(
      responseDb(
        EQ_BANDS.map(() => 0),
        440,
      ),
    ).toBe(0);
  });

  it("leaves headroom for neighbouring boosts that add up", () => {
    const bass = presetGains("bass", []);
    const peak = Math.max(...[20, 30, 40, 50, 60, 80, 100].map((f) => responseDb(bass, f)));
    expect(peak).toBeGreaterThan(6);
    expect(autoPreampDb(bass)).toBeCloseTo(-peak, 0);
    expect(autoPreampDb(bass)).toBeLessThanOrEqual(-peak);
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
    expect(preamp.gain.value).toBeCloseTo(dbToGain(autoPreampDb(bass.gains)), 5);
    expect(preamp.gain.value).toBeLessThan(dbToGain(-6));
    expect(ctx.resume).toHaveBeenCalled();
  });

  it("keeps 5.1 output and skips the 2-channel limiter", () => {
    let ctx!: FakeContext;
    const graph = new EqualizerGraph({} as HTMLMediaElement, () => {
      ctx = new FakeContext(6);
      return ctx as unknown as AudioContext;
    });
    graph.apply(bass);
    expect(ctx.destination.channelCount).toBe(6);
    expect(ctx.compressors).toBe(0);
    expect(graph.outputChannels).toBe(6);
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
