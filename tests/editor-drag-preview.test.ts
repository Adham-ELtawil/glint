// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorController } from "../src/editor/controller";
import { EditorView } from "../src/editor/view";
import type { OpenedMedia } from "../src/model/media";
import {
  emptySnapshot,
  type PlaybackBackend,
  type PlaybackSnapshot,
  type SubtitleCueTrack,
} from "../src/player/backend";
import { PlayerController, type PlayerSink } from "../src/player/controller";
import { createResumeStore, memoryStorage } from "../src/player/resume-store";

class FakeBackend implements PlaybackBackend {
  readonly kind = "html5" as const;
  seekingFlag = false;
  seeks: number[] = [];
  private snapshot: PlaybackSnapshot = emptySnapshot();
  private listeners = new Set<() => void>();

  attach(): void {}
  async load(): Promise<void> {
    this.snapshot = { ...emptySnapshot(), status: "paused", duration: 100, currentTime: 0 };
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
    const next = Math.min(100, Math.max(0, time));
    this.seeks.push(next);
    this.snapshot = { ...this.snapshot, currentTime: next, status: "paused" };
    this.emit();
  }
  setVolume(volume: number): void {
    this.snapshot = { ...this.snapshot, volume };
  }
  setMuted(muted: boolean): void {
    this.snapshot = { ...this.snapshot, muted };
  }
  setRate(rate: number): void {
    this.snapshot = { ...this.snapshot, rate };
  }
  setSubtitles(_track: SubtitleCueTrack | null): void {}
  getSnapshot(): PlaybackSnapshot {
    return { ...this.snapshot, seeking: this.seekingFlag };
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

function countingStorage() {
  const inner = memoryStorage();
  let writes = 0;
  const storage = {
    get length() {
      return inner.length;
    },
    clear: () => inner.clear(),
    getItem: (key: string) => inner.getItem(key),
    key: (index: number) => inner.key(index),
    removeItem: (key: string) => inner.removeItem(key),
    setItem: (key: string, value: string) => {
      writes += 1;
      inner.setItem(key, value);
    },
  } as unknown as Storage;
  return {
    storage,
    writes: () => writes,
    reset: () => {
      writes = 0;
    },
  };
}

let rafQueue = new Map<number, FrameRequestCallback>();
let nextRaf = 1;

function pumpFrames(count = 1): void {
  for (let frame = 0; frame < count; frame += 1) {
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const callback of callbacks) callback(0);
  }
}

beforeEach(() => {
  rafQueue = new Map();
  nextRaf = 1;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextRaf;
    nextRaf += 1;
    rafQueue.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    rafQueue.delete(id);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function media(): OpenedMedia {
  return {
    source: {
      id: "/v/a.mp4",
      path: "/v/a.mp4",
      url: "http://127.0.0.1/media/a",
      filename: "a.mp4",
      extension: "mp4",
    },
    playlist: [
      { id: "/v/a.mp4", path: "/v/a.mp4", url: "http://127.0.0.1/media/a", filename: "a.mp4" },
    ],
    subtitles: [],
    chaptersText: null,
    chaptersFormat: null,
  };
}

async function makeEditor() {
  document.body.replaceChildren();
  const root = document.createElement("div");
  document.body.append(root);
  const backend = new FakeBackend();
  const counted = countingStorage();
  const store = createResumeStore(counted.storage);
  let progressSaves = 0;
  let sinkStates = 0;
  const sink: PlayerSink = {
    onState: () => {
      sinkStates += 1;
    },
    onFlash: () => {},
    onTitle: () => {},
    onFullscreen: () => {},
    onTheater: () => {},
    onProgress: () => {
      progressSaves += 1;
    },
  };
  const player = new PlayerController(backend, store, sink);
  await player.open(media());

  let hostStates = 0;
  const view = new EditorView({
    onBack: () => {},
    onTool: () => {},
    onUndo: () => {},
    onRedo: () => {},
    onSeek: (time, done) => controller.seek(time, done),
    onHandle: (which, time, done) => controller.handle(which, time, done),
    onCancelHandle: (which) => controller.cancelHandleDrag(which),
    onTransport: () => {},
    onExport: () => {},
    onCancelExport: () => {},
  });
  root.append(view.header, view.panel);
  const controller = new EditorController({
    player,
    view,
    isNative: true,
    onState: () => {
      hostStates += 1;
    },
  });
  await controller.enter("/v/a.mp4", "/v/a.mp4", "a.mp4", player.getState());
  const reset = () => {
    backend.seeks = [];
    counted.reset();
    progressSaves = 0;
    sinkStates = 0;
    hostStates = 0;
  };
  reset();
  return {
    backend,
    controller,
    counted,
    player,
    reset,
    progressSaves: () => progressSaves,
    sinkStates: () => sinkStates,
    hostStates: () => hostStates,
  };
}

describe("editor drag preview (problem 7)", () => {
  it("paints every handle move but seeks and saves at most once per frame / on release", async () => {
    const { backend, controller, counted, progressSaves, hostStates } = await makeEditor();

    for (let index = 1; index <= 60; index += 1) controller.handle("start", index, false);

    // Cheap DOM updates are immediate, with no video seek, save or full render yet.
    expect(document.querySelector(".edit-handle-left")?.getAttribute("aria-valuenow")).toBe("60");
    expect(document.querySelector<HTMLElement>(".edit-playhead")?.style.left).toBe("60%");
    expect(backend.seeks).toEqual([]);
    expect(counted.writes()).toBe(0);
    expect(progressSaves()).toBe(0);
    expect(hostStates()).toBe(0);

    pumpFrames(1);
    expect(backend.seeks).toEqual([60]);
    expect(counted.writes()).toBe(0);
    expect(progressSaves()).toBe(0);

    for (let index = 61; index <= 70; index += 1) controller.handle("start", index, false);
    pumpFrames(1);
    expect(backend.seeks).toEqual([60, 70]);

    controller.handle("start", 70, true);
    // One final exact seek on release, and that is the only resume save.
    expect(backend.seeks).toEqual([60, 70, 70]);
    expect(backend.getSnapshot().currentTime).toBe(70);
    expect(counted.writes()).toBe(1);
    expect(progressSaves()).toBe(1);
  });

  it("does not start a preview seek while the previous seek is still landing", async () => {
    const { backend, controller, counted } = await makeEditor();
    backend.seekingFlag = true;

    for (let index = 1; index <= 60; index += 1) controller.handle("start", index, false);
    pumpFrames(3);
    expect(backend.seeks).toEqual([]);
    expect(document.querySelector<HTMLElement>(".edit-playhead")?.style.left).toBe("60%");

    backend.seekingFlag = false;
    pumpFrames(1);
    // Only the latest requested time is sought, not the 59 in between.
    expect(backend.seeks).toEqual([60]);
    expect(counted.writes()).toBe(0);

    controller.handle("start", 60, true);
    expect(counted.writes()).toBe(1);
  });

  it("scrubbing the strip follows the mouse and saves once on release", async () => {
    const { backend, controller, counted, progressSaves } = await makeEditor();

    for (let index = 1; index <= 60; index += 1) controller.seek(index, false);
    expect(document.querySelector<HTMLElement>(".edit-playhead")?.style.left).toBe("60%");
    expect(backend.seeks).toEqual([]);
    expect(counted.writes()).toBe(0);

    pumpFrames(1);
    expect(backend.seeks).toEqual([60]);

    controller.seek(75, true);
    expect(backend.seeks).toEqual([60, 75]);
    expect(backend.getSnapshot().currentTime).toBe(75);
    expect(counted.writes()).toBe(1);
    expect(progressSaves()).toBe(1);
  });

  it("a handle drag through the DOM paints immediately and ends with one save", async () => {
    const { backend, counted } = await makeEditor();
    const strip = document.querySelector<HTMLElement>(".edit-strip")!;
    strip.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 10 }) as DOMRect;
    const timeline = document.querySelector<HTMLElement>(".edit-timeline")!;
    const grip = document.querySelector<HTMLElement>(".edit-handle-left")!;

    grip.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true, clientX: 10 }));
    for (let index = 11; index <= 60; index += 1) {
      timeline.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, clientX: index, buttons: 1 }),
      );
    }
    expect(document.querySelector(".edit-handle-left")?.getAttribute("aria-valuenow")).toBe("60");
    expect(document.querySelector<HTMLElement>(".edit-playhead")?.style.left).toBe("60%");
    expect(backend.seeks).toEqual([]);
    expect(counted.writes()).toBe(0);

    timeline.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 60 }));
    expect(backend.seeks).toEqual([60]);
    expect(counted.writes()).toBe(1);
  });

  it("pauses once when a strip scrub starts while playing and resumes on release", async () => {
    const { backend, controller, counted, player, reset } = await makeEditor();
    // Opening a file autoplays it, so the scrub starts while playing.
    expect(player.getState().playing).toBe(true);
    reset();
    const pauseSpy = vi.spyOn(backend, "pause");
    const playSpy = vi.spyOn(backend, "play");

    controller.seek(90, false);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.getState().playing).toBe(false);

    controller.seek(50, false);
    controller.seek(5, false);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.getState().playing).toBe(false);
    expect(backend.seeks).toEqual([]);

    controller.seek(5, true);
    expect(backend.seeks).toEqual([5]);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(player.getState().playing).toBe(true);
    // The pause and the previews saved nothing; the final seek saved once.
    expect(counted.writes()).toBe(1);

    pumpFrames(3);
    expect(backend.seeks).toEqual([5]);
  });

  it("leaves the video paused after a strip scrub that started paused", async () => {
    const { backend, controller, player } = await makeEditor();
    backend.pause();
    expect(player.getState().playing).toBe(false);
    const pauseSpy = vi.spyOn(backend, "pause");
    const playSpy = vi.spyOn(backend, "play");

    controller.seek(90, false);
    controller.seek(5, false);
    controller.seek(5, true);

    expect(pauseSpy).not.toHaveBeenCalled();
    expect(playSpy).not.toHaveBeenCalled();
    expect(player.getState().playing).toBe(false);
    expect(backend.seeks).toEqual([5]);
  });

  it("restores the previous play state when a handle drag is cancelled", async () => {
    const { backend, controller, player, reset } = await makeEditor();
    expect(player.getState().playing).toBe(true);
    reset();
    const pauseSpy = vi.spyOn(backend, "pause");
    const playSpy = vi.spyOn(backend, "play");

    controller.handle("start", 10, false);
    controller.handle("start", 20, false);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.getState().playing).toBe(false);

    controller.cancelHandleDrag("start");
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:00 → 1:40");
    expect(backend.seeks).toEqual([0]);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(player.getState().playing).toBe(true);

    pumpFrames(3);
    expect(backend.seeks).toEqual([0]);
  });

  it("leaves a cancelled handle drag paused when it started paused", async () => {
    const { backend, controller, player } = await makeEditor();
    backend.pause();
    const playSpy = vi.spyOn(backend, "play");

    controller.handle("start", 10, false);
    controller.cancelHandleDrag("start");

    expect(playSpy).not.toHaveBeenCalled();
    expect(player.getState().playing).toBe(false);
    expect(backend.seeks).toEqual([0]);
  });

  it("restores playback when leaving Edit in the middle of a scrub", async () => {
    const { backend, controller, player, reset } = await makeEditor();
    expect(player.getState().playing).toBe(true);
    reset();
    const playSpy = vi.spyOn(backend, "play");

    controller.seek(40, false);
    expect(player.getState().playing).toBe(false);
    expect(controller.requestLeave()).toBe(true);
    expect(controller.isEditing).toBe(false);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(player.getState().playing).toBe(true);
  });

  it("restores playback when the video changes in the middle of a scrub", async () => {
    const { backend, controller, player, reset } = await makeEditor();
    expect(player.getState().playing).toBe(true);
    reset();
    const playSpy = vi.spyOn(backend, "play");

    controller.seek(40, false);
    expect(player.getState().playing).toBe(false);
    controller.noteVideoChanged();
    expect(controller.isEditing).toBe(false);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(player.getState().playing).toBe(true);
  });

  it("lets the latest preview through after the safety limit if seeking never finishes", async () => {
    const { backend, controller } = await makeEditor();
    backend.seekingFlag = true;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      controller.seek(10, false);
      controller.seek(60, false);
      pumpFrames(3);
      expect(backend.seeks).toEqual([]);

      nowSpy.mockReturnValue(1_000 + 401);
      pumpFrames(1);
      // One seek, to the latest time, even though seeking never landed.
      expect(backend.seeks).toEqual([60]);
    } finally {
      nowSpy.mockRestore();
      backend.seekingFlag = false;
    }
    controller.seek(60, true);
  });

  it("skips a preview within a frame of the current or seeking-to time", async () => {
    const { backend, controller, player, reset } = await makeEditor();
    player.seekTo(60, false);
    reset();

    controller.seek(60.02, false);
    pumpFrames(1);
    expect(backend.seeks).toEqual([]);

    // Still seeking to 60: a move to essentially the same place is dropped,
    // not left waiting behind the in-flight seek.
    backend.seekingFlag = true;
    controller.seek(60.03, false);
    pumpFrames(2);
    expect(backend.seeks).toEqual([]);
    backend.seekingFlag = false;

    // A real move further than a frame is not skipped.
    controller.seek(60.1, false);
    pumpFrames(1);
    expect(backend.seeks).toEqual([60.1]);
    controller.seek(60.1, true);
  });

  it("release cancels queued previews and performs exactly one final seek", async () => {
    const { backend, controller, counted } = await makeEditor();

    controller.seek(20, false);
    controller.seek(30, false);
    controller.seek(35, true);

    expect(backend.seeks).toEqual([35]);
    expect(counted.writes()).toBe(1);
    pumpFrames(5);
    expect(backend.seeks).toEqual([35]);
    expect(counted.writes()).toBe(1);
  });

  it("resuming after a scrub released in a removed range jumps into an exported range", async () => {
    const { backend, controller, player, reset } = await makeEditor();
    controller.handle("start", 10, true);
    controller.handle("end", 50, true);
    controller.setTool("trim");
    expect(player.getState().playing).toBe(true);
    reset();

    controller.seek(90, false);
    expect(player.getState().playing).toBe(false);
    controller.seek(90, true);

    // The final seek to the release point happens, then the exported-range
    // rule moves playback to the first exported range before resuming.
    expect(backend.seeks).toEqual([90, 10]);
    expect(backend.getSnapshot().currentTime).toBe(10);
    expect(player.getState().playing).toBe(true);
  });

  it("a strip scrub through the DOM ends with one final seek", async () => {
    const { backend, counted } = await makeEditor();
    const strip = document.querySelector<HTMLElement>(".edit-strip")!;
    strip.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 10 }) as DOMRect;
    strip.setPointerCapture = () => {};

    strip.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true, clientX: 10 }));
    for (let index = 11; index <= 60; index += 1) {
      strip.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, clientX: index, buttons: 1 }),
      );
    }
    expect(document.querySelector<HTMLElement>(".edit-playhead")?.style.left).toBe("60%");
    expect(backend.seeks).toEqual([]);

    strip.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 60 }));
    expect(backend.seeks).toEqual([60]);
    expect(counted.writes()).toBe(1);
  });
});

describe("player preview seeks", () => {
  it("preview seeks move the picture without saving, normal seeks save as before", async () => {
    const backend = new FakeBackend();
    const counted = countingStorage();
    const store = createResumeStore(counted.storage);
    const player = new PlayerController(backend, store, {
      onState: () => {},
      onFlash: () => {},
      onTitle: () => {},
      onFullscreen: () => {},
      onTheater: () => {},
      onProgress: () => {},
    });
    await player.open(media());
    counted.reset();
    backend.seeks = [];

    player.previewSeek(30);
    expect(backend.getSnapshot().currentTime).toBe(30);
    expect(counted.writes()).toBe(0);

    player.seekTo(40, false, { preview: true });
    expect(backend.getSnapshot().currentTime).toBe(40);
    expect(counted.writes()).toBe(0);

    player.seekTo(50, false);
    expect(counted.writes()).toBe(1);

    expect(player.isSeeking()).toBe(false);
    backend.seekingFlag = true;
    expect(player.isSeeking()).toBe(true);
  });

  it("pausePlayback pauses once without saving, and resumePlayback plays again", async () => {
    const backend = new FakeBackend();
    const counted = countingStorage();
    const store = createResumeStore(counted.storage);
    const player = new PlayerController(backend, store, {
      onState: () => {},
      onFlash: () => {},
      onTitle: () => {},
      onFullscreen: () => {},
      onTheater: () => {},
      onProgress: () => {},
    });
    await player.open(media());
    expect(player.getState().playing).toBe(true);
    counted.reset();
    const pauseSpy = vi.spyOn(backend, "pause");

    player.pausePlayback();
    player.pausePlayback();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.getState().playing).toBe(false);
    expect(counted.writes()).toBe(0);

    player.resumePlayback();
    expect(player.getState().playing).toBe(true);
    expect(counted.writes()).toBe(0);
  });
});
