"use client";
import { ref, uploadBytes } from "firebase/storage";
import { fb } from "./firebase";

const safeGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const safeSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

export function randomId(n = 20): string {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
}

/** A random id for this install, used only to slow down PIN guessing from one phone. */
export function deviceId(): string {
  let id = safeGet("tc.device");
  if (!id) {
    id = randomId(24);
    safeSet("tc.device", id);
  }
  return id;
}

export const store = { get: safeGet, set: safeSet, del: (k: string) => { try { localStorage.removeItem(k); } catch { /* */ } } };

export interface Fix { lat: number; lng: number; accuracyM: number }

/** Current GPS position. Asks for a fresh, high-accuracy fix. */
export function getFix(timeoutMs = 20000): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) return reject(new Error("This phone can't share its location."));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: p.coords.accuracy }),
      (e) => reject(new Error(e.code === 1 ? "Location is turned off for this app. Turn it on in your phone's settings." : "Couldn't get your location. Step outside or near a window and try again.")),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
    );
  });
}

export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, r = (d: number) => (d * Math.PI) / 180;
  const x = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}

/** Shrinks a photo to 720 px JPEG so it uploads fast on a weak signal. */
export async function compressPhoto(file: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 720 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Photo failed"))), "image/jpeg", 0.72));
}

/** Uploads a clock photo to this person's pending folder. Returns the file name to send to clockIn/clockOut. */
export async function uploadPending(cid: string, uid: string, photo: Blob): Promise<string> {
  const file = `${randomId(24)}.jpg`;
  await uploadBytes(ref(fb().storage, `companies/${cid}/pending/${uid}/${file}`), photo, { contentType: "image/jpeg" });
  return file;
}
