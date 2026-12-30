"use client";
import { useMemo, useState } from "react";
import { collection, doc, limit, orderBy, query, Timestamp, where } from "firebase/firestore";
import { AppShell } from "@/components/AppShell";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Modal, Select, TextArea, toast } from "@/components/ui";
import { fb } from "@/lib/firebase";
import { call, errMsg } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLive, useLiveDoc, useNow, usePosts, Row } from "@/lib/hooks";
import { dayStartMs, fmtDate, fmtDateTime, fmtTime, localInputToMs, msToLocalInput, weekStart, addDays } from "@/lib/time";

type TS = { toMillis(): number };
interface Entry { postId: string; postName: string; clockInAt: TS; clockOutAt: TS | null; status: string; flags: string[]; breaks: Array<{ start: TS; end: TS | null; unpaid: boolean }> }
interface Shift { postId: string; postName: string; date: string; start: string; end: string; startsAt: TS; status: string; userId: string | null }

export default function MePage() {
  return <AppShell><Me /></AppShell>;
}

function Me() {
  const { user, company } = useSession();
  const { db } = fb();
  const cid = company!.id, uid = user!.id, tz = company!.timezone;
  const now = useNow(60000);
  const wk = weekStart(now, tz);
  const wkStartMs = dayStartMs(wk, tz), wkEndMs = dayStartMs(addDays(wk, 7), tz);

  const entries = useLive<Entry>(query(collection(db, `companies/${cid}/timeEntries`), where("userId", "==", uid),
    where("clockInAt", ">=", Timestamp.fromMillis(wkStartMs - 36 * 3600e3)), orderBy("clockInAt", "desc")), [cid, uid, wk]);
  const myShifts = useLive<Shift>(query(collection(db, `companies/${cid}/shifts`), where("userId", "==", uid),
    where("startsAt", ">=", Timestamp.fromMillis(now - 12 * 3600e3)), orderBy("startsAt"), limit(30)), [cid, uid]);
  const openShifts = useLive<Shift>(user!.postIds.length ? query(collection(db, `companies/${cid}/shifts`), where("status", "==", "open"),
    where("postId", "in", user!.postIds.slice(0, 30)), where("startsAt", ">=", Timestamp.fromMillis(now)), orderBy("startsAt"), limit(30)) : null, [cid, user!.postIds.join()]);
  const swapsToMe = useLive<{ fromName: string; shiftLabel: string; note: string }>(query(collection(db, `companies/${cid}/swaps`),
    where("toUserId", "==", uid), where("status", "==", "asked")), [cid, uid]);
  const myTimeOff = useLive<{ startDate: string; endDate: string; type: string; status: string }>(query(collection(db, `companies/${cid}/timeOff`),
    where("userId", "==", uid), orderBy("createdAt", "desc"), limit(10)), [cid, uid]);
  const pto = useLiveDoc<{ hours: number }>(doc(db, `companies/${cid}/ptoBalances/${uid}`), [cid, uid]);
  const alerts = useLive<{ title: string; body: string; readAt: unknown; type: string }>(query(collection(db, `companies/${cid}/alerts`),
    where("userId", "==", uid), orderBy("createdAt", "desc"), limit(10)), [cid, uid]);

  const weekMs = useMemo(() => entries.rows.reduce((sum, e) => {
    if (e.status === "voided") return sum;
    const out = e.clockOutAt?.toMillis() ?? Date.now();
    let ms = Math.max(0, Math.min(out, wkEndMs) - Math.max(e.clockInAt.toMillis(), wkStartMs));
    for (const b of e.breaks ?? []) if (b.unpaid) {
      const s = Math.max(b.start.toMillis(), wkStartMs), t = Math.min(b.end?.toMillis() ?? out, wkEndMs);
      if (t > s) ms -= t - s;
    }
    return sum + Math.max(0, ms);
  }, 0), [entries.rows, wkStartMs, wkEndMs]);

  const [fixFor, setFixFor] = useState<Row<Entry> | "missing" | null>(null);
  const [swapFor, setSwapFor] = useState<Row<Shift> | null>(null);
  const [timeOffOpen, setTimeOffOpen] = useState(false);

  const act = async (fn: string, data: Record<string, unknown>, ok: string) => {
    try { await call(fn, data); toast(ok); } catch (e) { toast(errMsg(e)); }
  };

  return (
    <>
      {alerts.rows.filter((a) => !a.readAt).length > 0 && (
        <Card title="Messages">
          <ul className="divide-y">
            {alerts.rows.filter((a) => !a.readAt).map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3 py-2">
                <div><p className="font-semibold">{a.title}</p><p className="text-sm text-slate-600">{a.body}</p></div>
                <Button variant="ghost" onClick={() => act("markAlertRead", { alertId: a.id }, "Marked read")}>OK</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={`This week · ${(weekMs / 3600e3).toFixed(2)} h`} actions={<Button variant="secondary" onClick={() => setFixFor("missing")}>Missing shift?</Button>}>
        {entries.rows.length === 0 ? <Empty>No shifts this week yet.</Empty> : (
          <ul className="divide-y">
            {entries.rows.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-2 py-2">
                <div>
                  <p className="font-medium">{e.postName}</p>
                  <p className="text-sm text-slate-600">{fmtDateTime(e.clockInAt.toMillis(), tz)} – {e.clockOutAt ? fmtTime(e.clockOutAt.toMillis(), tz) : "now"}</p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {e.status === "open" && <Badge tone="green">On duty</Badge>}
                    {e.status === "auto_closed" && <Badge tone="amber">Closed automatically</Badge>}
                    {e.status === "voided" && <Badge tone="red">Removed</Badge>}
                    {e.flags?.includes("edited") && <Badge>Edited</Badge>}
                  </div>
                </div>
                {e.status !== "voided" && <Button variant="ghost" onClick={() => setFixFor(e)}>Fix times</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {swapsToMe.rows.length > 0 && (
        <Card title="Swap requests for you">
          {swapsToMe.rows.map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-2 border-b py-2 last:border-0">
              <div><p className="font-medium">{s.fromName} asks you to take</p><p className="text-sm text-slate-600">{s.shiftLabel}{s.note ? ` · ${s.note}` : ""}</p></div>
              <div className="flex gap-1">
                <Button variant="success" onClick={() => act("respondSwap", { swapId: s.id, accept: true }, "Accepted — waiting for supervisor")}>Accept</Button>
                <Button variant="secondary" onClick={() => act("respondSwap", { swapId: s.id, accept: false }, "Declined")}>No</Button>
              </div>
            </div>
          ))}
        </Card>
      )}

      <Card title="My schedule">
        {myShifts.rows.filter((s) => s.status !== "cancelled").length === 0 ? <Empty>No upcoming shifts.</Empty> : (
          <ul className="divide-y">
            {myShifts.rows.filter((s) => s.status !== "cancelled").map((s) => (
              <li key={s.id} className="flex items-center justify-between py-2">
                <div><p className="font-medium">{fmtDate(s.startsAt.toMillis(), tz)} · {s.start}–{s.end}</p><p className="text-sm text-slate-600">{s.postName}</p></div>
                {s.startsAt.toMillis() > now && <Button variant="ghost" onClick={() => setSwapFor(s)}>Offer swap</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Open shifts at your posts">
        {openShifts.rows.length === 0 ? <Empty>No open shifts right now.</Empty> : (
          <ul className="divide-y">
            {openShifts.rows.map((s) => (
              <li key={s.id} className="flex items-center justify-between py-2">
                <div><p className="font-medium">{fmtDate(s.startsAt.toMillis(), tz)} · {s.start}–{s.end}</p><p className="text-sm text-slate-600">{s.postName}</p></div>
                <Button variant="secondary" onClick={() => act("claimOpenShift", { shiftId: s.id }, "Request sent to your supervisor")}>I want it</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Time off" actions={<Button variant="secondary" onClick={() => setTimeOffOpen(true)}>Request</Button>}>
        <p className="mb-2 text-sm text-slate-600">PTO balance: <b>{pto?.hours ?? 0} h</b></p>
        {myTimeOff.rows.length === 0 ? <Empty>No requests yet.</Empty> : (
          <ul className="divide-y">
            {myTimeOff.rows.map((t) => (
              <li key={t.id} className="flex items-center justify-between py-2 text-sm">
                <span>{t.startDate}{t.endDate !== t.startDate ? ` to ${t.endDate}` : ""} · {t.type}</span>
                <Badge tone={t.status === "approved" ? "green" : t.status === "denied" ? "red" : "amber"}>{t.status}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <FixModal target={fixFor} onClose={() => setFixFor(null)} />
      <SwapModal shift={swapFor} onClose={() => setSwapFor(null)} />
      <TimeOffModal open={timeOffOpen} onClose={() => setTimeOffOpen(false)} />
    </>
  );
}

function FixModal({ target, onClose }: { target: Row<Entry> | "missing" | null; onClose: () => void }) {
  const { user, company } = useSession();
  const tz = company!.timezone;
  const { name: postName } = usePosts(company!.id);
  const isEntry = target && target !== "missing";
  const [inV, setIn] = useState("");
  const [outV, setOut] = useState("");
  const [postId, setPostId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = isEntry ? (target as Row<Entry>).id : String(target);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (target && loadedFor !== key) {
    setLoadedFor(key);
    if (isEntry) {
      const e = target as Row<Entry>;
      setIn(msToLocalInput(e.clockInAt.toMillis(), tz));
      setOut(e.clockOutAt ? msToLocalInput(e.clockOutAt.toMillis(), tz) : "");
      setPostId(e.postId);
    } else { setIn(""); setOut(""); setPostId(user!.postIds[0] ?? ""); }
    setReason(""); setErr(null);
  }
  async function send() {
    setBusy(true); setErr(null);
    try {
      await call("requestFix", { entryId: isEntry ? (target as Row<Entry>).id : null, postId, proposedIn: localInputToMs(inV, tz), proposedOut: localInputToMs(outV, tz), reason });
      toast("Sent to your supervisor"); onClose();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!target} title={isEntry ? "Fix my times" : "Add a missing shift"} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} onClick={send} disabled={!inV || !outV || reason.length < 3 || !postId}>Send</Button></>}>
      {!isEntry && <Field label="Post"><Select value={postId} onChange={(e) => setPostId(e.target.value)}>{user!.postIds.map((p) => <option key={p} value={p}>{postName(p)}</option>)}</Select></Field>}
      <Field label="Clock in"><Input type="datetime-local" value={inV} onChange={(e) => setIn(e.target.value)} /></Field>
      <Field label="Clock out"><Input type="datetime-local" value={outV} onChange={(e) => setOut(e.target.value)} /></Field>
      <Field label="What happened?"><TextArea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Forgot to clock out, left at 7 AM" /></Field>
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}

function SwapModal({ shift, onClose }: { shift: Row<Shift> | null; onClose: () => void }) {
  const [people, setPeople] = useState<Array<{ id: string; name: string }> | null>(null);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (shift && loadedFor !== shift.id) {
    setLoadedFor(shift.id); setPeople(null); setTo(""); setNote(""); setErr(null);
    call<{ people: Array<{ id: string; name: string }> }>("listCoworkers", { postId: shift.postId }).then((r) => setPeople(r.people)).catch((e) => setErr(errMsg(e)));
  }
  async function send() {
    setBusy(true); setErr(null);
    try { await call("requestSwap", { shiftId: shift!.id, toUserId: to, note }); toast("Swap request sent"); onClose(); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!shift} title="Offer this shift" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!to} onClick={send}>Send</Button></>}>
      {shift && <p className="text-sm text-slate-600">{shift.postName} · {shift.date} {shift.start}–{shift.end}</p>}
      <Field label="Who should take it?">
        <Select value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">{people ? "Choose…" : "Loading…"}</option>
          {people?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      </Field>
      <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}

function TimeOffModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [type, setType] = useState("pto");
  const [ptoHours, setPtoHours] = useState("0");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function send() {
    setBusy(true); setErr(null);
    try {
      const r = await call<{ sentTo: string }>("requestTimeOff", { startDate: start, endDate: end || start, type, ptoHours: Number(ptoHours) || 0, note });
      toast(r.sentTo === "supervisor" ? "Sent to your supervisor" : "Sent to the office"); onClose();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={open} title="Request time off" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!start} onClick={send}>Send</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="From"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      <Field label="Type">
        <Select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="pto">PTO (paid)</option><option value="unpaid">Unpaid</option><option value="sick">Sick</option><option value="other">Other</option>
        </Select>
      </Field>
      {type === "pto" && <Field label="PTO hours to use"><Input type="number" min="0" step="0.5" value={ptoHours} onChange={(e) => setPtoHours(e.target.value)} /></Field>}
      <Field label="Note"><TextArea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}
