"use client";
/**
 * Punches made with no signal are saved on the phone with the time they
 * really happened, then sent when the signal comes back. The server accepts
 * them up to 12 hours late and marks them "offline – needs review".
 */
import { call } from "./api";
import { store, uploadPending } from "./device";

export interface QueuedPunch {
  kind: "in" | "out";
  at: number;
  postId?: string;
  entryId?: string;
  fix: { lat: number; lng: number; accuracyM: number } | null;
  photo: string | null; // data URL
  deviceId: string;
}

const KEY = "tc.queue";

export function queued(): QueuedPunch[] {
  try { return JSON.parse(store.get(KEY) ?? "[]"); } catch { return []; }
}

export function enqueue(p: QueuedPunch) {
  const q = queued();
  if (q.length >= 6) throw new Error("Too many saved punches. Please get a signal and try again.");
  store.set(KEY, JSON.stringify([...q, p]));
}

async function dataUrlToBlob(u: string): Promise<Blob> {
  return (await fetch(u)).blob();
}

/** Sends saved punches in order. Stops at the first one that still can't go. */
export async function flushQueue(cid: string, uid: string): Promise<{ sent: number; error?: string }> {
  let q = queued();
  let sent = 0;
  while (q.length) {
    const p = q[0];
    try {
      const photoFile = p.photo ? await uploadPending(cid, uid, await dataUrlToBlob(p.photo)) : undefined;
      if (p.kind === "in") {
        await call("clockIn", { postId: p.postId, ...(p.fix ?? {}), photoFile, deviceId: p.deviceId, offlineAt: p.at });
      } else {
        await call("clockOut", { entryId: p.entryId, fix: p.fix ?? undefined, photoFile, deviceId: p.deviceId, offlineAt: p.at });
      }
      sent++;
    } catch (e) {
      const msg = (e as Error).message ?? "";
      if (/network|unavailable|failed to fetch/i.test(msg)) return { sent, error: "Still no connection." };
      // The server refused it for a real reason: drop it and tell the officer.
      q = q.slice(1);
      store.set(KEY, JSON.stringify(q));
      return { sent, error: `A saved punch couldn't be sent: ${msg}` };
    }
    q = q.slice(1);
    store.set(KEY, JSON.stringify(q));
  }
  return { sent };
}
