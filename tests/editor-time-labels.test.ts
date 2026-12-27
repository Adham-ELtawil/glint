// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { createEditorState, type EditorState } from "../src/editor/model";
import { EditorView, handleLabelsWouldCollide, rulerLabels } from "../src/editor/view";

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

function stateWith(selection: { start: number; end: number }, playhead = 0): EditorState {
  const state = createEditorState(100);
  state.selection = selection;
  state.playhead = playhead;
  return state;
}

function tips() {
  return [...document.querySelectorAll<HTMLElement>(".edit-tip")];
}

afterEach(() => document.body.replaceChildren());

describe("editor handle time labels", () => {
  it("shows tenths, centred on each handle", () => {
    const view = makeView();
    view.render(stateWith({ start: 10.4, end: 50.2 }, 10.44), false, 100);
    const [left, right] = tips();
    expect(left.textContent).toBe("0:10.4");
    expect(right.textContent).toBe("0:50.2");
    expect(left.hidden).toBe(false);
    expect(right.hidden).toBe(false);
    expect(left.classList.contains("is-merged")).toBe(false);
    expect(left.style.left).toBe("10.4%");
    expect(right.style.left).toBe("50.2%");
    expect(document.querySelector(".edit-handle-left")?.getAttribute("aria-valuetext")).toBe(
      "0:10.4",
    );
    expect(document.querySelector(".edit-handle-right")?.getAttribute("aria-valuetext")).toBe(
      "0:50.2",
    );
  });

  it("shows tenths on the playhead time while editing", () => {
    const view = makeView();
    view.render(stateWith({ start: 10.4, end: 50.2 }, 10.44), false, 100);
    expect(document.querySelector(".edit-time")?.textContent).toBe("0:10.4 / 1:40");
    expect(view.stageTime.textContent).toBe("0:10.4 / 1:40");
  });

  it("merges close handle labels into one readable label", () => {
    const view = makeView();
    view.render(stateWith({ start: 10.4, end: 12 }), false, 100);
    const [left, right] = tips();
    expect(left.textContent).toBe("0:10.4 → 0:12.0");
    expect(left.classList.contains("is-merged")).toBe(true);
    expect(left.style.left).toBe("11.2%");
    expect(left.hidden).toBe(false);
    expect(right.hidden).toBe(true);

    view.render(stateWith({ start: 10.4, end: 50.2 }), false, 100);
    const [leftAgain, rightAgain] = tips();
    expect(leftAgain.textContent).toBe("0:10.4");
    expect(leftAgain.classList.contains("is-merged")).toBe(false);
    expect(rightAgain.hidden).toBe(false);
  });

  it("judges label collisions from the measured strip width", () => {
    expect(handleLabelsWouldCollide(10, 12, 100, 1000)).toBe(true);
    expect(handleLabelsWouldCollide(10, 50, 100, 1000)).toBe(false);
    expect(handleLabelsWouldCollide(10, 12, 100, 0)).toBe(true);
    expect(handleLabelsWouldCollide(10, 50, 100, 0)).toBe(false);
  });

  it("keeps the dimming inside the filmstrip so it covers its full height", () => {
    makeView();
    const strip = document.querySelector(".edit-strip");
    expect(document.querySelector(".edit-dim-left")?.parentElement).toBe(strip);
    expect(document.querySelector(".edit-dim-right")?.parentElement).toBe(strip);
  });
});

describe("editor ruler", () => {
  it("rebuilds ruler labels whenever the duration changes", () => {
    const view = makeView();
    const labels = () =>
      [...document.querySelectorAll(".edit-ruler span")].map((node) => node.textContent);

    view.render(createEditorState(60), false, 60);
    expect(labels()).toEqual(rulerLabels(60));
    expect(labels()[labels().length - 1]).toBe("1:00");

    view.render(createEditorState(100), false, 100);
    expect(labels()).toEqual(rulerLabels(100));
    expect(labels()[labels().length - 1]).toBe("1:40");

    view.render(createEditorState(30), false, 30);
    expect(labels()[labels().length - 1]).toBe("0:30");

    view.render(createEditorState(30), false, 30);
    expect(labels()).toEqual(rulerLabels(30));
  });
});
