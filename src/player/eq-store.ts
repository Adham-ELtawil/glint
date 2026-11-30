import { normalizeEq, type EqSettings } from "./equalizer";

/** The equalizer is one setting for every video (it suits your speakers, not a file). */
export const EQ_STORAGE_KEY = "glint.eq.v1";

type EqStorage = Pick<Storage, "getItem" | "setItem">;

export function loadEq(storage: EqStorage): EqSettings {
  try {
    const raw = storage.getItem(EQ_STORAGE_KEY);
    return normalizeEq(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeEq(null);
  }
}

export function saveEq(storage: EqStorage, settings: EqSettings): void {
  try {
    storage.setItem(EQ_STORAGE_KEY, JSON.stringify(normalizeEq(settings)));
  } catch {
    // Storage can be unavailable; the equalizer still works for this session.
  }
}
