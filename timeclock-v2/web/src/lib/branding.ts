"use client";
import { doc, getDoc } from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { fb } from "./firebase";
import { randomId } from "./device";

export interface Branding {
  code: string;
  name: string;
  logoUrl: string | null;
}

/** Company codes are short lowercase words: "pgs", "apex". People may type them in capitals. */
export const normalizeCode = (s: string) => s.trim().toLowerCase().replace(/\s+/g, "");
export const validCode = (s: string) => /^[a-z0-9-]{2,32}$/.test(s);

/** Looks up the name and logo for a company code, for the login screen. null = no such company. */
export async function getBranding(code: string): Promise<Branding | null> {
  const c = normalizeCode(code);
  if (!validCode(c)) return null;
  const snap = await getDoc(doc(fb().db, `branding/${c}`));
  if (!snap.exists()) return null;
  return { code: c, name: (snap.get("name") as string) ?? c, logoUrl: (snap.get("logoUrl") as string) ?? null };
}

/** Uploads a company logo (PNG, JPEG or WebP, under 1 MB) and returns its public link. */
export async function uploadLogo(cid: string, file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Use a PNG, JPG or WebP picture.");
  const shrunk = await shrinkLogo(file);
  if (shrunk.size >= 1024 * 1024) throw new Error("That picture is too big. Use one under 1 MB.");
  const ext = shrunk.type === "image/png" ? "png" : shrunk.type === "image/webp" ? "webp" : "jpg";
  const r = ref(fb().storage, `branding/${cid}/logo-${randomId(16)}.${ext}`);
  await uploadBytes(r, shrunk, { contentType: shrunk.type, cacheControl: "public, max-age=86400" });
  return getDownloadURL(r);
}

/** Logos only need to be about 512 px wide; keeps PNG transparency. */
async function shrinkLogo(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 512 / Math.max(bmp.width, bmp.height));
  if (scale === 1 && file.size < 400 * 1024) return file;
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  const type = file.type === "image/jpeg" ? "image/jpeg" : "image/png";
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't read that picture."))), type, 0.9));
}
