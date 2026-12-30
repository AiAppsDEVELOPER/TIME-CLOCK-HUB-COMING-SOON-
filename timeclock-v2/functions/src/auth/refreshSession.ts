import { onCall } from "firebase-functions/v2/https";
import { callableOpts } from "../lib/firebase";
import { requireCaller } from "../lib/guards";
import { issueSessionToken } from "./session";

/**
 * Re-issues the sign-in token with the person's current role and posts.
 * The app calls this when it opens and after an "assignments changed" alert,
 * so a supervisor sees a new post right away and a turned-off account is
 * signed out the next time the app checks.
 */
export const refreshSession = onCall(callableOpts, async (req) => {
  const caller = requireCaller(req);
  return issueSessionToken(caller.cid, caller.uid);
});
