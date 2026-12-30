import { onCall, HttpsError } from "firebase-functions/v2/https";
import { Timestamp, FieldValue, Transaction } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths } from "../lib/firebase";
import { parse, docId } from "../lib/validate";
import { requireCaller, requireRole, requirePostAccess, isManager } from "../lib/guards";
import { getCompany, CompanySettings } from "../lib/company";
import { periodById, periodFor, periodPath, assertPeriodsOpen, ensurePeriod } from "../lib/payPeriod";
import { audit } from "../lib/audit";
import { notify } from "../lib/notify";
import { entriesCol, TimeEntry } from "../clock/shared";
import { calcWeek, PayEntry, PayRules } from "./payCalc";

const PeriodId = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Reason = z.string().trim().min(3, "please give a reason").max(500);
const changesCol = (cid: string) => db.collection(`companies/${cid}/entryChanges`);

/** Longest shift we accept when someone types times in by hand. */
const MAX_SHIFT_MS = 24 * 3600e3;

async function payRules(cid: string, co: CompanySettings): Promise<PayRules> {
  const hol = await db.collection(`companies/${cid}/holidays`).get();
  return {
    timezone: co.timezone,
    otThresholdHours: co.otThresholdHours,
    holidaysOn: co.holidays.on,
    holidayCountBy: co.holidays.countBy,
    holidayDates: new Set(hol.docs.map((d) => d.get("date") as string)),
  };
}

function toPayEntry(id: string, e: TimeEntry, nowMs: number): PayEntry {
  return {
    id,
    inMs: e.clockInAt.toMillis(),
    outMs: e.clockOutAt ? e.clockOutAt.toMillis() : nowMs,
    breaks: e.breaks.map((b) => ({ startMs: b.start.toMillis(), endMs: b.end ? b.end.toMillis() : null, unpaid: b.unpaid })),
  };
}

/** Entries that touch a pay week (including Sunday-night shifts started the week before). */
async function weekEntries(cid: string, startMs: number, endMs: number) {
  const snap = await entriesCol(cid)
    .where("clockInAt", ">=", Timestamp.fromMillis(startMs - 36 * 3600e3))
    .where("clockInAt", "<", Timestamp.fromMillis(endMs))
    .get();
  return snap.docs
    .map((d) => ({ id: d.id, e: d.data() as TimeEntry }))
    .filter(({ e }) => e.status !== "voided")
    .filter(({ e }) => !e.clockOutAt || e.clockOutAt.toMillis() > startMs);
}

// ---------------------------------------------------------------- timesheet

export const getTimesheet = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const { periodId } = parse(z.object({ periodId: PeriodId.optional() }), req.data);

  const co = await getCompany(caller.cid);
  const period = periodId ? periodById(periodId, co) : periodFor(Date.now(), co);
  const [rules, list, periodSnap, usersSnap] = await Promise.all([
    payRules(caller.cid, co),
    weekEntries(caller.cid, period.startMs, period.endMs),
    db.doc(periodPath(caller.cid, period.id)).get(),
    db.collection(paths.users(caller.cid)).get(),
  ]);
  const users = new Map(usersSnap.docs.map((d) => [d.id, d.data()]));

  const visible = isManager(caller) ? list : list.filter(({ e }) => caller.posts.includes(e.postId));
  const byUser = new Map<string, typeof visible>();
  for (const item of visible) {
    const arr = byUser.get(item.e.userId) ?? [];
    arr.push(item);
    byUser.set(item.e.userId, arr);
  }

  const now = Date.now();
  const rows = [...byUser.entries()].map(([uid, items]) => {
    const closed = items.filter(({ e }) => e.status !== "open");
    const pay = calcWeek(closed.map(({ id, e }) => toPayEntry(id, e, now)), period, rules);
    const u = users.get(uid) ?? {};
    return {
      userId: uid,
      name: (u.name as string) ?? items[0].e.userName,
      employeeNo: (u.employeeNo as string) ?? "",
      ...pay,
      entries: items
        .sort((a, b) => a.e.clockInAt.toMillis() - b.e.clockInAt.toMillis())
        .map(({ id, e }) => ({
          id,
          postId: e.postId,
          postName: e.postName,
          clockInAt: e.clockInAt.toMillis(),
          clockOutAt: e.clockOutAt?.toMillis() ?? null,
          hoursThisWeek: pay.byEntry[id] ?? null,
          status: e.status,
          flags: e.flags,
          onBreak: e.onBreak,
          version: e.version,
        })),
    };
  });
  rows.sort((a, b) => a.name.localeCompare(b.name));

  return {
    period: { id: period.id, startMs: period.startMs, endMs: period.endMs, status: periodSnap.get("status") ?? "open" },
    rows,
  };
});

// ---------------------------------------------------------------- editing

interface EditChange {
  clockInMs: number;
  clockOutMs: number | null;
}

/**
 * Applies new times to an entry inside a transaction, with a version check
 * so an edit made on stale data is refused instead of overwriting.
 */
function applyEdit(
  tx: Transaction,
  cid: string,
  co: CompanySettings,
  ref: FirebaseFirestore.DocumentReference,
  e: TimeEntry,
  userOpenId: string | null,
  change: EditChange,
  actorId: string,
  reason: string
) {
  if (change.clockOutMs !== null) {
    if (change.clockOutMs <= change.clockInMs) throw new HttpsError("invalid-argument", "Clock-out must be after clock-in.");
    if (change.clockOutMs - change.clockInMs > MAX_SHIFT_MS) throw new HttpsError("invalid-argument", "A shift can't be longer than 24 hours.");
    if (change.clockOutMs > Date.now() + 60_000) throw new HttpsError("invalid-argument", "Clock-out can't be in the future.");
  }
  const closing = change.clockOutMs !== null;
  const now = Timestamp.now();
  const newIn = Timestamp.fromMillis(change.clockInMs);
  tx.update(ref, {
    clockInAt: newIn,
    clockOutAt: closing ? Timestamp.fromMillis(change.clockOutMs!) : null,
    status: closing ? "closed" : "open",
    onBreak: closing ? false : e.onBreak,
    breaks: closing ? e.breaks.map((b) => (b.end ? b : { ...b, end: Timestamp.fromMillis(change.clockOutMs!) })) : e.breaks,
    payPeriodId: periodFor(change.clockInMs, co).id,
    flags: FieldValue.arrayUnion("edited"),
    version: e.version + 1,
    updatedAt: now,
    closedBy: closing ? actorId : null,
  });
  if (closing && userOpenId === ref.id) {
    tx.update(db.doc(paths.user(cid, e.userId)), { openEntryId: null });
  }
  audit(cid, {
    actorId,
    action: "entry.edit",
    entity: "timeEntry",
    entityId: ref.id,
    reason,
    before: { clockInAt: e.clockInAt.toMillis(), clockOutAt: e.clockOutAt?.toMillis() ?? null },
    after: { clockInAt: change.clockInMs, clockOutAt: change.clockOutMs },
  }, tx);
}

const EditInput = z.object({
  entryId: docId,
  clockInAt: z.number().int().positive(),
  clockOutAt: z.number().int().positive().nullable(),
  reason: Reason,
  /** The version the editor saw. Stale edits are refused. */
  version: z.number().int().positive(),
});

/** Admin or post supervisor fixes the times on a shift. Reason required. */
export const editEntry = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(EditInput, req.data);
  const co = await getCompany(caller.cid);
  const ref = entriesCol(caller.cid).doc(input.entryId);

  const first = await ref.get();
  if (!first.exists) throw new HttpsError("not-found", "Shift not found.");
  const e0 = first.data() as TimeEntry;
  requirePostAccess(caller, e0.postId);
  await assertPeriodsOpen(caller.cid, co, [
    e0.clockInAt.toMillis(), e0.clockOutAt?.toMillis(), input.clockInAt, input.clockOutAt,
  ]);

  await db.runTransaction(async (tx) => {
    const [snap, u] = await Promise.all([tx.get(ref), tx.get(db.doc(paths.user(caller.cid, e0.userId)))]);
    const e = snap.data() as TimeEntry;
    if (e.version !== input.version) {
      throw new HttpsError("aborted", "Someone changed this shift a moment ago. Refresh and try again.");
    }
    if (e.status === "voided") throw new HttpsError("failed-precondition", "This shift was removed.");
    applyEdit(tx, caller.cid, co, ref, e, (u.get("openEntryId") as string) ?? null,
      { clockInMs: input.clockInAt, clockOutMs: input.clockOutAt }, caller.uid, input.reason);
    tx.create(changesCol(caller.cid).doc(), {
      entryId: input.entryId, userId: e.userId, userName: e.userName, postId: e.postId,
      kind: "edit", requestedBy: caller.uid, status: "applied", reason: input.reason,
      before: { clockInAt: e.clockInAt, clockOutAt: e.clockOutAt },
      proposedIn: Timestamp.fromMillis(input.clockInAt),
      proposedOut: input.clockOutAt ? Timestamp.fromMillis(input.clockOutAt) : null,
      reviewedBy: caller.uid, reviewedAt: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(),
    });
  });
  return { ok: true };
});

/** Removes a shift from pay (kept on file, marked voided). Managers only. */
export const voidEntry = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(z.object({ entryId: docId, reason: Reason, version: z.number().int().positive() }), req.data);
  const co = await getCompany(caller.cid);
  const ref = entriesCol(caller.cid).doc(input.entryId);
  const first = await ref.get();
  if (!first.exists) throw new HttpsError("not-found", "Shift not found.");
  const e0 = first.data() as TimeEntry;
  await assertPeriodsOpen(caller.cid, co, [e0.clockInAt.toMillis(), e0.clockOutAt?.toMillis()]);

  await db.runTransaction(async (tx) => {
    const userRef = db.doc(paths.user(caller.cid, e0.userId));
    const [snap, u] = await Promise.all([tx.get(ref), tx.get(userRef)]);
    const e = snap.data() as TimeEntry;
    if (e.version !== input.version) throw new HttpsError("aborted", "Someone changed this shift. Refresh and try again.");
    tx.update(ref, { status: "voided", onBreak: false, version: e.version + 1, updatedAt: Timestamp.now() });
    if (u.get("openEntryId") === input.entryId) tx.update(userRef, { openEntryId: null });
    audit(caller.cid, { actorId: caller.uid, action: "entry.void", entity: "timeEntry", entityId: input.entryId, reason: input.reason }, tx);
  });
  return { ok: true };
});

// ---------------------------------------------------------------- fix requests

const FixInput = z.object({
  entryId: docId.nullable(), // null = a shift that's missing entirely
  postId: docId,
  proposedIn: z.number().int().positive(),
  proposedOut: z.number().int().positive(),
  reason: Reason,
});

/** An officer asks for their own times to be fixed, or for a missing shift to be added. */
export const requestFix = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const input = parse(FixInput, req.data);
  if (input.proposedOut <= input.proposedIn) throw new HttpsError("invalid-argument", "Clock-out must be after clock-in.");
  if (input.proposedOut - input.proposedIn > MAX_SHIFT_MS) throw new HttpsError("invalid-argument", "A shift can't be longer than 24 hours.");
  if (input.proposedOut > Date.now() + 60_000) throw new HttpsError("invalid-argument", "Times can't be in the future.");

  let userName = "";
  if (input.entryId) {
    const e = await entriesCol(caller.cid).doc(input.entryId).get();
    if (!e.exists || e.get("userId") !== caller.uid) throw new HttpsError("not-found", "Shift not found.");
    userName = e.get("userName");
  } else {
    if (!caller.posts.includes(input.postId)) throw new HttpsError("permission-denied", "You're not assigned to that post.");
    userName = (await db.doc(paths.user(caller.cid, caller.uid)).get()).get("name") ?? "";
  }

  const ref = changesCol(caller.cid).doc();
  await ref.set({
    entryId: input.entryId,
    userId: caller.uid,
    userName,
    postId: input.postId,
    kind: input.entryId ? "edit" : "missedShift",
    requestedBy: caller.uid,
    proposedIn: Timestamp.fromMillis(input.proposedIn),
    proposedOut: Timestamp.fromMillis(input.proposedOut),
    reason: input.reason,
    status: "pending",
    createdAt: FieldValue.serverTimestamp(),
  });
  await notify(caller.cid, {
    userId: null,
    postId: input.postId,
    type: "fix.requested",
    title: "Time fix requested",
    body: `${userName} asked for a time fix: ${input.reason}`,
    data: { changeId: ref.id },
  });
  return { changeId: ref.id };
});

/** Supervisor (their posts) or admin approves or denies a fix request. */
export const decideFix = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(
    z.object({ changeId: docId, approve: z.boolean(), note: z.string().max(500).optional() }),
    req.data
  );
  const co = await getCompany(caller.cid);
  const cref = changesCol(caller.cid).doc(input.changeId);
  const c0 = await cref.get();
  if (!c0.exists || c0.get("status") !== "pending") throw new HttpsError("failed-precondition", "That request was already handled.");
  requirePostAccess(caller, c0.get("postId"));
  if (c0.get("userId") === caller.uid && !isManager(caller)) {
    throw new HttpsError("permission-denied", "Someone else has to approve your own time fix.");
  }

  const pIn = (c0.get("proposedIn") as Timestamp).toMillis();
  const pOut = (c0.get("proposedOut") as Timestamp).toMillis();
  const entryId = c0.get("entryId") as string | null;

  if (input.approve) {
    const times: number[] = [pIn, pOut];
    if (entryId) {
      const e = await entriesCol(caller.cid).doc(entryId).get();
      times.push(e.get("clockInAt")?.toMillis(), e.get("clockOutAt")?.toMillis());
    }
    await assertPeriodsOpen(caller.cid, co, times);
  }

  await db.runTransaction(async (tx) => {
    const c = await tx.get(cref);
    if (c.get("status") !== "pending") throw new HttpsError("failed-precondition", "That request was already handled.");
    const uid = c.get("userId") as string;

    if (input.approve && entryId) {
      const ref = entriesCol(caller.cid).doc(entryId);
      const [snap, u] = await Promise.all([tx.get(ref), tx.get(db.doc(paths.user(caller.cid, uid)))]);
      applyEdit(tx, caller.cid, co, ref, snap.data() as TimeEntry, (u.get("openEntryId") as string) ?? null,
        { clockInMs: pIn, clockOutMs: pOut }, caller.uid, `Officer request: ${c.get("reason")}`);
    } else if (input.approve) {
      const post = await tx.get(db.doc(`companies/${caller.cid}/posts/${c.get("postId")}`));
      const ref = entriesCol(caller.cid).doc();
      const now = Timestamp.now();
      const manual = { lat: null, lng: null, accuracyM: null, distanceM: null, photoPath: null, deviceId: null, method: "manual" as const };
      const entry: TimeEntry = {
        userId: uid, userName: c.get("userName"), postId: c.get("postId"), postName: post.get("name") ?? "",
        shiftId: null, clockInAt: Timestamp.fromMillis(pIn), clockOutAt: Timestamp.fromMillis(pOut),
        in: manual, out: manual, breaks: [], onBreak: false, status: "closed", flags: ["manual"],
        payPeriodId: periodFor(pIn, co).id, version: 1, createdAt: now, updatedAt: now, closedBy: caller.uid,
      };
      tx.create(ref, entry);
      audit(caller.cid, { actorId: caller.uid, action: "entry.addMissing", entity: "timeEntry", entityId: ref.id, reason: c.get("reason") }, tx);
    }

    tx.update(cref, {
      status: input.approve ? "approved" : "denied",
      reviewedBy: caller.uid,
      reviewedAt: FieldValue.serverTimestamp(),
      note: input.note ?? null,
    });
  });

  await notify(caller.cid, {
    userId: c0.get("userId"),
    type: "fix.decided",
    title: input.approve ? "Time fix approved" : "Time fix not approved",
    body: input.note || (input.approve ? "Your hours were updated." : "Ask your supervisor for details."),
  });
  return { ok: true };
});

// ---------------------------------------------------------------- pay weeks

export const lockPayPeriod = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const { periodId } = parse(z.object({ periodId: PeriodId }), req.data);
  const co = await getCompany(caller.cid);
  const p = periodById(periodId, co);
  if (p.endMs > Date.now()) throw new HttpsError("failed-precondition", "This pay week isn't over yet.");
  await ensurePeriod(caller.cid, p);

  const open = (await weekEntries(caller.cid, p.startMs, p.endMs)).filter(({ e }) => e.status === "open");
  if (open.length) {
    throw new HttpsError("failed-precondition", `${open.length} shift(s) in this week are still open. Close them first.`);
  }
  await db.doc(periodPath(caller.cid, periodId)).update({ status: "locked", lockedBy: caller.uid, lockedAt: FieldValue.serverTimestamp() });
  await audit(caller.cid, { actorId: caller.uid, action: "period.lock", entity: "payPeriod", entityId: periodId });
  return { ok: true };
});

export const unlockPayPeriod = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(z.object({ periodId: PeriodId, reason: Reason }), req.data);
  await db.doc(periodPath(caller.cid, input.periodId)).update({ status: "open", reopenedBy: caller.uid, reopenedAt: FieldValue.serverTimestamp() });
  await audit(caller.cid, { actorId: caller.uid, action: "period.reopen", entity: "payPeriod", entityId: input.periodId, reason: input.reason });
  return { ok: true };
});

/** CSV for ADP. The week must be locked first so the numbers can't move afterwards. */
export const exportADP = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const { periodId } = parse(z.object({ periodId: PeriodId }), req.data);
  const co = await getCompany(caller.cid);
  const p = periodById(periodId, co);
  const ps = await db.doc(periodPath(caller.cid, periodId)).get();
  if (!ps.exists || ps.get("status") === "open") throw new HttpsError("failed-precondition", "Lock the pay week before exporting.");

  const [rules, list, usersSnap] = await Promise.all([
    payRules(caller.cid, co),
    weekEntries(caller.cid, p.startMs, p.endMs),
    db.collection(paths.users(caller.cid)).get(),
  ]);
  const users = new Map(usersSnap.docs.map((d) => [d.id, d.data()]));
  const byUser = new Map<string, PayEntry[]>();
  const now = Date.now();
  for (const { id, e } of list) {
    const arr = byUser.get(e.userId) ?? [];
    arr.push(toPayEntry(id, e, now));
    byUser.set(e.userId, arr);
  }

  const esc = (s: unknown) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const lines = ["Employee ID,Name,Regular Hours,Overtime Hours,Holiday Hours,Total Hours"];
  const rows = [...byUser.entries()]
    .map(([uid, entries]) => ({ u: users.get(uid) ?? {}, pay: calcWeek(entries, p, rules) }))
    .sort((a, b) => String(a.u.name).localeCompare(String(b.u.name)));
  for (const { u, pay } of rows) {
    lines.push([esc(u.employeeNo), esc(u.name), pay.regularHours, pay.overtimeHours, pay.holidayHours, pay.totalHours].join(","));
  }

  await db.doc(periodPath(caller.cid, periodId)).update({ status: "exported", exportedBy: caller.uid, exportedAt: FieldValue.serverTimestamp() });
  await audit(caller.cid, { actorId: caller.uid, action: "period.export", entity: "payPeriod", entityId: periodId });
  return { filename: `${caller.cid}-hours-${periodId}.csv`, csv: lines.join("\n") + "\n" };
});

