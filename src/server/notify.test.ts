/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LocationSample } from '../domain/types.ts';
import { MAX_ATTEMPTS, runNotifyJob, type IncidentForNotify, type NotificationRow, type NotifyStore } from './notify.ts';
import type { Messenger } from './telegram.ts';
import { handleTelegramUpdate, BOT_TEXT, BOT_TEXTS, type LinkStore } from './webhook.ts';
import { almatyTime, parseStartCode, telegramStartLink } from './telegram.ts';

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 6, 13, 0); // 18:00 in Almaty (UTC+5)

function fakeBot(failFor: number[] = []) {
  const sent: { chatId: number; text?: string; pin?: [number, number] }[] = [];
  const bot: Messenger = {
    async sendMessage(chatId, text) {
      if (failFor.includes(chatId)) throw new Error('Forbidden: bot was blocked by the user');
      sent.push({ chatId, text });
    },
    async sendLocation(chatId, lat, lng) { sent.push({ chatId, pin: [lat, lng] }); },
  };
  return { bot, sent };
}

function fakeStore(over: { incidents?: IncidentForNotify[]; samples?: LocationSample[] } = {}) {
  const notifications: NotificationRow[] = [];
  const notified: Record<string, number> = {};
  const incidents = over.incidents ?? [];
  const store: NotifyStore = {
    async openIncidents() { return incidents.filter((i) => i.status === 'OPEN'); },
    async resolvedSince() { return incidents.filter((i) => i.status === 'RESOLVED'); },
    async connectedContacts() {
      return [{ id: 'c1', name: 'Aigerim', telegramChatId: 111 }, { id: 'c2', name: 'Dana', telegramChatId: 222 }];
    },
    async notifications(incidentId) { return notifications.filter((n) => n.incidentId === incidentId); },
    async samples() { return over.samples ?? []; },
    async hiker() { return { name: 'Elnur', lang: 'en' as const }; },
    async saveNotification(row) {
      const i = notifications.findIndex((n) => n.incidentId === row.incidentId && n.contactId === row.contactId && n.kind === row.kind);
      if (i >= 0) notifications[i] = row; else notifications.push(row);
    },
    async markContactNotified(incidentId, at) { notified[incidentId] ??= at; },
  };
  return { store, notifications, notified };
}

const incident = (over: Partial<IncidentForNotify> = {}): IncidentForNotify => ({
  id: 'inc1',
  userId: 'u1',
  status: 'OPEN',
  reasons: ['RETURN_OVERDUE'],
  resolvedAt: null,
  contactNotifiedAt: null,
  hike: {
    id: 'h1', destination: 'Big Almaty Lake', route: [], status: 'ACTIVE',
    startedAt: NOW - 6 * 60 * MIN, plannedReturnAt: NOW - 45 * MIN,
  },
  ...over,
});

// The phone died 2 hours ago near the lake: the last point is old.
const oldFix: LocationSample[] = [{ lat: 43.05061, lng: 76.98502, timestamp: NOW - 120 * MIN, accuracy: 8 }];

describe('notify-contacts job', () => {
  it('sends the alert once to every connected contact, with a map pin, then marks the incident notified', async () => {
    const { store, notified, notifications } = fakeStore({ incidents: [incident()], samples: oldFix });
    const { bot, sent } = fakeBot();
    const r1 = await runNotifyJob(store, bot, NOW);
    assert.equal(r1.alertsSent, 2);
    const texts = sent.filter((s) => s.text).map((s) => s.text!);
    assert.match(texts[0], /^🚨 HIKE SAFE alert for Aigerim\n\nElnur planned to return from Big Almaty Lake by 17:15 and is now 45 min late\./);
    assert.match(texts[0], /Last known location: unknown since 16:00/); // rule 01, Almaty time
    assert.match(texts[0], /openstreetmap\.org\/\?mlat=43\.05061&mlon=76\.98502/);
    assert.deepEqual(sent.filter((s) => s.pin).map((s) => s.pin), [[43.05061, 76.98502], [43.05061, 76.98502]]);
    assert.equal(notified.inc1, NOW);
    assert.equal(notifications.length, 2);

    // Next minute: nothing is sent twice (RULE 02: one incident, one alert per contact).
    sent.length = 0;
    const r2 = await runNotifyJob(store, bot, NOW + MIN);
    assert.equal(r2.alertsSent, 0);
    assert.equal(sent.length, 0);
  });

  it('RULE 04: a failed delivery is retried, never counted as notified, and given up after MAX_ATTEMPTS', async () => {
    const { store, notified, notifications } = fakeStore({ incidents: [incident()] });
    const { bot } = fakeBot([111, 222]); // both contacts blocked the bot
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) await runNotifyJob(store, bot, NOW + i * MIN);
    assert.equal(notified.inc1, undefined);
    assert.ok(notifications.every((n) => n.sentAt === null && n.attempts === MAX_ATTEMPTS && n.lastError?.includes('blocked')));
  });

  it('one contact failing does not stop the other, and the incident still counts as notified', async () => {
    const { store, notified } = fakeStore({ incidents: [incident()] });
    const { bot, sent } = fakeBot([111]);
    const r = await runNotifyJob(store, bot, NOW);
    assert.deepEqual([r.alertsSent, r.failed], [1, 1]);
    assert.equal(sent[0].chatId, 222);
    assert.equal(notified.inc1, NOW);
  });

  it('SOS from the phone is kept in the message even without server GPS points', async () => {
    const { store } = fakeStore({ incidents: [incident({ reasons: ['MANUAL_SOS'], hike: { ...incident().hike, plannedReturnAt: NOW + 60 * MIN } })] });
    const { bot, sent } = fakeBot();
    await runNotifyJob(store, bot, NOW);
    assert.match(sent[0].text!, /Elnur pressed SOS in the app\./);
  });

  it('SOS after the overdue alert: each contact gets ONE urgent SOS update, and "notified" again only after it', async () => {
    const inc = incident();
    const { store, notified } = fakeStore({ incidents: [inc] });
    const { bot, sent } = fakeBot();
    await runNotifyJob(store, bot, NOW); // overdue alert to both
    sent.length = 0;
    // The hiker presses SOS; the DB trigger cleared contact_notified_at.
    inc.reasons = ['RETURN_OVERDUE', 'MANUAL_SOS'];
    inc.contactNotifiedAt = null;
    delete notified.inc1;
    const r = await runNotifyJob(store, bot, NOW + 5 * MIN);
    assert.equal(r.alertsSent, 2);
    const texts = sent.filter((x) => x.text).map((x) => x.text!);
    assert.equal(texts.length, 2);
    assert.match(texts[0], /^‼️ URGENT UPDATE: Elnur has now pressed SOS in the app\.\n\n🚨 HIKE SAFE alert for Aigerim\n/);
    assert.match(texts[0], /Elnur pressed SOS in the app\./);
    assert.equal(notified.inc1, NOW + 5 * MIN, 'notified again after the SOS update was confirmed');
    sent.length = 0;
    await runNotifyJob(store, bot, NOW + 6 * MIN);
    assert.equal(sent.length, 0, 'never twice');
  });

  it('an alert that already said SOS is not followed by an SOS update; a failed SOS update is retried', async () => {
    const inc = incident({ reasons: ['RETURN_OVERDUE', 'MANUAL_SOS'] });
    const { store } = fakeStore({ incidents: [inc] });
    const { bot, sent } = fakeBot();
    await runNotifyJob(store, bot, NOW);
    sent.length = 0;
    await runNotifyJob(store, bot, NOW + MIN);
    assert.equal(sent.length, 0);

    const inc2 = incident({ id: 'inc2' });
    const two = fakeStore({ incidents: [inc2] });
    await runNotifyJob(two.store, fakeBot().bot, NOW);
    inc2.reasons = ['RETURN_OVERDUE', 'MANUAL_SOS'];
    const flaky = fakeBot([111]);
    await runNotifyJob(two.store, flaky.bot, NOW + MIN);
    assert.deepEqual(flaky.sent.filter((x) => x.text).map((x) => x.chatId), [222]);
    const ok = fakeBot();
    await runNotifyJob(two.store, ok.bot, NOW + 2 * MIN);
    assert.deepEqual(ok.sent.filter((x) => x.text).map((x) => x.chatId), [111], 'only the one that failed');
  });

  it('a failing SOS marker never turns a delivered first alert into a failed one', async () => {
    const { store, notifications } = fakeStore({ incidents: [incident({ reasons: ['MANUAL_SOS'] })] });
    const save = store.saveNotification;
    store.saveNotification = async (row) => {
      if (row.kind === 'SOS') throw new Error('violates check constraint "notifications_kind_check"');
      return save(row);
    };
    const { bot, sent } = fakeBot();
    const r = await runNotifyJob(store, bot, NOW);
    assert.deepEqual([r.alertsSent, r.failed], [2, 0]);
    assert.ok(notifications.every((n) => n.kind === 'ALERT' && n.sentAt === NOW), 'delivered, not retried as failed');
    // (Without the marker the next run sends an SOS update: that is why the migration runs before the deploy.)
    await assert.doesNotReject(runNotifyJob(store, bot, NOW + MIN), 'the job never crashes on a log write');
  });

  it('first alert gave up (Telegram down), then SOS: the contact still gets the SOS', async () => {
    const inc = incident();
    const { store } = fakeStore({ incidents: [inc] });
    const down = fakeBot([111, 222]);
    for (let i = 0; i < MAX_ATTEMPTS; i++) await runNotifyJob(store, down.bot, NOW + i * MIN);
    inc.reasons = ['RETURN_OVERDUE', 'MANUAL_SOS'];
    const up = fakeBot();
    const r = await runNotifyJob(store, up.bot, NOW + 10 * MIN);
    assert.equal(r.alertsSent, 2);
    assert.match(up.sent[0].text!, /pressed SOS/);
  });

  it('"back safe" goes only to contacts who got the alert, once', async () => {
    const { store, notifications } = fakeStore({ incidents: [incident()] });
    const { bot, sent } = fakeBot([222]); // Dana never got the alert
    await runNotifyJob(store, bot, NOW);
    const resolved = incident({ status: 'RESOLVED', resolvedAt: NOW + 30 * MIN, contactNotifiedAt: NOW });
    const { store: store2 } = fakeStore({ incidents: [resolved] });
    // Same delivery log as before:
    store2.notifications = async (id) => notifications.filter((n) => n.incidentId === id);
    store2.saveNotification = store.saveNotification;
    sent.length = 0;
    const r = await runNotifyJob(store2, bot, NOW + 31 * MIN);
    assert.equal(r.backSafeSent, 1);
    assert.deepEqual(sent.map((s) => s.chatId), [111]);
    assert.match(sent[0].text!, /finished at 18:30 \("I'm back safe"\)/);
    sent.length = 0;
    await runNotifyJob(store2, bot, NOW + 32 * MIN);
    assert.equal(sent.length, 0);
  });
});

describe('telegram helpers', () => {
  it('reads the link code from /start and rejects junk', () => {
    assert.equal(parseStartCode('/start 0123456789abcdef0123456789abcdef'), '0123456789abcdef0123456789abcdef');
    assert.equal(parseStartCode('/start@HikeSafeBot 0123456789abcdef0123456789abcdef'), '0123456789abcdef0123456789abcdef');
    assert.equal(parseStartCode('/start'), null);
    assert.equal(parseStartCode('/start short'), null);
    assert.equal(parseStartCode('/start abc&telegram_chat_id=eq.1'), null); // no query-string injection
    assert.equal(telegramStartLink('HikeSafeBot', 'abc'), 'https://t.me/HikeSafeBot?start=abc');
    assert.equal(almatyTime(NOW), '18:00');
  });
});

describe('telegram webhook', () => {
  const CODE = '0123456789abcdef0123456789abcdef';
  function linkStore(hikerLang: 'en' | 'ru' | 'kk' = 'en') {
    const links: Record<string, number | null> = { c1: null };
    const store: LinkStore = {
      async findContactByCode(code) { return code === CODE ? { id: 'c1', userId: 'u1', name: 'Aigerim' } : null; },
      async linkChat(contactId, chatId) { links[contactId] = chatId; },
      async unlinkChat(chatId) { let n = 0; for (const k of Object.keys(links)) if (links[k] === chatId) { links[k] = null; n++; } return n; },
      async hiker() { return { name: 'Elnur', lang: hikerLang }; },
    };
    return { store, links };
  }
  const msg = (text: string, type = 'private') => ({ message: { chat: { id: 555, type }, text } });

  it('/start <code> links the chat and welcomes the contact', async () => {
    const { store, links } = linkStore();
    const { bot, sent } = fakeBot();
    await handleTelegramUpdate(msg(`/start ${CODE}`), store, bot);
    assert.equal(links.c1, 555);
    assert.equal(sent[0].text, BOT_TEXT.linked('Elnur', 'Aigerim'));
    assert.match(sent[0].text!, /does not call 112/);
  });

  it('wrong code, plain text and group chats never link anything', async () => {
    const { store, links } = linkStore();
    const { bot, sent } = fakeBot();
    await handleTelegramUpdate(msg('/start ffffffffffffffffffffffffffffffff'), store, bot);
    await handleTelegramUpdate(msg('hello'), store, bot);
    await handleTelegramUpdate(msg(`/start ${CODE}`, 'group'), store, bot);
    await handleTelegramUpdate({ edited_message: {} }, store, bot);
    assert.equal(links.c1, null);
    assert.deepEqual(sent.map((s) => s.text), [BOT_TEXT.invalid, BOT_TEXT.help]);
  });

  it('/stop disconnects the chat', async () => {
    const { store, links } = linkStore();
    const { bot, sent } = fakeBot();
    await handleTelegramUpdate(msg(`/start ${CODE}`), store, bot);
    await handleTelegramUpdate(msg('/stop'), store, bot);
    assert.equal(links.c1, null);
    assert.equal(sent.at(-1)?.text, BOT_TEXT.stopped);
  });

  it('the welcome is in the hiker\'s language; help / stop in the contact\'s own Telegram language', async () => {
    const { store } = linkStore('kk');
    const { bot, sent } = fakeBot();
    await handleTelegramUpdate(msg(`/start ${CODE}`), store, bot);
    assert.equal(sent[0].text, BOT_TEXTS.kk.linked('Elnur', 'Aigerim'));
    assert.match(sent[0].text!, /112/);
    await handleTelegramUpdate({ message: { chat: { id: 555, type: 'private' }, text: 'привет', from: { language_code: 'ru' } } }, store, bot);
    assert.equal(sent.at(-1)?.text, BOT_TEXTS.ru.help);
  });
});
