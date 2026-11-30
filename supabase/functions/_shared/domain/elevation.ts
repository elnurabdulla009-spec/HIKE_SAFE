// Elevation profile of a route: distance along it vs. height. Pure TypeScript, unit-tested.
import { haversineM } from './geo.ts';
import { pointAlongRoute, routeLengthM } from './route.ts';
import type { LatLng } from './types.ts';

export interface Profile {
  /** Distance from the start (m) and elevation (m) of each point. */
  points: { d: number; e: number }[];
  lengthM: number;
  startM: number;
  topM: number;
  /** Sum of the climbs along the way (one way). */
  ascentM: number;
}

/** `elevations[i]` belongs to `route[i]`. */
export function profileOf(route: LatLng[], elevations: number[]): Profile | null {
  if (route.length < 2 || elevations.length !== route.length) return null;
  let d = 0;
  const points = route.map((p, i) => {
    if (i > 0) d += haversineM(route[i - 1], p);
    return { d, e: elevations[i] };
  });
  let ascent = 0;
  for (let i = 1; i < elevations.length; i++) ascent += Math.max(0, elevations[i] - elevations[i - 1]);
  return {
    points,
    lengthM: d,
    startM: Math.round(elevations[0]),
    topM: Math.round(Math.max(...elevations)),
    ascentM: Math.round(ascent / 10) * 10,
  };
}

/** `n` points evenly spaced along the route (to ask an elevation service about a drawn route). */
export function resampleRoute(route: LatLng[], n: number): LatLng[] {
  if (route.length < 2 || n < 2) return route.slice();
  const length = routeLengthM(route);
  return Array.from({ length: n }, (_, i) => pointAlongRoute(route, (length * i) / (n - 1))!.point);
}

/** Light 3-point smoothing: elevation models are noisy in steep gorges. */
export function smooth(values: number[]): number[] {
  return values.map((_, i) => {
    const w = values.slice(Math.max(0, i - 1), i + 2);
    return w.reduce((a, b) => a + b, 0) / w.length;
  });
}
