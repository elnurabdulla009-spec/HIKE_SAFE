// Local (on-device) SQLite schema. Versioned with PRAGMA user_version:
// add a new entry to MIGRATIONS, never edit an old one (phones already ran it).
import type { SqlDb } from './sqlDb.ts';

const MIGRATIONS: string[] = [
  // v1 — GPS points recorded on the phone + small key/value state for the background task.
  `
  CREATE TABLE IF NOT EXISTS location_points (
    id          TEXT PRIMARY KEY,      -- uuidv4 on device; the same id goes to Supabase later
    hike_id     TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,      -- epoch ms
    lat         REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng         REAL NOT NULL CHECK (lng BETWEEN -180 AND 180),
    accuracy_m  REAL CHECK (accuracy_m >= 0),
    synced_at   INTEGER                -- NULL = not on the server yet (sync stage)
  );
  -- The OS may deliver the same batch twice: one fix per hike per millisecond.
  CREATE UNIQUE INDEX IF NOT EXISTS lp_hike_time ON location_points (hike_id, recorded_at);
  CREATE TABLE IF NOT EXISTS tracking_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // v2 — local copy of each hike (+ pending SOS and last known incident), so the live screen and
  // its SOS buttons work without network. One JSON record per hike (src/domain/localFirst.ts).
  `
  CREATE TABLE IF NOT EXISTS local_hikes (
    id          TEXT PRIMARY KEY,      -- the hike id (same as on the server)
    user_id     TEXT NOT NULL,
    status      TEXT NOT NULL,         -- ACTIVE | COMPLETED | CANCELLED (copy of data.hike.status)
    started_at  INTEGER NOT NULL,
    data        TEXT NOT NULL,         -- JSON LocalHikeRecord
    updated_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS lh_user_status ON local_hikes (user_id, status, started_at);
  -- A confirmed SOS, in its own row: one atomic INSERT, never overwritten by a status refresh
  -- that read the hike before the SOS. Deleted only when the server has MANUAL_SOS.
  CREATE TABLE IF NOT EXISTS sos_requests (
    hike_id      TEXT PRIMARY KEY,
    requested_at INTEGER NOT NULL
  );
  `,
  // v3 — "I'm back safe" pressed without network: kept until the server closed the hike (rule 03).
  // (sos_requests again, for a test build that ran an early v2 without it.)
  `
  CREATE TABLE IF NOT EXISTS sos_requests (
    hike_id      TEXT PRIMARY KEY,
    requested_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS finish_requests (
    hike_id     TEXT PRIMARY KEY,
    finished_at INTEGER NOT NULL
  );
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export async function migrate(db: SqlDb): Promise<void> {
  // WAL lets the background task write while the screen reads.
  await db.execAsync('PRAGMA journal_mode = WAL;');
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
  const current = row?.user_version ?? 0;
  for (let v = current; v < MIGRATIONS.length; v++) {
    // Each step and its version bump commit together, so a crash cannot half-apply it.
    await db.execAsync(`BEGIN; ${MIGRATIONS[v]} PRAGMA user_version = ${v + 1}; COMMIT;`);
  }
}
