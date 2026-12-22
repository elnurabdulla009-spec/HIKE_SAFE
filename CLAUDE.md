# HIKE SAFE — instructions for Claude Code

Read this first, then `README.md` and `CONTRIBUTING.md`.

## Who you are working with
- **Elnur** (repo owner, cybersecurity student): backend — `supabase/`, `src/domain/`, `src/data/`, `src/lib/`.
- **Demeu**: frontend — `app/`, `src/components/`, `assets/`.
- Both are learning. Reply **in Kazakh**, explain step by step, and say *why*. Keep code comments in English.
- Never ask for, print, or commit secrets (`.env`, tokens, passwords, service_role key).

## Project
Mobile app for hikers in the Almaty mountains. The user saves a route, a planned return time and a
trusted contact. A risk engine watches time, GPS and movement. If the hiker is overdue or presses SOS,
an incident opens and the contact is notified by the server.
It does **not** call 112 and does not guarantee delivery.

Stack: Expo SDK 58 (React Native, TypeScript, expo-router), Supabase (Postgres + RLS + Auth + pg_cron).

## Commands
- `npm test`: all unit tests (node:test, `--experimental-strip-types`). Must stay green.
- `npx tsc --noEmit`: typecheck. Must print nothing.
- `npx expo start`: dev server (Expo Go). `npx expo install <pkg>` for Expo-compatible versions.
- Never run `npm audit fix --force` (it breaks Expo).

## Architecture
- `src/domain/`: pure TS, no React. `risk.ts` (evaluateRisk, THRESHOLDS are preliminary), `incident.ts`, `geo.ts`, `types.ts`.
- `src/data/api.ts`: **the contract** (`HikeSafeApi`). Screens use only `import { api } from '../src/data'`.
- `src/data/mockApi.ts`: in-memory backend, sign-in code `123456`, `mockControls.setScenario(...)`.
- `src/data/realApi.ts`: Supabase implementation.
- `src/data/index.ts`: `EXPO_PUBLIC_API=real` selects Supabase. The default is mock.
- `src/lib/supabase.ts`: lazy client. `src/lib/uuid.ts`: device-side IDs.
- `supabase/migrations/`: schema, RLS, triggers, `escalate_overdue_hikes()`, explicit grants. Already applied to the live project.

## Safety rules (from the defended project — never break them)
1. Unknown is not stationary. Missing or stale GPS means `UNKNOWN`, never "stopped".
2. One hike, one incident (also `UNIQUE(hike_id)` in the DB).
3. Resolved means resolved. A closed hike never re-escalates (DB trigger).
4. A queue is not a rescue. Show "contact notified" only when `delivery === 'CONTACT_NOTIFIED'`. Only the server sets `contact_notified_at`.
5. SOS always asks for confirmation first.
6. The UI says clearly that the app does not call 112. It never calls or texts by itself: after a confirmed SOS it
   only opens the dialer (`tel:`) or Messages with the number filled in, and the hiker taps Call / Send.

## Security rules
- Every new table gets RLS, least-privilege grants, and a test in `supabase/tests/rls_test.sql`.
- The app may only contain the publishable/anon key.

## Git workflow
Never push directly to `main`. Use branches `backend/...` and `frontend/...`, then open a Pull Request
that the teammate reviews. Run `npm test` and `npx tsc --noEmit` before every PR.

## Status (2026-11-24)
- Done: risk engine, incident rules, API contract + mock, Supabase schema/RLS/grants/pg_cron, `realApi` (merged).
- Open:
  - Supabase free tier emails contain only a link, not the 6-digit code. Custom SMTP (a project Gmail + app password) is needed so the Magic Link template can use `{{ .Token }}`.
  - Demeu: sign-in screen (`app/sign-in.tsx`) on the mock, then contacts, plan form, live hike screen.
- Next backend stage 3: background GPS (expo-location + expo-task-manager), then local SQLite, then an offline sync queue.

## Prototype status (2026-11-27, pilot-ready; presentation 2026-12-03, pilot the week after)
- Ready (mock backend, web): sign-in, home, contacts, plan, live, "What your contact sees" preview (`app/contact-preview.tsx`),
  Pilot mode (`app/pilot.tsx`). `main` has the first prototype; `frontend/pilot-ready` adds the pilot features.
- Mock data persists in localStorage (`src/lib/kvStore.ts`, try/catch + memory fallback): F5 keeps the hike.
  On a phone (Expo Go) there is no localStorage, so data is memory-only there.
- Mock demo scenarios: RESTING/GPS_LOST fake a 3 h history; OFFLINE = no network AND 45 min late (alert is queued).
- Contact message: `src/domain/contactMessage.ts` (unit-tested rule 1 + rule 4 wording; delivery texts shared with the live screen).
- Pilot mode: tap the "HIKE SAFE" header title 3 times (or open `/pilot`). Participant code only (e.g. P01), tasks
  A (plan a hike, auto-finishes when the hike starts) / B (read live states) / C (contact reads alert), scenario chips,
  demo-panel switch (OFF by default = participants never see "GPS lost" buttons), "Reset demo" (keeps logs),
  results per participant, CSV download, Copy JSON, delete logs. Logger: `src/pilot/pilotLog.ts` (no React, unit-tested).
- Online demo: https://elnurabdulla009-spec.github.io/HIKE_SAFE/ (GitHub Pages, `gh-pages` branch). Redeploy after each merge.
- Run locally: `npx expo start --web` (URL ends in `/HIKE_SAFE`).
- Tests: `npm test` (unit), `npx tsc --noEmit`, then `npm run export:web && npm run test:e2e`
  (Playwright, Chromium; screenshots → `e2e/screenshots/`).
  Against the live site: `E2E_BASE_URL=https://elnurabdulla009-spec.github.io/HIKE_SAFE/ npm run test:e2e`.
- Deploy: `npm run export:web` (ignores `.env`, so no Supabase URL/key in the public build; adds `404.html` + `.nojekyll`),
  then publish `dist/` to `gh-pages`.
- Route map (branch `frontend/route-map`): plan screen map with 7 real OSM trails + "Draw my own"; live screen map
  (route, track, position; grey "Last known" dot when GPS is lost); contact message links the last saved position.
  `LiveStatus.track` was added to `api.ts` (additive; mock + real implement it). See README "Route map".
  Map = MapLibre GL + OpenFreeMap vector style + hillshade from AWS terrain tiles (no API keys); credits behind an "i".
- SOS is hold-to-activate (3 s, `src/components/HoldButton.tsx`), then the existing confirmation (rule 5).
- Risk engine: `RiskEvaluation.contributions` (points per reason) and `routeProgress` (position on the route,
  direction, pace, arrival estimate → `LATE_PROJECTED`). README "Risk engine: route progress".
- Demo controls live ONLY in `app/simulator.tsx` (header button, mock + demo panel on): pinned result on top, tap choices
  (no sliders), each with its effect/threshold. World model `src/domain/simulation.ts` (`adjustSim` keeps it possible);
  `mockControls.setScenario` presets stay for Pilot mode/tests. No demo chips on the live screen.
- Stability: MapLibre is vendored in `public/vendor/maplibre-gl-4.7.1` (CDN = fallback); `npm run check:native` bundles iOS +
  Android; the web build is installable (manifest + icons, tags injected by `scripts/export-web.mjs`).
- Welcome screen (`app/welcome.tsx`) before sign-in. Texts in EN/RU/KK: `src/i18n/strings.ts` (`useI18n()`); add every new
  UI text there in all three languages (the type forces it). Pilot mode stays English (observer tool).
- Plan screen: elevation profile + Open-Meteo weather (`src/domain/elevation.ts`, `weather.ts`, `src/data/openMeteo.ts`).
- Telegram alerts (stage 5, code ready, NOT deployed yet): migration `20261128000000_telegram_alerts.sql`, server code
  in `src/server/` (synced into `supabase/functions/_shared` by `npm run sync:functions`), Edge Functions
  `telegram-webhook` + `notify-contacts`. Setup steps: README "Telegram alerts". Mock: `mockControls.connectTelegram()`.
- Next: run the pilot, analyse the CSV; switch to `EXPO_PUBLIC_API=real` (needs custom SMTP for the 6-digit code);
  background GPS → SQLite → offline sync queue; a GitHub Actions deploy instead of a manual `gh-pages` push.

## Context from the planning chat
- Course: Sustain System. Assignment 4 "Prototype & Pilot Plan". Defense: Thursday Dec 3, 2026, in a lecture hall,
  shown in a browser on a classmate's Windows laptop. The pilot runs the week after.
- Live demo: https://elnurabdulla009-spec.github.io/HIKE_SAFE/ (mock backend only). Demo flow for the defense:
  pick EN on the welcome screen → sign in (123456) → add trusted contact → pick a trail on the map → start hike →
  open Pilot mode (tap "HIKE SAFE" 3 times or /pilot) → "Show demo panel on app screens" → Simulator (late, no GPS,
  offline) → "Preview what your contact sees" → SOS (hold 3 s, then confirm) → "I'm back safe".
  The demo panel setting is per browser: turn it on on the presentation laptop. Ctrl+F5 if an old version shows.
- Pilot design (agreed so far): runs on ONE device (ours) in a classroom; participants never go to the mountains;
  observer uses hidden Pilot mode (participant codes P01…, Tasks A plan a hike / B read live states / C contact reads
  alert, CSV export, no names/emails/phones logged). Participants: adult students/young people in Almaty who hiked at
  least once in the last 12 months. Planned 8–10 participants, ~20–25 min each.
- Draft thresholds (our own targets, not from research — still being confirmed): ≥80% complete Task A without help;
  median Task A ≤3 min; ≥90% read "Location unknown" correctly; ≥80% of contacts name a correct action after reading
  the alert; average usefulness ≥4/5.
- Team: Elnur owns the repo and merges PRs himself. Groupmate `pharmakaka` built PR #4 (map, simulator, EN/RU/KK,
  Telegram demo). Demeu is paused.
- Telegram alerts: server code exists but is NOT deployed; on the site it is only a demo.

## Real Android app sprint (from 2026-12-19, about 2 weeks)
- Decisions: Android only, APK (no Play Store). Contact alerts: (1) server Telegram bot = main, (2) backup SMS =
  opens Messages with a ready text (expo-sms, hiker taps Send, never "contact notified"), (3) after a confirmed SOS:
  "Call 112", "Call <contact>", "SMS <contact>" buttons that only open the dialer/Messages (no CALL_PHONE/SEND_SMS).
  The web demo stays on the mock.
- Stage 0 (`frontend/kz-phone`): Kazakhstan phone format. Waiting for merge.
- Stage 1 (`backend/real-backend-android`, on top of stage 0): `npm run start:real` (Expo Go on the real backend),
  README "Real backend on an Android phone": Gmail SMTP + `{{ .Token }}` in the Magic Link template, OTP length 6, **Confirm email OFF** (the Confirm signup
  email kept arriving as a link; now new users get the Magic Link code email too). Live since 2026-12-19.
  Needs Elnur: project Gmail + app password typed into Supabase. Then sign in on a phone.
- Stage 2b/2c (`frontend/sos-actions`, on top of stage 1): after a confirmed SOS the live screen saves the SOS first
  (10 s timeout), THEN shows "Call 112" / "Call <contact>" / "SMS <contact>" (`src/components/EmergencyActions.tsx`).
  Backup SMS card when late or offline. Text: `src/domain/emergency.ts` (EN/RU/KK, first person, tested).
  `realApi.listContacts` keeps an offline copy (AsyncStorage) so the numbers are there without network.
- Stage 3 (`frontend/android-apk`, on top of 2b/2c): `eas.json` profile `preview` = APK + `EXPO_PUBLIC_API=real`;
  Supabase URL/key come from EAS environment variables (preview). Keystore stays on Expo's servers. `app.json`
  blocks CALL_PHONE/SEND_SMS/READ_SMS/etc.; icon `assets/icon.png` (from `public/icons/icon.svg`).
  Needs Elnur: Expo account, `eas-cli login` + `init`, env vars, first build. README "Android app (APK)".
- Stage 4 (`backend/background-gps-v2`, on top of stage 3; replaces the old `backend/background-gps`): background
  GPS → SQLite (`src/lib/locationTask.ts`, `src/data/local/`), entry `index.js`, `.web.ts` stubs keep the web demo
  free of SQLite/TaskManager. Battery profiles in `src/domain/tracking.ts` (distance filter 0 on purpose).
  `realApi` merges local + server fixes, passes the battery level. Expo Go: foreground-only recording.
  Needs: 30-min screen-off walk on a real phone; emulator test needs Android Studio.
- DEADLINE: defense 2026-12-24. Feature freeze from 2026-12-23 (only fixes, tests, docs after that).
- Stage 5 slice 1 (`backend/offline-live`): live screen + SOS without network. `src/domain/localFirst.ts` (rules),
  SQLite `local_hikes` + `sos_requests` (schema v2, `hikeStore.ts`), `realApiCore.ts` (ports, no Expo; node tests
  with a fake Supabase in `realApiCore.test.ts`), `realApi.ts` = wiring. Phone copy first, server ≤ 8 s, serial
  syncs per hike, remembered identity when the token cannot refresh offline (`live: false` → never trust server).
  `LiveStatus.sosPending` (api.ts, additive).
- Stage 5 slice 2 (`backend/offline-sync`, on top of slice 1): GPS upload (`src/data/pointUpload.ts`, idempotent
  by phone id, live sync + background task ≤ 1/min), "I'm back safe" offline (SQLite v3 `finish_requests`,
  `api.pendingBackSafe()` → home warning), 30-day GPS retention (`src/domain/retention.ts`, phone purge per app
  start, server `purge_old_location_points()` + daily pg_cron, RLS test). Needs Elnur: run the migration + cron.
- Stage 2a/7 (`backend/telegram-sos-alert`): SOS after an overdue alert → each contact gets one "URGENT UPDATE"
  (notifications.kind 'SOS', migration `20261221000000_sos_after_alert.sql`: trigger clears contact_notified_at when
  MANUAL_SOS is added; the job sets it again). Phone: `offlineStep` never shows CONTACT_NOTIFIED for a new SOS.
  README "Telegram alerts" = step-by-step deploy (secrets via `read -rs`, never on screen). Field test checklist
  `docs/field-test.md`, defense plan A/B/C/D `docs/defense-demo.md` (Kazakh). Merged (PR #14).
- Live since 2026-12-20: Telegram deployed (bot `@hikesafe_almaty_bot`, both functions, webhook OK, hand test
  `{"alertsSent":0,"backSafeSent":0,"failed":0}`), pg_cron `notify-contacts` = job 3 (every minute), `purge-old-gps` = job 2.
  `EXPO_PUBLIC_TELEGRAM_BOT` set in EAS preview. Next: APK build → field test (`docs/field-test.md`).
- DB tests without psql: Docker `postgres:15-alpine`, run auth_stub + all migrations + rls_test.sql.

## Stabilization + offline map (2026-12-21, branch `frontend/stabilize-offline-map`)
- Offline map: `assets/map/almaty-map.db` (~25 MB, Almaty + mountains z0-14, region/KZ overview, terrain, fonts),
  built by `scripts/build-offline-map.mjs`. Phone: MapLibre inlined (`maplibreInline.ts` from
  `scripts/vendor-maplibre.mjs`), tiles via `hsmap://` → `MapFrame.tsx` → `tileHost.ts` (file → cache → internet).
  Web: `export:web` writes `dist/offline-map/`. WebView auto-restarts (render process gone, no "ready" in 12 s, GPU lost).
- Map touch: `useScrollLock` (ui.tsx) stops the page scrolling while a finger is on the map; ⤢ full screen, ◎ re-fit;
  manual pan stops auto-fit until ◎. Scale bar.
- Stability: `ErrorBoundary` in `app/_layout.tsx`; home never spins forever; 15 s limit on sign-in / contact / start
  (`actionTimeoutMs`); live screen leaves only on NOT_FOUND; Android back blocked during a hike; "I'm back safe" and
  "Remove contact" ask to confirm; keyboard taps go through (`keyboardShouldPersistTaps`).
- Telegram: bot defaults to `hikesafe_almaty_bot` (the missing env var hid the link); Contacts shows 3 steps and
  polls every 8 s; home shows Telegram status per contact; live alert card says when no contact has Telegram.
- UI: labelled "‹ Back" header button; live "Trail instruments" (`src/components/stats/`), elevation profile with
  "you are here", score ring, RiskFlow; plan fact tiles + difficulty badge; contact preview as a Telegram chat;
  sign-in "Send the code again".
- e2e without WebGL (headless boxes): `E2E_NO_WEBGL=1 npm run test:e2e` (the off-route test still needs WebGL).
- Fixes from Elnur's mini-test (2026-12-21): (1) alerts, SOS update, "back safe" and the bot's welcome in the hiker's
  app language (`AlertLang`, user metadata `lang`, server `store.hiker()`); (2) "Your name" on Contacts →
  `profiles.display_name` + metadata, `api.updateProfile()` (new in api.ts); (3) dark warning also when the hike
  STARTS after sunset (`startsInDark`, Open-Meteo sunrise); (4) snow vs rain (`precip`); (5) 30+ min late = at
  least HIGH (55) in `risk.ts`, as the server alerts then. Needs: redeploy `notify-contacts` AND `telegram-webhook`.
