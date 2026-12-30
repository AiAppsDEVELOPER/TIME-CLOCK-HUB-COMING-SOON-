# Time Clock (PGS USA) — QA & Security Audit

**App audited:** the production `index.html` (v81.12, 10,093 lines, ~782 KB of script), `sw.js`, `manifest.webmanifest`, `_headers`, `_redirects` and `assetlinks.json`
**Date:** Dec 30, 2026
**Delivered with this report:** the patched `index.html` (v81.13) and `sw.js` in this same folder, ready to upload to Netlify.

---

## How this was audited, and what that covers

- **Every function was mapped.** The main script has 434 top-level functions in one block; all of them were listed.
- **The paths that touch time or punches were read line by line:**
  - PIN screens and PIN checks
  - Routing after a PIN
  - The "forgot to clock out" screen
  - The clock screen: GPS, photo and face check
  - Clock-in and clock-out saving
  - Breaks
  - The open-shift lock
  - Automatic clock-out
  - Holiday, PTO and pay-week math
  - Weekly hours grid, admin and officer timesheets
  - ADP export
  - Time-fix and missing-shift forms, and the admin shift editor
  - `dbWrite` (the offline save path)
  - Start-up, roster/post caching, listeners
  - Version check
  - All of `sw.js`
- **The whole script was also swept by tool for these patterns:**
  - Every `${…}` placed into HTML (258 candidates, each checked for escaping)
  - Every `JSON.parse`, `localStorage` and `sessionStorage` call
  - Every `setInterval` and global `addEventListener`
  - Every place a typed date or time is turned into a `Date`
- **Not read line by line:** screens that don't record or calculate time, such as onboarding, the openings board, PDF printing, map search and the client database. Those were covered by the sweeps only.
- **Proven by test, before and after the fix:** the time-zone, daylight-saving and service-worker bugs. The time functions were run with the phone's time zone set to New York, Los Angeles, UTC and Manila; the service worker was run in a simulated offline / slow / error environment (results at the end).

### Summary

| # | Severity | Issue | Fixed in patch? |
|---|---|---|---|
| C1 | **Critical** | Every PIN is downloaded to every phone and checked on the phone; default admin PIN `2580` is hard-coded | Partly (warning + lockout). Real fix = v2 server sign-in |
| C2 | **Critical** | Clock-in/out and break times come from the phone's own clock, so changing the phone's time fakes hours | ✅ |
| C3 | **Critical** | Any phone with a wrong clock can automatically clock out **every** officer company-wide | ✅ |
| C4 | **Critical** | "Saved on this phone" is shown even when the phone can't keep the save; a punch can vanish when the app closes, and a punch the database later refuses fails silently | ✅ |
| C5 | **Critical** | Service worker saves **any** page as the offline app. After one server error, opening the app offline shows that error page | ✅ |
| H1 | High | Breaks are written from the phone's possibly stale copy: they can overwrite breaks or reopen a break on a closed shift | ✅ |
| H2 | High | Every typed date/time (fix request, missing shift, admin edit, "forgot to clock out") is read in the **phone's** time zone | ✅ |
| H3 | High | Pay-week edges, the Sunday→Monday split, holiday hours and day columns follow the **phone's** time zone | ✅ |
| H4 | High | Opening "My hours" downloads **every officer's** punches for the week (privacy + database reads) | ✅ (needs one index) |
| H5 | High | On a weak signal the app shows a blank screen until the network gives up (often 1+ minute) | ✅ |
| M1 | Medium | Times on screen are shown in the phone's time zone, not Eastern | ✅ |
| M2 | Medium | Scheduled end time is off by one hour on the two daylight-saving nights (late/no-show alerts, auto clock-out at "scheduled end") | ✅ |
| M3 | Medium | A 5-second timer is added each time the clock screen opens and never removed | ✅ |
| M4 | Medium | PIN lockout resets when the app is reloaded and never gets longer | ✅ |
| M5 | Medium | CSV downloads can run spreadsheet formulas hidden in names or notes | ✅ |
| M6 | Medium | Three saved lists crash a feature if the saved value isn't a list | ✅ |
| M7 | Medium | CDN scripts are cached as "opaque" responses, which Chrome counts at about 7 MB each against the storage that also holds unsent punches | Recommended only (see below) |

### Checked and found sound

- **Double-taps and impatient refreshes on clock-in are handled well.**
  - A `saving` flag locks the button.
  - The new shift's id is kept in `sessionStorage` for 15 minutes, so a retry after a reload saves over the same shift instead of making a second one.
  - A per-officer lock document is taken in a transaction.
  - The server is asked for open shifts before saving.
- **Clock-out only closes a shift that is still open**, checked inside a transaction (`closeIfOpen`). A closed or fixed shift is never overwritten.
- **Every `JSON.parse` is inside try/catch.** Three callers still assumed the result is a list; that is M6.
- **XSS:** names, notes, reasons and log details are escaped with `esc()` everywhere they go into HTML. The flagged hits were audit-log text, `confirm()` dialogs and notifications, none of which render HTML. No exploitable XSS was found.
- **Floating-point:** times are cut to whole minutes before adding, and totals are shown with `toFixed(2)`. No drift big enough to change a payroll figure was found.
- **assetlinks.json** is valid and served with the right content type. The fingerprints can't be checked from here: compare them with Play Console → App integrity → App signing key certificate (SHA-256). A mismatch shows the browser address bar inside the Android app.
- **`_headers`** don't block any outside API or font. There are no security headers; see the recommendations at the end.

---

## Critical

### C1 — PINs are visible to anyone with the app; default admin PIN

**Where:**
- `index.html` 2113: `adminPin = (v && v.adminPin) || '2580'`
- 2664–2716: `checkPin`
- 1935: `signInAnonymously()`

```js
const extra = admins.find(a=>a.pin===pin);
if(pin===adminPin || extra){ …
const matches = officers.filter(o=>o.pin===pin && !o.unassigned);
```

**How it fails:**

1. Every phone signs in anonymously and downloads the `officers`, `admins` and `settings` records, including every PIN in plain text.
2. Anyone who installs the app (or opens the site in a desktop browser) can read every PIN from the browser's developer tools or the Firestore cache.
3. They can then sign in as any officer, supervisor or admin. That means editing hours, approving their own time fixes, or exporting payroll.
4. If the main admin PIN was never changed, it is `2580`, which is written in the page's source.

**What the patch does (stop-gap):**
- Wrong-PIN lockouts now survive a reload and double each time (see M4).
- An admin who signs in with `2580` is told to change it right away.

**What it can't do:** no change to `index.html` can fix this. With anonymous sign-in, the database can't tell officers apart, so it has to hand every phone everything. The fix is server-side PIN checking, which is Time Clock v2 (PINs hashed on the server, sign-in tokens with roles, rules per role). Until v2 is live:

- Change the main admin PIN and every admin PIN now.
- Make sure the Firestore rules at least block deleting records.

### C2 — Punch times come from the phone's clock

**Where:**
- 3475 `clockIn: new Date().toISOString()`
- 3394 `const outIso = new Date().toISOString();`
- 4632/4633 (break start and end)

**How it fails:**

1. The officer turns off "automatic time" on the phone and sets it 45 minutes early.
2. They clock in at 7:45 AM. The record says 7:00 AM.
3. The GPS and photo checks pass because the officer really is at the post. Nothing on the timesheet looks wrong.
4. The same trick works in reverse at clock-out, and for breaks.

**The fix (applied):**
- The app learns the real time from the web server's `Date` header: at start-up, every 10 minutes, when the app comes back on screen, and right before each punch.
- Punches and breaks use that server-corrected time.
- Each punch also writes a separate `clockStamps/{entryId}_in|out` record. It holds the phone's own time, the time used, the difference in minutes, and the database's own `serverTimestamp()`, so suspected time theft can be checked.
- This record is kept apart from the shift itself, so today's rules on `entries` don't need to change.

```js
let clockOffsetMs = 0, clockVerifiedAt = 0;
function srvNow(){ return Date.now() + clockOffsetMs; }
function srvIso(){ return new Date(srvNow()).toISOString(); }
function clockTrusted(){ return clockVerifiedAt > 0 && Date.now() - clockVerifiedAt < 3600e3; }
async function syncServerClock(){
  if(navigator.onLine===false || !/^https?:$/.test(location.protocol)) return;
  try{
    const t0 = Date.now();
    const r = await fetch('./manifest.webmanifest?clock=' + t0, {method:'HEAD', cache:'no-store'});
    const t1 = Date.now();
    const d = Date.parse(r.headers.get('date') || '');
    if(!isFinite(d) || t1 - t0 > 5000) return;
    clockOffsetMs = Math.round(d + 500 - (t0 + t1)/2);
    clockVerifiedAt = Date.now();
  }catch(e){}
}
async function ensureClockFresh(){
  if(navigator.onLine===false || Date.now() - clockVerifiedAt < 10*60000) return;
  try{ await withTimeout(syncServerClock(), 3000); }catch(e){}
}
// clock-in:  await ensureClockFresh(); … clockIn: srvIso(), …   then stampPunch(newEntry.id, 'in');
// clock-out: await ensureClockFresh(); const outIso = srvIso(); …   then stampPunch(target.id, 'out');
```

**Limit:** if the phone has had no signal since the app opened, the last known offset is used. A clock change made while offline after that can't be detected on the phone. The `serverAt` field in `clockStamps` still shows when the punch really reached the database.

**Database rule to add** (lets the app write the stamps):

```
match /clockStamps/{id} {
  allow create: if request.auth != null && request.resource.data.serverAt == request.time;
  allow read, update, delete: if false;   // read them in the Firebase console
}
```

### C3 — A phone with a wrong clock clocks everyone out

**Where:**
- 2122: every phone listens to **all** open shifts
- 4018–4031 `autoOutTick`, 3987 (uses `Date.now()`)

**How it fails:**

1. Every copy of the app runs the automatic clock-out each minute against the company-wide open-shift list.
2. Suppose one phone's date is a day ahead (a phone that lost its time, or someone testing).
3. That phone decides every open shift is past 16 hours and closes them all, writing clock-out times in the future.
4. Every officer on duty is clocked out, and supervisors get a flood of alerts.

**The fix (applied):**
- The automatic clock-out only runs on a phone whose clock was checked against the server in the last hour.
- All its time comparisons use the server-corrected time.

```js
if(!autoOutOn || !db || (!entriesFresh && Date.now() - APP_STARTED < 120000)) return;
if(!clockTrusted()){ syncServerClock(); return; }
const now = srvNow();
// and in autoCloseShift: srvNow() < Date.parse(cur.clockIn) + autoOutHours*3600e3 … autoOut:{at:srvIso(), …}
```

### C4 — "Saved on this phone" when it isn't, and silent failures

**Where:**
- 1934: `enablePersistence` failure is only logged
- 1231–1253: `dbWrite`

**How it fails:**

1. Firestore's offline storage can fail to start: some iPhone private modes, storage turned off, a full phone.
2. `dbWrite` gives up waiting after 8 seconds and still shows *"Saved on this phone — it will sync"*. It also returns success, so the screen shows the officer clocked in.
3. Without offline storage, that save lives only in memory. If the officer closes the app or the phone kills it, **the punch is gone**.
4. Separately, if the database later **refuses** a delayed clock-in or clock-out (rules, a shift closed elsewhere), the only sign is a 3.6-second toast that the officer has probably stopped looking at.

**The fix (applied):**
- The app records whether offline storage started.
- It asks the browser to keep the app's storage (`navigator.storage.persist()`), so Android doesn't clear unsent punches when space runs low.
- While saves are still waiting, a bar stays on screen. Without offline storage, it tells the officer to keep the app open, and closing the tab asks for confirmation.
- A clock-in, clock-out, photo or break that's refused later shows a red bar that stays until tapped.

```js
if(r==='timeout'){
  pendingWrites++; updatePendingBar();
  showToast(persistenceOn
    ? _t('Saved on this phone — it will sync as soon as the connection is back.')
    : _t('Weak signal — keep the app open until it syncs.'));
  p.then(()=>{}, e=>{
    console.error('delayed write failed', label, e);
    if(quotaBanner(e)) return;
    if(PUNCH_LABELS.has(label)) punchFailedBanner(label, e);
    else showToast('A save could not sync: ' + (e.message||e));
  }).finally(()=>{ pendingWrites = Math.max(0, pendingWrites - 1); updatePendingBar(); });
}
```

```js
try{ await db.enablePersistence({synchronizeTabs:true}); persistenceOn = true; }
catch(e){ persistenceOn = false; console.warn('Offline cache unavailable:', e.code); }
try{ if(navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(()=>{}); }catch(e){}
syncServerClock();
```

**Queue order:** the app has no queue of its own; it relies on Firestore's offline queue. That queue sends one phone's saves **in the order they were made**, so a clock-out can't reach the server before its clock-in.

### C5 — The service worker saves error pages as the app

**Where:** `sw.js` 19–24

```js
if(req.mode === 'navigate'){
  e.respondWith(fetch(req).then(res=>{
    const copy = res.clone(); caches.open(CACHE).then(c=>c.put('./index.html', copy)); return res;
  }).catch(()=>caches.match('./index.html')));
```

**How it fails** (reproduced in the test):

1. Any page the officer opens is saved as the offline copy of the app. That includes `privacy.html`, a Netlify 404, or a 500 error during a deploy.
2. The next time there is no signal, the app opens to that page instead of the time clock.
3. Officers can't clock in until they get a signal again.

**The fix (applied):**
- Only a good (`200`) copy of the app page itself replaces the saved one.
- An error response falls back to the saved app.
- The fix also covers H5, below.

```js
if(req.mode === 'navigate'){
  const path = url.pathname;
  const isApp = path.endsWith('/') || path.endsWith('/index.html');
  const savedKey = isApp ? './index.html' : '.' + path.slice(path.lastIndexOf('/'));
  const net = fetch(req).then(res=>{
    if(isApp && res.ok && res.type === 'basic'){ const copy = res.clone(); caches.open(CACHE).then(c=>c.put('./index.html', copy)); }
    return res;
  });
  e.waitUntil(net.catch(()=>{}));
  e.respondWith(caches.match(savedKey).then(saved=>{
    if(!saved) return net;
    const slow = new Promise(r=> setTimeout(()=> r(saved), 4000));
    return Promise.race([net.then(res=> res.ok ? res : saved), slow]).catch(()=> saved);
  }));
  return;
}
```

**Stale versions after a deploy:** these were already handled well.
- `index.html` and `sw.js` are served with `Cache-Control: no-cache`.
- The worker checks for updates every 30 minutes.
- The page compares `APP_VERSION` with the live file.

The patch bumps both version markers (`v81.13` / `pgs-clock-v81-13`). **Keep bumping both on every deploy.**

---

## High

### H1 — Breaks written from a stale copy

**Where:** 4628–4641 (`breakCard`)

**How it fails:**

1. The break list is rebuilt from **this phone's copy** of the shift and written back whole.
2. If a supervisor fixed a break or closed the shift meanwhile, that change is overwritten.
3. If the shift was closed, `onBreak:true` can be written onto a closed shift.
4. If the phone's copy is behind, ending a break can stamp an end time on a break that had already ended.

**The fix (applied):**
- The change is made inside a transaction that reads the current shift from the server.
- It does nothing if the shift is closed or the break was already started or ended.
- With no signal, it falls back to the old way (the database rules still protect closed shifts).

```js
await ensureClockFresh();
const starting = b.id==='brkStart', nowIso = srvIso();
const apply = list=>{
  list = (list||[]).map(x=>({...x}));
  const last = list[list.length-1];
  if(starting){ if(last && !last.end) return null; list.push({start:nowIso, unpaid:!!account.unpaidBreaks}); }
  else { if(!last || last.end) return null; last.end = nowIso; }
  return {breaks:list, onBreak:starting};
};
const res = navigator.onLine===false ? undefined : await closeIfOpen(entry.id, cur=> apply(cur.breaks), 8000);
let saved = res ? res.patch : null;
if(res===undefined){
  saved = apply(entry.breaks);
  if(!saved || !await dbWrite(()=> col('entries').doc(entry.id).update(saved), 'break')){ b.disabled = false; if(!saved) render(); return; }
} else if(res===null){
  showToast(_t('This shift is closed or the break was already changed. Nothing was saved.'));
  render(); return;
}
// … update local copies, toast, render (unchanged)
```

### H2 — Typed times are read in the phone's time zone

**Where:**
- 2890/2944 (forgot to clock out)
- 4318–4349 (time fix)
- 4453 (missing shift)
- 7808–7814, 7880 (admin shift editor)

```js
const tin = new Date(inD+'T'+inT), tout = new Date(outD+'T'+outT);
```

**How it fails:**

1. `new Date('2026-12-30T07:00')` means 7:00 AM **in the phone's own zone**.
2. An admin fixing hours on a laptop in Central time, or an officer whose phone is set to UTC, saves times that are 1 to 5 hours off.
3. The forms also pre-fill from the device's zone, so the error is invisible on that device. On everyone else's screen, the shift moves.

**The fix (applied):**
- All four forms pre-fill and read back in Eastern time, using the app's existing `companyTime()`.
- Two small helpers were added for this:

```js
function cDatePart(d){ return companyDateOf(new Date(d).getTime()); }
function cTimePart(d){ const v = tzParts(new Date(d)); return pad2((+v.hour)%24) + ':' + v.minute; }
// forms:  const dPart = cDatePart, tPart = cTimePart;
// read:   const tin = companyTime(inD, inT), tout = companyTime(outD, outT);
// editor: next day for overnight = addDays(q('#shInDate').value, 1)  (was a device-time Date + setDate)
```

### H3 — Pay weeks and holiday hours follow the phone's time zone

**Where:**
- `getWeekStart` 1807, `holidayMs` 1372–1376
- `hoursGrid` 7733–7736, `timesheetPage` 9601–9611
- Timesheet fetches 7655 / 9529, ADP export 4666–4677

**How it fails** (reproduced, device set to UTC):

| Check | Correct | Before the fix (UTC device) |
|---|---|---|
| Pay week starts | Mon 12:00 AM ET (05:00 UTC) | Mon 12:00 AM **UTC** (Sun 7 PM ET) |
| Sun 11 PM → Mon 7 AM shift, hours in the ending week | 1 | **0** |
| New Year's overnight (7 PM → 7 AM), holiday hours | 7 | **12** |

A payroll run from a computer outside Eastern time would move Sunday-night hours into the wrong week, change overtime, and over-count holiday hours. That's a wrong paycheck.

**The fix (applied):**
- Week edges are worked out as exact Eastern instants.
- Shifts are put in day columns by their Eastern date.
- Holiday hours walk Eastern calendar days.
- The weekly grid, both timesheet views and the ADP export all use the same rule.

```js
function weekBounds(weekStart, weeks){
  const d0 = dstr(new Date(weekStart));
  return {d0, ws: companyTime(d0, '00:00').getTime(), we: companyTime(addDays(d0, 7*(weeks||1)), '00:00').getTime()};
}
function companyDayIdx(iso, d0){ const ds = companyDateOf(Date.parse(iso)); for(let i=0;i<7;i++) if(addDays(d0, i)===ds) return i; return -1; }

// holidayMs:
if(holSettings().countBy==='start') return holidayName(companyDateOf(a)) ? paid * ((hi - lo) / (b - a)) : 0;
let on = 0;
for(let t = lo; t < hi; ){
  const ds = companyDateOf(t), next = companyTime(addDays(ds, 1), '00:00').getTime();
  if(holidayName(ds)) on += Math.max(0, Math.min(hi, next) - t);
  t = next > t ? next : t + 3600e3;
}
// hoursGrid:      const {ws:gws, we:gwe, d0:gd0} = weekBounds(weekStart);  const dayIdx = iso=> companyDayIdx(iso, gd0);
// timesheetPage:  const {ws, we, d0:wd0} = weekBounds(weekStart);  day = companyDateOf(Date.parse(e.clockIn))===dstr(d)
// fetch ranges:   fetchEntries(new Date(wb.ws - 864e5), new Date(wb.we))     ADP weeks: const {ws, we} = weekBounds(addWeeks(start, w));
```

**Still device-based:** the week *labels* ("Week of Dec 28") use the device's calendar. On a device far from Eastern, near midnight Sunday, the default week shown can be the neighbouring one. The hours inside each week are now right either way.

### H4 — "My hours" downloads everyone's punches

**Where:** 9529 `fetchEntries(...)` then `.filter(e=>e.officerId===officer.id)`

**How it fails:**

1. An officer opens their own hours.
2. The phone downloads every officer's shifts for that week (names, posts, times, GPS).
3. It then hides all but theirs.
4. That's a privacy leak, and with 100+ officers it costs hundreds of database reads per view. That cost is what hit the free daily limit in October.

**The fix (applied):** the officer's view asks the database for their own shifts only. Until the index below exists, it falls back to the old query automatically, so nothing breaks.

```js
async function fetchMyEntries(officerId, from, to){
  try{
    const snap = await col('entries').where('officerId','==',officerId)
      .where('clockIn','>=',from.toISOString()).where('clockIn','<',to.toISOString()).get();
    return snap.docs.map(d=>d.data());
  }catch(e){
    if(e && e.code==='failed-precondition') console.warn('Create the entries (officerId, clockIn) index:', e.message);
    return (await fetchEntries(from, to)).filter(x=> x.officerId===officerId);
  }
}
```

**Create this index:** Firestore → Indexes → Composite → collection `entries`, fields `officerId` Ascending, `clockIn` Ascending.

Related (not changed): line 2122 still sends every phone the list of everyone currently clocked in. That's needed for the shift lock and the duty board today, and goes away with v2's per-role rules.

### H5 — Blank screen on a weak signal

**Where:** `sw.js` navigation handler

**How it fails:** the app page is fetched network-first with no time limit. On "one bar" (connected but nearly nothing gets through) the browser waits for the network to give up, often a minute or more, before it shows the saved copy. The officer sees a white screen at clock-in time.

**The fix (applied):** the saved copy is shown after 4 seconds, while the fresh copy keeps downloading for next time (code in C5). The simulation shows this fallback after exactly 4.0 s.

---

## Medium

**M1 — Times shown in the phone's zone.**
- **Where:** `fmtClock` / `fmtDate` (1796–1797).
- **Problem:** times show in the device's zone, so a UTC phone shows a 7:00 AM punch as 12:00 PM.
- **Fix (applied):** both now use `timeZone: COMPANY_TZ`, matching the forms from H2:
  ```js
  function fmtClock(iso){ return new Date(iso).toLocaleTimeString(LOC(), {hour:'numeric',minute:'2-digit', timeZone:COMPANY_TZ}); }
  function fmtDate(iso){ return new Date(iso).toLocaleDateString(LOC(), {month:'short',day:'numeric', timeZone:COMPANY_TZ}); }
  ```

**M2 — Scheduled end on daylight-saving nights.**
- **Where:** `shiftEndDate` (3894).
- **Problem:** it adds the shift's length to the start time. On Nov 1, 2026, an 11 PM–7 AM shift is 9 real hours, so the computed end was 6 AM (reproduced). That's off by one hour for late/no-show alerts, the "double shift" note, and the automatic clock-out at scheduled end.
- **Fix (applied):** the end is worked out as a wall-clock time, like the start:
  ```js
  function shiftEndDate(sh){
    if(!validShift(sh)) return new Date(NaN);
    return companyTime(hmMin(sh.end) <= hmMin(sh.start) ? addDays(sh.date, 1) : sh.date, sh.end);
  }
  ```

**M3 — Timer leak on the clock screen.**
- **Where:** 3142.
- **Problem:** `setInterval(()=>{ if(document.body.contains(btn)) updateBtn(); }, 5000)` is never cleared. One more is added each time the clock screen opens, and on a post tablet left open for days they pile up and drain the battery.
- **Fix (applied):** the timer is kept in `window._clockBtnTick` and cleared on the next screen change in `stopWatch()`, which now also clears the break timer.

**M4 — PIN lockout reset by reloading.**
- **Where:** 2719.
- **Problem:** the wrong-PIN counter and the 30-second lock live in memory, so pulling down to reload resets them, and the lock never grows.
- **Fix (applied):**
  - The counter and lock are kept on the phone.
  - Each lockout doubles: 30 s, 1 min, 2 min … up to 15 min.
  - A correct PIN resets it.

**M5 — Formulas in CSV downloads.**
- **Where:** `downloadCsv` (5385).
- **Problem:** a name or note starting with `=`, `+`, `-` or `@` runs as a formula when the CSV is opened in Excel or Google Sheets.
- **Fix (applied):** such text cells get a leading `'`. Plain numbers, including negative ones, are left alone.

**M6 — Saved lists that aren't lists.**
- **Where:** `pushMark`, `swapSeen`, `myShiftIds`.
- **Problem:** each parses saved JSON safely but then calls `.filter` / `.includes` without checking it's a list. One bad value (an old version, or a manual edit) crashes that feature.
- **Fix (applied):** each now checks `Array.isArray`.

**M7 — Opaque CDN responses in the cache** (not applied; test first).
- **Problem:** the Firebase and Leaflet `<script>` tags have no `crossorigin` attribute, so the service worker caches them as "opaque" responses. Chrome counts each opaque entry as about 7 MB against the site's storage, which is the same storage that holds unsent punches.
- **Fix:** add `crossorigin="anonymous"` to the five `<script src="https://…">` tags and the Leaflet `<link>`. Both CDNs send the required headers today.
- **Why it isn't applied:** if a CDN ever stopped sending them, the script would fail to load. Try it on a test deploy first.

---

## Recommendations (not in the patch)

1. **Security headers** in `_headers` for `/*`:
   ```
   X-Content-Type-Options: nosniff
   Referrer-Policy: strict-origin-when-cross-origin
   Permissions-Policy: geolocation=(self), camera=(self)
   ```
   Add a Content-Security-Policy only after testing. The app uses inline scripts plus Firebase, Leaflet, map tiles and fonts.
2. **Rules check for C2.** Once the rule above is in place, compare `clockStamps.offsetMin` weekly. A non-zero offset that keeps showing up for the same officer is worth a conversation.
3. **Move to v2** for C1 and the company-wide open-shift list (H4 related). Neither can be fully fixed inside a single-file app with anonymous sign-in.

---

## Verification results

**Time functions after the fix**, run with the phone's zone set to New York, Los Angeles, UTC and Manila. All 8 checks pass in every zone:
- Overnight shift end on the Nov 1 clock change
- Week start and end at Mon 12:00 AM ET
- Sunday-night split (1 hour in the ending week)
- New Year's overnight holiday hours (7)
- Eastern day column for 11:30 PM Sunday
- Form pre-fill and read-back of 23:30 ET

**The same checks on the original code:**

```
[America/New_York] shiftEnd on DST night: 11:00Z   (correct 12:00Z)   ← M2 on every device
[UTC] pay week starts: 2026-12-28T00:00Z            (correct 05:00Z)   ← H3
[UTC] Sunday 11PM-7AM ET hours in this week: 0      (correct 1)        ← H3
[UTC] New Year overnight holiday hours: 12          (correct 7)        ← H3
```

**Service worker simulation:**

| Case | Original | Patched |
|---|---|---|
| After opening privacy.html, offline app shows | **privacy page** | the app |
| Server error (500) during a deploy | error page, **saved as the app** | saved app |
| Offline afterwards | **error page** | the app |
| Weak signal (8-second response) | blank for 8 s | saved app at 4.0 s, fresh copy saved |
| Normal | new version | new version |

**Syntax:** the patched main script and `sw.js` both parse cleanly (`node --check`).

**Not verified here:**
- **Live Firebase behaviour.** I couldn't connect to your project, so the break transaction, the stamps and the fallback query weren't run against a real database.
- **Real phones.**

Before deploying to everyone, use the checklist below.

## Deploy checklist

1. Upload the patched `index.html` and `sw.js` to Netlify. Nothing else changes.
2. Add the `clockStamps` rule (C2) and the `entries (officerId, clockIn)` index (H4).
3. On one phone:
   - Clock in.
   - Start and end a break.
   - Clock out.
   - Open "My hours".
   - Put the phone in airplane mode, reopen the app, and confirm it opens the time clock.
4. Set a test phone's clock 30 minutes ahead and clock in. The shift should show the real time, and `clockStamps` should show `offsetMin: -30`.
5. Change the main admin PIN if it's still `2580`.
