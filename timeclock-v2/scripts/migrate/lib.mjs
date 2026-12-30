// Shared helpers for the migration scripts. Same rules as the Cloud Functions.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

/** Same PIN key as functions/src/lib/pin.ts — must use the same PIN_PEPPER. */
export function pinKey(cid, pin, pepper) {
  return createHmac("sha256", pepper).update(`${cid}:${pin}`).digest("hex");
}

export function openProject(name, keyPath) {
  const sa = JSON.parse(readFileSync(keyPath, "utf8"));
  const app = initializeApp(
    { credential: cert(sa), projectId: sa.project_id, storageBucket: `${sa.project_id}.firebasestorage.app` },
    name
  );
  const db = getFirestore(app);
  db.settings({ ignoreUndefinedProperties: true });
  return { app, db, projectId: sa.project_id, bucket: (b) => getStorage(app).bucket(b) };
}

export function args(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
    out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------- time

const fmts = new Map();
function parts(ms, tz) {
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
    fmts.set(tz, f);
  }
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second, wd: { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[o.weekday] };
}
function offsetAt(ms, tz) {
  const p = parts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}
export function zonedToUtc(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let ms = guess - offsetAt(guess, tz);
  const again = guess - offsetAt(ms, tz);
  return again !== ms ? again : ms;
}
export const ymd = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
export function addDays(s, n) {
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
export function localDate(ms, tz) {
  const p = parts(ms, tz);
  return ymd(p.y, p.m, p.d);
}
export function weekday(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export function localToUtc(date, hhmm, tz) {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = String(hhmm).split(":").map(Number);
  return zonedToUtc(y, m, d, h || 0, mi || 0, tz);
}
/** Pay week id (local Monday) for an instant. */
export function periodId(ms, tz) {
  const today = localDate(ms, tz);
  return addDays(today, -((weekday(today) - 1 + 7) % 7));
}

/** ISO string / number / Timestamp → Timestamp (or null). */
export function ts(v) {
  if (v == null || v === "") return null;
  if (v instanceof Timestamp) return v;
  if (typeof v === "object" && typeof v.toMillis === "function") return Timestamp.fromMillis(v.toMillis());
  const ms = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(ms) ? Timestamp.fromMillis(ms) : null;
}

// ---------------------------------------------------------------- holidays (same list as today's app)

function nthWeekday(y, m, dow, n) {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return [y, m, 1 + ((dow - first + 7) % 7) + (n - 1) * 7];
  }
  const last = new Date(Date.UTC(y, m, 0));
  return [y, m, last.getUTCDate() - ((last.getUTCDay() - dow + 7) % 7)];
}
export const HOL_LIST = [
  { key: "newyear", name: "New Year's Day", at: (y) => [y, 1, 1] },
  { key: "mlk", name: "Martin Luther King Jr. Day", at: (y) => nthWeekday(y, 1, 1, 3) },
  { key: "presidents", name: "Presidents' Day", at: (y) => nthWeekday(y, 2, 1, 3) },
  { key: "memorial", name: "Memorial Day", at: (y) => nthWeekday(y, 5, 1, -1) },
  { key: "juneteenth", name: "Juneteenth", at: (y) => [y, 6, 19] },
  { key: "july4", name: "Independence Day", at: (y) => [y, 7, 4] },
  { key: "labor", name: "Labor Day", at: (y) => nthWeekday(y, 9, 1, 1) },
  { key: "columbus", name: "Columbus Day", at: (y) => nthWeekday(y, 10, 1, 2) },
  { key: "veterans", name: "Veterans Day", at: (y) => [y, 11, 11] },
  { key: "thanksgiving", name: "Thanksgiving Day", at: (y) => nthWeekday(y, 11, 4, 4) },
  { key: "blackfriday", name: "Day after Thanksgiving", at: (y) => { const t = nthWeekday(y, 11, 4, 4); return [y, 11, t[2] + 1]; } },
  { key: "xmaseve", name: "Christmas Eve", at: (y) => [y, 12, 24] },
  { key: "xmas", name: "Christmas Day", at: (y) => [y, 12, 25] },
  { key: "nye", name: "New Year's Eve", at: (y) => [y, 12, 31] },
];
export const HOL_DEFAULT = ["newyear", "memorial", "july4", "labor", "thanksgiving", "xmas"];
