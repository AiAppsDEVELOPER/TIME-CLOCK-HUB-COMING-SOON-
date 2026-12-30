import { onCall, HttpsError } from "firebase-functions/v2/https";
import { FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths } from "../lib/firebase";
import { parse, docId } from "../lib/validate";
import { requireCaller, requireRole, requirePostAccess, isManager } from "../lib/guards";
import { checkFence } from "../lib/geo";
import { getCompany } from "../lib/company";
import { audit } from "../lib/audit";
import { notify } from "../lib/notify";
import { Fix, loadPost } from "../clock/shared";

// ---------------------------------------------------------------- inspections

/** A field inspector (or supervisor/admin) logs a visit to a post. */
export const logInspection = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const input = parse(z.object({
    postId: docId,
    officerId: docId.nullable().optional(),
    fix: Fix,
    results: z.record(z.string().max(60), z.enum(["pass", "fail", "na"])).default({}),
    notes: z.string().max(2000).default(""),
  }), req.data);

  const me = await db.doc(paths.user(caller.cid, caller.uid)).get();
  const allowed = isManager(caller) || caller.role === "inspector" || caller.role === "supervisor" || me.get("canInspect") === true;
  if (!allowed) throw new HttpsError("permission-denied", "Inspections are for inspectors and supervisors.");

  const [co, post] = await Promise.all([getCompany(caller.cid), loadPost(caller.cid, input.postId)]);
  const fence = checkFence({ lat: post.lat, lng: post.lng, radiusM: post.radiusM || co.defaultRadiusM }, input.fix);
  const fails = Object.entries(input.results).filter(([, v]) => v === "fail").map(([k]) => k);

  const ref = db.collection(`companies/${caller.cid}/inspections`).doc();
  await ref.set({
    postId: input.postId, postName: post.name,
    inspectorId: caller.uid, inspectorName: me.get("name"),
    officerId: input.officerId ?? null,
    results: input.results, fails, notes: input.notes,
    lat: input.fix.lat, lng: input.fix.lng, accuracyM: Math.round(input.fix.accuracyM),
    distanceM: fence.distanceM, atPost: fence.inside,
    visitedAt: FieldValue.serverTimestamp(),
  });
  await audit(caller.cid, { actorId: caller.uid, action: "inspection.log", entity: "inspection", entityId: ref.id, meta: { postId: input.postId, fails } });
  if (fails.length) {
    await notify(caller.cid, { userId: null, postId: input.postId, type: "inspection.failed", title: "Inspection items failed", body: `${post.name}: ${fails.join(", ")}` });
  }
  return { id: ref.id, atPost: fence.inside };
});

// ---------------------------------------------------------------- alerts & push

export const registerPushToken = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const input = parse(z.object({
    token: z.string().regex(/^[A-Za-z0-9_:-]{20,400}$/),
    platform: z.enum(["android", "ios", "web"]),
  }), req.data);
  await db.doc(`pushTokens/${input.token}`).set({
    uid: caller.uid, cid: caller.cid, platform: input.platform, updatedAt: FieldValue.serverTimestamp(),
  });
  return { ok: true };
});

export const markAlertRead = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const { alertId } = parse(z.object({ alertId: docId }), req.data);
  const ref = db.doc(`${paths.alerts(caller.cid)}/${alertId}`);
  const a = await ref.get();
  if (!a.exists) throw new HttpsError("not-found", "Alert not found.");
  const forPost = a.get("userId") === null && caller.role === "supervisor" && caller.posts.includes(a.get("postId"));
  const mine = a.get("userId") === caller.uid || (a.get("userId") === null && isManager(caller)) || forPost;
  if (!mine) throw new HttpsError("permission-denied", "Not your alert.");
  await ref.update({ readAt: FieldValue.serverTimestamp(), readBy: caller.uid });
  return { ok: true };
});

// ---------------------------------------------------------------- hiring

/** Job openings at a post (carried over from today's app). */
export const upsertOpening = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(z.object({
    id: docId.optional(),
    postId: docId,
    title: z.string().trim().min(2).max(80),
    hoursPerWeek: z.number().min(0).max(80).optional(),
    note: z.string().max(1000).optional(),
    status: z.enum(["open", "filled", "closed"]).default("open"),
    filledBy: docId.nullable().optional(),
  }), req.data);
  requirePostAccess(caller, input.postId);
  const ref = input.id ? db.doc(`companies/${caller.cid}/openings/${input.id}`) : db.collection(`companies/${caller.cid}/openings`).doc();
  const { id: _i, ...fields } = input; void _i;
  await ref.set({ ...fields, updatedBy: caller.uid, updatedAt: FieldValue.serverTimestamp(), ...(input.id ? {} : { createdAt: FieldValue.serverTimestamp() }) }, { merge: true });
  await audit(caller.cid, { actorId: caller.uid, action: "opening.save", entity: "opening", entityId: ref.id, after: fields });
  return { id: ref.id };
});

/** New-hire onboarding checklist (carried over from today's app). */
export const upsertOnboarding = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(z.object({
    id: docId.optional(),
    userId: docId.nullable().optional(),
    name: z.string().trim().min(2).max(80),
    postId: docId.nullable().optional(),
    position: z.string().max(60).optional(),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    checklist: z.record(z.string().max(60), z.boolean()).default({}),
    status: z.enum(["in_progress", "done", "cancelled"]).default("in_progress"),
    note: z.string().max(2000).optional(),
  }), req.data);
  const ref = input.id ? db.doc(`companies/${caller.cid}/onboarding/${input.id}`) : db.collection(`companies/${caller.cid}/onboarding`).doc();
  const { id: _i, ...fields } = input; void _i;
  await ref.set({ ...fields, updatedBy: caller.uid, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(caller.cid, { actorId: caller.uid, action: "onboarding.save", entity: "onboarding", entityId: ref.id });
  return { id: ref.id };
});

// ---------------------------------------------------------------- co-workers

/**
 * Names of the active people at one of your posts — so an officer can pick
 * who to offer a shift swap to. Officers can't read other people's records
 * directly; this returns only id and name.
 */
export const listCoworkers = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const { postId } = parse(z.object({ postId: docId }), req.data);
  if (!isManager(caller) && !caller.posts.includes(postId)) throw new HttpsError("permission-denied", "That post isn't one of yours.");
  const snap = await db.collection(paths.users(caller.cid))
    .where("postIds", "array-contains", postId)
    .where("status", "==", "active")
    .get();
  return {
    people: snap.docs
      .filter((d) => d.id !== caller.uid)
      .map((d) => ({ id: d.id, name: d.get("name") as string }))
      .sort((x, y) => x.name.localeCompare(y.name)),
  };
});
