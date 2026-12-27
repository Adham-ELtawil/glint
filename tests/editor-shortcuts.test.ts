// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { initialState } from "../src/player/state";
import { PlayerView, type ViewActions } from "../src/ui/view";
import { EditorView } from "../src/editor/view";
import { createEditorState } from "../src/editor/model";

function makeEditingView() {
  const root = document.createElement("div");
  document.body.append(root);
  const calls: string[] = [];
  const actions = new Proxy({} as ViewActions, {
    get:
      (_t, name: string) =>
      (...args: unknown[]) =>
        void calls.push(`${name}(${args.join(",")})`),
  });
  const view = new PlayerView(root, actions, true);
  const editor = new EditorView({
    onBack: () => void calls.push("back"),
    onTool: (tool) => void calls.push(`tool(${tool})`),
    onUndo: () => void calls.push("undo"),
    onRedo: () => void calls.push("redo"),
    onSeek: () => {},
    onSelectPiece: (time) => void calls.push(`selectPiece(${time})`),
    onHandle: (which, _time, done) => void calls.push(`handle(${which},${done})`),
    onTransport: () => {},
    onExport: () => {},
    onCancelExport: () => {},
  });
  view.attachEditor(editor);
  view.render({ ...initialState(), phase: "ready", duration: 100, currentTime: 22 });
  editor.render(createEditorState(100), false, 100);
  return { view, calls, editor };
}

function key(target: HTMLElement, key: string, extra: Partial<KeyboardEventInit> = {}): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }),
  );
}

afterEach(() => document.body.replaceChildren());

describe("edit keyboard routing", () => {
  it("E enters edit mode outside it, and does nothing inside", () => {
    const { view, calls } = makeEditingView();
    key(document.body, "e");
    expect(calls).toContain("enterEdit()");
    calls.length = 0;
    view.setEditMode(true);
    key(document.body, "e");
    expect(calls).not.toContain("enterEdit()");
    expect(calls).not.toContain("leaveEdit()");
  });

  it("T trims instead of toggling theater while editing", () => {
    const { view, calls } = makeEditingView();
    view.setEditMode(true);
    key(document.body, "t");
    expect(calls).toContain("editTool(trim)");
    expect(calls).not.toContain("shortcut([object Object])");
  });

  it("S splits, Delete deletes, Backspace and Esc leave", () => {
    const { view, calls } = makeEditingView();
    view.setEditMode(true);
    key(document.body, "s");
    key(document.body, "Delete");
    key(document.body, "Backspace");
    expect(calls).toContain("editTool(split)");
    expect(calls).toContain("editTool(delete)");
    expect(calls).toContain("leaveEdit()");
    calls.length = 0;
    key(document.body, "Escape");
    expect(calls).toContain("leaveEdit()");
  });

  it("Ctrl+Z and Ctrl+Shift+Z undo and redo", () => {
    const { view, calls } = makeEditingView();
    view.setEditMode(true);
    key(document.body, "z", { ctrlKey: true });
    key(document.body, "Z", { ctrlKey: true, shiftKey: true });
    expect(calls).toContain("editUndo()");
    expect(calls).toContain("editRedo()");
  });

  it("focused handles nudge without seeking", () => {
    const { view, calls } = makeEditingView();
    view.setEditMode(true);
    const grip = document.querySelector<HTMLElement>(".edit-handle-left")!;
    grip.focus();
    grip.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
    );
    expect(calls).toContain("handle(start,true)");
    expect(calls).not.toContain("shortcut([object Object])");
  });

  it("normal shortcuts are unchanged outside edit mode", () => {
    const { calls } = makeEditingView();
    key(document.body, "t");
    expect(calls).toContain("shortcut([object Object])");
  });

  it("the mouse back button leaves edit mode instead of going home", () => {
    const { view, calls } = makeEditingView();
    view.setEditMode(true);
    window.dispatchEvent(new MouseEvent("mouseup", { button: 3, bubbles: true }));
    expect(calls).toContain("leaveEdit()");
    expect(calls).not.toContain("goHome()");
  });
});

describe("edit view chrome", () => {
  it("matches the mockup structure", () => {
    const { view } = makeEditingView();
    view.setEditMode(true);
    const header = document.querySelector(".edit-header");
    expect(header?.querySelector(".edit-badge")?.textContent).toContain("Edit");
    const beta = header?.querySelector(".edit-beta");
    expect(beta?.textContent).toBe("Beta");
    expect(header?.querySelector(".edit-badge")?.nextElementSibling).toBe(beta);
    expect(beta?.getAttribute("title")).toBe("Edit is in Beta");
    expect(beta?.tagName).not.toBe("BUTTON");
    expect(header?.querySelector(".edit-export")?.textContent).toContain("Export clip");
    expect(document.querySelectorAll(".edit-tool").length).toBe(3);
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("Selection");
    expect(document.querySelector(".edit-selinfo")?.textContent).toContain("clip length");
    expect(document.querySelector(".edit-hint")?.textContent).toContain(
      "Original file is never changed",
    );
  });

  it("shows only the three action tools, none active, with the handles hint", () => {
    makeEditingView();
    const tools = [...document.querySelectorAll<HTMLButtonElement>(".edit-tool")];
    expect(tools.map((tool) => tool.textContent)).toEqual([
      expect.stringContaining("Trim"),
      expect.stringContaining("Split"),
      expect.stringContaining("Delete part"),
    ]);
    expect(tools[0].textContent).toContain("T");
    expect(tools[1].textContent).toContain("S");
    expect(tools[2].textContent).toContain("Del");
    expect(tools.some((tool) => tool.disabled)).toBe(false);
    expect(document.querySelector(".edit-tools")?.textContent).not.toContain("Crop");
    expect(document.querySelector(".edit-tools")?.textContent).not.toContain("Rotate");
    expect(document.querySelector(".edit-tools")?.textContent).not.toContain("Audio");
    expect(document.querySelector(".edit-tools")?.textContent).not.toContain("Speed");
    expect(document.querySelector(".edit-tools")?.textContent).not.toContain("Coming soon");
    expect(document.querySelector(".edit-guide")?.textContent).toBe(
      "Move the handles to choose a part. Trim keeps it. Delete part removes it.",
    );
    expect(document.querySelectorAll(".edit-tool.is-active").length).toBe(0);
    for (const tool of tools) {
      tool.click();
      expect(document.querySelectorAll(".edit-tool.is-active").length).toBe(0);
    }
  });

  it("hides the normal controls and shows the timeline", () => {
    const { view } = makeEditingView();
    const panel = document.querySelector<HTMLElement>(".edit-panel")!;
    expect(panel.hidden).toBe(true);
    view.setEditMode(true);
    expect(panel.hidden).toBe(false);
    expect(document.querySelector(".player")!.classList.contains("is-editing")).toBe(true);
  });

  it("shows the double-click hint only after the first split", () => {
    const { editor } = makeEditingView();
    expect(document.querySelector(".edit-hint")?.textContent).not.toContain(
      "Double-click a piece to select it",
    );
    const splitState = createEditorState(100);
    splitState.splits = [30];
    editor.render(splitState, false, 100);
    expect(document.querySelector(".edit-hint")?.textContent).toContain(
      "Double-click a piece to select it",
    );
    expect(document.querySelector(".edit-hint")?.textContent).toContain(
      "Original file is never changed",
    );
  });

  it("double-clicking the filmstrip selects the piece under the pointer", () => {
    const { calls } = makeEditingView();
    const strip = document.querySelector<HTMLElement>(".edit-strip")!;
    strip.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
    strip.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: 40 }),
    );
    expect(calls).toContain("selectPiece(40)");
  });

  it("renders ruler labels across the duration", () => {
    makeEditingView().view.setEditMode(true);
    const labels = [...document.querySelectorAll(".edit-ruler span")].map(
      (node) => node.textContent,
    );
    expect(labels[0]).toBe("0:00");
    expect(labels[labels.length - 1]).toBe("1:40");
  });
});
