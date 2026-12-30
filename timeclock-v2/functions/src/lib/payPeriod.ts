import { HttpsError } from "firebase-functions/v2/https";
import { Timestamp } from "firebase-admin/firestore";
import { db } from "./firebase";
import { addDays, localDateStr, startOfLocalDay, weekdayOf } from "./time";
import type { CompanySettings } from "./company";

export type PeriodStatus = "open" | "locked" | "exported";

export interface Period {
  id: string; // "YYYY-MM-DD" of the first day (a Monday by default)
  startMs: number;
  endMs: number; // exclusive: next period's start
}

/** The pay week that contains this instant. Its id is the local date it starts on. */
export function periodFor(ms: number, co: Pick<CompanySettings, "timezone" | "payWeekStart">): Period {
  const today = localDateStr(ms, co.timezone);
  const back = (weekdayOf(today) - co.payWeekStart + 7) % 7;
  return periodById(addDays(today, -back), co);
}

export function periodById(id: string, co: Pick<CompanySettings, "timezone">): Period {
  return {
    id,
    startMs: startOfLocalDay(id, co.timezone),
    endMs: startOfLocalDay(addDays(id, 7), co.timezone),
  };
}

export const periodPath = (cid: string, id: string) => `companies/${cid}/payPeriods/${id}`;

/** Creates the period record if it doesn't exist yet. */
export async function ensurePeriod(cid: string, p: Period): Promise<void> {
  const ref = db.doc(periodPath(cid, p.id));
  await ref.create({
    startsAt: Timestamp.fromMillis(p.startMs),
    endsAt: Timestamp.fromMillis(p.endMs),
    status: "open",
  }).catch((e: { code?: number }) => {
    if (e.code !== 6) throw e; // 6 = ALREADY_EXISTS
  });
}

export async function periodStatus(cid: string, id: string): Promise<PeriodStatus> {
  const snap = await db.doc(periodPath(cid, id)).get();
  return (snap.get("status") as PeriodStatus) ?? "open";
}

/**
 * Refuses a change if any of the given times falls in a locked or exported
 * pay week. Payroll already sent to ADP must be reopened first.
 */
export async function assertPeriodsOpen(
  cid: string,
  co: Pick<CompanySettings, "timezone" | "payWeekStart">,
  times: Array<number | null | undefined>
): Promise<void> {
  const ids = new Set<string>();
  for (const t of times) if (typeof t === "number") ids.add(periodFor(t, co).id);
  for (const id of ids) {
    const status = await periodStatus(cid, id);
    if (status !== "open") {
      throw new HttpsError(
        "failed-precondition",
        `The pay week starting ${id} is ${status}. An admin must reopen it before changing these hours.`
      );
    }
  }
}
