/**
 * The Edit mode DOM: a header row above the video and a bottom panel with
 * tools, the filmstrip timeline, a ruler, and transport. It mirrors the
 * approved mockup (header 56px, white pill tools, red playhead).
 */

import { icon } from "../ui/icons";
import {
  MIN_SELECTION,
  exportedDuration,
  exportedRanges,
  exportedSpan,
  formatClock,
  formatClockTenths,
  formatSpan,
  type EditorState,
  type Segment,
  type TimeSelection,
} from "./model";

export type EditTool = "trim" | "split" | "delete";
export type TransportAction = "start" | "toggle" | "end";

export interface EditorViewCallbacks {
  onBack(): void;
  onTool(tool: EditTool): void;
  onUndo(): void;
  onRedo(): void;
  onExport(mode: "precise"): void;
  onCancelExport(): void;
  /** Open the file an export just saved in the player. */
  onPlaySaved?(path: string): void;
  /** Strip click or drag: move the playhead; `done` is the final release. */
  onSeek(time: number, done?: boolean): void;
  /** Strip double-click: move both handles to the piece under the pointer. */
  onSelectPiece?(time: number): void;
  /** Handle drag or keyboard nudge; `done` commits one history entry. */
  onHandle(which: "start" | "end", time: number, done: boolean): void;
  /** A handle drag was cancelled; the drag is restored, not committed. */
  onCancelHandle?(which: "start" | "end"): void;
  onTransport(action: TransportAction): void;
}

export interface EditorProgress {
  percent: number;
  running: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function toolButton(
  tool: EditTool,
  glyph: string,
  label: string,
  hint: string,
  title: string,
): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "edit-tool";
  node.dataset.tool = tool;
  node.title = title;
  node.setAttribute("aria-label", `${label} (${hint})`);
  node.innerHTML = `${icon(glyph as never)}<span>${label}</span><span class="k">${hint}</span>`;
  return node;
}

function disabledTool(glyph: string, label: string): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "edit-tool";
  node.disabled = true;
  node.setAttribute("aria-disabled", "true");
  node.title = "Coming soon";
  node.setAttribute("aria-label", `${label} (coming soon)`);
  node.innerHTML = `${icon(glyph as never)}<span>${label}</span>`;
  return node;
}

// Crop, Rotate, Audio and Speed are not in this version. Flip this to
// restore their (still disabled) buttons; their icons stay in ui/icons.
const SHOW_FUTURE_TOOLS = false;

/** Ruler labels across the duration: about 7 ticks, like the mockup. */
export function rulerLabels(duration: number): string[] {
  if (!Number.isFinite(duration) || duration <= 0) return ["0:00"];
  const hours = duration >= 3600;
  const count = 7;
  const labels: string[] = [];
  for (let index = 0; index < count; index++) {
    labels.push(formatClock((duration * index) / (count - 1), hours));
  }
  return labels;
}

/**
 * Whether two centred handle labels would run into each other. A label is
 * about 70 px wide, so handles closer than that share one merged label.
 * Without a measured strip (tests, first paint) 8% of the duration is the
 * fallback for the same judgement.
 */
export function handleLabelsWouldCollide(
  start: number,
  end: number,
  duration: number,
  stripWidth: number,
): boolean {
  if (!Number.isFinite(duration) || duration <= 0) return false;
  const distance = Math.abs(end - start) / duration;
  if (!Number.isFinite(stripWidth) || stripWidth <= 0) return distance < 0.08;
  return distance * stripWidth < 72;
}

export class EditorView {
  readonly header: HTMLElement;
  readonly panel: HTMLElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly exportBtn: HTMLButtonElement;
  private readonly nameEl: HTMLElement;
  private readonly tools: Record<EditTool, HTMLButtonElement>;
  private readonly selInfo: HTMLElement;
  private readonly strip: HTMLElement;
  private readonly frames: HTMLElement;
  private readonly stripLoading: HTMLElement;
  private readonly dimLeft: HTMLElement;
  private readonly dimRight: HTMLElement;
  private readonly selBox: HTMLElement;
  private readonly handleLeft: HTMLElement;
  private readonly handleRight: HTMLElement;
  private readonly tipLeft: HTMLElement;
  private readonly tipRight: HTMLElement;
  private readonly playhead: HTMLElement;
  private readonly ruler: HTMLElement;
  private readonly timeEl: HTMLElement;
  private readonly removedLabel: HTMLElement;
  readonly stageTime: HTMLElement;
  /** Drag preview picture, hosted inside the `.video-slot` by the player view. */
  readonly previewOverlay: HTMLImageElement;
  private previewSrc: string | null = null;
  private readonly transportPlay: HTMLButtonElement;
  private readonly hintEl: HTMLElement;
  private readonly progress: HTMLElement;
  private readonly progressFill: HTMLElement;
  private readonly progressText: HTMLElement;
  private readonly progressCancel: HTMLButtonElement;
  private readonly notice: HTMLElement;
  private readonly noticeText: HTMLElement;
  private readonly noticePlay: HTMLButtonElement;
  private readonly noticeClose: HTMLButtonElement;
  private noticeTimer = 0;
  private exporting = false;
  private canUndo = false;
  private canRedo = false;
  private exportable = false;
  private savedPath: string | null = null;
  private savedShown = false;
  private readonly markers: HTMLElement;
  private readonly cuts: HTMLElement;
  private duration = 1;
  private dragHandle: "start" | "end" | null = null;
  private scrubbing = false;
  private lastFrames: string[] = [];
  private framesLoading = false;
  private rulerDuration = -1;
  private selRangeEl: HTMLElement | null = null;
  private selLengthEl: HTMLElement | null = null;

  constructor(private readonly callbacks: EditorViewCallbacks) {
    this.header = el("div", "edit-header");
    this.header.hidden = true;
    this.backBtn = document.createElement("button");
    this.backBtn.type = "button";
    this.backBtn.className = "edit-back";
    this.backBtn.setAttribute("aria-label", "Back to player (Esc)");
    this.backBtn.title = "Back to player (Esc)";
    this.backBtn.innerHTML = icon("back");
    this.backBtn.addEventListener("click", () => this.callbacks.onBack());
    const badge = el("div", "edit-badge");
    badge.innerHTML = `${icon("scissors")}<span>Edit</span>`;
    const beta = el("span", "edit-beta");
    beta.textContent = "Beta";
    beta.title = "Edit is in Beta";
    this.nameEl = el("div", "edit-filename");
    this.nameEl.dir = "auto";
    const spacer = el("div", "edit-spacer");
    this.undoBtn = document.createElement("button");
    this.undoBtn.type = "button";
    this.undoBtn.className = "edit-pill edit-ghost";
    this.undoBtn.setAttribute("aria-label", "Undo (Ctrl+Z)");
    this.undoBtn.title = "Undo (Ctrl+Z)";
    this.undoBtn.innerHTML = `${icon("undo")}<span>Undo</span>`;
    this.undoBtn.addEventListener("click", () => {
      if (this.exporting) return;
      this.hideSaved();
      this.callbacks.onUndo();
    });
    this.redoBtn = document.createElement("button");
    this.redoBtn.type = "button";
    this.redoBtn.className = "edit-redo";
    this.redoBtn.setAttribute("aria-label", "Redo (Ctrl+Shift+Z)");
    this.redoBtn.title = "Redo (Ctrl+Shift+Z)";
    this.redoBtn.innerHTML = icon("redo");
    this.redoBtn.addEventListener("click", () => {
      if (this.exporting) return;
      this.hideSaved();
      this.callbacks.onRedo();
    });
    this.exportBtn = document.createElement("button");
    this.exportBtn.type = "button";
    this.exportBtn.className = "edit-pill edit-export";
    this.exportBtn.setAttribute("aria-label", "Export clip");
    this.exportBtn.innerHTML = `${icon("download")}<span>Export clip</span>`;
    this.exportBtn.addEventListener("click", () => {
      if (this.exporting) return;
      this.callbacks.onExport("precise");
    });
    this.header.append(
      this.backBtn,
      badge,
      beta,
      this.nameEl,
      spacer,
      this.undoBtn,
      this.redoBtn,
      this.exportBtn,
    );

    this.panel = el("div", "edit-panel");
    this.panel.hidden = true;

    const toolsRow = el("div", "edit-tools");
    const trim = toolButton("trim", "trim", "Trim", "T", "Trim (T): keep only the selected part");
    const split = toolButton("split", "scissors", "Split", "S", "Split (S): mark the playhead");
    const del = toolButton(
      "delete",
      "trash",
      "Delete part",
      "Del",
      "Delete part (Del): remove the part between the handles",
    );
    const sep = el("div", "edit-sep");
    this.tools = { trim, split, delete: del };
    for (const tool of [trim, split, del] as const) {
      tool.addEventListener("click", () => {
        if (this.exporting) return;
        this.hideSaved();
        this.callbacks.onTool(tool.dataset.tool as EditTool);
      });
    }
    this.selInfo = el("div", "edit-selinfo");
    const guide = el("div", "edit-guide");
    guide.textContent = "Move the handles to choose a part. Trim keeps it. Delete part removes it.";
    toolsRow.append(trim, split, del);
    if (SHOW_FUTURE_TOOLS) {
      toolsRow.append(
        sep,
        disabledTool("crop", "Crop"),
        disabledTool("rotate", "Rotate"),
        disabledTool("audio", "Audio"),
        disabledTool("speed", "Speed"),
      );
    }
    toolsRow.append(guide, this.selInfo);

    const timeline = el("div", "edit-timeline");
    this.strip = el("div", "edit-strip");
    this.frames = el("div", "edit-frames");
    this.stripLoading = el("div", "edit-strip-loading");
    this.stripLoading.textContent = "Loading preview…";
    this.stripLoading.hidden = true;
    this.stripLoading.setAttribute("role", "status");
    this.dimLeft = el("div", "edit-dim edit-dim-left");
    this.dimRight = el("div", "edit-dim edit-dim-right");
    this.selBox = el("div", "edit-sel");
    this.markers = el("div", "edit-markers");
    this.cuts = el("div", "edit-cuts");
    this.handleLeft = el("div", "edit-handle edit-handle-left");
    this.handleLeft.tabIndex = 0;
    this.handleLeft.setAttribute("role", "slider");
    this.handleLeft.setAttribute("aria-label", "Selection start");
    this.handleLeft.innerHTML = "<i></i>";
    this.handleRight = el("div", "edit-handle edit-handle-right");
    this.handleRight.tabIndex = 0;
    this.handleRight.setAttribute("role", "slider");
    this.handleRight.setAttribute("aria-label", "Selection end");
    this.handleRight.innerHTML = "<i></i>";
    this.tipLeft = el("div", "edit-tip");
    this.tipRight = el("div", "edit-tip");
    this.playhead = el("div", "edit-playhead");
    this.strip.append(this.frames, this.stripLoading, this.dimLeft, this.dimRight);
    timeline.append(this.strip, this.markers, this.cuts, this.selBox);
    timeline.append(this.handleLeft, this.handleRight, this.tipLeft, this.tipRight, this.playhead);
    this.bindPointer(timeline);

    this.ruler = el("div", "edit-ruler");

    const transport = el("div", "edit-transport");
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "edit-tbtn";
    prevBtn.setAttribute("aria-label", "Jump to selection start");
    prevBtn.innerHTML = icon("prev");
    prevBtn.addEventListener("click", () => this.callbacks.onTransport("start"));
    this.transportPlay = document.createElement("button");
    this.transportPlay.type = "button";
    this.transportPlay.className = "edit-tbtn";
    this.transportPlay.setAttribute("aria-label", "Play (Space)");
    this.transportPlay.innerHTML = icon("play");
    this.transportPlay.addEventListener("click", () => this.callbacks.onTransport("toggle"));
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "edit-tbtn";
    nextBtn.setAttribute("aria-label", "Jump to selection end");
    nextBtn.innerHTML = icon("next");
    nextBtn.addEventListener("click", () => this.callbacks.onTransport("end"));
    this.timeEl = el("span", "edit-time");
    this.removedLabel = el("span", "edit-removed-label");
    this.removedLabel.textContent = "This part is removed from the clip";
    this.removedLabel.hidden = true;
    transport.append(prevBtn, this.transportPlay, nextBtn, this.timeEl, this.removedLabel);

    this.hintEl = el("div", "edit-hint");
    this.hintEl.textContent = "Original file is never changed";

    this.notice = el("div", "edit-notice");
    this.notice.hidden = true;
    this.notice.setAttribute("role", "status");
    this.noticeText = el("span", "edit-notice-text");
    this.noticePlay = document.createElement("button");
    this.noticePlay.type = "button";
    this.noticePlay.className = "edit-notice-play";
    this.noticePlay.textContent = "Play clip";
    this.noticePlay.hidden = true;
    this.noticePlay.addEventListener("click", () => {
      const path = this.savedPath;
      this.hideSaved();
      if (path) this.callbacks.onPlaySaved?.(path);
    });
    this.noticeClose = document.createElement("button");
    this.noticeClose.type = "button";
    this.noticeClose.className = "edit-notice-close";
    this.noticeClose.textContent = "Close";
    this.noticeClose.setAttribute("aria-label", "Close message");
    this.noticeClose.hidden = true;
    this.noticeClose.addEventListener("click", () => this.hideSaved());
    this.notice.append(this.noticeText, this.noticePlay, this.noticeClose);

    this.stageTime = el("div", "edit-stage-time");

    this.previewOverlay = el("img", "edit-preview-overlay");
    this.previewOverlay.alt = "";
    this.previewOverlay.draggable = false;
    this.previewOverlay.hidden = true;

    this.progress = el("div", "edit-progress");
    this.progress.hidden = true;
    this.progressFill = el("div", "edit-progress-fill");
    const bar = el("div", "edit-progress-bar");
    bar.append(this.progressFill);
    this.progressText = el("span");
    this.progressText.textContent = "Exporting clip…";
    this.progressCancel = document.createElement("button");
    this.progressCancel.type = "button";
    this.progressCancel.className = "edit-cancel";
    this.progressCancel.textContent = "Cancel";
    this.progressCancel.addEventListener("click", () => this.callbacks.onCancelExport());
    this.progress.append(this.progressText, bar, this.progressCancel);

    this.panel.append(
      toolsRow,
      timeline,
      this.ruler,
      transport,
      this.hintEl,
      this.notice,
      this.progress,
    );
  }

  /** Short-lived note above the timeline, e.g. refused edits. */
  notify(text: string): void {
    this.savedPath = null;
    this.savedShown = false;
    this.noticeText.textContent = text;
    this.noticePlay.hidden = true;
    this.noticeClose.hidden = true;
    this.notice.hidden = false;
    window.clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => {
      this.notice.hidden = true;
    }, 3200);
  }

  /**
   * Persistent "Saved …" note: stays until the user closes it, starts
   * another action, or plays the saved clip. There is no opener/reveal
   * dependency in the project, so no "Show in folder" button is offered.
   */
  showSaved(filename: string, outputPath: string | null): void {
    window.clearTimeout(this.noticeTimer);
    this.savedPath = outputPath;
    this.savedShown = true;
    this.noticeText.textContent = `Saved ${filename}`;
    this.noticePlay.hidden = !outputPath;
    this.noticePlay.disabled = !outputPath;
    this.noticeClose.hidden = false;
    this.notice.hidden = false;
  }

  hideSaved(): void {
    if (!this.savedShown) return;
    this.savedPath = null;
    this.savedShown = false;
    this.noticePlay.hidden = true;
    this.noticeClose.hidden = true;
    this.notice.hidden = true;
  }

  setProgress(running: boolean, percent: number): void {
    this.exporting = running;
    if (running) {
      this.hideSaved();
      window.clearTimeout(this.noticeTimer);
    } else {
      this.hideSaved();
    }
    this.progress.hidden = !running;
    this.progressFill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
    this.progressText.textContent =
      percent >= 100 ? "Exporting clip… Finishing…" : `Exporting clip… ${Math.floor(percent)}%`;
    this.applyExportingState();
  }

  private applyExportingState(): void {
    for (const button of Object.values(this.tools)) {
      button.disabled = this.exporting;
    }
    this.undoBtn.disabled = this.exporting || !this.canUndo;
    this.redoBtn.disabled = this.exporting || !this.canRedo;
    this.undoBtn.classList.toggle("is-disabled", this.undoBtn.disabled);
    this.redoBtn.classList.toggle("is-disabled", this.redoBtn.disabled);
    this.exportBtn.disabled = this.exporting || !this.exportable;
    this.exportBtn.classList.toggle("is-disabled", this.exportBtn.disabled);
    for (const handle of [this.handleLeft, this.handleRight]) {
      handle.classList.toggle("is-disabled", this.exporting);
      handle.setAttribute("aria-disabled", String(this.exporting));
      handle.tabIndex = this.exporting ? -1 : 0;
    }
  }

  setFilename(name: string): void {
    this.nameEl.textContent = name;
  }

  setUndoRedo(canUndo: boolean, canRedo: boolean): void {
    this.canUndo = canUndo;
    this.canRedo = canRedo;
    this.applyExportingState();
  }

  setFrames(frames: string[]): void {
    if (frames === this.lastFrames) {
      this.paintStripLoading();
      return;
    }
    this.lastFrames = frames;
    if (frames.length > 0) this.framesLoading = false;
    this.frames.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const data of frames) {
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.draggable = false;
      img.src = `data:image/jpeg;base64,${data}`;
      fragment.append(img);
    }
    this.frames.append(fragment);
    this.paintStripLoading();
  }

  /**
   * Shows the strip's loading state only while no frames are on screen
   * yet, so a cached strip never flashes it on re-entry and a failed
   * load (which clears it) leaves the plain strip behind.
   */
  setFilmstripLoading(loading: boolean): void {
    this.framesLoading = loading;
    this.paintStripLoading();
  }

  private paintStripLoading(): void {
    const show = this.framesLoading && this.lastFrames.length === 0;
    this.stripLoading.hidden = !show;
    this.strip.classList.toggle("is-loading", show);
    this.strip.setAttribute("aria-busy", String(show));
  }

  /** Shows one drag preview picture; same-src calls are free. */
  showDragPreview(src: string): void {
    if (this.previewSrc !== src) {
      this.previewSrc = src;
      this.previewOverlay.src = src;
    }
    this.previewOverlay.hidden = false;
  }

  hideDragPreview(): void {
    this.previewOverlay.hidden = true;
  }

  get dragPreviewVisible(): boolean {
    return !this.previewOverlay.hidden;
  }

  /**
   * One-shot `seeked` listener on the video sharing the overlay's slot.
   * Returns an unsubscribe function; without a video it never fires.
   */
  onVideoSeeked(listener: () => void): () => void {
    const video = this.previewOverlay.parentElement?.querySelector("video");
    if (!video) return () => {};
    const handler = () => {
      video.removeEventListener("seeked", handler);
      listener();
    };
    video.addEventListener("seeked", handler);
    return () => video.removeEventListener("seeked", handler);
  }

  setDuration(duration: number): void {
    this.duration = duration > 0 ? duration : 1;
  }

  /**
   * Cheap drag update: handles, labels, playhead and readouts move on every
   * pointer move, without rebuilding markers, cuts or the player view.
   * The playhead line therefore follows the mouse with no lag, while the
   * (throttled) video preview catches up once per animation frame.
   */
  updateDrag(state: EditorState, duration: number): void {
    this.setDuration(duration);
    const { hours } = this.paintHandles(state, duration);
    this.removedLabel.hidden = !isRemovedTime(state, duration);
    const span = exportedSpan(state);
    const total = exportedDuration(state);
    const rangeText = span
      ? `${formatClock(span.start, hours)} → ${formatClock(span.end, hours)}`
      : "—";
    if (this.selRangeEl && this.selLengthEl && this.selInfo.contains(this.selRangeEl)) {
      this.selRangeEl.textContent = rangeText;
      this.selLengthEl.textContent = formatSpan(total, hours);
    } else {
      this.selInfo.textContent = `Selection ${rangeText} · clip length ${formatSpan(total, hours)}`;
    }
    this.paintExportable(total, span);
    this.timeEl.textContent = `${formatClockTenths(state.playhead, hours)} / ${formatClock(duration, hours)}`;
    this.stageTime.textContent = this.timeEl.textContent;
  }

  /** Positions the handles, their labels and the playhead; styles and text only. */
  private paintHandles(
    state: EditorState,
    duration: number,
  ): { hours: boolean; ratio: (time: number) => number; stripWidth: number } {
    const safe = this.duration;
    const ratio = (time: number) => (Math.min(Math.max(time, 0), duration) / safe) * 100;
    const { start, end } = state.selection;
    // Outside the selection and deleted ranges stay dimmed.
    this.dimLeft.style.width = `${ratio(start)}%`;
    this.dimRight.style.width = `${100 - ratio(end)}%`;
    this.selBox.style.left = `${ratio(start)}%`;
    this.selBox.style.right = `${100 - ratio(end)}%`;
    this.handleLeft.style.left = `calc(${ratio(start)}% - 7px)`;
    this.handleRight.style.left = `calc(${ratio(end)}% - 7px)`;
    const hours = duration >= 3600;
    const startText = formatClockTenths(start, hours);
    const endText = formatClockTenths(end, hours);
    const stripWidth = this.strip.getBoundingClientRect().width;
    const mergedTips = handleLabelsWouldCollide(start, end, duration, stripWidth);
    this.tipLeft.classList.toggle("is-merged", mergedTips);
    this.tipLeft.textContent = mergedTips ? `${startText} → ${endText}` : startText;
    this.tipLeft.style.left = mergedTips ? `${ratio((start + end) / 2)}%` : `${ratio(start)}%`;
    this.tipRight.textContent = endText;
    this.tipRight.style.left = `${ratio(end)}%`;
    this.tipRight.hidden = mergedTips;
    this.handleLeft.setAttribute("aria-valuemin", "0");
    this.handleLeft.setAttribute("aria-valuemax", String(duration));
    this.handleLeft.setAttribute("aria-valuenow", String(start));
    this.handleLeft.setAttribute("aria-valuetext", startText);
    this.handleRight.setAttribute("aria-valuemin", "0");
    this.handleRight.setAttribute("aria-valuemax", String(duration));
    this.handleRight.setAttribute("aria-valuenow", String(end));
    this.handleRight.setAttribute("aria-valuetext", endText);
    this.playhead.style.left = `${ratio(state.playhead)}%`;
    return { hours, ratio, stripWidth };
  }

  /** Nothing to export disables the Export clip pill (also while exporting). */
  private paintExportable(total: number, span: TimeSelection | null): void {
    const exportable = total >= MIN_SELECTION - 1e-9 && span != null;
    this.exportable = exportable;
    this.exportBtn.disabled = !exportable || this.exporting;
    this.exportBtn.classList.toggle("is-disabled", this.exportBtn.disabled);
    this.exportBtn.title = this.exporting
      ? "Export is running"
      : exportable
        ? "Export clip"
        : "Nothing would be left to export";
    this.exportBtn.setAttribute(
      "aria-label",
      this.exporting
        ? "Export is running"
        : exportable
          ? "Export clip"
          : "Nothing would be left to export",
    );
  }

  render(state: EditorState, playing: boolean, duration: number): void {
    this.setDuration(duration);
    const { hours, ratio, stripWidth } = this.paintHandles(state, duration);
    // Split markers: thin white ticks.
    this.markers.replaceChildren();
    for (const mark of state.splits) {
      const tick = el("div", "edit-tick");
      tick.style.left = `${ratio(mark)}%`;
      this.markers.append(tick);
    }
    // Every range the export leaves out gets the same strong dark wash
    // over the whole timeline (the dims outside the handles use the same
    // wash), so a Trim shows the outside parts as removed. A gap between
    // two kept ranges is a deleted middle: it also gets the red mark,
    // with a "Removed" label when the gap is at least 70 px wide.
    this.cuts.replaceChildren();
    const keptRangesSorted = [...state.kept].sort((a, b) => a.start - b.start);
    for (const gap of deletedGaps(state.kept, { start: 0, end: duration })) {
      const wash = el("div", "edit-cut");
      wash.style.left = `${ratio(gap.start)}%`;
      wash.style.width = `${Math.max(0, ratio(gap.end) - ratio(gap.start))}%`;
      const isDeletedMiddle =
        keptRangesSorted.some((range) => range.end <= gap.start + 1e-9) &&
        keptRangesSorted.some((range) => range.start >= gap.end - 1e-9);
      if (isDeletedMiddle) {
        wash.classList.add("edit-cut-deleted");
        const gapWidth = ((ratio(gap.end) - ratio(gap.start)) / 100) * stripWidth;
        if (stripWidth <= 0 || gapWidth >= 70) {
          const label = el("span", "edit-cut-label");
          label.textContent = "Removed";
          wash.append(label);
        }
      }
      this.cuts.append(wash);
    }
    this.removedLabel.hidden = !isRemovedTime(state, duration);
    const span = exportedSpan(state);
    const total = exportedDuration(state);
    // The readout describes what will be exported: the first and last
    // kept moments and the total kept duration, regardless of where the
    // handles (the working area) currently sit.
    const rangeText = span
      ? `${formatClock(span.start, hours)} → ${formatClock(span.end, hours)}`
      : "—";
    this.selInfo.innerHTML = "";
    const label = document.createElement("span");
    label.textContent = "Selection ";
    const range = document.createElement("b");
    range.textContent = rangeText;
    const dot = document.createElement("span");
    dot.textContent = " · clip length ";
    const length = document.createElement("b");
    length.textContent = formatSpan(total, hours);
    this.selRangeEl = range;
    this.selLengthEl = length;
    this.selInfo.append(label, range, dot, length);
    this.hintEl.textContent =
      state.splits.length > 0
        ? "Double-click a piece to select it · Original file is never changed"
        : "Original file is never changed";
    this.paintExportable(total, span);
    // Ruler ticks: rebuild whenever the duration changes, so a later
    // video never inherits the previous video's end time.
    if (this.rulerDuration !== duration) {
      this.rulerDuration = duration;
      this.ruler.replaceChildren();
      for (const text of rulerLabels(duration)) {
        const tick = el("span");
        tick.textContent = text;
        this.ruler.append(tick);
      }
    }
    this.timeEl.textContent = `${formatClockTenths(state.playhead, hours)} / ${formatClock(duration, hours)}`;
    this.stageTime.textContent = this.timeEl.textContent;
    this.transportPlay.innerHTML = icon(playing ? "pause" : "play");
    this.transportPlay.setAttribute("aria-label", playing ? "Pause (Space)" : "Play (Space)");
  }

  private ratioFromEvent(event: PointerEvent, box: DOMRect): number {
    if (box.width <= 0) return 0;
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
  }

  private bindPointer(timeline: HTMLElement): void {
    const toTime = (event: PointerEvent, node: HTMLElement, duration: number): number => {
      const box = node.getBoundingClientRect();
      return this.ratioFromEvent(event, box) * duration;
    };
    const handleDown = (which: "start" | "end") => (event: PointerEvent) => {
      if (this.exporting || event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      this.dragHandle = which;
      (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
      this.callbacks.onHandle(which, toTime(event, this.strip, this.duration), false);
    };
    this.handleLeft.addEventListener("pointerdown", handleDown("start"));
    this.handleRight.addEventListener("pointerdown", handleDown("end"));
    this.handleLeft.addEventListener("keydown", (event) => this.nudgeHandle(event, "start"));
    this.handleRight.addEventListener("keydown", (event) => this.nudgeHandle(event, "end"));

    this.strip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      this.scrubbing = true;
      this.strip.setPointerCapture(event.pointerId);
      this.callbacks.onSeek(toTime(event, this.strip, this.duration), false);
    });
    this.strip.addEventListener("pointermove", (event) => {
      if (!this.scrubbing || (event.buttons & 1) === 0) return;
      this.callbacks.onSeek(toTime(event, this.strip, this.duration), false);
    });
    const finishStrip = (event: PointerEvent) => {
      if (!this.scrubbing) return;
      this.scrubbing = false;
      this.callbacks.onSeek(toTime(event, this.strip, this.duration), true);
    };
    this.strip.addEventListener("pointerup", finishStrip);
    this.strip.addEventListener("pointercancel", finishStrip);

    timeline.addEventListener("dblclick", (event) => {
      if (this.exporting) return;
      if ((event.target as HTMLElement).closest?.(".edit-handle")) return;
      const node = this.strip.getBoundingClientRect().width > 0 ? this.strip : timeline;
      this.callbacks.onSelectPiece?.(toTime(event as unknown as PointerEvent, node, this.duration));
    });

    timeline.addEventListener("pointermove", (event) => {
      if (!this.dragHandle || (event.buttons & 1) === 0) return;
      this.callbacks.onHandle(this.dragHandle, toTime(event, this.strip, this.duration), false);
    });
    const finishHandle = (event: PointerEvent) => {
      if (!this.dragHandle) return;
      const which = this.dragHandle;
      this.dragHandle = null;
      this.callbacks.onHandle(which, toTime(event, this.strip, this.duration), true);
    };
    timeline.addEventListener("pointerup", finishHandle);
    timeline.addEventListener("pointercancel", () => {
      if (!this.dragHandle) return;
      const which = this.dragHandle;
      this.dragHandle = null;
      this.callbacks.onCancelHandle?.(which);
    });
  }

  private nudgeHandle(event: KeyboardEvent, which: "start" | "end"): void {
    if (this.exporting) return;
    const step = event.shiftKey ? 1 : MIN_SELECTION;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    const current = Number(
      (which === "start" ? this.handleLeft : this.handleRight).getAttribute("aria-valuenow") ?? "0",
    );
    const delta = event.key === "ArrowLeft" ? -step : step;
    this.callbacks.onHandle(which, current + delta, true);
  }
}

/** Gaps inside the selection that the export skips: holes between kept ranges. */
function deletedGaps(kept: Segment[], selection: TimeSelection): Segment[] {
  const start = Math.min(selection.start, selection.end);
  const stop = Math.max(selection.start, selection.end);
  const gaps: Segment[] = [];
  let cursor = start;
  for (const range of [...kept].sort((a, b) => a.start - b.start)) {
    if (range.end <= start || range.start >= stop) continue;
    if (range.start > cursor) gaps.push({ start: cursor, end: Math.min(range.start, stop) });
    cursor = Math.max(cursor, Math.min(range.end, stop));
    if (cursor >= stop) break;
  }
  if (cursor < stop) gaps.push({ start: cursor, end: stop });
  return gaps.filter((gap) => gap.end - gap.start > 1e-9);
}

/** True while the playhead sits in a range the export leaves out. */
function isRemovedTime(state: EditorState, duration: number): boolean {
  if (!Number.isFinite(state.playhead) || duration <= 0) return false;
  const gaps: Segment[] = [];
  let cursor = 0;
  for (const range of exportedRanges(state)) {
    if (range.start > cursor) gaps.push({ start: cursor, end: Math.min(range.start, duration) });
    cursor = Math.max(cursor, range.end);
    if (cursor >= duration) break;
  }
  if (cursor < duration) gaps.push({ start: cursor, end: duration });
  // The very end of the file belongs to the range that ends there, so a
  // playhead parked at the last kept moment is not "removed".
  if (state.playhead >= duration) return gaps.some((gap) => gap.end >= duration - 1e-9);
  return gaps.some((gap) => state.playhead >= gap.start && state.playhead < gap.end);
}
