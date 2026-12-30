import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions/v2";
import { FieldValue } from "firebase-admin/firestore";
import { z } from "zod";
import { callableOpts, db, paths } from "../lib/firebase";
import { parse, companyId, pin } from "../lib/validate";
import { PIN_PEPPER, pinKey, shortHash } from "../lib/pin";
import { assertNotLimited, recordFailure, clearFailures } from "../lib/rateLimit";
import { audit } from "../lib/audit";
import { issueSessionToken } from "./session";

const Input = z.object({
  companyId,
  pin,
  /** Random id the app makes once per install and keeps. Optional. */
  deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
});

/** 10 wrong PINs per 15 minutes from one network or one phone. */
const PER_SOURCE = { max: 10, windowSec: 15 * 60 };
/** Company-wide: never blocks (that would lock out every officer), only alerts managers. */
const COMPANY_ALERT_AT = 100;
const COMPANY_WINDOW = { max: Number.MAX_SAFE_INTEGER, windowSec: 60 * 60 };

/**
 * PIN sign-in. Works the same way for every company: the officer types the
 * same PIN they use today; the server finds who it belongs to and returns a
 * sign-in token for Firebase Auth (signInWithCustomToken on the app).
 */
export const pinLogin = onCall({ ...callableOpts, secrets: [PIN_PEPPER] }, async (req) => {
  const input = parse(Input, req.data);
  const pepper = PIN_PEPPER.value();

  const ip = req.rawRequest.ip ?? "unknown";
  const ipKey = `login_ip_${shortHash(ip, pepper)}`;
  const deviceKey = input.deviceId ? `login_dev_${input.deviceId}` : null;

  await assertNotLimited(ipKey, PER_SOURCE);
  if (deviceKey) await assertNotLimited(deviceKey, PER_SOURCE);

  const companySnap = await db.doc(paths.company(input.companyId)).get();
  const companyOk = companySnap.exists && companySnap.get("status") !== "disabled";

  const key = pinKey(input.companyId, input.pin, pepper);
  const idx = companyOk ? await db.doc(paths.pinIndex(key)).get() : null;

  if (!idx?.exists || idx.get("cid") !== input.companyId) {
    await recordFailure(ipKey, PER_SOURCE);
    if (deviceKey) await recordFailure(deviceKey, PER_SOURCE);
    if (companyOk) await countCompanyFailure(input.companyId);
    // Same message whether the company or the PIN was wrong.
    throw new HttpsError("unauthenticated", "PIN not recognized.");
  }

  const uid = idx.get("uid") as string;
  const session = await issueSessionToken(input.companyId, uid);

  await clearFailures(ipKey);
  if (deviceKey) await clearFailures(deviceKey);

  await Promise.all([
    db.doc(paths.user(input.companyId, uid)).update({ lastLoginAt: FieldValue.serverTimestamp() }),
    audit(input.companyId, {
      actorId: uid,
      action: "auth.login",
      entity: "user",
      entityId: uid,
      meta: { deviceId: input.deviceId ?? null },
    }),
  ]);

  return session;
});

/** Counts wrong PINs company-wide and alerts managers once if it looks like someone is guessing. */
async function countCompanyFailure(cid: string) {
  try {
    const count = await recordFailure(`login_co_${cid}`, COMPANY_WINDOW);
    if (count === COMPANY_ALERT_AT) {
      await db.collection(paths.alerts(cid)).add({
        userId: null, // managers' alert
        type: "security.pinGuessing",
        title: "Many wrong PINs",
        body: `${COMPANY_ALERT_AT} wrong PIN attempts in the last hour. Someone may be guessing PINs.`,
        createdAt: FieldValue.serverTimestamp(),
        readAt: null,
      });
    }
  } catch (err) {
    logger.warn("company failure counter", err);
  }
}
