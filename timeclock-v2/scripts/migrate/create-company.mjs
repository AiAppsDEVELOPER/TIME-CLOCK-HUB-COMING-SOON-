#!/usr/bin/env node
/**
 * Adds a brand-new company (a future customer) with its first owner.
 *
 *   PIN_PEPPER=... node create-company.mjs --target-key v2-project-key.json \
 *     --cid acme --name "Acme Security" --owner "Jane Doe" --pin 482915
 *
 * Everything else (posts, people, schedules) is then set up in the app.
 */
import { Timestamp } from "firebase-admin/firestore";
import { args, openProject, pinKey } from "./lib.mjs";

const a = args(process.argv);
for (const k of ["target-key", "cid", "name", "owner", "pin"]) if (!a[k]) { console.error(`Missing --${k}`); process.exit(1); }
const PEPPER = process.env.PIN_PEPPER;
if (!PEPPER || PEPPER.length < 32) { console.error("Set PIN_PEPPER first."); process.exit(1); }
if (!/^[a-z0-9-]{2,32}$/.test(a.cid)) { console.error("--cid must be a short lowercase code"); process.exit(1); }
if (!/^\d{4,8}$/.test(String(a.pin))) { console.error("--pin must be 4 to 8 digits"); process.exit(1); }

const { db } = openProject("target", a["target-key"]);
const co = db.doc(`companies/${a.cid}`);
if ((await co.get()).exists) { console.error(`Company ${a.cid} already exists.`); process.exit(1); }

const uid = `${a.cid}_owner`;
const key = pinKey(a.cid, String(a.pin), PEPPER);
const batch = db.batch();
batch.set(co, { name: a.name, status: "active", timezone: a.tz || "America/New_York", createdAt: Timestamp.now() });
batch.set(db.doc(`companies/${a.cid}/users/${uid}`), { name: a.owner, role: "owner", status: "active", postIds: [], openEntryId: null, createdAt: Timestamp.now() });
batch.set(db.doc(`branding/${a.cid}`), { name: a.name, logoUrl: null, updatedAt: Timestamp.now() });
batch.set(db.doc(`pinIndex/${key}`), { cid: a.cid, uid });
batch.set(db.doc(`pinRefs/${uid}`), { cid: a.cid, key });
await batch.commit();
console.log(`Created ${a.name}. Company code: ${a.cid}. ${a.owner} signs in with that code and their PIN, then uploads the logo in Settings.`);
process.exit(0);
