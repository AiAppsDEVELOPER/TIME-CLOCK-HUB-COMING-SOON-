import { createHmac } from "node:crypto";
import { defineSecret } from "firebase-functions/params";

/**
 * Secret "pepper" mixed into every PIN. Set once with:
 *   firebase functions:secrets:set PIN_PEPPER
 * (use a long random value, e.g. `openssl rand -hex 32`).
 * Never change it after migration: every stored PIN key depends on it.
 */
export const PIN_PEPPER = defineSecret("PIN_PEPPER");

/**
 * Officers sign in with a PIN alone (no employee number), exactly like
 * today. So the server must find the person *from* the PIN. We store
 * HMAC-SHA256(pepper, companyId + ":" + pin) as the lookup key:
 *  - the real PIN is never stored anywhere;
 *  - without the secret pepper, a leaked database can't be used to
 *    work out anyone's PIN, even though PINs are short.
 */
export function pinKey(companyId: string, pin: string, pepper: string): string {
  return createHmac("sha256", pepper).update(`${companyId}:${pin}`).digest("hex");
}

/** One-way hash for values we only need to group by (e.g. caller IPs). */
export function shortHash(value: string, pepper: string): string {
  return createHmac("sha256", pepper).update(`ip:${value}`).digest("hex").slice(0, 32);
}
