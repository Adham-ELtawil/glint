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
import { initialState } from "../src/player/state";
import { PlayerView, type ViewActions } from "../src/ui/view";

const editorFilmstrip = vi.hoisted(() => vi.fn());
const editorPreviewFrames = vi.hoisted(() => vi.fn());

vi.mock("../src/platform/tauri", async (importOriginal) => {
  const platform = await importOriginal<typeof import("../src/platform/tauri")>();
  return { ...platform, editorFilmstrip, editorPreviewFrames };
});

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

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(rounds = 4): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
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

const FRAMES = Array.from({ length: 10 }, (_, index) => `frame${index}`);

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
  editorFilmstrip.mockReset();
  editorPreviewFrames.mockReset();
  editorFilmstrip.mockResolvedValue([]);
  editorPreviewFrames.mockResolvedValue({ frames: FRAMES, interval: 10 });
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
  const store = createResumeStore(memoryStorage());
  const sink: PlayerSink = {
    onState: () => {},
    onFlash: () => {},
    onTitle: () => {},
    onFullscreen: () => {},
    onTheater: () => {},
    onProgress: () => {},
  };
  const player = new PlayerController(backend, store, sink);
  await player.open(media());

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
  const slot = document.createElement("div");
  slot.className = "video-slot";
  const video = document.createElement("video");
  slot.append(video, view.previewOverlay);
  root.append(slot);

  const controller = new EditorController({
    player,
    view,
    isNative: true,
    onState: () => {},
  });
  await controller.enter("/v/a.mp4", "/v/a.mp4", "a.mp4", player.getState());
  await flush();
  backend.seeks = [];
  return { backend, controller, player, view, video };
}

describe("editor preview frames", () => {
  it("loads previews only after the filmstrip settles and remembers them on re-entry", async () => {
    const strip = deferred<string[]>();
    editorFilmstrip.mockReset();
    editorFilmstrip.mockReturnValue(strip.promise);
    const { controller, player } = await makeEditor();

    // makeEditor already flushed, but the strip is still pending, so the
    // preview request must not have started yet.
    expect(editorPreviewFrames).not.toHaveBeenCalled();

    strip.resolve([]);
    await flush();
    expect(editorPreviewFrames).toHaveBeenCalledTimes(1);
    expect(editorPreviewFrames).toHaveBeenCalledWith("/v/a.mp4");

    expect(controller.requestLeave()).toBe(true);
    await controller.enter("/v/a.mp4", "/v/a.mp4", "a.mp4", player.getState());
    await flush();
    expect(editorPreviewFrames).toHaveBeenCalledTimes(1);
    controller.requestLeave();
  });

  it("shows the nearest preview frame during a scrub without preview seeks", async () => {
    const { backend, controller, view, video } = await makeEditor();

    controller.seek(24, false);
    expect(view.previewOverlay.hidden).toBe(false);
    expect(view.previewOverlay.getAttribute("src")).toBe("data:image/jpeg;base64,frame2");
    controller.seek(26, false);
    expect(view.previewOverlay.getAttribute("src")).toBe("data:image/jpeg;base64,frame3");
    // Same nearest frame again: the picture does not change.
    controller.seek(25.1, false);
    expect(view.previewOverlay.getAttribute("src")).toBe("data:image/jpeg;base64,frame3");
    expect(document.querySelector<HTMLElement>(".edit-playhead")?.style.left).toBe("25.1%");

    pumpFrames(3);
    expect(backend.seeks).toEqual([]);

    controller.seek(26, true);
    expect(backend.seeks).toEqual([26]);
    // The overlay stays up until the real seek lands, so no old frame flashes.
    expect(view.previewOverlay.hidden).toBe(false);

    video.dispatchEvent(new Event("seeked"));
    expect(view.previewOverlay.hidden).toBe(true);
    controller.requestLeave();
  });

  it("shows preview frames during a handle drag and seeks once on release", async () => {
    const { backend, controller, view, video } = await makeEditor();

    controller.handle("start", 34, false);
    controller.handle("start", 44, false);
    pumpFrames(2);
    expect(backend.seeks).toEqual([]);
    expect(view.previewOverlay.hidden).toBe(false);
    expect(view.previewOverlay.getAttribute("src")).toBe("data:image/jpeg;base64,frame4");

    controller.handle("start", 44, true);
    expect(backend.seeks).toEqual([44]);
    expect(view.previewOverlay.hidden).toBe(false);
    video.dispatchEvent(new Event("seeked"));
    expect(view.previewOverlay.hidden).toBe(true);
    controller.requestLeave();
  });

  it("hides the overlay on the safety timeout when no seeked arrives", async () => {
    const { controller, view } = await makeEditor();

    controller.seek(40, false);
    expect(view.previewOverlay.hidden).toBe(false);
    controller.seek(40, true);
    expect(view.previewOverlay.hidden).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(view.previewOverlay.hidden).toBe(true);
    controller.requestLeave();
  });

  it("hides on the next frame when the release target is already the current time", async () => {
    const { backend, controller, player, view } = await makeEditor();
    player.seekTo(30, false);
    backend.seeks = [];

    controller.seek(30, false);
    expect(view.previewOverlay.hidden).toBe(false);
    controller.seek(30, true);
    expect(backend.seeks).toEqual([30]);
    expect(view.previewOverlay.hidden).toBe(false);

    pumpFrames(1);
    expect(view.previewOverlay.hidden).toBe(true);
    controller.requestLeave();
  });

  it("keeps the coalesced seek preview when preview frames fail to load", async () => {
    editorPreviewFrames.mockReset();
    editorPreviewFrames.mockRejectedValue(new Error("no frames"));
    const { backend, controller, view } = await makeEditor();

    controller.seek(20, false);
    controller.seek(40, false);
    expect(view.previewOverlay.hidden).toBe(true);
    pumpFrames(1);
    expect(backend.seeks).toEqual([40]);

    controller.seek(40, true);
    expect(backend.seeks).toEqual([40, 40]);
    controller.requestLeave();
  });

  it("hides the overlay when leaving Edit mid-drag", async () => {
    const { controller, view } = await makeEditor();

    controller.seek(40, false);
    expect(view.previewOverlay.hidden).toBe(false);

    expect(controller.requestLeave()).toBe(true);
    expect(view.previewOverlay.hidden).toBe(true);
  });
});

describe("editor preview overlay placement", () => {
  it("lives inside the video slot and is hidden when Edit mode is off", () => {
    document.body.replaceChildren();
    const root = document.createElement("div");
    document.body.append(root);
    const actions = new Proxy({} as ViewActions, { get: () => () => {} });
    const view = new PlayerView(root, actions, false);
    const editor = new EditorView({
      onBack: () => {},
      onTool: () => {},
      onUndo: () => {},
      onRedo: () => {},
      onSeek: () => {},
      onHandle: () => {},
      onTransport: () => {},
      onExport: () => {},
      onCancelExport: () => {},
    });
    view.attachEditor(editor);
    view.render({ ...initialState(), phase: "ready", duration: 100, currentTime: 0 });

    const slot = root.querySelector<HTMLElement>(".video-slot")!;
    expect(slot.contains(editor.previewOverlay)).toBe(true);
    expect(editor.previewOverlay.classList.contains("edit-preview-overlay")).toBe(true);
    expect(editor.previewOverlay.hidden).toBe(true);

    view.setEditMode(true);
    editor.showDragPreview("data:image/jpeg;base64,frame0");
    expect(editor.previewOverlay.hidden).toBe(false);
    view.setEditMode(false);
    expect(editor.previewOverlay.hidden).toBe(true);
  });
});
