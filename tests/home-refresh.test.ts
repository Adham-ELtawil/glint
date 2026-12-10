// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { start } from "../src/app";
import type { FolderScan } from "../src/home/library";
import * as desktop from "../src/platform/tauri";

vi.mock("../src/distribution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/distribution")>()),
  selfUpdates: () => false,
}));

vi.mock("../src/platform/tauri", async (importOriginal) => {
  const platform = await importOriginal<typeof import("../src/platform/tauri")>();
  const folder = { path: "/videos", name: "Videos", isDefault: true, exists: true };
  return {
    ...platform,
    isTauri: () => true,
    homePreviewUrl: async () => null,
    desktopLibrary: {
      ...platform.desktopLibrary,
      available: true,
      folders: async () => [folder],
      scan: vi.fn(async () => [
        {
          path: folder.path,
          exists: true,
          truncated: false,
          videos: [
            {
              path: "/videos/demo.mp4",
              filename: "demo.mp4",
              subfolder: "",
              size: 10,
              modifiedMs: 0,
            },
            {
              path: "/videos/Clips/intro.mp4",
              filename: "intro.mp4",
              subfolder: "Clips",
              size: 10,
              modifiedMs: 0,
            },
          ],
        },
      ]),
    },
    onExternalOpen: async () => {},
    onFileDrop: async () => {},
    watchChrome: async () => {},
    takeLaunchFiles: async () => [],
    setWindowTitle: async () => {},
    openPath: async () => {
      throw new Error("The test file can't be opened.");
    },
  };
});

const scan = vi.mocked(desktop.desktopLibrary.scan);
const settle = () => vi.advanceTimersByTimeAsync(0);

async function mount() {
  const root = document.createElement("div");
  document.body.append(root);
  await start(root);
  await settle();
  const openPlayer = async () => {
    root.querySelector<HTMLButtonElement>(".card-main")!.click();
    await settle();
  };
  const goHome = async () => {
    root.querySelector<HTMLButtonElement>('[aria-label="Home (Backspace)"]')!.click();
    await settle();
  };
  return { root, openPlayer, goHome };
}

function openSubfolderSetting(root: HTMLElement): HTMLButtonElement {
  [...root.querySelectorAll<HTMLButtonElement>(".menu-nav button")]
    .find((button) => button.textContent === "View")!
    .click();
  return root.querySelector<HTMLButtonElement>('.menu [role="menuitemcheckbox"]')!;
}

function folderShelves(root: HTMLElement) {
  return [...root.querySelectorAll('[data-shelf^="folder:"] .shelf-title')].map(
    (title) => title.textContent,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-06T00:00:00Z"));
});

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("refreshes immediately using the button or F5 on Home and shows the scanning state", async () => {
  const { root, openPlayer } = await mount();
  const refresh = root.querySelector<HTMLButtonElement>(".home-refresh")!;
  expect(refresh.getAttribute("aria-label")).toBe("Refresh (F5)");
  expect(refresh.dataset.tip).toBe("Refresh (F5)");
  expect(refresh.hidden).toBe(false);
  expect(scan).toHaveBeenCalledOnce();

  const pending: { finish?: (scans: FolderScan[]) => void } = {};
  const previous = await scan.mock.results[0]!.value;
  scan.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        pending.finish = resolve;
      }),
  );
  refresh.click();
  await settle();
  expect(scan).toHaveBeenCalledTimes(2);
  expect(refresh.getAttribute("aria-busy")).toBe("true");
  expect(root.querySelector(".window-title")?.textContent).toBe("Scanning…");
  expect(root.querySelector(".card-main")).not.toBeNull();
  pending.finish!(previous);
  await settle();
  expect(refresh.getAttribute("aria-busy")).toBe("false");

  const f5 = () => new KeyboardEvent("keydown", { key: "F5", cancelable: true });
  expect(window.dispatchEvent(f5())).toBe(false);
  await settle();
  expect(scan).toHaveBeenCalledTimes(3);
  await openPlayer();
  expect(refresh.hidden).toBe(true);
  expect(window.dispatchEvent(f5())).toBe(true);
  await settle();
  expect(scan).toHaveBeenCalledTimes(3);
});

it("auto-refreshes on window focus or returning to Home after three seconds", async () => {
  const { openPlayer, goHome } = await mount();
  const focus = () => window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(2_999);
  focus();
  await settle();
  expect(scan).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  focus();
  await settle();
  expect(scan).toHaveBeenCalledTimes(2);

  await openPlayer();
  await vi.advanceTimersByTimeAsync(2_999);
  await goHome();
  expect(scan).toHaveBeenCalledTimes(2);
  await openPlayer();
  await vi.advanceTimersByTimeAsync(1);
  focus();
  await settle();
  expect(scan).toHaveBeenCalledTimes(2);
  await goHome();
  expect(scan).toHaveBeenCalledTimes(3);
});

it("waits three times the last scan's duration before auto-refreshing again", async () => {
  const { root, openPlayer, goHome } = await mount();
  const previous = await scan.mock.results[0]!.value;
  scan.mockImplementationOnce(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    return previous;
  });
  root.querySelector<HTMLButtonElement>(".home-refresh")!.click();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(scan).toHaveBeenCalledTimes(2);

  await openPlayer();
  await vi.advanceTimersByTimeAsync(5_999);
  await goHome();
  expect(scan).toHaveBeenCalledTimes(2);
  await openPlayer();
  await vi.advanceTimersByTimeAsync(1);
  await goHome();
  expect(scan).toHaveBeenCalledTimes(3);
});

it("checks subfolder playlists by default and regroups Home before the refresh completes", async () => {
  const { root } = await mount();
  expect(folderShelves(root)).toEqual(["From Videos", "Videos - Clips"]);
  const setting = openSubfolderSetting(root);
  expect(setting.textContent).toBe("Treat subfolders as separate playlists");
  expect(setting.getAttribute("aria-checked")).toBe("true");
  expect(setting.querySelector(".check svg")).not.toBeNull();

  setting.click();
  expect(localStorage.getItem("glint.home.v1")).toBe('{"subfolderPlaylists":false}');
  expect(root.querySelector<HTMLElement>(".menu")?.hidden).toBe(true);
  expect(folderShelves(root)).toEqual(["From Videos"]);
  expect(root.querySelectorAll(".card-main")).toHaveLength(2);
  await settle();
  expect(scan).toHaveBeenCalledTimes(2);
  expect(folderShelves(root)).toEqual(["From Videos"]);
  const unchecked = openSubfolderSetting(root);
  expect(unchecked.getAttribute("aria-checked")).toBe("false");
  expect(unchecked.querySelector(".check svg")).toBeNull();
});

it("loads the saved setting and applies changes made in the player on return to Home", async () => {
  localStorage.setItem("glint.home.v1", '{"subfolderPlaylists":false}');
  const { root, openPlayer, goHome } = await mount();
  expect(folderShelves(root)).toEqual(["From Videos"]);

  await openPlayer();
  openSubfolderSetting(root).click();
  expect(localStorage.getItem("glint.home.v1")).toBe('{"subfolderPlaylists":true}');
  await settle();
  expect(scan).toHaveBeenCalledOnce();
  await goHome();
  expect(folderShelves(root)).toEqual(["From Videos", "Videos - Clips"]);
  expect(scan).toHaveBeenCalledOnce();
});
