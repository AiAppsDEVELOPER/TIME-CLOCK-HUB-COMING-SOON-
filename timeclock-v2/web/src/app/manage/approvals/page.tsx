"use client";
import { collection, query, QueryConstraint, where } from "firebase/firestore";
import { AppShell, ManageNav } from "@/components/AppShell";
import { Button, Card, Empty, toast } from "@/components/ui";
import { fb } from "@/lib/firebase";
import { call, errMsg } from "@/lib/api";
import { useSession, isManagerRole } from "@/lib/session";
import { useLive, usePosts } from "@/lib/hooks";
import { fmtDateTime, fmtTime } from "@/lib/time";

type TS = { toMillis(): number };

export default function ApprovalsPage() {
  return <AppShell need="manage"><ManageNav /><Approvals /></AppShell>;
}

function Approvals() {
  const { user, company } = useSession();
  const { db } = fb();
  const cid = company!.id, tz = company!.timezone;
  const mgr = isManagerRole(user!.role);
  const { name: postName } = usePosts(cid);
  const scope: QueryConstraint[] = mgr ? [] : [where("postId", "in", user!.postIds.length ? user!.postIds.slice(0, 30) : ["-"])];
  const dep = [cid, mgr, user!.postIds.join()];

  const fixes = useLive<{ userName: string; postId: string; kind: string; proposedIn: TS; proposedOut: TS; reason: string; userId: string }>(
    query(collection(db, `companies/${cid}/entryChanges`), where("status", "==", "pending"), ...scope), dep);
  const timeOff = useLive<{ userName: string; startDate: string; endDate: string; type: string; ptoHours: number; note: string }>(
    query(collection(db, `companies/${cid}/timeOff`), where("status", "==", "pending"), ...(mgr ? [] : [where("approverId", "==", user!.id)])), dep);
  const claims = useLive<{ userName: string; shiftLabel: string }>(
    query(collection(db, `companies/${cid}/claims`), where("status", "==", "pending"), ...scope), dep);
  const swaps = useLive<{ fromName: string; toName: string; shiftLabel: string }>(
    query(collection(db, `companies/${cid}/swaps`), where("status", "==", "accepted"), ...scope), dep);

  const decide = async (fn: string, data: Record<string, unknown>, ok: string) => {
    try { await call(fn, data); toast(ok); } catch (e) { toast(errMsg(e)); }
  };
  const total = fixes.rows.length + timeOff.rows.length + claims.rows.length + swaps.rows.length;

  return (
    <>
      {total === 0 && <Card><Empty>Nothing waiting for approval.</Empty></Card>}

      {fixes.rows.length > 0 && (
        <Card title="Time fixes">
          {fixes.rows.map((f) => (
            <Item key={f.id} title={`${f.userName} · ${postName(f.postId)}`}
              lines={[`${f.kind === "missedShift" ? "Missing shift" : "Change to"}: ${fmtDateTime(f.proposedIn.toMillis(), tz)} – ${fmtTime(f.proposedOut.toMillis(), tz)}`, `“${f.reason}”`]}
              onYes={() => decide("decideFix", { changeId: f.id, approve: true }, "Approved — hours updated")}
              onNo={() => decide("decideFix", { changeId: f.id, approve: false, note: prompt("Note for the officer (optional)") ?? undefined }, "Not approved")}
              disabled={f.userId === user!.id && !mgr} />
          ))}
        </Card>
      )}

      {timeOff.rows.length > 0 && (
        <Card title="Time off">
          {timeOff.rows.map((t) => (
            <Item key={t.id} title={t.userName}
              lines={[`${t.startDate}${t.endDate !== t.startDate ? ` to ${t.endDate}` : ""} · ${t.type}${t.ptoHours ? ` · ${t.ptoHours} PTO h` : ""}`, t.note]}
              onYes={() => decide("decideTimeOff", { id: t.id, approve: true }, "Approved")}
              onNo={() => decide("decideTimeOff", { id: t.id, approve: false, note: prompt("Note for the officer (optional)") ?? undefined }, "Not approved")} />
          ))}
        </Card>
      )}

      {claims.rows.length > 0 && (
        <Card title="Open shift pickups">
          {claims.rows.map((c) => (
            <Item key={c.id} title={c.userName} lines={[c.shiftLabel]}
              onYes={() => decide("decideClaim", { claimId: c.id, approve: true }, "Shift assigned")}
              onNo={() => decide("decideClaim", { claimId: c.id, approve: false }, "Not approved")} />
          ))}
        </Card>
      )}

      {swaps.rows.length > 0 && (
        <Card title="Shift swaps">
          {swaps.rows.map((s) => (
            <Item key={s.id} title={`${s.fromName} → ${s.toName}`} lines={[s.shiftLabel]}
              onYes={() => decide("decideSwap", { swapId: s.id, approve: true }, "Swap approved")}
              onNo={() => decide("decideSwap", { swapId: s.id, approve: false }, "Swap not approved")} />
          ))}
        </Card>
      )}
    </>
  );
}

function Item({ title, lines, onYes, onNo, disabled }: { title: string; lines: Array<string | undefined>; onYes: () => void; onNo: () => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b py-3 last:border-0">
      <div>
        <p className="font-semibold">{title}</p>
        {lines.filter(Boolean).map((l, i) => <p key={i} className="text-sm text-slate-600">{l}</p>)}
        {disabled && <p className="text-xs text-slate-500">Someone else has to approve your own request.</p>}
      </div>
      <div className="flex shrink-0 gap-1">
        <Button variant="success" disabled={disabled} onClick={onYes}>Approve</Button>
        <Button variant="secondary" disabled={disabled} onClick={onNo}>Deny</Button>
      </div>
    </div>
  );
}
