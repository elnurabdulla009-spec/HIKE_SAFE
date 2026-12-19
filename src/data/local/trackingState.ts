// Small state the background GPS task keeps on disk.
// The task wakes up in a fresh JS context (screen off, app in background), so it cannot
// read React state: it learns the hike id from disk. No id stored = do not record.
import type { SqlDb } from './sqlDb.ts';

const KEY = 'tracked_hike_id';
const BATTERY = 'battery';
const PROFILE = 'tracking_profile';

async function get(db: SqlDb, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM tracking_state WHERE key = ?', [key]);
  return row?.value ?? null;
}

async function set(db: SqlDb, key: string, value: string): Promise<void> {
  await db.runAsync('INSERT OR REPLACE INTO tracking_state (key, value) VALUES (?, ?)', [key, value]);
}

export async function getTrackedHikeId(db: SqlDb): Promise<string | null> {
  return get(db, KEY);
}

export async function setTrackedHikeId(db: SqlDb, hikeId: string): Promise<void> {
  await set(db, KEY, hikeId);
}

export async function clearTrackedHikeId(db: SqlDb): Promise<void> {
  await db.runAsync('DELETE FROM tracking_state WHERE key IN (?, ?)', [KEY, PROFILE]);
}

export interface BatteryReading {
  /** 0..1 */
  level: number;
  /** Epoch ms when it was read. */
  at: number;
}

/** The last battery level the task read. Feeds the risk engine (LOW_BATTERY) and the GPS profile. */
export async function getBattery(db: SqlDb): Promise<BatteryReading | null> {
  const raw = await get(db, BATTERY);
  if (!raw) return null;
  try {
    const b = JSON.parse(raw) as BatteryReading;
    return Number.isFinite(b.level) && b.level >= 0 && b.level <= 1 && Number.isFinite(b.at) ? b : null;
  } catch {
    return null;
  }
}

export async function setBattery(db: SqlDb, reading: BatteryReading): Promise<void> {
  await set(db, BATTERY, JSON.stringify(reading));
}

/** Which battery profile the OS location request currently uses (null = not started). */
export async function getTrackingProfile(db: SqlDb): Promise<string | null> {
  return get(db, PROFILE);
}

export async function setTrackingProfile(db: SqlDb, name: string): Promise<void> {
  await set(db, PROFILE, name);
}
