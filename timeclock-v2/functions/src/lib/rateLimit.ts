import { HttpsError } from "firebase-functions/v2/https";
import { Timestamp } from "firebase-admin/firestore";
import { db, paths } from "./firebase";

interface Limit {
  /** Most failures allowed inside one window. */
  max: number;
  /** Window length in seconds. */
  windowSec: number;
}

interface Bucket {
  count: number;
  windowStart: Timestamp;
  expiresAt: Timestamp; // TTL field — see README: enable a TTL policy on rateLimits.expiresAt
}

/** Throws if this key has used up its failures for the current window. */
export async function assertNotLimited(key: string, limit: Limit): Promise<void> {
  const snap = await db.doc(paths.rateLimit(key)).get();
  if (!snap.exists) return;
  const b = snap.data() as Bucket;
  const ageSec = (Date.now() - b.windowStart.toMillis()) / 1000;
  if (ageSec < limit.windowSec && b.count >= limit.max) {
    const waitMin = Math.ceil((limit.windowSec - ageSec) / 60);
    throw new HttpsError(
      "resource-exhausted",
      `Too many tries. Please wait ${waitMin} minute${waitMin === 1 ? "" : "s"} and try again.`
    );
  }
}

/** Counts one failure against the key. Returns the new count. */
export async function recordFailure(key: string, limit: Limit): Promise<number> {
  const ref = db.doc(paths.rateLimit(key));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Timestamp.now();
    const expiresAt = Timestamp.fromMillis(now.toMillis() + limit.windowSec * 2000);
    if (snap.exists) {
      const b = snap.data() as Bucket;
      const ageSec = (now.toMillis() - b.windowStart.toMillis()) / 1000;
      if (ageSec < limit.windowSec) {
        const count = b.count + 1;
        tx.update(ref, { count, expiresAt });
        return count;
      }
    }
    tx.set(ref, { count: 1, windowStart: now, expiresAt });
    return 1;
  });
}

export async function clearFailures(key: string): Promise<void> {
  await db.doc(paths.rateLimit(key)).delete();
}
