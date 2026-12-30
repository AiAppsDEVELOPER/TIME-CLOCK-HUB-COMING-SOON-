import { HttpsError } from "firebase-functions/v2/https";
import { db, paths } from "./firebase";

export type HolidayCountBy = "hours" | "start";

/** Company settings, with the same defaults for every company. */
export interface CompanySettings {
  name: string;
  status: "active" | "disabled";
  timezone: string;
  /** 1 = Monday. Pay week runs Monday 12 AM → Sunday 11:59 PM. */
  payWeekStart: number;
  otThresholdHours: number;
  /** Open shifts longer than this are closed automatically (never touches closed ones). */
  autoCloseHours: number;
  photoRetentionDays: number;
  /** Minutes after a shift starts before a no-show alert goes out. */
  noShowGraceMin: number;
  defaultRadiusM: number;
  holidays: {
    on: boolean;
    /** "hours": only hours worked on the holiday count; "start": the whole shift counts if it starts on the holiday. */
    countBy: HolidayCountBy;
    rate: number;
  };
  logoUrl?: string | null;
}

export const DEFAULTS: Omit<CompanySettings, "name"> = {
  status: "active",
  timezone: "America/New_York",
  payWeekStart: 1,
  otThresholdHours: 40,
  autoCloseHours: 16,
  photoRetentionDays: 90,
  noShowGraceMin: 60,
  defaultRadiusM: 91, // 300 ft, same as today
  holidays: { on: false, countBy: "hours", rate: 1.5 },
  logoUrl: null,
};

export async function getCompany(cid: string): Promise<CompanySettings> {
  const snap = await db.doc(paths.company(cid)).get();
  if (!snap.exists) throw new HttpsError("not-found", "Company not found.");
  const d = snap.data() ?? {};
  return {
    ...DEFAULTS,
    ...d,
    holidays: { ...DEFAULTS.holidays, ...(d.holidays ?? {}) },
    name: d.name ?? cid,
  } as CompanySettings;
}
