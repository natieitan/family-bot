import { describe, expect, it } from "vitest";
import { describeSchedule, isValidDate, isValidTime, localParts, nextOccurrence, zonedToUtc } from "../src/time";

const TZ = "Asia/Jerusalem";

describe("zonedToUtc", () => {
  it("uses the winter offset (UTC+2)", () => {
    expect(new Date(zonedToUtc("2026-12-19", "17:42", TZ)).toISOString()).toBe("2026-12-19T15:42:00.000Z");
  });
  it("uses the summer offset (UTC+3)", () => {
    expect(new Date(zonedToUtc("2026-07-01", "08:00", TZ)).toISOString()).toBe("2026-07-01T05:00:00.000Z");
  });
  it("round-trips through localParts", () => {
    const at = zonedToUtc("2026-12-20", "00:05", TZ);
    expect(localParts(at, TZ)).toEqual({ date: "2026-12-20", time: "00:05", weekday: 0 });
  });
});

describe("nextOccurrence", () => {
  const friNoon = zonedToUtc("2026-12-18", "12:00", TZ); // a Friday

  it("returns a future one-off and drops a past one", () => {
    expect(nextOccurrence({ kind: "once", date: "2026-12-18", time: "12:01" }, friNoon, TZ)).toBe(friNoon + 60_000);
    expect(nextOccurrence({ kind: "once", date: "2026-12-18", time: "12:00" }, friNoon, TZ)).toBeNull();
  });
  it("daily: later today, otherwise tomorrow", () => {
    expect(nextOccurrence({ kind: "daily", time: "20:00" }, friNoon, TZ)).toBe(zonedToUtc("2026-12-18", "20:00", TZ));
    expect(nextOccurrence({ kind: "daily", time: "08:00" }, friNoon, TZ)).toBe(zonedToUtc("2026-12-19", "08:00", TZ));
  });
  it("weekly: picks the next listed weekday, including a week ahead", () => {
    expect(nextOccurrence({ kind: "weekly", time: "16:00", weekdays: [0, 2] }, friNoon, TZ)).toBe(zonedToUtc("2026-12-20", "16:00", TZ));
    expect(nextOccurrence({ kind: "weekly", time: "08:00", weekdays: [5] }, friNoon, TZ)).toBe(zonedToUtc("2026-12-25", "08:00", TZ));
    expect(nextOccurrence({ kind: "weekly", time: "08:00", weekdays: [] }, friNoon, TZ)).toBeNull();
  });
  it("daily keeps the wall-clock time across the spring clock change", () => {
    // Israel moves to summer time on Friday 27.3.2026 at 02:00.
    const before = zonedToUtc("2026-03-26", "09:00", TZ);
    const next = nextOccurrence({ kind: "daily", time: "08:00" }, before, TZ)!;
    expect(localParts(next, TZ)).toMatchObject({ date: "2026-03-27", time: "08:00" });
    expect(next - zonedToUtc("2026-03-26", "08:00", TZ)).toBe(23 * 3600_000);
  });
});

describe("validation and wording", () => {
  it("accepts real dates and times only", () => {
    expect(isValidDate("2026-02-28")).toBe(true);
    expect(isValidDate("2026-02-30")).toBe(false);
    expect(isValidDate("18.12.2026")).toBe(false);
    expect(isValidTime("07:05")).toBe(true);
    expect(isValidTime("24:00")).toBe(false);
    expect(isValidTime("7:05")).toBe(false);
  });
  it("describes schedules in Hebrew", () => {
    expect(describeSchedule({ kind: "once", date: "2026-12-19", time: "17:42" })).toBe("19.12.2026 ב‑17:42");
    expect(describeSchedule({ kind: "weekly", time: "16:00", weekdays: [2, 0] })).toBe("כל ראשון, שלישי ב‑16:00");
  });
});
