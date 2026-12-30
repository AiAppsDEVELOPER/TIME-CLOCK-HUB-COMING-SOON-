import { onCall, HttpsError } from "firebase-functions/v2/https";
import { FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths } from "../lib/firebase";
import { parse, docId } from "../lib/validate";
import { requireCaller, requireRole } from "../lib/guards";
import { audit } from "../lib/audit";

/** Client accounts (e.g. a community). Each has one or more posts. */
export const upsertAccount = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(z.object({
    id: docId.optional(),
    name: z.string().trim().min(2).max(100),
    address: z.string().trim().max(200).optional(),
    contactName: z.string().trim().max(80).optional(),
    contactPhone: z.string().trim().max(30).optional(),
    active: z.boolean().default(true),
  }), req.data);
  const ref = input.id ? db.doc(`companies/${caller.cid}/accounts/${input.id}`) : db.collection(`companies/${caller.cid}/accounts`).doc();
  const { id: _i, ...fields } = input; void _i;
  await ref.set({ ...fields, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(caller.cid, { actorId: caller.uid, action: "account.save", entity: "account", entityId: ref.id, after: fields });
  return { id: ref.id };
});

/** A post: the place officers clock in, with its geofence. */
export const upsertPost = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(z.object({
    id: docId.optional(),
    accountId: docId.nullable().optional(),
    name: z.string().trim().min(2).max(100),
    address: z.string().trim().max(200).optional(),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    radiusM: z.number().min(15).max(3000),
    photoRequired: z.boolean().default(true),
    breaksOn: z.boolean().default(false),
    unpaidBreaks: z.boolean().default(false),
    lateAlerts: z.boolean().default(true),
    noShowAlerts: z.boolean().default(true),
    active: z.boolean().default(true),
  }), req.data);
  const ref = input.id ? db.doc(`companies/${caller.cid}/posts/${input.id}`) : db.collection(`companies/${caller.cid}/posts`).doc();
  const { id: _i, ...fields } = input; void _i;
  await ref.set({ ...fields, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await audit(caller.cid, { actorId: caller.uid, action: "post.save", entity: "post", entityId: ref.id, after: fields });
  return { id: ref.id };
});

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const upsertHoliday = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(z.object({ date: DateStr, name: z.string().trim().min(2).max(80) }), req.data);
  await db.doc(`companies/${caller.cid}/holidays/${input.date}`).set({ ...input, updatedAt: FieldValue.serverTimestamp() });
  await audit(caller.cid, { actorId: caller.uid, action: "holiday.save", entity: "holiday", entityId: input.date, after: input });
  return { ok: true };
});

export const deleteHoliday = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const { date } = parse(z.object({ date: DateStr }), req.data);
  await db.doc(`companies/${caller.cid}/holidays/${date}`).delete();
  await audit(caller.cid, { actorId: caller.uid, action: "holiday.delete", entity: "holiday", entityId: date });
  return { ok: true };
});

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Company settings. Pay rules stay the same shape for every company. */
export const updateCompanySettings = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  requireRole(caller, ["owner", "admin"]);
  const input = parse(z.object({
    name: z.string().trim().min(2).max(100).optional(),
    timezone: z.string().refine(validTimeZone, "unknown time zone").optional(),
    otThresholdHours: z.number().min(1).max(80).optional(),
    autoCloseHours: z.number().min(4).max(36).optional(),
    photoRetentionDays: z.number().int().min(7).max(3650).optional(),
    noShowGraceMin: z.number().int().min(5).max(240).optional(),
    defaultRadiusM: z.number().min(15).max(3000).optional(),
    holidays: z.object({ on: z.boolean(), countBy: z.enum(["hours", "start"]), rate: z.number().min(1).max(3) }).optional(),
    logoUrl: z.string().url().max(1000)
      .refine((u) => u.startsWith("https://firebasestorage.googleapis.com/"), "upload the logo in Settings")
      .nullable().optional(),
  }).strict(), req.data);
  if (Object.keys(input).length === 0) throw new HttpsError("invalid-argument", "Nothing to change.");
  const ref = db.doc(paths.company(caller.cid));
  const before = (await ref.get()).data() ?? {};
  await ref.set({ ...input, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  // Keep the public login-screen branding (name + logo only) in step with the settings.
  if (input.name !== undefined || input.logoUrl !== undefined) {
    const after = { ...before, ...input };
    await db.doc(`branding/${caller.cid}`).set({
      name: after.name ?? caller.cid,
      logoUrl: after.logoUrl ?? null,
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  await audit(caller.cid, { actorId: caller.uid, action: "settings.save", entity: "company", entityId: caller.cid, before, after: input });
  return { ok: true };
});
