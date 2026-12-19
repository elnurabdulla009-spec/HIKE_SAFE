/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSqlitePointSink } from './local/pointSink.ts';
import { migrate } from './local/schema.ts';
import type { SqlDb, SqlValue } from './local/sqlDb.ts';
import { UPLOAD_BATCH, uploadFixes } from './pointUpload.ts';

function nodeDb(): SqlDb {
  const raw = new DatabaseSync(':memory:');
  return {
    async execAsync(sql) { raw.exec(sql); },
    async runAsync(sql, params: SqlValue[]) { return { changes: Number(raw.prepare(sql).run(...params).changes) }; },
    async getAllAsync<T>(sql: string, params: SqlValue[]) { return raw.prepare(sql).all(...params) as T[]; },
    async getFirstAsync<T>(sql: string, params: SqlValue[]) { return (raw.prepare(sql).get(...params) as T | undefined) ?? null; },
  };
}

/** Fake server table: insert ignoring known ids (ON CONFLICT DO NOTHING). */
function fakeServer(opts: { failAfter?: number } = {}) {
  const rows = new Map<string, Record<string, unknown>>();
  let calls = 0;
  const client = {
    from(table: string) {
      assert.equal(table, 'location_points');
      return {
        async upsert(batch: Record<string, unknown>[], o: { onConflict: string; ignoreDuplicates: boolean }) {
          assert.deepEqual(o, { onConflict: 'id', ignoreDuplicates: true }, 'never an UPDATE (append-only)');
          calls++;
          if (opts.failAfter !== undefined && calls > opts.failAfter) return { error: { message: 'Network request failed' } };
          for (const r of batch) if (!rows.has(r.id as string)) rows.set(r.id as string, r);
          return { error: null };
        },
      };
    },
  } as unknown as SupabaseClient;
  return { client, rows, calls: () => calls };
}

const T0 = Date.UTC(2026, 11, 20, 8, 0);
const fixes = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ lat: 43.1, lng: 77.0, timestamp: T0 + (from + i) * 60_000, accuracy: 8 }));

describe('GPS upload', () => {
  it('uploads the phone ids and marks them synced; a second run sends nothing', async () => {
    const db = nodeDb(); await migrate(db);
    const sink = createSqlitePointSink(db);
    await sink.add('h1', fixes(3));
    await sink.add('h2', fixes(2));
    const server = fakeServer();
    assert.equal(await uploadFixes(server.client, sink, 'h1'), 3);
    assert.equal(await sink.unsyncedCount('h1'), 0);
    assert.equal(await sink.unsyncedCount('h2'), 2, 'other hikes untouched');
    const sent = [...server.rows.values()];
    assert.deepEqual(Object.keys(sent[0]).sort(), ['accuracy_m', 'hike_id', 'id', 'lat', 'lng', 'recorded_at']);
    assert.equal(sent[0].recorded_at, new Date(T0).toISOString());
    assert.equal(await uploadFixes(server.client, sink, 'h1'), 0);
    assert.equal(server.calls(), 1);
  });

  it('big backlogs go in batches; a failure keeps the rest for next time (nothing lost, nothing doubled)', async () => {
    const db = nodeDb(); await migrate(db);
    const sink = createSqlitePointSink(db);
    await sink.add('h1', fixes(UPLOAD_BATCH * 2 + 10));
    const server = fakeServer({ failAfter: 1 });
    await assert.rejects(uploadFixes(server.client, sink, 'h1'), /Upload GPS failed/);
    assert.equal(await sink.unsyncedCount('h1'), UPLOAD_BATCH + 10, 'the first batch is synced, the rest waits');
    const ok = fakeServer();
    for (const [id, r] of server.rows) ok.rows.set(id, r);
    assert.equal(await uploadFixes(ok.client, sink, 'h1'), UPLOAD_BATCH + 10);
    assert.equal(ok.rows.size, UPLOAD_BATCH * 2 + 10);
  });

  it('the oldest fixes go first', async () => {
    const db = nodeDb(); await migrate(db);
    const sink = createSqlitePointSink(db);
    await sink.add('h1', [...fixes(2, 10), ...fixes(2, 0)]);
    const first = await sink.unsynced('h1', 1);
    assert.equal(first[0].timestamp, T0);
  });
});
