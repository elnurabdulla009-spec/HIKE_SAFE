/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { newRecord, requestSos } from '../../domain/localFirst.ts';
import type { Hike } from '../../domain/types.ts';
import { createHikeStore } from './hikeStore.ts';
import { createSqlitePointSink } from './pointSink.ts';
import { migrate, SCHEMA_VERSION } from './schema.ts';
import type { SqlDb, SqlValue } from './sqlDb.ts';

/** Our SQL on Node's real SQLite engine, behind the same interface as expo-sqlite. */
function nodeDb(raw = new DatabaseSync(':memory:')): SqlDb {
  return {
    async execAsync(sql) { raw.exec(sql); },
    async runAsync(sql, params: SqlValue[]) { return { changes: Number(raw.prepare(sql).run(...params).changes) }; },
    async getAllAsync<T>(sql: string, params: SqlValue[]) { return raw.prepare(sql).all(...params) as T[]; },
    async getFirstAsync<T>(sql: string, params: SqlValue[]) { return (raw.prepare(sql).get(...params) as T | undefined) ?? null; },
  };
}

const T0 = Date.UTC(2026, 11, 20, 8, 0);
const hike = (id: string, startMin = 0, status: Hike['status'] = 'ACTIVE'): Hike => ({
  id, destination: 'Kok-Zhailau', route: [{ lat: 43.1, lng: 77.0 }],
  startedAt: T0 + startMin * 60_000, plannedReturnAt: T0 + 300 * 60_000, status,
});

async function setup() {
  const db = nodeDb();
  await migrate(db);
  return createHikeStore(db);
}

describe('local hike store', () => {
  it('a phone that already had v1 (GPS points) upgrades to v2 and keeps its points', async () => {
    const raw = new DatabaseSync(':memory:');
    const db = nodeDb(raw);
    // Simulate an app version that only knew schema v1.
    await migrate(db);
    raw.exec('DROP TABLE local_hikes; PRAGMA user_version = 1;');
    await createSqlitePointSink(db).add('h1', [{ lat: 43.1, lng: 77.0, timestamp: T0, accuracy: 5 }]);
    await migrate(db);
    assert.equal((raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, SCHEMA_VERSION);
    assert.equal((await createSqlitePointSink(db).recent('h1', 0)).length, 1);
    assert.equal(await createHikeStore(db).get('h1'), null);
  });

  it('stores a record and reads it back exactly (route)', async () => {
    const store = await setup();
    const rec = newRecord(hike('h1'), 'u1');
    await store.put(rec);
    assert.deepEqual(await store.get('h1'), rec);
    await store.put({ ...rec, incidentOnServer: true });
    assert.equal((await store.get('h1'))?.incidentOnServer, true, 'put again = update, not a second row');
  });

  it('a pending SOS lives in its own row: a stale put can never erase it', async () => {
    const store = await setup();
    const stale = newRecord(hike('h1'), 'u1'); // read BEFORE the SOS
    await store.put(stale);
    await store.requestSos('h1', T0 + 5_000);
    await store.requestSos('h1', T0 + 9_000); // second tap keeps the first time
    await store.put(stale); // a slow refresh writes back its old copy
    assert.equal((await store.get('h1'))?.sosRequestedAt, T0 + 5_000);
    await store.put(requestSos(stale, T0)); // and put cannot set it either
    await store.clearSos('h1');
    assert.equal((await store.get('h1'))?.sosRequestedAt, null);
    assert.equal((await store.active('u1'))?.sosRequestedAt, null);
  });

  it('"I\'m back safe" offline: closed on the phone at once, kept until the server knows', async () => {
    const store = await setup();
    await store.put(newRecord(hike('h1'), 'u1'));
    await store.requestFinish('h1', T0 + 99);
    assert.equal(await store.active('u1'), null, 'no longer active on the phone');
    assert.deepEqual(await store.pendingFinishes('u1'), [{ hikeId: 'h1', destination: 'Kok-Zhailau', finishedAt: T0 + 99 }]);
    assert.deepEqual(await store.pendingFinishes('u2'), []);
    // A stale server copy that still says ACTIVE can never reopen it (rule 03).
    await store.put(newRecord(hike('h1'), 'u1'));
    assert.equal((await store.get('h1'))?.hike.status, 'COMPLETED');
    await store.clearFinish('h1');
    assert.deepEqual(await store.pendingFinishes('u1'), []);
  });

  it('a closed hike stays closed even after its "back safe" reached the server (stale ACTIVE copy)', async () => {
    const store = await setup();
    await store.put(newRecord(hike('h1'), 'u1'));
    await store.requestFinish('h1', T0);
    await store.clearFinish('h1'); // the server got it
    await store.put(newRecord(hike('h1'), 'u1')); // a slow sync writes its old ACTIVE copy
    assert.equal((await store.get('h1'))?.hike.status, 'COMPLETED');
    assert.equal(await store.active('u1'), null);
  });

  it('retention: old fixes and old closed hikes go; active, SOS and unsent "back safe" stay', async () => {
    const db = nodeDb();
    await migrate(db);
    const store = createHikeStore(db);
    const sink = createSqlitePointSink(db);
    const old = T0 - 40 * 86_400_000;
    const fix = { lat: 43.1, lng: 77.0, timestamp: old, accuracy: 8 };
    await store.put(newRecord(hike('active'), 'u1'), old);
    await store.put(newRecord({ ...hike('closed'), status: 'COMPLETED' }, 'u1'), old);
    await store.put(newRecord({ ...hike('unsent'), status: 'ACTIVE' }, 'u1'), old);
    await store.requestFinish('unsent', old);
    for (const id of ['active', 'closed', 'unsent']) await sink.add(id, [fix, { ...fix, timestamp: T0 }]);
    await store.purgeOld(T0 - 30 * 86_400_000);
    assert.equal(await store.get('closed'), null, 'old closed hike deleted');
    assert.equal(await sink.unsyncedCount('closed'), 1, 'its recent fix stays');
    assert.ok(await store.get('active'));
    assert.equal(await sink.unsyncedCount('active'), 2, 'active hike untouched');
    assert.ok(await store.get('unsent'));
    assert.equal(await sink.unsyncedCount('unsent'), 2, 'not deleted before the server knows');
  });

  it('finds the newest active hike of THIS user only', async () => {
    const store = await setup();
    await store.put(newRecord(hike('old', 0), 'u1'));
    await store.put(newRecord(hike('new', 60), 'u1'));
    await store.put(newRecord(hike('done', 120, 'COMPLETED'), 'u1'));
    await store.put(newRecord(hike('other', 180), 'u2'));
    assert.equal((await store.active('u1'))?.hike.id, 'new');
    assert.equal((await store.active('u2'))?.hike.id, 'other');
    assert.equal(await store.active('u3'), null);
  });

  it('the server says which hike is active: other local copies stop being active', async () => {
    const store = await setup();
    await store.put(newRecord(hike('a', 0), 'u1'));
    await store.requestSos('a', T0);
    await store.put(newRecord(hike('b', 60), 'u1'));
    await store.put(newRecord(hike('x', 0), 'u2'));
    assert.equal(await store.closeOthers('u1', 'b'), 1);
    assert.equal((await store.get('a'))?.hike.status, 'COMPLETED');
    assert.equal((await store.get('a'))?.sosRequestedAt, T0, 'only the server confirming SOS may clear it');
    assert.equal((await store.active('u1'))?.hike.id, 'b');
    assert.equal(await store.closeOthers('u1', null), 1, 'no active hike on the server');
    assert.equal(await store.active('u1'), null);
    assert.equal((await store.active('u2'))?.hike.id, 'x', 'never touches another user');
  });
});
