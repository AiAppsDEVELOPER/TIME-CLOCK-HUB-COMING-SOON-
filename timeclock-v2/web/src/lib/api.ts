"use client";
import { httpsCallable } from "firebase/functions";
import { fb } from "./firebase";

/** A readable message from a Cloud Functions error. */
export function errMsg(e: unknown): string {
  const m = (e as { message?: string })?.message ?? String(e);
  if (/network|failed to fetch|unavailable/i.test(m)) return "No connection. Check your signal and try again.";
  if (/internal/i.test(m)) return "Something went wrong. Please try again.";
  return m;
}

/** Calls one of the server functions by name. */
export async function call<T = unknown>(name: string, data: Record<string, unknown> = {}): Promise<T> {
  const fn = httpsCallable<Record<string, unknown>, T>(fb().functions, name, { timeout: 30000 });
  const res = await fn(data);
  return res.data;
}

// Shapes returned by the server, used across screens.
export type Role = "owner" | "admin" | "supervisor" | "inspector" | "officer";

export interface SessionUser {
  id: string;
  name: string;
  role: Role;
  postIds: string[];
}

export interface TimesheetEntry {
  id: string;
  postId: string;
  postName: string;
  clockInAt: number;
  clockOutAt: number | null;
  hoursThisWeek: number | null;
  status: "open" | "closed" | "auto_closed" | "voided";
  flags: string[];
  onBreak: boolean;
  version: number;
}

export interface TimesheetRow {
  userId: string;
  name: string;
  employeeNo: string;
  regularHours: number;
  overtimeHours: number;
  holidayHours: number;
  totalHours: number;
  entries: TimesheetEntry[];
}

export interface Timesheet {
  period: { id: string; startMs: number; endMs: number; status: "open" | "locked" | "exported" };
  rows: TimesheetRow[];
}
