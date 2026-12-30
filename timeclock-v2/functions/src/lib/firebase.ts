import { initializeApp, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

if (getApps().length === 0) initializeApp();

export const db = getFirestore();
db.settings({ ignoreUndefinedProperties: true });

export const auth = getAuth();
export const bucket = () => getStorage().bucket();

/** Region closest to South Florida. Keep every function here. */
export const REGION = "us-east1";

/**
 * Require App Check on every callable. Turn off only for local emulator
 * testing by setting APP_CHECK=off in functions/.env.local.
 */
export const ENFORCE_APP_CHECK = process.env.APP_CHECK !== "off";

/** Shared options for every callable function. */
export const callableOpts = {
  region: REGION,
  enforceAppCheck: ENFORCE_APP_CHECK,
  cors: true,
} as const;

/** Path helpers so collection names live in one place. */
export const paths = {
  company: (cid: string) => `companies/${cid}`,
  user: (cid: string, uid: string) => `companies/${cid}/users/${uid}`,
  users: (cid: string) => `companies/${cid}/users`,
  auditLog: (cid: string) => `companies/${cid}/auditLog`,
  alerts: (cid: string) => `companies/${cid}/alerts`,
  pinIndex: (key: string) => `pinIndex/${key}`,
  pinRef: (uid: string) => `pinRefs/${uid}`,
  rateLimit: (key: string) => `rateLimits/${key}`,
};
