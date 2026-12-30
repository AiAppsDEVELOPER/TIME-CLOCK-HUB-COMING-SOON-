import { onCall, HttpsError } from "firebase-functions/v2/https";
import { Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db } from "../lib/firebase";
import { parse, docId } from "../lib/validate";
import { requireCaller } from "../lib/guards";
import { entriesCol, loadPost, TimeEntry } from "./shared";

const Input = z.object({ entryId: docId });

/** Starts a break. Paid or unpaid follows the post's setting, as today. */
export const startBreak = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const { entryId } = parse(Input, req.data);
  const ref = entriesCol(caller.cid).doc(entryId);

  const first = await ref.get();
  if (!first.exists || first.get("userId") !== caller.uid) throw new HttpsError("not-found", "Shift not found.");
  const post = await loadPost(caller.cid, first.get("postId"));
  if (post.breaksOn === false) throw new HttpsError("failed-precondition", "Breaks are turned off at this post.");

  await db.runTransaction(async (tx) => {
    const e = (await tx.get(ref)).data() as TimeEntry;
    if (e.status !== "open") throw new HttpsError("failed-precondition", "This shift is closed.");
    if (e.onBreak) throw new HttpsError("failed-precondition", "You're already on a break.");
    const now = Timestamp.now();
    tx.update(ref, {
      breaks: [...e.breaks, { start: now, end: null, unpaid: !!post.unpaidBreaks }],
      onBreak: true,
      version: e.version + 1,
      updatedAt: now,
    });
  });
  return { ok: true };
});

export const endBreak = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  const { entryId } = parse(Input, req.data);
  const ref = entriesCol(caller.cid).doc(entryId);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("userId") !== caller.uid) throw new HttpsError("not-found", "Shift not found.");
    const e = snap.data() as TimeEntry;
    if (e.status !== "open" || !e.onBreak) throw new HttpsError("failed-precondition", "You're not on a break.");
    const now = Timestamp.now();
    const breaks = e.breaks.map((b, i) => (i === e.breaks.length - 1 && !b.end ? { ...b, end: now } : b));
    tx.update(ref, { breaks, onBreak: false, version: e.version + 1, updatedAt: now });
  });
  return { ok: true };
});
