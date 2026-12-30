# Time Clock — start here

Copyright © Eddy Alvarado, Eliezer Jorro & Francisco Vasallo.

This package has two parts:

| Folder | What it is | When |
|---|---|---|
| `current-app-fixes/` | Today's app (v81.12) with the audit fixes: version **v81.13**. Upload two files to Netlify. | **Now.** It protects the app officers use until v2 replaces it. |
| `timeclock-v2/` | The rebuild: one app on its own domain for every company (PGS USA, Apex, future customers). Each company signs in with its own company code and sees its own logo. | After setup and testing. |

---

## Part 1 — Fix the current app (today)

1. Upload `current-app-fixes/index.html` and `current-app-fixes/sw.js` to the current Netlify site (pgsusatimesheet), replacing the old ones. Nothing else changes.
2. In the current Firebase project, add two things:
   - **The rule for punch time records.** In Firestore > Rules, add this inside the `match /databases/{database}/documents { … }` block:
     ```
     match /clockStamps/{id} {
       allow create: if request.auth != null && request.resource.data.serverAt == request.time;
       allow read, update, delete: if false;
     }
     ```
   - **The index.** In Firestore > Indexes > Composite, create one on collection `entries` with fields `officerId` Ascending and `clockIn` Ascending.
3. Change the main admin PIN and every admin PIN, especially if the main one is still 2580.
4. On one phone, check each of these:
   - Clock in, start and end a break, then clock out.
   - Open "My hours".
   - Switch to airplane mode and reopen the app. It should open the time clock, not an error page.

`AUDIT-REPORT.md` explains every problem found and every fix.

**Apex Hub:** leave it as it is. It isn't in real use, so it doesn't get these fixes. Apex joins v2 as its own company, and the Apex Hub site retires then. **Don't upload these files to the Apex Hub site**: they hold PGS's database settings.

## Part 2 — Launch v2

1. **New Firebase project:**
   - Create the project and switch it to Blaze. Add a budget alert.
   - Open Storage once and click "Get started".
2. **Tools.** Install `firebase-tools` and run `firebase login`. Install the Google Cloud CLI and run `gcloud auth login`.
3. **Set up and deploy.** From `timeclock-v2/`, run `bash scripts/setup-v2.sh YOUR_PROJECT_ID`.
   Save the PIN key it prints in your password manager, then delete the file it wrote.
4. **Security tests:** `cd timeclock-v2/tests && npm install && npm run test:emulator`.
5. **Migration dry run for PGS.** It reads the old project only and writes a report. See `timeclock-v2/README.md` section 3.
   **Apex starts fresh**, since Apex Hub holds no real data to move:
   ```
   node scripts/migrate/create-company.mjs --target-key v2-key.json --cid apex --name "Apex Secured Solutions" --owner "Eddy Alvarado" --pin <your PIN>
   ```
   Then add Apex's posts and people in the app. If you'd rather keep what's in Apex Hub, run the migration for it the same way as for PGS instead.
6. **Put the app on its own domain.** Create a new Netlify site from `timeclock-v2/web` and add your custom domain (see `timeclock-v2/README.md` section 4).
   - Each company's admin uploads their logo in Manage > Settings.
   - Officers type the company code once per phone, or open `https://YOUR-DOMAIN/login/?c=pgs`.
7. **Pilot week** at one post (suggested), then switch everyone over on a quiet night.
8. **Store releases** (Android, then iPhone) under your product's own name and icon, then add new companies with `create-company.mjs`.

Send me the test output from step 4 and the PGS report from step 5, and I'll go through them before the pilot.

## What's in `timeclock-v2/`

```
firestore.rules, storage.rules, firestore.indexes.json, firebase.json
functions/          server code: sign-in, clock, pay math (+tests), schedules, time off, admin, timed jobs
web/                the app (Next.js + Tailwind) for Netlify, Android and iPhone (Capacitor)
scripts/setup-v2.sh one-command project setup and deploy
scripts/migrate/    moves PGS and Apex data in; adds new companies
tests/              security-rules tests (run on your computer with the Firebase emulator)
```

The full technical guide is `timeclock-v2/README.md`.
