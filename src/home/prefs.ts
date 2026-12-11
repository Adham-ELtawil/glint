export const HOME_PREFS_STORAGE_KEY = "glint.home.v1";

type HomeStorage = Pick<Storage, "getItem" | "setItem">;

export function loadSubfolderPlaylists(storage: HomeStorage): boolean {
  try {
    const raw = storage.getItem(HOME_PREFS_STORAGE_KEY);
    return !raw || JSON.parse(raw)?.subfolderPlaylists !== false;
  } catch {
    return true;
  }
}

export function saveSubfolderPlaylists(storage: HomeStorage, on: boolean): void {
  try {
    storage.setItem(HOME_PREFS_STORAGE_KEY, JSON.stringify({ subfolderPlaylists: on }));
  } catch {
    return;
  }
}
