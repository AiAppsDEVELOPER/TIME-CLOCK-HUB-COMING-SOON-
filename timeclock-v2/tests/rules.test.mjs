/**
 * Security-rules tests for Time Clock v2. Runs against the Firebase emulators on your computer:
 *   cd tests && npm install && npm run test:emulator
 * (needs Java and `npm install -g firebase-tools`; uses a throw-away demo project, never your real data)
 */
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, collection, getDocs, query, where } from "firebase/firestore";
import { ref, uploadBytes, getBytes } from "firebase/storage";

let env;

// People used in the tests. Claims match what pinLogin puts in the sign-in token.
const PEOPLE = {
  owner:     { uid: "pgs_owner",  cid: "pgs",  role: "owner",      posts: [] },
  admin:     { uid: "pgs_admin",  cid: "pgs",  role: "admin",      posts: [] },
  sup:       { uid: "pgs_sup",    cid: "pgs",  role: "supervisor", posts: ["hw"] },
  officer:   { uid: "pgs_off1",   cid: "pgs",  role: "officer",    posts: ["hw"] },
  officer2:  { uid: "pgs_off2",   cid: "pgs",  role: "officer",    posts: ["gp"] },
  apexAdmin: { uid: "apex_admin", cid: "apex", role: "admin",      posts: [] },
};
const as = (who) => {
  const p = PEOPLE[who];
  return env.authenticatedContext(p.uid, { cid: p.cid, role: p.role, posts: p.posts });
};
const db = (who) => as(who).firestore();
const anon = () => env.unauthenticatedContext().firestore();

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-timeclock",
    firestore: { rules: readFileSync("../firestore.rules", "utf8") },
    storage: { rules: readFileSync("../storage.rules", "utf8") },
  });
});
after(async () => { await env?.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    const put = (p, v) => setDoc(doc(d, p), v);
    await put("companies/pgs", { name: "PGS USA" });
    await put("companies/apex", { name: "Apex" });
    await put("companies/pgs/posts/hw", { name: "Horizons West", lat: 25.7, lng: -80.3, radiusM: 91 });
    await put("companies/pgs/posts/gp", { name: "Grand Palms", lat: 25.8, lng: -80.2, radiusM: 91 });
    for (const k of ["owner", "admin", "sup", "officer", "officer2"]) {
      const p = PEOPLE[k];
      await put(`companies/pgs/users/${p.uid}`, { name: k, role: p.role, status: "active", postIds: p.posts });
    }
    await put("companies/pgs/timeEntries/e1", { userId: "pgs_off1", postId: "hw", status: "closed" });
    await put("companies/pgs/timeEntries/e2", { userId: "pgs_off2", postId: "gp", status: "closed" });
    await put("companies/pgs/shifts/s_open_hw", { userId: null, postId: "hw", status: "open" });
    await put("companies/pgs/shifts/s_open_gp", { userId: null, postId: "gp", status: "open" });
    await put("companies/pgs/auditLog/a1", { action: "x" });
    await put("companies/pgs/alerts/mgr", { userId: null, postId: "hw", title: "No-show" });
    await put("companies/pgs/alerts/mine", { userId: "pgs_off1", title: "Hi" });
    await put("pinIndex/somekey", { cid: "pgs", uid: "pgs_off1" });
    await put("pinRefs/pgs_off1", { cid: "pgs", key: "somekey" });
    await put("rateLimits/k", { count: 1 });
    await put("branding/pgs", { name: "PGS USA", logoUrl: null });
  });
});

// ---------------------------------------------------------------- nobody writes from an app
test("apps can't write anything — not even their own time entry", async () => {
  await assertFails(setDoc(doc(db("officer"), "companies/pgs/timeEntries/new"), { userId: "pgs_off1", postId: "hw" }));
  await assertFails(updateDoc(doc(db("officer"), "companies/pgs/timeEntries/e1"), { status: "open" }));
  await assertFails(updateDoc(doc(db("owner"), "companies/pgs/timeEntries/e1"), { status: "open" }));
  await assertFails(setDoc(doc(db("admin"), "companies/pgs/users/x"), { role: "owner" }));
});

test("signed-out visitors read nothing", async () => {
  await assertFails(getDoc(doc(anon(), "companies/pgs")));
  await assertFails(getDoc(doc(anon(), "companies/pgs/posts/hw")));
});

// ---------------------------------------------------------------- PINs never leave the server
test("PIN records are unreadable for everyone, owners included", async () => {
  for (const who of ["officer", "sup", "admin", "owner"]) {
    await assertFails(getDoc(doc(db(who), "pinIndex/somekey")));
    await assertFails(getDoc(doc(db(who), "pinRefs/pgs_off1")));
    await assertFails(getDoc(doc(db(who), "rateLimits/k")));
  }
});

// ---------------------------------------------------------------- company walls
test("another company's admin sees none of PGS", async () => {
  await assertFails(getDoc(doc(db("apexAdmin"), "companies/pgs")));
  await assertFails(getDoc(doc(db("apexAdmin"), "companies/pgs/timeEntries/e1")));
  await assertFails(getDocs(collection(db("apexAdmin"), "companies/pgs/users")));
});

// ---------------------------------------------------------------- officers
test("officer reads own shifts and own profile only", async () => {
  await assertSucceeds(getDoc(doc(db("officer"), "companies/pgs/timeEntries/e1")));
  await assertFails(getDoc(doc(db("officer"), "companies/pgs/timeEntries/e2")));
  await assertSucceeds(getDoc(doc(db("officer"), "companies/pgs/users/pgs_off1")));
  await assertFails(getDoc(doc(db("officer"), "companies/pgs/users/pgs_off2")));
  await assertSucceeds(getDocs(query(collection(db("officer"), "companies/pgs/timeEntries"), where("userId", "==", "pgs_off1"))));
  await assertFails(getDocs(collection(db("officer"), "companies/pgs/timeEntries")));   // the whole list
});

test("officer sees open shifts at their own post, not at others", async () => {
  await assertSucceeds(getDoc(doc(db("officer"), "companies/pgs/shifts/s_open_hw")));
  await assertFails(getDoc(doc(db("officer"), "companies/pgs/shifts/s_open_gp")));
});

test("officer can't read the audit log or managers' alerts", async () => {
  await assertFails(getDoc(doc(db("officer"), "companies/pgs/auditLog/a1")));
  await assertFails(getDoc(doc(db("officer"), "companies/pgs/alerts/mgr")));
  await assertSucceeds(getDoc(doc(db("officer"), "companies/pgs/alerts/mine")));
});

// ---------------------------------------------------------------- supervisors
test("supervisor sees their post's shifts and alerts, not other posts'", async () => {
  await assertSucceeds(getDoc(doc(db("sup"), "companies/pgs/timeEntries/e1")));   // hw
  await assertFails(getDoc(doc(db("sup"), "companies/pgs/timeEntries/e2")));      // gp
  await assertSucceeds(getDocs(query(collection(db("sup"), "companies/pgs/timeEntries"), where("postId", "in", ["hw"]))));
  await assertSucceeds(getDoc(doc(db("sup"), "companies/pgs/alerts/mgr")));
  await assertFails(getDoc(doc(db("sup"), "companies/pgs/auditLog/a1")));
  await assertSucceeds(getDoc(doc(db("sup"), "companies/pgs/users/pgs_off1")));   // shares post hw
  await assertFails(getDoc(doc(db("sup"), "companies/pgs/users/pgs_off2")));      // only at gp
});

// ---------------------------------------------------------------- managers
test("admins and owners see everything in their company", async () => {
  for (const who of ["admin", "owner"]) {
    await assertSucceeds(getDocs(collection(db(who), "companies/pgs/timeEntries")));
    await assertSucceeds(getDocs(collection(db(who), "companies/pgs/users")));
    await assertSucceeds(getDoc(doc(db(who), "companies/pgs/auditLog/a1")));
  }
});

// ---------------------------------------------------------------- clock photos
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
test("officer can upload a clock photo only to their own pending folder", async () => {
  const st = as("officer").storage();
  await assertSucceeds(uploadBytes(ref(st, "companies/pgs/pending/pgs_off1/abcdefgh12.jpg"), JPEG, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(st, "companies/pgs/pending/pgs_off2/abcdefgh12.jpg"), JPEG, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(st, "companies/pgs/photos/e1_in.jpg"), JPEG, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(st, "companies/pgs/pending/pgs_off1/abcdefgh12.jpg"), JPEG, { contentType: "text/html" }));
});

test("only managers and supervisors can view clock photos", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await uploadBytes(ref(ctx.storage(), "companies/pgs/photos/e1_in.jpg"), JPEG, { contentType: "image/jpeg" });
  });
  await assertSucceeds(getBytes(ref(as("admin").storage(), "companies/pgs/photos/e1_in.jpg")));
  await assertSucceeds(getBytes(ref(as("sup").storage(), "companies/pgs/photos/e1_in.jpg")));
  await assertFails(getBytes(ref(as("officer").storage(), "companies/pgs/photos/e1_in.jpg")));
  await assertFails(getBytes(ref(as("apexAdmin").storage(), "companies/pgs/photos/e1_in.jpg")));
});

// ---------------------------------------------------------------- login-screen branding
test("anyone can look up one company's name and logo, but nobody can list companies or change them", async () => {
  await assertSucceeds(getDoc(doc(anon(), "branding/pgs")));
  await assertFails(getDocs(collection(anon(), "branding")));
  await assertFails(getDocs(collection(db("admin"), "branding")));
  await assertFails(setDoc(doc(db("admin"), "branding/pgs"), { name: "Hacked" }));
});

test("a company's own owner or admin can upload its logo; nobody else can", async () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const path = "branding/pgs/logo-abcdefgh12.png";
  await assertSucceeds(uploadBytes(ref(as("admin").storage(), path), PNG, { contentType: "image/png" }));
  await assertFails(uploadBytes(ref(as("sup").storage(), path), PNG, { contentType: "image/png" }));
  await assertFails(uploadBytes(ref(as("apexAdmin").storage(), path), PNG, { contentType: "image/png" }));
  await assertFails(uploadBytes(ref(as("admin").storage(), "branding/pgs/logo-abcdefgh12.svg"), PNG, { contentType: "image/svg+xml" }));
  await assertSucceeds(getBytes(ref(env.unauthenticatedContext().storage(), path)));
});
