import { onCall, HttpsError } from "firebase-functions/v2/https";
import { FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths } from "../lib/firebase";
import { parse, docId } from "../lib/validate";
import { requireCaller, requireRole, isManager } from "../lib/guards";
import { audit } from "../lib/audit";
import { notify } from "../lib/notify";

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const timeOffCol = (cid: string) => db.collection(`companies/${cid}/timeOff`);
const ptoRef = (cid: string, uid: string) => db.doc(`companies/${cid}/ptoBalances/${uid}`);

/**
 * Time off goes to the site supervisor. If the officer's posts have no
 * supervisor, it goes to the admins (approverId = null).
 */
async function findApprover(cid: string, uid: string, postIds: string[]): Promise<string | null> {
  for (const postId of postIds) {
    const sup = await db
      .collection(paths.users(cid))
      .where("role", "==", "supervisor")
      .where("status", "==", "active")
      .where("postIds", "array-contains", postId)
      .limit(3)
      .get();
    const pick = sup.docs.find((d) => d.id !== uid);
    if (pick) return pick.id;
  }
  return null;
}

export const requestTimeOff = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const input = parse(
    z.object({
      startDate: DateStr,
      endDate: DateStr,
      type: z.enum(["pto", "unpaid", "sick", "other"]),
      ptoHours: z.number().min(0).max(400).default(0),
      note: z.string().max(500).default(""),
    }),
    req.data
  );
  if (input.endDate < input.startDate) throw new HttpsError("invalid-argument", "The end date is before the start date.");
  if (input.type === "pto" && input.ptoHours <= 0) throw new HttpsError("invalid-argument", "Enter how many PTO hours to use.");

  const me = await db.doc(paths.user(caller.cid, caller.uid)).get();
  const postIds = (me.get("postIds") ?? []) as string[];
  const approverId = await findApprover(caller.cid, caller.uid, postIds);

  const ref = timeOffCol(caller.cid).doc();
  await ref.set({
    userId: caller.uid,
    userName: me.get("name"),
    postId: postIds[0] ?? null,
    ...input,
    status: "pending",
    approverId,
    createdAt: FieldValue.serverTimestamp(),
  });
  await notify(caller.cid, {
    userId: approverId, // null → admins
    type: "timeoff.requested",
    title: "Time off request",
    body: `${me.get("name")}: ${input.startDate}${input.endDate !== input.startDate ? ` to ${input.endDate}` : ""} (${input.type})`,
    data: { timeOffId: ref.id },
  });
  return { id: ref.id, sentTo: approverId ? "supervisor" : "admins" };
});

export const decideTimeOff = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(z.object({ id: docId, approve: z.boolean(), note: z.string().max(500).optional() }), req.data);
  const ref = timeOffCol(caller.cid).doc(input.id);

  const r = await db.runTransaction(async (tx) => {
    const t = await tx.get(ref);
    if (!t.exists || t.get("status") !== "pending") throw new HttpsError("failed-precondition", "That request was already handled.");
    if (!isManager(caller) && t.get("approverId") !== caller.uid) throw new HttpsError("permission-denied", "This request isn't yours to approve.");
    if (t.get("userId") === caller.uid) throw new HttpsError("permission-denied", "Someone else has to approve your own time off.");

    const uid = t.get("userId") as string;
    const hours = (t.get("ptoHours") as number) ?? 0;
    if (input.approve && t.get("type") === "pto" && hours > 0) {
      const bal = await tx.get(ptoRef(caller.cid, uid));
      const have = (bal.get("hours") as number) ?? 0;
      if (have < hours) throw new HttpsError("failed-precondition", `Only ${have} PTO hours available.`);
      tx.set(ptoRef(caller.cid, uid), { hours: have - hours, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    tx.update(ref, { status: input.approve ? "approved" : "denied", reviewedBy: caller.uid, reviewedAt: FieldValue.serverTimestamp(), note: input.note ?? null });
    audit(caller.cid, { actorId: caller.uid, action: input.approve ? "timeoff.approve" : "timeoff.deny", entity: "timeOff", entityId: input.id }, tx);
    return { uid, label: `${t.get("startDate")}${t.get("endDate") !== t.get("startDate") ? ` to ${t.get("endDate")}` : ""}` };
  });

  await notify(caller.cid, {
    userId: r.uid,
    type: "timeoff.decided",
    title: input.approve ? "Time off approved" : "Time off not approved",
    body: `${r.label}${input.note ? ` — ${input.note}` : ""}`,
  });
  return { ok: true };
});

/** Managers set or adjust someone's PTO balance. */
export const setPtoBalance = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(z.object({ userId: docId, hours: z.number().min(0).max(2000), reason: z.string().trim().min(3).max(300) }), req.data);
  const ref = ptoRef(caller.cid, input.userId);
  const before = (await ref.get()).get("hours") ?? 0;
  await ref.set({ hours: input.hours, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(caller.cid, { actorId: caller.uid, action: "pto.set", entity: "user", entityId: input.userId, before: { hours: before }, after: { hours: input.hours }, reason: input.reason });
  return { ok: true };
});
