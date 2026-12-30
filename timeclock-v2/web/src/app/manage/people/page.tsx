"use client";
import { useEffect, useState } from "react";
import { collection } from "firebase/firestore";
import { AppShell, ManageNav } from "@/components/AppShell";
import { Badge, Button, Card, Empty, ErrorText, Field, Input, Modal, Select, Toggle, toast } from "@/components/ui";
import { fb } from "@/lib/firebase";
import { call, errMsg, Role } from "@/lib/api";
import { useSession, isManagerRole } from "@/lib/session";
import { useLive, usePosts, Row } from "@/lib/hooks";

interface Person { name: string; role: Role; status: "active" | "disabled"; postIds: string[]; employeeNo?: string; position?: string; phone?: string; email?: string; canInspect?: boolean; pinSetAt?: unknown }
const ROLE_LABEL: Record<Role, string> = { owner: "Owner", admin: "Admin", supervisor: "Supervisor", inspector: "Inspector", officer: "Officer" };

export default function PeoplePage() {
  return <AppShell need="manage"><ManageNav /><PeopleRouter /></AppShell>;
}

function PeopleRouter() {
  const { user } = useSession();
  return isManagerRole(user!.role) ? <AdminPeople /> : <SupervisorPeople />;
}

// ---------------------------------------------------------------- admins

function AdminPeople() {
  const { company } = useSession();
  const cid = company!.id;
  const { rows, loading } = useLive<Person>(collection(fb().db, `companies/${cid}/users`), [cid]);
  const { posts, name: postName } = usePosts(cid);
  const [filter, setFilter] = useState("");
  const [showOff, setShowOff] = useState(false);
  const [edit, setEdit] = useState<Partial<Row<Person>> | null>(null);
  const [pinFor, setPinFor] = useState<Row<Person> | null>(null);
  const [postsFor, setPostsFor] = useState<Row<Person> | null>(null);

  const list = rows
    .filter((p) => showOff || p.status === "active")
    .filter((p) => !filter || p.name.toLowerCase().includes(filter.toLowerCase()) || (p.postIds ?? []).some((id) => postName(id).toLowerCase().includes(filter.toLowerCase())))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <Input placeholder="Search name or post" value={filter} onChange={(e) => setFilter(e.target.value)} className="max-w-xs" />
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> Show turned off</label>
          <Button className="ml-auto" onClick={() => setEdit({ role: "officer" })}>Add person</Button>
        </div>
      </Card>
      <Card>
        {loading ? null : list.length === 0 ? <Empty>No one found.</Empty> : (
          <ul className="divide-y">
            {list.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-semibold">{p.name} {p.status === "disabled" && <Badge tone="red">Off</Badge>} {!p.pinSetAt && <Badge tone="amber">No PIN</Badge>}</p>
                  <p className="text-sm text-slate-600">{ROLE_LABEL[p.role]}{p.position ? ` · ${p.position}` : ""}{p.employeeNo ? ` · #${p.employeeNo}` : ""}</p>
                  <p className="text-xs text-slate-500">{(p.postIds ?? []).map(postName).join(", ") || "No posts"}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button variant="ghost" onClick={() => setEdit(p)}>Edit</Button>
                  <Button variant="ghost" onClick={() => setPostsFor(p)}>Posts</Button>
                  <Button variant="ghost" onClick={() => setPinFor(p)}>PIN</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <PersonModal person={edit} onClose={() => setEdit(null)} onCreated={(id) => { setEdit(null); setPinFor({ id, name: "new person" } as Row<Person>); }} />
      <PinModal person={pinFor} onClose={() => setPinFor(null)} />
      <PostsModal person={postsFor} posts={posts} onClose={() => setPostsFor(null)} />
    </>
  );
}

function PersonModal({ person, onClose, onCreated }: { person: Partial<Row<Person>> | null; onClose: () => void; onCreated: (id: string) => void }) {
  const { user } = useSession();
  const [f, setF] = useState<Partial<Row<Person>>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = person ? person.id ?? "new" : null;
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (person && loadedFor !== key) { setLoadedFor(key); setF(person); setErr(null); }
  if (!person && loadedFor) setLoadedFor(null);

  async function save() {
    setBusy(true); setErr(null);
    try {
      const r = await call<{ id: string }>("upsertUser", {
        id: f.id, name: f.name, role: f.role, employeeNo: f.employeeNo || undefined, position: f.position || undefined,
        phone: f.phone || undefined, email: f.email || undefined, canInspect: !!f.canInspect,
      });
      toast("Saved");
      if (!f.id) onCreated(r.id); else onClose();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  async function toggleStatus() {
    const off = f.status !== "disabled";
    const reason = prompt(off ? "Why turn this person off? (e.g. Terminated, Resigned)" : "Why turn this person back on?");
    if (!reason) return;
    setBusy(true);
    try { await call("setUserStatus", { userId: f.id, status: off ? "disabled" : "active", reason }); toast(off ? "Turned off" : "Turned on"); onClose(); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  const roles: Role[] = user!.role === "owner" ? ["owner", "admin", "supervisor", "inspector", "officer"] : ["admin", "supervisor", "inspector", "officer"];
  return (
    <Modal open={!!person} title={f.id ? "Edit person" : "Add person"} onClose={onClose}
      footer={<>{f.id && f.id !== user!.id && <Button variant={f.status === "disabled" ? "success" : "danger"} busy={busy} onClick={toggleStatus}>{f.status === "disabled" ? "Turn on" : "Turn off"}</Button>}
        <Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!f.name || !f.role} onClick={save}>Save</Button></>}>
      <Field label="Full name"><Input value={f.name ?? ""} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Access">
        <Select value={f.role ?? "officer"} onChange={(e) => setF({ ...f, role: e.target.value as Role })} disabled={f.role === "owner" && user!.role !== "owner"}>
          {roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Employee # (for ADP)"><Input value={f.employeeNo ?? ""} onChange={(e) => setF({ ...f, employeeNo: e.target.value })} /></Field>
        <Field label="Position"><Input value={f.position ?? ""} onChange={(e) => setF({ ...f, position: e.target.value })} /></Field>
        <Field label="Phone"><Input value={f.phone ?? ""} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Email"><Input type="email" value={f.email ?? ""} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      </div>
      <Toggle label="Can do field inspections" checked={!!f.canInspect} onChange={(v) => setF({ ...f, canInspect: v })} />
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}

function PinModal({ person, onClose }: { person: Row<Person> | null; onClose: () => void }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setPin(""); setErr(null); }, [person]);
  async function save() {
    setBusy(true); setErr(null);
    try { await call("setUserPin", { userId: person!.id, pin }); toast("PIN set. Give it to the person privately."); onClose(); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!person} title={`Set PIN${person ? ` · ${person.name}` : ""}`} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={busy} disabled={!/^\d{4,8}$/.test(pin)} onClick={save}>Set PIN</Button></>}>
      <Field label="New PIN" hint="4 to 8 digits. Each PIN must be different from everyone else's at this company.">
        <Input inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
      </Field>
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}

function PostsModal({ person, posts, onClose }: { person: Row<Person> | null; posts: Array<Row<{ name: string }>>; onClose: () => void }) {
  const [add, setAdd] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [current, setCurrent] = useState<string[]>([]);
  useEffect(() => { setCurrent(person?.postIds ?? []); setAdd(""); setErr(null); }, [person]);
  const name = (id: string) => posts.find((p) => p.id === id)?.name ?? id;

  async function assign() {
    setBusy(true); setErr(null);
    try { await call("assignOfficer", { userId: person!.id, postId: add }); setCurrent([...current, add]); setAdd(""); toast("Added"); }
    catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  async function remove(postId: string) {
    const reason = prompt(`Why remove ${person!.name} from ${name(postId)}? (Removed from post, Terminated, Resigned, Transferred…)`);
    if (!reason) return;
    setBusy(true); setErr(null);
    try {
      const r = await call<{ shiftsOpened: number }>("removeOfficer", { userId: person!.id, postId, reason });
      setCurrent(current.filter((p) => p !== postId));
      toast(r.shiftsOpened ? `Removed. ${r.shiftsOpened} future shift(s) are now open.` : "Removed");
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!person} title={`Posts${person ? ` · ${person.name}` : ""}`} onClose={onClose} footer={<Button onClick={onClose}>Done</Button>}>
      {current.length === 0 ? <Empty>No posts yet.</Empty> : (
        <ul className="divide-y">
          {current.map((p) => <li key={p} className="flex items-center justify-between py-2"><span>{name(p)}</span><Button variant="ghost" busy={busy} onClick={() => remove(p)}>Remove</Button></li>)}
        </ul>
      )}
      <div className="flex gap-2">
        <Select value={add} onChange={(e) => setAdd(e.target.value)}>
          <option value="">Add to post…</option>
          {posts.filter((p) => !current.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Button busy={busy} disabled={!add} onClick={assign}>Add</Button>
      </div>
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}

// ---------------------------------------------------------------- supervisors

function SupervisorPeople() {
  const { user, company } = useSession();
  const { posts } = usePosts(company!.id);
  const mine = posts.filter((p) => user!.postIds.includes(p.id));
  const [lists, setLists] = useState<Record<string, Array<{ id: string; name: string }>>>({});
  const [pinFor, setPinFor] = useState<Row<Person> | null>(null);
  const [n, setN] = useState(0);

  useEffect(() => {
    mine.forEach((p) => call<{ people: Array<{ id: string; name: string }> }>("listCoworkers", { postId: p.id })
      .then((r) => setLists((l) => ({ ...l, [p.id]: r.people }))).catch(() => undefined));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine.map((p) => p.id).join(), n]);

  async function remove(postId: string, person: { id: string; name: string }) {
    const reason = prompt(`Why remove ${person.name}? (Removed from post, Terminated, Resigned, Transferred…)`);
    if (!reason) return;
    try {
      const r = await call<{ shiftsOpened: number }>("removeOfficer", { userId: person.id, postId, reason });
      toast(r.shiftsOpened ? `Removed. ${r.shiftsOpened} future shift(s) are now open.` : "Removed");
      setN(n + 1);
    } catch (e) { toast(errMsg(e)); }
  }

  return (
    <>
      {mine.map((p) => (
        <Card key={p.id} title={p.name}>
          {(lists[p.id] ?? []).length === 0 ? <Empty>No one else assigned.</Empty> : (
            <ul className="divide-y">
              {lists[p.id].map((u) => (
                <li key={u.id} className="flex items-center justify-between py-2">
                  <span>{u.name}</span>
                  <div className="flex gap-1">
                    <Button variant="ghost" onClick={() => setPinFor({ id: u.id, name: u.name } as Row<Person>)}>PIN</Button>
                    <Button variant="ghost" onClick={() => remove(p.id, u)}>Remove</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}
      <PinModal person={pinFor} onClose={() => setPinFor(null)} />
    </>
  );
}
