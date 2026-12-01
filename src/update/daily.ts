/**
 * The automatic update check runs at most once per calendar day per install,
 * so the download count of `latest.json` on GitHub roughly equals the number
 * of installs used that day. Only the date of the last automatic check is
 * kept, locally; nothing is sent beyond the plain request for `latest.json`.
 * A manual "Check for updates" ignores and doesn't touch this.
 */

/** localStorage key holding the last automatic check, as "YYYY-MM-DD". */
export const DAILY_CHECK_KEY = "glint.update.lastAutoCheck.v1";

/** Decides whether the startup check may run, and records one that did. */
export interface AutoCheckGate {
  due(): boolean;
  done(): void;
}

/** The calendar date on this PC (local time, not UTC), as "YYYY-MM-DD". */
export function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Due unless an automatic check already succeeded on today's local date.
 * Any other stored value (junk, another day, a date in the future after the
 * clock was changed) means due. Without storage, every launch checks, as before.
 */
export function dailyCheckGate(
  storage: Storage,
  now: () => Date = () => new Date(),
): AutoCheckGate {
  return {
    due() {
      try {
        return storage.getItem(DAILY_CHECK_KEY) !== localDay(now());
      } catch {
        return true;
      }
    },
    done() {
      try {
        storage.setItem(DAILY_CHECK_KEY, localDay(now()));
      } catch {
        // Storage can be unavailable; then the next launch checks again.
      }
    },
  };
}
