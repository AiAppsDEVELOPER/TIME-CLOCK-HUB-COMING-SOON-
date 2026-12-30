"use client";
import { collection, limit, orderBy, query, QueryConstraint, Timestamp, where } from "firebase/firestore";
import { AppShell, ManageNav } from "@/components/AppShell";
import { Badge, Button, Card, Empty, toast } from "@/components/ui";
import { fb } from "@/lib/firebase";
import { call, errMsg } from "@/lib/api";
import { useSession, isManagerRole } from "@/lib/session";
import { useLive, useNow } from "@/lib/hooks";
import { addDays, dayStartMs, fmtTime, hours, localDate } from "@/lib/time";

type TS = { toMillis(): number };

export default function ManageHome() {
  return <AppShell need="manage"><ManageNav /><Today /></AppShell>;
}

function Today() {
  const { user, company } = useSession();
  const { db } = fb();
  const cid = company!.id, tz = company!.timezone;
  const mgr = isManagerRole(user!.role);
  const scope: QueryConstraint[] = mgr ? [] : [where("postId", "in", user!.postIds.length ? user!.postIds.slice(0, 30) : ["-"])];
  const now = useNow(30000);
  const today = localDate(now, tz);

  const onDuty = useLive<{ userId: string; userName: string; postName: string; clockInAt: TS; onBreak: boolean; flags: string[] }>(
    query(collection(db, `companies/${cid}/timeEntries`), where("status", "==", "open"), ...scope), [cid, mgr, user!.postIds.join()]);
  const shifts = useLive<{ userId: string | null; userName: string | null; postName: string; start: string; end: string; startsAt: TS; status: string }>(
    query(collection(db, `companies/${cid}/shifts`), ...scope,
      where("startsAt", ">=", Timestamp.fromMillis(dayStartMs(today, tz))),
      where("startsAt", "<", Timestamp.fromMillis(dayStartMs(addDays(today, 1), tz))), orderBy("startsAt")), [cid, today, mgr, user!.postIds.join()]);
  const alerts = useLive<{ title: string; body: string; createdAt: TS; readAt: unknown }>(
    query(collection(db, `companies/${cid}/alerts`), where("userId", "==", null), ...scope, orderBy("createdAt", "desc"), limit(25)), [cid, mgr, user!.postIds.join()]);

  const onDutyIds = new Set(onDuty.rows.map((e) => e.userId));
  const missing = shifts.rows.filter((s) => s.status === "scheduled" && s.startsAt.toMillis() < now - 15 * 60e3 && !onDutyIds.has(s.userId ?? ""));
  const unread = alerts.rows.filter((a) => !a.readAt);

  return (
    <>
      <div className="grid grid-cols-3 gap-3">
        <Stat label="On duty" value={onDuty.rows.length} />
        <Stat label="Shifts today" value={shifts.rows.filter((s) => s.status !== "cancelled").length} />
        <Stat label="Not in yet" value={missing.length} tone={missing.length ? "red" : undefined} />
      </div>

      <Card title="On duty now">
        {onDuty.rows.length === 0 ? <Empty>Nobody is clocked in.</Empty> : (
          <ul className="divide-y">
            {onDuty.rows.sort((a, b) => a.postName.localeCompare(b.postName)).map((e) => (
              <li key={e.id} className="flex items-center justify-between py-2">
                <div><p className="font-medium">{e.userName}</p><p className="text-sm text-slate-600">{e.postName} · since {fmtTime(e.clockInAt.toMillis(), tz)}</p></div>
                <div className="flex flex-wrap justify-end gap-1">
                  <span className="font-mono text-sm tabular-nums">{hours(now - e.clockInAt.toMillis())}</span>
                  {e.onBreak && <Badge tone="amber">Break</Badge>}
                  {e.flags?.includes("late") && <Badge tone="red">Late</Badge>}
                  {e.flags?.includes("offline") && <Badge tone="amber">Offline</Badge>}
                  {e.flags?.includes("weakGps") && <Badge tone="amber">Weak GPS</Badge>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {missing.length > 0 && (
        <Card title="Scheduled but not clocked in">
          <ul className="divide-y">
            {missing.map((s) => (
              <li key={s.id} className="flex justify-between py-2 text-sm"><span>{s.userName} · {s.postName}</span><span className="text-red-700">{s.start}</span></li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={`Alerts${unread.length ? ` (${unread.length})` : ""}`}>
        {alerts.rows.length === 0 ? <Empty>No alerts.</Empty> : (
          <ul className="divide-y">
            {alerts.rows.map((a) => (
              <li key={a.id} className={`flex items-start justify-between gap-3 py-2 ${a.readAt ? "opacity-50" : ""}`}>
                <div><p className="font-semibold">{a.title}</p><p className="text-sm text-slate-600">{a.body}</p><p className="text-xs text-slate-400">{a.createdAt ? fmtTime(a.createdAt.toMillis(), tz) : ""}</p></div>
                {!a.readAt && <Button variant="ghost" onClick={() => call("markAlertRead", { alertId: a.id }).catch((e) => toast(errMsg(e)))}>Done</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "red" }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 text-center">
      <div className={`text-2xl font-bold ${tone === "red" ? "text-red-600" : ""}`}>{value}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  );
}
