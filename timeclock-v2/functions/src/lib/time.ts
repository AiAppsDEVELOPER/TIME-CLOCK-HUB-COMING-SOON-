/**
 * Time-zone math without extra libraries. Everything is stored in UTC and
 * worked out in the company's (or post's) time zone, so daylight-saving
 * changes (23- and 25-hour days in March and November) come out right.
 */

export interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday … 6 = Saturday
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localParts(ms: number, tz: string): LocalParts {
  const out: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(new Date(ms))) out[p.type] = p.value;
  return {
    year: +out.year,
    month: +out.month,
    day: +out.day,
    hour: +out.hour,
    minute: +out.minute,
    second: +out.second,
    weekday: WEEKDAYS[out.weekday] ?? 0,
  };
}

/** Milliseconds the zone is ahead of UTC at this instant. */
function offsetAt(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** UTC instant for a wall-clock time in a zone (e.g. 2026-03-08 00:00 in New York). */
export function zonedToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tz: string
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let ms = guess - offsetAt(guess, tz);
  // Second pass handles the hour around a daylight-saving change.
  const again = guess - offsetAt(ms, tz);
  if (again !== ms) ms = again;
  return ms;
}

/** "YYYY-MM-DD" for an instant, in a zone. */
export function localDateStr(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return ymd(p.year, p.month, p.day);
}

export function ymd(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function parseYmd(s: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error(`Bad date ${s}`);
  return { year: +m[1], month: +m[2], day: +m[3] };
}

/** Adds whole calendar days to a "YYYY-MM-DD" string. */
export function addDays(s: string, n: number): string {
  const { year, month, day } = parseYmd(s);
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** Weekday of a "YYYY-MM-DD" date (0 = Sunday). */
export function weekdayOf(s: string): number {
  const { year, month, day } = parseYmd(s);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Local midnight at the start of a "YYYY-MM-DD" date, as a UTC instant. */
export function startOfLocalDay(s: string, tz: string): number {
  const { year, month, day } = parseYmd(s);
  return zonedToUtc(year, month, day, 0, 0, tz);
}

/** "HH:MM" → minutes after midnight. */
export function hhmmToMin(s: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) throw new Error(`Bad time ${s}`);
  return +m[1] * 60 + +m[2];
}

/** UTC instant for a local date + "HH:MM" in a zone. */
export function localDateTimeToUtc(date: string, hhmm: string, tz: string): number {
  const { year, month, day } = parseYmd(date);
  const min = hhmmToMin(hhmm);
  return zonedToUtc(year, month, day, Math.floor(min / 60), min % 60, tz);
}
