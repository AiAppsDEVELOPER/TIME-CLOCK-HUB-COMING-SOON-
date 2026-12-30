import { onCall, HttpsError } from "firebase-functions/v2/https";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths, auth } from "../lib/firebase";
import { parse, docId } from "../lib/validate";
import { requireCaller, requireRole, requirePostAccess, ROLES } from "../lib/guards";
import { audit } from "../lib/audit";
import { notify } from "../lib/notify";
import { loadPost } from "../clock/shared";

const UserInput = z.object({
  id: docId.optional(),
  name: z.string().trim().min(2).max(80),
  role: z.enum(ROLES),
  employeeNo: z.string().trim().max(30).optional(),
  position: z.string().trim().max(60).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().email().max(120).optional().or(z.literal("")),
  canInspect: z.boolean().optional(),
  hireDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** Adds or edits a person. PINs are set separately with setUserPin. */
export const upsertUser = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(UserInput, req.data);
  if (input.role === "owner" && caller.role !== "owner") throw new HttpsError("permission-denied", "Only an owner can add an owner.");

  // User ids double as sign-in ids, so they carry the company code to stay unique across companies.
  const id = input.id ?? `${caller.cid}_${db.collection("_").doc().id}`;
  const ref = db.doc(paths.user(caller.cid, id));
  const before = await ref.get();
  if (input.id && !before.exists) throw new HttpsError("not-found", "Person not found.");
  if (before.exists && before.get("role") === "owner" && caller.role !== "owner") throw new HttpsError("permission-denied", "Only an owner can edit an owner.");

  const { id: _ignore, ...fields } = input;
  void _ignore;
  await ref.set({
    ...fields,
    ...(before.exists ? {} : { status: "active", postIds: [], openEntryId: null, createdAt: FieldValue.serverTimestamp() }),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  await audit(caller.cid, { actorId: caller.uid, action: before.exists ? "user.edit" : "user.add", entity: "user", entityId: id, before: before.data() ?? null, after: fields });
  if (before.exists && before.get("role") !== input.role) {
    await notify(caller.cid, { userId: id, type: "session.refresh", title: "Your access changed", body: "Open the app to load your new access." });
  }
  return { id };
});

/** Turns a person off (or back on). Turning off signs them out everywhere. */
export const setUserStatus = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(z.object({ userId: docId, status: z.enum(["active", "disabled"]), reason: z.string().trim().min(3).max(300) }), req.data);
  if (input.userId === caller.uid) throw new HttpsError("failed-precondition", "You can't turn off your own account.");
  const ref = db.doc(paths.user(caller.cid, input.userId));
  const u = await ref.get();
  if (!u.exists) throw new HttpsError("not-found", "Person not found.");
  if (u.get("role") === "owner" && caller.role !== "owner") throw new HttpsError("permission-denied", "Only an owner can turn off an owner.");
  await ref.update({ status: input.status, updatedAt: FieldValue.serverTimestamp() });
  if (input.status === "disabled") await auth.revokeRefreshTokens(input.userId).catch(() => undefined);
  await audit(caller.cid, { actorId: caller.uid, action: `user.${input.status}`, entity: "user", entityId: input.userId, reason: input.reason });
  return { ok: true };
});

/** Assigns someone to a post. Supervisors can do this for their own posts. */
export const assignOfficer = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(z.object({ userId: docId, postId: docId }), req.data);
  requirePostAccess(caller, input.postId);
  const post = await loadPost(caller.cid, input.postId);
  const uref = db.doc(paths.user(caller.cid, input.userId));
  const u = await uref.get();
  if (!u.exists || u.get("status") !== "active") throw new HttpsError("not-found", "Person not found or turned off.");

  const batch = db.batch();
  batch.update(uref, { postIds: FieldValue.arrayUnion(input.postId), updatedAt: FieldValue.serverTimestamp() });
  batch.set(db.doc(`companies/${caller.cid}/assignments/${input.postId}__${input.userId}`), {
    postId: input.postId, userId: input.userId, userName: u.get("name"), postName: post.name,
    active: true, startedAt: FieldValue.serverTimestamp(), startedBy: caller.uid, endedAt: null, removedReason: null,
  }, { merge: true });
  await batch.commit();
  await audit(caller.cid, { actorId: caller.uid, action: "assignment.add", entity: "user", entityId: input.userId, meta: { postId: input.postId } });
  await notify(caller.cid, { userId: input.userId, type: "session.refresh", title: "New post", body: `You were added to ${post.name}.` });
  return { ok: true };
});

/**
 * Removes someone from a post. A reason is required. Their future shifts at
 * that post become open shifts so the post doesn't go uncovered.
 */
export const removeOfficer = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(z.object({ userId: docId, postId: docId, reason: z.string().trim().min(5, "please give a reason").max(300) }), req.data);
  requirePostAccess(caller, input.postId);
  const uref = db.doc(paths.user(caller.cid, input.userId));

  const future = await db.collection(`companies/${caller.cid}/shifts`)
    .where("userId", "==", input.userId)
    .where("startsAt", ">", Timestamp.now())
    .get();
  const batch = db.batch();
  let opened = 0;
  for (const s of future.docs) {
    if (s.get("postId") !== input.postId || s.get("status") === "cancelled") continue;
    batch.update(s.ref, { userId: null, userName: null, status: "open", updatedBy: caller.uid, updatedAt: FieldValue.serverTimestamp() });
    opened++;
  }
  batch.update(uref, { postIds: FieldValue.arrayRemove(input.postId), updatedAt: FieldValue.serverTimestamp() });
  batch.set(db.doc(`companies/${caller.cid}/assignments/${input.postId}__${input.userId}`), {
    active: false, endedAt: FieldValue.serverTimestamp(), endedBy: caller.uid, removedReason: input.reason,
  }, { merge: true });
  await batch.commit();

  await audit(caller.cid, { actorId: caller.uid, action: "assignment.remove", entity: "user", entityId: input.userId, reason: input.reason, meta: { postId: input.postId, shiftsOpened: opened } });
  await notify(caller.cid, { userId: input.userId, type: "session.refresh", title: "Post removed", body: "You were removed from a post. Open the app to update." });
  if (opened) {
    await notify(caller.cid, { userId: null, postId: input.postId, type: "shifts.opened", title: "Shifts need coverage", body: `${opened} shift(s) became open after a removal.` });
  }
  return { shiftsOpened: opened };
});
