// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import {
  createEditorState,
  deleteSelection,
  normalizeSelection,
  setSelection,
  trimSelection,
  type EditorState,
} from "../src/editor/model";
import { EditorView } from "../src/editor/view";

function makeView() {
  document.body.replaceChildren();
  const root = document.createElement("div");
  document.body.append(root);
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
  root.append(view.header, view.panel);
  return view;
}

function stateWithDeletedMiddle(playhead: number): EditorState {
  const state = createEditorState(100);
  state.selection = normalizeSelection({ start: 20, end: 30 }, state.duration);
  expect(deleteSelection(state).ok).toBe(true);
  state.playhead = playhead;
  return state;
}

afterEach(() => document.body.replaceChildren());

describe("deleted parts on the timeline", () => {
  it("marks a deleted middle with the Removed label", () => {
    const view = makeView();
    view.render(stateWithDeletedMiddle(15), false, 100);
    const cuts = [...document.querySelectorAll<HTMLElement>(".edit-cut")];
    expect(cuts).toHaveLength(1);
    expect(cuts[0].classList.contains("edit-cut-deleted")).toBe(true);
    expect(cuts[0].style.left).toBe("20%");
    expect(cuts[0].style.width).toBe("10%");
    expect(cuts[0].querySelector(".edit-cut-label")?.textContent).toBe("Removed");
    expect(cuts[0].textContent).toContain("Removed");
  });

  it("does not label a deleted middle narrower than 70 px", () => {
    const view = makeView();
    const strip = document.querySelector<HTMLElement>(".edit-strip")!;
    strip.getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect;
    const state = createEditorState(100);
    state.selection = normalizeSelection({ start: 49, end: 51 }, state.duration);
    expect(deleteSelection(state).ok).toBe(true);
    view.render(state, false, 100);
    const cut = document.querySelector<HTMLElement>(".edit-cut")!;
    expect(cut.classList.contains("edit-cut-deleted")).toBe(true);
    expect(cut.querySelector(".edit-cut-label")).toBeNull();
  });

  it("labels a deleted middle at least 70 px wide on a measured strip", () => {
    const view = makeView();
    const strip = document.querySelector<HTMLElement>(".edit-strip")!;
    strip.getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect;
    view.render(stateWithDeletedMiddle(15), false, 100);
    const cut = document.querySelector<HTMLElement>(".edit-cut")!;
    expect(cut.querySelector(".edit-cut-label")?.textContent).toBe("Removed");
  });

  it("draws trimmed-away ends as removed ranges without the middle mark", () => {
    makeView().render(
      (() => {
        const state = createEditorState(100);
        state.selection = normalizeSelection({ start: 10, end: 50 }, state.duration);
        expect(trimSelection(state)).toBe(true);
        return state;
      })(),
      false,
      100,
    );
    const cuts = [...document.querySelectorAll<HTMLElement>(".edit-cut")];
    expect(cuts).toHaveLength(2);
    for (const cut of cuts) {
      expect(cut.classList.contains("edit-cut-deleted")).toBe(false);
      expect(cut.textContent).not.toContain("Removed");
    }
  });

  it("shows the removed label only while the playhead is not exported", () => {
    const view = makeView();
    const label = () => document.querySelector<HTMLElement>(".edit-removed-label")!;

    view.render(stateWithDeletedMiddle(25), false, 100);
    expect(label().hidden).toBe(false);
    expect(label().textContent).toBe("This part is removed from the clip");

    view.render(stateWithDeletedMiddle(15), false, 100);
    expect(label().hidden).toBe(true);

    const outsideHandles = createEditorState(100);
    setSelection(outsideHandles, { start: 10, end: 50 });
    outsideHandles.playhead = 5;
    view.render(outsideHandles, false, 100);
    expect(label().hidden).toBe(false);

    outsideHandles.playhead = 25;
    view.render(outsideHandles, false, 100);
    expect(label().hidden).toBe(true);

    const full = createEditorState(100);
    full.playhead = 100;
    view.render(full, false, 100);
    expect(label().hidden).toBe(true);
  });
});
