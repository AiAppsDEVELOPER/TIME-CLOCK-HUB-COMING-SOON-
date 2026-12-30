import { onCall, HttpsError } from "firebase-functions/v2/https";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths } from "../lib/firebase";
import { parse, docId } from "../lib/validate";
import { requireCaller, requireRole, requirePostAccess } from "../lib/guards";
import { getCompany } from "../lib/company";
import { addDays, hhmmToMin, localDateTimeToUtc, weekdayOf } from "../lib/time";
import { audit } from "../lib/audit";
import { notify } from "../lib/notify";
import { loadPost } from "../clock/shared";

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM");
const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const shiftsCol = (cid: string) => db.collection(`companies/${cid}/shifts`);
const claimsCol = (cid: string) => db.collection(`companies/${cid}/claims`);
const swapsCol = (cid: string) => db.collection(`companies/${cid}/swaps`);

/** Start/end instants for a local date + times; an end at or before the start is the next morning. */
function shiftTimes(date: string, start: string, end: string, tz: string) {
  const s = localDateTimeToUtc(date, start, tz);
  const endDate = hhmmToMin(end) <= hhmmToMin(start) ? addDays(date, 1) : date;
  return { startsAt: s, endsAt: localDateTimeToUtc(endDate, end, tz) };
}

async function userName(cid: string, uid: string | null): Promise<string | null> {
  if (!uid) return null;
  const u = await db.doc(paths.user(cid, uid)).get();
  if (!u.exists || u.get("status") !== "active") throw new HttpsError("not-found", "That officer wasn't found or is turned off.");
  return u.get("name");
}

/** Refuses a shift that overlaps another of the same person's shifts. */
async function assertNoOverlap(cid: string, uid: string, s: number, e: number, exceptId?: string) {
  const snap = await shiftsCol(cid)
    .where("userId", "==", uid)
    .where("startsAt", ">=", Timestamp.fromMillis(s - 24 * 3600e3))
    .where("startsAt", "<", Timestamp.fromMillis(e))
    .get();
  const clash = snap.docs.find(
    (d) => d.id !== exceptId && d.get("status") !== "cancelled" && (d.get("endsAt") as Timestamp).toMillis() > s
  );
  if (clash) {
    throw new HttpsError("already-exists", `That overlaps another shift at ${clash.get("postName")} (${clash.get("date")} ${clash.get("start")}–${clash.get("end")}).`);
  }
}

// ---------------------------------------------------------------- master schedule

const TemplateRow = z.object({
  weekday: z.number().int().min(0).max(6), // 0 = Sunday
  start: HHMM,
  end: HHMM,
  userId: docId.nullable(), // null = open shift every week
  position: z.string().max(60).optional(),
});

/** Saves a post's weekly master schedule. Supervisors can build it from their phone. */
export const saveTemplate = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(z.object({ postId: docId, rows: z.array(TemplateRow).max(200) }), req.data);
  requirePostAccess(caller, input.postId);
  await loadPost(caller.cid, input.postId);
  await db.doc(`companies/${caller.cid}/templates/${input.postId}`).set({
    postId: input.postId,
    rows: input.rows,
    updatedBy: caller.uid,
    updatedAt: FieldValue.serverTimestamp(),
  });
  await audit(caller.cid, { actorId: caller.uid, action: "template.save", entity: "post", entityId: input.postId, after: { rows: input.rows.length } });
  return { ok: true };
});

/**
 * Creates real shifts from the master schedule for 1–8 weeks. Safe to run
 * twice: each shift gets a fixed id, so nothing is doubled.
 */
export const generateWeeks = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(z.object({ postId: docId, fromDate: DateStr, weeks: z.number().int().min(1).max(8) }), req.data);
  requirePostAccess(caller, input.postId);

  const [co, post, tpl] = await Promise.all([
    getCompany(caller.cid),
    loadPost(caller.cid, input.postId),
    db.doc(`companies/${caller.cid}/templates/${input.postId}`).get(),
  ]);
  const rows = (tpl.get("rows") ?? []) as z.infer<typeof TemplateRow>[];
  if (rows.length === 0) throw new HttpsError("failed-precondition", "This post has no master schedule yet.");

  const names = new Map<string, string>();
  for (const id of new Set(rows.map((r) => r.userId).filter(Boolean) as string[])) {
    const u = await db.doc(paths.user(caller.cid, id)).get();
    if (u.exists) names.set(id, u.get("name"));
  }

  let made = 0;
  const writer = db.bulkWriter();
  for (let i = 0; i < input.weeks * 7; i++) {
    const date = addDays(input.fromDate, i);
    const wd = weekdayOf(date);
    rows.forEach((r, idx) => {
      if (r.weekday !== wd) return;
      const t = shiftTimes(date, r.start, r.end, co.timezone);
      const assigned = r.userId && names.has(r.userId) ? r.userId : null;
      writer.create(shiftsCol(caller.cid).doc(`${input.postId}_${date}_${idx}`), {
        postId: input.postId, postName: post.name,
        userId: assigned, userName: assigned ? names.get(assigned) : null,
        date, start: r.start, end: r.end,
        startsAt: Timestamp.fromMillis(t.startsAt), endsAt: Timestamp.fromMillis(t.endsAt),
        status: assigned ? "scheduled" : "open",
        position: r.position ?? "", note: "", templateRow: idx,
        createdBy: caller.uid, createdAt: FieldValue.serverTimestamp(),
      }).then(() => { made++; }).catch(() => { /* already exists — skip */ });
    });
  }
  await writer.close();
  await audit(caller.cid, { actorId: caller.uid, action: "schedule.generate", entity: "post", entityId: input.postId, meta: { from: input.fromDate, weeks: input.weeks, made } });
  return { made };
});

// ---------------------------------------------------------------- single shifts

const ShiftInput = z.object({
  id: docId.optional(),
  postId: docId,
  userId: docId.nullable(),
  date: DateStr,
  start: HHMM,
  end: HHMM,
  position: z.string().max(60).optional(),
  note: z.string().max(300).optional(),
});

export const upsertShift = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(ShiftInput, req.data);
  requirePostAccess(caller, input.postId);
  const [co, post] = await Promise.all([getCompany(caller.cid), loadPost(caller.cid, input.postId)]);
  const t = shiftTimes(input.date, input.start, input.end, co.timezone);
  const name = await userName(caller.cid, input.userId);
  if (input.userId) await assertNoOverlap(caller.cid, input.userId, t.startsAt, t.endsAt, input.id);

  const ref = input.id ? shiftsCol(caller.cid).doc(input.id) : shiftsCol(caller.cid).doc();
  if (input.id) {
    const old = await ref.get();
    if (!old.exists) throw new HttpsError("not-found", "Shift not found.");
    requirePostAccess(caller, old.get("postId"));
  }
  await ref.set({
    postId: input.postId, postName: post.name,
    userId: input.userId, userName: name,
    date: input.date, start: input.start, end: input.end,
    startsAt: Timestamp.fromMillis(t.startsAt), endsAt: Timestamp.fromMillis(t.endsAt),
    status: input.userId ? "scheduled" : "open",
    position: input.position ?? "", note: input.note ?? "",
    updatedBy: caller.uid, updatedAt: FieldValue.serverTimestamp(),
    ...(input.id ? {} : { createdBy: caller.uid, createdAt: FieldValue.serverTimestamp() }),
  }, { merge: true });
  await audit(caller.cid, { actorId: caller.uid, action: input.id ? "shift.edit" : "shift.add", entity: "shift", entityId: ref.id, after: { ...input } });
  if (input.userId && input.userId !== caller.uid) {
    await notify(caller.cid, { userId: input.userId, type: "shift.assigned", title: "New shift", body: `${post.name}, ${input.date} ${input.start}–${input.end}` });
  }
  return { id: ref.id };
});

export const cancelShift = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(z.object({ id: docId, reason: z.string().trim().min(3).max(300) }), req.data);
  const ref = shiftsCol(caller.cid).doc(input.id);
  const s = await ref.get();
  if (!s.exists) throw new HttpsError("not-found", "Shift not found.");
  requirePostAccess(caller, s.get("postId"));
  await ref.update({ status: "cancelled", cancelReason: input.reason, updatedBy: caller.uid, updatedAt: FieldValue.serverTimestamp() });
  await audit(caller.cid, { actorId: caller.uid, action: "shift.cancel", entity: "shift", entityId: input.id, reason: input.reason });
  if (s.get("userId")) {
    await notify(caller.cid, { userId: s.get("userId"), type: "shift.cancelled", title: "Shift cancelled", body: `${s.get("postName")}, ${s.get("date")} ${s.get("start")}–${s.get("end")}: ${input.reason}` });
  }
  return { ok: true };
});

// ---------------------------------------------------------------- open shifts

/** An officer asks to pick up an open shift at one of their posts. */
export const claimOpenShift = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const { shiftId } = parse(z.object({ shiftId: docId }), req.data);
  const s = await shiftsCol(caller.cid).doc(shiftId).get();
  if (!s.exists || s.get("status") !== "open") throw new HttpsError("failed-precondition", "That shift isn't open anymore.");
  if (!caller.posts.includes(s.get("postId"))) throw new HttpsError("permission-denied", "That shift is at a post you're not assigned to.");
  await assertNoOverlap(caller.cid, caller.uid, s.get("startsAt").toMillis(), s.get("endsAt").toMillis());

  const ref = claimsCol(caller.cid).doc(`${shiftId}_${caller.uid}`);
  const name = await userName(caller.cid, caller.uid);
  await ref.create({
    shiftId, postId: s.get("postId"), userId: caller.uid, userName: name,
    shiftLabel: `${s.get("postName")}, ${s.get("date")} ${s.get("start")}–${s.get("end")}`,
    status: "pending", createdAt: FieldValue.serverTimestamp(),
  }).catch(() => { throw new HttpsError("already-exists", "You already asked for this shift."); });
  await notify(caller.cid, { userId: null, postId: s.get("postId"), type: "claim.requested", title: "Open shift pickup", body: `${name} wants ${s.get("postName")}, ${s.get("date")} ${s.get("start")}–${s.get("end")}` });
  return { ok: true };
});

export const decideClaim = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(z.object({ claimId: docId, approve: z.boolean() }), req.data);
  const cref = claimsCol(caller.cid).doc(input.claimId);
  const c0 = await cref.get();
  if (!c0.exists || c0.get("status") !== "pending") throw new HttpsError("failed-precondition", "That request was already handled.");
  requirePostAccess(caller, c0.get("postId"));
  const shiftRef = shiftsCol(caller.cid).doc(c0.get("shiftId"));
  const others = input.approve
    ? await claimsCol(caller.cid).where("shiftId", "==", c0.get("shiftId")).where("status", "==", "pending").get()
    : null;

  await db.runTransaction(async (tx) => {
    const [c, s] = await Promise.all([tx.get(cref), tx.get(shiftRef)]);
    if (c.get("status") !== "pending") throw new HttpsError("failed-precondition", "That request was already handled.");
    if (input.approve) {
      if (s.get("status") !== "open") throw new HttpsError("failed-precondition", "Someone already got this shift.");
      tx.update(shiftRef, { userId: c.get("userId"), userName: c.get("userName"), status: "scheduled", updatedBy: caller.uid, updatedAt: FieldValue.serverTimestamp() });
      others?.docs.forEach((d) => { if (d.id !== cref.id) tx.update(d.ref, { status: "denied", reviewedBy: caller.uid }); });
    }
    tx.update(cref, { status: input.approve ? "approved" : "denied", reviewedBy: caller.uid, reviewedAt: FieldValue.serverTimestamp() });
    audit(caller.cid, { actorId: caller.uid, action: input.approve ? "claim.approve" : "claim.deny", entity: "shift", entityId: shiftRef.id, meta: { userId: c.get("userId") } }, tx);
  });
  await notify(caller.cid, { userId: c0.get("userId"), type: "claim.decided", title: input.approve ? "Shift is yours" : "Pickup not approved", body: c0.get("shiftLabel") });
  return { ok: true };
});

// ---------------------------------------------------------------- swaps

/** Officer offers one of their shifts to a co-worker at the same post. */
export const requestSwap = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const input = parse(z.object({ shiftId: docId, toUserId: docId, note: z.string().max(300).optional() }), req.data);
  const s = await shiftsCol(caller.cid).doc(input.shiftId).get();
  if (!s.exists || s.get("userId") !== caller.uid || s.get("status") !== "scheduled") throw new HttpsError("failed-precondition", "You can only offer your own upcoming shifts.");
  if ((s.get("startsAt") as Timestamp).toMillis() < Date.now()) throw new HttpsError("failed-precondition", "That shift already started.");
  const to = await db.doc(paths.user(caller.cid, input.toUserId)).get();
  if (!to.exists || to.get("status") !== "active" || !(to.get("postIds") ?? []).includes(s.get("postId"))) {
    throw new HttpsError("failed-precondition", "That person isn't assigned to this post.");
  }
  const ref = swapsCol(caller.cid).doc();
  const from = await userName(caller.cid, caller.uid);
  await ref.set({
    shiftId: input.shiftId, postId: s.get("postId"),
    shiftLabel: `${s.get("postName")}, ${s.get("date")} ${s.get("start")}–${s.get("end")}`,
    fromUserId: caller.uid, fromName: from, toUserId: input.toUserId, toName: to.get("name"),
    note: input.note ?? "", status: "asked", createdAt: FieldValue.serverTimestamp(),
  });
  await notify(caller.cid, { userId: input.toUserId, type: "swap.asked", title: "Shift swap request", body: `${from} asked you to take ${s.get("postName")}, ${s.get("date")} ${s.get("start")}–${s.get("end")}` });
  return { id: ref.id };
});

/** The co-worker accepts or declines. Accepted swaps then go to a supervisor. */
export const respondSwap = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const input = parse(z.object({ swapId: docId, accept: z.boolean() }), req.data);
  const ref = swapsCol(caller.cid).doc(input.swapId);
  const sw = await ref.get();
  if (!sw.exists || sw.get("toUserId") !== caller.uid || sw.get("status") !== "asked") throw new HttpsError("failed-precondition", "That request was already handled.");
  await ref.update({ status: input.accept ? "accepted" : "declined", respondedAt: FieldValue.serverTimestamp() });
  await notify(caller.cid, input.accept
    ? { userId: null, postId: sw.get("postId"), type: "swap.approve", title: "Swap to approve", body: `${sw.get("fromName")} → ${sw.get("toName")}: ${sw.get("shiftLabel")}` }
    : { userId: sw.get("fromUserId"), type: "swap.declined", title: "Swap declined", body: `${sw.get("toName")} can't take ${sw.get("shiftLabel")}` });
  return { ok: true };
});

export const decideSwap = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(z.object({ swapId: docId, approve: z.boolean() }), req.data);
  const ref = swapsCol(caller.cid).doc(input.swapId);
  const sw0 = await ref.get();
  if (!sw0.exists || sw0.get("status") !== "accepted") throw new HttpsError("failed-precondition", "That swap isn't waiting for approval.");
  requirePostAccess(caller, sw0.get("postId"));
  const shiftRef = shiftsCol(caller.cid).doc(sw0.get("shiftId"));
  if (input.approve) {
    const s = await shiftRef.get();
    await assertNoOverlap(caller.cid, sw0.get("toUserId"), s.get("startsAt").toMillis(), s.get("endsAt").toMillis(), shiftRef.id);
  }
  await db.runTransaction(async (tx) => {
    const [sw, s] = await Promise.all([tx.get(ref), tx.get(shiftRef)]);
    if (sw.get("status") !== "accepted") throw new HttpsError("failed-precondition", "That swap was already handled.");
    if (input.approve) {
      if (s.get("userId") !== sw.get("fromUserId")) throw new HttpsError("failed-precondition", "That shift changed since the swap was asked.");
      tx.update(shiftRef, { userId: sw.get("toUserId"), userName: sw.get("toName"), updatedBy: caller.uid, updatedAt: FieldValue.serverTimestamp() });
    }
    tx.update(ref, { status: input.approve ? "approved" : "denied", reviewedBy: caller.uid, reviewedAt: FieldValue.serverTimestamp() });
    audit(caller.cid, { actorId: caller.uid, action: input.approve ? "swap.approve" : "swap.deny", entity: "shift", entityId: shiftRef.id }, tx);
  });
  for (const uid of [sw0.get("fromUserId"), sw0.get("toUserId")]) {
    await notify(caller.cid, { userId: uid, type: "swap.decided", title: input.approve ? "Swap approved" : "Swap not approved", body: sw0.get("shiftLabel") });
  }
  return { ok: true };
});
