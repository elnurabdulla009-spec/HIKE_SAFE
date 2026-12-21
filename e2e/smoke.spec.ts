// Walks through the prototype like a real person and saves screenshots
// to e2e/screenshots/ (backup slides for the presentation).
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const RED = 'rgb(163, 38, 27)'; // colors.red in src/components/ui.tsx
const shot = (page: Page, name: string) => page.screenshot({ path: `e2e/screenshots/${name}.png`, fullPage: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const chip = (page: Page, label: string) => page.getByText(label, { exact: true });

/** The map runs in an iframe (WebGL); it reports what it drew on <body data-*> for this test. Almaty's tiles come from our own site (offline map). */
async function expectMapRoute(page: Page) {
  // A machine without WebGL (some headless CI boxes) cannot draw the map at all: E2E_NO_WEBGL=1 skips this check.
  if (process.env.E2E_NO_WEBGL) return;
  const map = page.frameLocator('iframe[title="Route map"] >> nth=-1');
  await expect(map.locator('.maplibregl-canvas')).toBeVisible();
  await expect(map.locator('body:not([data-route="0"])[data-route]')).toHaveCount(1);
  // Nicer screenshots: give the map a moment to finish loading. Never fails (no internet = no tiles).
  await expect(map.locator('body[data-idle="1"]')).toHaveCount(1, { timeout: 10_000 }).catch(() => {});
}

/** Tap one of the Simulator's choices (by its accessible name, e.g. "Battery: 5%" or "Half-way"). */
const pick = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).last().click();

/** Demo only: the presenter turns the Simulator button on in Pilot mode (participants never see it). */
async function enableDemo(page: Page) {
  await page.goto('pilot');
  await button(page, 'Show demo panel on app screens').click();
  await expect(page.getByText(/Demo panel is ON/)).toBeVisible();
  await button(page, 'Back to app').click();
}

async function signIn(page: Page, opened = false) {
  if (!opened) await page.goto('./');
  await button(page, 'Get started').click();
  await page.getByPlaceholder('you@example.com').fill('demo@hikesafe.kz');
  await button(page, 'Send code').click();
  await page.getByPlaceholder('123456').fill('123456');
  await button(page, 'Sign in').click();
  await expect(page.getByText('Ready for a hike?')).toBeVisible();
}

async function addContactAndStartHike(page: Page, trail = 'Big Almaty Lake') {
  await button(page, 'Add trusted contact').click();
  await page.getByPlaceholder('e.g. Aigerim (sister)').fill('Aigerim');
  await page.getByPlaceholder('+77011234567').fill('+77011234567');
  await button(page, 'Save contact').click();
  await expect(page.getByText('+77011234567', { exact: true })).toBeVisible();
  await page.goBack();
  await button(page, 'Plan a hike').click();
  await chip(page, trail).click();
  await button(page, 'Start hike').click();
  await expect(page.getByText(/Moving · GPS signal OK/)).toBeVisible();
}

/** The hidden observer entrance: tap the "HIKE SAFE" title 3 times. */
async function openPilot(page: Page) {
  const title = page.getByLabel('HIKE SAFE').last();
  for (let i = 0; i < 3; i++) await title.click();
  await expect(page.getByText('Pilot mode (observer)')).toBeVisible();
}

test('full demo journey: welcome → sign in → contact → plan → live → simulator (time, GPS, network) → preview → SOS → reload → back safe', async ({ page }) => {
  await enableDemo(page);

  // 1. Welcome, then sign in
  await expect(page.getByText(/Return safely/)).toBeVisible();
  await shot(page, '01-welcome');
  await button(page, 'Get started').click();
  await page.getByPlaceholder('you@example.com').fill('demo@hikesafe.kz');
  await button(page, 'Send code').click();
  await page.getByPlaceholder('123456').fill('123456');
  await shot(page, '02-code');
  await button(page, 'Sign in').click();

  // 2. Home: no contact yet, and the 112 disclaimer (safety rule 6)
  await expect(page.getByText('Ready for a hike?')).toBeVisible();
  await expect(page.getByText(/does not call 112 and cannot guarantee that alerts are delivered/)).toBeVisible();
  await shot(page, '03-home-empty');

  // 3. Add a trusted contact
  await button(page, 'Add trusted contact').click();
  await page.getByPlaceholder('e.g. Aigerim (sister)').fill('Aigerim');
  await page.getByPlaceholder('+77011234567').fill('+77011234567');
  await button(page, 'Save contact').click();
  await expect(page.getByText('+77011234567', { exact: true })).toBeVisible();
  await shot(page, '04-contact-saved');
  await page.goBack();
  await expect(page.getByText('Trusted contact: Aigerim')).toBeVisible();

  // 4. Plan a hike: a real OSM trail with its elevation profile and estimate
  await button(page, 'Plan a hike').click();
  await chip(page, 'Big Almaty Lake').click();
  await expect(page.getByText(/Planned return:/)).toBeVisible();
  await expect(page.getByText('5.2 km', { exact: true }).first()).toBeVisible(); // trail fact tiles
  await expect(page.getByText('MODERATE', { exact: true })).toBeVisible();
  await expect(page.getByText(/about 3\.5 h there and back/)).toBeVisible();
  await expect(page.getByText(/1898 m at the start · top 2599 m/)).toBeVisible();
  await expectMapRoute(page);
  await shot(page, '05-plan');
  await button(page, 'Start hike').click();

  // 5. Live screen: low risk, walking, the timeline with an arrival estimate
  await expect(page.getByText(/Low risk/)).toBeVisible();
  await expect(page.getByText(/Moving · GPS signal OK/)).toBeVisible();
  await expect(page.getByText(/At this pace you'll be back around \d\d:\d\d, in time\./)).toBeVisible();
  await expect(page.getByText('Prototype demo: simulate a situation')).toHaveCount(0); // demo controls live only in the Simulator
  await expectMapRoute(page);
  await shot(page, '06-live-walking');

  // 6. Simulator: 2 h on the trail, then GPS lost for an hour → "Location unknown", never "Not moving" (rule 1)
  await button(page, 'Simulator').click();
  await expect(page.getByText('WHERE IS THE PHONE')).toBeVisible();
  await pick(page, 'Half-way');
  await pick(page, 'No GPS signal for: 1 h');
  await expect(page.getByText(/Location unknown — no GPS signal/).last()).toBeVisible();
  await shot(page, '07-simulator');
  await page.goBack();
  await expect(page.getByText(/^Location unknown · GPS signal lost/)).toBeVisible();
  await expect(page.getByText(/Location unknown — no GPS signal/)).toBeVisible();
  await expect(page.getByText(/Not moving/)).toHaveCount(0);
  await shot(page, '08-gps-lost');

  // 7. Simulator: hours late and no network → the alert is queued, the contact has NOT been told (rule 4)
  // (network first: an alert that already reached the server never goes back to "queued")
  await button(page, 'Simulator').click();
  await page.getByRole('radio', { name: 'No network' }).click();
  await pick(page, '2 h late');
  await expect(page.getByText('Alert to the contact: open')).toBeVisible();
  await page.goBack();
  await expect(page.getByText(/has NOT been told yet/)).toBeVisible();
  await expect(page.getByText('Contact notified.')).toHaveCount(0);
  // Late + offline: a backup SMS the hiker sends from their own phone (opens Messages, never "notified")
  await expect(page.getByText('Backup: send your contact an SMS.')).toBeVisible();
  await expect(button(page, 'SMS Aigerim')).toBeVisible();
  await shot(page, '09-offline-queued');

  // 8. What the contact would read
  await button(page, 'Preview what your contact sees').click();
  await expect(page.getByText('PREVIEW — NOT SENT')).toBeVisible();
  await expect(page.getByText(/Opening this preview does not send anything/)).toBeVisible();
  const message = page.getByLabel('Alert message');
  await expect(message).toContainText('HIKE SAFE alert for Aigerim');
  await expect(message).toContainText(/Demo planned to return from Big Almaty Lake by \d\d:\d\d and is now \d+ h \d+ min late/);
  await expect(message).toContainText(/Last known location: unknown since \d\d:\d\d/); // rule 1
  await expect(message).toContainText(/Last saved position \(\d\d:\d\d\):\s*https:\/\/www\.openstreetmap\.org\//);
  await expect(message).not.toContainText(/not moved|not moving|stopped/i);
  await expect(message).toContainText('HIKE SAFE does not call 112.');
  await expect(page.getByText(/contact notified/i)).toHaveCount(0); // rule 4
  await shot(page, '10-contact-preview');
  await page.goBack();
  await expect(page.getByText('Big Almaty Lake', { exact: true })).toBeVisible();

  // 9. SOS: a short tap does nothing; holding 3 s opens the confirmation (rule 5)
  await button(page, 'SOS').click();
  await page.waitForTimeout(500);
  await expect(page.getByText('Send SOS to your trusted contact now?')).toHaveCount(0);
  await button(page, 'SOS').click({ delay: 3_400 }); // press, hold 3.4 s, release
  await expect(page.getByText('Send SOS to your trusted contact now?')).toBeVisible();
  await expect(page.getByText("HIKE SAFE does not call 112 for you. After SOS you get buttons that open your phone's dialer.")).toBeVisible();
  await button(page, 'Yes, send SOS').click();
  // Still offline (step 7): the SOS is saved on the phone and honestly NOT sent yet (rule 4)
  await expect(page.getByText(/^SOS is saved on this phone\. No network/)).toBeVisible();
  await expect(page.getByText(/SOS is active/)).toHaveCount(0);
  await expect(page.getByText('Contact notified.')).toHaveCount(0);
  // Saved first, THEN the three big buttons. They only open the dialer / Messages (never pressed here).
  await expect(button(page, 'Call 112')).toBeVisible();
  await expect(button(page, 'Call Aigerim')).toBeVisible();
  await expect(button(page, 'SMS Aigerim')).toBeVisible(); // one SMS button: the backup card is replaced by the SOS panel
  await expect(page.getByText("HIKE SAFE does not call 112 for you. This opens your phone's dialer — tap Call.")).toBeVisible();
  await shot(page, '11-sos-active');

  // 10. Reload (F5) mid-hike: the hike, SOS and the simulated world are still there
  await page.reload();
  await expect(page.getByText('Big Almaty Lake', { exact: true })).toBeVisible();
  await expect(page.getByText(/^SOS is saved on this phone/)).toBeVisible();
  await expect(button(page, 'Call 112')).toBeVisible();

  // 10b. Network back: the queued SOS goes to the server; the SOS buttons stay
  await button(page, 'Simulator').click();
  await page.getByRole('radio', { name: 'Network', exact: true }).click();
  await page.goBack();
  await expect(page.getByText(/SOS is active/)).toBeVisible();
  await expect(page.getByText(/^SOS is saved on this phone/)).toHaveCount(0);
  await expect(button(page, 'Call 112')).toBeVisible();
  await expect(page.getByText(/^Location unknown · GPS signal lost/)).toBeVisible();

  // 11. Back safe → home, hike listed as finished
  await button(page, "I'm back safe").click();
  await expect(page.getByText(/End the hike now\?/)).toBeVisible(); // one tap never ends the hike by accident
  await button(page, "Yes, I'm back safe").click();
  await expect(page.getByText('Ready for a hike?')).toBeVisible();
  await expect(page.getByText('Big Almaty Lake', { exact: true })).toBeVisible();
  await expect(page.getByText(/· back safe$/)).toBeVisible();
  await shot(page, '12-back-home');
});

test('simulator: tapping the map far from the trail is noticed as leaving the route', async ({ page }) => {
  await enableDemo(page);
  await signIn(page, true);
  await addContactAndStartHike(page);
  await button(page, 'Simulator').click();
  await expectMapRoute(page);
  await page.locator('iframe[title="Route map"]').last().scrollIntoViewIfNeeded();
  const map = (await page.locator('iframe[title="Route map"]').last().boundingBox())!;
  await page.mouse.click(map.x + map.width * 0.08, map.y + map.height * 0.9); // bottom-left corner, away from the trail
  await expect(page.getByText(/(Far away|Away) from the planned route/).last()).toBeVisible();
  await expect(page.getByText(/km off the route/)).toBeVisible();
  await shot(page, '13-simulator-off-route');
});

test('Telegram (demo): a connected contact is notified; before that, the alert only reaches the server', async ({ page }) => {
  await enableDemo(page);
  await signIn(page, true);
  await button(page, 'Add trusted contact').click();
  await page.getByPlaceholder('e.g. Aigerim (sister)').fill('Aigerim');
  await page.getByPlaceholder('+77011234567').fill('+77011234567');
  await button(page, 'Save contact').click();
  await expect(page.getByText(/Telegram not connected yet/)).toBeVisible();
  await button(page, 'Demo: Aigerim tapped Start in Telegram').click();
  await expect(page.getByText(/Telegram connected: alerts arrive/)).toBeVisible();
  await shot(page, '17-telegram-connected');
  await page.goBack();
  await button(page, 'Plan a hike').click();
  await chip(page, 'Kok-Zhailau').click();
  await button(page, 'Start hike').click();
  await expect(page.getByText(/Moving · GPS signal OK/)).toBeVisible();
  await button(page, 'Simulator').click();
  await pick(page, '2 h late');
  await page.goBack();
  await expect(page.getByText('Contact notified.')).toBeVisible(); // rule 4: only after (simulated) delivery
  await button(page, 'Preview what your contact sees').click();
  await expect(page.getByText(/To: Aigerim · Telegram, with a map pin/)).toBeVisible();
});

test('simulator explains the score: signals, points, level, alert, risk over time', async ({ page }) => {
  await enableDemo(page);
  await signIn(page, true);
  await addContactAndStartHike(page);
  await button(page, 'Simulator').click();
  await expect(page.getByText('No risk signals right now.').last()).toBeVisible();
  // On a hike that just started, "standing still 2 h" needs history: the clock moves forward instead of doing nothing.
  await pick(page, 'Standing still for: 2 h');
  await expect(page.getByText(/The clock moved forward/)).toBeVisible();
  await expect(page.getByText(/Not moving \+35/)).toBeVisible(); // pinned summary
  await pick(page, '45 min late');
  await pick(page, 'Battery: 5%');
  await expect(page.getByText('You are past your planned return time').last()).toBeVisible();
  await expect(page.getByText('Battery is low').last()).toBeVisible();
  await expect(page.getByText('Alert to the contact: open')).toBeVisible();
  await expect(page.getByText(/Overdue \+55/)).toBeVisible(); // 30+ min late = at least HIGH (55)
  await page.waitForTimeout(800); // let the gauge animation finish for the screenshot
  await shot(page, '16-simulator-risk');
});

test('languages: Russian and Kazakh switch the whole app and are remembered', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('radio', { name: 'РУ' }).click();
  await expect(page.getByText(/Возвращайтесь домой/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Возвращайтесь домой/)).toBeVisible();
  await shot(page, '18-welcome-ru');
  await page.getByRole('radio', { name: 'ҚАЗ' }).click();
  await expect(page.getByText(/Аман оралыңыз/)).toBeVisible();
  await button(page, 'Бастау').click();
  await expect(page.getByText('Кіру').first()).toBeVisible();
  await page.goBack();
  await page.getByRole('radio', { name: 'EN' }).click();
  await expect(page.getByText(/Return safely/)).toBeVisible();
});

test('installable on a phone: manifest, icons and MapLibre are served by our own site', async ({ page, request }) => {
  await page.goto('./');
  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = await (await request.get(manifestHref!)).json();
  expect(manifest.name).toBe('HIKE SAFE');
  expect(manifest.display).toBe('standalone');
  for (const icon of manifest.icons) expect((await request.get(new URL(icon.src, new URL(manifestHref!, page.url())).href)).ok()).toBe(true);
  expect((await request.get(await page.locator('link[rel="apple-touch-icon"]').getAttribute('href') ?? '')).ok()).toBe(true);
  // The map library comes from our site (the CDN is only a fallback).
  expect((await request.get('vendor/maplibre-gl-4.7.1/maplibre-gl.js')).ok()).toBe(true);
});

test('participants do not see the Simulator or "Reset demo"', async ({ page }) => {
  await signIn(page);
  await expect(button(page, 'Reset demo')).toHaveCount(0);
  await expect(button(page, 'Simulator')).toHaveCount(0);
  await addContactAndStartHike(page);
  await expect(button(page, 'Simulator')).toHaveCount(0);
  await expect(chip(page, 'GPS lost')).toHaveCount(0);
  await shot(page, '14-live-participant-view');
});

test('pilot session: hidden entrance, tasks, errors, CSV export, logs survive reload', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('./');
  await expect(page.getByText(/Return safely/)).toBeVisible();

  // Observer: hidden entrance, refuses a name, starts P01, starts Task A
  await openPilot(page);
  await page.getByPlaceholder('P01').fill('Aigerim');
  await button(page, 'Reset demo & start session').click();
  await expect(page.getByText(/Use a participant code like P01/)).toBeVisible();
  await page.getByPlaceholder('P01').fill('p01');
  await button(page, 'Reset demo & start session').click();
  await expect(page.getByText('Session P01 is running.')).toBeVisible();
  await chip(page, 'Start A: Plan a hike').click();
  await expect(page.getByText('Current task: A — Plan a hike')).toBeVisible();
  await shot(page, '15-pilot-session');
  await button(page, 'Back to app').click();

  // Participant: one wrong code (an error), then Task A until the hike starts (auto-finish)
  await button(page, 'Get started').click();
  await page.getByPlaceholder('you@example.com').fill('participant@test.kz');
  await button(page, 'Send code').click();
  await page.getByPlaceholder('123456').fill('000000');
  await button(page, 'Sign in').click();
  await expect(page.getByText(/Wrong code/)).toBeVisible();
  await page.getByPlaceholder('123456').fill('123456');
  await button(page, 'Sign in').click();
  await expect(page.getByText('Ready for a hike?')).toBeVisible();
  await addContactAndStartHike(page);

  // Observer: Task B with "GPS lost" chosen in Pilot mode (participant never sees the buttons)
  await openPilot(page);
  await expect(page.getByText('Current task: none')).toBeVisible();
  await chip(page, 'Start B: Read live states').click();
  await chip(page, 'GPS lost').click();
  await button(page, 'Back to app').click();
  await expect(page.getByText(/^Location unknown · GPS signal lost/)).toBeVisible();
  await expect(chip(page, 'GPS lost')).toHaveCount(0);

  // Observer: Task C, "Overdue" → an alert exists → contact reads the preview
  await openPilot(page);
  await chip(page, 'Start C: Contact reads alert').click();
  await chip(page, 'Overdue').click();
  await button(page, 'Back to app').click();
  await button(page, 'Preview what your contact sees').click();
  await expect(page.getByLabel('Alert message')).toContainText(/is now \d+ (h \d+ )?min late/);
  await page.goBack();

  // Observer: finish, end, check results and export
  await openPilot(page);
  await button(page, 'Finish current task').click();
  await button(page, 'End session').click();
  await expect(page.getByText(/^P01 · /)).toBeVisible();
  await expect(page.getByText(/Task A \(Plan a hike\): \d+:\d\d · errors 1/)).toBeVisible();
  await expect(page.getByText(/Task B \(Read live states\): \d+:\d\d · errors 0/)).toBeVisible();
  await expect(page.getByText(/Task C \(Contact reads alert\): \d+:\d\d · errors 0/)).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download CSV').click()]);
  expect(download.suggestedFilename()).toMatch(/^hikesafe-pilot-\d{8}-\d{4}\.csv$/);
  const csv = readFileSync(await download.path(), 'utf8');
  const lines = csv.trimEnd().split('\n');
  expect(lines[0]).toBe('participant,session_id,event_no,time_iso,elapsed_s,type,task,detail');
  expect(lines.slice(1).every((l) => l.startsWith('P01,'))).toBe(true);
  for (const type of ['SESSION_START', 'SCREEN', 'TASK_START', 'TASK_END', 'ERROR', 'SCENARIO', 'PREVIEW_OPEN', 'SESSION_END']) {
    expect(csv).toContain(`,${type},`);
  }
  expect(csv).not.toMatch(/@|participant@test|Aigerim|\+?7701|Big Almaty/i); // privacy
  await shot(page, '15b-pilot-results');

  // Logs survive a reload
  await page.reload();
  await expect(page.getByText(/Task A \(Plan a hike\): \d+:\d\d · errors 1/)).toBeVisible();

  // Copy JSON
  await button(page, 'Copy JSON').click();
  await expect(page.getByText('JSON copied to the clipboard.')).toBeVisible();
  const json = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(json.summaries[0].participant).toBe('P01');
  expect(json.summaries[0].tasks.A.errors).toBe(1);
});

test('wrong sign-in code shows a red error', async ({ page }) => {
  await page.goto('./');
  await button(page, 'Get started').click();
  await page.getByPlaceholder('you@example.com').fill('demo@hikesafe.kz');
  await button(page, 'Send code').click();
  await page.getByPlaceholder('123456').fill('000000');
  await button(page, 'Sign in').click();
  const error = page.getByText(/Wrong code/);
  await expect(error).toBeVisible();
  await expect(error).toHaveCSS('color', RED);
  await expect(page.getByText('Ready for a hike?')).toHaveCount(0);
  await shot(page, 'err-01-wrong-code');
});

test('phone field keeps the Kazakhstan format', async ({ page }) => {
  await signIn(page);
  await button(page, 'Add trusted contact').click();
  const phone = page.getByPlaceholder('+77011234567');
  // A local 8... number becomes +7..., and extra digits are cut off.
  await phone.fill('8701123456799999');
  await expect(phone).toHaveValue('+77011234567');
});

test('too short phone shows a red error', async ({ page }) => {
  await signIn(page);
  await button(page, 'Add trusted contact').click();
  await page.getByPlaceholder('e.g. Aigerim (sister)').fill('Aigerim');
  await page.getByPlaceholder('+77011234567').fill('+770112');
  await button(page, 'Save contact').click();
  const error = page.getByText(/Enter a Kazakhstan number/);
  await expect(error).toBeVisible();
  await expect(error).toHaveCSS('color', RED);
  await shot(page, 'err-02-bad-phone');
});

test('reloading a deep link does not show a 404 page', async ({ page }) => {
  await page.goto('contacts');
  // The app loads (it sends a signed-out user to sign-in) instead of a "404 Not Found" page.
  await expect(page.getByText(/We send a 6-digit code/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/We send a 6-digit code/)).toBeVisible();
});
