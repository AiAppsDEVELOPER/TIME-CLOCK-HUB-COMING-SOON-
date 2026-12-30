import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions/v2";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { v1 } from "@google-cloud/firestore";
import { db, paths, bucket, REGION } from "../lib/firebase";
import { getCompany, CompanySettings } from "../lib/company";
import { periodFor, ensurePeriod } from "../lib/payPeriod";
import { audit } from "../lib/audit";
import { notify } from "../lib/notify";
import { entriesCol, TimeEntry } from "../clock/shared";

const TZ = "America/New_York";

async function eachCompany(fn: (cid: string, co: CompanySettings) => Promise<void>) {
  const snap = await db.collection("companies").get();
  for (const d of snap.docs) {
    if (d.get("status") === "disabled") continue;
    try {
      await fn(d.id, await getCompany(d.id));
    } catch (err) {
      logger.error(`job failed for ${d.id}`, err);
    }
  }
}

/**
 * Closes shifts left open too long (officer forgot to clock out).
 * It only ever touches shifts that are still OPEN — the status is checked
 * again inside the transaction — so it can never change a shift that was
 * already closed or fixed by a supervisor.
 */
export const autoClockOut = onSchedule({ schedule: "every 15 minutes", region: REGION, timeZone: TZ }, async () => {
  await eachCompany(async (cid, co) => {
    const cutoff = Date.now() - co.autoCloseHours * 3600e3;
    const stale = await entriesCol(cid)
      .where("status", "==", "open")
      .where("clockInAt", "<", Timestamp.fromMillis(cutoff))
      .limit(200)
      .get();

    for (const doc of stale.docs) {
      const e0 = doc.data() as TimeEntry;
      // Prefer the scheduled end time if the shift was on the schedule.
      let outMs = e0.clockInAt.toMillis() + co.autoCloseHours * 3600e3;
      if (e0.shiftId) {
        const s = await db.doc(`companies/${cid}/shifts/${e0.shiftId}`).get();
        const end = (s.get("endsAt") as Timestamp | undefined)?.toMillis();
        if (end && end > e0.clockInAt.toMillis() && end < outMs) outMs = end;
      }

      const closed = await db.runTransaction(async (tx) => {
        const userRef = db.doc(paths.user(cid, e0.userId));
        const [snap, u] = await Promise.all([tx.get(doc.ref), tx.get(userRef)]);
        const e = snap.data() as TimeEntry;
        if (e.status !== "open") return false; // closed meanwhile — leave it alone
        const out = Timestamp.fromMillis(outMs);
        tx.update(doc.ref, {
          clockOutAt: out,
          out: { lat: null, lng: null, accuracyM: null, distanceM: null, photoPath: null, deviceId: null, method: "auto" },
          breaks: e.breaks.map((b) => (b.end ? b : { ...b, end: out })),
          onBreak: false,
          status: "auto_closed",
          flags: FieldValue.arrayUnion("autoClosed", "needsReview"),
          closedBy: null,
          version: e.version + 1,
          updatedAt: Timestamp.now(),
        });
        if (u.get("openEntryId") === doc.id) tx.update(userRef, { openEntryId: null });
        audit(cid, { actorId: null, action: "clock.autoOut", entity: "timeEntry", entityId: doc.id, after: { clockOutAt: out.toDate().toISOString() } }, tx);
        return true;
      });

      if (closed) {
        await notify(cid, { userId: e0.userId, type: "clock.autoOut", title: "You were clocked out", body: `Your shift at ${e0.postName} was still open, so it was closed automatically. If the time is wrong, send a time fix.` });
        await notify(cid, { userId: null, postId: e0.postId, type: "clock.autoOut", title: "Shift closed automatically", body: `${e0.userName} at ${e0.postName} didn't clock out. Please check the hours.`, data: { entryId: doc.id } });
      }
    }
  });
});

/** Alerts supervisors and admins when a scheduled officer hasn't clocked in. */
export const lateNoShowCheck = onSchedule({ schedule: "every 15 minutes", region: REGION, timeZone: TZ }, async () => {
  await eachCompany(async (cid, co) => {
    const now = Date.now();
    const grace = co.noShowGraceMin * 60e3;
    const shifts = await db.collection(`companies/${cid}/shifts`)
      .where("status", "==", "scheduled")
      .where("startsAt", ">=", Timestamp.fromMillis(now - grace - 2 * 3600e3))
      .where("startsAt", "<=", Timestamp.fromMillis(now - grace))
      .get();

    for (const s of shifts.docs) {
      if (s.get("noShowAlertedAt")) continue;
      const post = await db.doc(`companies/${cid}/posts/${s.get("postId")}`).get();
      if (post.get("noShowAlerts") === false) continue;
      const linked = await entriesCol(cid).where("shiftId", "==", s.id).limit(1).get();
      if (!linked.empty) continue;
      // Clocked in at the post without being linked (e.g. came early)?
      const open = await entriesCol(cid)
        .where("userId", "==", s.get("userId"))
        .where("clockInAt", ">=", Timestamp.fromMillis((s.get("startsAt") as Timestamp).toMillis() - 4 * 3600e3))
        .limit(5)
        .get();
      if (open.docs.some((d) => d.get("postId") === s.get("postId") && d.get("status") !== "voided")) continue;

      await s.ref.update({ noShowAlertedAt: FieldValue.serverTimestamp() });
      await notify(cid, {
        userId: null,
        postId: s.get("postId"),
        type: "shift.noShow",
        title: "No-show",
        body: `${s.get("userName") ?? "Officer"} hasn't clocked in at ${s.get("postName")} (${s.get("start")}).`,
        data: { shiftId: s.id },
      });
    }
  });
});

/** Makes sure every company has a record for the current pay week. */
export const payPeriodRollover = onSchedule({ schedule: "10 0 * * *", region: REGION, timeZone: TZ }, async () => {
  await eachCompany(async (cid, co) => {
    await ensurePeriod(cid, periodFor(Date.now(), co));
  });
});

/** Deletes clock photos past the company's retention, and abandoned uploads. */
export const photoCleanup = onSchedule({ schedule: "15 3 * * *", region: REGION, timeZone: TZ, timeoutSeconds: 540 }, async () => {
  await eachCompany(async (cid, co) => {
    const b = bucket();
    const cutoff = Date.now() - co.photoRetentionDays * 86400e3;
    const [photos] = await b.getFiles({ prefix: `companies/${cid}/photos/` });
    let removed = 0;
    for (const f of photos) {
      const created = Date.parse(String(f.metadata.timeCreated));
      if (created && created < cutoff) {
        await f.delete().catch(() => undefined);
        removed++;
      }
    }
    const [pending] = await b.getFiles({ prefix: `companies/${cid}/pending/` });
    for (const f of pending) {
      const created = Date.parse(String(f.metadata.timeCreated));
      if (created && created < Date.now() - 86400e3) await f.delete().catch(() => undefined);
    }
    if (removed) logger.info(`${cid}: removed ${removed} old photos`);
  });
});

/**
 * Nightly copy of the whole database to Cloud Storage (bucket
 * gs://PROJECT_ID-backups — create it once, see README).
 */
export const nightlyBackup = onSchedule({ schedule: "30 2 * * *", region: REGION, timeZone: TZ }, async () => {
  const project = process.env.GCLOUD_PROJECT ?? process.env.GCP_PROJECT;
  if (!project) throw new Error("No project id");
  const client = new v1.FirestoreAdminClient();
  const [op] = await client.exportDocuments({
    name: client.databasePath(project, "(default)"),
    outputUriPrefix: `gs://${project}-backups/${new Date().toISOString().slice(0, 10)}`,
    collectionIds: [],
  });
  logger.info(`Backup started: ${op.name}`);
});
