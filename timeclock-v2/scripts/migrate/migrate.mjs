#!/usr/bin/env node
/**
 * Moves one old Time Clock project (PGS USA or Apex Hub) into the v2
 * project as its own company.
 *
 *   PIN_PEPPER=... node migrate.mjs \
 *     --source-key old-project-key.json \
 *     --target-key v2-project-key.json \
 *     --cid pgs --name "PGS USA" \
 *     [--write] [--skip-photos] [--report report-pgs.json]
 *
 * Without --write it is a DRY RUN: it reads everything, builds the new
 * records and writes only the report. The old project is only ever READ.
 * Running it again overwrites the same v2 records, so you can run it a
 * second time on cutover night to bring over anything new. Don't run it
 * after officers start using v2, or it will overwrite their v2 changes.
 */
import { writeFileSync } from "node:fs";
import { Timestamp } from "firebase-admin/firestore";
import {
  args, openProject, pinKey, ts, localDate, localToUtc, addDays, periodId, weekday,
  HOL_LIST, HOL_DEFAULT, ymd,
} from "./lib.mjs";

const a = args(process.argv);
const need = ["source-key", "target-key", "cid", "name"];
for (const k of need) if (!a[k]) { console.error(`Missing --${k}`); process.exit(1); }
const PEPPER = process.env.PIN_PEPPER;
if (!PEPPER || PEPPER.length < 32) { console.error("Set PIN_PEPPER (same value as the Cloud Functions secret)."); process.exit(1); }
if (!/^[a-z0-9-]{2,32}$/.test(a.cid)) { console.error("--cid must be a short lowercase code, e.g. pgs"); process.exit(1); }

const WRITE = a.write === true;
const CID = a.cid;
const TZ = a.tz || "America/New_York";
const SUP_POSITIONS = ["Security Operations Manager", "Supervisor", "DOS", "ADOS", "Lead Concierge"];
const INSPECTOR_POSITION = "Field Inspector";
const FT = 0.3048;

const src = openProject("source", a["source-key"]);
const dst = openProject("target", a["target-key"]);
const base = `companies/${CID}`;

const report = {
  mode: WRITE ? "WRITE" : "DRY RUN",
  source: src.projectId, target: dst.projectId, company: CID, at: new Date().toISOString(),
  read: {}, written: {}, warnings: [], pinConflicts: [], postsWithoutLocation: [], usersWithoutPin: [],
  openShifts: [], lastWeekHours: [],
};
const warn = (m) => { report.warnings.push(m); console.warn("!", m); };
const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : typeof v === "string" && v ? [v] : []);
const uidOf = (oldId) => (oldId ? `${CID}_${oldId}` : null);

async function readAll(name, opts = {}) {
  const out = [];
  let q = src.db.collection(name).orderBy("__name__").limit(500);
  if (opts.select) q = q.select(...opts.select);
  for (;;) {
    const snap = await q.get();
    snap.docs.forEach((d) => out.push({ id: d.id, ...d.data() }));
    if (snap.size < 500) break;
    q = q.startAfter(snap.docs[snap.docs.length - 1]);
  }
  report.read[name] = out.length;
  return out;
}

// ---------------------------------------------------------------- writer
const writes = [];
const put = (path, data) => {
  writes.push([path, data]);
  const col = path.split("/").slice(-2, -1)[0] || path;
  report.written[col] = (report.written[col] ?? 0) + 1;
};

async function flush() {
  if (!WRITE) return;
  const w = dst.db.bulkWriter();
  w.onWriteError((e) => e.failedAttempts < 5);
  for (const [p, d] of writes) w.set(dst.db.doc(p), d);
  await w.close();
}

// ================================================================= read old data
console.log(`Reading ${src.projectId} …`);
const settingsDocs = await readAll("settings");
const settings = settingsDocs.find((d) => d.id === "app") ?? {};
const [accounts, officers, admins, entries, shifts, openShifts, setSchedules, swaps, fixes, timeOff, ptoBal,
  inspections, routes, visits, onboarding, openings, coverageRepeats, alerts, auditLog] = await Promise.all([
  readAll("accounts"), readAll("officers"), readAll("admins"), readAll("entries"), readAll("shifts"),
  readAll("openShifts"), readAll("setSchedules"), readAll("swapRequests"), readAll("fixRequests"),
  readAll("timeOff"), readAll("ptoBal"), readAll("inspections"), readAll("routes"), readAll("visits"),
  readAll("onboarding"), readAll("openings"), readAll("coverageRepeats"), readAll("alerts"), readAll("auditLog"),
]);

// ================================================================= company + holidays
const hol = settings.holidays && typeof settings.holidays === "object" ? settings.holidays : { on: false };
put(base, {
  name: a.name,
  status: "active",
  timezone: TZ,
  payWeekStart: 1,
  otThresholdHours: 40,
  autoCloseHours: 16,
  photoRetentionDays: 90,
  noShowGraceMin: Number(settings.noShowGraceMin) || 60,
  defaultRadiusM: Math.round(300 * FT),
  holidays: { on: !!hol.on, countBy: hol.countBy === "start" ? "start" : "hours", rate: Number(hol.rate) || 1.5 },
  migratedFrom: src.projectId,
  migratedAt: Timestamp.now(),
});

put(`branding/${CID}`, { name: a.name, logoUrl: null, updatedAt: Timestamp.now() });

const thisYear = new Date().getFullYear();
const keys = Array.isArray(hol.keys) ? hol.keys : HOL_DEFAULT;
for (let y = thisYear - 1; y <= thisYear + 2; y++) {
  for (const h of HOL_LIST.filter((x) => keys.includes(x.key))) {
    const [yy, m, d] = h.at(y);
    const date = ymd(yy, m, d);
    put(`${base}/holidays/${date}`, { date, name: h.name });
  }
}
for (const c of Array.isArray(hol.custom) ? hol.custom : []) {
  if (c && /^\d{4}-\d{2}-\d{2}$/.test(c.date)) put(`${base}/holidays/${c.date}`, { date: c.date, name: c.name || "Holiday" });
}

// ================================================================= accounts → accounts + posts
// In today's app an "account" is the place officers clock in (with its geofence),
// so each one becomes an account and a post with the same id.
const postName = new Map();
for (const acc of accounts) {
  const name = String(acc.name ?? "").trim() || `Post ${acc.id}`;
  postName.set(acc.id, name);
  put(`${base}/accounts/${acc.id}`, {
    name, address: acc.address ?? "", active: acc.archived !== true, legacy: acc,
  });
  const lat = Number(acc.lat), lng = Number(acc.lng);
  const hasLoc = Number.isFinite(lat) && Number.isFinite(lng);
  if (!hasLoc) report.postsWithoutLocation.push({ id: acc.id, name });
  put(`${base}/posts/${acc.id}`, {
    accountId: acc.id,
    name,
    address: acc.address ?? "",
    lat: hasLoc ? lat : null,
    lng: hasLoc ? lng : null,
    radiusM: Math.round((Number(acc.radiusFt) || 300) * FT),
    photoRequired: true,
    breaksOn: !!acc.breaksOn,
    unpaidBreaks: !!acc.unpaidBreaks,
    lateAlerts: acc.lateAlerts !== false,
    noShowAlerts: acc.noShowAlerts !== false,
    active: acc.archived !== true,
  });
}

// ================================================================= people + PINs
const pinOwner = new Map(); // key → {uid, name}
const userName = new Map();
const userPosts = new Map();

function addPin(uid, name, pin) {
  if (pin == null || pin === "") { report.usersWithoutPin.push({ uid, name }); return; }
  pin = String(pin).trim();
  if (!/^\d{4,8}$/.test(pin)) { warn(`${name}: PIN isn't 4–8 digits, not moved — set a new one in v2`); report.usersWithoutPin.push({ uid, name }); return; }
  const key = pinKey(CID, pin, PEPPER);
  const taken = pinOwner.get(key);
  if (taken) {
    report.pinConflicts.push({ keeps: taken.name, needsNewPin: name, uid });
    report.usersWithoutPin.push({ uid, name });
    return;
  }
  pinOwner.set(key, { uid, name });
  const w = writes.find(([p]) => p === `${base}/users/${uid}`);
  if (w) w[1].pinSetAt = Timestamp.now();
  put(`pinIndex/${key}`, { cid: CID, uid });
  put(`pinRefs/${uid}`, { cid: CID, key });
}

const positionsOf = (o) => [o.position, ...list(o.extraPositions)].filter(Boolean);

// Main admin PIN from today's settings becomes the company owner.
{
  const uid = `${CID}_owner`;
  userName.set(uid, "Main admin");
  put(`${base}/users/${uid}`, { name: "Main admin", role: "owner", status: "active", postIds: [], openEntryId: null, createdAt: Timestamp.now() });
  if (!settings.adminPin) warn("Main admin PIN was never changed from the default (2580). Change it in v2 right away.");
  addPin(uid, "Main admin", settings.adminPin || "2580");
}

for (const ad of admins) {
  const uid = `${CID}_admin_${ad.id}`;
  const name = String(ad.name ?? "Admin");
  userName.set(uid, name);
  put(`${base}/users/${uid}`, { name, role: "admin", status: "active", postIds: [], openEntryId: null, email: ad.email ?? "", phone: ad.phone ?? "", createdAt: ts(ad.createdAt) ?? Timestamp.now() });
  addPin(uid, name, ad.pin);
}

for (const o of officers) {
  const uid = uidOf(o.id);
  const name = String(o.name ?? "").trim() || `Officer ${o.id}`;
  const pos = positionsOf(o);
  const isSup = !!o.supervisor && pos.some((p) => SUP_POSITIONS.includes(p));
  const canInspect = pos.includes(INSPECTOR_POSITION) && o.dutyBoard !== false;
  const postIds = o.unassigned ? [] : Array.from(new Set([...list(o.accountIds), ...list(o.supervisorPosts)])).filter((p) => postName.has(p));
  userName.set(uid, name);
  userPosts.set(uid, postIds);
  put(`${base}/users/${uid}`, {
    name,
    role: isSup ? "supervisor" : canInspect ? "inspector" : "officer",
    canInspect,
    status: "active",
    unassigned: !!o.unassigned,
    position: o.position ?? "",
    employeeNo: String(o.employeeId ?? o.employeeNo ?? o.adpId ?? ""),
    phone: o.phone ?? "",
    email: o.email ?? "",
    hireDate: o.startDate ?? o.hireDate ?? null,
    postIds,
    openEntryId: null,
    legacyId: o.id,
    createdAt: ts(o.createdAt) ?? Timestamp.now(),
  });
  addPin(uid, name, o.pin);
  for (const p of postIds) {
    put(`${base}/assignments/${p}__${uid}`, { postId: p, userId: uid, userName: name, postName: postName.get(p), active: true, startedAt: ts(o.createdAt) ?? Timestamp.now(), endedAt: null, removedReason: null });
  }
}

// ================================================================= time entries
const punch = (e, side) => ({
  lat: Number.isFinite(e[`${side}Lat`]) ? e[`${side}Lat`] : null,
  lng: Number.isFinite(e[`${side}Lng`]) ? e[`${side}Lng`] : null,
  accuracyM: Number.isFinite(e[`${side}Acc`]) ? Math.round(e[`${side}Acc`]) : null,
  distanceM: Number.isFinite(e[`${side}Dist`]) ? Math.round(e[`${side}Dist`]) : null,
  photoPath: e[side === "in" ? "hasPhotoIn" : "hasPhotoOut"] ? `companies/${CID}/photos/${e.id}_${side}.jpg` : null,
  deviceId: null,
  method: "gps",
});

const openByUser = new Map();
for (const e of entries) {
  const uid = uidOf(e.officerId);
  const inTs = ts(e.clockIn);
  if (!inTs || !userName.has(uid)) { warn(`entry ${e.id}: missing clock-in or officer — not moved`); continue; }
  const outTs = ts(e.clockOut);
  const voided = e.deleted === true || e.voided === true;
  const flags = [];
  if (e.editReason || e.editedBy) flags.push("edited");
  if (e.fixPending) flags.push("needsReview");
  if (e.inGpsBackup || e.outGpsBackup) flags.push("weakGps");
  if (!postName.has(e.accountId)) warn(`entry ${e.id}: post ${e.accountId} no longer exists`);
  const status = voided ? "voided" : outTs ? "closed" : "open";
  if (status === "open") {
    if (openByUser.has(uid)) warn(`${userName.get(uid)} has more than one open shift; only the newest stays linked`);
    const prev = openByUser.get(uid);
    if (!prev || prev.ms < inTs.toMillis()) openByUser.set(uid, { id: e.id, ms: inTs.toMillis() });
    report.openShifts.push({ entryId: e.id, officer: userName.get(uid), post: postName.get(e.accountId) ?? e.accountId, since: e.clockIn });
  }
  put(`${base}/timeEntries/${e.id}`, {
    userId: uid,
    userName: userName.get(uid),
    postId: e.accountId ?? "",
    postName: postName.get(e.accountId) ?? "",
    shiftId: null,
    clockInAt: inTs,
    clockOutAt: outTs,
    in: punch(e, "in"),
    out: outTs ? punch(e, "out") : null,
    breaks: (Array.isArray(e.breaks) ? e.breaks : []).map((b) => ({ start: ts(b.start), end: ts(b.end), unpaid: !!b.unpaid })).filter((b) => b.start),
    onBreak: !outTs && !!e.onBreak,
    status,
    flags,
    payPeriodId: periodId(inTs.toMillis(), TZ),
    version: 1,
    createdAt: inTs,
    updatedAt: Timestamp.now(),
    closedBy: null,
    legacy: { editReason: e.editReason ?? null, editedBy: e.editedBy ?? null, editLog: e.editLog ?? null, clockOutMethod: e.clockOutMethod ?? null, inFace: e.inFace ?? null, outFace: e.outFace ?? null },
  });
}
for (const [uid, o] of openByUser) {
  const w = writes.find(([p]) => p === `${base}/users/${uid}`);
  if (w) w[1].openEntryId = o.id;
}

// ================================================================= schedules
function shiftTimes(date, start, end) {
  const s = localToUtc(date, start, TZ);
  const [sh, sm] = String(start).split(":").map(Number);
  const [eh, em] = String(end).split(":").map(Number);
  const endDate = eh * 60 + em <= sh * 60 + sm ? addDays(date, 1) : date;
  return { startsAt: Timestamp.fromMillis(s), endsAt: Timestamp.fromMillis(localToUtc(endDate, end, TZ)) };
}
const okTime = (t) => /^\d{1,2}:\d{2}$/.test(String(t ?? ""));

for (const s of shifts) {
  if (!s.date || !okTime(s.start) || !okTime(s.end)) { warn(`shift ${s.id}: missing date or time — not moved`); continue; }
  const uid = uidOf(s.officerId);
  const known = uid && userName.has(uid);
  put(`${base}/shifts/${s.id}`, {
    postId: s.accountId, postName: postName.get(s.accountId) ?? "",
    userId: known ? uid : null, userName: known ? userName.get(uid) : null,
    date: s.date, start: s.start, end: s.end, ...shiftTimes(s.date, s.start, s.end),
    status: s.cancelled ? "cancelled" : known ? "scheduled" : "open",
    position: s.position ?? "", note: s.note ?? "", createdAt: ts(s.createdAt) ?? Timestamp.now(),
  });
}

for (const o of openShifts) {
  if (!o.date || !okTime(o.start) || !okTime(o.end)) continue;
  const id = `open_${o.id}`;
  const filledUid = uidOf(o.filledBy ?? o.officerId);
  const filled = o.status !== "open" && filledUid && userName.has(filledUid);
  if (o.status !== "open" && !filled) continue; // closed/cancelled openings with nobody on them
  put(`${base}/shifts/${id}`, {
    postId: o.accountId, postName: postName.get(o.accountId) ?? "",
    userId: filled ? filledUid : null, userName: filled ? userName.get(filledUid) : null,
    date: o.date, start: o.start, end: o.end, ...shiftTimes(o.date, o.start, o.end),
    status: filled ? "scheduled" : "open", position: o.position ?? "", note: o.note ?? "",
    createdAt: ts(o.at) ?? Timestamp.now(),
  });
  if (o.status === "open") {
    for (const c of Array.isArray(o.claims) ? o.claims : []) {
      const cu = uidOf(typeof c === "string" ? c : c?.officerId ?? c?.id);
      if (!cu || !userName.has(cu)) continue;
      put(`${base}/claims/${id}_${cu}`, {
        shiftId: id, postId: o.accountId, userId: cu, userName: userName.get(cu),
        shiftLabel: `${postName.get(o.accountId) ?? ""}, ${o.date} ${o.start}–${o.end}`,
        status: "pending", createdAt: ts(c?.at) ?? Timestamp.now(),
      });
    }
  }
}

// Master schedules: today's "set schedules" (days 0 = Monday) → one template per post (weekday 0 = Sunday)
const templates = new Map();
for (const ss of setSchedules) {
  if (ss.active === false || !okTime(ss.start) || !okTime(ss.end)) continue;
  const uid = uidOf(ss.officerId);
  const rows = templates.get(ss.accountId) ?? [];
  for (const d of Array.isArray(ss.days) ? ss.days : []) {
    rows.push({ weekday: (Number(d) + 1) % 7, start: ss.start.padStart(5, "0"), end: ss.end.padStart(5, "0"), userId: uid && userName.has(uid) ? uid : null, position: ss.position ?? "" });
  }
  templates.set(ss.accountId, rows);
}
for (const t of coverageRepeats) {
  if (!okTime(t.start) || !okTime(t.end)) continue;
  const rows = templates.get(t.accountId) ?? [];
  for (const d of Array.isArray(t.days) ? t.days : []) rows.push({ weekday: (Number(d) + 1) % 7, start: t.start.padStart(5, "0"), end: t.end.padStart(5, "0"), userId: null, position: t.position ?? "" });
  templates.set(t.accountId, rows);
}
for (const [postId, rows] of templates) put(`${base}/templates/${postId}`, { postId, rows, updatedAt: Timestamp.now(), updatedBy: null });

// ================================================================= requests
const swapStatus = { asked: "asked", accepted: "approved", declined: "declined", cancelled: "denied" };
for (const r of swaps) {
  put(`${base}/swaps/${r.id}`, {
    shiftId: r.give?.id ?? null, postId: r.accountId,
    shiftLabel: r.give ? `${postName.get(r.accountId) ?? ""}, ${r.give.date ?? ""} ${r.give.start ?? ""}–${r.give.end ?? ""}` : "",
    fromUserId: uidOf(r.fromId), fromName: r.fromName ?? "", toUserId: uidOf(r.toId), toName: r.toName ?? "",
    note: r.note ?? "", status: swapStatus[r.status] ?? "denied", createdAt: ts(r.at) ?? Timestamp.now(), legacy: r,
  });
}

for (const f of fixes) {
  const uid = uidOf(f.officerId);
  put(`${base}/entryChanges/${f.id}`, {
    entryId: f.entryId ?? null, userId: uid, userName: f.officerName ?? userName.get(uid) ?? "", postId: f.accountId ?? null,
    kind: f.entryId ? "edit" : "missedShift", requestedBy: uid,
    proposedIn: ts(f.requestedIn), proposedOut: ts(f.requestedOut), before: { clockInAt: ts(f.origIn), clockOutAt: ts(f.origOut) },
    reason: f.reason ?? "", status: f.status === "edited" ? "approved" : f.status ?? "pending",
    createdAt: ts(f.at) ?? Timestamp.now(),
  });
}

for (const r of timeOff) {
  const uid = uidOf(r.officerId);
  put(`${base}/timeOff/${r.id}`, {
    userId: uid, userName: r.officerName ?? userName.get(uid) ?? "", postId: (userPosts.get(uid) ?? [])[0] ?? null,
    startDate: r.from, endDate: r.to ?? r.from, type: ["pto", "unpaid", "sick"].includes(String(r.type).toLowerCase()) ? String(r.type).toLowerCase() : "other",
    ptoHours: Number(r.ptoHours) || 0, note: r.note ?? "", status: r.status ?? "pending", approverId: null,
    createdAt: ts(r.at) ?? Timestamp.now(), legacyType: r.type ?? null,
  });
}

for (const b of ptoBal) {
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
  const hours = b.balance != null ? n(b.balance) : n(b.earned) + n(b.carry) + n(b.adjust) - n(b.used);
  put(`${base}/ptoBalances/${uidOf(b.id)}`, { hours: Math.round(hours * 100) / 100, legacy: b, updatedAt: Timestamp.now() });
}

// ================================================================= inspections, hiring, history
for (const i of inspections) {
  put(`${base}/inspections/${i.id}`, {
    postId: i.accountId ?? null, postName: postName.get(i.accountId) ?? "", inspectorId: uidOf(i.inspectorId ?? i.byId),
    inspectorName: i.by ?? i.inspectorName ?? "", officerId: uidOf(i.officerId), notes: i.notes ?? "",
    visitedAt: ts(i.at ?? i.createdAt) ?? Timestamp.now(), legacy: i,
  });
}
for (const r of routes) put(`${base}/legacyRoutes/${r.id}`, r);
for (const v of visits) put(`${base}/legacyVisits/${v.id}`, v);

for (const o of openings) {
  put(`${base}/openings/${o.id}`, {
    postId: o.accountId ?? null, title: o.title ?? "Opening", note: o.note ?? "",
    status: o.filled ? "filled" : o.status === "closed" ? "closed" : "open",
    filledBy: uidOf(typeof o.filled === "string" ? o.filled : o.filled?.officerId) ?? null,
    createdAt: ts(o.createdAt) ?? Timestamp.now(), legacy: o,
  });
}
for (const ob of onboarding) {
  put(`${base}/onboarding/${ob.id}`, {
    userId: uidOf(ob.officerId), name: ob.name ?? "", postId: ob.accountId ?? null, position: ob.position ?? "",
    startDate: ob.startDate ?? null, checklist: ob.steps && typeof ob.steps === "object" ? ob.steps : {},
    status: ob.done ? "done" : "in_progress", note: ob.note ?? "", legacy: ob,
  });
}

for (const al of alerts) {
  put(`${base}/alerts/legacy_${al.id}`, {
    userId: null, postId: al.accountId ?? null, type: `legacy.${al.type ?? "alert"}`,
    title: al.type ?? "Alert", body: [al.officerName, al.accountName].filter(Boolean).join(" · "),
    createdAt: ts(al.at) ?? Timestamp.now(), readAt: al.resolved ? ts(al.resolvedAt) ?? Timestamp.now() : null,
  });
}
for (const l of auditLog) {
  put(`${base}/auditLog/legacy_${l.id}`, {
    actorId: null, action: "legacy", entity: "legacy", entityId: l.entryId ?? l.officerId ?? null,
    at: ts(l.at) ?? Timestamp.now(), meta: { by: l.by ?? null, action: l.action ?? null, detail: l.detail ?? null },
  });
}

// ================================================================= last week's hours, to compare with today's app
{
  const lastMon = addDays(periodId(Date.now(), TZ), -7);
  const ws = localToUtc(lastMon, "00:00", TZ), we = localToUtc(addDays(lastMon, 7), "00:00", TZ);
  const sum = new Map();
  for (const e of entries) {
    const inMs = Date.parse(e.clockIn), outMs = Date.parse(e.clockOut);
    if (!Number.isFinite(inMs) || !Number.isFinite(outMs) || e.deleted) continue;
    let ms = Math.max(0, Math.min(outMs, we) - Math.max(inMs, ws));
    for (const b of Array.isArray(e.breaks) ? e.breaks : []) {
      if (!b.unpaid) continue;
      const s = Math.max(Date.parse(b.start), ws, inMs), t = Math.min(Date.parse(b.end ?? e.clockOut), we, outMs);
      if (t > s) ms -= t - s;
    }
    if (ms > 0) sum.set(e.officerId, (sum.get(e.officerId) ?? 0) + ms);
  }
  report.lastWeekHours = [...sum].map(([oid, ms]) => ({ officer: userName.get(uidOf(oid)) ?? oid, hours: Math.round((ms / 3600e3) * 100) / 100 }))
    .sort((x, y) => x.officer.localeCompare(y.officer));
  report.lastWeek = lastMon;
}

// ================================================================= write
console.log(`${writes.length} records prepared.`);
if (WRITE) {
  console.log(`Writing to ${dst.projectId} …`);
  await flush();
}

// Photos are big, so they're streamed one page at a time.
if (!a["skip-photos"]) {
  let moved = 0, page = 0;
  let q = src.db.collection("photos").orderBy("__name__").limit(50);
  const bucket = dst.bucket();
  for (;;) {
    const snap = await q.get();
    for (const d of snap.docs) {
      const p = d.data();
      const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/s.exec(String(p.data ?? ""));
      if (!m || !p.entryId || !["in", "out"].includes(p.which)) continue;
      if (WRITE) {
        await bucket.file(`companies/${CID}/photos/${p.entryId}_${p.which}.jpg`).save(Buffer.from(m[2], "base64"), {
          contentType: m[1], resumable: false, metadata: { cacheControl: "private, max-age=3600" },
        });
      }
      moved++;
    }
    page++;
    if (page % 10 === 0) console.log(`  photos: ${moved}`);
    if (snap.size < 50) break;
    q = q.startAfter(snap.docs[snap.docs.length - 1]);
  }
  report.written.photos = moved;
}

const out = a.report || `report-${CID}-${WRITE ? "write" : "dryrun"}.json`;
writeFileSync(out, JSON.stringify(report, null, 2));
console.log(`\n${report.mode} done. Report: ${out}`);
console.log(`  PIN conflicts: ${report.pinConflicts.length}   people needing a new PIN: ${report.usersWithoutPin.length}`);
console.log(`  posts without a location: ${report.postsWithoutLocation.length}   open shifts: ${report.openShifts.length}`);
console.log(`  warnings: ${report.warnings.length}`);
process.exit(0);
