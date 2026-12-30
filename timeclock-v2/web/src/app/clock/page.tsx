"use client";
import { useEffect, useMemo, useState } from "react";
import { collection, doc, documentId, getDocs, query, where } from "firebase/firestore";
import { AppShell } from "@/components/AppShell";
import { Badge, Button, Card, ErrorText, Select, Spinner, toast } from "@/components/ui";
import { PhotoButton } from "@/components/PhotoButton";
import { fb } from "@/lib/firebase";
import { call, errMsg } from "@/lib/api";
import { useSession, canManage, isManagerRole } from "@/lib/session";
import { useLiveDoc, useNow, chunks } from "@/lib/hooks";
import { deviceId, distanceM, Fix, getFix, uploadPending } from "@/lib/device";
import { enqueue, flushQueue, queued } from "@/lib/offline";
import { fmtTime, hours } from "@/lib/time";

interface Post { id: string; name: string; lat: number | null; lng: number | null; radiusM: number; photoRequired?: boolean; breaksOn?: boolean; unpaidBreaks?: boolean; active?: boolean }
interface Entry { postId: string; postName: string; clockInAt: { toMillis(): number }; onBreak: boolean; status: string; breaks: Array<{ start: { toMillis(): number }; end: { toMillis(): number } | null; unpaid: boolean }> }

const blobToDataUrl = (b: Blob) => new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsDataURL(b); });

export default function ClockPage() {
  return <AppShell><Clock /></AppShell>;
}

function Clock() {
  const { user, company, logout } = useSession();
  const { db } = fb();
  const cid = company!.id, uid = user!.id, tz = company!.timezone;
  const now = useNow(1000);

  const me = useLiveDoc<{ openEntryId?: string | null }>(doc(db, `companies/${cid}/users/${uid}`), [cid, uid]);
  const openId = me?.openEntryId ?? null;
  const entry = useLiveDoc<Entry>(openId ? doc(db, `companies/${cid}/timeEntries/${openId}`) : null, [cid, openId]);
  const isOpen = !!entry && entry.status === "open";

  const [posts, setPosts] = useState<Post[] | null>(null);
  const [fix, setFix] = useState<Fix | null>(null);
  const [locating, setLocating] = useState(false);
  const [postId, setPostId] = useState("");
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [queueCount, setQueueCount] = useState(0);

  // Posts this person may clock in at.
  useEffect(() => {
    (async () => {
      const col = collection(db, `companies/${cid}/posts`);
      let list: Post[] = [];
      if (isManagerRole(user!.role) && user!.postIds.length === 0) {
        list = (await getDocs(col)).docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Post, "id">) }));
      } else {
        for (const c of chunks(user!.postIds)) {
          const s = await getDocs(query(col, where(documentId(), "in", c)));
          list.push(...s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Post, "id">) })));
        }
      }
      setPosts(list.filter((p) => p.active !== false).sort((a, b) => a.name.localeCompare(b.name)));
    })().catch((e) => setError(errMsg(e)));
  }, [db, cid, user]);

  useEffect(() => { setQueueCount(queued().length); }, [done]);

  async function locate() {
    setLocating(true);
    setError(null);
    try {
      const f = await getFix();
      setFix(f);
      if (posts?.length && !isOpen) {
        const nearest = posts
          .filter((p) => p.lat != null && p.lng != null)
          .map((p) => ({ p, d: distanceM(f, { lat: p.lat!, lng: p.lng! }) }))
          .sort((a, b) => a.d - b.d)[0];
        if (nearest) setPostId(nearest.p.id);
      }
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLocating(false);
    }
  }
  // Get a location as soon as the posts are known.
  useEffect(() => { if (posts) locate(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [posts]);

  const post = useMemo(() => posts?.find((p) => p.id === (isOpen ? entry!.postId : postId)) ?? null, [posts, postId, isOpen, entry]);
  const dist = fix && post?.lat != null && post.lng != null ? distanceM(fix, { lat: post.lat, lng: post.lng }) : null;
  const inside = dist != null && post ? dist - Math.min(fix!.accuracyM, 75) <= post.radiusM : false;

  async function punch(kind: "in" | "out") {
    if (!post) return;
    if (post.photoRequired && !photo) { setError("Take a photo first."); return; }
    setBusy(true);
    setError(null);
    try {
      let f = fix;
      try { f = await getFix(15000); setFix(f); } catch (e) { if (kind === "in") throw e; }

      if (!navigator.onLine) {
        enqueue({ kind, at: Date.now(), postId: post.id, entryId: openId ?? undefined, fix: f, photo: photo ? await blobToDataUrl(photo) : null, deviceId: deviceId() });
        setDone(`No signal — your clock-${kind} at ${fmtTime(Date.now(), tz)} is saved on this phone and will be sent when the signal is back. Keep the app open.`);
        return;
      }
      const photoFile = photo ? await uploadPending(cid, uid, photo) : undefined;
      if (kind === "in") {
        const r = await call<{ clockInAt: number; flags: string[] }>("clockIn", { postId: post.id, ...f!, photoFile, deviceId: deviceId() });
        setDone(`Clocked in at ${post.name}, ${fmtTime(r.clockInAt, tz)}.${r.flags.includes("late") ? " (Marked late.)" : ""}`);
      } else {
        const r = await call<{ hours: number }>("clockOut", { entryId: openId, fix: f ?? undefined, photoFile, deviceId: deviceId() });
        setDone(`Clocked out. ${r.hours} hours this shift.`);
      }
      setPhoto(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleBreak() {
    setBusy(true);
    try {
      await call(entry!.onBreak ? "endBreak" : "startBreak", { entryId: openId });
      toast(entry!.onBreak ? "Break ended" : "Break started");
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }

  async function sendQueue() {
    setBusy(true);
    const r = await flushQueue(cid, uid);
    setBusy(false);
    setQueueCount(queued().length);
    if (r.error) setError(r.error); else toast(`${r.sent} saved punch(es) sent`);
  }
  useEffect(() => {
    const on = () => { if (queued().length) sendQueue(); };
    window.addEventListener("online", on);
    return () => window.removeEventListener("online", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (done) {
    return (
      <Card>
        <div className="py-6 text-center">
          <div className="mb-3 text-5xl">✓</div>
          <p className="mb-6 text-lg font-semibold">{done}</p>
          <div className="flex justify-center gap-2">
            {!canManage(user!.role) && queued().length === 0
              ? <Button onClick={() => logout()}>Done</Button>
              : <Button onClick={() => setDone(null)}>OK</Button>}
          </div>
        </div>
      </Card>
    );
  }

  if (me === undefined || posts === null) return <Spinner />;

  const worked = isOpen ? now - entry!.clockInAt.toMillis() : 0;

  return (
    <>
      {queueCount > 0 && (
        <Card className="border-amber-300 bg-amber-50">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-amber-900">{queueCount} punch(es) saved on this phone, waiting for a signal.</p>
            <Button variant="secondary" busy={busy} onClick={sendQueue}>Send now</Button>
          </div>
        </Card>
      )}

      {isOpen ? (
        <Card>
          <div className="text-center">
            <Badge tone={entry!.onBreak ? "amber" : "green"}>{entry!.onBreak ? "On break" : "On duty"}</Badge>
            <p className="mt-2 text-sm text-slate-500">{entry!.postName} · since {fmtTime(entry!.clockInAt.toMillis(), tz)}</p>
            <p className="my-4 font-mono text-5xl font-bold tabular-nums">{hours(worked)}</p>
          </div>
          {post?.breaksOn && (
            <Button variant="secondary" className="mb-4 w-full" busy={busy} onClick={toggleBreak}>
              {entry!.onBreak ? "End break" : `Start break${post.unpaidBreaks ? " (unpaid)" : ""}`}
            </Button>
          )}
          {post?.photoRequired && <div className="mb-4"><PhotoButton photo={photo} onPhoto={setPhoto} label="Take clock-out photo" /></div>}
          <ErrorText>{error}</ErrorText>
          <Button variant="danger" className="mt-3 w-full py-4 text-lg" busy={busy} onClick={() => punch("out")}>Clock out</Button>
        </Card>
      ) : (
        <Card>
          {posts.length === 0 ? (
            <p className="text-sm text-slate-600">You aren&apos;t assigned to any post yet. Ask your supervisor to add you.</p>
          ) : (
            <div className="space-y-4">
              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Post</label>
                <Select value={postId} onChange={(e) => setPostId(e.target.value)}>
                  <option value="">Choose your post…</option>
                  {posts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </div>
              <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm">
                <span>
                  {locating ? "Finding your location…" : dist == null ? "Location not found yet" : (
                    <>
                      {Math.round(dist * 3.281).toLocaleString()} ft from post{" "}
                      {inside ? <Badge tone="green">At post</Badge> : <Badge tone="red">Too far</Badge>}
                    </>
                  )}
                </span>
                <button className="font-semibold text-brand" onClick={locate} disabled={locating}>Refresh</button>
              </div>
              {post?.photoRequired && <PhotoButton photo={photo} onPhoto={setPhoto} label="Take clock-in photo" />}
              <ErrorText>{error}</ErrorText>
              <Button variant="success" className="w-full py-4 text-lg" busy={busy} disabled={!post || (!inside && navigator.onLine)} onClick={() => punch("in")}>
                Clock in
              </Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
