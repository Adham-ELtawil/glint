// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { EditorView } from "../src/editor/view";
import { initialState } from "../src/player/state";
import { PlayerView, type ViewActions } from "../src/ui/view";

function makeView(): { root: HTMLElement; view: PlayerView; editor: EditorView } {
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
  view.render({ ...initialState(), phase: "ready", duration: 100, currentTime: 22 });
  return { root, view, editor };
}

/** happy-dom has no layout, so give the header/panel the sizes a browser would. */
function stubHeight(element: HTMLElement, height: number): void {
  Object.defineProperty(element, "offsetHeight", { configurable: true, get: () => height });
}

afterEach(() => document.body.replaceChildren());

describe("edit preview layout", () => {
  it("sets the measured header and panel heights on the player when entering Edit", () => {
    const { root, view, editor } = makeView();
    stubHeight(editor.header, 56);
    stubHeight(editor.panel, 248);
    const player = root.querySelector<HTMLElement>(".player")!;
    expect(player.style.getPropertyValue("--edit-header-height")).toBe("");
    expect(player.style.getPropertyValue("--edit-panel-height")).toBe("");

    view.setEditMode(true);

    expect(player.classList.contains("is-editing")).toBe(true);
    expect(player.style.getPropertyValue("--edit-header-height")).toBe("56px");
    expect(player.style.getPropertyValue("--edit-panel-height")).toBe("248px");
    expect(editor.header.hidden).toBe(false);
    expect(editor.panel.hidden).toBe(false);
  });

  it("re-measures when the window resizes while editing", () => {
    const { root, view, editor } = makeView();
    stubHeight(editor.header, 56);
    stubHeight(editor.panel, 248);
    view.setEditMode(true);
    const player = root.querySelector<HTMLElement>(".player")!;
    expect(player.style.getPropertyValue("--edit-panel-height")).toBe("248px");

    stubHeight(editor.panel, 180);
    window.dispatchEvent(new Event("resize"));

    expect(player.style.getPropertyValue("--edit-panel-height")).toBe("180px");
  });

  it("removes the layout variables and editing class when leaving Edit", () => {
    const { root, view, editor } = makeView();
    stubHeight(editor.header, 56);
    stubHeight(editor.panel, 248);
    view.setEditMode(true);
    view.setEditMode(false);

    const player = root.querySelector<HTMLElement>(".player")!;
    expect(player.classList.contains("is-editing")).toBe(false);
    expect(player.style.getPropertyValue("--edit-header-height")).toBe("");
    expect(player.style.getPropertyValue("--edit-panel-height")).toBe("");
    expect(editor.header.hidden).toBe(true);
    expect(editor.panel.hidden).toBe(true);
    expect(editor.stageTime.hidden).toBe(true);
  });
});
