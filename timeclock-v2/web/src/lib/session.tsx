"use client";
import { createContext, useCallback, useContext, useEffect, useState, ReactNode } from "react";
import { onAuthStateChanged, signInWithCustomToken, signOut } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { fb } from "./firebase";
import { call, Role, SessionUser } from "./api";
import { deviceId, store } from "./device";

export interface Company {
  id: string;
  name: string;
  timezone: string;
  logoUrl?: string | null;
}

interface Session {
  ready: boolean;
  user: SessionUser | null;
  company: Company | null;
  login: (companyId: string, pin: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const Ctx = createContext<Session | null>(null);
export const useSession = () => {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession outside provider");
  return s;
};

export const isManagerRole = (r?: Role) => r === "owner" || r === "admin";
export const canManage = (r?: Role) => r === "owner" || r === "admin" || r === "supervisor";

async function registerPush() {
  try {
    const { Capacitor } = await import("@capacitor/core");
    if (!Capacitor.isNativePlatform()) return;
    const { PushNotifications } = await import("@capacitor/push-notifications");
    const perm = await PushNotifications.requestPermissions();
    if (perm.receive !== "granted") return;
    await PushNotifications.removeAllListeners();
    await PushNotifications.addListener("registration", (t) => {
      call("registerPushToken", { token: t.value, platform: Capacitor.getPlatform() }).catch(() => undefined);
    });
    await PushNotifications.register();
  } catch {
    /* push is optional */
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [company, setCompany] = useState<Company | null>(null);

  useEffect(() => {
    const { auth, db } = fb();
    return onAuthStateChanged(auth, async (u) => {
      if (!u) {
        setUser(null);
        setCompany(null);
        setReady(true);
        return;
      }
      try {
        const t = await u.getIdTokenResult();
        const cid = t.claims.cid as string;
        const [me, co] = await Promise.all([
          getDoc(doc(db, `companies/${cid}/users/${u.uid}`)),
          getDoc(doc(db, `companies/${cid}`)),
        ]);
        setUser({
          id: u.uid,
          name: (me.get("name") as string) ?? "",
          role: t.claims.role as Role,
          postIds: (t.claims.posts as string[]) ?? [],
        });
        setCompany({
          id: cid,
          name: (co.get("name") as string) ?? cid,
          timezone: (co.get("timezone") as string) ?? "America/New_York",
          logoUrl: (co.get("logoUrl") as string) ?? null,
        });
      } catch {
        await signOut(auth);
      } finally {
        setReady(true);
      }
    });
  }, []);

  const login = useCallback(async (companyId: string, pin: string) => {
    const res = await call<{ token: string }>("pinLogin", { companyId, pin, deviceId: deviceId() });
    store.set("tc.company", companyId);
    await signInWithCustomToken(fb().auth, res.token);
    registerPush();
  }, []);

  const logout = useCallback(async () => {
    setRefreshed(false);
    await signOut(fb().auth);
  }, []);

  /** Picks up new posts or a new role without signing out. */
  const refresh = useCallback(async () => {
    const res = await call<{ token: string; user: SessionUser }>("refreshSession");
    await signInWithCustomToken(fb().auth, res.token);
    setUser((u) => (u ? { ...u, name: res.user.name, role: res.user.role, postIds: res.user.postIds } : u));
  }, []);

  // Once per app open, pick up any change to posts or access since the last sign-in.
  const [refreshed, setRefreshed] = useState(false);
  useEffect(() => {
    if (!user || refreshed) return;
    setRefreshed(true);
    refresh().catch(async (e) => {
      if (/turned off|sign in again/i.test(String((e as Error).message))) await signOut(fb().auth);
    });
  }, [user, refreshed, refresh]);

  return <Ctx.Provider value={{ ready, user, company, login, logout, refresh }}>{children}</Ctx.Provider>;
}
