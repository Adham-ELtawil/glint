import type { MediaSource } from "../model/media";
import { chapterAt } from "../player/chapters";
import { PLAYBACK_RATES, formatRate } from "../player/rates";
import { isTypingTarget, mapShortcut, type ShortcutAction } from "../player/shortcuts";
import type { FlashEffect, PlayerState } from "../player/state";
import {
  EQ_BANDS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EQ_PRESETS,
  eqLabel,
  type EqPresetId,
} from "../player/equalizer";
import { languageCode, languageName } from "../player/tracks";
import { SeekPreview } from "../player/seek-preview";
import { EditorView, type EditTool } from "../editor/view";
import { formatPair, formatTime } from "../player/time";
import { APP_VERSION } from "../version";
import { brandMark, brandMarkLarge, icon, playPauseIcon, type IconName } from "./icons";

export interface ViewActions {
  openVideo(): void;
  openSubtitle(): void;
  quit(): void;
  togglePlay(): void;
  seekRatio(ratio: number): void;
  setVolume(volume: number): void;
  toggleMute(): void;
  toggleCaptions(): void;
  selectTrack(id: string | null): void;
  selectAudioTrack(index: number): void;
  /** Prefer this audio language in every video (null: no preference). */
  setAudioLanguage(language: string | null): void;
  setEqualizerEnabled(on: boolean): void;
  setEqualizerPreset(id: EqPresetId): void;
  setEqualizerGain(band: number, db: number): void;
  resetEqualizer(): void;
  setRate(rate: number): void;
  next(): void;
  toggleFullscreen(): void;
  toggleTheater(): void;
  replay(): void;
  startOver(): void;
  shortcut(action: ShortcutAction): void;
  /** Space held past {@link SPACE_HOLD_MS}: play at 2x. */
  startBoost(): void;
  /** Space released after a hold: back to normal speed. */
  endBoost(): void;
  filesDropped(files: File[]): void;
  goHome(): void;
  refreshHome?(): void;
  subfolderPlaylists?(): boolean;
  setSubfolderPlaylists?(on: boolean): void;
  addFolder(): void;
  clearHistory(): void;
  /** Absent in the Microsoft Store build, which the Store updates. */
  checkForUpdates?(): void;
  starOnGitHub(): void;
  /** Open the tag editor for the video that is playing. */
  editTags?(): void;
  /** Enter Edit mode (E or the Edit button); ignored unless a video is open. */
  enterEdit(): void;
  /** Leave Edit mode back to normal playback. */
  leaveEdit(): void;
  /** Trim, Split or Delete part on the filmstrip timeline. */
  editTool(tool: EditTool): void;
  editUndo(): void;
  editRedo(): void;
  /** Whether that video can carry tags (it has a path on disk). */
  canEditTags?(): boolean;
}

/**
 * How long the center play/pause/seek bubble stays up. Its CSS animation runs
 * 0.5s; the timer is the safety net that removes it even when the animation
 * never runs or never reports that it ended.
 */
export const FEEDBACK_HIDE_MS = 600;

/**
 * Space pressed for less than this is a tap (play/pause); held longer it plays
 * at 2x until released, like YouTube's press-and-hold.
 */
export const SPACE_HOLD_MS = 300;
/** Holding the left mouse button on the video this long plays at 2x. */
export const CLICK_HOLD_MS = 400;

/** Transparent gap between chapter segments on the progress bar (YouTube uses 4px). */
const CHAPTER_GAP_PX = 4;
/** How long the "Converting…" note stays up. */
export const CONVERT_NOTE_MS = 3500;

/** Diameter of the volume thumb; keep in sync with `.volume-slider` in styles.css. */
const VOLUME_THUMB_PX = 12;

type SettingsPage = "main" | "speed" | "subtitles" | "audio" | "equalizer" | "eq-bands";

const SETTINGS_TITLES: Record<Exclude<SettingsPage, "main">, string> = {
  speed: "Playback speed",
  subtitles: "Subtitles",
  audio: "Audio track",
  equalizer: "Equalizer",
  "eq-bands": "Custom equalizer",
};
type MenuName = "file" | "playback" | "view" | "help";

export class PlayerView {
  readonly root: HTMLElement;
  videoSlot!: HTMLElement;
  private state: PlayerState | null = null;
  private settingsPage: SettingsPage = "main";
  /** What the open settings page shows, to repaint only when it changes. */
  private settingsPainted = "";
  private settingsOpen = false;
  private menuName: MenuName | null = null;
  private scrubbing = false;
  private resumeTimer = 0;
  private hideTimer = 0;
  private feedbackTimer = 0;
  private spaceDown = false;
  private spaceTimer = 0;
  private spaceBoosting = false;
  private clickTimer = 0;
  private clickBoosting = false;
  /** The click that ends a hold must not also toggle play. */
  private swallowClick = false;
  private boostPill!: HTMLElement;
  private convertPill!: HTMLElement;
  private convertTimer = 0;
  private pointerX = Number.NaN;
  private pointerY = Number.NaN;
  private suppressPointerUntil = 0;

  private player!: HTMLElement;
  private playBtn!: HTMLButtonElement;
  private nextBtn!: HTMLButtonElement;
  private muteBtn!: HTMLButtonElement;
  private volumeSlider!: HTMLInputElement;
  private timeEl!: HTMLElement;
  private timeCurrent!: HTMLElement;
  private timeTotal!: HTMLElement;
  private chapterEl!: HTMLElement;
  private chapterTitle!: HTMLElement;
  private captionsBtn!: HTMLButtonElement;
  private theaterBtn!: HTMLButtonElement;
  private fullscreenBtn!: HTMLButtonElement;
  private progress!: HTMLElement;
  private track!: HTMLElement;
  /** One full-width copy of the bar per chapter, clipped to that chapter. */
  private segments: { root: HTMLElement; buffer: HTMLElement; played: HTMLElement }[] = [];
  private hoverSegment = -1;
  private handle!: HTMLElement;
  private tooltip!: HTMLElement;
  private tooltipChapter!: HTMLElement;
  private tooltipTime!: HTMLElement;
  private tooltipPreview!: HTMLElement;
  private tooltipImage!: HTMLImageElement;
  private readonly preview = new SeekPreview({ onFrame: (url) => this.showPreviewFrame(url) });
  private gradient!: HTMLElement;
  private controls!: HTMLElement;
  private feedback!: HTMLElement;
  private bigPlay!: HTMLButtonElement;
  private ended!: HTMLElement;
  private endedNext!: HTMLButtonElement;
  private endedName!: HTMLElement;
  private empty!: HTMLElement;
  private error!: HTMLElement;
  private errorTitle!: HTMLElement;
  private errorBody!: HTMLElement;
  private spinner!: HTMLElement;
  private loadbar!: HTMLElement;
  private resume!: HTMLElement;
  private resumeText!: HTMLElement;
  private settings!: HTMLElement;
  private menu!: HTMLElement;
  private context!: HTMLElement;
  private drop!: HTMLElement;
  private titleEl!: HTMLElement;
  private homeBtn!: HTMLButtonElement;
  private refreshBtn!: HTMLButtonElement;
  stage!: HTMLElement;
  private homeActive = false;
  private homeScanning = false;
  private editing = false;
  editorView: EditorView | null = null;
  private editBtn!: HTMLButtonElement;
  private editLayoutObserver: ResizeObserver | null = null;
  private readonly editLayoutResize = (): void => this.measureEditLayout();
  /** The pointer is over the top bar, which keeps it (and the controls) up. */
  private menubarHover = false;
  private menuButtons: Record<MenuName, HTMLButtonElement> = {
    file: null!,
    playback: null!,
    view: null!,
    help: null!,
  };

  constructor(
    root: HTMLElement,
    private readonly actions: ViewActions,
    private readonly nativeDrag: boolean,
  ) {
    this.root = root;
    root.className = "app";
    root.replaceChildren(this.build());
    this.bind();
    this.setControlsVisible(true);
  }

  render(state: PlayerState): void {
    const previous = this.state;
    this.state = state;
    this.root.classList.toggle("is-fullscreen", state.fullscreen);
    this.root.classList.toggle("is-theater", state.theater);
    this.player.dataset.phase = state.phase;
    this.player.dataset.playing = state.playing ? "true" : "false";
    this.player.dataset.buffering = state.buffering ? "true" : "false";

    const pair = formatPair(state.currentTime, state.duration);
    this.timeCurrent.textContent = pair.current;
    this.timeTotal.textContent = pair.total;
    this.chapterTitle.textContent = state.chapterTitle ?? "";
    this.chapterEl.hidden = !state.chapterTitle;
    this.paintTitle();

    const ratio = state.duration > 0 ? state.currentTime / state.duration : 0;
    this.progress.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    this.progress.setAttribute("aria-valuetext", `${pair.current} of ${pair.total}`);

    if (!previous || previous.chapters !== state.chapters || previous.duration !== state.duration) {
      this.buildSegments(state);
    }
    if (
      !previous ||
      !sameRanges(previous.buffered, state.buffered) ||
      previous.duration !== state.duration ||
      previous.chapters !== state.chapters
    ) {
      for (const segment of this.segments) {
        segment.buffer.replaceChildren(
          ...state.buffered.map((range) => {
            const el = document.createElement("span");
            el.className = "buffer-range";
            const start = state.duration > 0 ? (range.start / state.duration) * 100 : 0;
            const end = state.duration > 0 ? (range.end / state.duration) * 100 : 0;
            el.style.left = `${start}%`;
            el.style.width = `${Math.max(0, end - start)}%`;
            return el;
          }),
        );
      }
    }
    const playedWidth = `${ratio * 100}%`;
    for (const segment of this.segments) segment.played.style.width = playedWidth;
    this.handle.style.left = playedWidth;

    if (!previous || previous.playing !== state.playing) {
      const label = state.playing ? "Pause (k)" : "Play (k)";
      this.playBtn.setAttribute("aria-label", label);
      this.playBtn.dataset.tip = label;
    }
    this.bigPlay.hidden = true;
    this.nextBtn.hidden = !state.hasNext;
    this.ended.hidden = !(state.phase === "ready" && state.ended);
    this.endedNext.hidden = !state.hasNext;
    this.endedName.textContent = state.nextFilename ?? "";

    this.nextBtn.disabled = !state.hasNext;
    this.nextBtn.setAttribute("aria-disabled", state.hasNext ? "false" : "true");

    const volumeIcon: IconName =
      state.muted || state.volume === 0
        ? "volume-muted"
        : state.volume < 0.5
          ? "volume-low"
          : "volume";
    if (!previous || previous.muted !== state.muted || previous.volume !== state.volume) {
      this.muteBtn.innerHTML = icon(volumeIcon);
    }
    this.muteBtn.setAttribute("aria-label", state.muted ? "Unmute (m)" : "Mute (m)");
    if (document.activeElement !== this.volumeSlider) {
      this.volumeSlider.value = String(state.volume);
    }
    this.volumeSlider.style.setProperty("--vol", `${state.volume * 100}%`);
    this.volumeSlider.setAttribute(
      "aria-valuetext",
      state.muted ? "Muted" : `${Math.round(state.volume * 100)} percent`,
    );

    const editable =
      !this.homeActive &&
      this.nativeDrag &&
      state.phase === "ready" &&
      Number.isFinite(state.duration) &&
      state.duration > 0;
    this.editBtn.disabled = !editable;
    this.editBtn.classList.toggle("is-on", this.editing);
    this.editBtn.setAttribute("aria-pressed", this.editing ? "true" : "false");

    this.captionsBtn.classList.toggle("is-on", state.captionsOn);
    this.captionsBtn.setAttribute("aria-pressed", state.captionsOn ? "true" : "false");
    this.captionsBtn.disabled =
      state.tracks.length === 0 && state.phase !== "ready" && state.phase !== "empty";
    this.theaterBtn.setAttribute("aria-pressed", state.theater ? "true" : "false");
    if (!previous || previous.theater !== state.theater) {
      this.theaterBtn.innerHTML = icon(state.theater ? "theater-exit" : "theater");
      const tip = state.theater ? "Default view (t)" : "Theater mode (t)";
      this.theaterBtn.setAttribute("aria-label", tip);
      this.theaterBtn.dataset.tip = tip;
    }
    this.fullscreenBtn.innerHTML = icon(state.fullscreen ? "fullscreen-exit" : "fullscreen");
    this.fullscreenBtn.setAttribute(
      "aria-label",
      state.fullscreen ? "Exit fullscreen (f)" : "Fullscreen (f)",
    );

    this.error.hidden = state.phase !== "error";
    this.errorTitle.textContent = state.errorTitle ?? "";
    this.errorBody.textContent = state.errorBody ?? "";
    this.empty.hidden = state.phase !== "empty";
    this.spinner.hidden = !state.buffering || state.ended;
    this.loadbar.hidden = state.phase !== "loading";

    const showResume = Boolean(state.resumeLabel) && state.phase === "ready";
    if (showResume && state.resumeLabel !== previous?.resumeLabel) {
      this.resumeText.textContent = state.resumeLabel ?? "";
      this.resume.hidden = false;
      window.clearTimeout(this.resumeTimer);
      this.resumeTimer = window.setTimeout(() => {
        this.resume.hidden = true;
      }, 6000);
    }
    if (!showResume) this.resume.hidden = true;
    this.boostPill.hidden = !(state.boosting && state.phase === "ready");

    // A brief note that the file plays through Glint's converter.
    if (state.convertNote && state.convertNote !== previous?.convertNote) {
      this.convertPill.textContent = state.convertNote;
      this.convertPill.hidden = false;
      window.clearTimeout(this.convertTimer);
      this.convertTimer = window.setTimeout(() => {
        this.convertPill.hidden = true;
      }, CONVERT_NOTE_MS);
    }
    if (!state.convertNote) this.convertPill.hidden = true;

    if (this.settingsOpen && settingsKey(this.settingsPage, state) !== this.settingsPainted) {
      this.paintSettings();
    } else if (this.settingsOpen && this.settingsPage === "eq-bands") {
      this.updateEqBands(state);
    }
    if (this.menuName && menuChanged(previous, state)) this.paintMenu();

    if (!state.playing) this.setControlsVisible(true);
    else if (!previous?.playing) this.scheduleHide();
  }

  flash(effect: FlashEffect): void {
    const glyph: IconName =
      effect.kind === "pause"
        ? "pause"
        : effect.kind === "seek"
          ? effect.direction < 0
            ? "seek-back"
            : "seek-forward"
          : effect.kind === "volume"
            ? "volume"
            : effect.kind === "rate"
              ? "settings"
              : effect.kind === "subtitle"
                ? "captions"
                : effect.kind === "audio"
                  ? "volume"
                  : "play";
    const label = effect.kind === "play" ? "" : effect.kind === "pause" ? "" : effect.label;
    this.feedback.dataset.side =
      effect.kind === "seek" ? (effect.direction < 0 ? "back" : "forward") : "center";
    this.clearFeedback();
    const bubble = document.createElement("div");
    bubble.className =
      effect.kind === "play" || effect.kind === "pause"
        ? "feedback-bubble is-bezel"
        : effect.kind === "subtitle" || effect.kind === "audio"
          ? "feedback-bubble is-pill"
          : "feedback-bubble";
    bubble.innerHTML = icon(glyph);
    if (label) {
      const text = document.createElement("span");
      text.textContent = label;
      bubble.append(text);
    }
    this.feedback.append(bubble);
    this.feedback.hidden = false;
    // The timer is what hides the bubble. Animation events are only an early
    // cleanup: they never fire when the animation is disabled (Windows
    // "Animation effects" off maps to prefers-reduced-motion: reduce) or
    // when the compositor stops advancing animations.
    const done = () => {
      if (bubble.isConnected) this.clearFeedback();
    };
    bubble.addEventListener("animationend", done, { once: true });
    bubble.addEventListener("animationcancel", done, { once: true });
    this.feedbackTimer = window.setTimeout(done, FEEDBACK_HIDE_MS);
  }

  private clearFeedback(): void {
    window.clearTimeout(this.feedbackTimer);
    this.feedbackTimer = 0;
    this.feedback.replaceChildren();
    this.feedback.hidden = true;
  }

  /**
   * Chapters are drawn the way YouTube draws them: separate bar segments with
   * a small transparent gap between them. Each segment is a full-width copy of
   * the bar clipped to its chapter, so played/buffered widths stay plain
   * percentages of the whole video and line up exactly with the handle.
   */
  private buildSegments(state: PlayerState): void {
    const bounds = [0];
    if (state.duration > 0) {
      for (const chapter of state.chapters) {
        const at = chapter.start / state.duration;
        if (at > 0.001 && at < 0.999 && at > bounds[bounds.length - 1]) bounds.push(at);
      }
    }
    bounds.push(1);
    const half = CHAPTER_GAP_PX / 2;
    this.segments = [];
    const nodes: HTMLElement[] = [];
    for (let index = 0; index < bounds.length - 1; index++) {
      const left = bounds[index] * 100;
      const right = (1 - bounds[index + 1]) * 100;
      const root = el("div", "segment");
      const insetLeft = index === 0 ? "0px" : `calc(${left}% + ${half}px)`;
      const insetRight = index === bounds.length - 2 ? "0px" : `calc(${right}% + ${half}px)`;
      root.style.clipPath = `inset(0 ${insetRight} 0 ${insetLeft})`;
      const buffer = el("div", "buffer");
      const played = el("div", "played");
      root.append(buffer, played);
      this.segments.push({ root, buffer, played });
      nodes.push(root);
    }
    this.hoverSegment = -1;
    this.track.replaceChildren(...nodes, this.handle);
  }

  private setHoverSegment(ratio: number | null): void {
    let index = -1;
    if (ratio != null && this.state && this.state.duration > 0) {
      const time = ratio * this.state.duration;
      index = 0;
      const starts = this.state.chapters
        .map((chapter) => chapter.start)
        .filter((start) => start > 0.001 * this.state!.duration);
      for (const start of starts) if (time >= start) index++;
      index = Math.min(index, this.segments.length - 1);
    }
    if (index === this.hoverSegment) return;
    this.segments[this.hoverSegment]?.root.classList.remove("is-hover");
    this.segments[index]?.root.classList.add("is-hover");
    this.hoverSegment = index;
  }

  /**
   * The home screen covers the player. While it is up, player shortcuts are
   * off (the keys belong to the cards) and the top bar stays visible even in
   * theater mode.
   */
  setHomeActive(on: boolean): void {
    this.homeActive = on;
    this.root.classList.toggle("is-home", on);
    this.homeBtn.setAttribute("aria-current", on ? "page" : "false");
    this.refreshBtn.hidden = !on || !this.actions.refreshHome;
    this.paintTitle();
    if (on) {
      this.closeMenus();
      this.closeSettings();
      this.context.hidden = true;
      this.clearFeedback();
    }
  }

  setHomeScanning(on: boolean): void {
    this.homeScanning = on;
    this.refreshBtn.setAttribute("aria-busy", String(on));
    this.paintTitle();
  }

  private paintTitle(): void {
    this.titleEl.textContent = this.homeActive
      ? this.homeScanning
        ? "Scanning…"
        : ""
      : (this.state?.filename ?? "Glint");
  }

  isHomeActive(): boolean {
    return this.homeActive;
  }

  /** Hosts the Edit mode header and panel inside the player. */
  attachEditor(editor: EditorView): void {
    this.editorView = editor;
    this.player.prepend(editor.header);
    this.player.append(editor.panel, editor.stageTime);
    // The drag preview picture covers the video inside its fitted slot.
    if (editor.previewOverlay.parentElement !== this.videoSlot) {
      this.videoSlot.append(editor.previewOverlay);
    }
    if (this.editing) {
      editor.header.hidden = false;
      editor.panel.hidden = false;
      editor.stageTime.hidden = false;
      this.startEditLayoutSync();
    }
  }

  get isEditing(): boolean {
    return this.editing;
  }

  /**
   * Swaps the seek bar and bottom controls for the Edit UI. In Edit the
   * video slot is fitted between the Edit header and panel (see
   * `measureEditLayout`); the menu bar stays where it is.
   */
  setEditMode(on: boolean): void {
    if (this.editing === on) return;
    this.editing = on;
    this.root.classList.toggle("is-editing", on);
    this.player.classList.toggle("is-editing", on);
    if (this.editorView) {
      this.editorView.header.hidden = !on;
      this.editorView.panel.hidden = !on;
      this.editorView.stageTime.hidden = !on;
    }
    if (on) {
      this.startEditLayoutSync();
      this.closeMenus();
      this.closeSettings();
      this.context.hidden = true;
      this.preview.cancel();
      this.hideTooltip();
    } else {
      this.stopEditLayoutSync();
      this.editorView?.hideDragPreview();
      this.editorView?.setProgress(false, 0);
      this.closeMenus();
      this.closeSettings();
      this.context.hidden = true;
    }
    this.wakeControls();
  }

  /**
   * Measures the Edit header and panel and exposes their heights on the
   * player, where the `.player.is-editing .video-slot` rule reads them.
   * Called only when entering Edit and from resize/observer callbacks, so
   * there is no per-frame layout work. The panel height is measured, never
   * assumed: it changes with window width, notices and panel content.
   */
  private measureEditLayout(): void {
    if (!this.editing || !this.editorView) return;
    const { header, panel } = this.editorView;
    if (header.hidden || panel.hidden) return;
    const headerHeight = header.getBoundingClientRect().height || header.offsetHeight;
    const panelHeight = panel.getBoundingClientRect().height || panel.offsetHeight;
    this.player.style.setProperty("--edit-header-height", `${headerHeight}px`);
    this.player.style.setProperty("--edit-panel-height", `${panelHeight}px`);
  }

  private startEditLayoutSync(): void {
    this.measureEditLayout();
    window.addEventListener("resize", this.editLayoutResize);
    if (typeof ResizeObserver === "undefined" || !this.editorView) return;
    this.editLayoutObserver?.disconnect();
    const observer = new ResizeObserver(() => this.measureEditLayout());
    observer.observe(this.editorView.header);
    observer.observe(this.editorView.panel);
    this.editLayoutObserver = observer;
  }

  /** Stops measuring and clears the variables so they cannot affect the normal player. */
  private stopEditLayoutSync(): void {
    this.editLayoutObserver?.disconnect();
    this.editLayoutObserver = null;
    window.removeEventListener("resize", this.editLayoutResize);
    this.player.style.removeProperty("--edit-header-height");
    this.player.style.removeProperty("--edit-panel-height");
  }

  setDragHover(on: boolean): void {
    this.drop.hidden = !on;
  }

  isOverlayOpen(): boolean {
    return this.settingsOpen || this.menuName != null || !this.context.hidden;
  }

  private build(): HTMLElement {
    const header = el("header", "menubar");
    const nav = el("nav", "menu-nav");
    this.homeBtn = document.createElement("button");
    this.homeBtn.type = "button";
    this.homeBtn.className = "home-nav";
    this.homeBtn.setAttribute("aria-label", "Home (Backspace)");
    this.homeBtn.dataset.tip = "Home";
    this.homeBtn.innerHTML = icon("home");
    this.homeBtn.addEventListener("click", () => this.actions.goHome());
    this.refreshBtn = button("home-nav home-refresh", "Refresh (F5)", "refresh");
    this.refreshBtn.dataset.tip = "Refresh (F5)";
    this.refreshBtn.hidden = true;
    this.refreshBtn.addEventListener("click", () => {
      if (this.homeActive) this.actions.refreshHome?.();
    });
    this.menuButtons.file = menuButton("File");
    this.menuButtons.playback = menuButton("Playback");
    this.menuButtons.view = menuButton("View");
    this.menuButtons.help = menuButton("Help");
    nav.append(
      this.homeBtn,
      this.refreshBtn,
      this.menuButtons.file,
      this.menuButtons.playback,
      this.menuButtons.view,
      this.menuButtons.help,
    );
    // Like the YouTube logo, the brand goes home.
    const brand = el("button", "brand");
    brand.type = "button";
    brand.setAttribute("aria-label", "Glint home");
    brand.addEventListener("click", () => this.actions.goHome());
    const mark = el("span", "brand-mark");
    mark.innerHTML = brandMark();
    const word = el("span", "brand-name");
    word.textContent = "Glint";
    brand.append(mark, word);
    this.titleEl = el("div", "window-title");
    this.titleEl.dir = "auto";
    this.titleEl.textContent = "Glint";
    header.append(nav, this.titleEl, brand);

    this.menu = el("div", "menu");
    this.menu.hidden = true;
    header.append(this.menu);

    this.player = el("div", "player");
    this.player.dataset.phase = "empty";
    this.videoSlot = el("div", "video-slot");
    const gesture = el("div", "gesture");
    gesture.addEventListener("pointerdown", (event) => this.onGestureDown(event));
    gesture.addEventListener("click", () => {
      if (this.swallowClick) {
        this.swallowClick = false;
        return;
      }
      this.actions.togglePlay();
    });
    gesture.addEventListener("dblclick", (event) => {
      event.preventDefault();
      this.actions.toggleFullscreen();
    });

    this.gradient = el("div", "gradient");
    this.feedback = el("div", "feedback");
    this.feedback.hidden = true;

    this.boostPill = el("div", "boost-pill");
    this.boostPill.hidden = true;
    this.boostPill.setAttribute("role", "status");
    const boostRate = el("span", "boost-rate");
    boostRate.textContent = "2x";
    const boostArrows = el("span", "boost-arrows");
    boostArrows.setAttribute("aria-hidden", "true");
    boostArrows.textContent = "\u25B6\u25B6";
    this.boostPill.append(boostRate, boostArrows);

    this.convertPill = el("div", "convert-pill");
    this.convertPill.hidden = true;
    this.convertPill.setAttribute("role", "status");

    this.bigPlay = button("big-play", "Play", "play");
    this.bigPlay.addEventListener("click", (event) => {
      event.stopPropagation();
      this.actions.togglePlay();
    });

    this.ended = el("div", "ended");
    this.ended.hidden = true;
    const replay = button("ended-replay", "Replay", "replay");
    replay.addEventListener("click", () => this.actions.replay());
    this.endedNext = button("ended-next", "Up next", "next");
    this.endedName = el("span", "ended-name");
    this.endedNext.append(this.endedName);
    this.endedNext.addEventListener("click", () => this.actions.next());
    this.ended.append(replay, this.endedNext);

    this.empty = el("div", "empty");
    const emptyMark = el("div", "empty-mark");
    emptyMark.innerHTML = brandMarkLarge("glint-player-empty");
    const emptyTitle = el("h1");
    emptyTitle.textContent = "Drop a video to play";
    const emptyCopy = el("p");
    emptyCopy.textContent =
      "Plays MP4, MKV, AVI, MOV and more. Use File → Open, or drop a file on the window.";
    const openBtn = el("button", "open-btn");
    openBtn.type = "button";
    openBtn.textContent = "Open file";
    openBtn.addEventListener("click", () => this.actions.openVideo());
    const hints = el("p", "hints");
    hints.textContent =
      "Space play  ·  Hold Space 2x  ·  J / L seek  ·  ← → 5 seconds  ·  F fullscreen  ·  M mute";
    this.empty.append(emptyMark, emptyTitle, emptyCopy, openBtn, hints);

    this.error = el("div", "error");
    this.error.hidden = true;
    this.errorTitle = el("h1");
    this.errorBody = el("p");
    const another = el("button", "open-btn");
    another.type = "button";
    another.textContent = "Open another file";
    another.addEventListener("click", () => this.actions.openVideo());
    this.error.append(this.errorTitle, this.errorBody, another);

    this.spinner = el("div", "spinner");
    this.spinner.hidden = true;
    this.loadbar = el("div", "loadbar");
    this.loadbar.hidden = true;

    this.resume = el("div", "resume");
    this.resume.hidden = true;
    this.resumeText = el("span");
    const startOver = el("button");
    startOver.type = "button";
    startOver.textContent = "Start over";
    startOver.addEventListener("click", () => this.actions.startOver());
    this.resume.append(this.resumeText, startOver);

    this.controls = el("div", "controls");
    this.progress = el("div", "progress");
    this.progress.setAttribute("role", "slider");
    this.progress.setAttribute("aria-label", "Seek");
    this.progress.setAttribute("aria-valuemin", "0");
    this.progress.setAttribute("aria-valuemax", "100");
    this.progress.tabIndex = 0;
    this.tooltip = el("div", "tooltip");
    this.tooltip.hidden = true;
    this.tooltipChapter = el("span", "tooltip-chapter");
    this.tooltipTime = el("span", "tooltip-time");
    // Column-reverse: the frame (last) sits on top, the time under it.
    this.tooltipPreview = el("div", "tooltip-preview");
    this.tooltipImage = document.createElement("img");
    this.tooltipImage.alt = "";
    this.tooltipImage.decoding = "async";
    this.tooltipImage.hidden = true;
    this.tooltipPreview.append(this.tooltipImage);
    this.tooltip.append(this.tooltipChapter, this.tooltipTime, this.tooltipPreview);
    this.track = el("div", "progress-track");
    this.handle = el("div", "handle");
    this.track.append(this.handle);
    this.progress.append(this.tooltip, this.track);

    const bar = el("div", "bar");
    const left = el("div", "bar-left");
    const right = el("div", "bar-right");
    this.playBtn = iconButton("play", "Play (k)");
    this.playBtn.classList.add("play-toggle");
    this.playBtn.innerHTML = playPauseIcon();
    this.nextBtn = iconButton("next", "Next (Shift+N)");
    this.muteBtn = iconButton("volume", "Mute (m)");
    this.volumeSlider = document.createElement("input");
    this.volumeSlider.type = "range";
    this.volumeSlider.className = "volume-slider";
    this.volumeSlider.min = "0";
    this.volumeSlider.max = "1";
    this.volumeSlider.step = "0.01";
    this.volumeSlider.value = "1";
    this.volumeSlider.setAttribute("aria-label", "Volume");
    const volumePop = el("div", "volume-pop");
    volumePop.append(this.volumeSlider);
    const volume = el("div", "volume");
    volume.append(this.muteBtn, volumePop);
    this.timeEl = el("div", "time");
    this.timeCurrent = el("span", "time-current");
    this.timeCurrent.textContent = "0:00";
    const duration = el("span", "time-dur");
    duration.append(document.createTextNode(" / "));
    this.timeTotal = el("span", "time-total");
    this.timeTotal.textContent = "0:00";
    duration.append(this.timeTotal);
    this.timeEl.append(this.timeCurrent, duration);
    this.chapterEl = el("div", "chapter-label");
    this.chapterEl.hidden = true;
    this.chapterTitle = el("span", "chapter-title");
    this.chapterTitle.dir = "auto";
    const chevron = el("span", "chapter-chevron");
    chevron.innerHTML = icon("chevron");
    this.chapterEl.append(this.chapterTitle, chevron);
    const playGroup = el("div", "play-group");
    playGroup.append(this.playBtn, this.nextBtn);
    const volumeGroup = el("div", "control-cluster volume-group");
    volumeGroup.append(volume, this.timeEl);
    left.append(playGroup, volumeGroup, this.chapterEl);

    this.captionsBtn = iconButton("captions", "Captions (c)");
    this.captionsBtn.setAttribute("aria-pressed", "false");
    this.editBtn = iconButton("scissors", "Edit (E)");
    this.editBtn.classList.add("optional-control");
    this.editBtn.addEventListener("click", () => this.actions.enterEdit());
    const settingsBtn = iconButton("settings", "Settings");
    settingsBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleSettings();
    });
    this.theaterBtn = iconButton("theater", "Theater mode (t)");
    this.theaterBtn.classList.add("optional-control");
    this.fullscreenBtn = iconButton("fullscreen", "Fullscreen (f)");
    const cluster = el("div", "control-cluster");
    cluster.append(
      this.captionsBtn,
      this.editBtn,
      settingsBtn,
      this.theaterBtn,
      this.fullscreenBtn,
    );
    right.append(cluster);
    bar.append(left, right);
    this.controls.append(this.progress, bar);

    this.settings = el("div", "settings");
    this.settings.hidden = true;
    this.settings.setAttribute("role", "menu");
    this.context = el("div", "context");
    this.context.hidden = true;
    this.drop = el("div", "drop");
    this.drop.hidden = true;
    this.drop.textContent = "Drop to play";

    this.player.append(
      this.videoSlot,
      gesture,
      this.gradient,
      this.feedback,
      this.boostPill,
      this.convertPill,
      this.bigPlay,
      this.ended,
      this.empty,
      this.error,
      this.spinner,
      this.loadbar,
      this.resume,
      this.controls,
      this.settings,
      this.context,
      this.drop,
    );

    const stage = el("div", "stage");
    stage.append(this.player);
    this.stage = stage;
    const shell = el("div", "shell");
    shell.append(header, stage);
    return shell;
  }

  private bind(): void {
    this.playBtn.addEventListener("click", () => this.actions.togglePlay());
    this.nextBtn.addEventListener("click", () => this.actions.next());
    this.muteBtn.addEventListener("click", () => this.actions.toggleMute());
    this.captionsBtn.addEventListener("click", () => {
      if (!this.state || this.state.tracks.length === 0) this.actions.openSubtitle();
      else this.actions.toggleCaptions();
    });
    this.theaterBtn.addEventListener("click", () => this.actions.toggleTheater());
    this.fullscreenBtn.addEventListener("click", () => this.actions.toggleFullscreen());
    this.volumeSlider.addEventListener("input", () => {
      this.actions.setVolume(Number(this.volumeSlider.value));
    });
    this.bindVolumeDrag();
    this.volumeSlider.addEventListener("keyup", () => this.volumeSlider.blur());

    this.progress.addEventListener("pointerdown", (event) => this.onScrubStart(event));
    this.progress.addEventListener("pointermove", (event) => this.onScrubMove(event));
    this.progress.addEventListener("pointerup", (event) => this.onScrubEnd(event));
    this.progress.addEventListener("pointerleave", () => {
      if (!this.scrubbing) this.setHoverSegment(null);
      if (!this.scrubbing) this.hideTooltip();
    });

    for (const name of ["file", "playback", "view", "help"] as const) {
      this.menuButtons[name].addEventListener("click", (event) => {
        event.stopPropagation();
        this.toggleMenu(name);
      });
    }

    this.player.addEventListener("contextmenu", (event) => {
      if (this.state?.phase === "empty") return;
      event.preventDefault();
      this.openContext(event.clientX, event.clientY);
    });

    this.player.addEventListener("pointermove", (event) => this.onPointerMove(event));
    this.player.addEventListener("pointerleave", () => this.scheduleHide());
    // In theater mode the top bar floats over the video; reaching for it
    // keeps it on screen until the pointer leaves.
    const menubar = this.root.querySelector<HTMLElement>(".menubar");
    menubar?.addEventListener("pointerenter", () => {
      this.menubarHover = true;
      if (this.floatingMenubar()) this.wakeControls();
    });
    menubar?.addEventListener("pointerleave", () => {
      this.menubarHover = false;
      this.scheduleHide();
    });

    document.addEventListener("pointerdown", (event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!this.menu.hidden && !this.menu.contains(target) && !targetBelongs(target, ".menu-btn")) {
        this.closeMenus();
      }
      if (
        !this.settings.hidden &&
        !this.settings.contains(target) &&
        !targetBelongs(target, "[aria-label='Settings']")
      ) {
        this.closeSettings();
      }
      if (!this.context.hidden && !this.context.contains(target)) this.context.hidden = true;
    });

    window.addEventListener("keydown", (event) => this.onKey(event), true);
    window.addEventListener("keyup", (event) => this.onKeyUp(event), true);
    // A release that happens while the window is unfocused never arrives.
    window.addEventListener("blur", () => this.cancelSpace());
    window.addEventListener("pointerup", (event) => {
      if (event.button === 0) this.endClickHold(false);
    });
    window.addEventListener("pointercancel", () => this.endClickHold(true));
    window.addEventListener("blur", () => this.endClickHold(true));
    // The mouse's back button goes home, like a browser's back.
    window.addEventListener("mouseup", (event) => {
      if (event.button !== 3 || this.homeActive) return;
      event.preventDefault();
      if (this.editing) this.actions.leaveEdit();
      else this.actions.goHome();
    });
    window.addEventListener("dragover", (event) => {
      if (this.nativeDrag) return;
      event.preventDefault();
      this.setDragHover(true);
    });
    window.addEventListener("dragleave", (event) => {
      if (this.nativeDrag) return;
      if (event.relatedTarget == null) this.setDragHover(false);
    });
    window.addEventListener("drop", (event) => {
      event.preventDefault();
      this.setDragHover(false);
      if (this.nativeDrag) return;
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length > 0) this.actions.filesDropped(files);
    });
  }

  /**
   * The visible track is only 3px tall and lives in a pop-out that opens on hover.
   * While a drag is in progress the pop-out must stay open even when the
   * pointer drifts off the track, so the slider captures the pointer and the
   * volume group carries `is-dragging` until the button is released.
   */
  private bindVolumeDrag(): void {
    const slider = this.volumeSlider;
    const group = slider.closest<HTMLElement>(".volume");
    let dragging = -1;
    const end = (event: PointerEvent) => {
      if (event.pointerId !== dragging) return;
      dragging = -1;
      group?.classList.remove("is-dragging");
      if (slider.hasPointerCapture?.(event.pointerId))
        slider.releasePointerCapture(event.pointerId);
      slider.blur();
      this.scheduleHide();
    };
    slider.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      dragging = event.pointerId;
      group?.classList.add("is-dragging");
      try {
        slider.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointers cannot be captured. The class still holds the pop-out open.
      }
      this.wakeControls();
    });
    slider.addEventListener("pointermove", (event) => {
      if (event.pointerId !== dragging) return;
      const rect = slider.getBoundingClientRect();
      if (rect.width <= 0) return;
      // With the pointer captured the native range input stops tracking once
      // the pointer leaves it vertically, so set the value from x ourselves.
      // Same mapping as the native input: the thumb centre travels between
      // half a thumb in from either end.
      const inset = VOLUME_THUMB_PX / 2;
      const span = Math.max(1, rect.width - VOLUME_THUMB_PX);
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left - inset) / span));
      const value = Math.round(ratio * 100) / 100;
      if (Number(slider.value) !== value) {
        slider.value = String(value);
        this.actions.setVolume(value);
      }
    });
    slider.addEventListener("pointerup", end);
    slider.addEventListener("pointercancel", end);
    slider.addEventListener("lostpointercapture", end);
  }

  isVolumeDragging(): boolean {
    return this.volumeSlider.closest(".volume")?.classList.contains("is-dragging") ?? false;
  }

  private onKey(event: KeyboardEvent): void {
    if (this.homeActive && this.root.isConnected && event.key === "F5") {
      event.preventDefault();
      if (!event.repeat) this.actions.refreshHome?.();
      return;
    }
    // A dialog (tag editor) owns the keyboard while it is open.
    if (inModal(event.target)) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o" && !event.shiftKey) {
      event.preventDefault();
      this.actions.openVideo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "q") {
      event.preventDefault();
      this.actions.quit();
      return;
    }
    if (isTypingTarget(event.target)) return;
    // On the home screen the keys belong to the cards and buttons.
    if (this.homeActive) {
      if (event.key === "Escape" && this.isOverlayOpen()) {
        event.preventDefault();
        this.closeMenus();
      }
      return;
    }
    if (!this.editing && isEditEntry(event)) {
      event.preventDefault();
      this.actions.enterEdit();
      return;
    }
    if (this.editing && this.onEditKey(event)) return;
    if (isHomeKey(event) && !this.isOverlayOpen()) {
      event.preventDefault();
      this.actions.goHome();
      return;
    }
    if (this.isOverlayOpen() && event.key !== "Escape") return;
    if (isPlainSpace(event)) {
      event.preventDefault();
      this.onSpaceDown(event.repeat);
      return;
    }
    const action = mapShortcut({
      key: event.key,
      code: event.code,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      repeat: event.repeat,
    });
    if (!action) return;
    event.preventDefault();
    if (action.type === "escape") {
      if (this.isOverlayOpen()) {
        this.closeMenus();
        this.closeSettings();
        this.context.hidden = true;
        return;
      }
    }
    if (action.type === "next") {
      this.actions.next();
      return;
    }
    if (
      action.type === "seek" ||
      action.type === "seek-ratio" ||
      action.type === "seek-start" ||
      action.type === "seek-end"
    ) {
      this.preview.hold();
    }
    this.actions.shortcut(action);
  }

  /**
   * Keys while editing: Esc/Back leave (E never toggles), T/S/Delete edit,
   * Ctrl+Z/Y undo and redo. Seeks, volume, mute, fullscreen and captions fall
   * through to the normal shortcuts. True when the key is consumed.
   */
  private onEditKey(event: KeyboardEvent): boolean {
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (event.key === "Escape") {
      event.preventDefault();
      if (this.isOverlayOpen()) {
        this.closeMenus();
        this.closeSettings();
        this.context.hidden = true;
        return true;
      }
      this.actions.leaveEdit();
      return true;
    }
    if (plain && event.key === "Backspace") {
      event.preventDefault();
      this.actions.leaveEdit();
      return true;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        this.actions.editUndo();
        return true;
      }
      if (key === "y") {
        event.preventDefault();
        this.actions.editRedo();
        return true;
      }
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.shiftKey) {
      if (event.key.toLowerCase() === "z") {
        event.preventDefault();
        this.actions.editRedo();
        return true;
      }
    }
    if (!plain) return false;
    // Handle arrows nudge the grip themselves; the global seek stays out.
    if (
      (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
      event.target instanceof Node &&
      targetBelongs(event.target, ".edit-handle")
    ) {
      return true;
    }
    const key = event.key.toLowerCase();
    if (key === "e") return true;
    if (key === "t" && !event.shiftKey) {
      event.preventDefault();
      this.actions.editTool("trim");
      return true;
    }
    if (key === "s" && !event.shiftKey) {
      event.preventDefault();
      this.actions.editTool("split");
      return true;
    }
    if (event.key === "Delete" && !event.shiftKey) {
      event.preventDefault();
      this.actions.editTool("delete");
      return true;
    }
    return false;
  }

  /**
   * A tap toggles play/pause on release; a hold past SPACE_HOLD_MS plays at 2x
   * until release. Auto-repeat keydowns while held are ignored.
   */
  private onSpaceDown(repeat: boolean): void {
    if (repeat || this.spaceDown) return;
    this.spaceDown = true;
    window.clearTimeout(this.spaceTimer);
    this.spaceTimer = window.setTimeout(() => {
      this.spaceTimer = 0;
      if (!this.spaceDown) return;
      this.spaceBoosting = true;
      this.actions.startBoost();
    }, SPACE_HOLD_MS);
  }

  private onKeyUp(event: KeyboardEvent): void {
    if (event.key !== " " || !this.spaceDown) return;
    // Also stops a focused button from turning the release into a click.
    event.preventDefault();
    this.spaceDown = false;
    if (this.spaceTimer) {
      window.clearTimeout(this.spaceTimer);
      this.spaceTimer = 0;
      this.actions.shortcut({ type: "toggle-play" });
      return;
    }
    if (this.spaceBoosting) {
      this.spaceBoosting = false;
      this.actions.endBoost();
    }
  }

  /**
   * Left button on the video: a click still toggles play/pause, while holding
   * it past CLICK_HOLD_MS plays at 2x until release, like YouTube.
   */
  private onGestureDown(event: PointerEvent): void {
    if (event.button !== 0 || this.state?.phase !== "ready") return;
    this.swallowClick = false;
    window.clearTimeout(this.clickTimer);
    this.clickTimer = window.setTimeout(() => {
      this.clickTimer = 0;
      this.clickBoosting = true;
      this.actions.startBoost();
    }, CLICK_HOLD_MS);
  }

  /** Mouse released (or the press was interrupted): end a pending hold or boost. */
  private endClickHold(cancelled: boolean): void {
    if (this.clickTimer) {
      window.clearTimeout(this.clickTimer);
      this.clickTimer = 0;
    }
    if (!this.clickBoosting) return;
    this.clickBoosting = false;
    this.swallowClick = !cancelled;
    this.actions.endBoost();
  }

  /** Focus lost mid-press: drop a pending tap and end any boost. */
  private cancelSpace(): void {
    window.clearTimeout(this.spaceTimer);
    this.spaceTimer = 0;
    this.spaceDown = false;
    if (this.spaceBoosting) {
      this.spaceBoosting = false;
      this.actions.endBoost();
    }
  }

  private onScrubStart(event: PointerEvent): void {
    if (event.button !== 0 || !this.state || this.state.duration <= 0) return;
    this.scrubbing = true;
    this.progress.classList.add("is-scrubbing");
    this.progress.setPointerCapture(event.pointerId);
    this.seekFromPointer(event);
    this.placeTooltip(event);
    this.wakeControls();
  }

  private onScrubMove(event: PointerEvent): void {
    if (!this.state || this.state.duration <= 0) return;
    if (this.scrubbing) this.seekFromPointer(event);
    this.placeTooltip(event);
  }

  private onScrubEnd(event: PointerEvent): void {
    if (!this.scrubbing) return;
    this.scrubbing = false;
    this.progress.classList.remove("is-scrubbing");
    this.seekFromPointer(event);
    const rect = this.progress.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (inside) this.tooltip.hidden = false;
    else this.hideTooltip();
    if (!inside) this.setHoverSegment(null);
  }

  private seekFromPointer(event: PointerEvent): void {
    const ratio = this.ratioFromEvent(event);
    this.preview.hold();
    this.actions.seekRatio(ratio);
  }

  private placeTooltip(event: PointerEvent): void {
    if (!this.state) return;
    const rect = this.progress.getBoundingClientRect();
    const ratio = this.ratioFromEvent(event);
    const time = ratio * this.state.duration;
    this.setHoverSegment(ratio);
    const chapter = chapterAt(this.state.chapters, time);
    this.tooltipTime.textContent = formatTime(time, this.state.duration >= 3600);
    this.tooltipChapter.textContent = chapter?.title ?? "";
    this.tooltipChapter.hidden = !chapter;
    const previewing = this.preview.available;
    this.tooltip.classList.toggle("has-preview", previewing);
    if (previewing) this.preview.request(time, this.state.duration);
    this.tooltip.hidden = false;
    const width = this.tooltip.offsetWidth || 48;
    const x = ratio * rect.width;
    const clamped = Math.min(rect.width - width / 2 - 8, Math.max(width / 2 + 8, x));
    this.tooltip.style.left = `${clamped}px`;
  }

  /**
   * Which file the seek-bar preview shows frames from; null turns previews
   * off (the tooltip shows only the time).
   */
  setPreviewSource(source: MediaSource | null): void {
    this.preview.setSource(source);
    this.tooltipImage.hidden = true;
    this.tooltipImage.removeAttribute("src");
    this.tooltip.classList.toggle("has-preview", this.preview.available);
  }

  private showPreviewFrame(url: string | null): void {
    if (!url) {
      this.tooltipImage.hidden = true;
      this.tooltipImage.removeAttribute("src");
      this.tooltip.classList.toggle("has-preview", this.preview.available);
      return;
    }
    if (this.tooltipImage.getAttribute("src") !== url) this.tooltipImage.src = url;
    this.tooltipImage.hidden = false;
  }

  private hideTooltip(): void {
    this.tooltip.hidden = true;
    this.preview.cancel();
  }

  private ratioFromEvent(event: PointerEvent): number {
    const rect = this.progress.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  }

  private toggleMenu(name: MenuName): void {
    this.closeSettings();
    this.context.hidden = true;
    if (this.menuName === name) {
      this.closeMenus();
      return;
    }
    this.menuName = name;
    this.paintMenu();
    const button = this.menuButtons[name];
    const rect = button.getBoundingClientRect();
    const parent =
      button.offsetParent instanceof HTMLElement
        ? button.offsetParent.getBoundingClientRect()
        : rect;
    this.menu.style.left = `${rect.left - parent.left}px`;
    this.menu.hidden = false;
    for (const key of Object.keys(this.menuButtons) as MenuName[]) {
      this.menuButtons[key].setAttribute("aria-expanded", key === name ? "true" : "false");
    }
    this.wakeControls();
  }

  private paintMenu(): void {
    const state = this.state;
    this.menu.replaceChildren();
    const run = (fn: () => void) => () => {
      this.closeMenus();
      this.context.hidden = true;
      fn();
    };
    if (this.menuName === "file") {
      this.menu.append(
        menuItem(
          "Open…",
          "Ctrl+O",
          run(() => this.actions.openVideo()),
        ),
        menuItem(
          "Open subtitle…",
          "",
          run(() => this.actions.openSubtitle()),
          this.homeActive,
        ),
      );
      if (this.nativeDrag) {
        this.menu.append(
          separator(),
          menuItem(
            "Add folder to Home…",
            "",
            run(() => this.actions.addFolder()),
          ),
          separator(),
          menuItem(
            "Quit",
            "Ctrl+Q",
            run(() => this.actions.quit()),
          ),
        );
      }
    } else if (this.menuName === "playback") {
      this.menu.append(
        menuItem(
          state?.playing ? "Pause" : "Play",
          "K",
          run(() => this.actions.togglePlay()),
          this.homeActive,
        ),
        menuItem(
          "Next",
          "Shift+N",
          run(() => this.actions.next()),
          this.homeActive || !state?.hasNext,
        ),
        menuItem(
          state?.muted ? "Unmute" : "Mute",
          "M",
          run(() => this.actions.toggleMute()),
          this.homeActive,
        ),
        menuItem(
          "Edit video",
          "E",
          run(() => this.actions.enterEdit()),
          this.homeActive || this.editing || !editableState(state),
        ),
      );
    } else if (this.menuName === "view") {
      this.menu.append(
        menuItem(
          "Home",
          "Backspace",
          run(() => this.actions.goHome()),
          this.homeActive,
        ),
        separator(),
        menuItem(
          state?.theater ? "Leave theater mode" : "Theater mode",
          "T",
          run(() => this.actions.toggleTheater()),
        ),
        menuItem(
          state?.fullscreen ? "Exit fullscreen" : "Fullscreen",
          "F",
          run(() => this.actions.toggleFullscreen()),
          this.homeActive,
        ),
        separator(),
      );
      const setSubfolderPlaylists = this.actions.setSubfolderPlaylists?.bind(this.actions);
      if (setSubfolderPlaylists) {
        const checked = this.actions.subfolderPlaylists?.() ?? true;
        this.menu.append(
          menuItem(
            "Treat subfolders as separate playlists",
            "",
            run(() => setSubfolderPlaylists(!checked)),
            false,
            checked,
          ),
        );
      }
      this.menu.append(
        menuItem(
          "Clear watch history…",
          "",
          run(() => this.actions.clearHistory()),
        ),
      );
    } else if (this.menuName === "help") {
      const note = document.createElement("div");
      note.className = "menu-note";
      note.textContent = `Glint ${APP_VERSION}`;
      const credit = document.createElement("div");
      credit.className = "menu-note";
      credit.textContent =
        "Plays more formats with FFmpeg (ffmpeg.org), licensed under the LGPLv2.1.";
      const checkForUpdates = this.actions.checkForUpdates?.bind(this.actions);
      if (checkForUpdates) {
        this.menu.append(
          menuItem(
            "Check for updates…",
            "",
            run(() => checkForUpdates()),
            !this.nativeDrag,
          ),
        );
      }
      this.menu.append(
        menuItem(
          "Star Glint on GitHub",
          "",
          run(() => this.actions.starOnGitHub()),
        ),
        separator(),
        note,
        credit,
      );
    }
  }

  private closeMenus(): void {
    this.menuName = null;
    this.menu.hidden = true;
    for (const button of Object.values(this.menuButtons))
      button.setAttribute("aria-expanded", "false");
    this.scheduleHide();
  }

  private toggleSettings(): void {
    if (this.settingsOpen) {
      this.closeSettings();
      return;
    }
    this.closeMenus();
    this.context.hidden = true;
    this.settingsOpen = true;
    this.settingsPage = "main";
    this.settings.hidden = false;
    this.paintSettings();
    this.wakeControls();
  }

  private closeSettings(): void {
    this.settingsOpen = false;
    this.settings.hidden = true;
    this.scheduleHide();
  }

  private openSettingsPage(page: SettingsPage): void {
    this.settingsPage = page;
    this.paintSettings(true);
  }

  private paintSettings(animate = false): void {
    const state = this.state;
    this.settings.replaceChildren();
    this.settings.classList.toggle("is-wide", this.settingsPage === "eq-bands");
    if (!state) return;
    this.settingsPainted = settingsKey(this.settingsPage, state);
    if (this.settingsPage === "main") {
      this.settings.append(
        settingsRow("Playback speed", formatRate(state.rate), () => this.openSettingsPage("speed")),
        settingsRow("Subtitles", subtitleSummary(state), () => this.openSettingsPage("subtitles")),
      );
      if (state.audioTracks.length > 1) {
        this.settings.append(
          settingsRow("Audio track", audioSummary(state), () => this.openSettingsPage("audio")),
        );
      }
      this.settings.append(
        settingsRow("Equalizer", eqLabel(state.equalizer), () =>
          this.openSettingsPage("equalizer"),
        ),
      );
      this.finishSettingsPaint(animate);
      return;
    }
    const back = document.createElement("button");
    back.type = "button";
    back.className = "settings-back";
    back.innerHTML = icon("back");
    const label = document.createElement("span");
    label.textContent = SETTINGS_TITLES[this.settingsPage];
    back.append(label);
    back.addEventListener("click", () => {
      this.openSettingsPage(this.settingsPage === "eq-bands" ? "equalizer" : "main");
    });
    this.settings.append(back);
    switch (this.settingsPage) {
      case "speed":
        for (const rate of PLAYBACK_RATES) {
          const selected = Math.abs(rate - state.rate) < 0.001;
          this.settings.append(
            settingsCheck(formatRate(rate), selected, () => {
              this.actions.setRate(rate);
            }),
          );
        }
        break;
      case "subtitles":
        this.paintSubtitles(state);
        break;
      case "audio":
        this.paintAudio(state);
        break;
      case "equalizer":
        this.paintEqualizer(state);
        break;
      case "eq-bands":
        this.paintEqBands(state);
        break;
    }
    this.finishSettingsPaint(animate);
  }

  private paintSubtitles(state: PlayerState): void {
    this.settings.append(
      settingsCheck("Off", !state.captionsOn, () => this.actions.selectTrack(null)),
    );
    for (const track of state.tracks) {
      const selected = state.captionsOn && state.activeTrackId === track.id;
      const row = settingsCheck(
        track.loading ? `${track.label} (loading…)` : track.label,
        selected,
        () => this.actions.selectTrack(track.id),
        track.disabled ? (track.note ?? "Not supported") : null,
      );
      if (track.disabled) row.disabled = true;
      this.settings.append(row);
    }
    const load = document.createElement("button");
    load.type = "button";
    load.className = "settings-row";
    load.textContent = "Load from file…";
    load.addEventListener("click", () => {
      this.closeSettings();
      this.actions.openSubtitle();
    });
    this.settings.append(load);
  }

  private paintAudio(state: PlayerState): void {
    for (const track of state.audioTracks) {
      const row = settingsCheck(
        track.label,
        state.activeAudioTrack === track.index,
        () => this.actions.selectAudioTrack(track.index),
        track.disabled ? "Glint can't play this track" : null,
      );
      if (track.disabled || state.switchingAudio) row.disabled = true;
      this.settings.append(row);
    }
    // "Prefer Arabic in every video": the saved preference, and the language playing now.
    const preferred = languageCode(state.audioLanguage);
    const active = state.audioTracks.find((track) => track.index === state.activeAudioTrack);
    const activeCode = languageCode(active?.language);
    const rows: { code: string; tag: string; on: boolean }[] = [];
    if (preferred && state.audioLanguage) {
      rows.push({ code: preferred, tag: state.audioLanguage, on: true });
    }
    if (activeCode && active?.language && activeCode !== preferred) {
      rows.push({ code: activeCode, tag: active.language, on: false });
    }
    if (rows.length > 0) this.settings.append(settingsDivider());
    for (const row of rows) {
      const name = languageName(row.tag) ?? row.code.toUpperCase();
      this.settings.append(
        settingsCheck(`Prefer ${name} in every video`, row.on, () =>
          this.actions.setAudioLanguage(row.on ? null : row.tag),
        ),
      );
    }
  }

  private paintEqualizer(state: PlayerState): void {
    const eq = state.equalizer;
    this.settings.append(
      settingsCheck("Off", !eq.enabled, () => this.actions.setEqualizerEnabled(false)),
    );
    for (const preset of EQ_PRESETS) {
      this.settings.append(
        settingsCheck(preset.label, eq.enabled && eq.preset === preset.id, () =>
          this.actions.setEqualizerPreset(preset.id),
        ),
      );
    }
    this.settings.append(
      settingsCheck("Custom", eq.enabled && eq.preset === "custom", () => {
        this.actions.setEqualizerPreset("custom");
        this.openSettingsPage("eq-bands");
      }),
      settingsRow("Adjust bands", "", () => this.openSettingsPage("eq-bands")),
    );
  }

  private paintEqBands(state: PlayerState): void {
    const eq = state.equalizer;
    const grid = document.createElement("div");
    grid.className = "eq-bands";
    EQ_BANDS.forEach((frequency, band) => {
      const column = document.createElement("label");
      column.className = "eq-band";
      const value = document.createElement("span");
      value.className = "eq-value";
      value.textContent = formatDb(eq.gains[band] ?? 0);
      const slider = document.createElement("input");
      slider.type = "range";
      slider.className = "eq-slider";
      slider.dataset.band = String(band);
      slider.min = String(EQ_MIN_DB);
      slider.max = String(EQ_MAX_DB);
      slider.step = "1";
      slider.value = String(eq.gains[band] ?? 0);
      slider.setAttribute("aria-label", `${formatFrequency(frequency)}Hz`);
      slider.setAttribute("aria-valuetext", `${formatDb(eq.gains[band] ?? 0)} dB`);
      slider.addEventListener("input", () => {
        const db = Number(slider.value);
        value.textContent = formatDb(db);
        slider.setAttribute("aria-valuetext", `${formatDb(db)} dB`);
        this.actions.setEqualizerGain(band, db);
      });
      const name = document.createElement("span");
      name.className = "eq-freq";
      name.textContent = formatFrequency(frequency);
      column.append(value, slider, name);
      grid.append(column);
    });
    const footer = document.createElement("div");
    footer.className = "eq-footer";
    const status = document.createElement("span");
    status.className = "eq-state";
    status.textContent = eqStatus(eq);
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "eq-reset";
    reset.textContent = "Reset";
    reset.addEventListener("click", () => this.actions.resetEqualizer());
    footer.append(status, reset);
    this.settings.append(grid, footer);
  }

  /** Brings the band sliders and status in line with the state (Reset, a preset, turning on). */
  private updateEqBands(state: PlayerState): void {
    const eq = state.equalizer;
    for (const slider of this.settings.querySelectorAll<HTMLInputElement>(".eq-slider")) {
      const gain = eq.gains[Number(slider.dataset.band)] ?? 0;
      if (Number(slider.value) === gain) continue;
      slider.value = String(gain);
      slider.setAttribute("aria-valuetext", `${formatDb(gain)} dB`);
      const value = slider.parentElement?.querySelector(".eq-value");
      if (value) value.textContent = formatDb(gain);
    }
    const status = this.settings.querySelector(".eq-state");
    if (status && status.textContent !== eqStatus(eq)) status.textContent = eqStatus(eq);
  }

  private finishSettingsPaint(animate: boolean): void {
    if (!animate) return;
    this.settings.dataset.dir = this.settingsPage === "main" ? "back" : "forward";
    this.settings.classList.remove("panel-swap");
    void this.settings.offsetWidth;
    this.settings.classList.add("panel-swap");
  }

  private openContext(x: number, y: number): void {
    this.closeMenus();
    this.closeSettings();
    const state = this.state;
    const run = (fn: () => void) => () => {
      this.context.hidden = true;
      fn();
    };
    this.context.replaceChildren(
      menuItem(
        "Open…",
        "",
        run(() => this.actions.openVideo()),
      ),
      menuItem(
        "Open subtitle…",
        "",
        run(() => this.actions.openSubtitle()),
      ),
      separator(),
      menuItem(
        state?.playing ? "Pause" : "Play",
        "K",
        run(() => this.actions.togglePlay()),
      ),
      menuItem(
        "Fullscreen",
        "F",
        run(() => this.actions.toggleFullscreen()),
      ),
      menuItem(
        "Edit video",
        "E",
        run(() => this.actions.enterEdit()),
        this.editing || !editableState(state),
      ),
      separator(),
      ...(this.actions.editTags
        ? [
            menuItem(
              "Edit tags\u2026",
              "",
              run(() => this.actions.editTags?.()),
              !(this.actions.canEditTags?.() ?? true),
            ),
          ]
        : []),
      menuItem(
        "Home",
        "Backspace",
        run(() => this.actions.goHome()),
      ),
    );
    this.context.hidden = false;
    const rect = this.player.getBoundingClientRect();
    const width = 220;
    const height = this.context.offsetHeight || 266;
    const left = Math.min(rect.width - width - 8, Math.max(8, x - rect.left));
    const top = Math.min(rect.height - height - 8, Math.max(8, y - rect.top));
    this.context.style.left = `${left}px`;
    this.context.style.top = `${top}px`;
  }

  private onPointerMove(event: PointerEvent): void {
    if (Date.now() < this.suppressPointerUntil) return;
    const dx = event.clientX - this.pointerX;
    const dy = event.clientY - this.pointerY;
    // The progress bar moves under a stationary cursor, and hiding the cursor
    // can emit a pointermove. Neither is the viewer reaching for the controls.
    if (Number.isFinite(this.pointerX) && dx * dx + dy * dy < 4) return;
    this.pointerX = event.clientX;
    this.pointerY = event.clientY;
    this.wakeControls();
  }

  private wakeControls(): void {
    this.setControlsVisible(true);
    this.scheduleHide();
  }

  private scheduleHide(): void {
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => {
      if (!this.state?.playing || this.pointerIdleBlocked() || this.scrubbing) return;
      this.setControlsVisible(false);
    }, 3000);
  }

  private setControlsVisible(visible: boolean): void {
    const hide = !visible && Boolean(this.state?.playing) && !this.pointerIdleBlocked();
    const wasHidden = this.player.classList.contains("controls-hidden");
    this.player.classList.toggle("controls-hidden", hide);
    // The floating theater-mode top bar hides and shows with the controls.
    this.root.classList.toggle("is-idle", hide);
    if (hide && !wasHidden) this.suppressPointerUntil = Date.now() + 200;
  }

  private pointerIdleBlocked(): boolean {
    return (
      this.isOverlayOpen() ||
      this.scrubbing ||
      this.isVolumeDragging() ||
      (this.menubarHover && this.floatingMenubar())
    );
  }

  /** Theater mode on the player: the top bar floats over the video. */
  private floatingMenubar(): boolean {
    return Boolean(this.state?.theater) && !this.state?.fullscreen && !this.homeActive;
  }
}

/** Edit mode needs a loaded video with a real duration, never Home. */
function editableState(state: PlayerState | null | undefined): boolean {
  if (!state || state.phase !== "ready") return false;
  return Number.isFinite(state.duration) && state.duration > 0;
}

/** E (no modifiers) opens Edit mode, never while typing or on Home. */
function isEditEntry(event: KeyboardEvent): boolean {
  return (
    (event.key === "e" || event.key === "E") &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  );
}

/** Backspace goes back to the home screen, like Back in a browser. */
function isHomeKey(event: KeyboardEvent): boolean {
  return (
    event.key === "Backspace" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey
  );
}

function audioSummary(state: PlayerState): string {
  if (state.switchingAudio) return "Switching…";
  const active = state.audioTracks.find((track) => track.index === state.activeAudioTrack);
  if (!active) return "Default";
  return languageName(active.language) ?? `Track ${active.index + 1}`;
}

/** "+3", "0", "−4" (a real minus sign, like the subtitle delay). */
export function formatDb(db: number): string {
  if (db === 0) return "0";
  return db > 0 ? `+${db}` : `\u2212${Math.abs(db)}`;
}

/** 32, 125, 1k, 16k. */
export function formatFrequency(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : String(hz);
}

/**
 * What a settings page shows, as a string: the panel repaints only when it
 * changes. The band sliders page leaves out the gains it is setting itself,
 * so dragging a slider never rebuilds it under the pointer.
 */
function settingsKey(page: SettingsPage, state: PlayerState): string {
  const eq = state.equalizer;
  switch (page) {
    case "main":
      return JSON.stringify([
        state.rate,
        subtitleSummary(state),
        state.audioTracks.length,
        audioSummary(state),
        eqLabel(eq),
      ]);
    case "speed":
      return String(state.rate);
    case "subtitles":
      return JSON.stringify([state.captionsOn, state.activeTrackId, state.tracks]);
    case "audio":
      return JSON.stringify([
        state.audioTracks,
        state.activeAudioTrack,
        state.switchingAudio,
        state.audioLanguage,
      ]);
    case "equalizer":
      return JSON.stringify([eq.enabled, eq.preset]);
    case "eq-bands":
      // Painted once; `updateEqBands` keeps the sliders current without
      // replacing the one being dragged.
      return "eq-bands";
  }
}

function eqStatus(eq: PlayerState["equalizer"]): string {
  return eq.enabled ? eqLabel(eq) : "Off: move a slider to turn it on";
}

function subtitleSummary(state: PlayerState): string {
  if (!state.captionsOn) return "Off";
  return state.tracks.find((track) => track.id === state.activeTrackId)?.label ?? "On";
}

function menuChanged(previous: PlayerState | null, state: PlayerState): boolean {
  if (!previous) return true;
  return (
    previous.playing !== state.playing ||
    previous.hasNext !== state.hasNext ||
    previous.muted !== state.muted ||
    previous.theater !== state.theater ||
    previous.fullscreen !== state.fullscreen ||
    previous.phase !== state.phase
  );
}

function sameRanges(
  a: { start: number; end: number }[],
  b: { start: number; end: number }[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((range, index) => range.start === b[index].start && range.end === b[index].end);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function button(className: string, label: string, glyph: IconName): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.setAttribute("aria-label", label);
  node.innerHTML = icon(glyph);
  return node;
}

function iconButton(glyph: IconName, label: string): HTMLButtonElement {
  const node = button("icon-btn", label, glyph);
  node.dataset.tip = label;
  return node;
}

function menuButton(label: string): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "menu-btn";
  node.textContent = label;
  node.setAttribute("aria-expanded", "false");
  node.setAttribute("aria-haspopup", "menu");
  return node;
}

function menuItem(
  label: string,
  kbd: string,
  onClick: () => void,
  disabled = false,
  checked?: boolean,
): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "menu-item";
  node.disabled = disabled;
  if (checked !== undefined) {
    node.setAttribute("role", "menuitemcheckbox");
    node.setAttribute("aria-checked", String(checked));
    const mark = el("span", "check");
    mark.setAttribute("aria-hidden", "true");
    if (checked) mark.innerHTML = icon("check");
    node.append(mark);
  }
  const text = document.createElement("span");
  text.textContent = label;
  node.append(text);
  if (kbd) {
    const hint = document.createElement("span");
    hint.className = "kbd";
    hint.textContent = kbd;
    node.append(hint);
  }
  node.addEventListener("click", () => onClick());
  return node;
}

function inModal(target: EventTarget | null): boolean {
  return (
    typeof Element !== "undefined" &&
    target instanceof Element &&
    target.closest(".glint-modal") != null
  );
}

function settingsDivider(): HTMLElement {
  const node = document.createElement("div");
  node.className = "settings-divider";
  return node;
}

function separator(): HTMLElement {
  const node = document.createElement("div");
  node.className = "menu-sep";
  return node;
}

function settingsRow(label: string, value: string, onClick: () => void): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "settings-row";
  const name = document.createElement("span");
  name.textContent = label;
  const aside = document.createElement("span");
  aside.className = "settings-value";
  aside.textContent = value;
  aside.insertAdjacentHTML("beforeend", icon("chevron"));
  node.append(name, aside);
  node.addEventListener("click", onClick);
  return node;
}

function settingsCheck(
  label: string,
  selected: boolean,
  onClick: () => void,
  note: string | null = null,
): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "settings-row";
  node.setAttribute("role", "menuitemradio");
  node.setAttribute("aria-checked", selected ? "true" : "false");
  const mark = document.createElement("span");
  mark.className = "check";
  if (selected) mark.innerHTML = icon("check");
  const text = document.createElement("span");
  text.className = "settings-label";
  text.textContent = label;
  if (note) {
    const small = document.createElement("small");
    small.className = "settings-note";
    small.textContent = note;
    text.append(small);
  }
  node.append(mark, text);
  node.addEventListener("click", onClick);
  return node;
}

function targetBelongs(target: Node, selector: string): boolean {
  return target instanceof Element && Boolean(target.closest(selector));
}

function isPlainSpace(event: KeyboardEvent): boolean {
  return event.key === " " && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}
