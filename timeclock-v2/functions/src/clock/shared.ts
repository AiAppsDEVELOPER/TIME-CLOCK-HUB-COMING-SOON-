import { HttpsError } from "firebase-functions/v2/https";
import { Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { bucket, db } from "../lib/firebase";

export const entriesCol = (cid: string) => db.collection(`companies/${cid}/timeEntries`);
export const postRef = (cid: string, postId: string) => db.doc(`companies/${cid}/posts/${postId}`);

export interface Post {
  accountId?: string | null;
  name: string;
  lat: number;
  lng: number;
  radiusM: number;
  photoRequired?: boolean;
  breaksOn?: boolean;
  unpaidBreaks?: boolean;
  active?: boolean;
}

export interface Punch {
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  distanceM: number | null;
  photoPath: string | null;
  deviceId: string | null;
  method: "gps" | "offline" | "manual" | "auto";
}

export interface Break {
  start: Timestamp;
  end: Timestamp | null;
  unpaid: boolean;
}

export type EntryStatus = "open" | "closed" | "auto_closed" | "voided";

export interface TimeEntry {
  userId: string;
  userName: string;
  postId: string;
  postName: string;
  shiftId: string | null;
  clockInAt: Timestamp;
  clockOutAt: Timestamp | null;
  in: Punch;
  out: Punch | null;
  breaks: Break[];
  onBreak: boolean;
  status: EntryStatus;
  flags: string[];
  payPeriodId: string;
  version: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  closedBy?: string | null;
}

export const Fix = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).max(10000),
});

/** File name the phone uploaded to companies/{cid}/pending/{uid}/. */
export const PhotoFile = z.string().regex(/^[A-Za-z0-9_-]{8,64}\.(jpg|webp)$/);

/**
 * Punches recorded while the phone had no signal carry the time they really
 * happened. We accept that time only if it's within the last 12 hours.
 */
export const OfflineAt = z.number().int().positive();
export const MAX_OFFLINE_MS = 12 * 3600 * 1000;

export function punchTime(offlineAt: number | undefined, now: number): { ms: number; offline: boolean } {
  if (offlineAt === undefined) return { ms: now, offline: false };
  if (offlineAt > now + 60_000 || now - offlineAt > MAX_OFFLINE_MS) {
    throw new HttpsError("invalid-argument", "That saved punch is too old to send. Please ask your supervisor to add it.");
  }
  return { ms: Math.min(offlineAt, now), offline: true };
}

export async function loadPost(cid: string, postId: string): Promise<Post> {
  const snap = await postRef(cid, postId).get();
  if (!snap.exists) throw new HttpsError("not-found", "That post wasn't found.");
  const post = snap.data() as Post;
  if (post.active === false) throw new HttpsError("failed-precondition", "That post is turned off.");
  if (typeof post.lat !== "number" || typeof post.lng !== "number") {
    throw new HttpsError("failed-precondition", "This post has no location set yet. An admin must set it before anyone can clock in.");
  }
  return post;
}

/**
 * Moves the phone's uploaded photo from its pending folder into the
 * company's photo folder (which phones can't write). Returns the new path.
 */
export async function takePhoto(
  cid: string,
  uid: string,
  file: string,
  entryId: string,
  which: "in" | "out"
): Promise<string> {
  const src = bucket().file(`companies/${cid}/pending/${uid}/${file}`);
  const [exists] = await src.exists();
  if (!exists) {
    throw new HttpsError("failed-precondition", "The photo didn't finish uploading. Please take it again.");
  }
  const [meta] = await src.getMetadata();
  if (!/^image\/(jpeg|webp)$/.test(String(meta.contentType))) {
    throw new HttpsError("invalid-argument", "The photo must be a JPEG or WebP picture.");
  }
  const ext = file.endsWith(".webp") ? "webp" : "jpg";
  const dest = `companies/${cid}/photos/${entryId}_${which}.${ext}`;
  await src.move(dest);
  return dest;
}

/** Worked milliseconds, minus unpaid breaks (open ones end at `endMs`). */
export function workedMs(inMs: number, outMs: number, breaks: Break[]): number {
  let ms = Math.max(0, outMs - inMs);
  for (const b of breaks) {
    if (!b.unpaid) continue;
    const s = Math.max(b.start.toMillis(), inMs);
    const e = Math.min(b.end ? b.end.toMillis() : outMs, outMs);
    if (e > s) ms -= e - s;
  }
  return Math.max(0, ms);
}
