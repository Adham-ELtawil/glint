// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { EditorController } from "../src/editor/controller";
import { createEditorState } from "../src/editor/model";
import { EditorView } from "../src/editor/view";
import type { PlayerController } from "../src/player/controller";
import type { PlayerState } from "../src/player/state";
import { initialState } from "../src/player/state";

interface FakePlayer {
  state: PlayerState;
  calls: string[];
}

function makeFake(overrides: Partial<PlayerState> = {}): FakePlayer & { api: PlayerController } {
  const fake: FakePlayer = {
    state: { ...initialState(), phase: "ready", duration: 100, currentTime: 22, ...overrides },
    calls: [],
  };
  const api = {
    getState: () => fake.state,
    togglePlay: () => {
      fake.calls.push("togglePlay");
      fake.state = { ...fake.state, playing: !fake.state.playing };
    },
    seekBy: (delta: number) => void fake.calls.push(`seekBy(${delta})`),
    seekRatio: (ratio: number) => void fake.calls.push(`seekRatio(${ratio})`),
    seekTo: (time: number) => {
      fake.calls.push(`seekTo(${time})`);
      fake.state = { ...fake.state, currentTime: time };
    },
  } as unknown as PlayerController;
  return { ...fake, api };
}

function makeController(overrides: Partial<PlayerState> = {}) {
  document.body.replaceChildren();
  const root = document.createElement("div");
  document.body.append(root);
  const fake = makeFake(overrides);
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
  const rendered: PlayerState[] = [];
  const controller = new EditorController({
    player: fake.api,
    view: editorView,
    isNative: true,
    onState: (state) => void rendered.push(state),
  });
  return { controller, fake, editorView, rendered };
}

afterEach(() => document.body.replaceChildren());

describe("edit controller", () => {
  it("enters only with a loaded video and keeps it playing", async () => {
    const { controller, fake } = makeController({ playing: true });
    expect(controller.canEnter(fake.state)).toBe(true);
    expect(await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state)).toBe(true);
    expect(controller.isEditing).toBe(true);
    expect(fake.calls).not.toContain("togglePlay");
    expect(fake.state.playing).toBe(true);
  });

  it("opens and runs tools without marking any tool active", async () => {
    const { controller, fake } = makeController();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    expect(document.querySelectorAll(".edit-tool").length).toBe(3);
    expect(document.querySelectorAll(".edit-tool.is-active").length).toBe(0);
    expect(document.querySelector(".edit-guide")?.textContent).toBe(
      "Move the handles to choose a part. Trim keeps it. Delete part removes it.",
    );
    for (const tool of ["trim", "split", "delete"] as const) {
      controller.setTool(tool);
      expect(document.querySelectorAll(".edit-tool.is-active").length).toBe(0);
    }
  });

  it("refuses to enter on Home or without a duration", () => {
    const { controller } = makeController({ phase: "empty", duration: 0, currentTime: 0 });
    expect(controller.canEnter({ ...initialState(), phase: "empty", duration: 0 })).toBe(false);
    expect(controller.isEditing).toBe(false);
  });

  it("trims through the tool and remembers the edit per video", async () => {
    const { controller, fake, editorView } = makeController();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    editorView.render(createEditorState(100), false, 100);
    controller.handle("start", 8, true);
    controller.handle("end", 41, true);
    controller.setTool("trim");
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:08 → 0:41");
    controller.requestLeave();
    expect(controller.isEditing).toBe(false);
  });

  it("play starts inside exported ranges", async () => {
    const { controller, fake } = makeController({ playing: false, currentTime: 90 });
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    controller.handle("start", 8, true);
    controller.handle("end", 41, true);
    controller.setTool("trim");
    fake.calls.length = 0;
    controller.togglePlay();
    // 90 is outside the selection: jump to its start, then play.
    expect(fake.calls[0]).toBe("seekTo(8)");
    expect(fake.calls).toContain("togglePlay");
  });

  it("transport jumps to the selection edges", async () => {
    const { controller, fake } = makeController();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    controller.handle("start", 8, true);
    controller.handle("end", 41, true);
    controller.transport("start");
    controller.transport("end");
    expect(fake.calls).toContain("seekTo(8)");
    expect(fake.calls).toContain("seekTo(41)");
  });

  it("records a mouse handle drag as one undo step", async () => {
    const { controller, fake } = makeController();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    controller.handle("start", 8, false);
    controller.handle("start", 10, false);
    controller.handle("start", 12, true);
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:12 → 1:40");
    const undo = document.querySelector<HTMLButtonElement>('[aria-label="Undo (Ctrl+Z)"]');
    expect(undo?.disabled).toBe(false);
    controller.undo();
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:00 → 1:40");
    expect(undo?.disabled).toBe(true);
    controller.redo();
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:12 → 1:40");
    expect(undo?.disabled).toBe(false);
  });

  it("adds no history entry when a drag ends where it started", async () => {
    const { controller, fake } = makeController();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    controller.handle("start", 8, false);
    controller.handle("start", 10, false);
    controller.handle("start", 0, true);
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:00 → 1:40");
    const undo = document.querySelector<HTMLButtonElement>('[aria-label="Undo (Ctrl+Z)"]');
    expect(undo?.disabled).toBe(true);
  });

  it("restores the handles when a drag is cancelled and leaves no stale commit", async () => {
    const { controller, fake } = makeController();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    controller.handle("start", 8, false);
    controller.handle("start", 10, false);
    controller.cancelHandleDrag("start");
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:00 → 1:40");
    const undo = document.querySelector<HTMLButtonElement>('[aria-label="Undo (Ctrl+Z)"]');
    expect(undo?.disabled).toBe(true);
    // The next drag is a fresh single entry, not joined to the cancelled one.
    controller.handle("start", 12, false);
    controller.handle("start", 15, true);
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:15 → 1:40");
    controller.undo();
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:00 → 1:40");
    expect(undo?.disabled).toBe(true);
  });

  it("routes pointercancel from a handle drag to cancellation", () => {
    document.body.replaceChildren();
    const root = document.createElement("div");
    document.body.append(root);
    const cancelled: string[] = [];
    const committed: boolean[] = [];
    const view = new EditorView({
      onBack: () => {},
      onTool: () => {},
      onUndo: () => {},
      onRedo: () => {},
      onSeek: () => {},
      onHandle: (_which, _time, done) => void committed.push(done),
      onCancelHandle: (which) => void cancelled.push(which),
      onTransport: () => {},
      onExport: () => {},
      onCancelExport: () => {},
    });
    root.append(view.header, view.panel);
    view.render(createEditorState(100), false, 100);
    const grip = document.querySelector<HTMLElement>(".edit-handle-left");
    grip?.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
    document
      .querySelector(".edit-timeline")
      ?.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true }));
    expect(cancelled).toEqual(["start"]);
    expect(committed).not.toContain(true);
  });

  it("undoes a trim", async () => {
    const { controller, fake } = makeController();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    controller.handle("start", 8, true);
    controller.handle("end", 41, true);
    controller.setTool("trim");
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:08 → 0:41");
    // Undoing the trim keeps the narrowed selection, so the effective readout
    // stays; unwinding the handle drags restores the full span.
    controller.undo();
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:08 → 0:41");
    controller.undo();
    controller.undo();
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:00 → 1:40");
    controller.redo();
    controller.redo();
    controller.redo();
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("0:08 → 0:41");
  });
  it("follows the predictable trim and delete flow", async () => {
    const { controller, fake } = makeController();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    controller.handle("start", 10, true);
    controller.handle("end", 50, true);
    controller.setTool("trim");
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain(
      "Selection 0:10 → 0:50 · clip length 40 s",
    );
    // The trimmed-away outside parts are drawn as removed.
    expect(document.querySelectorAll(".edit-cut").length).toBeGreaterThan(0);

    controller.setTool("trim");
    expect(document.querySelector(".edit-notice")?.textContent).toContain(
      "Nothing to trim: everything outside the selection is already removed.",
    );

    controller.handle("start", 20, true);
    controller.handle("end", 30, true);
    controller.setTool("delete");
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain(
      "Selection 0:10 → 0:50 · clip length 30 s",
    );

    controller.setTool("delete");
    expect(document.querySelector(".edit-notice")?.textContent).toContain(
      "This would remove the whole clip. Keep at least a small part.",
    );
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("clip length 30 s");
  });

  it("selects a whole piece on double-click as one undo step", async () => {
    const { controller, fake } = makeController();
    await controller.enter("id", "/v/a.mp4", "a.mp4", fake.state);
    controller.handle("start", 10, true);
    controller.handle("end", 50, true);
    controller.setTool("trim");
    controller.handle("start", 20, true);
    controller.handle("end", 30, true);
    controller.selectPiece(20);
    const left = document.querySelector(".edit-handle-left");
    const right = document.querySelector(".edit-handle-right");
    expect(left?.getAttribute("aria-valuenow")).toBe("10");
    expect(right?.getAttribute("aria-valuenow")).toBe("50");
    controller.undo();
    expect(left?.getAttribute("aria-valuenow")).toBe("20");
    expect(right?.getAttribute("aria-valuenow")).toBe("30");
  });
});
