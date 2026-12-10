// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BUFFERING_DELAY_MS, Html5Backend } from "../src/player/html5-backend";

let backend: Html5Backend;

function dispatch(name: string): void {
  backend.video.dispatchEvent(new Event(name));
}

beforeEach(() => {
  vi.useFakeTimers();
  backend = new Html5Backend();
  vi.spyOn(backend.video, "load").mockImplementation(() => {});
});

afterEach(() => {
  backend.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("never reports buffering when a seek lands before the delay", () => {
  dispatch("playing");
  const reported: boolean[] = [];
  backend.subscribe(() => reported.push(backend.getSnapshot().buffering));

  dispatch("waiting");
  expect(backend.getSnapshot().buffering).toBe(false);
  vi.advanceTimersByTime(BUFFERING_DELAY_MS - 1);
  dispatch("seeked");
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(BUFFERING_DELAY_MS);
  expect(reported).toEqual([false]);
});

it("starts one timer and emits once when a stall outlasts the delay", () => {
  dispatch("playing");
  const changed = vi.fn();
  backend.subscribe(changed);

  dispatch("waiting");
  vi.advanceTimersByTime(BUFFERING_DELAY_MS - 1);
  dispatch("waiting");
  expect(vi.getTimerCount()).toBe(1);
  expect(backend.getSnapshot().buffering).toBe(false);
  expect(changed).not.toHaveBeenCalled();

  vi.advanceTimersByTime(1);
  expect(backend.getSnapshot().buffering).toBe(true);
  expect(changed).toHaveBeenCalledOnce();
  dispatch("waiting");
  expect(backend.getSnapshot().buffering).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  expect(changed).toHaveBeenCalledOnce();
});

it.each(["seeked", "canplay", "playing", "pause", "ended", "error"])(
  "%s cancels a pending stall and clears a visible spinner",
  (event) => {
    dispatch("playing");
    dispatch("waiting");
    dispatch(event);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(BUFFERING_DELAY_MS);
    expect(backend.getSnapshot().buffering).toBe(false);

    dispatch("playing");
    dispatch("waiting");
    vi.advanceTimersByTime(BUFFERING_DELAY_MS);
    expect(backend.getSnapshot().buffering).toBe(true);
    const changed = vi.fn();
    backend.subscribe(changed);
    dispatch(event);
    expect(backend.getSnapshot().buffering).toBe(false);
    expect(changed).toHaveBeenCalledOnce();
  },
);

it("does not start a stall timer while paused", () => {
  dispatch("playing");
  dispatch("pause");
  dispatch("waiting");
  expect(vi.getTimerCount()).toBe(0);
  expect(backend.getSnapshot().buffering).toBe(false);
});

it("cancels the previous stall timer but still buffers immediately on load", async () => {
  vi.spyOn(backend.video, "src", "set").mockImplementation(() => {});
  dispatch("playing");
  dispatch("waiting");
  const loaded = backend.load({
    id: "/videos/next.mp4",
    path: "/videos/next.mp4",
    url: "/media/next.mp4",
    filename: "next.mp4",
    extension: "mp4",
  });

  expect(vi.getTimerCount()).toBe(0);
  expect(backend.getSnapshot()).toMatchObject({ status: "loading", buffering: true });
  dispatch("loadedmetadata");
  await loaded;
  expect(backend.getSnapshot()).toMatchObject({ status: "paused", buffering: false });
});

it("cancels a pending stall when destroyed", () => {
  dispatch("playing");
  dispatch("waiting");
  backend.destroy();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(BUFFERING_DELAY_MS);
  expect(backend.getSnapshot().buffering).toBe(false);
});
