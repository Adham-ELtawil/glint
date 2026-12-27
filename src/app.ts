import "@fontsource/roboto/400.css";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";
import { selfUpdates, storeUpdater } from "./distribution";
import { dailyCheckGate } from "./update/daily";
import { createHistoryStore, type HistoryEntry } from "./home/history-store";
import { offlineLibrary, type FolderScan, type LibraryFolder } from "./home/library";
import { buildHomeModel, pathKey, samePath } from "./home/model";
import { loadSubfolderPlaylists, saveSubfolderPlaylists } from "./home/prefs";
import { createTagStore, suggestTags } from "./home/tags";
import { ThumbnailService } from "./home/thumbnails";
import { titleOf } from "./home/format";
import { sourceFromItem } from "./model/media";
import type { OpenedMedia, PlaylistItem } from "./model/media";
import * as browser from "./platform/browser";
import * as desktop from "./platform/tauri";
import { createBackend } from "./player/create-backend";
import { PlayerController } from "./player/controller";
import { isVideoFilename } from "./player/playlist";
import { createResumeStore } from "./player/resume-store";
import type { ShortcutAction } from "./player/shortcuts";
import { srtToVtt, subtitleFormat } from "./player/subtitles";
import { HomeView, type HomeActions } from "./ui/home";
import { StarCard } from "./ui/star-card";
import { TagDialog } from "./ui/tag-dialog";
import { UpdateToast } from "./ui/update-toast";
import { PlayerView, type ViewActions } from "./ui/view";
import { EditorController } from "./editor/controller";
import { EditorView } from "./editor/view";
import { StarPromptController } from "./star/controller";
import { STAR_URL } from "./star/schedule";
import { UpdateController } from "./update/controller";
import { takeWhatsNew } from "./update/whats-new";
import changelog from "../CHANGELOG.md?raw";
import { APP_VERSION } from "./version";

/** Minimum time before another automatic rescan. */
const RESCAN_AFTER_MS = 3_000;

export async function start(root: HTMLElement): Promise<void> {
  const native = desktop.isTauri();
  // The Microsoft Store build has no updater of its own: the Store updates it.
  const selfUpdate = selfUpdates(native);
  const backend = createBackend();
  const store = createResumeStore(localStorage);
  const history = createHistoryStore(localStorage);
  const tags = createTagStore(localStorage);
  let subfolderPlaylists = loadSubfolderPlaylists(localStorage);
  // The file in the player, for "Edit tags…" there. Null for a browser blob.
  let playing: { path: string; filename: string } | null = null;
  const library = native ? desktop.desktopLibrary : offlineLibrary;
  const thumbs = new ThumbnailService(library);
  let folders: LibraryFolder[] = [];
  let scans: FolderScan[] = [];
  let scanning = library.available;
  let lastScan = 0;
  let lastScanDurationMs = 0;
  let scanRun = 0;
  const availability = new Map<string, boolean>();
  // Closures in `actions` capture this binding before the view exists, so it
  // cannot be a const. It is assigned exactly once, just below.
  // eslint-disable-next-line prefer-const
  let player!: PlayerController;
  // eslint-disable-next-line prefer-const
  let editor!: EditorController;
  let syncingChrome = false;

  /** Edits block only an in-flight export; everything else leaves first. */
  function leaveEditMode(): boolean {
    if (!editor.isEditing) return true;
    if (!editor.requestLeave()) return false;
    view.setEditMode(false);
    return true;
  }

  const actions: ViewActions = {
    openVideo: () => void openVideo(),
    openSubtitle: () => void openSubtitle(),
    quit: () => void quit(),
    togglePlay: () => {
      if (editor.isEditing) editor.togglePlay();
      else player.togglePlay();
    },
    seekRatio: (ratio) => player.seekRatio(ratio),
    setVolume: (volume) => player.setVolume(volume),
    toggleMute: () => player.toggleMute(),
    toggleCaptions: () => player.toggleCaptions(),
    selectTrack: (id) => player.selectTrack(id),
    selectAudioTrack: (index) => void player.selectAudioTrack(index),
    setAudioLanguage: (language) => player.setAudioLanguage(language),
    setEqualizerEnabled: (on) => player.setEqualizerEnabled(on),
    setEqualizerPreset: (id) => player.setEqualizerPreset(id),
    setEqualizerGain: (band, db) => player.setEqualizerGain(band, db),
    resetEqualizer: () => player.resetEqualizer(),
    setRate: (rate) => player.setRate(rate),
    next: () => void playNext(),
    toggleFullscreen: () => player.toggleFullscreen(),
    toggleTheater: () => player.toggleTheater(),
    replay: () => player.togglePlay(),
    startOver: () => player.startOver(),
    shortcut: (action) => onShortcut(action),
    startBoost: () => player.startBoost(),
    endBoost: () => player.endBoost(),
    filesDropped: (files) => void onFiles(files),
    goHome: () => showHome(),
    refreshHome: library.available
      ? () => {
          void refreshAvailability();
          void rescan();
        }
      : undefined,
    subfolderPlaylists: () => subfolderPlaylists,
    setSubfolderPlaylists: library.available
      ? (on) => {
          subfolderPlaylists = on;
          saveSubfolderPlaylists(localStorage, on);
          if (home.visible) void rescan();
        }
      : undefined,
    addFolder: () => void addFolder(),
    clearHistory: () => {
      showHome();
      home.confirmClearHistory();
    },
    checkForUpdates: selfUpdate ? () => void updates?.check(true) : undefined,
    starOnGitHub: () => star.openFromMenu(),
    editTags: () => {
      if (playing) editTags(playing.path, playing.filename);
    },
    canEditTags: () => playing != null,
    enterEdit: () => enterEditMode(),
    leaveEdit: () => void leaveEditMode(),
    editTool: (tool) => editor.setTool(tool),
    editUndo: () => editor.undo(),
    editRedo: () => editor.redo(),
  };

  const homeActions: HomeActions = {
    play: (path, options) => void playFromHome(path, options.fromStart),
    openFile: () => void openVideo(),
    addFolder: () => void addFolder(),
    removeFolder: (path) => void removeFolder(path),
    removeHistory: (id) => removeHistory(id),
    clearHistory: () => {
      // Tags are the user's own organising, not history: they stay.
      history.clear();
      store.forgetAll();
      home.toast("Watch history cleared");
    },
    editTags: (path, filename) => editTags(path, filename),
  };

  // Updates only exist in the desktop app; the browser build has no updater.
  // The Store build keeps the controller for the What's new card, but never
  // checks: its updater commands are not even built in.
  const updates = native
    ? new UpdateController(selfUpdate ? desktop.desktopUpdater : storeUpdater, {
        currentVersion: APP_VERSION,
        // The GitHub build checks by itself at most once a day (local date).
        autoCheckGate: dailyCheckGate(localStorage),
        render: (state) => {
          updateToast.render(state);
          updateShown = state.kind !== "idle";
          star.setCovered(updateShown || fullscreen);
          // Once the update card is closed, Home is a calm moment again.
          if (!updateShown && home.visible) star.offer();
        },
        // The installer quits Glint, so save the position first.
        beforeInstall: () => player.persist(),
      })
    : null;
  const updateToast = new UpdateToast({
    update: () => void updates?.install(),
    later: () => updates?.dismiss(),
    retry: () => updates?.retry(),
  });

  // "Star Glint on GitHub": rare, after real use, never over the update card.
  let updateShown = false;
  let fullscreen = false;
  const starCard = new StarCard({
    star: () => star.star(),
    notNow: () => star.notNow(),
    never: () => star.never(),
  });
  const star = new StarPromptController(localStorage, {
    render: (visible, preview) => starCard.render(visible, preview),
    openRepo: () => void openProjectPage(),
  });
  // Hidden test shortcut: shows the card now, without saving any answer.
  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey && event.shiftKey && event.altKey && event.code === "KeyS") {
      event.preventDefault();
      star.preview();
    }
  });

  const view = new PlayerView(root, actions, native);
  root.append(updateToast.root, starCard.root);
  backend.attach(view.videoSlot);
  player = new PlayerController(
    backend,
    store,
    {
      onState: (state) => {
        view.render(state);
        updates?.setFullscreen(state.fullscreen);
        fullscreen = state.fullscreen;
        star.setCovered(updateShown || fullscreen);
        star.notePlayback(state.playing && !state.buffering);
        // A finished video is a calm moment to ask.
        if (state.ended && !state.fullscreen) star.offer();
      },
      onFlash: (effect) => view.flash(effect),
      onTitle: (filename) => void setTitle(filename),
      onFullscreen: (on) => void applyFullscreen(on),
      onTheater: (on) => void applyTheater(on),
      onProgress: (id, position, duration) => history.progress(id, position, duration),
      onSource: (source) => {
        playing = source.path ? { path: source.path, filename: source.filename } : null;
        view.setPreviewSource(source);
      },
    },
    {
      tracks: native ? desktop.desktopTracks : undefined,
      eqStorage: localStorage,
    },
  );

  const editorView = new EditorView({
    onBack: () => void leaveEditMode(),
    onTool: (tool) => editor.setTool(tool),
    onUndo: () => editor.undo(),
    onRedo: () => editor.redo(),
    onSeek: (time, done) => editor.seek(time, done),
    onSelectPiece: (time) => editor.selectPiece(time),
    onHandle: (which, time, done) => editor.handle(which, time, done),
    onCancelHandle: (which) => editor.cancelHandleDrag(which),
    onTransport: (action) => editor.transport(action),
    onExport: (mode) => void editor.startExport(mode),
    onCancelExport: () => void editor.cancelExport(),
    onPlaySaved: (path) => void openPaths([path]),
  });
  view.attachEditor(editorView);
  editor = new EditorController({
    player,
    view: editorView,
    isNative: native,
    onState: (state) => view.render(state),
  });

  const home = new HomeView(homeActions, thumbs, native ? desktop.homePreviewUrl : undefined);
  view.stage.append(home.root);
  const tagDialog = new TagDialog(root);
  history.subscribe(() => renderHome());
  tags.subscribe(() => renderHome());
  window.addEventListener("focus", () => {
    if (home.visible) rescanIfStale();
  });

  document.addEventListener("fullscreenchange", () => {
    if (!native) player.noteFullscreen(document.fullscreenElement != null);
  });
  window.addEventListener("beforeunload", () => player.persist());

  if (native) {
    await desktop.onExternalOpen((paths) => void openPaths(paths));
    await desktop.onFileDrop({
      hover: (active) => view.setDragHover(active),
      drop: (paths) => void openPaths(paths),
    });
    try {
      await desktop.watchChrome((chrome) => {
        if (syncingChrome) return;
        player.noteFullscreen(chrome.fullscreen);
        player.noteTheater(chrome.theater);
      });
    } catch {
      // Window resize events are optional. Fullscreen still toggles on the button.
    }
    // Once after an update: what changed, from the changelog bundled with this build.
    const whatsNew = takeWhatsNew(localStorage, APP_VERSION, changelog);
    if (whatsNew) {
      // Existing users get the star card once, after the What's new card closes.
      star.noteUpdated();
      updates?.showWhatsNew(whatsNew.version, whatsNew.notes);
    }
    if (selfUpdate) updates?.scheduleAutoCheck();
    const launch = await desktop.takeLaunchFiles();
    if (launch.length > 0) await openPaths(launch);
    else showHome();
  } else {
    const sample = await browser.loadSample();
    if (sample) await playMedia(sample);
    else showHome();
  }

  function renderHome(): void {
    if (!home.visible) return;
    view.setHomeScanning(scanning);
    home.render(
      buildHomeModel({
        native: library.available,
        history: history.list(),
        availability,
        folders,
        scans,
        scanning,
        subfolderPlaylists,
        tags: tags.snapshot(),
      }),
    );
  }

  function editTags(path: string, filename: string): void {
    home.closeOverlays();
    const current = tags.get(path);
    tagDialog.open(
      {
        title: titleOf(filename),
        tags: current,
        suggestions: suggestTags(filename, current),
        known: tags.all().map((each) => each.tag),
      },
      (next) => {
        const changed = JSON.stringify(current) !== JSON.stringify(next);
        tags.set(path, next);
        if (changed && home.visible) home.toast(next.length > 0 ? "Tags saved" : "Tags removed");
      },
    );
  }

  function enterEditMode(): void {
    const state = player.getState();
    const id = player.currentId();
    if (!id || !playing || !editor.canEnter(state)) return;
    void editor.enter(id, playing.path, playing.filename, state).then((entered) => {
      if (entered) view.setEditMode(true);
    });
  }

  function showHome(): void {
    if (home.visible) return;
    if (!leaveEditMode()) return;
    const state = player.getState();
    if (state.fullscreen) player.setFullscreen(false);
    if (player.currentId()) player.suspend();
    view.setHomeActive(true);
    home.show();
    void setTitle(null);
    renderHome();
    void refreshAvailability();
    star.notePlayback(false);
    star.offer();
    rescanIfStale();
  }

  function showPlayer(): void {
    if (!home.visible) return;
    home.hide();
    view.setHomeActive(false);
    void setTitle(player.getState().filename);
  }

  /** Which history files are still on disk. Missing ones show as unavailable. */
  async function refreshAvailability(): Promise<void> {
    if (!library.available) return;
    const paths = history.list().map((entry) => entry.path);
    if (paths.length === 0) return;
    try {
      const infos = await library.mediaInfo(paths);
      let changed = false;
      for (const info of infos) {
        const key = pathKey(info.path);
        if (availability.get(key) !== info.exists) changed = true;
        availability.set(key, info.exists);
      }
      if (changed) renderHome();
    } catch {
      // Keep showing every card as available.
    }
  }

  function rescanIfStale(): void {
    const rescanAfter = Math.max(RESCAN_AFTER_MS, 3 * lastScanDurationMs);
    if (scanRun === 0 || (!scanning && Date.now() - lastScan >= rescanAfter)) void rescan();
  }

  async function rescan(): Promise<void> {
    if (!library.available) return;
    const run = ++scanRun;
    scanning = true;
    renderHome();
    const startedAt = Date.now();
    try {
      const nextFolders = await library.folders();
      const nextScans = await library.scan();
      if (run !== scanRun) return;
      folders = nextFolders;
      scans = nextScans;
    } catch {
      // A failed scan leaves the last result on screen.
    } finally {
      if (run === scanRun) {
        scanning = false;
        lastScan = Date.now();
        lastScanDurationMs = lastScan - startedAt;
        renderHome();
      }
    }
  }

  async function addFolder(): Promise<void> {
    if (!library.available) return;
    const path = await library.pickFolder(folders[0]?.path);
    if (!path) return;
    showHome();
    try {
      folders = await library.addFolder(path);
    } catch (error) {
      home.toast(messageOf(error));
      return;
    }
    renderHome();
    await rescan();
    const added = folders.find((folder) => samePath(folder.path, path));
    if (added) home.toast(`Added ${added.name} to Home`);
  }

  async function removeFolder(path: string): Promise<void> {
    const folder = folders.find((item) => samePath(item.path, path));
    try {
      folders = await library.removeFolder(path);
    } catch (error) {
      home.toast(messageOf(error));
      return;
    }
    scans = scans.filter((scan) => !samePath(scan.path, path));
    renderHome();
    home.toast(`Removed ${folder?.name ?? "folder"} from Home`, {
      label: "Undo",
      run: () => {
        void (async () => {
          try {
            folders = await library.addFolder(path);
          } catch (error) {
            home.toast(messageOf(error));
            return;
          }
          await rescan();
        })();
      },
    });
  }

  function removeHistory(id: string): void {
    const entry: HistoryEntry | null = history.get(id);
    if (!entry) return;
    const saved = store.file(id);
    history.remove(id);
    store.forget(id);
    home.toast("Removed from history", {
      label: "Undo",
      run: () => {
        history.restore(entry);
        if (saved) store.updateFile(id, saved);
      },
    });
  }

  async function playFromHome(path: string, fromStart: boolean): Promise<void> {
    const current = player.currentId();
    const state = player.getState();
    if (!fromStart && current && samePath(current, path) && state.phase === "ready") {
      showPlayer();
      player.resumePlayback();
      return;
    }
    await openPaths([path], { fromStart });
  }

  /** Every way of starting a video ends here, so the home screen gets out of the way. */
  async function playMedia(opened: OpenedMedia): Promise<void> {
    if (!leaveEditMode()) return;
    showPlayer();
    await player.open(opened);
    const source = opened.source;
    if (source.path && player.currentId() === source.id && player.getState().phase !== "error") {
      history.record({ id: source.id, path: source.path, filename: source.filename });
    }
  }

  async function openVideo(): Promise<void> {
    if (native) {
      const path = await desktop.pickVideoPath();
      if (path) await openPaths([path]);
      return;
    }
    const files = await browser.pickFiles(browser.videoAccept(), true);
    if (files.length === 0) return;
    const opened = await browser.openFiles(files);
    if (!opened) {
      showPlayer();
      player.showFailure("Choose an MP4, WebM, or another video file.");
      return;
    }
    await playMedia(opened);
  }

  async function openSubtitle(): Promise<void> {
    if (native) {
      const path = await desktop.pickSubtitlePath();
      if (!path) return;
      try {
        const file = await desktop.readSubtitle(path);
        player.addSubtitle({
          id: file.id,
          label: file.label,
          vtt: file.format === "srt" ? srtToVtt(file.content) : file.content,
        });
      } catch (error) {
        player.showFailure(messageOf(error));
      }
      return;
    }
    const files = await browser.pickFiles(".srt,.vtt,text/vtt", false);
    const file = files[0];
    if (!file) return;
    const format = subtitleFormat(file.name);
    if (!format) {
      player.showFailure("Subtitles need to be an .srt or .vtt file.");
      return;
    }
    player.addSubtitle({
      id: `${file.name}:${file.size}`,
      label: file.name,
      vtt: format === "srt" ? srtToVtt(await file.text()) : await file.text(),
    });
  }

  async function openPaths(paths: string[], options: { fromStart?: boolean } = {}): Promise<void> {
    const videos = paths.filter((path) => isVideoFilename(path));
    const target = videos[0] ?? paths.find((path) => path.trim().length > 0);
    if (!target) return;
    try {
      const opened = await desktop.openPath(target);
      if (options.fromStart) store.updateFile(opened.source.id, { position: 0 });
      await playMedia(opened);
    } catch (error) {
      showPlayer();
      player.showFailure(messageOf(error));
    }
  }

  async function playNext(): Promise<void> {
    const next = player.peekNext();
    if (!next) return;
    if (native && next.path) {
      const playlist = player.playlist();
      try {
        const opened = await desktop.openPath(next.path);
        if (playlist.length > 1 && playlist.some((item) => item.path === next.path)) {
          opened.playlist = mergePlaylist(playlist, opened.playlist);
        }
        await playMedia(opened);
      } catch (error) {
        player.showFailure(messageOf(error));
      }
      return;
    }
    const sidecars = browser.sidecarsFor(next.id);
    await playMedia({
      source: sourceFromItem(next),
      playlist: player.playlist(),
      subtitles: sidecars?.subtitles ?? [],
      chaptersText: sidecars?.chaptersText ?? null,
      chaptersFormat: sidecars?.chaptersFormat ?? null,
    });
  }

  function onShortcut(action: ShortcutAction): void {
    if (editor.isEditing && editor.handleShortcut(action)) return;
    player.handleShortcut(action);
  }

  async function onFiles(files: File[]): Promise<void> {
    const opened = await browser.openFiles(files);
    if (!opened) {
      showPlayer();
      player.showFailure("Drop an MP4, WebM, or another video file.");
      return;
    }
    await playMedia(opened);
  }

  async function quit(): Promise<void> {
    player.persist();
    if (native) await desktop.quit();
  }

  async function openProjectPage(): Promise<void> {
    if (!native) {
      window.open(STAR_URL, "_blank", "noopener");
      return;
    }
    try {
      await desktop.openProjectPage();
    } catch {
      home.toast("Couldn't open your browser. Glint is at github.com/Adham-ELtawil/glint");
    }
  }

  async function setTitle(filename: string | null): Promise<void> {
    const title = filename ? `${filename} - Glint` : "Glint";
    document.title = title;
    if (!native) return;
    try {
      await desktop.setWindowTitle(title);
    } catch {
      // The document title still updates in the browser preview.
    }
  }

  async function applyFullscreen(on: boolean): Promise<void> {
    syncingChrome = true;
    try {
      if (native) await desktop.setFullscreen(on);
      else if (on) await document.documentElement.requestFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      player.noteFullscreen(!on);
    } finally {
      syncingChrome = false;
    }
  }

  async function applyTheater(on: boolean): Promise<void> {
    if (!native) return;
    syncingChrome = true;
    try {
      await desktop.setTheater(on);
    } catch {
      player.noteTheater(!on);
    } finally {
      syncingChrome = false;
    }
  }
}

function mergePlaylist(previous: PlaylistItem[], fresh: PlaylistItem[]): PlaylistItem[] {
  const byPath = new Map(fresh.map((item) => [item.path, item]));
  return previous.map((item) => byPath.get(item.path) ?? item);
}

function messageOf(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong opening that file.";
}
