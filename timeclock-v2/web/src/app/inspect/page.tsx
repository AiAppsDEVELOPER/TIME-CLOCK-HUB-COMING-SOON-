"use client";
import { useEffect, useState } from "react";
import { collection, limit, orderBy, query, where } from "firebase/firestore";
import { AppShell } from "@/components/AppShell";
import { Badge, Button, Card, Empty, ErrorText, Field, Select, TextArea, toast } from "@/components/ui";
import { fb } from "@/lib/firebase";
import { call, errMsg } from "@/lib/api";
import { useSession, isManagerRole } from "@/lib/session";
import { useLive, usePosts } from "@/lib/hooks";
import { getFix } from "@/lib/device";
import { fmtDateTime } from "@/lib/time";

const ITEMS = ["Officer at post", "License on person", "Uniform", "Post orders on site", "Daily log up to date", "Equipment working"];
type Result = "pass" | "fail" | "na";

export default function InspectPage() {
  return <AppShell><Inspect /></AppShell>;
}

function Inspect() {
  const { user, company } = useSession();
  const cid = company!.id, tz = company!.timezone;
  const { posts } = usePosts(cid);
  const list = isManagerRole(user!.role) || user!.role === "inspector" ? posts : posts.filter((p) => user!.postIds.includes(p.id));
  const [postId, setPostId] = useState("");
  const [results, setResults] = useState<Record<string, Result>>({});
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (!postId && list[0]) setPostId(list[0].id); }, [list, postId]);

  const recent = useLive<{ postName: string; fails: string[]; visitedAt: { toMillis(): number }; atPost: boolean }>(
    query(collection(fb().db, `companies/${cid}/inspections`), where("inspectorId", "==", user!.id), orderBy("visitedAt", "desc"), limit(10)), [cid, user!.id]);

  async function save() {
    setBusy(true); setErr(null);
    try {
      const fix = await getFix();
      const r = await call<{ atPost: boolean }>("logInspection", { postId, fix, results, notes });
      toast(r.atPost ? "Inspection saved" : "Saved — but your location was outside the post's fence");
      setResults({}); setNotes("");
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }

  return (
    <>
      <Card title="Field inspection">
        <div className="space-y-3">
          <Field label="Post"><Select value={postId} onChange={(e) => setPostId(e.target.value)}>{list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          {ITEMS.map((item) => (
            <div key={item} className="flex items-center justify-between gap-2 border-b pb-2 text-sm">
              <span>{item}</span>
              <div className="flex gap-1">
                {(["pass", "fail", "na"] as Result[]).map((r) => (
                  <button key={r} onClick={() => setResults({ ...results, [item]: r })}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${results[item] === r ? (r === "pass" ? "bg-emerald-600 text-white" : r === "fail" ? "bg-red-600 text-white" : "bg-slate-600 text-white") : "bg-slate-100 text-slate-600"}`}>
                    {r === "na" ? "N/A" : r === "pass" ? "Pass" : "Fail"}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <Field label="Notes"><TextArea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <ErrorText>{err}</ErrorText>
          <Button className="w-full" busy={busy} disabled={!postId} onClick={save}>Save inspection</Button>
        </div>
      </Card>
      <Card title="My recent inspections">
        {recent.rows.length === 0 ? <Empty>None yet.</Empty> : (
          <ul className="divide-y">
            {recent.rows.map((i) => (
              <li key={i.id} className="flex items-center justify-between py-2 text-sm">
                <span>{i.postName} · {i.visitedAt ? fmtDateTime(i.visitedAt.toMillis(), tz) : ""}</span>
                <div className="flex gap-1">{!i.atPost && <Badge tone="amber">Off site</Badge>}{i.fails?.length ? <Badge tone="red">{i.fails.length} failed</Badge> : <Badge tone="green">All good</Badge>}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
