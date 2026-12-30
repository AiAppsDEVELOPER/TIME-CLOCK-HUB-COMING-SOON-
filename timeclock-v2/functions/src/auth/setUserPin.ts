import { onCall, HttpsError } from "firebase-functions/v2/https";
import { FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths } from "../lib/firebase";
import { parse, docId, pin } from "../lib/validate";
import { requireCaller, requireRole, isManager } from "../lib/guards";
import { PIN_PEPPER, pinKey } from "../lib/pin";
import { audit } from "../lib/audit";
import type { UserDoc } from "./session";

const Input = z.object({
  userId: docId,
  pin,
});

/**
 * Sets or resets someone's PIN. PINs must be unique inside a company,
 * because officers sign in with the PIN alone.
 *  - Owners and admins: anyone in their company.
 *  - Supervisors: officers who share at least one of their posts.
 * The PIN itself is never stored or logged.
 */
export const setUserPin = onCall({ ...callableOpts, secrets: [PIN_PEPPER] }, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin", "supervisor"]);
  const input = parse(Input, req.data);
  const cid = caller.cid;

  const userRef = db.doc(paths.user(cid, input.userId));
  const newKey = pinKey(cid, input.pin, PIN_PEPPER.value());
  const newIndexRef = db.doc(paths.pinIndex(newKey));
  const refRef = db.doc(paths.pinRef(input.userId));

  await db.runTransaction(async (tx) => {
    const [userSnap, newIndexSnap, refSnap] = await Promise.all([
      tx.get(userRef),
      tx.get(newIndexRef),
      tx.get(refRef),
    ]);

    if (!userSnap.exists) {
      throw new HttpsError("not-found", "That person wasn't found.");
    }
    const target = userSnap.data() as UserDoc;

    if (!isManager(caller)) {
      const shared = (target.postIds ?? []).some((p) => caller.posts.includes(p));
      if (target.role !== "officer" || !shared) {
        throw new HttpsError("permission-denied", "You can only set PINs for officers at your posts.");
      }
    }
    if (target.role === "owner" && caller.role !== "owner") {
      throw new HttpsError("permission-denied", "Only an owner can change an owner's PIN.");
    }

    if (newIndexSnap.exists && newIndexSnap.get("uid") !== input.userId) {
      throw new HttpsError("already-exists", "Someone at this company already uses that PIN. Please pick another.");
    }

    const oldKey = refSnap.exists ? (refSnap.get("key") as string) : null;
    if (oldKey && oldKey !== newKey) {
      tx.delete(db.doc(paths.pinIndex(oldKey)));
    }
    tx.set(newIndexRef, { cid, uid: input.userId });
    tx.set(refRef, { cid, key: newKey });
    tx.update(userRef, { pinSetAt: FieldValue.serverTimestamp(), pinSetBy: caller.uid });

    audit(
      cid,
      {
        actorId: caller.uid,
        action: "pin.set",
        entity: "user",
        entityId: input.userId,
      },
      tx
    );
  });

  return { ok: true };
});
