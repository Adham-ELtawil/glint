// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LibraryVideo } from "../src/home/library";
import { buildHomeModel } from "../src/home/model";
import {
  HOME_PREFS_STORAGE_KEY,
  loadSubfolderPlaylists,
  saveSubfolderPlaylists,
} from "../src/home/prefs";
import * as sections from "../src/home/sections";
import { HomeView, type HomeActions } from "../src/ui/home";

const folder = { path: "/videos/MISC", name: "MISC", isDefault: false, exists: true };

function video(filename: string, subfolder = ""): LibraryVideo {
  return {
    path: [folder.path, subfolder, filename].filter(Boolean).join("/"),
    filename,
    subfolder,
    size: 10,
    modifiedMs: 0,
  };
}

const videos = [
  video("top.mp4"),
  video("alpha.mp4", "A"),
  video("beta.mp4", "A/B"),
  video("gamma.mp4", "C"),
];

function model(subfolderPlaylists?: boolean, scanned = videos) {
  return buildHomeModel({
    native: true,
    history: [],
    availability: new Map(),
    folders: [folder],
    scans: [{ ...folder, truncated: false, videos: scanned }],
    scanning: false,
    subfolderPlaylists,
  });
}

function makeHome() {
  const actions = {
    play: vi.fn(),
    openFile: vi.fn(),
    addFolder: vi.fn(),
    removeFolder: vi.fn(),
    removeHistory: vi.fn(),
    clearHistory: vi.fn(),
  } satisfies HomeActions;
  const view = new HomeView(actions, {
    get: async () => ({ kind: "fallback", duration: null, missing: false }),
  });
  document.body.append(view.root);
  view.show();
  const root = view.root;
  const titles = () => [...root.querySelectorAll(".shelf-title")].map((title) => title.textContent);
  return { view, root, titles, actions };
}

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("subfolder playlist preference", () => {
  it("defaults to enabled and round-trips both values", () => {
    expect(loadSubfolderPlaylists(localStorage)).toBe(true);
    for (const on of [false, true]) {
      saveSubfolderPlaylists(localStorage, on);
      expect(localStorage.getItem(HOME_PREFS_STORAGE_KEY)).toBe(
        JSON.stringify({ subfolderPlaylists: on }),
      );
      expect(loadSubfolderPlaylists(localStorage)).toBe(on);
    }
  });

  it.each(["{", "null", '{"subfolderPlaylists":"false"}'])(
    "defaults to enabled for invalid preferences (%s)",
    (raw) => {
      localStorage.setItem(HOME_PREFS_STORAGE_KEY, raw);
      expect(loadSubfolderPlaylists(localStorage)).toBe(true);
    },
  );

  it("defaults to enabled and tolerates saves when storage throws", () => {
    const unavailable = () => {
      throw new Error("Storage unavailable");
    };
    const storage = { getItem: unavailable, setItem: unavailable };
    expect(loadSubfolderPlaylists(storage)).toBe(true);
    expect(() => saveSubfolderPlaylists(storage, false)).not.toThrow();
  });

  it.each([true, false, undefined])("passes %s through the Home model", (on) => {
    expect(model(on).subfolderPlaylists).toBe(on);
  });
});

describe("Home subfolder shelves", () => {
  it("splits the first level by default and shows all videos with subfolder metadata when off", () => {
    const { view, root, titles, actions } = makeHome();
    view.render(model());
    expect(titles()).toEqual(["From MISC", "MISC - A", "MISC - C"]);
    const alpha = root.querySelector('[data-shelf="folder:/videos/MISC:A"]')!;
    expect(alpha.querySelectorAll(".card-main")).toHaveLength(2);
    expect(alpha.textContent).not.toContain("A/B");

    view.render(model(false));
    expect(titles()).toEqual(["From MISC"]);
    const shelf = root.querySelector('[data-shelf="folder:/videos/MISC"]')!;
    expect(shelf.querySelectorAll(".card-main")).toHaveLength(videos.length);
    const metadata = [...shelf.querySelectorAll(".card-meta")].map((meta) => meta.textContent);
    expect(metadata).toEqual([
      expect.not.stringContaining("A ·"),
      expect.stringContaining("A ·"),
      expect.stringContaining("A/B ·"),
      expect.stringContaining("C ·"),
    ]);

    shelf.querySelector<HTMLButtonElement>('[aria-label="Folder options"]')!.click();
    const remove = root.querySelector<HTMLButtonElement>(".home-menu button")!;
    expect(remove.textContent).toBe("Remove MISC from Home");
    remove.click();
    expect(actions.removeFolder).toHaveBeenCalledWith(folder.path);
  });

  it.each([
    ["Videos/ggg/a", "ggg/a"],
    ["Videos\\ggg\\a", "ggg\\a"],
  ])("shows %s relative to its first-level shelf when grouped", (subfolder, relative) => {
    const { view, root } = makeHome();
    const scanned = [
      video("top.mp4"),
      video("direct.mp4", "Videos"),
      video("nested.mp4", subfolder),
    ];
    const metadata = (shelf: string) =>
      [...root.querySelectorAll(`[data-shelf="${shelf}"] .card-meta`)].map(
        (meta) => meta.textContent,
      );

    view.render(model(true, scanned));
    expect(metadata("folder:/videos/MISC")).toEqual(["MP4 · 10 bytes"]);
    expect(metadata("folder:/videos/MISC:Videos")).toEqual([
      "MP4 · 10 bytes",
      `${relative} · MP4 · 10 bytes`,
    ]);

    view.render(model(false, scanned));
    expect(metadata("folder:/videos/MISC")).toContain(`${subfolder} · MP4 · 10 bytes`);
  });

  it("does not group a capped scan from a large folder tree when off", () => {
    const { view, titles } = makeHome();
    const split = vi.spyOn(sections, "splitByChild");
    const subfolderCount = 100_000;
    const scanLimit = 2_000;
    const sampled = Array.from({ length: scanLimit }, (_, index) =>
      video("clip.mp4", `Folder ${Math.floor((index * subfolderCount) / scanLimit)}`),
    );
    view.render(model(false, sampled));
    expect(titles()).toEqual(["From MISC"]);
    expect(split).not.toHaveBeenCalled();
  });

  it("resets folder expansion when regrouping shelves that share an id", () => {
    const { view, root } = makeHome();
    const scanned = [...videos, ...Array.from({ length: 16 }, (_, index) => video(`${index}.mp4`))];
    const toggle = () =>
      root.querySelector<HTMLButtonElement>(
        '[data-shelf="folder:/videos/MISC"] .shelf-more button',
      )!;

    view.render(model(true, scanned));
    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    view.render(model(undefined, scanned));
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    view.render(model(false, scanned));
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    view.render(model(true, scanned));
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });
});
