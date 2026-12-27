/**
 * The edit model: which ranges of the source file survive, where the two
 * handles sit (the part being worked on now), where the split markers
 * sit, and the undo history over all of it.
 *
 * All times are seconds in the source file's own timeline. Kept ranges are
 * sorted, non-overlapping, and never touch: trimming and deleting only ever
 * shrink them. Trim makes the current handles permanent; Delete part
 * removes the part between the handles and then surrounds what remains.
 */

export interface Segment {
  start: number;
  end: number;
}

export interface TimeSelection {
  start: number;
  end: number;
}

export interface EditorSnapshot {
  kept: Segment[];
  selection: TimeSelection;
  splits: number[];
}

export interface EditorState extends EditorSnapshot {
  duration: number;
  playhead: number;
}

/** Handles may not cross; selections shorter than this grow back apart. */
export const MIN_SELECTION = 0.1;
/** A split too close to a boundary or another marker is ignored. */
export const SPLIT_EPSILON = 0.05;
/** How many edit steps undo remembers. */
export const MAX_HISTORY = 100;

export function createEditorState(duration: number): EditorState {
  const safe = Number.isFinite(duration) && duration > 0 ? duration : 0;
  return {
    duration: safe,
    kept: safe > 0 ? [{ start: 0, end: safe }] : [],
    selection: { start: 0, end: safe },
    splits: [],
    playhead: 0,
  };
}

function clampTime(time: number, duration: number): number {
  if (!Number.isFinite(time)) return 0;
  if (time < 0) return 0;
  if (Number.isFinite(duration) && duration >= 0 && time > duration) return duration;
  return time;
}

function sortedKept(kept: readonly Segment[]): Segment[] {
  return [...kept]
    .filter(
      (range) =>
        Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start,
    )
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

function snapshotOf(state: EditorState): EditorSnapshot {
  return {
    kept: state.kept.map((range) => ({ ...range })),
    selection: { ...state.selection },
    splits: [...state.splits],
  };
}

function applySnapshot(state: EditorState, snapshot: EditorSnapshot): void {
  state.kept = sortedKept(snapshot.kept);
  state.selection = normalizeSelection(snapshot.selection, state.duration);
  state.splits = [...snapshot.splits].sort((a, b) => a - b);
}

/** Clamps into `[0, duration]` and restores the minimum selection length. */
export function normalizeSelection(selection: TimeSelection, duration: number): TimeSelection {
  let start = clampTime(selection.start, duration);
  let end = clampTime(selection.end, duration);
  if (end < start) [start, end] = [end, start];
  if (end - start < MIN_SELECTION) {
    if (start + MIN_SELECTION <= duration) end = start + MIN_SELECTION;
    else start = Math.max(0, end - MIN_SELECTION);
  }
  return { start, end };
}

export function setSelection(state: EditorState, selection: TimeSelection): void {
  state.selection = normalizeSelection(selection, state.duration);
}

export function setHandle(state: EditorState, which: "start" | "end", time: number): void {
  const next = { ...state.selection, [which]: time };
  state.selection = normalizeSelection(next, state.duration);
}

/** True while the playhead sits inside surviving footage. */
export function isKeptTime(state: EditorState, time: number): boolean {
  return state.kept.some((range) => time >= range.start && time < range.end);
}

/** The kept ranges in source order, ignoring the selection. */
export function keptRanges(state: EditorState): Segment[] {
  return sortedKept(state.kept);
}

/** Outer span of the kept ranges, ignoring the selection. */
export function keptSpan(state: EditorState): TimeSelection | null {
  const ranges = keptRanges(state);
  if (ranges.length === 0) return null;
  return { start: ranges[0].start, end: ranges[ranges.length - 1].end };
}

/**
 * The effective ranges the export writes and the player plays: kept
 * intersected with the selection (between the two handles), in source order.
 */
export function effectiveRanges(state: EditorState): Segment[] {
  const { start, end } = normalizeSelection(state.selection, state.duration);
  const out: Segment[] = [];
  for (const range of sortedKept(state.kept)) {
    const overlap: Segment = { start: Math.max(range.start, start), end: Math.min(range.end, end) };
    if (overlap.end - overlap.start > 1e-9) out.push(overlap);
  }
  return out;
}

/** True while the playhead sits inside what would be exported. */
export function isEffectiveTime(state: EditorState, time: number): boolean {
  return effectiveRanges(state).some((range) => time >= range.start && time < range.end);
}

/** The ranges the export writes, in source order: kept intersected with selection. */
export function exportedRanges(state: EditorState): Segment[] {
  return effectiveRanges(state);
}

export function exportedDuration(state: EditorState): number {
  return effectiveRanges(state).reduce((total, range) => total + (range.end - range.start), 0);
}

/** First effective start and last effective end: the readout's outer range. */
export function exportedSpan(state: EditorState): TimeSelection | null {
  const ranges = effectiveRanges(state);
  if (ranges.length === 0) return null;
  return { start: ranges[0].start, end: ranges[ranges.length - 1].end };
}

/**
 * Trim: keep only what is between the handles. Everything outside the
 * handles becomes removed, and the handles stay where they are.
 */
export function trimSelection(state: EditorState): boolean {
  const { start, end } = normalizeSelection(state.selection, state.duration);
  const next: Segment[] = [];
  for (const range of state.kept) {
    const overlap: Segment = { start: Math.max(range.start, start), end: Math.min(range.end, end) };
    if (overlap.end - overlap.start > 1e-9) next.push(overlap);
  }
  const remaining = next.reduce((total, range) => total + (range.end - range.start), 0);
  if (remaining < MIN_SELECTION - 1e-9) return false;
  if (sameRanges(next, state.kept)) return false;
  state.kept = next;
  pruneSplits(state);
  return true;
}

/** A split marker where the playhead sits, inside surviving footage. */
export function canSplit(state: EditorState, time = state.playhead): boolean {
  return splitTarget(state, time) != null;
}

function splitTarget(state: EditorState, time: number): number | null {
  if (!Number.isFinite(time) || time <= 0 || time >= state.duration) return null;
  const inside = state.kept.some(
    (range) => time > range.start + SPLIT_EPSILON && time < range.end - SPLIT_EPSILON,
  );
  if (!inside) return null;
  const nearBoundary = state.kept.some(
    (range) =>
      Math.abs(time - range.start) < SPLIT_EPSILON || Math.abs(time - range.end) < SPLIT_EPSILON,
  );
  if (nearBoundary) return null;
  if (state.splits.some((mark) => Math.abs(mark - time) < SPLIT_EPSILON)) return null;
  return time;
}

export function splitAtPlayhead(state: EditorState): boolean {
  const target = splitTarget(state, state.playhead);
  if (target == null) return false;
  state.splits = [...state.splits, target].sort((a, b) => a - b);
  return true;
}

/**
 * Delete part: remove what is between the handles. Splits do not change
 * the rule; they only fence pieces for double-click selection.
 */
export function deleteSelection(state: EditorState): { ok: boolean; notice?: string } {
  const { start, end } = normalizeSelection(state.selection, state.duration);
  const cut: Segment[] = [];
  for (const range of state.kept) {
    const overlap: Segment = { start: Math.max(range.start, start), end: Math.min(range.end, end) };
    if (overlap.end > overlap.start) cut.push(overlap);
  }
  if (cut.length === 0) return { ok: false };
  return removeRanges(state, cut);
}

/**
 * The piece holding `time`: the part of a kept range between its fences,
 * where fences are split marks inside that range and the range's own
 * edges. A time exactly on a split belongs to the piece starting there.
 */
export function pieceAtTime(state: EditorState, time: number): Segment | null {
  if (!Number.isFinite(time)) return null;
  for (const range of sortedKept(state.kept)) {
    if (time < range.start || time > range.end) continue;
    const fences = [
      range.start,
      ...state.splits.filter((mark) => mark > range.start && mark < range.end),
      range.end,
    ].sort((a, b) => a - b);
    for (let index = 0; index + 1 < fences.length; index++) {
      if (time >= fences[index] && time < fences[index + 1]) {
        return { start: fences[index], end: fences[index + 1] };
      }
    }
    // A time exactly on the kept range's end belongs to its last piece.
    return { start: fences[fences.length - 2], end: fences[fences.length - 1] };
  }
  return null;
}

/** The split-fenced piece holding the playhead, if it sits in kept footage. */
export function pieceAroundPlayhead(state: EditorState): Segment | null {
  return pieceAtTime(state, state.playhead);
}

/**
 * Move both handles to the edges of the piece holding `time` (for a
 * double-click on the filmstrip). Returns false when `time` is not in a
 * kept piece or the handles already surround that piece.
 */
export function selectPieceAt(state: EditorState, time: number): boolean {
  const piece = pieceAtTime(state, time);
  if (!piece) return false;
  const before = normalizeSelection(state.selection, state.duration);
  setSelection(state, piece);
  return (
    Math.abs(state.selection.start - before.start) > 1e-9 ||
    Math.abs(state.selection.end - before.end) > 1e-9
  );
}

function removeRanges(state: EditorState, cut: Segment[]): { ok: boolean; notice?: string } {
  let next: Segment[] = [];
  for (const range of state.kept) {
    let pieces = [range];
    for (const hole of cut) {
      const carved: Segment[] = [];
      for (const piece of pieces) {
        if (hole.end <= piece.start || hole.start >= piece.end) {
          carved.push(piece);
          continue;
        }
        if (hole.start > piece.start) carved.push({ start: piece.start, end: hole.start });
        if (hole.end < piece.end) carved.push({ start: hole.end, end: piece.end });
      }
      pieces = carved;
    }
    next.push(...pieces);
  }
  next = next.filter((range) => range.end - range.start >= 1e-9);
  const remaining = next.reduce((total, range) => total + (range.end - range.start), 0);
  if (remaining < MIN_SELECTION - 1e-9) {
    return { ok: false, notice: "This would remove the whole clip. Keep at least a small part." };
  }
  state.kept = sortedKept(next);
  pruneSplits(state);
  // After deleting, the handles surround what remains: first kept moment
  // to last kept moment, never reaching into parts removed earlier.
  const span = keptSpan(state);
  if (span) state.selection = { ...span };
  return { ok: true };
}

function pruneSplits(state: EditorState): void {
  state.splits = state.splits.filter((mark) =>
    state.kept.some((range) => mark > range.start + 1e-9 && mark < range.end - 1e-9),
  );
}

function sameRanges(a: readonly Segment[], b: readonly Segment[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (range, index) =>
      Math.abs(range.start - b[index].start) < 1e-9 && Math.abs(range.end - b[index].end) < 1e-9,
  );
}

/** Undo/redo over kept ranges, selection and splits; one drag is one entry. */
export class EditorHistory {
  private undoStack: EditorSnapshot[] = [];
  private redoStack: EditorSnapshot[] = [];

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Snapshot the state before a mutating operation (no-op results stay out). */
  checkpoint(state: EditorState): () => void {
    const before = snapshotOf(state);
    let committed = false;
    return () => {
      if (committed) return;
      committed = true;
      const after = snapshotOf(state);
      if (sameSnapshots(before, after)) return;
      this.undoStack.push(before);
      if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
      this.redoStack = [];
    };
  }

  undo(state: EditorState): boolean {
    const snapshot = this.undoStack.pop();
    if (!snapshot) return false;
    this.redoStack.push(snapshotOf(state));
    applySnapshot(state, snapshot);
    return true;
  }

  redo(state: EditorState): boolean {
    const snapshot = this.redoStack.pop();
    if (!snapshot) return false;
    this.undoStack.push(snapshotOf(state));
    applySnapshot(state, snapshot);
    return true;
  }

  reset(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

function sameSnapshots(a: EditorSnapshot, b: EditorSnapshot): boolean {
  return (
    sameRanges(a.kept, b.kept) &&
    Math.abs(a.selection.start - b.selection.start) < 1e-9 &&
    Math.abs(a.selection.end - b.selection.end) < 1e-9 &&
    a.splits.length === b.splits.length &&
    a.splits.every((mark, index) => Math.abs(mark - b.splits[index]) < 1e-9)
  );
}

/** `m:ss` (or `h:mm:ss` past an hour), like the player's own clock. */
export function formatClock(seconds: number, forceHours = false): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const padded = secs.toString().padStart(2, "0");
  if (hours > 0 || forceHours) return `${hours}:${minutes.toString().padStart(2, "0")}:${padded}`;
  return `${minutes}:${padded}`;
}

/** The clock with tenths, e.g. `0:10.4`, for fine trimming readouts. */
export function formatClockTenths(seconds: number, forceHours = false): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const tenths = Math.floor(seconds * 10);
  return `${formatClock(tenths / 10, forceHours)}.${tenths % 10}`;
}

/** Under a minute: `33 s` (or `33.5 s`); otherwise the clock. */
export function formatSpan(seconds: number, forceHours = false): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  if (seconds < 60) {
    const rounded = Math.round(seconds * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} s`;
  }
  return formatClock(seconds, forceHours);
}
