/**
 * Edit mode glue: entering and leaving, the model and its history, the
 * play-only-exported-ranges rule, filmstrip frames, and export progress.
 *
 * Leaving while an export runs is blocked until it finishes or is canceled:
 * cancel stays explicit, and the progress pill never loses its panel.
 *
 * Dragging a handle or scrubbing the strip only paints the editor on each
 * pointer move. The video preview is sought at most once per animation
 * frame, never while the previous seek is still landing (with a safety
 * limit so a seek that never lands cannot stall previews forever), and
 * the resume position is saved once by the final exact seek on release.
 * A drag pauses playback once when it starts, so playback never fights
 * backward seeks, and restores the pre-drag play state on release or
 * cancellation, jumping back into an exported range first when needed.
 *
 * Entering and leaving Edit keep the play/pause state untouched. The last
 * filmstrip per video is remembered here, so re-entering Edit on the same
 * video paints it at once instead of clearing the strip and waiting for
 * the backend (whose own cache stays untouched). While a first strip is
 * still loading and none is shown, the strip shows its loading state;
 * a failed load just clears that state and leaves editing usable.
 *
 * After the filmstrip settles, small preview frames load in the
 * background (remembered per video like the strip). While they are
 * available a drag shows the nearest one in an overlay instead of
 * seeking the video on every move; the release still makes one exact
 * seek, and the overlay stays until that seek lands (or a safety
 * timeout). Without them, drags keep the coalesced preview seeks above.
 */

import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { PlayerController } from "../player/controller";
import type { PlayerState } from "../player/state";
import * as desktop from "../platform/tauri";
import {
  MIN_SELECTION,
  EditorHistory,
  createEditorState,
  deleteSelection,
  effectiveRanges,
  exportedDuration,
  exportedSpan,
  isEffectiveTime,
  normalizeSelection,
  selectPieceAt,
  setHandle,
  splitAtPlayhead,
  trimSelection,
  type EditorState,
  type Segment,
  type TimeSelection,
} from "./model";
import type { EditorView, EditTool } from "./view";

export interface EditorHost {
  player: PlayerController;
  view: EditorView;
  isNative: boolean;
  onState(state: PlayerState): void;
}

interface Session {
  videoId: string;
  path: string | null;
  state: EditorState;
  history: EditorHistory;
}

/** The last filmstrip fetched for one video, kept for instant re-entry. */
interface FilmstripCacheEntry {
  frames: string[];
  count: number;
  path: string | null;
  duration: number;
}

/** Preview frames for one video, as data URLs, `interval` seconds apart. */
interface PreviewFramesCacheEntry {
  frames: string[];
  interval: number;
  path: string | null;
  duration: number;
}

interface ExportEvent {
  jobId: string;
  percent: number;
  state: "running" | "done" | "canceled" | "error";
  outputPath?: string | null;
  message?: string | null;
}

/** Frames across the strip; wider windows ask for a few more. */
export function filmstripCount(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 16;
  if (width < 760) return 12;
  if (width > 1400) return 24;
  return 16;
}

/** Longest a preview may wait for a seek to land before going anyway. */
const PREVIEW_SEEK_SAFETY_MS = 400;
/** The same safety limit in frames, in case the clock never advances. */
const PREVIEW_SEEK_SAFETY_FRAMES = 25;
/** Previews this close to the current (or in-flight) time are useless. */
const PREVIEW_CLOSE_SECONDS = 0.04;
/** Longest the drag overlay waits for the final seek to land. */
const PREVIEW_HIDE_TIMEOUT_MS = 700;

export class EditorController {
  private session: Session | null = null;
  private editing = false;
  private exporting: string | null = null;
  private unlisten: UnlistenFn | null = null;
  private raf = 0;
  private lastSeen = "";
  /** Last filmstrip per video id, for showing at once on re-entry. */
  private readonly filmstripCache = new Map<string, FilmstripCacheEntry>();
  /** Backend strip requests already running, keyed like the cache entry. */
  private readonly filmstripRequests = new Map<string, Promise<string[]>>();
  /** Last preview frames per video id, for showing at once on re-entry. */
  private readonly previewFramesCache = new Map<string, PreviewFramesCacheEntry>();
  /** Backend preview requests already running, keyed like the cache entry. */
  private readonly previewFramesRequests = new Map<
    string,
    Promise<PreviewFramesCacheEntry | null>
  >();
  /** Frame index currently in the drag overlay, or null when it is hidden. */
  private previewIndex: number | null = null;
  private previewShowing = false;
  private previewHideTimer: number | null = null;
  private previewHideRaf = 0;
  private previewSeekedOff: (() => void) | null = null;
  private dragCommit: (() => void) | null = null;
  private dragStart: TimeSelection | null = null;
  /** Latest preview time waiting for its animation frame, if any. */
  private previewTime: number | null = null;
  private previewRaf = 0;
  /** When the pending preview was first queued, for the safety limit. */
  private previewQueuedAt: number | null = null;
  /** Frames the pending preview has waited for a seek to land. */
  private previewBlockedFrames = 0;
  /** Time the last issued preview seek is heading for, while it lands. */
  private previewTarget: number | null = null;
  /** A strip scrub is between its pointerdown and its release. */
  private scrubbing = false;
  /**
   * Play state from before the active drag, or null outside a drag.
   * Set once by the first move of a drag; that drag pauses the video,
   * and its end (release, cancel, leave, video change) restores it.
   */
  private dragWasPlaying: boolean | null = null;

  constructor(private readonly host: EditorHost) {}

  get isEditing(): boolean {
    return this.editing;
  }

  get isExporting(): boolean {
    return this.exporting != null;
  }

  /** Edit is for a loaded video with a real duration, never for Home. */
  canEnter(state: PlayerState): boolean {
    if (this.editing || !this.host.isNative) return false;
    if (state.phase !== "ready") return false;
    return Number.isFinite(state.duration) && state.duration > 0;
  }

  activeVideoId(): string | null {
    return this.session?.videoId ?? null;
  }

  async enter(
    videoId: string,
    path: string | null,
    filename: string,
    state: PlayerState,
  ): Promise<boolean> {
    if (!this.canEnter(state) || this.exporting != null) return false;
    if (this.session?.videoId !== videoId) {
      this.session = {
        videoId,
        path,
        state: createEditorState(state.duration),
        history: new EditorHistory(),
      };
    }
    const session = this.session;
    if (session.videoId !== videoId) return false;
    session.path = path;
    // A replaced file (same id, new duration) restarts the edit.
    if (Math.abs(session.state.duration - state.duration) > 1e-6) {
      session.state = createEditorState(state.duration);
      session.history = new EditorHistory();
    }
    this.editing = true;
    this.hideDragPreview();
    session.state.playhead = state.currentTime;
    this.host.view.setFilename(filename);
    this.host.view.setUndoRedo(session.history.canUndo, session.history.canRedo);
    const cached = this.cachedFilmstrip(session.videoId, session.path, state.duration);
    if (cached) {
      this.host.view.setFrames(cached.frames);
      this.host.view.setFilmstripLoading(false);
    } else {
      this.host.view.setFrames([]);
      this.host.view.setFilmstripLoading(session.path != null);
    }
    this.sync();
    this.watch();
    void this.loadFrames();
    return true;
  }

  /** Leaving keeps the pause/play state as it is; blocked during export. */
  requestLeave(): boolean {
    if (!this.editing) return true;
    if (this.exporting != null) {
      this.host.view.notify("Export is running — cancel it first.");
      return false;
    }
    // Leaving mid-drag cancels it: never leave the video paused by us.
    this.hideDragPreview();
    this.restoreDragPlayback();
    this.editing = false;
    this.dragCommit = null;
    this.dragStart = null;
    this.scrubbing = false;
    this.cancelPreview();
    this.stopWatching();
    this.host.view.setProgress(false, 0);
    this.host.view.setFilmstripLoading(false);
    this.sync();
    return true;
  }

  /** A new video resets the remembered edit (exports keep their own file). */
  noteVideoChanged(): void {
    if (this.exporting != null) return;
    // A video change cancels any drag: restore its pre-drag play state
    // (with the still-current session's ranges) before dropping it.
    this.hideDragPreview();
    this.restoreDragPlayback();
    this.dragCommit = null;
    this.dragStart = null;
    this.scrubbing = false;
    this.cancelPreview();
    this.session = null;
    if (this.editing) {
      this.editing = false;
      this.stopWatching();
      this.sync();
    }
  }

  setTool(tool: EditTool): void {
    if (this.exporting != null) return;
    this.host.view.hideSaved();
    if (!this.editing || !this.session) return;
    if (tool === "trim") this.applyTrim();
    else if (tool === "split") this.applySplit();
    else this.applyDelete();
    this.sync();
  }

  applyTrim(): void {
    if (!this.editing || !this.session || this.exporting != null) return;
    const commit = this.session.history.checkpoint(this.session.state);
    const changed = trimSelection(this.session.state);
    commit();
    if (!changed)
      this.host.view.notify(
        "Nothing to trim: everything outside the selection is already removed.",
      );
    this.afterEdit();
  }

  applySplit(): void {
    if (!this.editing || !this.session || this.exporting != null) return;
    const commit = this.session.history.checkpoint(this.session.state);
    const split = splitAtPlayhead(this.session.state);
    commit();
    if (!split) this.host.view.notify("Split needs the playhead inside kept footage.");
    this.afterEdit();
  }

  applyDelete(): void {
    if (!this.editing || !this.session || this.exporting != null) return;
    const commit = this.session.history.checkpoint(this.session.state);
    const result = deleteSelection(this.session.state);
    commit();
    if (!result.ok) this.host.view.notify(result.notice ?? "Couldn't delete that part.");
    this.afterEdit();
  }

  undo(): void {
    if (!this.editing || !this.session || this.exporting != null) return;
    this.host.view.hideSaved();
    if (this.session.history.undo(this.session.state)) this.afterEdit();
  }

  redo(): void {
    if (!this.editing || !this.session || this.exporting != null) return;
    this.host.view.hideSaved();
    if (this.session.history.redo(this.session.state)) this.afterEdit();
  }

  /**
   * Strip clicks and scrubs move the playhead. Moves (`done` false) only
   * paint the editor and queue a throttled preview; the release (`done`
   * true) makes one final exact seek, which saves the resume position.
   * A call with no `done` from an older caller is a finished seek.
   */
  seek(time: number, done = true): void {
    if (!this.editing || !this.session) return;
    if (done) {
      this.scrubbing = false;
      this.cancelPreview();
      this.session.state.playhead = time;
      this.prepareDragPreviewHide(time);
      this.host.player.seekTo(time, false);
      this.restoreDragPlayback();
      this.sync();
      return;
    }
    this.beginDrag();
    this.scrubbing = true;
    this.session.state.playhead = time;
    this.host.view.updateDrag(this.session.state, this.session.state.duration);
    this.queueOrShowDragPreview(time);
  }

  /** Double-click on the filmstrip: move both handles to that piece. */
  selectPiece(time: number): void {
    if (!this.editing || !this.session || this.exporting != null) return;
    this.host.view.hideSaved();
    const commit = this.session.history.checkpoint(this.session.state);
    selectPieceAt(this.session.state, time);
    commit();
    this.afterEdit();
  }

  /** Alias for {@link selectPiece}. */
  selectPieceAt(time: number): void {
    this.selectPiece(time);
  }

  /** Handle drags preview live and commit once; the video follows the grip. */
  handle(which: "start" | "end", time: number, done: boolean): void {
    if (!this.editing || !this.session || this.exporting != null) return;
    this.host.view.hideSaved();
    if (done) {
      // Keyboard nudges arrive as a lone `done`: they commit without
      // seeking, exactly as before. A mouse drag ends with one final
      // exact seek to the grip, which saves the resume position once.
      const wasDragging = this.dragCommit != null;
      if (this.dragCommit) {
        const commit = this.dragCommit;
        this.dragCommit = null;
        this.dragStart = null;
        setHandle(this.session.state, which, time);
        commit();
      } else {
        const commit = this.session.history.checkpoint(this.session.state);
        setHandle(this.session.state, which, time);
        commit();
      }
      if (wasDragging) {
        this.cancelPreview();
        this.session.state.playhead = this.session.state.selection[which];
        this.prepareDragPreviewHide(this.session.state.selection[which]);
        this.host.player.seekTo(this.session.state.selection[which], false);
        this.restoreDragPlayback();
      }
    } else {
      this.beginDrag();
      if (!this.dragCommit) {
        this.dragCommit = this.session.history.checkpoint(this.session.state);
        this.dragStart = { ...this.session.state.selection };
      }
      setHandle(this.session.state, which, time);
      this.session.state.playhead = this.session.state.selection[which];
      // Cheap paint on every move; the video seek waits for its frame.
      this.host.view.updateDrag(this.session.state, this.session.state.duration);
      this.queueOrShowDragPreview(this.session.state.selection[which]);
      return;
    }
    this.afterEdit();
  }

  /** A cancelled drag returns the handles to where the drag began. */
  cancelHandleDrag(which?: "start" | "end"): void {
    this.hideDragPreview();
    this.cancelPreview();
    const commit = this.dragCommit;
    const start = this.dragStart;
    this.dragCommit = null;
    this.dragStart = null;
    if (!commit || !start || !this.session) {
      // No handle state to restore, but a drag that paused playback
      // (for example a scrub) must still hand its play state back.
      this.restoreDragPlayback();
      return;
    }
    this.session.state.selection = normalizeSelection(start, this.session.state.duration);
    if (which && this.editing) this.host.player.seekTo(this.session.state.selection[which], false);
    this.restoreDragPlayback();
    if (this.editing) this.afterEdit();
  }

  /**
   * First move of a strip scrub or handle drag: remember whether the
   * video was playing, and pause it once so playback cannot move the
   * decoder forward while the user drags (often backward). Later moves
   * of the same drag see the remembered state and do nothing.
   */
  private beginDrag(): void {
    if (this.dragWasPlaying != null) return;
    const playing = this.host.player.getState().playing;
    this.dragWasPlaying = playing;
    if (!playing) return;
    const player = this.host.player as PlayerController & { pausePlayback?: unknown };
    if (typeof player.pausePlayback === "function") {
      (player.pausePlayback as () => void).call(player);
    } else {
      // Test doubles and older hosts only know togglePlay; the video is
      // known to be playing here, so toggling pauses it exactly once.
      this.host.player.togglePlay();
    }
  }

  /**
   * End of a drag (release, cancel, leave, video change): clear the
   * remembered state and, only if the video was playing before the
   * drag, resume it. Resuming starts inside exported ranges, reusing
   * the same jump a fresh press of Play makes.
   */
  private restoreDragPlayback(): void {
    const wasPlaying = this.dragWasPlaying;
    this.dragWasPlaying = null;
    if (!wasPlaying) return;
    if (this.session) {
      const state = this.host.player.getState();
      if (!state.playing) this.jumpIntoRange(state.currentTime);
    }
    if (this.host.player.getState().playing) return;
    const player = this.host.player as PlayerController & { resumePlayback?: unknown };
    if (typeof player.resumePlayback === "function") {
      (player.resumePlayback as () => void).call(player);
    } else {
      // Test doubles and older hosts only know togglePlay; the video is
      // known not to be playing here, so toggling resumes it.
      this.host.player.togglePlay();
    }
  }

  /**
   * A drag move with preview frames available shows the nearest frame in
   * the overlay and never seeks the video; without them it falls back to
   * the coalesced preview seek. Index math only: no DOM rebuild per move.
   */
  private queueOrShowDragPreview(time: number): void {
    const entry = this.activePreviewFrames();
    if (entry) {
      this.showDragPreviewFrame(entry, time);
      return;
    }
    this.queuePreview(time);
  }

  /** The remembered preview frames for the current video, if usable. */
  private activePreviewFrames(): PreviewFramesCacheEntry | null {
    if (!this.session) return null;
    return this.cachedPreviewFrames(
      this.session.videoId,
      this.session.path,
      this.session.state.duration,
    );
  }

  private showDragPreviewFrame(entry: PreviewFramesCacheEntry, time: number): void {
    // A pending seek-based preview belongs to the pre-frames behaviour.
    this.cancelPreview();
    this.clearDragPreviewHideWait();
    if (!Number.isFinite(entry.interval) || entry.interval <= 0 || entry.frames.length === 0) {
      return;
    }
    const index = Math.min(entry.frames.length - 1, Math.max(0, Math.round(time / entry.interval)));
    if (this.previewShowing && index === this.previewIndex) return;
    this.previewIndex = index;
    this.previewShowing = true;
    this.host.view.showDragPreview(entry.frames[index]);
  }

  /**
   * Release: keep the overlay up until the final exact seek lands, so the
   * old video frame never flashes. Called before the seek is issued, so a
   * fast `seeked` cannot be missed; a safety timeout covers seeks that
   * never land, and a target already at the current time (where no seek
   * happens) hides on the next animation frame instead.
   */
  private prepareDragPreviewHide(target: number): void {
    if (!this.previewShowing) return;
    this.clearDragPreviewHideWait();
    const current = this.host.player.getState().currentTime;
    if (!this.playerSeeking() && Number.isFinite(current) && Math.abs(current - target) <= 1e-3) {
      this.previewHideRaf = requestAnimationFrame(() => {
        this.previewHideRaf = 0;
        this.hideDragPreview();
      });
      return;
    }
    this.previewSeekedOff = this.host.view.onVideoSeeked(() => this.hideDragPreview());
    this.previewHideTimer = window.setTimeout(() => {
      this.previewHideTimer = null;
      this.hideDragPreview();
    }, PREVIEW_HIDE_TIMEOUT_MS);
  }

  private hideDragPreview(): void {
    this.clearDragPreviewHideWait();
    this.previewShowing = false;
    this.previewIndex = null;
    this.host.view.hideDragPreview();
  }

  private clearDragPreviewHideWait(): void {
    if (this.previewSeekedOff) {
      this.previewSeekedOff();
      this.previewSeekedOff = null;
    }
    if (this.previewHideTimer != null) {
      window.clearTimeout(this.previewHideTimer);
      this.previewHideTimer = null;
    }
    if (this.previewHideRaf) {
      cancelAnimationFrame(this.previewHideRaf);
      this.previewHideRaf = 0;
    }
  }

  /** Remember the latest preview time; at most one seek per frame. */
  private queuePreview(time: number): void {
    if (this.previewTime == null) {
      this.previewQueuedAt = Date.now();
      this.previewBlockedFrames = 0;
    }
    this.previewTime = time;
    this.schedulePreview();
  }

  /** Queue the single preview frame callback, if none is queued yet. */
  private schedulePreview(): void {
    if (this.previewRaf) return;
    this.previewRaf = requestAnimationFrame(() => {
      this.previewRaf = 0;
      this.flushPreview();
    });
  }

  private flushPreview(): void {
    if (this.previewTime == null) return;
    if (!this.editing || !this.session) {
      this.previewTime = null;
      this.previewQueuedAt = null;
      this.previewBlockedFrames = 0;
      return;
    }
    const time = this.previewTime;
    const seeking = this.playerSeeking();
    // A preview within a frame of where the video already is, or of
    // the target it is already seeking to, would only cost a seek to
    // show the same picture: drop it instead of waiting on it.
    const reference =
      seeking && this.previewTarget != null
        ? this.previewTarget
        : this.host.player.getState().currentTime;
    if (Number.isFinite(reference) && Math.abs(time - reference) <= PREVIEW_CLOSE_SECONDS + 1e-9) {
      this.previewTime = null;
      this.previewQueuedAt = null;
      this.previewBlockedFrames = 0;
      return;
    }
    if (seeking) {
      // The previous seek is still landing: seek to the latest time when
      // it finishes instead of piling another seek on top of it. But a
      // seek can fail to land forever (the target equals the current
      // time, the media errors), so past the safety limit the latest
      // preview goes anyway rather than stalling behind it.
      this.previewBlockedFrames += 1;
      const waited = this.previewQueuedAt == null ? 0 : Date.now() - this.previewQueuedAt;
      if (
        waited < PREVIEW_SEEK_SAFETY_MS &&
        this.previewBlockedFrames < PREVIEW_SEEK_SAFETY_FRAMES
      ) {
        this.schedulePreview();
        return;
      }
    }
    this.previewTime = null;
    this.previewQueuedAt = null;
    this.previewBlockedFrames = 0;
    this.previewTarget = time;
    const player = this.host.player as PlayerController & {
      previewSeek?: unknown;
    };
    if (typeof player.previewSeek === "function") {
      (player.previewSeek as (time: number) => void).call(player, time);
    } else {
      // Test doubles and older hosts only know seekTo: its preview
      // option keeps the resume position unsaved there too.
      this.host.player.seekTo(time, false, { preview: true });
    }
  }

  private cancelPreview(): void {
    if (this.previewRaf) cancelAnimationFrame(this.previewRaf);
    this.previewRaf = 0;
    this.previewTime = null;
    this.previewQueuedAt = null;
    this.previewBlockedFrames = 0;
    this.previewTarget = null;
  }

  private playerSeeking(): boolean {
    const player = this.host.player as PlayerController & { isSeeking?: unknown };
    if (typeof player.isSeeking !== "function") return false;
    return (player.isSeeking as () => boolean).call(player);
  }

  private get dragActive(): boolean {
    return this.dragCommit != null || this.scrubbing;
  }

  transport(action: "start" | "toggle" | "end"): void {
    if (!this.editing || !this.session) return;
    const selection = normalizeSelection(this.session.state.selection, this.session.state.duration);
    const span = exportedSpan(this.session.state) ?? selection;
    if (action === "start") this.host.player.seekTo(span.start, false);
    else if (action === "end") this.host.player.seekTo(span.end, false);
    else this.togglePlay();
  }

  /** Space / K / clicking the video: start inside exported ranges, then play. */
  togglePlay(): void {
    if (!this.editing || !this.session) return;
    const state = this.host.player.getState();
    if (!state.playing) this.jumpIntoRange(state.currentTime);
    this.host.player.togglePlay();
  }

  /** Shortcuts that keep working; theater is swallowed (T trims instead). */
  handleShortcut(action: { type: string; delta?: number; ratio?: number }): boolean {
    if (!this.editing || !this.session) return false;
    switch (action.type) {
      case "toggle-play":
        this.togglePlay();
        return true;
      case "seek":
        this.host.player.seekBy(action.delta ?? 0);
        return true;
      case "seek-ratio":
        this.host.player.seekRatio(action.ratio ?? 0);
        return true;
      case "seek-start":
        this.host.player.seekTo(0, false);
        return true;
      case "seek-end": {
        const duration = this.host.player.getState().duration;
        this.host.player.seekTo(duration, false);
        return true;
      }
      case "toggle-theater":
      case "next":
        // T trims; playlist moves leave through the app, never mid-edit.
        return true;
      case "escape":
        return true;
      default:
        return false;
    }
  }

  async startExport(mode: "precise"): Promise<void> {
    if (!this.editing || !this.session || this.exporting != null) return;
    const session = this.session;
    if (!session.path) {
      this.host.view.notify("Export needs the file on disk.");
      return;
    }
    const ranges: Segment[] = effectiveRanges(session.state);
    if (ranges.length === 0 || exportedDuration(session.state) < MIN_SELECTION - 1e-9) {
      this.host.view.notify("Nothing would be left to export.");
      return;
    }
    const playerState = this.host.player.getState();
    let jobId: string;
    try {
      jobId = await desktop.editorExport(
        session.path,
        ranges.map((range) => ({ start: range.start, end: range.end })),
        mode,
        playerState.activeAudioTrack,
      );
    } catch (error) {
      this.host.view.notify(messageOf(error));
      return;
    }
    this.exporting = jobId;
    this.host.view.setProgress(true, 1);
    if (!this.unlisten) {
      try {
        this.unlisten = await listen<ExportEvent>("editor-export-progress", (event) =>
          this.onProgress(event.payload),
        );
      } catch {
        this.unlisten = null;
      }
    }
  }

  async cancelExport(): Promise<void> {
    if (this.exporting == null) return;
    try {
      await desktop.editorCancelExport();
    } catch (error) {
      this.host.view.notify(messageOf(error));
    }
  }

  private onProgress(event: ExportEvent): void {
    if (event.jobId !== this.exporting) return;
    if (event.state === "running") {
      this.host.view.setProgress(true, event.percent);
      return;
    }
    this.exporting = null;
    this.host.view.setProgress(false, 0);
    if (event.state === "done") {
      const name = (event.outputPath ?? "clip.mp4").split(/[/\\]/).pop() ?? "clip.mp4";
      this.host.view.showSaved(name, event.outputPath ?? null);
    } else if (event.state === "canceled") {
      this.host.view.notify("Export canceled.");
    } else {
      this.host.view.notify(event.message ?? "Couldn't export the clip.");
    }
    this.sync();
  }

  private afterEdit(): void {
    if (!this.session) return;
    this.host.view.setUndoRedo(this.session.history.canUndo, this.session.history.canRedo);
    this.sync();
  }

  private sync(): void {
    if (!this.session) return;
    const playerState = this.host.player.getState();
    this.session.state.playhead = playerState.currentTime;
    this.host.view.render(this.session.state, playerState.playing, this.session.state.duration);
    this.host.onState(playerState);
  }

  private watch(): void {
    this.stopWatching();
    const tick = () => {
      if (!this.editing || !this.session) return;
      // A drag paints itself on every pointer move and seeks through
      // the throttled preview; the player clock would only drag the
      // playhead back to the last landed frame.
      if (this.dragActive) {
        this.raf = requestAnimationFrame(tick);
        return;
      }
      const playerState = this.host.player.getState();
      this.session.state.playhead = playerState.currentTime;
      if (playerState.playing) this.skipGaps(playerState.currentTime);
      const key = [
        playerState.currentTime.toFixed(2),
        playerState.playing,
        this.session.state.selection.start.toFixed(3),
        this.session.state.selection.end.toFixed(3),
        this.session.state.kept.length,
        this.session.state.splits.length,
      ].join("|");
      if (key !== this.lastSeen) {
        this.lastSeen = key;
        this.host.view.render(this.session.state, playerState.playing, this.session.state.duration);
        this.host.onState(playerState);
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stopWatching(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** First effective point at or after `time`, else the effective start. */
  private jumpIntoRange(time: number): void {
    if (!this.session) return;
    const ranges = effectiveRanges(this.session.state);
    if (ranges.length === 0) return;
    const point = ranges.find((range) => time < range.end - 0.03);
    if (!point) {
      this.host.player.seekTo(ranges[0].start, false);
      return;
    }
    if (time < point.start || !isEffectiveTime(this.session.state, time)) {
      this.host.player.seekTo(point.start, false);
    }
  }

  /** While playing, hop over anything not exported and stop at the effective end. */
  private skipGaps(time: number): void {
    if (!this.session) return;
    const ranges = effectiveRanges(this.session.state);
    if (ranges.length === 0) {
      this.host.player.togglePlay();
      return;
    }
    const lastEnd = ranges[ranges.length - 1].end;
    if (time >= lastEnd) {
      this.host.player.seekTo(lastEnd, false);
      this.host.player.togglePlay();
      return;
    }
    if (isEffectiveTime(this.session.state, time)) return;
    const next = ranges.find((range) => range.end > time + 0.01);
    if (next) this.host.player.seekTo(Math.max(next.start, time), false);
    else {
      this.host.player.seekTo(lastEnd, false);
      this.host.player.togglePlay();
    }
  }

  /** The remembered strip for this exact video file, if there is one. */
  private cachedFilmstrip(
    videoId: string,
    path: string | null,
    duration: number,
  ): FilmstripCacheEntry | null {
    const cached = this.filmstripCache.get(videoId);
    if (!cached) return null;
    if (cached.path !== path) return null;
    if (Math.abs(cached.duration - duration) > 1e-6) return null;
    return cached;
  }

  private async loadFrames(): Promise<void> {
    const session = this.session;
    if (!session) return;
    if (!session.path) {
      this.host.view.setFilmstripLoading(false);
      return;
    }
    const { videoId, path } = session;
    const duration = session.state.duration;
    const count = filmstripCount(window.innerWidth);
    const cached = this.cachedFilmstrip(videoId, path, duration);
    if (cached?.count === count) {
      // Already shown in enter(); no need to ask the backend again.
      this.host.view.setFilmstripLoading(false);
      this.startPreviewFrames(session);
      return;
    }
    // Any cached frames stay on screen; the view only shows the loading
    // state while the strip is still empty.
    if (this.editing) this.host.view.setFilmstripLoading(true);
    try {
      const frames = await this.requestFilmstrip(videoId, path, duration, count);
      if (this.session === session && this.editing) {
        this.host.view.setFrames(frames);
        this.host.view.setFilmstripLoading(false);
      }
    } catch {
      // The strip keeps its plain (or already cached) look; editing works.
      if (this.session === session && this.editing) {
        this.host.view.setFilmstripLoading(false);
      }
    }
    // Only once the visible strip has settled: preview frames must never
    // slow the filmstrip down, and entering Edit never waits for them.
    this.startPreviewFrames(session);
  }

  /** Starts the background preview load for a still-current session. */
  private startPreviewFrames(session: Session): void {
    if (this.session !== session || !this.editing) return;
    void this.loadPreviewFrames(session);
  }

  /** The remembered preview frames for this exact video file, if usable. */
  private cachedPreviewFrames(
    videoId: string,
    path: string | null,
    duration: number,
  ): PreviewFramesCacheEntry | null {
    const cached = this.previewFramesCache.get(videoId);
    if (!cached) return null;
    if (cached.path !== path) return null;
    if (Math.abs(cached.duration - duration) > 1e-6) return null;
    if (cached.frames.length === 0) return null;
    if (!Number.isFinite(cached.interval) || cached.interval <= 0) return null;
    return cached;
  }

  private async loadPreviewFrames(session: Session): Promise<void> {
    if (!session.path) return;
    const { videoId, path } = session;
    const duration = session.state.duration;
    if (this.cachedPreviewFrames(videoId, path, duration)) return;
    try {
      const entry = await this.requestPreviewFrames(videoId, path, duration);
      if (!entry) return;
      // A result for a video that is no longer open is never shown for
      // the new one (the cache is keyed by that video); a drag already
      // in progress on the same video switches to frames at once.
      if (this.session === session && this.editing && this.dragActive) {
        this.showDragPreviewFrame(entry, session.state.playhead);
      }
    } catch {
      // No preview frames: drags keep the coalesced seek preview.
    }
  }

  /** One running preview request per video, shared by re-entries. */
  private requestPreviewFrames(
    videoId: string,
    path: string,
    duration: number,
  ): Promise<PreviewFramesCacheEntry | null> {
    const key = `${videoId}\n${path}\n${duration}`;
    const running = this.previewFramesRequests.get(key);
    if (running) return running;
    const request = (async () => {
      const result = await desktop.editorPreviewFrames(path);
      if (
        !result ||
        !Array.isArray(result.frames) ||
        result.frames.length === 0 ||
        !Number.isFinite(result.interval) ||
        result.interval <= 0
      ) {
        return null;
      }
      const entry: PreviewFramesCacheEntry = {
        frames: result.frames.map((data) => `data:image/jpeg;base64,${data}`),
        interval: result.interval,
        path,
        duration,
      };
      this.previewFramesCache.set(videoId, entry);
      return entry;
    })();
    this.previewFramesRequests.set(key, request);
    const clear = () => {
      if (this.previewFramesRequests.get(key) === request) {
        this.previewFramesRequests.delete(key);
      }
    };
    void request.then(clear, clear);
    return request;
  }

  /**
   * One running backend request per video/count, shared by re-entries.
   * There is deliberately no smaller "quick" request first: the backend
   * returns one complete strip per count and caches that exact result,
   * so a few-frame pass would scan the same file again for the full set
   * without changing the cache format, only to move every frame when
   * the full strip replaced it.
   */
  private requestFilmstrip(
    videoId: string,
    path: string,
    duration: number,
    count: number,
  ): Promise<string[]> {
    const key = `${videoId}\n${path}\n${duration}\n${count}`;
    const running = this.filmstripRequests.get(key);
    if (running) return running;
    const request = (async () => {
      const frames = await desktop.editorFilmstrip(path, count);
      this.filmstripCache.set(videoId, { frames, count, path, duration });
      return frames;
    })();
    this.filmstripRequests.set(key, request);
    const clear = () => {
      if (this.filmstripRequests.get(key) === request) this.filmstripRequests.delete(key);
    };
    void request.then(clear, clear);
    return request;
  }
}

function messageOf(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  return "Couldn't export the clip.";
}
