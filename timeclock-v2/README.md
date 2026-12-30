# Time Clock v2

One app for every security company: PGS USA, Apex, and future customers. Officers clock in
with their PIN, GPS and a photo. Supervisors build schedules and approve requests from their
phones. Admins run timesheets and export hours for ADP.

Copyright © Eddy Alvarado, Eliezer Jorro & Francisco Vasallo.

```
timeclock-v2/
├─ firestore.rules            who can read what (apps can't write anything)
├─ storage.rules              clock photos
├─ firestore.indexes.json
├─ firebase.json, .firebaserc
├─ functions/                 server code: every write goes through here
│  └─ src/
│     ├─ auth/                PIN sign-in, session refresh, set PIN
│     ├─ clock/               clock in/out, breaks, geofence, photos
│     ├─ pay/                 pay math (+ tests), timesheets, fixes, pay weeks, ADP export
│     ├─ schedule/            master schedule, shifts, open shifts, swaps
│     ├─ timeoff/             time off and PTO
│     ├─ admin/               people, posts, settings, holidays, inspections, hiring, alerts
│     ├─ jobs/                auto clock-out, no-shows, pay-week records, photo cleanup, backups
│     └─ lib/                 shared: roles, checks, time zones, rate limits, audit log
├─ scripts/migrate/           moves today's data in; adds new companies
└─ web/                       the app (Next.js + Tailwind), for Netlify and the Android/iOS apps
```

## How it works

- **Sign-in.** An officer types the same PIN they use today. The server finds who it belongs to and
  returns a sign-in token carrying company, role and posts. PINs are never stored, only a keyed
  hash of each one. After 10 wrong PINs from one phone or network there's a 15-minute wait, and
  100 wrong PINs company-wide in an hour alerts managers.
- **Apps only read.** Firestore rules let each person read only their company, and within it only
  what their role allows. Clock-ins, edits, approvals and schedules all go through Cloud Functions,
  which check the PIN, geofence, server time and pay rules. Old app copies can no longer overwrite
  fixed shifts.
- **Clock in.** GPS must be inside the post's fence; the phone's own GPS error counts toward the
  fence, but only up to 75 m. A photo is required if the post says so. The server time is used.
  No signal: the punch is saved on the phone with its real time and sent later (up to 12 hours),
  marked "offline" for review.
- **One open shift per person**, enforced in a transaction.
- **Auto clock-out** after 16 hours (a company setting). It only closes shifts that are still open;
  closed or fixed shifts are never touched.
- **Pay math** (`functions/src/pay/payCalc.ts`, 8 tests):
  - The week runs Monday 12 AM to the next Monday in the company's time zone. Sunday-night hours
    after midnight go to the next week.
  - Unpaid breaks are taken out.
  - Holiday hours are separate and don't count toward the 40.
  - Overtime comes only after 40 regular hours.
  - Daylight-saving nights count the real hours worked.
- **Pay weeks:** open → locked → exported. Locked weeks can't be edited until an admin reopens one,
  with a reason. Every change is written to the audit log.

---

## 1. Create the Firebase project (once)

### Quick way (recommended)

Only three steps need the Firebase console. The script does the rest.

1. Create the project in the Firebase console and switch it to the **Blaze** plan.
   Add a budget alert (Google Cloud console > Billing > Budgets).
2. Open **Storage** in the console and click **Get started** once.
3. Install the tools and sign in: `npm install -g firebase-tools`, then `firebase login`.
   Install the Google Cloud CLI, then run `gcloud auth login`.

Then, from this folder:

```
bash scripts/setup-v2.sh YOUR_PROJECT_ID
```

The script does steps 2–10 below:
- turns on the Google services v2 needs
- creates the Firestore database
- grants the token permission
- creates the backups bucket
- sets the TTL clean-up
- creates the PIN key (saved once to `pin-pepper-<project>.txt`; put it in your password manager and delete the file)
- turns App Check off until the apps are registered
- runs the pay tests and deploys
- writes `web/.env.local`

It's safe to run again; it never changes an existing PIN key.

### Security-rules tests

This needs Java and `firebase-tools` installed:

```
cd tests && npm install && npm run test:emulator
```

The tests check, for every role:
- nobody can write from an app
- PIN records are unreadable
- other companies are walled off
- officers see only their own data
- supervisors see only their posts
- clock photos are protected

### By hand (what the script does)

1. In the Firebase console, create a new project and switch it to the **Blaze** plan. Add a budget
   alert in Google Cloud console > Billing > Budgets.
2. Put the project id in `.firebaserc`.
3. **Firestore:** create the database in Native mode, location `us-east1`.
4. **Storage:** create the default bucket.
5. **Authentication:** click Get started. No providers need to be turned on.
6. **Let the functions create sign-in tokens.** In Google Cloud console > IAM, give
   `PROJECT_NUMBER-compute@developer.gserviceaccount.com` the role **Service Account Token Creator**.
   Without it, sign-in fails with "iam.serviceAccounts.signBlob denied".
7. **PIN secret.** Create it once and never change it, because every PIN depends on it:
   ```
   openssl rand -hex 32                     # copy the output somewhere safe (password manager)
   firebase functions:secrets:set PIN_PEPPER
   ```
8. **Backups bucket:** create a Cloud Storage bucket named `PROJECT_ID-backups`, same region.
9. **TTL clean-up:** Firestore > TTL policies > collection `rateLimits`, field `expiresAt`.
10. **App Check:** register the web app (reCAPTCHA Enterprise), Android (Play Integrity) and iOS
    (App Attest). **Until the apps send App Check tokens**, create `functions/.env` with
    `APP_CHECK=off`, or every call will be refused. Remove that line once App Check works.

## 2. Deploy the server

```
cd functions && npm install && npm test && cd ..
firebase deploy --only firestore,storage,functions
```

Indexes take a few minutes to build after the first deploy.

## 3. Move today's data in (PGS USA and Apex Hub)

You need a service-account key for each project (Firebase console > Project settings > Service
accounts > Generate new private key). Keep the keys private and delete them when you're done.

```
cd scripts/migrate && npm install
export PIN_PEPPER=...            # the same value as step 1.7

# 1) Dry run: reads only, writes nothing, makes report-pgs-dryrun.json
node migrate.mjs --source-key pgs-old-key.json --target-key v2-key.json --cid pgs --name "PGS USA"
node migrate.mjs --source-key apex-old-key.json --target-key v2-key.json --cid apex --name "Apex Secured Solutions"
```

Check each report before going further:

- **pinConflicts:** two people with the same PIN. The first keeps it; the other needs a new PIN.
- **usersWithoutPin:** people who need a PIN set in v2 (People > PIN).
- **postsWithoutLocation:** set these in Posts before anyone can clock in there.
- **openShifts:** officers currently clocked in.
- **lastWeekHours:** last week's hours per officer. Compare with today's app.
- **warnings:** anything that couldn't be moved, and why.

Then, on cutover night:

```
node migrate.mjs ... --cid pgs  --name "PGS USA" --write
node migrate.mjs ... --cid apex --name "Apex Secured Solutions" --write
```

- The old projects are only read, never changed. Keep them read-only for 30 days.
- Running `--write` again brings over anything new, but **don't run it after officers start using
  v2**: it would overwrite their v2 changes.
- People sign in with company code `pgs` or `apex` and their current PIN. The main admin PIN from
  today's settings becomes the company **owner**.
- Old base64 photos are moved to Cloud Storage. Add `--skip-photos` for a quick trial run.

New customers later:

```
node create-company.mjs --target-key v2-key.json --cid acme --name "Acme Security" --owner "Jane Doe" --pin 482915
```

## 4. The app (web, Android, iOS)

```
cd web
cp .env.example .env.local       # fill in the web app config from Firebase console
npm install
npm run dev                      # http://localhost:3000
npm run build                    # static site in web/out
```

- **Netlify (one site for every company, on your own domain):**
  - Create a new Netlify site from the `web` folder. `netlify.toml` is included.
  - Add the `NEXT_PUBLIC_*` values as environment variables.
  - Under Domain management, add your custom domain. Netlify sets up HTTPS by itself.
  - In Firebase console > App Check > the web app's reCAPTCHA key, add that domain too.
- **Company codes and logos:**
  - Every company signs in on the same site. The first time on a phone, an officer types the company code (`pgs`, `apex`, …). That company's logo and name appear, and the phone remembers the code from then on.
  - A link like `https://YOUR-DOMAIN/login/?c=pgs` fills the code in for them. You can put it in a text message or a QR code at the post.
  - The code is chosen when the company is created (`create-company.mjs --cid …`).
  - Each company's owner or admin uploads their logo in **Manage > Settings > Company logo**. Logos are public (they show before sign-in); nothing else about a company is.
  - The app's own icon and name, on the home screen and in the stores, are still the old PGS Time Clock ones in `web/public/` and `capacitor.config.ts`. Replace them with your product's icon and name before selling.
- **Android / iOS** (Capacitor):
  ```
  npx cap add android && npx cap add ios      # first time only
  npm run cap:sync
  npm run cap:android                         # opens Android Studio
  npm run cap:ios                             # opens Xcode (needs a Mac)
  ```
  - Change `appId` in `capacitor.config.ts` to your store id first. Your current Play listing uses
    a web wrapper (assetlinks.json), so this is a new native build.
  - Add the location and camera permission text. On iOS, that's `NSLocationWhenInUseUsageDescription`
    and `NSCameraUsageDescription` in Info.plist.
  - Add `google-services.json` (Android) and `GoogleService-Info.plist` (iOS) for push notifications.
  - App Check inside the phone apps needs a native provider, such as the
    `@capacitor-firebase/app-check` plugin. reCAPTCHA doesn't run inside the app. Keep
    `APP_CHECK=off` until that's added.

### Screens

| Who | Screens |
|---|---|
| Everyone | PIN sign-in, **Clock** (nearest post, distance, photo, breaks, offline saving), **My shifts** (this week's hours, fix my times / missing shift, schedule, open shifts, swaps, time off + PTO, messages) |
| Supervisors | **Manage**: Today (on duty, not in yet, alerts), Timesheets (edit with reason), Approvals (fixes, time off, pickups, swaps), Schedule (master schedule + fill weeks, add/edit/cancel shifts), People (set PIN, remove from post with reason), **Inspect** |
| Admins / owner | All of the above, plus lock/reopen pay weeks, **Export for ADP**, add/edit people and access, assign posts, Posts (geofence from "use my location"), Settings (company, pay rules, holidays, job openings, onboarding) |

Officers on a shared phone are signed out 5 minutes after their last tap, or when they press Done
after clocking.

## Checked so far

- Server code type-checks. All 8 pay-math tests pass: 40-hour week, overtime, Sunday split, holiday
  hours by hours and by shift start, paid vs unpaid breaks, daylight-saving night.
- The web app builds as a static site.
- Migration time math (week boundaries, daylight saving, holiday dates) was checked against known
  dates.

## Not tested yet: please do this before go-live

- Security rules and functions against the Firebase emulator. It couldn't be downloaded in the
  build environment. Run `firebase emulators:start` and try every role.
- The migration on your real data: do the dry runs above and read the reports.
- The screens on real phones, including camera, GPS and push notifications.
