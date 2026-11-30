// Demo world simulator: turns a few physical settings (time, where the phone is, standing still,
// GPS signal, battery, network) into a believable GPS history for the REAL risk engine.
// Pure TypeScript, unit-tested. Used by the mock backend and the Simulator screen only.
import { distanceToRouteM } from './geo.ts';
import { offsetPoint, pointAlongRoute, projectOnRoute, routeLengthM } from './route.ts';
import type { Hike, LatLng, LocationSample } from './types.ts';

const MIN = 60_000;
/** Normal mountain walking pace in the demo: 3 km/h. */
export const SIM_PACE_M_PER_MIN = 50;
const MEDEU: LatLng = { lat: 43.1575, lng: 77.0587 };

export interface SimState {
  /** Simulated time on top of the real clock, in minutes (0 = real time). Moves the hike's times back. */
  timeShiftMin: number;
  /** Where the phone is. null = walking the planned route at a normal pace (there and back). */
  position: LatLng | null;
  /** With a chosen position: did the hiker come straight from the start (OUT) or from the goal (BACK)? */
  direction: 'OUT' | 'BACK';
  /** Minutes standing at the current position. */
  stillMin: number;
  /** Minutes since the phone's last GPS fix (0 = GPS works). */
  gpsLostMin: number;
  /** Phone battery, 0..1. */
  battery: number;
  online: boolean;
}

export const SIM_DEFAULT: SimState = {
  timeShiftMin: 0, position: null, direction: 'OUT', stillMin: 0, gpsLostMin: 0, battery: 0.76, online: true,
};

/** The hike as seen in the simulated world: started and planned `timeShiftMin` earlier. */
export function shiftedHike(hike: Hike, sim: SimState): Hike {
  const shift = Math.max(0, sim.timeShiftMin) * MIN;
  return { ...hike, startedAt: hike.startedAt - shift, plannedReturnAt: hike.plannedReturnAt - shift };
}

/** Minutes since the (simulated) start. */
export const elapsedMin = (world: Hike, now: number) => Math.max(0, Math.floor((now - world.startedAt) / MIN));

/** Without a planned route the demo hiker walks south from Medeu. */
const fallbackRoute = (from: LatLng): LatLng[] => [from, offsetPoint(from, 180, 5000)];

/** Where a normal walker is after `minutes` on an out-and-back route. */
export function walkingPoint(route: LatLng[], minutes: number): { point: LatLng; bearing: number; returning: boolean } {
  const length = routeLengthM(route);
  const walked = (minutes * SIM_PACE_M_PER_MIN) % (2 * length || 1);
  const returning = walked > length;
  const at = pointAlongRoute(route, returning ? 2 * length - walked : walked)!;
  return { point: at.point, bearing: returning ? (at.bearing + 180) % 360 : at.bearing, returning };
}

/** The path the hiker walked to reach `target`: along the route (via the goal if coming BACK), then off it. */
function pathTo(route: LatLng[], target: LatLng, direction: SimState['direction']): LatLng[] {
  const proj = projectOnRoute(target, route)!;
  const length = routeLengthM(route);
  const steps = Math.max(2, Math.ceil(length / 100));
  const along = (from: number, to: number) =>
    Array.from({ length: steps + 1 }, (_, i) => pointAlongRoute(route, from + ((to - from) * i) / steps)!.point);
  const onRoute = direction === 'BACK' ? [...along(0, length), ...along(length, proj.alongM).slice(1)] : along(0, proj.alongM);
  return [...onRoute, target];
}

/** Point at `fraction` (0..1) of a polyline's length. */
function pointOnPath(path: LatLng[], fraction: number): LatLng {
  return pointAlongRoute(path, routeLengthM(path) * Math.max(0, Math.min(1, fraction)))!.point;
}

/**
 * One GPS fix per minute from the start until the last fix (`gpsLostMin` ago).
 * The hiker moves until `stillMin` before the last fix, then stays at the final position.
 */
export function simulateSamples(world: Hike, sim: SimState, now: number): LocationSample[] {
  const elapsed = elapsedMin(world, now);
  const lastFix = elapsed - Math.max(0, sim.gpsLostMin);
  if (lastFix < 0) return [];
  const movingEnd = Math.max(0, lastFix - Math.max(0, sim.stillMin));
  const route = world.route.length >= 2 ? world.route : fallbackRoute(world.route[0] ?? MEDEU);
  const path = sim.position ? pathTo(route, sim.position, sim.direction) : null;

  const out: LocationSample[] = [];
  for (let m = 0; m <= lastFix; m++) {
    const moving = Math.min(m, movingEnd);
    const point = path
      ? pointOnPath(path, movingEnd === 0 ? 1 : moving / movingEnd)
      : walkingPoint(route, moving).point;
    out.push({ ...point, timestamp: world.startedAt + m * MIN, accuracy: 8 });
  }
  return out;
}

export type SimPreset = 'WALKING' | 'RESTING' | 'GPS_LOST' | 'OVERDUE' | 'OFFLINE' | 'LOW_BATTERY' | 'OFF_ROUTE';

/**
 * Quick settings for the pilot observer and tests. Each one is just a SimState; the Simulator screen
 * can fine-tune it afterwards. Time is shifted forward when the situation needs history.
 */
export function presetSim(preset: SimPreset, hike: Hike, now: number): SimState {
  const realElapsed = Math.max(0, (now - hike.startedAt) / MIN);
  const atLeast = (min: number) => Math.max(0, Math.ceil(min - realElapsed));
  const lateBy = (min: number) => Math.max(0, Math.ceil((now - hike.plannedReturnAt) / -MIN + min));
  switch (preset) {
    case 'WALKING':
      return { ...SIM_DEFAULT };
    case 'RESTING':
      return { ...SIM_DEFAULT, timeShiftMin: atLeast(150), stillMin: 90 };
    case 'GPS_LOST':
      return { ...SIM_DEFAULT, timeShiftMin: atLeast(90), gpsLostMin: 40 };
    case 'OVERDUE':
      return { ...SIM_DEFAULT, timeShiftMin: lateBy(45) };
    case 'OFFLINE': // the typical mountain case: no network AND late
      return { ...SIM_DEFAULT, timeShiftMin: lateBy(45), online: false };
    case 'LOW_BATTERY':
      return { ...SIM_DEFAULT, battery: 0.08 };
    case 'OFF_ROUTE': {
      if (hike.route.length < 2) return { ...SIM_DEFAULT };
      const here = walkingPoint(hike.route, realElapsed);
      const left = offsetPoint(here.point, here.bearing - 90, 1200);
      const right = offsetPoint(here.point, here.bearing + 90, 1200);
      const away = (distanceToRouteM(left, hike.route) ?? 0) > (distanceToRouteM(right, hike.route) ?? 0) ? left : right;
      return { ...SIM_DEFAULT, position: away, direction: here.returning ? 'BACK' : 'OUT' };
    }
  }
}

/** Walking before the hiker can stand still or lose GPS (a believable history needs some). */
const MIN_WALK_MIN = 10;

/**
 * Applies a change to the world and keeps it possible: "standing still 2 h" or "GPS lost 1 h" need that much
 * hike behind them, so the clock moves forward when needed. When the TIME is changed, the clock wins and
 * standing still / GPS loss shrink to fit (GPS loss first keeps its value, then standing still).
 */
export function adjustSim(prev: SimState, patch: Partial<SimState>, hike: Hike, now: number): SimState {
  const next = { ...prev, ...patch };
  const elapsed = (now - hike.startedAt) / MIN + next.timeShiftMin;
  const need = next.stillMin + next.gpsLostMin + MIN_WALK_MIN;
  if (elapsed >= need) return next;
  if (patch.timeShiftMin !== undefined) {
    let room = Math.max(0, elapsed - MIN_WALK_MIN);
    const gpsLostMin = Math.min(next.gpsLostMin, room);
    room -= gpsLostMin;
    return { ...next, gpsLostMin: Math.floor(gpsLostMin), stillMin: Math.floor(Math.min(next.stillMin, room)) };
  }
  return { ...next, timeShiftMin: Math.ceil(next.timeShiftMin + need - elapsed) };
}
