"use client";
import { useCallback, useEffect, useState } from "react";
import { AppShell, ManageNav } from "@/components/AppShell";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Modal, Spinner, TextArea, toast } from "@/components/ui";
import { call, errMsg, Timesheet, TimesheetEntry, TimesheetRow } from "@/lib/api";
import { useSession, isManagerRole } from "@/lib/session";
import { addDays, fmtDate, fmtTime, localInputToMs, msToLocalInput, weekStart } from "@/lib/time";

export default function TimesheetsPage() {
  return <AppShell need="manage"><ManageNav /><Timesheets /></AppShell>;
}

const FLAG_LABEL: Record<string, [string, "amber" | "red" | "slate"]> = {
  late: ["Late", "red"], offline: ["Offline", "amber"], weakGps: ["Weak GPS", "amber"], nearFenceEdge: ["Fence edge", "amber"],
  outOutsideFence: ["Left post", "amber"], noGpsOut: ["No GPS out", "amber"], autoClosed: ["Auto clock-out", "red"],
  needsReview: ["Review", "red"], edited: ["Edited", "slate"], manual: ["Added by hand", "slate"], long: ["Long shift", "amber"],
  unscheduled: ["Unscheduled", "slate"],
};

function Timesheets() {
  const { user, company } = useSession();
  const tz = company!.timezone;
  const mgr = isManagerRole(user!.role);
  const [periodId, setPeriodId] = useState(() => weekStart(Date.now(), tz));
  const [data, setData] = useState<Timesheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ row: TimesheetRow; e: TimesheetEntry } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setData(null); setError(null);
    try { setData(await call<Timesheet>("getTimesheet", { periodId })); } catch (e) { setError(errMsg(e)); }
  }, [periodId]);
  useEffect(() => { load(); }, [load]);

  async function lock(unlock = false) {
    const reason = unlock ? prompt("Why reopen this week? (required)") : null;
    if (unlock && !reason) return;
    setBusy(true);
    try { await call(unlock ? "unlockPayPeriod" : "lockPayPeriod", { periodId, ...(reason ? { reason } : {}) }); toast(unlock ? "Week reopened" : "Week locked"); load(); }
    catch (e) { toast(errMsg(e)); } finally { setBusy(false); }
  }
  async function exportCsv() {
    setBusy(true);
    try {
      const r = await call<{ filename: string; csv: string }>("exportADP", { periodId });
      const url = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" }));
      const a = document.createElement("a"); a.href = url; a.download = r.filename; a.click(); URL.revokeObjectURL(url);
      load();
    } catch (e) { toast(errMsg(e)); } finally { setBusy(false); }
  }

  const totals = data?.rows.reduce((t, r) => ({ reg: t.reg + r.regularHours, ot: t.ot + r.overtimeHours, hol: t.hol + r.holidayHours }), { reg: 0, ot: 0, hol: 0 });
  const status = data?.period.status;

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => setPeriodId(addDays(periodId, -7))}>‹</Button>
            <div className="text-center">
              <div className="font-bold">Week of {periodId}</div>
              <div className="text-xs text-slate-500">Mon 12 AM – Sun 11:59 PM</div>
            </div>
            <Button variant="secondary" onClick={() => setPeriodId(addDays(periodId, 7))}>›</Button>
          </div>
          <div className="flex items-center gap-2">
            {status && <Badge tone={status === "open" ? "blue" : status === "locked" ? "amber" : "green"}>{status}</Badge>}
            {mgr && status === "open" && <Button variant="secondary" busy={busy} onClick={() => lock()}>Lock week</Button>}
            {mgr && status !== "open" && status && <Button variant="secondary" busy={busy} onClick={() => lock(true)}>Reopen</Button>}
            {mgr && status && status !== "open" && <Button busy={busy} onClick={exportCsv}>Export for ADP</Button>}
          </div>
        </div>
        {totals && <p className="mt-3 text-sm text-slate-600">Regular {totals.reg.toFixed(2)} h · Overtime {totals.ot.toFixed(2)} h · Holiday {totals.hol.toFixed(2)} h</p>}
      </Card>

      <ErrorText>{error}</ErrorText>
      {!data && !error && <Spinner />}
      {data && data.rows.length === 0 && <Card><Empty>No hours this week.</Empty></Card>}

      {data?.rows.map((r) => (
        <Card key={r.userId}>
          <button className="flex w-full items-center justify-between text-left" onClick={() => setOpen(open === r.userId ? null : r.userId)}>
            <div><p className="font-semibold">{r.name}</p>{r.employeeNo && <p className="text-xs text-slate-500">#{r.employeeNo}</p>}</div>
            <div className="text-right text-sm">
              <span className="font-bold">{r.totalHours.toFixed(2)} h</span>
              <div className="text-xs text-slate-500">
                {r.regularHours.toFixed(2)} reg{r.overtimeHours ? ` · ${r.overtimeHours.toFixed(2)} OT` : ""}{r.holidayHours ? ` · ${r.holidayHours.toFixed(2)} hol` : ""}
              </div>
              {r.entries.some((e) => e.flags.includes("needsReview") || e.status === "open") && <Badge tone="red">Check</Badge>}
            </div>
          </button>
          {open === r.userId && (
            <ul className="mt-3 divide-y border-t">
              {r.entries.map((e) => (
                <li key={e.id} className={`flex items-center justify-between gap-2 py-2 ${e.status === "voided" ? "opacity-40 line-through" : ""}`}>
                  <div>
                    <p className="text-sm font-medium">{fmtDate(e.clockInAt, tz)} · {fmtTime(e.clockInAt, tz)} – {e.clockOutAt ? fmtTime(e.clockOutAt, tz) : "on duty"}</p>
                    <p className="text-xs text-slate-500">{e.postName}{e.hoursThisWeek != null ? ` · ${e.hoursThisWeek} h this week` : ""}</p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {e.flags.map((f) => FLAG_LABEL[f] && <Badge key={f} tone={FLAG_LABEL[f][1]}>{FLAG_LABEL[f][0]}</Badge>)}
                    </div>
                  </div>
                  {status === "open" && e.status !== "voided" && <Button variant="ghost" onClick={() => setEdit({ row: r, e })}>Edit</Button>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}

      <EditModal target={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} canVoid={mgr} />
    </>
  );
}

function EditModal({ target, onClose, onSaved, canVoid }: { target: { row: TimesheetRow; e: TimesheetEntry } | null; onClose: () => void; onSaved: () => void; canVoid: boolean }) {
  const { company } = useSession();
  const tz = company!.timezone;
  const [inV, setIn] = useState("");
  const [outV, setOut] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (target && loadedFor !== target.e.id) {
    setLoadedFor(target.e.id);
    setIn(msToLocalInput(target.e.clockInAt, tz));
    setOut(target.e.clockOutAt ? msToLocalInput(target.e.clockOutAt, tz) : "");
    setReason(""); setErr(null);
  }
  async function save() {
    setBusy(true); setErr(null);
    try {
      await call("editEntry", { entryId: target!.e.id, clockInAt: localInputToMs(inV, tz), clockOutAt: outV ? localInputToMs(outV, tz) : null, reason, version: target!.e.version });
      toast("Saved"); onSaved();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  async function remove() {
    if (!confirm("Remove this shift from pay? It stays on file, marked removed.")) return;
    setBusy(true); setErr(null);
    try { await call("voidEntry", { entryId: target!.e.id, reason, version: target!.e.version }); toast("Removed"); onSaved(); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!target} title={target ? `${target.row.name} · ${target.e.postName}` : ""} onClose={onClose}
      footer={<>
        {canVoid && <Button variant="danger" busy={busy} disabled={reason.length < 3} onClick={remove}>Remove</Button>}
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button busy={busy} disabled={reason.length < 3 || !inV} onClick={save}>Save</Button>
      </>}>
      <Field label="Clock in"><Input type="datetime-local" value={inV} onChange={(e) => setIn(e.target.value)} /></Field>
      <Field label="Clock out" hint="Leave empty to keep the shift open."><Input type="datetime-local" value={outV} onChange={(e) => setOut(e.target.value)} /></Field>
      <Field label="Reason (required)"><TextArea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Officer forgot to clock out; confirmed with supervisor" /></Field>
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}
