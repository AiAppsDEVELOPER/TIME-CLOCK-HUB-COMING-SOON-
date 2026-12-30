"use client";
import { useEffect, useState } from "react";
import { collection, doc, getDoc, orderBy, query, Timestamp, where } from "firebase/firestore";
import { AppShell, ManageNav } from "@/components/AppShell";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Modal, Select, toast } from "@/components/ui";
import { fb } from "@/lib/firebase";
import { call, errMsg } from "@/lib/api";
import { useSession, isManagerRole } from "@/lib/session";
import { useLive, usePosts, Row } from "@/lib/hooks";
import { addDays, dayStartMs, weekStart } from "@/lib/time";

type TS = { toMillis(): number };
interface Shift { postId: string; userId: string | null; userName: string | null; date: string; start: string; end: string; startsAt: TS; status: string; position?: string; note?: string }
interface TplRow { weekday: number; start: string; end: string; userId: string | null; position?: string }
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function SchedulePage() {
  return <AppShell need="manage"><ManageNav /><Schedule /></AppShell>;
}

function usePeople(postId: string) {
  const { user } = useSession();
  const [people, setPeople] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    if (!postId) return;
    call<{ people: Array<{ id: string; name: string }> }>("listCoworkers", { postId })
      .then((r) => setPeople([{ id: user!.id, name: `${user!.name} (me)` }, ...r.people]))
      .catch(() => setPeople([]));
  }, [postId, user]);
  return people;
}

function Schedule() {
  const { user, company } = useSession();
  const { db } = fb();
  const cid = company!.id, tz = company!.timezone;
  const { posts } = usePosts(cid);
  const mine = isManagerRole(user!.role) ? posts : posts.filter((p) => user!.postIds.includes(p.id));
  const [postId, setPostId] = useState("");
  useEffect(() => { if (!postId && mine[0]) setPostId(mine[0].id); }, [mine, postId]);
  const [wk, setWk] = useState(() => weekStart(Date.now(), tz));
  const people = usePeople(postId);

  const shifts = useLive<Shift>(postId ? query(collection(db, `companies/${cid}/shifts`), where("postId", "==", postId),
    where("startsAt", ">=", Timestamp.fromMillis(dayStartMs(wk, tz))), where("startsAt", "<", Timestamp.fromMillis(dayStartMs(addDays(wk, 7), tz))),
    orderBy("startsAt")) : null, [cid, postId, wk]);

  const [edit, setEdit] = useState<Partial<Row<Shift>> | null>(null);
  const [tplOpen, setTplOpen] = useState(false);

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Post">
            <Select value={postId} onChange={(e) => setPostId(e.target.value)}>
              {mine.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => setWk(addDays(wk, -7))}>‹</Button>
            <span className="text-sm font-semibold">Week of {wk}</span>
            <Button variant="secondary" onClick={() => setWk(addDays(wk, 7))}>›</Button>
          </div>
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" disabled={!postId} onClick={() => setTplOpen(true)}>Master schedule</Button>
            <Button disabled={!postId} onClick={() => setEdit({ postId, date: wk, start: "07:00", end: "15:00", userId: null })}>Add shift</Button>
          </div>
        </div>
      </Card>

      {!postId ? <Card><Empty>No posts yet.</Empty></Card> : Array.from({ length: 7 }, (_, i) => addDays(wk, i)).map((date) => {
        const day = shifts.rows.filter((s) => s.date === date);
        const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
        return (
          <Card key={date} title={`${DAYS[wd]} ${date.slice(5)}`} actions={<Button variant="ghost" onClick={() => setEdit({ postId, date, start: "07:00", end: "15:00", userId: null })}>+ Add</Button>}>
            {day.length === 0 ? <p className="text-sm text-slate-400">No shifts</p> : (
              <ul className="divide-y">
                {day.map((s) => (
                  <li key={s.id} className={`flex items-center justify-between py-2 ${s.status === "cancelled" ? "opacity-40" : ""}`}>
                    <div>
                      <p className="font-medium">{s.start}–{s.end} · {s.userName ?? <span className="text-amber-700">Open shift</span>}</p>
                      {s.position && <p className="text-xs text-slate-500">{s.position}</p>}
                    </div>
                    <div className="flex items-center gap-1">
                      {s.status === "cancelled" ? <Badge tone="red">Cancelled</Badge> : <Button variant="ghost" onClick={() => setEdit(s)}>Edit</Button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        );
      })}

      <ShiftModal shift={edit} people={people} onClose={() => setEdit(null)} />
      <TemplateModal open={tplOpen} postId={postId} people={people} onClose={() => setTplOpen(false)} />
    </>
  );
}

function ShiftModal({ shift, people, onClose }: { shift: Partial<Row<Shift>> | null; people: Array<{ id: string; name: string }>; onClose: () => void }) {
  const [f, setF] = useState<Partial<Row<Shift>>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = shift ? `${shift.id ?? "new"}_${shift.date}` : null;
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (shift && loadedFor !== key) { setLoadedFor(key); setF(shift); setErr(null); }
  async function save() {
    setBusy(true); setErr(null);
    try {
      await call("upsertShift", { id: f.id, postId: f.postId, userId: f.userId || null, date: f.date, start: f.start, end: f.end, position: f.position ?? "", note: f.note ?? "" });
      toast("Saved"); onClose();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  async function cancel() {
    const reason = prompt("Why cancel this shift?");
    if (!reason) return;
    setBusy(true);
    try { await call("cancelShift", { id: f.id, reason }); toast("Cancelled"); onClose(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!shift} title={f.id ? "Edit shift" : "Add shift"} onClose={onClose}
      footer={<>{f.id && <Button variant="danger" busy={busy} onClick={cancel}>Cancel shift</Button>}<Button variant="secondary" onClick={onClose}>Close</Button><Button busy={busy} onClick={save}>Save</Button></>}>
      <Field label="Date"><Input type="date" value={f.date ?? ""} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Start"><Input type="time" value={f.start ?? ""} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
        <Field label="End" hint="Earlier than start = next morning"><Input type="time" value={f.end ?? ""} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
      </div>
      <Field label="Officer">
        <Select value={f.userId ?? ""} onChange={(e) => setF({ ...f, userId: e.target.value || null })}>
          <option value="">Open shift (anyone at the post can ask for it)</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      </Field>
      <Field label="Position (optional)"><Input value={f.position ?? ""} onChange={(e) => setF({ ...f, position: e.target.value })} /></Field>
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}

function TemplateModal({ open, postId, people, onClose }: { open: boolean; postId: string; people: Array<{ id: string; name: string }>; onClose: () => void }) {
  const { company } = useSession();
  const tz = company!.timezone;
  const [rows, setRows] = useState<TplRow[]>([]);
  const [from, setFrom] = useState(() => addDays(weekStart(Date.now(), tz), 7));
  const [weeks, setWeeks] = useState("2");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !postId) return;
    getDoc(doc(fb().db, `companies/${company!.id}/templates/${postId}`)).then((d) => setRows((d.get("rows") as TplRow[]) ?? [])).catch(() => setRows([]));
  }, [open, postId, company]);

  const set = (i: number, p: Partial<TplRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  async function save(generate: boolean) {
    setBusy(true); setErr(null);
    try {
      await call("saveTemplate", { postId, rows });
      if (generate) {
        const r = await call<{ made: number }>("generateWeeks", { postId, fromDate: from, weeks: Number(weeks) });
        toast(`Saved. ${r.made} shifts added.`);
      } else toast("Master schedule saved");
      onClose();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={open} title="Master schedule" onClose={onClose}
      footer={<><Button variant="secondary" busy={busy} onClick={() => save(false)}>Save</Button><Button busy={busy} onClick={() => save(true)}>Save & fill weeks</Button></>}>
      <p className="text-sm text-slate-600">The same shifts every week. &quot;Fill weeks&quot; creates the real shifts; it never doubles shifts already there.</p>
      {rows.length === 0 && <Empty>No rows yet.</Empty>}
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-12 items-end gap-2 border-b pb-2">
          <Select className="col-span-3" value={r.weekday} onChange={(e) => set(i, { weekday: Number(e.target.value) })}>{DAYS.map((d, k) => <option key={d} value={k}>{d}</option>)}</Select>
          <Input className="col-span-3" type="time" value={r.start} onChange={(e) => set(i, { start: e.target.value })} />
          <Input className="col-span-3" type="time" value={r.end} onChange={(e) => set(i, { end: e.target.value })} />
          <button className="col-span-3 text-sm text-red-600" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
          <Select className="col-span-12" value={r.userId ?? ""} onChange={(e) => set(i, { userId: e.target.value || null })}>
            <option value="">Open shift</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </div>
      ))}
      <Button variant="secondary" onClick={() => setRows([...rows, { weekday: 1, start: "07:00", end: "15:00", userId: null }])}>+ Add row</Button>
      <div className="grid grid-cols-2 gap-3 pt-2">
        <Field label="Fill starting"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Weeks"><Select value={weeks} onChange={(e) => setWeeks(e.target.value)}>{[1, 2, 3, 4, 6, 8].map((n) => <option key={n}>{n}</option>)}</Select></Field>
      </div>
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}
