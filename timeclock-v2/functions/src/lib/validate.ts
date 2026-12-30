import { HttpsError } from "firebase-functions/v2/https";
import { z } from "zod";

/** Parse untrusted input; any problem becomes a clean 400 for the app. */
export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const first = result.error.issues[0];
    const where = first?.path.join(".") || "input";
    throw new HttpsError("invalid-argument", `Invalid ${where}: ${first?.message ?? "bad value"}`);
  }
  return result.data;
}

/** Firestore document ids we create or accept. */
export const docId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "not a valid id");

/** Company ids are short lowercase codes: "pgs", "apex". */
export const companyId = z.string().regex(/^[a-z0-9-]{2,32}$/, "not a valid company code");

/** PINs: 4 to 8 digits, same rule for every company. */
export const pin = z.string().regex(/^\d{4,8}$/, "PIN must be 4 to 8 digits");
