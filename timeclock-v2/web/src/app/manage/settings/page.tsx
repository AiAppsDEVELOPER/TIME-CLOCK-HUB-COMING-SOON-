"use client";
import { useEffect, useState } from "react";
import { collection, doc, getDoc, orderBy, query } from "firebase/firestore";
import { AppShell, ManageNav } from "@/components/AppShell";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Modal, Select, Toggle, toast } from "@/components/ui";
import { fb } from "@/lib/firebase";
import { call, errMsg } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useLive, usePosts } from "@/lib/hooks";
import { uploadLogo } from "@/lib/branding";

export default function SettingsPage() {
  return <AppShell need="admin"><ManageNav /><CompanySettings /><Holidays /><Hiring /></AppShell>;
}

interface Settings {
  name: string; timezone: string; otThresholdHours: number; autoCloseHours: number; photoRetentionDays: number;
  noShowGraceMin: number; holidays: { on: boolean; countBy: "hours" | "start"; rate: number }; logoUrl?: string | null;
}

function CompanySettings() {
  const { company } = useSession();
  const [s, setS] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    getDoc(doc(fb().db, `companies/${company!.id}`)).then((d) => {
      const v = d.data() ?? {};
      setS({
        name: v.name ?? company!.name, timezone: v.timezone ?? "America/New_York", otThresholdHours: v.otThresholdHours ?? 40,
        autoCloseHours: v.autoCloseHours ?? 16, photoRetentionDays: v.photoRetentionDays ?? 90, noShowGraceMin: v.noShowGraceMin ?? 60,
        holidays: { on: false, countBy: "hours", rate: 1.5, ...(v.holidays ?? {}) }, logoUrl: v.logoUrl ?? null,
      });
    });
  }, [company]);
  if (!s) return null;
  async function save() {
    setBusy(true); setErr(null);
    try {
      const { logoUrl: _logo, ...rest } = s!; void _logo;
      await call("updateCompanySettings", { ...rest, otThresholdHours: Number(s!.otThresholdHours), autoCloseHours: Number(s!.autoCloseHours), photoRetentionDays: Number(s!.photoRetentionDays), noShowGraceMin: Number(s!.noShowGraceMin) });
      toast("Settings saved");
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Card title="Company" actions={<Button busy={busy} onClick={save}>Save</Button>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Company name"><Input value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} /></Field>
        <Field label="Company logo" hint="Shown on the login screen after your company code is entered. PNG, JPG or WebP; a square picture looks best.">
          <div className="flex items-center gap-3">
            {s.logoUrl
              ? <img src={s.logoUrl} alt="Company logo" className="h-14 w-14 rounded-lg border border-slate-200 bg-white object-contain p-1" />
              : <div className="flex h-14 w-14 items-center justify-center rounded-lg bg-slate-100 text-xs text-slate-500">None</div>}
            <label className="cursor-pointer rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">
              {logoBusy ? "Uploading…" : s.logoUrl ? "Change logo" : "Upload logo"}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" disabled={logoBusy} onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = "";
                if (!f) return;
                setLogoBusy(true); setErr(null);
                try {
                  const url = await uploadLogo(company!.id, f);
                  await call("updateCompanySettings", { logoUrl: url });
                  setS({ ...s, logoUrl: url });
                  toast("Logo saved. It now shows on your login screen.");
                } catch (x) { setErr(errMsg(x)); } finally { setLogoBusy(false); }
              }} />
            </label>
            {s.logoUrl && <button type="button" className="text-sm text-red-600" onClick={async () => {
              try { await call("updateCompanySettings", { logoUrl: null }); setS({ ...s, logoUrl: null }); toast("Logo removed"); } catch (x) { setErr(errMsg(x)); }
            }}>Remove</button>}
          </div>
        </Field>
        <Field label="Company code" hint="Officers type this once on each phone. To change it, contact the app owners."><Input value={company!.id} readOnly /></Field>
        <Field label="Time zone"><Select value={s.timezone} onChange={(e) => setS({ ...s, timezone: e.target.value })}>
          {["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Puerto_Rico"].map((z) => <option key={z}>{z}</option>)}
        </Select></Field>
        <Field label="Overtime after (hours per week)"><Input type="number" value={s.otThresholdHours} onChange={(e) => setS({ ...s, otThresholdHours: Number(e.target.value) })} /></Field>
        <Field label="Auto clock-out after (hours)" hint="Only shifts still open are closed. Closed shifts are never changed."><Input type="number" value={s.autoCloseHours} onChange={(e) => setS({ ...s, autoCloseHours: Number(e.target.value) })} /></Field>
        <Field label="No-show alert after (minutes)"><Input type="number" value={s.noShowGraceMin} onChange={(e) => setS({ ...s, noShowGraceMin: Number(e.target.value) })} /></Field>
        <Field label="Keep clock photos (days)"><Input type="number" value={s.photoRetentionDays} onChange={(e) => setS({ ...s, photoRetentionDays: Number(e.target.value) })} /></Field>
      </div>
      <div className="mt-4 rounded-lg bg-slate-50 p-3">
        <Toggle label="Holiday pay" checked={s.holidays.on} onChange={(v) => setS({ ...s, holidays: { ...s.holidays, on: v } })} />
        {s.holidays.on && (
          <div className="grid gap-3 pt-2 sm:grid-cols-2">
            <Field label="What counts"><Select value={s.holidays.countBy} onChange={(e) => setS({ ...s, holidays: { ...s.holidays, countBy: e.target.value as "hours" | "start" } })}>
              <option value="hours">Only hours worked on the holiday</option><option value="start">Whole shift if it starts on the holiday</option>
            </Select></Field>
            <Field label="Holiday rate"><Select value={s.holidays.rate} onChange={(e) => setS({ ...s, holidays: { ...s.holidays, rate: Number(e.target.value) } })}>
              <option value={1}>1×</option><option value={1.5}>1.5×</option><option value={2}>2×</option>
            </Select></Field>
          </div>
        )}
        <p className="pt-2 text-xs text-slate-500">Holiday hours are reported separately and don&apos;t count toward overtime.</p>
      </div>
      <ErrorText>{err}</ErrorText>
    </Card>
  );
}

function Holidays() {
  const { company } = useSession();
  const { rows } = useLive<{ date: string; name: string }>(query(collection(fb().db, `companies/${company!.id}/holidays`), orderBy("date")), [company!.id]);
  const [date, setDate] = useState("");
  const [name, setName] = useState("");
  const year = new Date().getFullYear();
  const shown = rows.filter((h) => h.date >= `${year}-01-01`);
  async function add() {
    try { await call("upsertHoliday", { date, name }); setDate(""); setName(""); toast("Holiday added"); } catch (e) { toast(errMsg(e)); }
  }
  return (
    <Card title="Holidays">
      {shown.length === 0 ? <Empty>No holidays.</Empty> : (
        <ul className="divide-y">
          {shown.map((h) => (
            <li key={h.id} className="flex items-center justify-between py-2 text-sm">
              <span>{h.date} · {h.name}</span>
              <Button variant="ghost" onClick={() => call("deleteHoliday", { date: h.date }).catch((e) => toast(errMsg(e)))}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="max-w-[11rem]" />
        <Input placeholder="Holiday name" value={name} onChange={(e) => setName(e.target.value)} className="max-w-xs" />
        <Button disabled={!date || name.length < 2} onClick={add}>Add</Button>
      </div>
    </Card>
  );
}

type TS = { toMillis(): number };
function Hiring() {
  const { company } = useSession();
  const cid = company!.id;
  const { posts, name: postName } = usePosts(cid);
  const openings = useLive<{ postId: string; title: string; status: string; note: string; hoursPerWeek?: number; createdAt?: TS }>(collection(fb().db, `companies/${cid}/openings`), [cid]);
  const onboarding = useLive<{ name: string; postId: string | null; position?: string; startDate?: string; status: string; checklist: Record<string, boolean> }>(collection(fb().db, `companies/${cid}/onboarding`), [cid]);
  const [o, setO] = useState<{ postId: string; title: string; hoursPerWeek: string; note: string } | null>(null);
  const [ob, setOb] = useState<{ id?: string; name: string; postId: string; position: string; startDate: string; checklist: Record<string, boolean> } | null>(null);
  const STEPS = ["Application", "Background check", "License verified", "Uniform issued", "Post orders signed", "Added to Time Clock"];

  async function saveOpening() {
    try { await call("upsertOpening", { postId: o!.postId, title: o!.title, hoursPerWeek: Number(o!.hoursPerWeek) || undefined, note: o!.note }); setO(null); toast("Opening added"); }
    catch (e) { toast(errMsg(e)); }
  }
  async function setOpeningStatus(id: string, postId: string, title: string, status: string) {
    try { await call("upsertOpening", { id, postId, title, status }); } catch (e) { toast(errMsg(e)); }
  }
  async function saveOnboarding() {
    try { await call("upsertOnboarding", { id: ob!.id, name: ob!.name, postId: ob!.postId || null, position: ob!.position, startDate: ob!.startDate || undefined, checklist: ob!.checklist, status: STEPS.every((s) => ob!.checklist[s]) ? "done" : "in_progress" }); setOb(null); toast("Saved"); }
    catch (e) { toast(errMsg(e)); }
  }

  return (
    <>
      <Card title="Job openings" actions={<Button variant="secondary" onClick={() => setO({ postId: posts[0]?.id ?? "", title: "", hoursPerWeek: "", note: "" })}>Add</Button>}>
        {openings.rows.filter((x) => x.status === "open").length === 0 ? <Empty>No open positions.</Empty> : (
          <ul className="divide-y">
            {openings.rows.filter((x) => x.status === "open").map((x) => (
              <li key={x.id} className="flex items-center justify-between py-2 text-sm">
                <span><b>{x.title}</b> · {postName(x.postId)}{x.hoursPerWeek ? ` · ${x.hoursPerWeek} h/wk` : ""}</span>
                <div className="flex gap-1">
                  <Button variant="ghost" onClick={() => setOpeningStatus(x.id, x.postId, x.title, "filled")}>Filled</Button>
                  <Button variant="ghost" onClick={() => setOpeningStatus(x.id, x.postId, x.title, "closed")}>Close</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="New-hire onboarding" actions={<Button variant="secondary" onClick={() => setOb({ name: "", postId: "", position: "", startDate: "", checklist: {} })}>Add</Button>}>
        {onboarding.rows.filter((x) => x.status === "in_progress").length === 0 ? <Empty>No one in onboarding.</Empty> : (
          <ul className="divide-y">
            {onboarding.rows.filter((x) => x.status === "in_progress").map((x) => (
              <li key={x.id} className="flex items-center justify-between py-2 text-sm">
                <span><b>{x.name}</b>{x.postId ? ` · ${postName(x.postId)}` : ""}{x.startDate ? ` · starts ${x.startDate}` : ""}</span>
                <div className="flex items-center gap-2">
                  <Badge>{STEPS.filter((s) => x.checklist?.[s]).length}/{STEPS.length}</Badge>
                  <Button variant="ghost" onClick={() => setOb({ id: x.id, name: x.name, postId: x.postId ?? "", position: x.position ?? "", startDate: x.startDate ?? "", checklist: x.checklist ?? {} })}>Open</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal open={!!o} title="New job opening" onClose={() => setO(null)} footer={<><Button variant="secondary" onClick={() => setO(null)}>Cancel</Button><Button disabled={!o?.title || !o?.postId} onClick={saveOpening}>Save</Button></>}>
        {o && <>
          <Field label="Post"><Select value={o.postId} onChange={(e) => setO({ ...o, postId: e.target.value })}>{posts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label="Position"><Input value={o.title} onChange={(e) => setO({ ...o, title: e.target.value })} placeholder="e.g. Rover, overnight" /></Field>
          <Field label="Hours per week"><Input type="number" value={o.hoursPerWeek} onChange={(e) => setO({ ...o, hoursPerWeek: e.target.value })} /></Field>
          <Field label="Note"><Input value={o.note} onChange={(e) => setO({ ...o, note: e.target.value })} /></Field>
        </>}
      </Modal>

      <Modal open={!!ob} title="Onboarding" onClose={() => setOb(null)} footer={<><Button variant="secondary" onClick={() => setOb(null)}>Cancel</Button><Button disabled={!ob?.name} onClick={saveOnboarding}>Save</Button></>}>
        {ob && <>
          <Field label="Name"><Input value={ob.name} onChange={(e) => setOb({ ...ob, name: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Post"><Select value={ob.postId} onChange={(e) => setOb({ ...ob, postId: e.target.value })}><option value="">—</option>{posts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Start date"><Input type="date" value={ob.startDate} onChange={(e) => setOb({ ...ob, startDate: e.target.value })} /></Field>
          </div>
          <Field label="Position"><Input value={ob.position} onChange={(e) => setOb({ ...ob, position: e.target.value })} /></Field>
          {STEPS.map((s) => <Toggle key={s} label={s} checked={!!ob.checklist[s]} onChange={(v) => setOb({ ...ob, checklist: { ...ob.checklist, [s]: v } })} />)}
        </>}
      </Modal>
    </>
  );
}
