// The phone's copy of hikes (local first). Read when the server cannot be reached, so the
// live screen — and its SOS / Call 112 buttons — opens even in the mountains without network.
import type { LocalHikeRecord } from '../../domain/localFirst.ts';
import type { SqlDb } from './sqlDb.ts';

export interface HikeStore {
  /** The record, with `sosRequestedAt` read from the SOS table. */
  get(hikeId: string): Promise<LocalHikeRecord | null>;
  /** Saves the record. Its `sosRequestedAt` is IGNORED: only requestSos / clearSos change that. */
  put(rec: LocalHikeRecord, now?: number): Promise<void>;
  /** Stores a confirmed SOS (one atomic insert; a second call keeps the first time). */
  requestSos(hikeId: string, at: number): Promise<void>;
  /** Only when the server has the SOS (or the hike is closed). */
  clearSos(hikeId: string): Promise<void>;
  /** The newest ACTIVE hike of this user on this phone. */
  active(userId: string): Promise<LocalHikeRecord | null>;
  /**
   * The server says this user's only active hike is `keepId` (or none): every other local
   * ACTIVE copy is out of date (finished on the server, e.g. from another phone).
   */
  closeOthers(userId: string, keepId: string | null, now?: number): Promise<number>;
}

const parse = (raw: string | undefined, sosAt: number | null | undefined): LocalHikeRecord | null => {
  if (!raw) return null;
  try { return { ...(JSON.parse(raw) as LocalHikeRecord), sosRequestedAt: sosAt ?? null }; } catch { return null; }
};

const SELECT = 'SELECT h.data, s.requested_at FROM local_hikes h LEFT JOIN sos_requests s ON s.hike_id = h.id';
type Row = { data: string; requested_at: number | null };

export function createHikeStore(db: SqlDb): HikeStore {
  return {
    async get(hikeId) {
      const row = await db.getFirstAsync<Row>(`${SELECT} WHERE h.id = ?`, [hikeId]);
      return parse(row?.data, row?.requested_at);
    },

    async put(rec, now = Date.now()) {
      await db.runAsync(
        `INSERT INTO local_hikes (id, user_id, status, started_at, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, status = excluded.status,
           started_at = excluded.started_at, data = excluded.data, updated_at = excluded.updated_at`,
        [rec.hike.id, rec.userId, rec.hike.status, rec.hike.startedAt, JSON.stringify({ ...rec, sosRequestedAt: null }), now],
      );
    },

    async requestSos(hikeId, at) {
      await db.runAsync('INSERT INTO sos_requests (hike_id, requested_at) VALUES (?, ?) ON CONFLICT DO NOTHING', [hikeId, at]);
    },

    async clearSos(hikeId) {
      await db.runAsync('DELETE FROM sos_requests WHERE hike_id = ?', [hikeId]);
    },

    async active(userId) {
      const row = await db.getFirstAsync<Row>(
        `${SELECT} WHERE h.user_id = ? AND h.status = 'ACTIVE' ORDER BY h.started_at DESC LIMIT 1`,
        [userId],
      );
      return parse(row?.data, row?.requested_at);
    },

    async closeOthers(userId, keepId, now = Date.now()) {
      const rows = await db.getAllAsync<Row>(
        `${SELECT} WHERE h.user_id = ? AND h.status = 'ACTIVE' AND h.id IS NOT ?`,
        [userId, keepId],
      );
      let closed = 0;
      for (const row of rows) {
        const rec = parse(row.data, row.requested_at);
        if (!rec) continue;
        // The server is the truth here; "COMPLETED" only means "not active any more".
        // A pending SOS row is kept: only the server confirming it may delete it.
        await this.put({ ...rec, hike: { ...rec.hike, status: 'COMPLETED' } }, now);
        closed++;
      }
      return closed;
    },
  };
}
