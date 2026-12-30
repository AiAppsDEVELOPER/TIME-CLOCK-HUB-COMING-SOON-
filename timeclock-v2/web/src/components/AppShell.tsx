"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ReactNode, useEffect } from "react";
import { useSession, canManage, isManagerRole } from "@/lib/session";
import { queued } from "@/lib/offline";
import { Spinner } from "./ui";

/** Officers on a shared phone are signed out after 5 minutes of no use. */
const OFFICER_IDLE_MS = 5 * 60e3;

export function AppShell({ children, need }: { children: ReactNode; need?: "manage" | "admin" }) {
  const { ready, user, company, logout } = useSession();
  const router = useRouter();
  const path = usePathname();

  useEffect(() => {
    if (ready && !user) router.replace("/login/");
  }, [ready, user, router]);

  useEffect(() => {
    if (!user || canManage(user.role)) return;
    let t = setTimeout(go, OFFICER_IDLE_MS);
    function go() { if (queued().length === 0) logout(); }
    const reset = () => { clearTimeout(t); t = setTimeout(go, OFFICER_IDLE_MS); };
    ["pointerdown", "keydown"].forEach((e) => window.addEventListener(e, reset));
    return () => { clearTimeout(t); ["pointerdown", "keydown"].forEach((e) => window.removeEventListener(e, reset)); };
  }, [user, logout]);

  if (!ready || !user || !company) return <Spinner />;
  if (need === "manage" && !canManage(user.role)) return <p className="p-6">You don&apos;t have access to this page.</p>;
  if (need === "admin" && !isManagerRole(user.role)) return <p className="p-6">Only admins can open this page.</p>;

  const tabs: Array<[string, string]> = [["/clock/", "Clock"], ["/me/", "My shifts"]];
  if (user.role === "inspector" || canManage(user.role)) tabs.push(["/inspect/", "Inspect"]);
  if (canManage(user.role)) tabs.push(["/manage/", "Manage"]);

  return (
    <div className="mx-auto min-h-screen max-w-5xl pb-24">
      <header className="sticky top-0 z-40 flex items-center justify-between bg-navy-950 px-4 py-3 text-white">
        <div className="flex items-center gap-2">
          {company.logoUrl && <img src={company.logoUrl} alt="" className="h-7 w-7 rounded object-contain" />}
          <div>
            <div className="text-sm font-bold leading-tight">{company.name}</div>
            <div className="text-xs text-white/60">{user.name}</div>
          </div>
        </div>
        <button onClick={() => logout()} className="rounded-lg px-3 py-1.5 text-sm text-white/80 hover:bg-white/10">Sign out</button>
      </header>
      <main className="space-y-4 p-4">{children}</main>
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto flex max-w-5xl">
          {tabs.map(([href, label]) => (
            <Link key={href} href={href} className={`flex-1 py-3 text-center text-sm font-semibold ${path.startsWith(href) ? "text-brand" : "text-slate-500"}`}>
              {label}
            </Link>
          ))}
        </div>
      </nav>
    </div>
  );
}

/** Sub-navigation for the Manage pages. */
export function ManageNav() {
  const { user } = useSession();
  const path = usePathname();
  const items: Array<[string, string, boolean]> = [
    ["/manage/", "Today", true],
    ["/manage/timesheets/", "Timesheets", true],
    ["/manage/approvals/", "Approvals", true],
    ["/manage/schedule/", "Schedule", true],
    ["/manage/people/", "People", true],
    ["/manage/posts/", "Posts", isManagerRole(user?.role)],
    ["/manage/settings/", "Settings", isManagerRole(user?.role)],
  ];
  return (
    <div className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1">
      {items.filter(([, , show]) => show).map(([href, label]) => (
        <Link key={href} href={href} className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold ${path === href ? "bg-navy-900 text-white" : "bg-white text-slate-600 border border-slate-200"}`}>
          {label}
        </Link>
      ))}
    </div>
  );
}
