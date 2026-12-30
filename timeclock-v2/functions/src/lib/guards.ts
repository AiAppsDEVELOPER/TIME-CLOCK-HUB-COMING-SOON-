import { HttpsError, CallableRequest } from "firebase-functions/v2/https";

export const ROLES = ["owner", "admin", "supervisor", "inspector", "officer"] as const;
export type Role = (typeof ROLES)[number];

export const MANAGER_ROLES: readonly Role[] = ["owner", "admin"];

/** Who is calling, taken only from the verified sign-in token. */
export interface Caller {
  uid: string;
  cid: string;
  role: Role;
  posts: string[];
}

export function requireCaller(req: CallableRequest<unknown>): Caller {
  const token = req.auth?.token;
  if (!req.auth || !token) {
    throw new HttpsError("unauthenticated", "Please sign in again.");
  }
  const cid = token.cid;
  const role = token.role;
  if (typeof cid !== "string" || !ROLES.includes(role as Role)) {
    throw new HttpsError("unauthenticated", "Please sign in again.");
  }
  const posts = Array.isArray(token.posts) ? (token.posts as string[]) : [];
  return { uid: req.auth.uid, cid, role: role as Role, posts };
}

export function requireRole(caller: Caller, allowed: readonly Role[]): void {
  if (!allowed.includes(caller.role)) {
    throw new HttpsError("permission-denied", "You don't have access to do that.");
  }
}

export function isManager(caller: Caller): boolean {
  return MANAGER_ROLES.includes(caller.role);
}

/** Managers may act on any post; supervisors only on posts they're assigned. */
export function requirePostAccess(caller: Caller, postId: string): void {
  if (isManager(caller)) return;
  if (caller.role === "supervisor" && caller.posts.includes(postId)) return;
  throw new HttpsError("permission-denied", "That post isn't one of yours.");
}
