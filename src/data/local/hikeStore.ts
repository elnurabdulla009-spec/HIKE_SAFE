// The phone's copy of hikes (local first). Read when the server cannot be reached, so the
// live screen — and its SOS / Call 112 buttons — opens even in the mountains without network.
import type { LocalHikeRecord } from '../../domain/localFirst.ts';
import type { SqlDb } from './sqlDb.ts';

export interface HikeStore {
  get(hikeId: string): Promise<LocalHikeRecord | null>;
  put(rec: LocalHikeRecord, now?: number): Promise<void>;
  /** The newest ACTIVE hike of this user on this phone. */
  active(userId: string): Promise<LocalHikeRecord | null>;
  /**
   * The server says this user's only active hike is `keepId` (or none): every other local
   * ACTIVE copy is out of date (finished on the server, e.g. from another phone).
   */
  closeOthers(userId: string, keepId: string | null, now?: number): Promise<number>;
}

const parse = (raw: string | undefined): LocalHikeRecord | null => {
  if (!raw) return null;
  try { return JSON.parse(raw) as LocalHikeRecord; } catch { return null; }
};

export function createHikeStore(db: SqlDb): HikeStore {
  return {
    async get(hikeId) {
      const row = await db.getFirstAsync<{ data: string }>('SELECT data FROM local_hikes WHERE id = ?', [hikeId]);
      return parse(row?.data);
    },

    async put(rec, now = Date.now()) {
      await db.runAsync(
        `INSERT INTO local_hikes (id, user_id, status, started_at, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, status = excluded.status,
           started_at = excluded.started_at, data = excluded.data, updated_at = excluded.updated_at`,
        [rec.hike.id, rec.userId, rec.hike.status, rec.hike.startedAt, JSON.stringify(rec), now],
      );
    },

    async active(userId) {
      const row = await db.getFirstAsync<{ data: string }>(
        "SELECT data FROM local_hikes WHERE user_id = ? AND status = 'ACTIVE' ORDER BY started_at DESC LIMIT 1",
        [userId],
      );
      return parse(row?.data);
    },

    async closeOthers(userId, keepId, now = Date.now()) {
      const rows = await db.getAllAsync<{ data: string }>(
        "SELECT data FROM local_hikes WHERE user_id = ? AND status = 'ACTIVE' AND id IS NOT ?",
        [userId, keepId],
      );
      let closed = 0;
      for (const row of rows) {
        const rec = parse(row.data);
        if (!rec) continue;
        // The server is the truth here; "COMPLETED" only means "not active any more".
        await this.put({ ...rec, hike: { ...rec.hike, status: 'COMPLETED' }, sosRequestedAt: null }, now);
        closed++;
      }
      return closed;
    },
  };
}
