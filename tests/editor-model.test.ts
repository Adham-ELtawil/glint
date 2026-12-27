import { describe, expect, it } from "vitest";
import {
  EditorHistory,
  MIN_SELECTION,
  createEditorState,
  deleteSelection,
  effectiveRanges,
  exportedDuration,
  exportedRanges,
  exportedSpan,
  isEffectiveTime,
  keptRanges,
  formatClock,
  formatClockTenths,
  formatSpan,
  normalizeSelection,
  pieceAtTime,
  pieceAroundPlayhead,
  selectPieceAt,
  setHandle,
  splitAtPlayhead,
  trimSelection,
} from "../src/editor/model";

function state(duration = 60) {
  return createEditorState(duration);
}

describe("edit model basics", () => {
  it("starts with everything kept and selected", () => {
    const edit = state();
    expect(edit.kept).toEqual([{ start: 0, end: 60 }]);
    expect(edit.selection).toEqual({ start: 0, end: 60 });
    expect(edit.splits).toEqual([]);
    expect(exportedDuration(edit)).toBe(60);
  });

  it("clamps handles and keeps them apart", () => {
    const edit = state();
    setHandle(edit, "start", -5);
    expect(edit.selection.start).toBe(0);
    setHandle(edit, "end", 500);
    expect(edit.selection.end).toBe(60);
    setHandle(edit, "start", 59.95);
    expect(edit.selection.end - edit.selection.start).toBeGreaterThanOrEqual(MIN_SELECTION - 1e-9);
    setHandle(edit, "end", 0.02);
    expect(edit.selection.end - edit.selection.start).toBeGreaterThanOrEqual(MIN_SELECTION - 1e-9);
  });

  it("trims kept ranges to the selection", () => {
    const edit = state();
    edit.selection = normalizeSelection({ start: 8, end: 41 }, edit.duration);
    expect(trimSelection(edit)).toBe(true);
    expect(edit.kept).toEqual([{ start: 8, end: 41 }]);
    // Nothing changes the second time, so there is no history entry.
    expect(trimSelection(edit)).toBe(false);
  });

  it("splits only inside kept footage, away from edges", () => {
    const edit = state(60);
    edit.playhead = 0.01;
    expect(splitAtPlayhead(edit)).toBe(false);
    edit.playhead = 59.99;
    expect(splitAtPlayhead(edit)).toBe(false);
    edit.playhead = 30;
    expect(splitAtPlayhead(edit)).toBe(true);
    expect(edit.splits).toEqual([30]);
    // Twice at the same spot adds nothing.
    expect(splitAtPlayhead(edit)).toBe(false);
    expect(edit.splits).toEqual([30]);
  });

  it("deletes the selection by default", () => {
    const edit = state(60);
    edit.selection = normalizeSelection({ start: 10, end: 20 }, edit.duration);
    expect(deleteSelection(edit).ok).toBe(true);
    expect(edit.kept).toEqual([
      { start: 0, end: 10 },
      { start: 20, end: 60 },
    ]);
    expect(exportedDuration(edit)).toBe(50);
  });

  it("deletes only between the handles, never the split-fenced piece", () => {
    const edit = state(60);
    edit.playhead = 35;
    expect(splitAtPlayhead(edit)).toBe(true);
    edit.playhead = 45;
    expect(splitAtPlayhead(edit)).toBe(true);
    // The playhead sits in the 35→45 piece, but the handles say 10→20:
    // only 10→20 goes, and the splits change nothing by themselves.
    edit.playhead = 40;
    edit.selection = normalizeSelection({ start: 10, end: 20 }, edit.duration);
    expect(deleteSelection(edit).ok).toBe(true);
    expect(edit.kept).toEqual([
      { start: 0, end: 10 },
      { start: 20, end: 60 },
    ]);
    expect(exportedRanges(edit)).toEqual([
      { start: 0, end: 10 },
      { start: 20, end: 60 },
    ]);
    // After deleting, the handles surround what remains.
    expect(edit.selection).toEqual({ start: 0, end: 60 });
  });

  it("refuses to delete everything", () => {
    const edit = state(60);
    const result = deleteSelection(edit);
    expect(result.ok).toBe(false);
    expect(result.notice).toBe("This would remove the whole clip. Keep at least a small part.");
    expect(edit.kept).toEqual([{ start: 0, end: 60 }]);
  });

  it("reports exported ranges and the readout span without deleted middles", () => {
    const edit = state(60);
    edit.selection = normalizeSelection({ start: 35, end: 45 }, edit.duration);
    expect(deleteSelection(edit).ok).toBe(true);
    expect(exportedRanges(edit)).toEqual([
      { start: 0, end: 35 },
      { start: 45, end: 60 },
    ]);
    expect(exportedDuration(edit)).toBe(50);
    expect(exportedSpan(edit)).toEqual({ start: 0, end: 60 });
  });

  it("undoes and redoes across operations", () => {
    const edit = state(60);
    const history = new EditorHistory();
    const commitTrim = history.checkpoint(edit);
    edit.selection = normalizeSelection({ start: 8, end: 41 }, edit.duration);
    trimSelection(edit);
    commitTrim();
    expect(edit.kept).toEqual([{ start: 8, end: 41 }]);
    expect(history.canUndo).toBe(true);
    expect(history.undo(edit)).toBe(true);
    expect(edit.kept).toEqual([{ start: 0, end: 60 }]);
    expect(history.canRedo).toBe(true);
    expect(history.redo(edit)).toBe(true);
    expect(edit.kept).toEqual([{ start: 8, end: 41 }]);
  });

  it("treats a handle drag as one history entry", () => {
    const edit = state(60);
    const history = new EditorHistory();
    const drag = history.checkpoint(edit);
    setHandle(edit, "start", 5);
    setHandle(edit, "start", 8);
    setHandle(edit, "start", 10);
    drag();
    expect(edit.selection.start).toBe(10);
    expect(history.undo(edit)).toBe(true);
    expect(edit.selection.start).toBe(0);
    expect(history.canUndo).toBe(false);
  });
});

describe("effective export (kept ∩ selection)", () => {
  it("exports only kept inside the selection", () => {
    const edit = state(60);
    edit.selection = normalizeSelection({ start: 8, end: 41 }, edit.duration);
    expect(exportedRanges(edit)).toEqual([{ start: 8, end: 41 }]);
    expect(effectiveRanges(edit)).toEqual([{ start: 8, end: 41 }]);
    expect(exportedDuration(edit)).toBeCloseTo(33, 9);
    expect(exportedSpan(edit)).toEqual({ start: 8, end: 41 });
    expect(isEffectiveTime(edit, 7.9)).toBe(false);
    expect(isEffectiveTime(edit, 8)).toBe(true);
    expect(isEffectiveTime(edit, 40.9)).toBe(true);
    expect(isEffectiveTime(edit, 41)).toBe(false);
  });

  it("intersects holes in kept with the selection", () => {
    const edit = state(60);
    edit.selection = normalizeSelection({ start: 35, end: 45 }, edit.duration);
    expect(deleteSelection(edit).ok).toBe(true);
    expect(keptRanges(edit)).toEqual([
      { start: 0, end: 35 },
      { start: 45, end: 60 },
    ]);
    edit.selection = normalizeSelection({ start: 8, end: 41 }, edit.duration);
    // Only the overlap survives: 8→35 is kept, 35→41 was deleted.
    expect(exportedRanges(edit)).toEqual([{ start: 8, end: 35 }]);
    expect(exportedDuration(edit)).toBeCloseTo(27, 9);
    expect(exportedSpan(edit)).toEqual({ start: 8, end: 35 });
  });

  it("reports empty when selection misses kept footage", () => {
    const edit = state(60);
    edit.selection = normalizeSelection({ start: 35, end: 45 }, edit.duration);
    expect(deleteSelection(edit).ok).toBe(true);
    // Kept is [0,35]+[45,60]; selecting the deleted hole exports nothing.
    edit.selection = normalizeSelection({ start: 36, end: 44 }, edit.duration);
    expect(exportedRanges(edit)).toEqual([]);
    expect(exportedDuration(edit)).toBe(0);
    expect(exportedSpan(edit)).toBe(null);
  });

  it("trims to the handles and leaves the handles where they are", () => {
    const edit = state(60);
    edit.selection = normalizeSelection({ start: 8, end: 41 }, edit.duration);
    expect(trimSelection(edit)).toBe(true);
    expect(edit.kept).toEqual([{ start: 8, end: 41 }]);
    expect(edit.selection).toEqual({ start: 8, end: 41 });
    // A second trim is a no-op.
    expect(trimSelection(edit)).toBe(false);
    // Handles may roam outside the kept part; trimming again changes
    // nothing and the handles still stay put.
    edit.selection = normalizeSelection({ start: 2, end: 41 }, edit.duration);
    expect(trimSelection(edit)).toBe(false);
    expect(edit.kept).toEqual([{ start: 8, end: 41 }]);
    expect(edit.selection).toEqual({ start: 2, end: 41 });
    expect(exportedRanges(edit)).toEqual([{ start: 8, end: 41 }]);
  });

  it("follows the trim, delete, delete-again acceptance flow", () => {
    const edit = state(60);
    edit.selection = normalizeSelection({ start: 10, end: 50 }, edit.duration);
    expect(trimSelection(edit)).toBe(true);
    expect(edit.kept).toEqual([{ start: 10, end: 50 }]);
    expect(edit.selection).toEqual({ start: 10, end: 50 });
    expect(exportedDuration(edit)).toBe(40);

    edit.selection = normalizeSelection({ start: 20, end: 30 }, edit.duration);
    expect(deleteSelection(edit).ok).toBe(true);
    expect(edit.kept).toEqual([
      { start: 10, end: 20 },
      { start: 30, end: 50 },
    ]);
    // The handles surround the remaining result, never the trimmed-away parts.
    expect(edit.selection).toEqual({ start: 10, end: 50 });
    expect(exportedDuration(edit)).toBe(30);
    expect(exportedSpan(edit)).toEqual({ start: 10, end: 50 });

    // Deleting 10→50 again would remove everything that is left.
    const again = deleteSelection(edit);
    expect(again.ok).toBe(false);
    expect(again.notice).toBe("This would remove the whole clip. Keep at least a small part.");
    expect(edit.kept).toEqual([
      { start: 10, end: 20 },
      { start: 30, end: 50 },
    ]);
    expect(exportedDuration(edit)).toBe(30);
  });

  it("deletes the handles only when something else remains", () => {
    const edit = state(60);
    edit.selection = normalizeSelection({ start: 10, end: 50 }, edit.duration);
    expect(trimSelection(edit)).toBe(true);
    edit.selection = normalizeSelection({ start: 20, end: 30 }, edit.duration);
    expect(deleteSelection(edit).ok).toBe(true);
    // Now delete just the first remaining piece: the rest survives.
    edit.selection = normalizeSelection({ start: 10, end: 20 }, edit.duration);
    expect(deleteSelection(edit).ok).toBe(true);
    expect(edit.kept).toEqual([{ start: 30, end: 50 }]);
    expect(edit.selection).toEqual({ start: 30, end: 50 });
    expect(exportedDuration(edit)).toBe(20);
  });

  it("selects the piece under a time from splits or kept edges", () => {
    const edit = state(60);
    edit.selection = normalizeSelection({ start: 8, end: 41 }, edit.duration);
    expect(trimSelection(edit)).toBe(true);
    // No splits yet: the whole kept part is one piece.
    expect(pieceAtTime(edit, 20)).toEqual({ start: 8, end: 41 });
    expect(selectPieceAt(edit, 20)).toBe(false);
    edit.playhead = 25;
    expect(splitAtPlayhead(edit)).toBe(true);
    // Split alone does not change what is exported.
    expect(exportedRanges(edit)).toEqual([{ start: 8, end: 41 }]);
    expect(pieceAtTime(edit, 10)).toEqual({ start: 8, end: 25 });
    expect(pieceAtTime(edit, 30)).toEqual({ start: 25, end: 41 });
    // On the marker, the piece starting there wins.
    expect(pieceAtTime(edit, 25)).toEqual({ start: 25, end: 41 });
    edit.playhead = 30;
    expect(pieceAroundPlayhead(edit)).toEqual({ start: 25, end: 41 });
    expect(selectPieceAt(edit, 10)).toBe(true);
    expect(edit.selection).toEqual({ start: 8, end: 25 });
    // Then Delete part removes exactly that selected piece.
    expect(deleteSelection(edit).ok).toBe(true);
    expect(edit.kept).toEqual([{ start: 25, end: 41 }]);
    // A deleted or trimmed-away time has no piece.
    expect(pieceAtTime(edit, 10)).toBe(null);
    expect(selectPieceAt(edit, 10)).toBe(false);
  });

  it("steps undo back through each action one at a time", () => {
    const edit = state(60);
    const history = new EditorHistory();
    const act = (run: () => void) => {
      const commit = history.checkpoint(edit);
      run();
      commit();
    };
    act(() => setHandle(edit, "start", 10));
    act(() => setHandle(edit, "end", 50));
    act(() => void trimSelection(edit));
    expect(edit.kept).toEqual([{ start: 10, end: 50 }]);
    act(() => {
      edit.playhead = 25;
      void splitAtPlayhead(edit);
    });
    expect(edit.splits).toEqual([25]);
    act(() => void selectPieceAt(edit, 30));
    expect(edit.selection).toEqual({ start: 25, end: 50 });
    act(() => {
      edit.selection = normalizeSelection({ start: 20, end: 30 }, edit.duration);
    });
    act(() => void deleteSelection(edit));
    expect(edit.kept).toEqual([
      { start: 10, end: 20 },
      { start: 30, end: 50 },
    ]);
    expect(edit.selection).toEqual({ start: 10, end: 50 });

    expect(history.undo(edit)).toBe(true);
    expect(edit.kept).toEqual([{ start: 10, end: 50 }]);
    expect(edit.selection).toEqual({ start: 20, end: 30 });
    expect(history.undo(edit)).toBe(true);
    expect(edit.selection).toEqual({ start: 25, end: 50 });
    expect(history.undo(edit)).toBe(true);
    expect(edit.selection).toEqual({ start: 10, end: 50 });
    expect(edit.splits).toEqual([25]);
    expect(history.undo(edit)).toBe(true);
    expect(edit.splits).toEqual([]);
    expect(edit.kept).toEqual([{ start: 10, end: 50 }]);
    expect(history.undo(edit)).toBe(true);
    expect(edit.kept).toEqual([{ start: 0, end: 60 }]);
    expect(edit.selection).toEqual({ start: 10, end: 50 });
    expect(history.undo(edit)).toBe(true);
    expect(edit.selection).toEqual({ start: 10, end: 60 });
    expect(history.undo(edit)).toBe(true);
    expect(edit.selection).toEqual({ start: 0, end: 60 });
    expect(history.canUndo).toBe(false);
  });
});

describe("edit clocks", () => {
  it("formats m:ss and h:mm:ss", () => {
    expect(formatClock(8, false)).toBe("0:08");
    expect(formatClock(41, false)).toBe("0:41");
    expect(formatClock(3661, false)).toBe("1:01:01");
  });

  it("formats tenths for fine trimming", () => {
    expect(formatClockTenths(10.4, false)).toBe("0:10.4");
    expect(formatClockTenths(10.44, false)).toBe("0:10.4");
    expect(formatClockTenths(0, false)).toBe("0:00.0");
    expect(formatClockTenths(59.99, false)).toBe("0:59.9");
    expect(formatClockTenths(3661.25, false)).toBe("1:01:01.2");
    expect(formatClockTenths(10.4, true)).toBe("0:00:10.4");
  });

  it("shows short spans in seconds", () => {
    expect(formatSpan(33, false)).toBe("33 s");
    expect(formatSpan(33.5, false)).toBe("33.5 s");
    expect(formatSpan(90, false)).toBe("1:30");
  });
});
