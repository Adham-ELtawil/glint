import { afterEach, describe, expect, it, vi } from "vitest";
import { HOVER_DELAY_MS, HoverPreview, previewClip, previewKind } from "../src/home/hover-preview";

afterEach(() => vi.useRealTimers());

describe("Home preview policy", () => {
  it("only attempts native playback for available MP4, M4V and WebM files", () => {
    expect(["clip.mp4", "clip.M4V", "clip.webm"].map((name) => previewKind(name, true))).toEqual([
      "native",
      "native",
      "native",
    ]);
    for (const name of ["clip.mkv", "clip.avi", "clip.hevc", "clip.mp3"]) {
      expect(previewKind(name, true)).toBe("static");
    }
    expect(previewKind("missing.mp4", false)).toBe("static");
  });

  it("starts 20% in and caps the end at four seconds or the end of the video", () => {
    expect(previewClip(100)).toEqual({ start: 20, end: 24 });
    expect(previewClip(2)).toEqual({ start: 0.4, end: 2 });
    for (const duration of [0, -1, NaN, Infinity]) expect(previewClip(duration)).toBeNull();
  });
});

describe("hover delay", () => {
  it("waits for the full delay and aborts on leave", () => {
    vi.useFakeTimers();
    const hover = new HoverPreview<string>();
    const start = vi.fn<(signal: AbortSignal) => void>();
    hover.enter("first", start);
    vi.advanceTimersByTime(HOVER_DELAY_MS - 1);
    expect(start).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(start).toHaveBeenCalledOnce();
    const signal = start.mock.calls[0]![0];
    expect(signal.aborted).toBe(false);
    hover.leave("first");
    expect(signal.aborted).toBe(true);
  });

  it("cancels a pending hover and ignores late leave events from the previous card", () => {
    vi.useFakeTimers();
    const hover = new HoverPreview<string>();
    const first = vi.fn();
    const second = vi.fn();
    hover.enter("first", first);
    hover.enter("second", second);
    hover.leave("first");
    vi.advanceTimersByTime(HOVER_DELAY_MS);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    hover.enter("first", first);
    hover.leave();
    vi.advanceTimersByTime(HOVER_DELAY_MS);
    expect(first).not.toHaveBeenCalled();
  });
});
