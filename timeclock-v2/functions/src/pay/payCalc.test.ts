/**
 * Run with:  npm test   (inside functions/)
 * Uses Node's built-in test runner — no extra packages.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { calcWeek, PayRules } from "./payCalc";
import { localDateTimeToUtc } from "../lib/time";

const TZ = "America/New_York";
const at = (date: string, hhmm: string) => localDateTimeToUtc(date, hhmm, TZ);
const rules = (over: Partial<PayRules> = {}): PayRules => ({
  timezone: TZ,
  otThresholdHours: 40,
  holidaysOn: false,
  holidayCountBy: "hours",
  holidayDates: new Set(),
  ...over,
});
// Week of Monday 2026-12-28 → Monday 2027-01-04
const week = { startMs: at("2026-12-28", "00:00"), endMs: at("2027-01-04", "00:00") };
const shift = (id: string, d1: string, t1: string, d2: string, t2: string) => ({
  id, inMs: at(d1, t1), outMs: at(d2, t2), breaks: [],
});

test("five 8-hour shifts = 40 regular, no overtime", () => {
  const days = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"];
  const r = calcWeek(days.map((d, i) => shift(`e${i}`, d, "07:00", d, "15:00")), week, rules());
  assert.equal(r.regularHours, 40);
  assert.equal(r.overtimeHours, 0);
});

test("overtime only after 40 regular hours", () => {
  const days = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"];
  const r = calcWeek(days.map((d, i) => shift(`e${i}`, d, "07:00", d, "17:00")), week, rules());
  assert.equal(r.regularHours, 40);
  assert.equal(r.overtimeHours, 10);
});

test("Sunday overnight: hours after midnight roll into next week", () => {
  // Sunday 2027-01-03 23:00 → Monday 07:00 = 1 h this week, 7 h next week
  const e = shift("s", "2027-01-03", "23:00", "2027-01-04", "07:00");
  assert.equal(calcWeek([e], week, rules()).totalHours, 1);
  const next = { startMs: week.endMs, endMs: at("2027-01-11", "00:00") };
  assert.equal(calcWeek([e], next, rules()).totalHours, 7);
});

test("holiday hours are separate and don't count toward 40", () => {
  const days = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"];
  const r = calcWeek(
    days.map((d, i) => shift(`e${i}`, d, "07:00", d, "17:00")),
    week,
    rules({ holidaysOn: true, holidayDates: new Set(["2027-01-01"]) })
  );
  assert.equal(r.holidayHours, 10);
  assert.equal(r.regularHours, 40);
  assert.equal(r.overtimeHours, 0);
});

test("holiday by hours: overnight into the holiday counts only after midnight", () => {
  const e = shift("n", "2026-12-31", "19:00", "2027-01-01", "07:00");
  const r = calcWeek([e], week, rules({ holidaysOn: true, holidayDates: new Set(["2027-01-01"]) }));
  assert.equal(r.regularHours, 5);
  assert.equal(r.holidayHours, 7);
});

test("holiday by start: whole shift counts when it starts on the holiday", () => {
  const e = shift("n", "2027-01-01", "19:00", "2027-01-02", "07:00");
  const r = calcWeek(
    [e], week, rules({ holidaysOn: true, holidayCountBy: "start", holidayDates: new Set(["2027-01-01"]) })
  );
  assert.equal(r.holidayHours, 12);
  assert.equal(r.regularHours, 0);
});

test("unpaid breaks are taken out, paid breaks are not", () => {
  const base = shift("b", "2026-12-28", "07:00", "2026-12-28", "15:00");
  const unpaid = calcWeek([{ ...base, breaks: [{ startMs: at("2026-12-28", "11:00"), endMs: at("2026-12-28", "11:30"), unpaid: true }] }], week, rules());
  const paid = calcWeek([{ ...base, breaks: [{ startMs: at("2026-12-28", "11:00"), endMs: at("2026-12-28", "11:30"), unpaid: false }] }], week, rules());
  assert.equal(unpaid.totalHours, 7.5);
  assert.equal(paid.totalHours, 8);
});

test("daylight-saving night (Nov 1, 2026) counts the real 9 hours", () => {
  // 10 PM Oct 31 → 6 AM Nov 1: clocks fall back, so 9 real hours.
  const w = { startMs: at("2026-10-26", "00:00"), endMs: at("2026-11-02", "00:00") };
  const e = shift("d", "2026-10-31", "22:00", "2026-11-01", "06:00");
  assert.equal(calcWeek([e], w, rules()).totalHours, 9);
});
