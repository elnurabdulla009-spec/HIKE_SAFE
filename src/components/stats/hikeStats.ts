// (Kept out of src/domain on purpose: that folder is copied into the server functions; this is screen-only.)
// Numbers for the live "trail instruments" panel, from data the app already has (route, elevation profile,
// GPS fixes, the risk engine's route progress). Pure TypeScript, unit-tested; nothing here decides safety.
import { haversineM } from '../../domain/geo.ts';
import type { Profile } from '../../domain/elevation.ts';
import type { LatLng, LocationSample } from '../../domain/types.ts';

/** Elevation (m) at `d` metres along the route, linear between profile points. null without a profile. */
export function elevationAt(profile: Profile | null, d: number): number | null {
  if (!profile || profile.points.length === 0) return null;
  const pts = profile.points;
  if (d <= pts[0].d) return pts[0].e;
  for (let i = 1; i < pts.length; i++) {
    if (d <= pts[i].d) {
      const a = pts[i - 1], b = pts[i];
      const k = b.d === a.d ? 0 : (d - a.d) / (b.d - a.d);
      return a.e + (b.e - a.e) * k;
    }
  }
  return pts[pts.length - 1].e;
}

/** Climb still ahead (m) from `d` to the end of the route (sum of the rises only). */
export function climbAheadM(profile: Profile | null, d: number): number | null {
  if (!profile) return null;
  let climb = 0;
  let prev = elevationAt(profile, d);
  if (prev === null) return null;
  for (const p of profile.points) {
    if (p.d <= d) continue;
    climb += Math.max(0, p.e - prev);
    prev = p.e;
  }
  return Math.round(climb);
}

/** Length (m) of the recorded GPS track. Jumps of bad fixes are not filtered here (the track is already sanitized). */
export function trackLengthM(track: LatLng[]): number {
  let m = 0;
  for (let i = 1; i < track.length; i++) m += haversineM(track[i - 1], track[i]);
  return m;
}

/** Seconds since the last fix, or null. */
export function fixAgeS(track: LocationSample[], now: number): number | null {
  const last = track.at(-1);
  return last ? Math.max(0, Math.round((now - last.timestamp) / 1000)) : null;
}

/** Two routes are the same line (a saved hike's route vs. one of our trails). */
export function sameRoute(a: LatLng[], b: LatLng[]): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const close = (p: LatLng, q: LatLng) => Math.abs(p.lat - q.lat) < 1e-6 && Math.abs(p.lng - q.lng) < 1e-6;
  return close(a[0], b[0]) && close(a[a.length - 1], b[b.length - 1]) && close(a[a.length >> 1], b[b.length >> 1]);
}
