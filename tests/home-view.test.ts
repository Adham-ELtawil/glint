// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HistoryEntry } from "../src/home/history-store";
import { HOVER_DELAY_MS } from "../src/home/hover-preview";
import type { Thumb } from "../src/home/thumbnails";
import { brandMarkLarge } from "../src/ui/icons";
import { HomeView, type HomeActions, type HomeModel } from "../src/ui/home";

function makeHome(
  thumb: Thumb = { kind: "fallback", duration: null, missing: false },
  previewUrl?: (path: string) => Promise<string | null>,
) {
  const actions = {
    play: vi.fn(),
    openFile: vi.fn(),
    addFolder: vi.fn(),
    removeFolder: vi.fn(),
    removeHistory: vi.fn(),
    clearHistory: vi.fn(),
  } satisfies HomeActions;
  const source = { get: vi.fn(async () => thumb) };
  const view = new HomeView(actions, source, previewUrl);
  document.body.append(view.root);
  view.show();
  return { view, actions, source, root: view.root };
}

const entry = (
  name: string,
  position: number,
  duration: number,
  watchedAt = Date.now(),
): HistoryEntry => ({
  id: `/v/${name}`,
  path: `/v/${name}`,
  filename: name,
  position,
  duration,
  watchedAt,
});

const folder = { path: "/v", name: "Videos", isDefault: true, exists: true };
const video = (name: string) => ({
  path: `/v/${name}`,
  filename: name,
  subfolder: "",
  size: 45_000_000,
  modifiedMs: Date.now(),
});

function model(patch: Partial<HomeModel> = {}): HomeModel {
  return { native: true, history: [], sections: [], scanning: false, ...patch };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("home empty state", () => {
  it("uses the Glint star, not a red circle", () => {
    const home = makeHome();
    home.view.render(model({ sections: [{ folder, videos: [], truncated: false }] }));
    const empty = home.root.querySelector(".home-empty")!;
    expect(empty).not.toBeNull();
    expect(empty.querySelector(".home-empty-mark svg linearGradient")).not.toBeNull();
    expect(empty.innerHTML).not.toMatch(/<circle/);
    expect(empty.querySelector("h1")?.textContent).toBe("Drop a video to play");
    expect(empty.querySelector(".home-empty-note")?.textContent).toBe(
      "Anything new in Videos will show up here.",
    );
  });

  it("matches the full-size app icon artwork", () => {
    const pathData = (svg: string) =>
      [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]!.replace(/ ([A-Z])/g, "$1"));
    const source = readFileSync("src-tauri/icons/source/glint.svg", "utf8");
    expect(pathData(brandMarkLarge())).toEqual(pathData(source));
  });

  it("offers Open file and Add a folder in the app, only Open file in the browser", () => {
    const { view, root, actions } = makeHome();
    view.render(model());
    const buttons = [...root.querySelectorAll<HTMLButtonElement>(".home-empty button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Open file", "Add a folder"]);
    buttons[0]!.click();
    buttons[1]!.click();
    expect(actions.openFile).toHaveBeenCalledOnce();
    expect(actions.addFolder).toHaveBeenCalledOnce();
    view.render(model({ native: false }));
    expect([...root.querySelectorAll(".home-empty button")].map((b) => b.textContent)).toEqual([
      "Open file",
    ]);
  });

  it("shows a skeleton instead of the empty state while the first scan runs", () => {
    const { view, root } = makeHome();
    view.render(model({ scanning: true }));
    expect(root.querySelector(".home-empty")).toBeNull();
    expect(root.querySelector(".skeleton, [class*='skeleton']")).not.toBeNull();
  });
});

describe("Home hover previews", () => {
  function makePreviews(
    previewUrl = vi.fn(async (_path: string): Promise<string | null> => "/media/preview"),
  ) {
    vi.useFakeTimers();
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const { view, root } = makeHome(undefined, previewUrl);
    view.render(
      model({
        sections: [
          {
            folder,
            videos: [video("one.mp4"), video("two.webm"), video("three.mkv")],
            truncated: false,
          },
        ],
        history: [{ entry: entry("missing.mp4", 1, 10), available: false }],
      }),
    );
    const card = (name: string) =>
      root.querySelector(`[data-path="/v/${name}"].thumb`)!.closest(".card")!;
    const preview = () => root.querySelector<HTMLVideoElement>(".thumb-preview");
    return { view, root, preview, card, previewUrl, play, pause, load };
  }

  const enter = (card: Element) => card.dispatchEvent(new MouseEvent("mouseenter"));
  const leave = (card: Element) => card.dispatchEvent(new MouseEvent("mouseleave"));
  const waited = () => vi.advanceTimersByTimeAsync(HOVER_DELAY_MS);

  it("plays muted inside the thumbnail, loops the clip and unloads on mouseleave", async () => {
    const { preview, card, previewUrl, play, pause, load } = makePreviews();
    enter(card("one.mp4"));
    await vi.advanceTimersByTimeAsync(HOVER_DELAY_MS - 1);
    expect(previewUrl).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(previewUrl).toHaveBeenCalledWith("/v/one.mp4");
    const overlay = preview()!;
    expect(overlay.muted).toBe(true);
    expect(overlay.playsInline).toBe(true);
    expect(overlay.getAttribute("src")).toBe("/media/preview");
    Object.defineProperties(overlay, {
      duration: { value: 100 },
      videoWidth: { value: 640 },
      videoHeight: { value: 360 },
    });
    overlay.dispatchEvent(new Event("loadedmetadata"));
    expect(overlay.currentTime).toBe(20);
    expect(play).toHaveBeenCalledOnce();
    overlay.dispatchEvent(new Event("playing"));
    const thumb = overlay.parentElement!;
    expect(thumb.classList.contains("is-previewing")).toBe(true);
    overlay.currentTime = 24;
    overlay.dispatchEvent(new Event("timeupdate"));
    expect(overlay.currentTime).toBe(20);
    leave(card("one.mp4"));
    expect(preview()).toBeNull();
    expect(pause).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();
    expect(overlay.hasAttribute("src")).toBe(false);
    expect(thumb.classList.contains("is-previewing")).toBe(false);
    expect(thumb.querySelector(".thumb-img")).not.toBeNull();
  });

  it("does not mount a late preview after moving to another card", async () => {
    const finish: { first?: (url: string) => void } = {};
    const resolver = vi.fn(async (path: string): Promise<string | null> =>
      path.endsWith("one.mp4")
        ? new Promise((resolve) => {
            finish.first = resolve;
          })
        : "/media/two",
    );
    const { root, preview, card } = makePreviews(resolver);
    enter(card("one.mp4"));
    await waited();
    enter(card("two.webm"));
    await waited();
    finish.first!("/media/one");
    await vi.advanceTimersByTimeAsync(0);
    expect(root.querySelectorAll(".thumb-preview")).toHaveLength(1);
    expect(preview()?.getAttribute("src")).toBe("/media/two");
    leave(card("two.webm"));
  });

  it("stops when the window blurs, Home scrolls, or the player opens", async () => {
    const { view, root, preview, card } = makePreviews();
    for (const stop of [
      () => window.dispatchEvent(new Event("blur")),
      () => root.dispatchEvent(new Event("scroll")),
      () => view.hide(),
    ]) {
      enter(card("one.mp4"));
      await waited();
      expect(preview()).not.toBeNull();
      stop();
      expect(preview()).toBeNull();
    }
  });

  it("leaves missing or unsupported videos on their still thumbnails", async () => {
    const { preview, card, previewUrl } = makePreviews(vi.fn(async () => null));
    enter(card("missing.mp4"));
    enter(card("three.mkv"));
    await waited();
    expect(previewUrl).not.toHaveBeenCalled();
    enter(card("one.mp4"));
    await waited();
    expect(previewUrl).toHaveBeenCalledOnce();
    expect(preview()).toBeNull();
  });

  it("unloads video elements the webview cannot play or that have no video track", async () => {
    const { preview, card, play } = makePreviews();
    const first = card("one.mp4");
    enter(first);
    await waited();
    preview()!.dispatchEvent(new Event("error"));
    expect(preview()).toBeNull();
    enter(first);
    await waited();
    Object.defineProperty(preview()!, "duration", { value: 100 });
    preview()!.dispatchEvent(new Event("loadedmetadata"));
    expect(preview()).toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  it("still previews when Windows reports reduced motion (Animation effects off)", async () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
    } as unknown as MediaQueryList);
    const { preview, card, previewUrl } = makePreviews();
    enter(card("one.mp4"));
    await waited();
    expect(previewUrl).toHaveBeenCalledWith("/v/one.mp4");
    expect(preview()).not.toBeNull();
  });
});

describe("continue watching", () => {
  it("renders cards with progress, duration and last-watched text", () => {
    const { view, root } = makeHome();
    view.render(
      model({
        history: [
          { entry: entry("Tears of Steel.mp4", 300, 734, Date.now() - 120_000), available: true },
        ],
      }),
    );
    const card = root.querySelector('[data-shelf="history"] .card')!;
    expect(card.querySelector(".card-title")?.textContent).toBe("Tears of Steel");
    expect([...card.querySelectorAll(".card-meta")].map((m) => m.textContent)).toEqual([
      "v",
      "Watched 2 minutes ago",
    ]);
    expect(card.querySelector(".thumb-badge")?.textContent).toBe("12:14");
    expect((card.querySelector(".thumb-progress-fill") as HTMLElement).style.width).toBe("40.87%");
    expect(card.querySelector(".card-main")?.getAttribute("aria-label")).toContain("41% watched");
  });

  it("resumes on click and removes with the X", () => {
    const { view, root, actions } = makeHome();
    view.render(model({ history: [{ entry: entry("a.mp4", 30, 100), available: true }] }));
    root.querySelector<HTMLButtonElement>(".card-main")!.click();
    expect(actions.play).toHaveBeenCalledWith("/v/a.mp4", { fromStart: false });
    root.querySelector<HTMLButtonElement>(".card-remove")!.click();
    expect(actions.removeHistory).toHaveBeenCalledWith("/v/a.mp4");
    expect(actions.play).toHaveBeenCalledTimes(1);
  });

  it("marks missing files unavailable and does not play them", () => {
    const { view, root, actions } = makeHome();
    view.render(model({ history: [{ entry: entry("gone.mp4", 30, 100), available: false }] }));
    const card = root.querySelector(".card")!;
    expect(card.classList.contains("is-unavailable")).toBe(true);
    expect(card.querySelector(".card-main")?.getAttribute("aria-disabled")).toBe("true");
    expect(card.textContent).toContain("File moved or deleted");
    expect(card.querySelector(".thumb")?.classList.contains("is-fallback")).toBe(true);
    card.querySelector<HTMLButtonElement>(".card-main")!.click();
    expect(actions.play).not.toHaveBeenCalled();
  });

  it("offers resume, start over and remove in the context menu", () => {
    const { view, root, actions } = makeHome();
    view.render(model({ history: [{ entry: entry("a.mp4", 30, 100), available: true }] }));
    root.querySelector(".card")!.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 10,
        clientY: 10,
      }),
    );
    const menu = root.querySelector<HTMLElement>(".home-menu")!;
    expect(menu.hidden).toBe(false);
    expect(root.classList.contains("menu-open")).toBe(true);
    const items = [...menu.querySelectorAll<HTMLButtonElement>(".menu-item")];
    expect(items.map((i) => i.textContent)).toEqual([
      "Resume",
      "Play from the beginning",
      "Remove from history",
    ]);
    items[1]!.click();
    expect(actions.play).toHaveBeenCalledWith("/v/a.mp4", { fromStart: true });
    expect(menu.hidden).toBe(true);
    expect(root.classList.contains("menu-open")).toBe(false);
  });

  it("removes the focused card with Delete", () => {
    const { view, root, actions } = makeHome();
    view.render(model({ history: [{ entry: entry("a.mp4", 30, 100), available: true }] }));
    const main = root.querySelector<HTMLButtonElement>(".card-main")!;
    main.focus();
    main.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    expect(actions.removeHistory).toHaveBeenCalledWith("/v/a.mp4");
  });

  it("asks before clearing history, and Esc cancels", () => {
    const { view, root, actions } = makeHome();
    view.render(model({ history: [{ entry: entry("a.mp4", 30, 100), available: true }] }));
    const clear = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Clear history",
    )!;
    clear.click();
    let panel = root.querySelector<HTMLElement>("[role=alertdialog]")!;
    expect(panel.textContent).toContain("Your video files aren't touched.");
    panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(root.querySelector("[role=alertdialog]")).toBeNull();
    expect(actions.clearHistory).not.toHaveBeenCalled();
    clear.click();
    panel = root.querySelector<HTMLElement>("[role=alertdialog]")!;
    [...panel.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent === "Clear history")!
      .click();
    expect(actions.clearHistory).toHaveBeenCalledOnce();
  });
});

describe("library shelves", () => {
  it("shows one shelf per folder with progress from history", () => {
    const { view, root } = makeHome();
    view.render(
      model({
        history: [{ entry: entry("b.mp4", 50, 100), available: true }],
        sections: [{ folder, videos: [video("a.mp4"), video("b.mp4")], truncated: false }],
      }),
    );
    const shelf = root.querySelector('[data-shelf="folder:/v"]')!;
    expect(shelf.querySelector(".shelf-title")?.textContent).toBe("From Videos");
    expect(shelf.querySelector(".shelf-sub")?.textContent).toBe("2 videos");
    const cards = [...shelf.querySelectorAll(".card")];
    expect(cards.map((c) => c.querySelector(".card-title")?.textContent)).toEqual(["a", "b"]);
    expect(cards[0]!.querySelector(".card-meta")?.textContent).toBe("MP4 · 45 MB");
    expect(cards[0]!.querySelector(".thumb-progress")).toBeNull();
    expect(cards[1]!.querySelector(".thumb-progress")).not.toBeNull();
    expect(cards[0]!.querySelector(".card-remove")).toBeNull();
  });

  it("collapses long folders and expands them on demand", () => {
    const { view, root } = makeHome();
    const videos = Array.from({ length: 12 }, (_, i) => video(`${i}.mp4`));
    view.render(model({ sections: [{ folder, videos, truncated: false }] }));
    expect(root.querySelectorAll(".card")).toHaveLength(8);
    const toggle = root.querySelector<HTMLButtonElement>(".shelf-more button")!;
    expect(toggle.textContent).toBe("Show all 12");
    toggle.click();
    expect(root.querySelectorAll(".card")).toHaveLength(12);
    expect(root.querySelector(".shelf-more button")?.textContent).toBe("Show less");
  });

  it("removes a folder from its menu and explains a missing folder", () => {
    const { view, root, actions } = makeHome();
    view.render(
      model({
        sections: [
          { folder, videos: [video("a.mp4")], truncated: false },
          {
            folder: { path: "/gone", name: "Gone", isDefault: false, exists: false },
            videos: [],
            truncated: false,
          },
        ],
      }),
    );
    const missing = root.querySelector('[data-shelf="folder:/gone"]')!;
    expect(missing.querySelector(".shelf-sub")?.textContent).toBe("Folder not found");
    expect(missing.querySelector(".shelf-note")?.textContent).toContain("isn't available");
    missing.querySelector<HTMLButtonElement>(".home-icon-btn")!.click();
    const item = root.querySelector<HTMLButtonElement>(".home-menu .menu-item")!;
    expect(item.textContent).toBe("Remove Gone from Home");
    item.click();
    expect(actions.removeFolder).toHaveBeenCalledWith("/gone");
  });

  it("loads thumbnails and shows a fallback tile for undecodable files", async () => {
    // No layout here, so load immediately instead of waiting to be scrolled into view.
    vi.stubGlobal("IntersectionObserver", undefined);
    const { view, root, source } = makeHome({ kind: "fallback", duration: 42, missing: false });
    vi.unstubAllGlobals();
    view.render(model({ sections: [{ folder, videos: [video("old.avi")], truncated: false }] }));
    await flush();
    const thumb = root.querySelector(".thumb")!;
    expect(source.get).toHaveBeenCalledWith("/v/old.avi");
    expect(thumb.classList.contains("is-fallback")).toBe(true);
    expect(thumb.querySelector(".thumb-ext")?.textContent).toBe("AVI");
    expect(thumb.querySelector(".thumb-badge")?.textContent).toBe("0:42");
  });

  it("only offers Add a folder in the desktop app", () => {
    const { view, root } = makeHome();
    view.render(model({ sections: [{ folder, videos: [video("a.mp4")], truncated: false }] }));
    expect(root.querySelector(".home-add button")?.textContent).toBe("Add a folder");
    view.render(
      model({ native: false, history: [{ entry: entry("a.mp4", 1, 10), available: true }] }),
    );
    expect(root.querySelector(".home-add")).toBeNull();
  });
});

describe("toast", () => {
  it("runs its action once and hides", () => {
    const { view, root } = makeHome();
    const undo = vi.fn();
    view.toast("Removed from history", { label: "Undo", run: undo });
    const toast = root.querySelector<HTMLElement>(".home-toast")!;
    expect(toast.hidden).toBe(false);
    expect(toast.textContent).toContain("Removed from history");
    toast.querySelector<HTMLButtonElement>("button")!.click();
    expect(undo).toHaveBeenCalledOnce();
  });
});

describe("home search (issue #18)", () => {
  const type = (root: HTMLElement, text: string) => {
    const input = root.querySelector<HTMLInputElement>(".home-search-input")!;
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input;
  };
  const titles = (root: HTMLElement) =>
    [...root.querySelectorAll(".card-title")].map((node) => node.textContent);

  const library = () =>
    model({
      history: [
        { entry: entry("Dog walk.mp4", 10, 100), available: true },
        { entry: entry("Cat nap.mkv", 10, 100), available: true },
      ],
      sections: [
        {
          folder,
          videos: [video("Birthday cat and dog.mp4"), video("Beach.mp4"), video("Dog park.mov")],
          truncated: false,
        },
      ],
    });

  it("hides the search box on the first-run screen", () => {
    const { view, root } = makeHome();
    view.render(model());
    expect(root.querySelector<HTMLElement>(".home-search")!.hidden).toBe(true);
    view.render(library());
    expect(root.querySelector<HTMLElement>(".home-search")!.hidden).toBe(false);
  });

  it("filters every shelf by title and ranks by matched words", () => {
    const { view, root } = makeHome();
    view.render(library());
    type(root, "cat dog");
    expect(titles(root)).toEqual(["Cat nap", "Dog walk", "Birthday cat and dog", "Dog park"]);
    expect(root.querySelector(".home-add")).toBeNull();
  });

  it("clears with the button and with Escape", () => {
    const { view, root } = makeHome();
    view.render(library());
    const input = type(root, "beach");
    expect(titles(root)).toEqual(["Beach"]);
    const clear = root.querySelector<HTMLButtonElement>(".home-search-clear")!;
    expect(clear.hidden).toBe(false);
    clear.click();
    expect(input.value).toBe("");
    expect(clear.hidden).toBe(true);
    expect(titles(root)).toHaveLength(5);

    type(root, "beach");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(input.value).toBe("");
    expect(titles(root)).toHaveLength(5);
  });

  it("says when nothing matches", () => {
    const { view, root } = makeHome();
    view.render(library());
    type(root, "zebra");
    expect(titles(root)).toEqual([]);
    expect(root.querySelector(".home-no-match h2")!.textContent).toBe("No videos match");
  });

  it("keeps the search when Home re-renders", () => {
    const { view, root } = makeHome();
    view.render(library());
    type(root, "beach");
    view.render(library());
    expect(titles(root)).toEqual(["Beach"]);
  });

  it("focuses the search box with Ctrl+F and /", () => {
    const { view, root } = makeHome();
    view.render(library());
    const input = root.querySelector<HTMLInputElement>(".home-search-input")!;
    const find = new KeyboardEvent("keydown", { key: "f", ctrlKey: true, cancelable: true });
    window.dispatchEvent(find);
    expect(document.activeElement).toBe(input);
    expect(find.defaultPrevented).toBe(true);
    input.blur();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", cancelable: true }));
    expect(document.activeElement).toBe(input);
  });
});
