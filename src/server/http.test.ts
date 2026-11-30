/// <reference types="node" />
// End-to-end test of the Edge Function entry points with a fake network:
// PostgREST (Supabase Data API) and the Telegram Bot API are simulated by `fakeFetch`.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { notifyHttp, sameSecret, webhookHttp } from './http.ts';

const NOW = Date.UTC(2026, 11, 6, 13, 0);
const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  TELEGRAM_BOT_TOKEN: '123:secret-token',
  NOTIFY_SECRET: 'cron-secret',
  TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
};
const env = (k: string) => ENV[k];

function fakeFetch() {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    if (url.startsWith('https://api.telegram.org/bot123:secret-token/')) return reply({ ok: true, result: {} });
    const path = url.replace('https://project.supabase.co/rest/v1/', '');
    if (method === 'GET' && path.startsWith('incidents?status=eq.OPEN')) {
      return reply([{
        id: 'inc1', user_id: 'u1', status: 'OPEN', reasons: ['RETURN_OVERDUE'], resolved_at: null, contact_notified_at: null,
        hike: { id: 'h1', destination: 'Kok-Zhailau', route: [], started_at: new Date(NOW - 6 * 3_600_000).toISOString(),
          planned_return_at: new Date(NOW - 50 * 60_000).toISOString(), status: 'ACTIVE' },
      }]);
    }
    if (method === 'GET' && path.startsWith('incidents?status=eq.RESOLVED')) return reply([]);
    if (method === 'GET' && path.startsWith('trusted_contacts?user_id=eq.u1')) return reply([{ id: 'c1', name: 'Aigerim', telegram_chat_id: 111 }]);
    if (method === 'GET' && path.startsWith('trusted_contacts?telegram_link_code=eq.0123456789abcdef0123456789abcdef')) {
      return reply([{ id: 'c1', user_id: 'u1', name: 'Aigerim' }]);
    }
    if (method === 'GET' && path.startsWith('trusted_contacts?telegram_link_code=')) return reply([]);
    if (method === 'GET' && path.startsWith('notifications?')) return reply([]);
    if (method === 'GET' && path.startsWith('location_points?')) return reply([]);
    if (method === 'GET' && path.startsWith('profiles?')) return reply([{ display_name: 'Elnur' }]);
    if (method === 'POST' && path.startsWith('notifications?on_conflict=')) return new Response(null, { status: 201 });
    if (method === 'PATCH') return reply([{}]);
    return reply({ message: 'unexpected ' + method + ' ' + path }, 404);
  }) as typeof fetch;
  return { fn, calls };
}

const post = (path: string, headers: Record<string, string>, body: unknown = {}) =>
  new Request(`https://project.supabase.co/functions/v1/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

describe('Edge Function entry points', () => {
  it('compares secrets exactly', () => {
    assert.equal(sameSecret('abc', 'abc'), true);
    assert.equal(sameSecret('abd', 'abc'), false);
    assert.equal(sameSecret('abcd', 'abc'), false);
    assert.equal(sameSecret(null, 'abc'), false);
    assert.equal(sameSecret('abc', undefined), false);
  });

  it('notify-contacts refuses calls without the cron secret', async () => {
    const { fn, calls } = fakeFetch();
    assert.equal((await notifyHttp(post('notify-contacts', {}), env, fn, NOW)).status, 401);
    assert.equal((await notifyHttp(post('notify-contacts', { Authorization: 'Bearer wrong' }), env, fn, NOW)).status, 401);
    assert.equal(calls.length, 0);
  });

  it('notify-contacts sends the alert, logs it, and sets contact_notified_at only after Telegram said ok', async () => {
    const { fn, calls } = fakeFetch();
    const res = await notifyHttp(post('notify-contacts', { Authorization: 'Bearer cron-secret' }), env, fn, NOW);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { alertsSent: 1, backSafeSent: 0, failed: 0 });

    const tg = calls.filter((c) => c.url.includes('api.telegram.org'));
    assert.equal(tg.length, 1); // no GPS points on the server → no map pin
    const msg = tg[0].body as { chat_id: number; text: string };
    assert.equal(msg.chat_id, 111);
    assert.match(msg.text, /Elnur planned to return from Kok-Zhailau by 17:10 and is now 50 min late/);
    assert.match(msg.text, /Last known location: unknown \(no GPS fix since the hike started\)/);

    const log = calls.find((c) => c.url.includes('notifications?on_conflict=incident_id,contact_id,kind'));
    assert.equal((log?.body as { kind: string; sent_at: string }).kind, 'ALERT');
    const mark = calls.find((c) => c.method === 'PATCH' && c.url.includes('incidents?id=eq.inc1&contact_notified_at=is.null'));
    assert.ok(mark, 'incident marked as notified');
    // Order: the incident is marked only AFTER the Telegram call.
    assert.ok(calls.indexOf(mark) > calls.indexOf(tg[0]));
    // The service key goes only to Supabase, the bot token only to Telegram.
    assert.ok(calls.every((c) => !c.url.includes('service-key')));
  });

  it('telegram-webhook needs Telegram\'s secret header, then links the contact', async () => {
    const { fn, calls } = fakeFetch();
    const update = { message: { chat: { id: 555, type: 'private' }, text: '/start 0123456789abcdef0123456789abcdef' } };
    assert.equal((await webhookHttp(post('telegram-webhook', {}, update), env, fn)).status, 401);
    assert.equal(calls.length, 0);

    const res = await webhookHttp(post('telegram-webhook', { 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' }, update), env, fn);
    assert.equal(res.status, 200);
    const link = calls.find((c) => c.method === 'PATCH' && c.url.includes('trusted_contacts?id=eq.c1'));
    assert.deepEqual(link?.body, { telegram_chat_id: 555 });
    const welcome = calls.find((c) => c.url.endsWith('/sendMessage'));
    assert.match((welcome?.body as { text: string }).text, /You are now Elnur's trusted contact/);
  });

  it('a server without configuration answers 500 instead of crashing', async () => {
    const { fn } = fakeFetch();
    const res = await notifyHttp(post('notify-contacts', { Authorization: 'Bearer cron-secret' }), (k) => (k === 'NOTIFY_SECRET' ? 'cron-secret' : undefined), fn, NOW);
    assert.equal(res.status, 500);
  });
});
