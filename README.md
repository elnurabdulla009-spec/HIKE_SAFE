# HIKE SAFE

**Explore more. Return safely.**

HIKE SAFE is a mobile app for hikers in the Almaty mountains. Before a hike, the hiker records the route, the planned return time and a trusted contact. If the hiker does not come back on time, or the phone sees signs of trouble, the contact gets a message.

> Student project for the *Sustain System* course. It is **not** an emergency service: it does not contact 112, and alert delivery is not guaranteed.

## Status

| Stage | Scope | State |
|---|---|---|
| 1 | Risk engine, incident rules, database schema + Row Level Security, app skeleton | ✅ done |
| 2 | Sign-in, trusted contacts, hike plan form (backend: `realApi` ✅, screens ⏳) | ⏳ in progress |
| 3 | Real background GPS → local SQLite → offline sync queue | |
| 4 | Live risk screen, manual SOS, finish hike | |
| 5 | Server: overdue check every minute + Telegram alert to contact | ✅ deployed 2026-12-20 (bot `@hikesafe_almaty_bot`, cron every minute) |
| 6 | Real-device field tests (battery, GPS gaps), store builds | |

## Safety rules

These are the rules the project was defended on. Each one is enforced in code and covered by tests.

| Rule | Where it is enforced |
|---|---|
| **Unknown is not stationary.** Missing or stale GPS gives `UNKNOWN`, never "stopped". | `src/domain/risk.ts` → `movementFor()` |
| **One hike. One incident.** Repeated signals update the same incident. | `src/domain/incident.ts` + `UNIQUE(hike_id)` in the database |
| **Resolved means resolved.** A closed hike or incident never escalates again. | engine + incident logic + database trigger |
| **A queue is not a rescue.** "Queued" is never shown as "delivered". | `advanceDelivery()`; only the server can set `contact_notified_at` |
| **Local first.** Every record is written on the phone first and synced later. | device-generated IDs → idempotent upserts |

All risk thresholds in `THRESHOLDS` are **preliminary assumptions**. Field testing has to measure false alarms and missed incidents, and the thresholds must be revised from those results.

## Architecture

```
Phone (Expo / React Native)          Supabase                         Trusted contact
┌───────────────────────────┐        ┌──────────────────────────┐     ┌──────────────┐
│ GPS → SQLite (local)      │  sync  │ Auth                     │     │ Telegram/SMS │
│ Risk engine (pure TS)     │ ─────▶ │ Postgres + RLS           │ ──▶ │ "Elnur was   │
│ Offline queue             │        │ pg_cron: overdue check   │     │  due at 19:00"│
└───────────────────────────┘        └──────────────────────────┘     └──────────────┘
```

The server exists for one reason: **if the phone is dead or offline, it cannot send anything**. The server still knows the planned return time, so it can raise the alarm on the phone's behalf.

## Project structure

```
app/                     screens (expo-router)
src/domain/              safety logic: pure TypeScript, no React, fully tested
  risk.ts                  risk engine (+ route progress / projected lateness)
  route.ts elevation.ts    route geometry, Naismith estimate, elevation profile
  weather.ts               forecast → warnings for the hours of a hike
  simulation.ts            demo world → GPS history (mock backend + Simulator only)
  riskSeries.ts            risk over time (charts)
src/data/trails.ts       7 real Almaty hiking trails from OpenStreetMap (+ elevations, RU/KK names)
src/data/openMeteo.ts    free forecast + elevation API (no key)
src/i18n/                English / Russian / Kazakh texts (`useI18n()`)
src/server/              Telegram webhook + notify job (copied into supabase/functions/_shared)
src/components/map/      route map: one MapLibre page, iframe on web, WebView on iOS/Android
src/lib/supabase.ts      backend client
src/lib/locationTask.ts  background GPS task (expo-location + expo-task-manager), battery-aware
src/data/local/          on-device SQLite: schema, GPS fixes, local hikes + SOS requests, tracking state
src/data/realApiCore.ts  real backend logic (local first), no Expo imports, tested in node; realApi.ts wires it
index.js                 entry: phone storage + background GPS task, then expo-router
supabase/migrations/     database schema, RLS policies, triggers, overdue function
supabase/tests/          database security tests (run on plain Postgres)
```

## Setup (macOS)

```bash
# 1. Install dependencies (expo install picks versions that match the SDK)
npm install expo
npx expo install expo-router expo-linking expo-constants expo-status-bar \
  react-native-safe-area-context react-native-screens \
  expo-location expo-task-manager expo-sqlite expo-battery \
  @supabase/supabase-js @react-native-async-storage/async-storage react-native-url-polyfill
npm install -D typescript @types/react @types/node

# 2. Backend
cp .env.example .env     # then paste URL + anon key from your Supabase project
```

To set up Supabase, create a free project at supabase.com. Open **SQL Editor** and run `supabase/migrations/20261108000000_init.sql`. Then enable the **pg_cron** extension (Database → Extensions) and run:

```sql
select cron.schedule('escalate-overdue', '* * * * *', $$select public.escalate_overdue_hikes()$$);
```

```bash
# 3. Run
npm test          # risk engine tests (22)
npx expo start    # opens the app
```

Background GPS does not work in Expo Go. From stage 3 on, you need a development build: `npx expo run:ios` or `npx expo run:android`.

## Using the real backend (Supabase)

By default the app runs on the **mock** backend (`src/data/mockApi.ts`), so nobody needs a server to build screens.
To use Supabase:

1. Run both migrations in the Supabase **SQL Editor**, in order:
   - `supabase/migrations/20261108000000_init.sql`: tables, RLS, triggers, overdue function
   - `supabase/migrations/20261108000100_grants.sql`: explicit privileges (least privilege)
2. Enable **pg_cron** (Database → Extensions) and schedule the overdue check:
   ```sql
   select cron.schedule('escalate-overdue', '* * * * *', $$select public.escalate_overdue_hikes()$$);
   ```
3. Make sign-in emails contain a **6-digit code** instead of only a link.
   Go to **Authentication → Emails → Templates → Magic Link** and put `{{ .Token }}` in the body, for example:
   ```html
   <h2>Your HIKE SAFE code</h2>
   <p>Enter this code in the app: <strong>{{ .Token }}</strong></p>
   <p>If you did not request it, ignore this email.</p>
   ```
   The built-in email sender has a low hourly limit. That is fine for development; production needs custom SMTP.
4. In `.env` set the URL and publishable key, plus `EXPO_PUBLIC_API=real`. Then restart `npx expo start`.

What is real in stage 2: email-code sign-in, trusted contacts, starting and finishing hikes, live risk status computed from
server GPS points, and SOS that creates the single incident for the hike. Not yet: background GPS, offline queue,
and notifying the contact (stages 3 and 5).

## Real backend on an Android phone (stage 1)

The web demo on GitHub Pages always stays on the mock (`npm run export:web` ignores `.env`). The phone app uses the
real Supabase backend: `npm run start:real` for Expo Go now, and the APK build profile later (stage 3).

### Sign-in email with a 6-digit code (custom SMTP, once)

Supabase's built-in sender only sends a link and very few emails per hour. A project Gmail fixes both.
Only the project owner does this. The app password is typed **only** into the Supabase dashboard, never into chats or Git.

1. Create the project Gmail (e.g. `hikesafe.almaty@gmail.com`). Google Account → **Security** →
   turn on **2-Step Verification**. Then open <https://myaccount.google.com/apppasswords>, create an app
   password named `Supabase`, and copy the 16 letters (keep it in a password manager).
2. Supabase dashboard → **Authentication → Emails → SMTP Settings** → *Enable custom SMTP*:
   | Field | Value |
   |---|---|
   | Sender email | the project Gmail |
   | Sender name | `HIKE SAFE` |
   | Host | `smtp.gmail.com` |
   | Port | `465` |
   | Username | the project Gmail |
   | Password | the 16-letter app password (no spaces) |
3. **Authentication → Sign In / Providers → Email**: turn **Confirm email** **OFF**.
   Why: with it ON, a brand-new email gets the *Confirm signup* email, and on our project that kept arriving as the
   default email with a link even after the template was edited, so a new user had no code to type. With it OFF,
   new and returning users both get the *Magic Link* email (called *Magic link or OTP* in newer dashboards).
   This is still safe: typing the 6-digit code from that email proves the person owns the address.
   On the same page: *Email OTP Length* = `6` (the app field takes 6 digits), *Email OTP Expiration* = `3600`.
4. **Authentication → Emails → Templates → Magic Link**: put `{{ .Token }}` into the body (this is the code):
   ```html
   <h2>Your HIKE SAFE code</h2>
   <p>Enter this code in the app: <strong>{{ .Token }}</strong></p>
   <p>It works for 1 hour. If you did not request it, ignore this email.</p>
   ```
   Putting the same text into *Confirm signup* does no harm, but with Confirm email OFF it is not used.
5. **Authentication → Rate Limits**: *emails per hour* = `30` is enough for the team and the field test.

If the email does not come: the app shows an error and Supabase **Logs → Auth** says
*Error sending confirmation email* (HTTP 500) → the Gmail app password is wrong or was revoked: make a new one (step 1)
and type it into SMTP Settings again. If an email arrives with a link and no code, check step 3 (Confirm email OFF)
and the *Magic Link* template (step 4).

### Check it on a phone (Expo Go)

```bash
npm run start:real
```

Install **Expo Go** from the Play Store, keep the phone on the same Wi-Fi as the Mac, scan the QR code.
Sign in with a real email (a new one works too), enter the 6-digit code from the email, add a trusted contact, start and finish a hike.
In Supabase **Table Editor**, `trusted_contacts` and `hikes` now have rows with your `user_id`.
Row Level Security means a second account sees none of them (checked automatically by `supabase/tests/rls_test.sql`).

## Android app (APK) with EAS Build (stage 3)

The phone app is an APK file built in Expo's cloud (free tier, no Android Studio needed). It uses the **real**
backend (`EXPO_PUBLIC_API=real` in the `preview` profile of `eas.json`). The web demo stays on the mock.

The app can never call or text by itself: `app.json` blocks `CALL_PHONE`, `SEND_SMS`, `READ_SMS`, `READ_CONTACTS`
and other permissions it does not need. It asks only for location (and notifications for the tracking notice).

### Once (project owner)

1. Create a free account at <https://expo.dev/signup>.
2. In the project folder:
   ```bash
   npx eas-cli@latest login
   ```
   ```bash
   npx eas-cli@latest init
   ```
   `init` adds the project id to `app.json` (`extra.eas.projectId`). That id is not a secret: commit it.
3. expo.dev → the `hike-safe` project → **Environment variables** → add for the **preview** environment
   (visibility *Plain text*; both are public by design, RLS protects the data):
   `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, and later `EXPO_PUBLIC_TELEGRAM_BOT`.
   Never add the service_role key, SMTP or bot passwords here.

### Build

```bash
npx eas-cli@latest build --platform android --profile preview
```

The first time it asks *Generate a new Android Keystore?* → **Yes**. Expo keeps the signing key on its servers,
so it is never in Git or on a laptop. Keep using the same key: a phone installs an update over the old app
(and keeps its data) only when both are signed with the same key. The build takes about 10–30 min (free queue).

### Install and share

- The build page on expo.dev has an **Install** button and a QR code. Open it on the Android phone, download the
  `.apk`, allow *Install unknown apps* for the browser when Android asks, then **Install**. If Play Protect says
  "unrecognised developer", choose **More details → Install anyway** (our APK is not in the Play Store).
- To share with teammates, send them the build page link or the `.apk` file itself (e.g. in Telegram).
- On the first start allow location ("While using the app"; for screen-off tracking later: "Allow all the time")
  and notifications.
- A new build installs over the old one. Uninstalling the app deletes the data stored on the phone.

## Background GPS on the phone (stage 4)

During a hike the app records GPS **with the screen off**. Android shows a permanent notification
"HIKE SAFE is recording your hike" the whole time (required for a background location service, and honest:
the hiker always sees it). Recording stops with "I'm back safe". Nobody is tracked outside a hike.

- `index.js` (the app entry) defines the background task before anything renders: Android may start the app
  without a screen just to deliver locations. `src/lib/locationTask.ts` stores every batch in the phone's
  **SQLite** (`src/data/local/`), so the track survives app restarts and needs no internet.
- `realApi` evaluates the risk from the fixes ON THE PHONE (local first), plus any the server already has.
  The battery level the task saw feeds the risk engine (`LOW_BATTERY`).
- **Battery-aware** (`src/domain/tracking.ts`, preliminary): a fix every 1 min; ≤ 40 % battery every 2 min;
  ≤ 20 % every 3 min. Every interval stays far below the 10-min "GPS lost" threshold (unit-tested).
  The profile is set when the hike starts and re-checked whenever the app is open.
  There is no distance filter, so a resting hiker keeps getting fixes and is never "location unknown" just for resting.
- Permissions: location "While using the app", then **"Allow all the time"** (Android opens Settings for it).
  The plan screen explains this before Android asks. Without it the hike does not start (and nothing is created).
- Expo Go cannot record in the background: there the app records only while it is open (for quick tests).
  The web demo records nothing (`*.web.ts` stubs). Phones also keep the language and other settings across
  restarts (`src/lib/nativeStorage.ts`, SQLite key/value store).
- The fixes are uploaded to Supabase (stage 5): see "Without network (stage 5)" and "GPS retention".

### How to test it

**Emulator with fake GPS** (Android Studio → Device Manager → a Pixel with Google Play): drag the APK onto the
emulator window to install it. Start a hike, then in the emulator's **⋯ → Location → Routes** pick two points
and press *Play route* (speed 1×). Press the power button (screen off) for 10 min, then open the app: the
live map shows the route as a continuous line.

**Real walk, 30 minutes** (the "Done" test): install the APK, start a hike, allow "all the time", lock the screen,
put the phone in a pocket and walk 30 min. Open the app: the track on the live map must have no gaps
longer than a few minutes, and the GPS state must be "GPS signal OK". Note the battery level before and after.
Xiaomi / Redmi / Huawei / Samsung phones may kill background apps: Settings → Apps → HIKE SAFE → Battery →
**No restrictions** (and on Xiaomi also *Autostart*). Write down which phones needed this.
The app says this itself (`src/components/BatteryTip.tsx`): on the plan screen before the start, and on the live
screen when GPS goes quiet, with a button that opens the app's settings page.

## Without network (stage 5)

In the mountains there is often no network. The live screen and its **SOS / Call 112 / SMS** buttons must still open.

- Every hike is also kept on the phone (SQLite `local_hikes`). The home and live screens show the phone's copy
  **at once**, then ask the server (at most 8 s per attempt). Without an answer the screen says it is offline.
- **SOS without network** is stored on the phone first (its own table `sos_requests`, one atomic write, so a slow
  refresh can never erase it). The screen says "SOS is saved on this phone … your contact has NOT been told yet"
  and still shows Call 112 / Call / SMS. When the server answers again, the SOS is uploaded with the same
  incident id (never a second incident) and the request is deleted only once the server has it.
- Offline after the 1-hour sign-in token expired, the app still opens: it remembers who was signed in on this
  phone. Server requests still need a valid token (RLS), and nothing is concluded from the server then.
- The rules are pure TypeScript (`src/domain/localFirst.ts`); the whole real-backend logic
  (`src/data/realApiCore.ts`, no Expo imports) is tested in node against a fake server that is online,
  offline or hanging (`realApiCore.test.ts`). `realApi.ts` only wires the phone's parts.

- **GPS fixes** recorded without network wait on the phone and are uploaded when the server answers again
  (by the live screen, and about once a minute by the background GPS task, also with the screen off). Each fix
  keeps the id the phone gave it, so an upload that is repeated never creates duplicates. The live screen counts
  what the server does not have yet ("queued").
- **"I'm back safe" without network** stops GPS and closes the hike on the phone at once. The server is told the
  next time the app is opened with network (the last fixes first). Until then the home screen warns: the server does not know
  yet, so the contact may still get an overdue alert; tell your contact yourself.

**Test on a phone:** start a hike online, turn on airplane mode, close the app completely, open it again: the
live screen appears within a few seconds. Hold SOS 3 s → confirm → "saved on this phone", three buttons.
Turn airplane mode off: within about a minute the screen says SOS is active (sent to the server).

## Field test and defense

- `docs/field-test.md`: short checklist for the Android field test (Kazakh).
- `docs/defense-demo.md`: demo plan for the defense, with fallbacks when there is no network (Kazakh).

## GPS retention (privacy)

Location history is sensitive, so it is kept for **30 days** (`src/domain/retention.ts`), on the server and on
the phone. Never deleted while the hike is still active, while its incident is OPEN on the server, or while the
phone still has something for the server (SOS, "I'm back safe").

- Phone: once per app start, old fixes and old closed hikes are deleted from SQLite.
- Server: migration `20261220000000_gps_retention.sql` adds `purge_old_location_points()` (only the server may
  run it). Run the migration in the SQL Editor, then schedule it once a day:

```sql
select cron.schedule('purge-old-gps', '17 3 * * *', $$select public.purge_old_location_points()$$);
```

## Testing the database rules

The database rules can be tested on any local PostgreSQL 15+ (no Supabase needed):

```bash
createdb hikesafe_test
psql -d hikesafe_test -f supabase/tests/auth_stub.sql \
     -f supabase/migrations/20261108000000_init.sql \
     -f supabase/migrations/20261128000000_telegram_alerts.sql \
     -f supabase/tests/rls_test.sql
```

The tests check these cases:
- another user cannot read or write your hikes, GPS points, contacts or incidents;
- a second incident cannot be opened for the same hike;
- a closed hike or incident cannot be re-opened;
- the phone cannot fake a server incident or claim the contact was notified;
- GPS history is append-only;
- the overdue check fires exactly once.

## Route map

The plan screen shows our own calm map style (MapLibre GL + OpenFreeMap vector tiles + hillshade from open elevation
tiles, no API keys; credits behind an "i"). The hiker picks one of 7 real Almaty trails
(chips or tap on the line) or draws an own route by tapping points. The route is saved with the hike, so the risk
engine can detect `ROUTE_DEVIATION` / `SEVERE_DEVIATION` (before, every hike had an empty route and deviation could
never fire). The live screen shows the route, the GPS track and the position; when GPS is lost the dot turns grey and
says "Last known HH:MM" (rule 01). The contact message links to the last saved position on openstreetmap.org.

- Trails: `src/data/trails.ts` (OSM relation ids inside; © OpenStreetMap contributors, ODbL). Ascent and highest
  point are estimates from a 90 m elevation model; the suggested time uses Naismith's rule.
- **The map works without internet** for Almaty and the mountains: see "Offline map" below.
- The map is one HTML page (`mapPage.ts`): `MapFrame.web.tsx` puts it in an iframe, `MapFrame.tsx` in a
  `react-native-webview` (works in Expo Go). Test the map on the web and you test the phone logic too.
- Touch: while a finger is on the map the screen does not scroll (`useScrollLock` in `ui.tsx`), so dragging moves
  the map. **⤢** opens the map full screen, **◎** brings the route back into view. After the hiker moves the map by
  hand, live updates no longer pull the view back (until ◎ is tapped). A scale bar shows distances.

## Offline map

The app carries its own map of **Almaty and the Ile-Alatau mountains** (all 7 trails), so the map never depends on
the internet or on someone else's server in the place where the app is used.

| What | Where | Detail |
|---|---|---|
| Almaty + mountains (focus) | lng 76.70–77.32, lat 42.98–43.40 | full detail (zoom 0–14, the map zooms further on its own) |
| Around (Talgar, Kaskelen…) | lng 76.2–77.8, lat 42.75–43.65 | zoom 9–11 |
| Almaty region | lng 73.5–80.5, lat 41.5–45.5 | zoom 6–8 |
| Kazakhstan / world | | overview only (zoom 5 / 0–1) |

- One file: `assets/map/almaty-map.db` (SQLite, ~25 MB): OpenMapTiles vector tiles from OpenFreeMap (only the layers
  our style draws: no buildings, shops or house numbers), terrain for the hillshade, and the fonts (Latin + Cyrillic,
  incl. Kazakh letters). Built by `node scripts/build-offline-map.mjs` (Node ≥ 22.13), only when the map data should
  be refreshed. The areas are at the top of that script.
- Phone: MapLibre itself is inside the app (`src/components/map/maplibreInline.ts`, made by
  `node scripts/vendor-maplibre.mjs`). The map page asks the app for every tile (`hsmap://` → `MapFrame.tsx` →
  `tileHost.ts`): **1.** the file in the app → **2.** tiles downloaded before (`map-cache.db`, max 3000) →
  **3.** the internet, then saved to the cache. No network and not in 1 or 2 = that part stays empty; nothing breaks.
- Web: `npm run export:web` writes the same tiles as files to `dist/offline-map/`, so the web demo shows Almaty from
  our own site; outside the area it uses OpenFreeMap online.
- If the map view inside the phone dies (Android may kill it under memory pressure, the GPU context can be lost) or
  does not start within 12 s, it is quietly re-created (up to 3 times), instead of staying blank.

## Risk engine: route progress and projected lateness

With a planned route and a fresh GPS fix, the engine projects the fix onto the route and knows how far the hiker is
from the trailhead, whether they are going to the goal or coming back (from the last 20 min of movement; when
standing still, from the plan: not at the goal yet → still going there), and their pace (measured, else 3 km/h).
That gives the remaining way home (to the goal and back, or straight back, plus the way back onto the route) and an
arrival estimate. If the estimate is more than 5 min after the planned return, `LATE_PROJECTED` adds
10 + 1 per 3 min (max 40). Without a route or fresh GPS, the old clock-only `RETURN_APPROACHING` (+10 in the last
30 min) is used. `RiskEvaluation.routeProgress` carries the numbers; the live screen shows them on a timeline
(start · now · estimated arrival · planned return). Every reason's points are in `RiskEvaluation.contributions`.

## Simulator (demo only)

All demo controls are on one screen, `app/simulator.tsx`, opened with the "Simulator" button in the header (mock backend,
and only when the demo panel is on in Pilot mode, so pilot participants never see it). It changes the demo world,
not the app. The result (score, level, alert, signals with their points) is pinned on top; below, every setting is a
few tap targets with its current effect and threshold: time on the trail (quick jumps + ±15 min), where the phone is
(tap the map; going to the goal / on the way back), standing still, GPS lost, battery, network.
`adjustSim()` keeps the world possible: e.g. "standing still 2 h" on a fresh hike moves the clock forward (and says so).
`src/domain/simulation.ts` turns the world into a GPS history and the REAL engine scores it.
Quick presets (`mockControls.setScenario`) remain for Pilot mode and tests.

## Plan screen extras

- Elevation profile of the picked trail (stored) or of a drawn route (fetched from Open-Meteo, also used for the time estimate).
- Weather for the hours of the hike at the route's highest point (Open-Meteo): temperatures, wind, rain chance,
  thunderstorms, and a warning when the planned return is after sunset.
- English / Russian / Kazakh (`src/i18n`): picked on the welcome or home screen, remembered on the device.

## Stability and phones

- The map library (MapLibre 4.7.1, BSD licence) is inside the phone app and served from our own site for the web
  (`public/vendor/`, the CDN is only a fallback). Map data for Almaty + the mountains ships with the app ("Offline map").
- Any unexpected error on a screen shows "Something went wrong on this screen" with **Try again** / **Go to the start
  screen** (`ErrorBoundary` in `app/_layout.tsx`) instead of a blank or red screen. An active hike keeps recording.
- Buttons that wait for the server (sign in, save contact, start hike) give up after 15 s with an error instead of
  spinning forever on a weak signal. The home screen shows "Could not load… Try again" instead of an endless spinner.
- During a hike Android's back button does not leave the live screen; "I'm back safe" asks once more before it ends
  the hike (an accidental tap must not stop GPS).
- `npm run check:native` builds the iOS and Android bundles (no device needed) to catch phone-only errors before a merge.
- The web demo is installable: on an iPhone open it in Safari → Share → "Add to Home Screen" (Android Chrome: "Install
  app"). It opens full screen with the HIKE SAFE icon (`public/manifest.webmanifest`, `public/icons/`).
- The native app runs in Expo Go (`npx expo start`, scan the QR code). Background GPS needs a development build.

## After SOS: call 112, call or SMS the contact

SOS needs a 3 s hold and a confirmation (rule 5). Then the app first saves the SOS (incident + queued alert; it waits
at most 10 s), and only THEN shows three large buttons:

- **Call 112**: opens the phone's dialer with 112 filled in. The hiker taps Call. While testing, never press Call.
- **Call <contact>**: the same with the contact's number.
- **SMS <contact>**: opens Messages with the number and a ready text (`expo-sms`). The hiker taps Send.

The app has no `CALL_PHONE` or `SEND_SMS` permission, so it can never call or text by itself, and it says so next to
the buttons. An SMS needs only mobile signal, no internet, and also reaches contacts without Telegram. The app cannot
see whether the SMS was sent, so it says "SMS opened — check it was sent", never "contact notified" (rule 4).
If saving the SOS failed (no network), the buttons still appear, with "your contact has NOT been told by the app".

The same SMS button appears on the live screen as a backup when the hiker is late or offline.
The text (`src/domain/emergency.ts`, unit-tested, EN/RU/KK, in the app's language) is written in the first person,
because it is sent from the hiker's own phone:

> HIKE SAFE SOS from Elnur: I need help. Hike: Kok-Zhailau. Planned return 15:00. Last known position at 13:40 (±12 m):
> https://maps.google.com/?q=43.15751,77.05872 Call me. If I do not answer, call 112.

The contact list is kept on the phone (last list seen online), so the numbers are there without network.

## Telegram alerts for trusted contacts

How it works:

1. Every trusted contact has a secret link `t.me/<bot>?start=<code>`. In **Contacts** the hiker taps
   *Send link to …* and sends it (WhatsApp, SMS, Telegram). The contact opens it and taps **Start**.
   The Contacts screen shows these steps, re-checks the status every 8 s while it is open (it turns green by itself),
   and the home screen shows per contact whether Telegram is connected ("Connect Telegram"). The bot username
   defaults to `hikesafe_almaty_bot` when `EXPO_PUBLIC_TELEGRAM_BOT` is not set (before, such a build had no link).
2. Edge Function `telegram-webhook` receives `/start <code>` and stores the contact's chat id.
   A database trigger makes this link server-only: the phone can never attach a chat to a contact.
3. Every minute pg_cron calls Edge Function `notify-contacts`. For every OPEN incident (overdue found by the
   server, or SOS / high risk from the phone) it sends the alert once to each connected contact, plus a map pin
   of the last saved position. Only after Telegram confirms does it set `incidents.contact_notified_at`,
   and only then the app shows "Contact notified." (rule 4). Failed sends are retried up to 5 times.
4. After "I'm back safe" the contacts who got the alert receive a short "back safe" message.

**Name and language.** Contacts see the hiker's name from **Contacts → Your name** (saved in `profiles.display_name`,
else the first part of the e-mail) and get every message (alert, SOS update, "back safe", the bot's welcome) in the
hiker's app language (EN/RU/KK, kept in the user's metadata by the app whenever the language changes or a hike
starts). The bot's help / `/stop` replies follow the contact's own Telegram language. No migration is needed, but
after changing `src/domain` or `src/server`: `npm run sync:functions`, then deploy **both** functions again.

The message text and the risk evaluation are the SAME code as in the app (`src/domain`), run on the server's
GPS points: if the phone died, the contact reads "location unknown since 16:40", never "not moving".
Server code: `src/server/` (unit-tested with `npm test`). `npm run sync:functions` copies `src/domain` and
`src/server` into `supabase/functions/_shared/` (a test fails if the copies are out of date).

Setup (once, by whoever owns the Supabase project). Secrets are typed into the terminal hidden (`read -rs`)
and kept in shell variables, so they never appear on screen, in the shell history, in chats or in Git.
Do all terminal steps in ONE terminal window (the variables live only there).

1. **Bot.** Telegram → **@BotFather** → `/newbot` → name `HIKE SAFE alerts`, a username ending in `bot`
   (e.g. `HikeSafeAlertsBot`). BotFather shows the token: keep it in a password manager.
2. **Database** (Supabase → SQL Editor), in this order, each file once:
   `20261128000000_telegram_alerts.sql`, `20261220000000_gps_retention.sql` (if not run yet),
   `20261221000000_sos_after_alert.sql`. Then **Database → Extensions**: turn on `pg_net` (and `pg_cron`).
3. **Supabase CLI**: `brew install supabase/tap/supabase`, then `supabase login` (opens the browser) and, in the
   project folder, `supabase link --project-ref <ref>` (`<ref>` = the part before `.supabase.co`).
4. **Secrets into variables** (nothing is shown while you type/paste; press Enter):
   ```bash
   read -rs TG_TOKEN
   ```
   ```bash
   NOTIFY_SECRET=$(openssl rand -hex 32)
   ```
   ```bash
   WEBHOOK_SECRET=$(openssl rand -hex 32)
   ```
   ```bash
   SB_REF=<ref>
   ```
5. **Secrets into Supabase** (the functions read them; `SUPABASE_URL` / service key are provided by Supabase):
   ```bash
   supabase secrets set TELEGRAM_BOT_TOKEN="$TG_TOKEN" NOTIFY_SECRET="$NOTIFY_SECRET" TELEGRAM_WEBHOOK_SECRET="$WEBHOOK_SECRET"
   ```
6. **Deploy** (`--no-verify-jwt`: Telegram and pg_cron cannot send a Supabase JWT; each function checks its own secret):
   ```bash
   npm run sync:functions
   ```
   ```bash
   supabase functions deploy telegram-webhook --no-verify-jwt
   ```
   ```bash
   supabase functions deploy notify-contacts --no-verify-jwt
   ```
7. **Webhook**: tell Telegram where to send messages to the bot, then check (`"url"` is set, no `last_error_message`):
   ```bash
   curl -s "https://api.telegram.org/bot$TG_TOKEN/setWebhook" -d url="https://$SB_REF.supabase.co/functions/v1/telegram-webhook" -d secret_token="$WEBHOOK_SECRET" -d 'allowed_updates=["message"]'
   ```
   ```bash
   curl -s "https://api.telegram.org/bot$TG_TOKEN/getWebhookInfo"
   ```
8. **Test the job by hand**: should answer `{"alertsSent":0,"backSafeSent":0,"failed":0}` (a 401 = wrong secret):
   ```bash
   curl -s -X POST "https://$SB_REF.supabase.co/functions/v1/notify-contacts" -H "Authorization: Bearer $NOTIFY_SECRET"
   ```
9. **Cron every minute.** Copy the secret to the clipboard (not shown): `printf %s "$NOTIFY_SECRET" | pbcopy`.
   In the SQL Editor paste it in place of `<NOTIFY_SECRET>` and run (Vault keeps it out of the cron command):
   ```sql
   select vault.create_secret('https://<ref>.supabase.co', 'project_url');
   select vault.create_secret('<NOTIFY_SECRET>', 'notify_secret');
   select cron.schedule('notify-contacts', '* * * * *', $$
     select net.http_post(
       url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/notify-contacts',
       headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
         'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'notify_secret')),
       body := '{}'::jsonb)
   $$);
   ```
   Then copy something else (so the secret leaves the clipboard). Check after 2 minutes:
   `select status, return_message from cron.job_run_details order by start_time desc limit 3;` → `succeeded`.
10. **App**: the bot's username is public (not a secret). For the APK add it to EAS, then build a new APK:
    `eas env:create --environment preview --name EXPO_PUBLIC_TELEGRAM_BOT --value <username> --visibility plaintext`.
    For Expo Go add `EXPO_PUBLIC_TELEGRAM_BOT=<username>` to `.env`.

If a secret leaks: BotFather → `/revoke` gives a new token; new `openssl` secrets → repeat steps 4–7 and 9
(`select vault.update_secret(...)` or delete and re-create the vault secret).

**SOS after the alert.** If the contact already got the overdue alert and the hiker then presses SOS, the
contact gets one more message starting with "URGENT UPDATE: … has now pressed SOS". Until Telegram confirms
it, the app does not say "Contact notified" (a DB trigger clears `contact_notified_at`; the job sets it again).

Check: add a contact, send yourself the link, tap Start (the bot greets you), start a hike, hold SOS and confirm.
Within a minute the alert arrives in Telegram and the app shows "Contact notified.".
In the web demo (mock backend, no bot) the Contacts screen has a *Demo: … tapped Start* button instead.

## Limitations

- No integration with 112 or official rescue services.
- No satellite messaging. Without signal, nothing can be sent.
- Risk thresholds are unvalidated design assumptions.
- The app supports preparation and does not replace it: route planning, equipment, companions and responsible hiking still matter.
