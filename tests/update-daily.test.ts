import { describe, expect, it, vi } from "vitest";
import { UpdateController } from "../src/update/controller";
import { DAILY_CHECK_KEY, dailyCheckGate, localDay } from "../src/update/daily";
import type { UpdaterApi } from "../src/update/model";
import { memoryStorage } from "../src/player/resume-store";

function setup(check: UpdaterApi["check"], storage: Storage, now: () => Date) {
  const timers: (() => void)[] = [];
  const controller = new UpdateController(
    { check, install: async () => {} },
    {
      currentVersion: "0.2.4",
      render: () => {},
      setTimer: (fn) => timers.push(fn),
      clearTimer: () => {},
      autoCheckGate: dailyCheckGate(storage, now),
    },
  );
  const runTimers = async () => {
    for (const fn of timers.splice(0)) fn();
    await vi.waitFor(() => Promise.resolve());
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { controller, runTimers };
}

describe("daily update check", () => {
  it("uses the local calendar date", () => {
    expect(localDay(new Date(2026, 11, 1, 0, 0, 1))).toBe("2026-12-01");
    expect(localDay(new Date(2026, 11, 1, 23, 59, 59))).toBe("2026-12-01");
    expect(localDay(new Date(2027, 0, 9, 12))).toBe("2027-01-09");
  });

  it("checks automatically at most once per day", async () => {
    const storage = memoryStorage();
    let now = new Date(2026, 11, 1, 9);
    const check = vi.fn(async () => null);
    const first = setup(check, storage, () => now);
    first.controller.scheduleAutoCheck();
    await first.runTimers();
    expect(check).toHaveBeenCalledTimes(1);
    expect(storage.getItem(DAILY_CHECK_KEY)).toBe("2026-12-01");

    // Another launch the same day: no request at all.
    now = new Date(2026, 11, 1, 23, 50);
    const second = setup(check, storage, () => now);
    second.controller.scheduleAutoCheck();
    await second.runTimers();
    expect(check).toHaveBeenCalledTimes(1);

    // Next day.
    now = new Date(2026, 11, 2, 0, 5);
    const third = setup(check, storage, () => now);
    third.controller.scheduleAutoCheck();
    await third.runTimers();
    expect(check).toHaveBeenCalledTimes(2);
    expect(storage.getItem(DAILY_CHECK_KEY)).toBe("2026-12-02");
  });

  it("tries again the same day when the check failed (offline)", async () => {
    const storage = memoryStorage();
    const now = () => new Date(2026, 11, 1, 9);
    const check = vi.fn(async () => {
      throw { kind: "network", message: "offline" };
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = setup(check, storage, now);
    first.controller.scheduleAutoCheck();
    await first.runTimers();
    expect(storage.getItem(DAILY_CHECK_KEY)).toBeNull();
    const second = setup(check, storage, now);
    second.controller.scheduleAutoCheck();
    await second.runTimers();
    expect(check).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it("never limits a manual check, and a manual check doesn't use up the day", async () => {
    const storage = memoryStorage({ [DAILY_CHECK_KEY]: "2026-12-01" });
    const now = () => new Date(2026, 11, 1, 9);
    const check = vi.fn(async () => null);
    const { controller } = setup(check, storage, now);
    await controller.check(true);
    await controller.check(true);
    expect(check).toHaveBeenCalledTimes(2);

    const fresh = memoryStorage();
    const other = setup(check, fresh, now);
    await other.controller.check(true);
    expect(fresh.getItem(DAILY_CHECK_KEY)).toBeNull();
    other.controller.scheduleAutoCheck();
    await other.runTimers();
    expect(check).toHaveBeenCalledTimes(4);
  });

  it("checks when the stored date is junk or the clock went back", async () => {
    const check = vi.fn(async () => null);
    for (const stored of ["garbage", "2027-05-01"]) {
      const storage = memoryStorage({ [DAILY_CHECK_KEY]: stored });
      const { controller, runTimers } = setup(check, storage, () => new Date(2026, 11, 1, 9));
      controller.scheduleAutoCheck();
      await runTimers();
      expect(storage.getItem(DAILY_CHECK_KEY)).toBe("2026-12-01");
    }
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("still checks when storage is unavailable", async () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    } as unknown as Storage;
    const check = vi.fn(async () => null);
    const { controller, runTimers } = setup(check, broken, () => new Date(2026, 11, 1));
    controller.scheduleAutoCheck();
    await runTimers();
    expect(check).toHaveBeenCalledTimes(1);
  });
});
