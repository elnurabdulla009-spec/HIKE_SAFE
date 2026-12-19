// Uploads the GPS fixes stored on the phone to Supabase. Used by the live-status sync and by the
// background GPS task, so the server (and the contact's Telegram alert) knows the last position
// even if the phone dies later. No Expo imports: tested in node (pointUpload.test.ts).
//
// Idempotent: every fix keeps the id the phone gave it, and the insert ignores ids the server
// already has (GPS history is append-only on the server, so no update is ever needed).
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PointSink } from './local/pointSink.ts';

/** Rows per request, and at most this many requests per call (the rest goes next time). */
export const UPLOAD_BATCH = 500;
export const UPLOAD_MAX_BATCHES = 4;

/** Returns how many fixes the server confirmed. Throws if the server could not be reached. */
export async function uploadFixes(client: SupabaseClient, sink: PointSink, hikeId: string, now: () => number = Date.now): Promise<number> {
  let sent = 0;
  for (let i = 0; i < UPLOAD_MAX_BATCHES; i++) {
    const batch = await sink.unsynced(hikeId, UPLOAD_BATCH);
    if (batch.length === 0) break;
    const { error } = await client.from('location_points').upsert(
      batch.map((f) => ({
        id: f.id,
        hike_id: hikeId,
        recorded_at: new Date(f.timestamp).toISOString(),
        lat: f.lat,
        lng: f.lng,
        accuracy_m: f.accuracy,
      })),
      { onConflict: 'id', ignoreDuplicates: true },
    );
    if (error) throw new Error(`Upload GPS failed: ${error.message}`);
    await sink.markSynced(batch.map((f) => f.id), now());
    sent += batch.length;
    if (batch.length < UPLOAD_BATCH) break;
  }
  return sent;
}
