// How long GPS history is kept. Location data is sensitive: it is kept only as long as it can help.
// The server uses the same number (supabase/migrations/20261220000000_gps_retention.sql).
// A hike that is still ACTIVE (or has an OPEN incident on the server) is never purged.

export const GPS_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Fixes and closed hikes older than this moment may be deleted. */
export function retentionCutoff(now: number): number {
  return now - GPS_RETENTION_DAYS * DAY_MS;
}
