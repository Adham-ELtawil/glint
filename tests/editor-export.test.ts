// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorController } from "../src/editor/controller";
import { createEditorState } from "../src/editor/model";
import { EditorView } from "../src/editor/view";
import type { PlayerController } from "../src/player/controller";
import type { PlayerState } from "../src/player/state";
import { initialState } from "../src/player/state";

const editorExport = vi.hoisted(() => vi.fn());

vi.mock("../src/platform/tauri", async (importOriginal) => {
  const platform = await importOriginal<typeof import("../src/platform/tauri")>();
  return { ...platform, editorExport };
});

function makeView() {
  document.body.replaceChildren();
  const root = document.createElement("div");
  document.body.append(root);
  const calls: string[] = [];
  const view = new EditorView({
    onBack: () => {},
    onTool: (tool) => void calls.push(`tool(${tool})`),
    onUndo: () => void calls.push("undo"),
    onRedo: () => void calls.push("redo"),
    onSeek: () => {},
    onHandle: () => {},
    onTransport: () => {},
    onExport: (mode) => void calls.push(`export(${mode})`),
    onCancelExport: () => void calls.push("cancel"),
    onPlaySaved: (path) => void calls.push(`play(${path})`),
  });
  root.append(view.header, view.panel);
  view.render(createEditorState(100), false, 100);
  view.setUndoRedo(true, true);
  return { view, calls };
}

beforeEach(() => {
  editorExport.mockReset();
  editorExport.mockResolvedValue("job1");
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("export clip button", () => {
  it("starts a precise export directly and does not offer Fast cut", () => {
    const { calls } = makeView();
    expect(document.querySelector(".edit-popover")).toBeNull();
    expect(document.querySelector(".edit-choice")).toBeNull();
    expect(document.body.textContent).not.toContain("Fast cut");

    document.querySelector<HTMLButtonElement>(".edit-export")!.click();

    expect(calls).toEqual(["export(precise)"]);
    expect(document.querySelector(".edit-popover")).toBeNull();
    expect(document.body.textContent).not.toContain("Fast cut");
  });
});

describe("export progress pill", () => {
  it("is in the DOM, hidden until an export runs, and shows the percent", () => {
    const { view, calls } = makeView();
    const pill = document.querySelector<HTMLElement>(".edit-progress");
    expect(pill).not.toBeNull();
    expect(view.panel.contains(pill)).toBe(true);
    expect(pill!.hidden).toBe(true);

    view.setProgress(true, 42);
    expect(pill!.hidden).toBe(false);
    expect(pill!.textContent).toContain("Exporting clip… 42%");
    expect(pill!.textContent).not.toContain("Fast cut");
    const cancel = pill!.querySelector<HTMLButtonElement>(".edit-cancel");
    expect(cancel).not.toBeNull();
    expect(cancel!.disabled).toBe(false);
    cancel!.click();
    expect(calls).toContain("cancel");

    view.setProgress(true, 100);
    expect(pill!.textContent).toContain("Finishing…");
    expect(pill!.textContent).not.toContain("Fast cut");
  });

  it("disables edit tools, handles, Undo, Redo and Export while exporting", () => {
    const { view } = makeView();
    view.setProgress(true, 10);
    for (const tool of document.querySelectorAll<HTMLButtonElement>("[data-tool]")) {
      expect(tool.disabled).toBe(true);
    }
    expect(document.querySelector<HTMLButtonElement>(".edit-export")!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>(".edit-pill.edit-ghost")!.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>(".edit-redo")!.disabled).toBe(true);
    for (const handle of document.querySelectorAll<HTMLElement>(".edit-handle")) {
      expect(handle.getAttribute("aria-disabled")).toBe("true");
      expect(handle.tabIndex).toBe(-1);
    }

    view.setProgress(false, 0);
    for (const tool of document.querySelectorAll<HTMLButtonElement>("[data-tool]")) {
      expect(tool.disabled).toBe(false);
    }
    expect(document.querySelector<HTMLButtonElement>(".edit-export")!.disabled).toBe(false);
    expect(document.querySelector<HTMLButtonElement>(".edit-pill.edit-ghost")!.disabled).toBe(
      false,
    );
    for (const handle of document.querySelectorAll<HTMLElement>(".edit-handle")) {
      expect(handle.getAttribute("aria-disabled")).toBe("false");
      expect(handle.tabIndex).toBe(0);
    }
    expect(document.querySelector<HTMLElement>(".edit-progress")!.hidden).toBe(true);
  });

  it("keeps the saved message until closed and plays the saved clip", () => {
    vi.useFakeTimers();
    const { view, calls } = makeView();
    view.showSaved("Sintel - clip (1).mp4", "/v/Sintel - clip (1).mp4");
    const notice = document.querySelector<HTMLElement>(".edit-notice")!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("Saved Sintel - clip (1).mp4");
    vi.advanceTimersByTime(10_000);
    expect(notice.hidden).toBe(false);

    const play = [...notice.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Play clip",
    )!;
    expect(play).toBeDefined();
    play.click();
    expect(calls).toContain("play(/v/Sintel - clip (1).mp4)");
    expect(notice.hidden).toBe(true);

    view.showSaved("clip.mp4", "/v/clip.mp4");
    expect(notice.textContent).toContain("Saved clip.mp4");
    expect(notice.textContent).not.toContain("Fast cut");
    expect(notice.textContent).not.toContain("Precise cut");
    const close = [...notice.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Close",
    )!;
    close.click();
    expect(notice.hidden).toBe(true);
  });
});

describe("export completion through the controller", () => {
  it("shows the saved name when the backend finishes", async () => {
    document.body.replaceChildren();
    const root = document.createElement("div");
    document.body.append(root);
    const state: PlayerState = {
      ...initialState(),
      phase: "ready",
      duration: 100,
      currentTime: 22,
    };
    const player = {
      getState: () => state,
      togglePlay: () => {},
      seekBy: () => {},
      seekRatio: () => {},
      seekTo: () => {},
    } as unknown as PlayerController;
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
      onPlaySaved: () => {},
    });
    root.append(view.header, view.panel);
    const controller = new EditorController({
      player,
      view,
      isNative: true,
      onState: () => {},
    });
    await controller.enter("id", "/v/a.mp4", "a.mp4", state);
    const internals = controller as unknown as {
      exporting: string | null;
      onProgress(event: {
        jobId: string;
        percent: number;
        state: "running" | "done" | "canceled" | "error";
        outputPath?: string | null;
        message?: string | null;
      }): void;
    };
    internals.exporting = "job1";
    internals.onProgress({
      jobId: "job1",
      percent: 100,
      state: "done",
      outputPath: "/v/a (1).mp4",
      message: "Saved a (1).mp4",
    });
    const notice = document.querySelector<HTMLElement>(".edit-notice")!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("Saved a (1).mp4");
    expect(notice.textContent).not.toContain("Fast cut");
    expect(notice.textContent).not.toContain("Precise cut");
    expect(notice.textContent).toContain("Play clip");
    expect(controller.isExporting).toBe(false);
  });
});

describe("precise export through the controller", () => {
  it("sends every kept range with mode precise when a middle part was deleted", async () => {
    document.body.replaceChildren();
    const root = document.createElement("div");
    document.body.append(root);
    const state: PlayerState = {
      ...initialState(),
      phase: "ready",
      duration: 100,
      currentTime: 22,
    };
    const player = {
      getState: () => state,
      togglePlay: () => {},
      seekBy: () => {},
      seekRatio: () => {},
      seekTo: () => {},
    } as unknown as PlayerController;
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
      onPlaySaved: () => {},
    });
    root.append(view.header, view.panel);
    const controller = new EditorController({
      player,
      view,
      isNative: true,
      onState: () => {},
    });
    await controller.enter("id", "/v/a.mp4", "a.mp4", state);
    controller.handle("start", 22, true);
    controller.handle("end", 26, true);
    controller.setTool("delete");

    await controller.startExport("precise");

    expect(editorExport).toHaveBeenCalledTimes(1);
    expect(editorExport).toHaveBeenCalledWith(
      "/v/a.mp4",
      [
        { start: 0, end: 22 },
        { start: 26, end: 100 },
      ],
      "precise",
      null,
    );
    expect(controller.isExporting).toBe(true);
    const pill = document.querySelector<HTMLElement>(".edit-progress")!;
    expect(pill.hidden).toBe(false);
    expect(pill.textContent).not.toContain("Fast cut");
  });
});
