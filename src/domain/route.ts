// Route helpers for planning and for the demo GPS simulation.
// Pure TypeScript: no React, no network, so everything here is unit-tested.
import { haversineM } from './geo.ts';
import type { LatLng } from './types.ts';

const M_PER_DEG_LAT = 111_320;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Total length of a polyline in metres. */
export function routeLengthM(route: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < route.length; i++) total += haversineM(route[i - 1], route[i]);
  return total;
}

/**
 * Projects a point onto a polyline: distance along the route to the closest point, and how far off it is.
 * Flat projection around the point (fine at hiking scale). null for routes with fewer than 2 points.
 */
export function projectOnRoute(p: LatLng, route: LatLng[]): { alongM: number; offM: number } | null {
  if (route.length < 2) return null;
  const kx = M_PER_DEG_LAT * Math.cos(toRad(p.lat));
  const xy = (q: LatLng) => ({ x: (q.lng - p.lng) * kx, y: (q.lat - p.lat) * M_PER_DEG_LAT });
  let best = { alongM: 0, offM: Infinity };
  let walked = 0;
  for (let i = 1; i < route.length; i++) {
    const a = xy(route[i - 1]);
    const b = xy(route[i]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len2));
    const off = Math.hypot(a.x + t * dx, a.y + t * dy);
    const seg = Math.sqrt(len2);
    if (off < best.offM) best = { alongM: walked + t * seg, offM: off };
    walked += seg;
  }
  return best;
}

/** Moves a point `meters` towards `bearingDeg` (0 = north, 90 = east). Flat approximation, fine below ~10 km. */
export function offsetPoint(p: LatLng, bearingDeg: number, meters: number): LatLng {
  const b = toRad(bearingDeg);
  return {
    lat: p.lat + (meters * Math.cos(b)) / M_PER_DEG_LAT,
    lng: p.lng + (meters * Math.sin(b)) / (M_PER_DEG_LAT * Math.cos(toRad(p.lat))),
  };
}

/** Bearing in degrees (0..360) from a to b. Flat approximation. */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const dx = (b.lng - a.lng) * Math.cos(toRad(a.lat));
  const dy = b.lat - a.lat;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

/**
 * The point `distanceM` metres along the route from its start, plus the direction of travel there.
 * Distances beyond the ends are clamped. Returns null for an empty route.
 */
export function pointAlongRoute(route: LatLng[], distanceM: number): { point: LatLng; bearing: number } | null {
  if (route.length === 0) return null;
  if (route.length === 1) return { point: route[0], bearing: 0 };
  let left = Math.max(0, distanceM);
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1];
    const b = route[i];
    const seg = haversineM(a, b);
    if (left <= seg || i === route.length - 1) {
      const t = seg === 0 ? 0 : Math.min(1, left / seg);
      return {
        point: { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t },
        bearing: bearingDeg(a, b),
      };
    }
    left -= seg;
  }
  return null; // unreachable
}

/**
 * Typical time for an out-and-back hike, in hours, rounded UP to half an hour.
 * Naismith's rule: 5 km/h on the flat plus 1 h per 600 m of ascent (descent ignored).
 * It is a rough planning estimate, not a promise: weather, fitness and the group change it a lot.
 */
export function estimateRoundTripHours(oneWayM: number, ascentM: number | null): number {
  const hours = (2 * oneWayM) / 5000 + Math.max(0, ascentM ?? 0) / 600;
  return Math.max(0.5, Math.ceil(hours * 2) / 2);
}

export type Difficulty = 'EASY' | 'MODERATE' | 'HARD';

/** Simple label for the route picker. Thresholds are a design choice, not a standard. */
export function difficultyFor(roundTripHours: number, ascentM: number | null): Difficulty {
  const climb = ascentM ?? 0;
  if (roundTripHours > 6 || climb >= 1200) return 'HARD';
  if (roundTripHours <= 3 && climb < 500) return 'EASY';
  return 'MODERATE';
}

/** The smallest of `options` (hours) that covers `neededHours`; the largest option if none does. */
export function pickReturnOption(options: number[], neededHours: number): number {
  const sorted = [...options].sort((a, b) => a - b);
  return sorted.find((h) => h >= neededHours) ?? sorted[sorted.length - 1];
}

/** Human-friendly distance: "850 m", "5.2 km". */
export function formatDistance(meters: number): string {
  return meters < 1000 ? `${Math.round(meters / 10) * 10} m` : `${(meters / 1000).toFixed(1)} km`;
}

/** Link that opens a point on openstreetmap.org (for the contact message). */
export function osmLink(p: LatLng): string {
  const lat = p.lat.toFixed(5);
  const lng = p.lng.toFixed(5);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=15/${lat}/${lng}`;
}
