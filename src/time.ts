// Wall-clock helpers. Reminders are stored as local date/time in the family's
// timezone and converted to UTC instants here, so DST changes do not shift them.

export type ScheduleKind = "once" | "daily" | "weekly";

export interface Schedule {
  kind: ScheduleKind;
  /** HH:MM, 24h, local time. */
  time: string;
  /** YYYY-MM-DD, local date. Required for "once". */
  date?: string | null;
  /** 0 = Sunday … 6 = Saturday. Required for "weekly". */
  weekdays?: number[] | null;
}

export interface LocalParts {
  date: string;
  time: string;
  weekday: number;
}

const HEBREW_DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

function parts(ms: number, tz: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(new Date(ms))) out[p.type] = p.value;
  return out;
}

export function localParts(ms: number, tz: string): LocalParts {
  const p = parts(ms, tz);
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    weekday: WEEKDAY_INDEX[p.weekday ?? ""] ?? 0,
  };
}

/** Offset of `tz` from UTC at instant `ms`, in milliseconds (east is positive). */
function offsetAt(ms: number, tz: string): number {
  const p = parts(ms, tz);
  const asUtc = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour), Number(p.minute), Number(p.second),
  );
  return asUtc - Math.floor(ms / 1000) * 1000;
}

export function isValidDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

export function isValidTime(time: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

/** The UTC instant at which the wall clock in `tz` shows `date` `time`. */
export function zonedToUtc(date: string, time: string, tz: string): number {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const [h, mi] = time.split(":").map(Number) as [number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let utc = wall - offsetAt(wall, tz);
  // Second pass settles the offset when the first guess landed across a DST change.
  utc = wall - offsetAt(utc, tz);
  return utc;
}

function addDays(date: string, days: number): string {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, mo - 1, d + days)).toISOString().slice(0, 10);
}

/** First occurrence strictly after `afterMs`, or null when a one-off has passed. */
export function nextOccurrence(s: Schedule, afterMs: number, tz: string): number | null {
  if (s.kind === "once") {
    if (!s.date) return null;
    const at = zonedToUtc(s.date, s.time, tz);
    return at > afterMs ? at : null;
  }
  const today = localParts(afterMs, tz).date;
  const days = s.kind === "weekly" ? new Set(s.weekdays ?? []) : null;
  if (days && days.size === 0) return null;
  for (let i = 0; i <= 7; i++) {
    const date = addDays(today, i);
    if (days) {
      const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
      if (!days.has(new Date(Date.UTC(y, mo - 1, d)).getUTCDay())) continue;
    }
    const at = zonedToUtc(date, s.time, tz);
    if (at > afterMs) return at;
  }
  return null;
}

/** "יום שישי 18.12.2026 13:05" — for prompts and messages. */
export function describeInstant(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  const [y, mo, d] = p.date.split("-");
  return `יום ${HEBREW_DAYS[p.weekday]} ${d}.${mo}.${y} ${p.time}`;
}

export function describeSchedule(s: Schedule): string {
  if (s.kind === "once") {
    const [y, mo, d] = (s.date ?? "").split("-");
    return `${d}.${mo}.${y} ב‑${s.time}`;
  }
  if (s.kind === "daily") return `כל יום ב‑${s.time}`;
  const names = [...(s.weekdays ?? [])].sort().map((w) => HEBREW_DAYS[w]).join(", ");
  return `כל ${names} ב‑${s.time}`;
}
