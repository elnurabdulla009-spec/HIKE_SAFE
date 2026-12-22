/// <reference types="node" />
// The REAL backend logic (realApiCore.ts) against a fake Supabase server that can be online,
// offline or hanging, with the phone's SQLite on node:sqlite. Covers what must work in the
// mountains: open the live screen offline, SOS offline, back online, overlapping refreshes.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { AuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
import type { LiveStatus } from './api.ts';
import { createHikeStore } from './local/hikeStore.ts';
import { createSqlitePointSink } from './local/pointSink.ts';
import { migrate } from './local/schema.ts';
import type { SqlDb, SqlValue } from './local/sqlDb.ts';
import { createRealApiCore } from './realApiCore.ts';

type Row = Record<string, unknown>;
type Mode = 'online' | 'offline' | 'hang';

/** A tiny in-memory PostgREST + Auth, enough for realApiCore. */
class FakeServer {
  mode: Mode = 'online';
  /** 'offline' auth: Supabase cannot refresh the token. 'signedOut': no session at all. */
  auth: 'ok' | 'offline' | 'signedOut' = 'ok';
  tables: Record<string, Row[]> = { hikes: [], incidents: [], location_points: [], trusted_contacts: [], profiles: [] };
  /** auth.updateUser({ data }) lands here, like Supabase's user_metadata. */
  userMetadata: Record<string, unknown> = {};
  readonly user = { id: 'user-1', email: 'aigerim@example.com' };

  client(): SupabaseClient {
    const server = this;
    const never = new Promise<never>(() => {});
    return {
      auth: {
        async getSession() {
          if (server.mode === 'hang') return never;
          if (server.auth === 'offline' || server.mode === 'offline') {
            return { data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) };
          }
          if (server.auth === 'signedOut') return { data: { session: null }, error: null };
          return { data: { session: { user: { ...server.user, user_metadata: server.userMetadata } } }, error: null };
        },
        async updateUser(u: { data: Record<string, unknown> }) {
          if (server.mode === 'hang') return never;
          if (server.mode === 'offline') return { data: { user: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) };
          Object.assign(server.userMetadata, u.data);
          return { data: { user: { ...server.user, user_metadata: server.userMetadata } }, error: null };
        },
      },
      from: (table: string) => new Query(server, table),
    } as unknown as SupabaseClient;
  }
}

class Query {
  private op: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private filters: ((r: Row) => boolean)[] = [];
  private values: Row | null = null;
  private head = false;
  private one: 'maybe' | 'single' | null = null;
  private sort: { col: string; asc: boolean } | null = null;
  private max = Infinity;
  private server: FakeServer;
  private table: string;
  constructor(server: FakeServer, table: string) { this.server = server; this.table = table; }

  select(_cols?: string, opts?: { head?: boolean }) { if (opts?.head) this.head = true; return this; }
  insert(v: Row) { this.op = 'insert'; this.values = v; return this; }
  private many: Row[] | null = null;
  private merge: Row | null = null;
  upsert(v: Row[] | Row, o: { ignoreDuplicates?: boolean; onConflict?: string }) {
    if (Array.isArray(v)) { assert.equal(o.ignoreDuplicates, true); this.op = 'insert'; this.many = v; return this; }
    this.op = 'insert'; this.merge = v; return this; // insert or update by primary key (profiles)
  }
  update(v: Row) { this.op = 'update'; this.values = v; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(c: string, v: unknown) { this.filters.push((r) => r[c] === v); return this; }
  in(c: string, v: unknown[]) { this.filters.push((r) => v.includes(r[c])); return this; }
  gte(c: string, v: string) { this.filters.push((r) => String(r[c]) >= v); return this; }
  order(col: string, o?: { ascending?: boolean }) { this.sort = { col, asc: o?.ascending !== false }; return this; }
  limit(n: number) { this.max = n; return this; }
  maybeSingle() { this.one = 'maybe'; return this; }
  single() { this.one = 'single'; return this; }

  then<T>(resolve: (r: { data: unknown; error: unknown; count?: number }) => T, reject?: (e: unknown) => T) {
    if (this.server.mode === 'hang') return new Promise<never>(() => {}).then(resolve, reject);
    // supabase-js does not throw on a network error: it answers with an error object.
    if (this.server.mode === 'offline') return Promise.resolve({ data: null, error: { message: 'TypeError: Network request failed' } }).then(resolve, reject);
    try { return Promise.resolve(this.run()).then(resolve, reject); } catch (e) { return Promise.reject(e).then(resolve, reject); }
  }

  private run(): { data: unknown; error: unknown; count?: number } {
    const rows = this.server.tables[this.table];
    // RLS: without a session the server shows nothing.
    const visible = this.server.auth === 'ok' ? rows : [];
    const match = (r: Row) => this.filters.every((f) => f(r));
    let out: Row[];
    if (this.op === 'insert' && this.merge) {
      const existing = rows.find((x) => x.id === this.merge!.id);
      if (existing) Object.assign(existing, this.merge); else rows.push({ ...this.merge });
      return { data: null, error: null };
    }
    if (this.op === 'insert' && this.many) {
      for (const r of this.many) if (!rows.some((x) => x.id === r.id)) rows.push({ ...r, user_id: this.server.user.id });
      return { data: null, error: null };
    }
    if (this.op === 'insert') {
      const row = { ...this.values } as Row;
      if (this.table === 'incidents') {
        if (rows.some((r) => r.id === row.id || r.hike_id === row.hike_id)) {
          return { data: null, error: { code: '23505', message: 'duplicate key' } };
        }
        Object.assign(row, { status: 'OPEN', opened_at: new Date().toISOString(), updated_at: new Date().toISOString(), resolved_at: null, contact_notified_at: null });
      }
      rows.push(row);
      out = [row];
    } else if (this.op === 'update') {
      out = visible.filter(match);
      out.forEach((r) => {
        // Like trigger incidents_sos_renotify: SOS on a notified incident = not notified about the SOS yet.
        const newSos = this.table === 'incidents' && (this.values?.reasons as string[] | undefined)?.includes('MANUAL_SOS')
          && !(r.reasons as string[]).includes('MANUAL_SOS');
        Object.assign(r, this.values, this.table === 'incidents' ? { updated_at: new Date().toISOString() } : {});
        if (newSos) r.contact_notified_at = null;
      });
    } else if (this.op === 'delete') {
      out = visible.filter(match);
      this.server.tables[this.table] = rows.filter((r) => !out.includes(r));
    } else {
      out = visible.filter(match);
    }
    if (this.sort) {
      const { col, asc } = this.sort;
      out = [...out].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1));
    }
    out = out.slice(0, this.max);
    if (this.head) return { data: null, error: null, count: out.length };
    if (this.one === 'single') return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { message: 'not one row' } };
    if (this.one === 'maybe') return { data: out[0] ?? null, error: null };
    return { data: out, error: null };
  }
}

function nodeDb(): SqlDb {
  const raw = new DatabaseSync(':memory:');
  return {
    async execAsync(sql) { raw.exec(sql); },
    async runAsync(sql, params: SqlValue[]) { return { changes: Number(raw.prepare(sql).run(...params).changes) }; },
    async getAllAsync<T>(sql: string, params: SqlValue[]) { return raw.prepare(sql).all(...params) as T[]; },
    async getFirstAsync<T>(sql: string, params: SqlValue[]) { return (raw.prepare(sql).get(...params) as T | undefined) ?? null; },
  };
}

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

async function setup() {
  const server = new FakeServer();
  server.tables.trusted_contacts.push({ id: 'c1', user_id: 'user-1', name: 'Aigerim', phone: '+77011234567', telegram_chat_id: null, telegram_link_code: 'x' });
  const db = nodeDb();
  await migrate(db);
  const kv = new Map<string, string>();
  const api = createRealApiCore({
    db: () => server.client(),
    storage: {
      async getItem(k) { return kv.get(k) ?? null; },
      async setItem(k, v) { kv.set(k, v); },
      async removeItem(k) { kv.delete(k); },
    },
    hikeStore: async () => createHikeStore(db),
    pointSink: async () => createSqlitePointSink(db),
    battery: async () => null,
    tracking: { async requestPermissions() {}, async start() {}, async stop() {}, async ensure() {} },
    timeoutMs: 40,
    actionTimeoutMs: 60,
    pollMs: 10,
    fallbackSessionMs: 0,
  });
  // A GPS fix on the phone, so the hike is not "no fix".
  const addFix = async (hikeId: string) =>
    createSqlitePointSink(db).add(hikeId, [{ lat: 43.15, lng: 77.05, timestamp: Date.now() - 30_000, accuracy: 8 }]);
  const store = createHikeStore(db);
  return { server, api, addFix, store };
}

/** Subscribes like the live screen and resolves with the first status matching `pred`. */
function waitFor(api: ReturnType<typeof createRealApiCore>, hikeId: string, pred: (s: LiveStatus) => boolean, ms = 2_000): Promise<LiveStatus> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { stop(); reject(new Error('no matching status')); }, ms);
    const stop = api.subscribeLiveStatus(hikeId, (s) => {
      if (pred(s)) { clearTimeout(timer); stop(); resolve(s); }
    });
    cleanups.push(() => { clearTimeout(timer); stop(); });
  });
}

const plan = () => ({ destination: 'Kok-Zhailau', route: [], plannedReturnAt: Date.now() + 3 * 3600_000 });

describe('real API without network (fake server)', () => {
  it('opens the active hike and its live status offline, even after the token expired', async () => {
    const { server, api, addFix } = await setup();
    await api.getSession(); // signed in once, online: the phone remembers who
    const hike = await api.startHike(plan());
    await addFix(hike.id);

    server.mode = 'offline';
    assert.ok(await api.getSession(), 'still signed in on this phone');
    assert.equal((await api.getActiveHike())?.id, hike.id, 'home finds the hike without network');
    const status = await waitFor(api, hike.id, (s) => s.network === 'OFFLINE');
    assert.equal(status.hike.id, hike.id);
    assert.equal(status.evaluation.gps, 'FRESH');
  });

  it('a hanging network never blocks the screen: the phone answers first', async () => {
    const { server, api } = await setup();
    await api.getSession();
    const hike = await api.startHike(plan());
    server.mode = 'hang';
    const t0 = Date.now();
    const first = await api.getLiveStatus(hike.id);
    assert.equal(first.hike.id, hike.id);
    assert.ok(Date.now() - t0 < 30, 'answered from the phone at once');
    assert.equal((await waitFor(api, hike.id, (s) => s.network === 'OFFLINE')).network, 'OFFLINE');
  });

  it('SOS offline: saved on the phone, honest "pending", then uploaded once with the same id', async () => {
    const { server, api, store } = await setup();
    await api.getSession();
    const hike = await api.startHike(plan());
    server.mode = 'offline';

    const sos = await api.sendSos(hike.id);
    assert.ok(sos.reasons.includes('MANUAL_SOS'));
    assert.notEqual(sos.delivery, 'CONTACT_NOTIFIED');
    assert.notEqual(sos.delivery, 'SENT_TO_SERVER');
    const offline = await waitFor(api, hike.id, (s) => s.network === 'OFFLINE' && s.sosPending);
    assert.equal(offline.incident?.delivery, 'QUEUED_OFFLINE');
    assert.equal(server.tables.incidents.length, 0, 'nothing reached the server');
    const provisionalId = offline.incident!.id;

    server.mode = 'online';
    const online = await waitFor(api, hike.id, (s) => s.network === 'ONLINE' && !s.sosPending);
    assert.equal(server.tables.incidents.length, 1, 'one hike, one incident');
    assert.equal(server.tables.incidents[0].id, provisionalId, 'uploaded with the id the phone made');
    assert.ok((server.tables.incidents[0].reasons as string[]).includes('MANUAL_SOS'));
    assert.equal(online.incident?.delivery, 'SENT_TO_SERVER', 'not "notified": only the server can say that');
    assert.equal((await store.get(hike.id))?.sosRequestedAt, null, 'the request is cleared only now');

    // More refreshes never create a second incident.
    await waitFor(api, hike.id, (s) => s.network === 'ONLINE');
    assert.equal(server.tables.incidents.length, 1);
  });

  it('SOS during a hanging refresh is not lost (the request lives in its own row)', async () => {
    const { server, api, store } = await setup();
    await api.getSession();
    const hike = await api.startHike(plan());
    server.mode = 'hang';
    const slow = api.getLiveStatus(hike.id); // a refresh starts and hangs
    await api.sendSos(hike.id);
    await slow;
    await waitFor(api, hike.id, (s) => s.network === 'OFFLINE');
    assert.ok((await store.get(hike.id))?.sosRequestedAt, 'still pending after the slow refresh wrote back');
    server.mode = 'online';
    await waitFor(api, hike.id, (s) => s.network === 'ONLINE' && !s.sosPending);
    assert.ok((server.tables.incidents[0].reasons as string[]).includes('MANUAL_SOS'));
  });

  it('SOS offline after the server already alerted the contact: merged into that incident', async () => {
    const { server, api } = await setup();
    await api.getSession();
    const hike = await api.startHike(plan());
    server.tables.incidents.push({
      id: 'srv-1', hike_id: hike.id, user_id: 'user-1', status: 'OPEN', opened_at: new Date().toISOString(),
      updated_at: new Date().toISOString(), resolved_at: null, peak_level: 'HIGH', peak_score: 60,
      reasons: ['RETURN_OVERDUE'], contact_notified_at: new Date().toISOString(),
    });
    await waitFor(api, hike.id, (s) => s.incident?.delivery === 'CONTACT_NOTIFIED');

    server.mode = 'offline';
    await api.sendSos(hike.id);
    const offline = await waitFor(api, hike.id, (s) => s.network === 'OFFLINE' && s.sosPending);
    assert.equal(offline.incident?.id, 'srv-1');
    assert.equal(offline.incident?.delivery, 'QUEUED_OFFLINE', 'the contact knows "late", not "SOS": never "notified" now');

    server.mode = 'online';
    const back = await waitFor(api, hike.id, (s) => s.network === 'ONLINE' && !s.sosPending);
    assert.equal(back.incident?.delivery, 'SENT_TO_SERVER', 'the SOS reached the server; the contact is not told yet');
    assert.equal(server.tables.incidents.length, 1);
    assert.deepEqual(server.tables.incidents[0].reasons, ['RETURN_OVERDUE', 'MANUAL_SOS']);
  });

  it('without a valid token the empty server answer never closes the hike on the phone', async () => {
    const { server, api } = await setup();
    await api.getSession();
    const hike = await api.startHike(plan());
    server.auth = 'offline'; // token cannot be refreshed, but queries would go out as anonymous
    assert.equal((await api.getActiveHike())?.id, hike.id);
    server.auth = 'ok';
    assert.equal((await api.getActiveHike())?.id, hike.id);
  });

  it('GPS fixes recorded offline reach the server once the network is back, exactly once', async () => {
    const { server, api, addFix } = await setup();
    await api.getSession();
    const hike = await api.startHike(plan());
    server.mode = 'offline';
    await addFix(hike.id);
    const offline = await waitFor(api, hike.id, (s) => s.network === 'OFFLINE');
    assert.equal(offline.queuedEvents, 1, 'one fix waits on the phone');
    assert.equal(server.tables.location_points.length, 0);
    server.mode = 'online';
    const online = await waitFor(api, hike.id, (s) => s.network === 'ONLINE' && s.queuedEvents === 0);
    assert.equal(server.tables.location_points.length, 1);
    assert.equal(online.lastFixAt !== null, true);
    await waitFor(api, hike.id, (s) => s.network === 'ONLINE');
    assert.equal(server.tables.location_points.length, 1, 'never twice');
  });

  it('"I\'m back safe" without network: closed at once, the server is told later, never re-opened', async () => {
    const { server, api, addFix } = await setup();
    await api.getSession();
    const hike = await api.startHike(plan());
    server.mode = 'offline';
    await addFix(hike.id);
    await api.finishHike(hike.id); // does not throw offline
    assert.equal(await api.getActiveHike(), null, 'home shows no active hike');
    assert.equal((await api.pendingBackSafe()).length, 1, 'home warns: the server does not know yet');
    assert.equal(server.tables.hikes[0].status, 'ACTIVE');

    server.mode = 'online';
    assert.equal(await api.getActiveHike(), null, 'the server copy (still ACTIVE) never reopens it');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(server.tables.hikes[0].status, 'COMPLETED');
    assert.equal(server.tables.location_points.length, 1, 'the last fixes went first');
    assert.deepEqual(await api.pendingBackSafe(), []);
  });

  it('a sync still waiting on the server cannot reopen a hike finished meanwhile (no GPS restart)', async () => {
    const { server, api } = await setup();
    await api.getSession();
    const hike = await api.startHike(plan());
    server.mode = 'hang';
    const slow = api.getLiveStatus(hike.id).catch(() => null); // a sync starts and hangs (times out)
    server.mode = 'online';
    await api.finishHike(hike.id);
    await slow;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(await api.getActiveHike(), null);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await api.getActiveHike(), null);
    assert.equal(server.tables.hikes[0].status, 'COMPLETED');
    assert.equal(server.tables.incidents.length, 0, 'no incident opened for a closed hike');
  });

  it('a real sign-out is not mistaken for "offline"', async () => {
    const { server, api } = await setup();
    await api.getSession();
    server.auth = 'signedOut';
    assert.equal(await api.getSession(), null);
  });

  it('a hike finished on the server (live session) is no longer active on the phone', async () => {
    const { server, api } = await setup();
    await api.getSession();
    const hike = await api.startHike(plan());
    server.tables.hikes[0].status = 'COMPLETED';
    await api.getActiveHike(); // returns the phone's copy, reconciles in the background
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await api.getActiveHike(), null);
    assert.equal(hike.status, 'ACTIVE');
  });
});

describe('real API: contacts and Telegram', () => {
  it('every contact gets a Telegram link even when the build has no EXPO_PUBLIC_TELEGRAM_BOT', async () => {
    const { api } = await setup();
    const [c] = await api.listContacts();
    // The default is the live bot: before, such a build showed "bot not configured" and nobody could connect.
    assert.equal(c.telegramLink, `https://t.me/${process.env.EXPO_PUBLIC_TELEGRAM_BOT || 'hikesafe_almaty_bot'}?start=x`);
    assert.equal(c.telegramConnected, false);
  });

  it('a hanging server cannot freeze "Save contact" or "Start hike"', async () => {
    const { server, api } = await setup();
    await api.getSession();
    server.mode = 'hang';
    await assert.rejects(api.addContact({ name: 'Dana', phone: '+77011234568' }));
    await assert.rejects(api.startHike(plan()));
  });
});

describe('real API: the hiker\'s name and language for alerts', () => {
  it('saves the name to the profile (read by the server alert) and name + language to the user', async () => {
    const { server, api } = await setup();
    await api.updateProfile({ displayName: '  Elnur ', lang: 'kk' });
    assert.deepEqual(server.tables.profiles, [{ id: 'user-1', display_name: 'Elnur' }]);
    assert.deepEqual(server.userMetadata, { display_name: 'Elnur', lang: 'kk' });
    assert.equal((await api.getSession())?.displayName, 'Elnur');
    await api.updateProfile({ lang: 'ru' }); // language only: the profile row stays
    assert.equal(server.userMetadata.lang, 'ru');
    assert.equal(server.tables.profiles.length, 1);
  });

  it('an empty name is refused; a hanging server does not freeze "Save name"', async () => {
    const { server, api } = await setup();
    await assert.rejects(api.updateProfile({ displayName: '   ' }), /Name is required/);
    await api.getSession();
    server.mode = 'hang';
    await assert.rejects(api.updateProfile({ displayName: 'Elnur' }));
  });
});
