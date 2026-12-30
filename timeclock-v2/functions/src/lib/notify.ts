import { logger } from "firebase-functions/v2";
import { FieldValue } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { db, paths } from "./firebase";

export interface AlertInput {
  /** Person the alert is for, or null for the company's managers. */
  userId: string | null;
  type: string;
  title: string;
  body: string;
  postId?: string | null;
  link?: string | null;
  data?: Record<string, unknown>;
}

/** Saves an in-app alert and sends a push to the person (or to the managers). */
export async function notify(cid: string, a: AlertInput): Promise<void> {
  await db.collection(paths.alerts(cid)).add({
    ...a,
    postId: a.postId ?? null,
    link: a.link ?? null,
    createdAt: FieldValue.serverTimestamp(),
    readAt: null,
  });

  try {
    let uids: string[];
    if (a.userId) {
      uids = [a.userId];
    } else {
      const mgr = await db
        .collection(paths.users(cid))
        .where("role", "in", ["owner", "admin"])
        .where("status", "==", "active")
        .get();
      uids = mgr.docs.map((d) => d.id);
      if (a.postId) {
        const sup = await db
          .collection(paths.users(cid))
          .where("role", "==", "supervisor")
          .where("postIds", "array-contains", a.postId)
          .get();
        uids.push(...sup.docs.map((d) => d.id));
      }
    }
    await pushTo(uids, a.title, a.body, a.link ?? undefined);
  } catch (err) {
    logger.warn("push failed", err); // the in-app alert is already saved
  }
}

async function pushTo(uids: string[], title: string, body: string, link?: string): Promise<void> {
  if (uids.length === 0) return;
  const tokens: { token: string; ref: FirebaseFirestore.DocumentReference }[] = [];
  for (let i = 0; i < uids.length; i += 30) {
    const snap = await db.collection("pushTokens").where("uid", "in", uids.slice(i, i + 30)).get();
    snap.docs.forEach((d) => tokens.push({ token: d.id, ref: d.ref }));
  }
  if (tokens.length === 0) return;

  const res = await getMessaging().sendEachForMulticast({
    tokens: tokens.map((t) => t.token),
    notification: { title, body },
    data: link ? { link } : undefined,
  });
  // Remove phones that uninstalled the app.
  await Promise.all(
    res.responses.map((r, i) => {
      const code = r.error?.code ?? "";
      if (code.includes("registration-token-not-registered") || code.includes("invalid-argument")) {
        return tokens[i].ref.delete();
      }
      return null;
    })
  );
}
