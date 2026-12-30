/**
 * Pay math for one person in one pay week. Pure functions (no database),
 * so they're easy to test — see src/pay/payCalc.test.ts.
 *
 * Rules (same for every company, settings per company):
 *  - The week runs Monday 12:00 AM to the next Monday 12:00 AM in the
 *    company's time zone. A Sunday overnight shift is split: hours after
 *    midnight belong to the next week.
 *  - Unpaid breaks are taken out. Paid breaks count as work.
 *  - Holiday hours are kept separate and do NOT count toward the 40.
 *    countBy "hours": only hours worked on the holiday date count.
 *    countBy "start": the whole shift counts if it starts on the holiday.
 *  - Overtime = regular (non-holiday) hours over the threshold (40).
 */
import { addDays, localDateStr, startOfLocalDay } from "../lib/time";

export interface PayBreak {
  startMs: number;
  endMs: number | null;
  unpaid: boolean;
}

export interface PayEntry {
  id: string;
  inMs: number;
  outMs: number;
  breaks: PayBreak[];
}

export interface PayRules {
  timezone: string;
  otThresholdHours: number;
  holidaysOn: boolean;
  holidayCountBy: "hours" | "start";
  /** Local "YYYY-MM-DD" holiday dates. */
  holidayDates: Set<string>;
}

export interface PayResult {
  regularHours: number;
  overtimeHours: number;
  holidayHours: number;
  totalHours: number;
  /** Hours each entry contributes to this week (after the week split and unpaid breaks). */
  byEntry: Record<string, number>;
}

const H = 3600e3;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Worked intervals of an entry: [in, out] with unpaid breaks cut out. */
export function workIntervals(e: PayEntry): Array<[number, number]> {
  let parts: Array<[number, number]> = [[e.inMs, Math.max(e.inMs, e.outMs)]];
  for (const b of e.breaks) {
    if (!b.unpaid) continue;
    const bs = b.startMs;
    const be = b.endMs ?? e.outMs;
    if (be <= bs) continue;
    const next: Array<[number, number]> = [];
    for (const [s, t] of parts) {
      if (be <= s || bs >= t) {
        next.push([s, t]);
        continue;
      }
      if (bs > s) next.push([s, bs]);
      if (be < t) next.push([be, t]);
    }
    parts = next;
  }
  return parts.filter(([s, t]) => t > s);
}

/** Cuts an interval at each local midnight so every piece sits on one date. */
export function splitAtLocalMidnights(s: number, t: number, tz: string): Array<[number, number, string]> {
  const out: Array<[number, number, string]> = [];
  let cur = s;
  while (cur < t) {
    const date = localDateStr(cur, tz);
    const nextMidnight = startOfLocalDay(addDays(date, 1), tz);
    const end = Math.min(t, nextMidnight);
    out.push([cur, end, date]);
    cur = end;
  }
  return out;
}

export function calcWeek(
  entries: PayEntry[],
  week: { startMs: number; endMs: number },
  rules: PayRules
): PayResult {
  let regularMs = 0;
  let holidayMs = 0;
  const byEntry: Record<string, number> = {};

  for (const e of entries) {
    const startDate = localDateStr(e.inMs, rules.timezone);
    const wholeShiftIsHoliday =
      rules.holidaysOn && rules.holidayCountBy === "start" && rules.holidayDates.has(startDate);
    let entryMs = 0;

    for (const [s0, t0] of workIntervals(e)) {
      // Keep only the part inside this pay week.
      const s = Math.max(s0, week.startMs);
      const t = Math.min(t0, week.endMs);
      if (t <= s) continue;

      for (const [ps, pt, date] of splitAtLocalMidnights(s, t, rules.timezone)) {
        const ms = pt - ps;
        entryMs += ms;
        const isHoliday =
          rules.holidaysOn &&
          (rules.holidayCountBy === "start" ? wholeShiftIsHoliday : rules.holidayDates.has(date));
        if (isHoliday) holidayMs += ms;
        else regularMs += ms;
      }
    }
    byEntry[e.id] = round2(entryMs / H);
  }

  const thresholdMs = rules.otThresholdHours * H;
  const overtimeMs = Math.max(0, regularMs - thresholdMs);
  const regOnlyMs = regularMs - overtimeMs;

  const regularHours = round2(regOnlyMs / H);
  const overtimeHours = round2(overtimeMs / H);
  const holidayHours = round2(holidayMs / H);
  return {
    regularHours,
    overtimeHours,
    holidayHours,
    totalHours: round2(regularHours + overtimeHours + holidayHours),
    byEntry,
  };
}
