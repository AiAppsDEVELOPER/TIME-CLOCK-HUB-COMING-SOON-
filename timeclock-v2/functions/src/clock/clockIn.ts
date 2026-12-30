import { onCall, HttpsError } from "firebase-functions/v2/https";
import { Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths } from "../lib/firebase";
import { parse, docId } from "../lib/validate";
import { requireCaller, isManager } from "../lib/guards";
import { checkFence, mToFt } from "../lib/geo";
import { getCompany } from "../lib/company";
import { periodFor, ensurePeriod } from "../lib/payPeriod";
import { audit } from "../lib/audit";
import { notify } from "../lib/notify";
import {
  entriesCol, Fix, PhotoFile, OfflineAt, loadPost, punchTime, takePhoto, TimeEntry,
} from "./shared";

const Input = Fix.extend({
  postId: docId,
  photoFile: PhotoFile.optional(),
  deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  offlineAt: OfflineAt.optional(),
});

/** Minutes after a scheduled start before a clock-in counts as late. */
const LATE_AFTER_MIN = 7;

export const clockIn = onCall({ ...callableOpts, timeoutSeconds: 30 }, async (req) => {
  const caller = requireCaller(req);
  const input = parse(Input, req.data);
  const cid = caller.cid;

  if (!isManager(caller) && !caller.posts.includes(input.postId)) {
    throw new HttpsError("permission-denied", "You're not assigned to that post. Ask your supervisor to add you.");
  }

  const [co, post, userSnap] = await Promise.all([
    getCompany(cid),
    loadPost(cid, input.postId),
    db.doc(paths.user(cid, caller.uid)).get(),
  ]);
  const userName = (userSnap.get("name") as string) ?? "";

  // 1) Geofence — blocks clock-ins from home.
  const fence = checkFence(
    { lat: post.lat, lng: post.lng, radiusM: post.radiusM || co.defaultRadiusM },
    input
  );
  if (!fence.inside) {
    const ft = Math.round(mToFt(fence.distanceM));
    throw new HttpsError(
      "failed-precondition",
      `You're about ${ft.toLocaleString("en-US")} ft from ${post.name}. Move closer to the post and try again.`
    );
  }

  // 2) Photo, when the post requires one.
  if (post.photoRequired && !input.photoFile) {
    throw new HttpsError("invalid-argument", "A photo is required to clock in at this post.");
  }

  const now = Date.now();
  const when = punchTime(input.offlineAt, now);
  const flags = [...fence.flags];
  if (when.offline) flags.push("offline");

  // 3) Link to today's scheduled shift, if there is one.
  const near = await db
    .collection(`companies/${cid}/shifts`)
    .where("userId", "==", caller.uid)
    .where("startsAt", ">=", Timestamp.fromMillis(when.ms - 4 * 3600e3))
    .where("startsAt", "<=", Timestamp.fromMillis(when.ms + 4 * 3600e3))
    .orderBy("startsAt")
    .limit(5)
    .get();
  const shift = near.docs.find((d) => d.get("postId") === input.postId && d.get("status") !== "cancelled");
  if (shift) {
    const lateMs = when.ms - (shift.get("startsAt") as Timestamp).toMillis();
    if (lateMs > LATE_AFTER_MIN * 60e3) flags.push("late");
  } else {
    flags.push("unscheduled");
  }

  const period = periodFor(when.ms, co);
  await ensurePeriod(cid, period);

  const entryRef = entriesCol(cid).doc();
  const photoPath = input.photoFile
    ? await takePhoto(cid, caller.uid, input.photoFile, entryRef.id, "in")
    : null;

  const userRef = db.doc(paths.user(cid, caller.uid));

  // 4) One open shift per person, enforced inside a transaction.
  await db.runTransaction(async (tx) => {
    const u = await tx.get(userRef);
    const openId = u.get("openEntryId") as string | null | undefined;
    if (openId) {
      const open = await tx.get(entriesCol(cid).doc(openId));
      if (open.exists && open.get("status") === "open") {
        throw new HttpsError(
          "already-exists",
          `You're still clocked in at ${open.get("postName")}. Clock out there first.`
        );
      }
    }

    const ts = Timestamp.fromMillis(when.ms);
    const entry: TimeEntry = {
      userId: caller.uid,
      userName,
      postId: input.postId,
      postName: post.name,
      shiftId: shift?.id ?? null,
      clockInAt: ts,
      clockOutAt: null,
      in: {
        lat: input.lat,
        lng: input.lng,
        accuracyM: Math.round(input.accuracyM),
        distanceM: fence.distanceM,
        photoPath,
        deviceId: input.deviceId ?? null,
        method: when.offline ? "offline" : "gps",
      },
      out: null,
      breaks: [],
      onBreak: false,
      status: "open",
      flags,
      payPeriodId: period.id,
      version: 1,
      createdAt: Timestamp.fromMillis(now),
      updatedAt: Timestamp.fromMillis(now),
    };
    tx.create(entryRef, entry);
    tx.update(userRef, { openEntryId: entryRef.id });
    audit(cid, {
      actorId: caller.uid,
      action: "clock.in",
      entity: "timeEntry",
      entityId: entryRef.id,
      after: { postId: input.postId, at: ts.toDate().toISOString(), flags },
    }, tx);
  });

  if (flags.includes("offline") || flags.includes("weakGps")) {
    await notify(cid, {
      userId: null,
      postId: input.postId,
      type: "clock.review",
      title: "Clock-in to review",
      body: `${userName} clocked in at ${post.name}${flags.includes("offline") ? " while offline" : ""}${flags.includes("weakGps") ? " with a weak GPS signal" : ""}.`,
      data: { entryId: entryRef.id },
    });
  }

  return { entryId: entryRef.id, clockInAt: when.ms, flags, postName: post.name };
});
