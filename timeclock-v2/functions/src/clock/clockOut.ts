import { onCall, HttpsError } from "firebase-functions/v2/https";
import { Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths } from "../lib/firebase";
import { parse, docId } from "../lib/validate";
import { requireCaller } from "../lib/guards";
import { checkFence } from "../lib/geo";
import { getCompany } from "../lib/company";
import { audit } from "../lib/audit";
import {
  entriesCol, Fix, PhotoFile, OfflineAt, loadPost, punchTime, takePhoto, TimeEntry, workedMs,
} from "./shared";

const Input = z.object({
  entryId: docId,
  fix: Fix.optional(), // GPS can fail at clock-out; we flag instead of blocking
  photoFile: PhotoFile.optional(),
  deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  offlineAt: OfflineAt.optional(),
});

export const clockOut = onCall({ ...callableOpts, timeoutSeconds: 30 }, async (req) => {
  const caller = requireCaller(req);
  const input = parse(Input, req.data);
  const cid = caller.cid;
  const ref = entriesCol(cid).doc(input.entryId);

  const first = await ref.get();
  if (!first.exists || first.get("userId") !== caller.uid) {
    throw new HttpsError("not-found", "That shift wasn't found.");
  }
  if (first.get("status") !== "open") {
    throw new HttpsError("failed-precondition", "This shift is already closed.");
  }
  const postId = first.get("postId") as string;
  const [co, post] = await Promise.all([getCompany(cid), loadPost(cid, postId)]);

  if (post.photoRequired && !input.photoFile) {
    throw new HttpsError("invalid-argument", "A photo is required to clock out at this post.");
  }

  const now = Date.now();
  const when = punchTime(input.offlineAt, now);
  const flags: string[] = [];
  let distanceM: number | null = null;
  if (input.fix) {
    const fence = checkFence(
      { lat: post.lat, lng: post.lng, radiusM: post.radiusM || co.defaultRadiusM },
      input.fix
    );
    distanceM = fence.distanceM;
    if (!fence.inside) flags.push("outOutsideFence");
    if (fence.flags.includes("weakGps")) flags.push("weakGpsOut");
  } else {
    flags.push("noGpsOut");
  }
  if (when.offline) flags.push("offlineOut");

  const photoPath = input.photoFile
    ? await takePhoto(cid, caller.uid, input.photoFile, input.entryId, "out")
    : null;

  const result = await db.runTransaction(async (tx) => {
    const userRef = db.doc(paths.user(cid, caller.uid));
    // All reads come before any write in a Firestore transaction.
    const [snap, u] = await Promise.all([tx.get(ref), tx.get(userRef)]);
    const e = snap.data() as TimeEntry;
    // Re-checked inside the transaction: an auto clock-out or an admin may
    // have closed it a moment ago. Closed shifts are never changed here.
    if (e.status !== "open") {
      throw new HttpsError("failed-precondition", "This shift was already closed.");
    }
    const inMs = e.clockInAt.toMillis();
    const outMs = Math.max(when.ms, inMs);
    const out = Timestamp.fromMillis(outMs);

    const breaks = e.breaks.map((b) => (b.end ? b : { ...b, end: out }));
    const allFlags = Array.from(new Set([...e.flags, ...flags]));
    if (outMs - inMs > co.autoCloseHours * 3600e3) allFlags.push("long");

    tx.update(ref, {
      clockOutAt: out,
      out: {
        lat: input.fix?.lat ?? null,
        lng: input.fix?.lng ?? null,
        accuracyM: input.fix ? Math.round(input.fix.accuracyM) : null,
        distanceM,
        photoPath,
        deviceId: input.deviceId ?? null,
        method: when.offline ? "offline" : "gps",
      },
      breaks,
      onBreak: false,
      status: "closed",
      flags: allFlags,
      closedBy: caller.uid,
      version: e.version + 1,
      updatedAt: Timestamp.fromMillis(now),
    });

    if (u.get("openEntryId") === input.entryId) tx.update(userRef, { openEntryId: null });

    audit(cid, {
      actorId: caller.uid,
      action: "clock.out",
      entity: "timeEntry",
      entityId: input.entryId,
      after: { at: out.toDate().toISOString(), flags },
    }, tx);

    return { hours: Math.round((workedMs(inMs, outMs, breaks) / 3600e3) * 100) / 100 };
  });

  return { ...result, clockOutAt: when.ms, flags };
});
