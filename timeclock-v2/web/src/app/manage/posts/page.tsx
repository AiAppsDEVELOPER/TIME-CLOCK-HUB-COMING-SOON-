"use client";
import { useState } from "react";
import { AppShell, ManageNav } from "@/components/AppShell";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Modal, Toggle, toast } from "@/components/ui";
import { call, errMsg } from "@/lib/api";
import { useSession } from "@/lib/session";
import { usePosts, PostDoc, Row } from "@/lib/hooks";
import { getFix } from "@/lib/device";

export default function PostsPage() {
  return <AppShell need="admin"><ManageNav /><Posts /></AppShell>;
}

const FT = 3.281;

function Posts() {
  const { company } = useSession();
  const { posts, loading } = usePosts(company!.id);
  const [edit, setEdit] = useState<Partial<Row<PostDoc>> | null>(null);
  return (
    <>
      <Card title="Posts" actions={<Button onClick={() => setEdit({ radiusM: 91, photoRequired: true, active: true, noShowAlerts: true, lateAlerts: true })}>Add post</Button>}>
        {loading ? null : posts.length === 0 ? <Empty>No posts yet.</Empty> : (
          <ul className="divide-y">
            {posts.map((p) => (
              <li key={p.id} className="flex items-center justify-between py-3">
                <div>
                  <p className="font-semibold">{p.name} {p.active === false && <Badge tone="red">Off</Badge>} {(p.lat == null || p.lng == null) && <Badge tone="red">No location</Badge>}</p>
                  <p className="text-sm text-slate-600">
                    Fence {Math.round(p.radiusM * FT)} ft{p.photoRequired ? " · photo" : ""}{p.breaksOn ? ` · ${p.unpaidBreaks ? "unpaid" : "paid"} breaks` : ""}
                  </p>
                </div>
                <Button variant="ghost" onClick={() => setEdit(p)}>Edit</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <PostModal post={edit} onClose={() => setEdit(null)} />
    </>
  );
}

function PostModal({ post, onClose }: { post: Partial<Row<PostDoc>> | null; onClose: () => void }) {
  const [f, setF] = useState<Partial<Row<PostDoc>>>({});
  const [radiusFt, setRadiusFt] = useState("300");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = post ? post.id ?? "new" : null;
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (post && loadedFor !== key) {
    setLoadedFor(key); setF(post); setRadiusFt(String(Math.round((post.radiusM ?? 91) * FT))); setErr(null);
  }
  if (!post && loadedFor) setLoadedFor(null);

  async function here() {
    setBusy(true); setErr(null);
    try { const fix = await getFix(); setF({ ...f, lat: fix.lat, lng: fix.lng }); toast(`Location set (±${Math.round(fix.accuracyM * FT)} ft)`); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setErr(null);
    try {
      await call("upsertPost", {
        id: f.id, accountId: f.accountId ?? null, name: f.name, address: f.address ?? "",
        lat: Number(f.lat), lng: Number(f.lng), radiusM: Math.round(Number(radiusFt) / FT),
        photoRequired: !!f.photoRequired, breaksOn: !!f.breaksOn, unpaidBreaks: !!f.unpaidBreaks,
        lateAlerts: f.lateAlerts !== false, noShowAlerts: f.noShowAlerts !== false, active: f.active !== false,
      });
      toast("Saved"); onClose();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!post} title={f.id ? "Edit post" : "Add post"} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!f.name || f.lat == null || f.lng == null} onClick={save}>Save</Button></>}>
      <Field label="Name"><Input value={f.name ?? ""} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Address"><Input value={f.address ?? ""} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Latitude"><Input inputMode="decimal" value={f.lat ?? ""} onChange={(e) => setF({ ...f, lat: e.target.value === "" ? null : Number(e.target.value) })} /></Field>
        <Field label="Longitude"><Input inputMode="decimal" value={f.lng ?? ""} onChange={(e) => setF({ ...f, lng: e.target.value === "" ? null : Number(e.target.value) })} /></Field>
      </div>
      <Button variant="secondary" busy={busy} onClick={here}>Use my current location (stand at the guard house)</Button>
      <Field label="Fence size (feet)" hint="How close officers must be to clock in. 300 ft is the usual."><Input type="number" min="50" max="9800" value={radiusFt} onChange={(e) => setRadiusFt(e.target.value)} /></Field>
      <Toggle label="Photo required to clock in/out" checked={!!f.photoRequired} onChange={(v) => setF({ ...f, photoRequired: v })} />
      <Toggle label="Breaks" checked={!!f.breaksOn} onChange={(v) => setF({ ...f, breaksOn: v })} />
      {f.breaksOn && <Toggle label="Breaks are unpaid" checked={!!f.unpaidBreaks} onChange={(v) => setF({ ...f, unpaidBreaks: v })} />}
      <Toggle label="No-show alerts" checked={f.noShowAlerts !== false} onChange={(v) => setF({ ...f, noShowAlerts: v })} />
      <Toggle label="Post is active" checked={f.active !== false} onChange={(v) => setF({ ...f, active: v })} />
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}
