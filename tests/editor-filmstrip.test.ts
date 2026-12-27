// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorController } from "../src/editor/controller";
import { createEditorState } from "../src/editor/model";
import { EditorView } from "../src/editor/view";
import type { PlayerController } from "../src/player/controller";
import type { PlayerState } from "../src/player/state";
import { initialState } from "../src/player/state";

const editorFilmstrip = vi.hoisted(() => vi.fn());

vi.mock("../src/platform/tauri", async (importOriginal) => {
  const platform = await importOriginal<typeof import("../src/platform/tauri")>();
  return { ...platform, editorFilmstrip };
});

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

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function makeController(overrides: Partial<PlayerState> = {}) {
  document.body.replaceChildren();
  const root = document.createElement("div");
  document.body.append(root);
  const fake = {
    state: {
      ...initialState(),
      phase: "ready",
      duration: 100,
      currentTime: 22,
      ...overrides,
    } as PlayerState,
    calls: [] as string[],
  };
  const api = {
    getState: () => fake.state,
    togglePlay: () => {
      fake.calls.push("togglePlay");
      fake.state = { ...fake.state, playing: !fake.state.playing };
    },
    seekTo: (time: number) => {
      fake.calls.push(`seekTo(${time})`);
      fake.state = { ...fake.state, currentTime: time };
    },
  } as unknown as PlayerController;
  const editorView = new EditorView({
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
  root.append(editorView.header, editorView.panel);
  const controller = new EditorController({
    player: api,
    view: editorView,
    isNative: true,
    onState: () => {},
  });
  return { controller, fake, editorView };
}

function loadingEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".edit-strip-loading");
}

function frameImages(): HTMLImageElement[] {
  return [...document.querySelectorAll<HTMLImageElement>(".edit-frames img")];
}

beforeEach(() => {
  editorFilmstrip.mockReset();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("editor filmstrip loading", () => {
  it("shows the loading state on first entry until frames arrive", async () => {
    const pending = deferred<string[]>();
    editorFilmstrip.mockReturnValue(pending.promise);
    const { controller, fake } = makeController();

    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);

    expect(editorFilmstrip).toHaveBeenCalledTimes(1);
    expect(editorFilmstrip).toHaveBeenCalledWith("/v/a.mp4", expect.any(Number));
    expect(loadingEl()?.hidden).toBe(false);
    expect(loadingEl()?.textContent).toBe("Loading preview…");
    expect(document.querySelector(".edit-strip")?.classList.contains("is-loading")).toBe(true);
    expect(document.querySelector(".edit-strip")?.getAttribute("aria-busy")).toBe("true");
    expect(frameImages()).toHaveLength(0);
    expect(controller.isEditing).toBe(true);

    pending.resolve(["aaaa", "bbbb"]);
    await flush();

    expect(loadingEl()?.hidden).toBe(true);
    expect(document.querySelector(".edit-strip")?.classList.contains("is-loading")).toBe(false);
    expect(document.querySelector(".edit-strip")?.getAttribute("aria-busy")).toBe("false");
    expect(frameImages()).toHaveLength(2);
    expect(frameImages()[0].src).toContain("data:image/jpeg;base64,aaaa");
    controller.requestLeave();
  });

  it("shows the cached filmstrip at once when re-entering the same video", async () => {
    editorFilmstrip.mockResolvedValue(["aaaa", "bbbb", "cccc"]);
    const { controller, fake } = makeController();

    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    await flush();
    expect(frameImages()).toHaveLength(3);
    expect(editorFilmstrip).toHaveBeenCalledTimes(1);

    expect(controller.requestLeave()).toBe(true);
    fake.calls.length = 0;

    // The frames must already be painted by the time enter() returns,
    // without another backend request and without a loading flash.
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    expect(frameImages()).toHaveLength(3);
    expect(loadingEl()?.hidden).toBe(true);
    expect(editorFilmstrip).toHaveBeenCalledTimes(1);
    controller.requestLeave();
  });

  it("does not show a stale strip or the loading state for a cached strip of another video", async () => {
    const second = deferred<string[]>();
    editorFilmstrip.mockImplementation((path: string) =>
      path === "/v/b.mp4" ? second.promise : Promise.resolve(["aaaa"]),
    );
    const { controller, fake } = makeController();

    await controller.enter("a", "/v/a.mp4", "a.mp4", fake.state);
    await flush();
    expect(frameImages()).toHaveLength(1);
    controller.requestLeave();

    const otherState = { ...fake.state, duration: 80, currentTime: 5 };
    await controller.enter("b", "/v/b.mp4", "b.mp4", otherState);
    // Video B has no cache yet: A's frame is gone and loading shows instead.
    expect(frameImages()).toHaveLength(0);
    expect(loadingEl()?.hidden).toBe(false);

    second.resolve(["zzzz", "yyyy"]);
    await flush();
    expect(frameImages()).toHaveLength(2);
    expect(loadingEl()?.hidden).toBe(true);
    controller.requestLeave();

    // Returning to A still paints its remembered strip immediately.
    await controller.enter("a", "/v/a.mp4", "a.mp4", fake.state);
    expect(frameImages()).toHaveLength(1);
    expect(frameImages()[0].src).toContain("aaaa");
    expect(editorFilmstrip).toHaveBeenCalledTimes(2);
    controller.requestLeave();
  });

  it("keeps the plain strip and editing usable when loading fails, then retries on re-entry", async () => {
    editorFilmstrip.mockRejectedValueOnce(new Error("no frames"));
    const { controller, fake } = makeController();

    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    await flush();

    expect(controller.isEditing).toBe(true);
    expect(loadingEl()?.hidden).toBe(true);
    expect(document.querySelector(".edit-strip")?.classList.contains("is-loading")).toBe(false);
    expect(frameImages()).toHaveLength(0);

    controller.requestLeave();
    editorFilmstrip.mockResolvedValue(["aaaa"]);
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    await flush();
    expect(frameImages()).toHaveLength(1);
    expect(editorFilmstrip).toHaveBeenCalledTimes(2);
    controller.requestLeave();
  });

  it("keeps the play/pause state on entering and leaving Edit", async () => {
    editorFilmstrip.mockResolvedValue(["aaaa"]);
    const playing = makeController({ playing: true });
    await playing.controller.enter("id", "/v/a.mp4", "a.mp4", playing.fake.state);
    await flush();
    expect(playing.fake.calls).not.toContain("togglePlay");
    expect(playing.fake.state.playing).toBe(true);
    expect(playing.controller.requestLeave()).toBe(true);
    expect(playing.fake.calls).not.toContain("togglePlay");
    expect(playing.fake.state.playing).toBe(true);

    const paused = makeController({ playing: false });
    await paused.controller.enter("id", "/v/a.mp4", "a.mp4", paused.fake.state);
    await flush();
    expect(paused.fake.calls).not.toContain("togglePlay");
    expect(paused.fake.state.playing).toBe(false);
    expect(paused.controller.requestLeave()).toBe(true);
    expect(paused.fake.calls).not.toContain("togglePlay");
    expect(paused.fake.state.playing).toBe(false);
  });

  it("shares one running request when Edit is re-entered while frames load", async () => {
    const pending = deferred<string[]>();
    editorFilmstrip.mockReturnValue(pending.promise);
    const { controller, fake } = makeController();

    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    controller.requestLeave();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    expect(editorFilmstrip).toHaveBeenCalledTimes(1);
    expect(loadingEl()?.hidden).toBe(false);

    pending.resolve(["aaaa"]);
    await flush();
    expect(frameImages()).toHaveLength(1);
    controller.requestLeave();
  });
});

describe("editor strip loading view", () => {
  it("only shows loading while no frames are shown", () => {
    document.body.replaceChildren();
    const view = new EditorView({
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
    document.body.append(view.header, view.panel);
    view.render(createEditorState(100), false, 100);

    view.setFrames([]);
    view.setFilmstripLoading(true);
    expect(loadingEl()?.hidden).toBe(false);

    view.setFrames(["aaaa"]);
    expect(loadingEl()?.hidden).toBe(true);

    // A refresh behind frames already on screen must not hide them behind
    // the loading state, and clearing the flag leaves the plain strip.
    view.setFilmstripLoading(true);
    expect(loadingEl()?.hidden).toBe(true);
    view.setFilmstripLoading(false);
    expect(loadingEl()?.hidden).toBe(true);
  });
});
