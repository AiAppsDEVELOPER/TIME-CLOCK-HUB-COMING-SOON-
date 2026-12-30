import { HttpsError } from "firebase-functions/v2/https";
import { auth, db, paths } from "../lib/firebase";
import { ROLES, Role } from "../lib/guards";

/** The parts of a user document that sign-in depends on. */
export interface UserDoc {
  name: string;
  role: Role;
  status: "active" | "disabled";
  postIds?: string[];
}

/** Claims carry at most this many post ids (token size limit is 1000 bytes). */
const MAX_POSTS_IN_TOKEN = 40;

/**
 * Loads the user and issues a fresh sign-in token carrying company, role
 * and posts. Used by pinLogin and refreshSession.
 */
export async function issueSessionToken(cid: string, uid: string) {
  const snap = await db.doc(paths.user(cid, uid)).get();
  if (!snap.exists) {
    throw new HttpsError("unauthenticated", "PIN not recognized.");
  }
  const user = snap.data() as UserDoc;
  if (user.status !== "active" || !ROLES.includes(user.role)) {
    throw new HttpsError("permission-denied", "This account is turned off. Please contact your supervisor.");
  }

  const postIds = (user.postIds ?? []).slice(0, MAX_POSTS_IN_TOKEN);
  const token = await auth.createCustomToken(uid, {
    cid,
    role: user.role,
    posts: postIds,
  });

  return {
    token,
    user: { id: uid, name: user.name, role: user.role, postIds },
  };
}
