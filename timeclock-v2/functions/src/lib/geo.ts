/** Distance in meters between two GPS points (haversine). */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface FenceCheck {
  distanceM: number;
  inside: boolean; // allowed to clock in
  flags: string[]; // reasons a supervisor should take a look
}

/** GPS accuracy worse than this (meters) is flagged for review. */
export const WEAK_ACCURACY_M = 50;
/** How much GPS error we forgive at most when deciding inside/outside. */
export const MAX_FORGIVE_M = 75;

/**
 * Inside if the distance minus the phone's own reported error is within the
 * radius. Accuracy forgiveness is capped so a very poor fix can't stretch a
 * fence across town.
 */
export function checkFence(
  post: { lat: number; lng: number; radiusM: number },
  fix: { lat: number; lng: number; accuracyM: number }
): FenceCheck {
  const d = distanceM(post.lat, post.lng, fix.lat, fix.lng);
  const forgive = Math.min(Math.max(fix.accuracyM, 0), MAX_FORGIVE_M);
  const inside = d - forgive <= post.radiusM;
  const flags: string[] = [];
  if (fix.accuracyM > WEAK_ACCURACY_M) flags.push("weakGps");
  if (inside && d > post.radiusM) flags.push("nearFenceEdge");
  return { distanceM: Math.round(d), inside, flags };
}

export const mToFt = (m: number) => m / 0.3048;
