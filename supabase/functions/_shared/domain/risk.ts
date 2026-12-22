import { distanceToRouteM, haversineM } from './geo.ts';
import { projectOnRoute, routeLengthM } from './route.ts';
import type {
  GpsState,
  LocationSample,
  Movement,
  RiskEvaluation,
  RiskInput,
  RiskLevel,
  Hike,
  RiskContribution,
  RiskReason,
  RouteProgress,
} from './types.ts';

const MIN = 60_000;

/**
 * PRELIMINARY thresholds. These are project assumptions, not measured predictors.
 * They must be revised after field testing (false alarms vs. missed incidents).
 */
export const THRESHOLDS = {
  /** Fixes worse than this are ignored for movement decisions. */
  maxAccuracyM: 50,
  /** Latest usable fix older than this → GPS is STALE, movement is UNKNOWN. */
  gpsStaleMs: 10 * MIN,
  /** A gap between fixes longer than this breaks a stationary streak. */
  maxSampleGapMs: 10 * MIN,
  /** All fixes within this radius of the latest one count as "same place". */
  stationaryRadiusM: 50,
  /** Shorter streaks are a normal rest, not "stationary". */
  stationaryMinMs: 10 * MIN,
  longStationaryMs: 60 * MIN,
  veryLongStationaryMs: 120 * MIN,
  /** Fallback only (no route or no fresh GPS): "return is close" this long before the planned time. */
  returnApproachingMs: 30 * MIN,
  /** Direction and pace are measured over this much recent movement. */
  progressWindowMs: 20 * MIN,
  /** Less progress along the route than this in the window = direction unknown. */
  directionMinMoveM: 40,
  /** Mountain walking pace when none can be measured (3 km/h), and the range a measured pace is clamped to. */
  defaultPaceMPerMin: 50,
  minPaceMPerMin: 25,
  maxPaceMPerMin: 100,
  /** A projected lateness this small is noise, not a signal. */
  projectedLateMarginMin: 5,
  /** Overdue this long → escalate even if the score is not HIGH yet. */
  overdueEscalateMs: 30 * MIN,
  /** Grace period after start before a missing fix counts as a risk signal. */
  gpsGraceMs: 10 * MIN,
  routeDeviationM: 300,
  severeDeviationM: 1000,
  lowBattery: 0.15,
} as const;

/** Lowest score of the HIGH level (see levelFor). */
const HIGH_FROM = 55;

export function levelFor(score: number): RiskLevel {
  if (score >= 80) return 'CRITICAL';
  if (score >= HIGH_FROM) return 'HIGH';
  if (score >= 30) return 'MEDIUM';
  return 'LOW';
}

/** Fixes the engine trusts: not from the future, and accurate enough. Oldest first. */
export function usableSamples(samples: LocationSample[], now: number): LocationSample[] {
  return samples
    .filter((s) => s.timestamp <= now && (s.accuracy === null || s.accuracy <= THRESHOLDS.maxAccuracyM))
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function gpsStateFor(usable: LocationSample[], now: number): GpsState {
  const latest = usable.at(-1);
  if (!latest) return 'NO_FIX';
  return now - latest.timestamp > THRESHOLDS.gpsStaleMs ? 'STALE' : 'FRESH';
}

/**
 * RULE 01 — "Unknown is not stationary."
 * Movement is only judged from fresh, reliable fixes. Missing or stale data → UNKNOWN.
 */
export function movementFor(
  usable: LocationSample[],
  gps: GpsState,
  now: number,
): { movement: Movement; stationaryMs: number | null } {
  if (gps !== 'FRESH') return { movement: 'UNKNOWN', stationaryMs: null };

  const latest = usable[usable.length - 1];
  let earliest = latest;
  for (let i = usable.length - 2; i >= 0; i--) {
    const s = usable[i];
    if (earliest.timestamp - s.timestamp > THRESHOLDS.maxSampleGapMs) break; // gap → evidence ends
    if (haversineM(s, latest) > THRESHOLDS.stationaryRadiusM) break; // moved → streak ends
    earliest = s;
  }
  // Only time covered by real fixes counts, plus the (fresh) time since the last one.
  const stationaryMs = now - earliest.timestamp;
  if (earliest === latest || stationaryMs < THRESHOLDS.stationaryMinMs) {
    return { movement: 'MOVING', stationaryMs: null };
  }
  return { movement: 'STATIONARY', stationaryMs };
}

/**
 * Where the hiker is on the planned (out-and-back) route and when they can be back at the trailhead.
 * Direction comes from movement along the route in the last 20 minutes: going OUT means the goal is
 * still ahead (remaining = to the goal and back), BACK means walking home (remaining = back to the start),
 * e.g. after reaching the goal or after giving up halfway. When movement does not tell (standing still),
 * the plan does: the hiker is going to the goal until they have been near it, then coming back.
 * RULE 01: without a fresh fix there is no position, so no progress either.
 */
export function routeProgressFor(
  usable: LocationSample[],
  gps: GpsState,
  movement: Movement,
  hike: Pick<Hike, 'route' | 'plannedReturnAt'>,
  now: number,
): RouteProgress | null {
  const latest = usable.at(-1);
  if (gps !== 'FRESH' || !latest || hike.route.length < 2) return null;
  const here = projectOnRoute(latest, hike.route)!;
  const lengthM = routeLengthM(hike.route);

  let measured: RouteProgress['direction'] | null = null;
  let pace: number = THRESHOLDS.defaultPaceMPerMin;
  let paceMeasured = false;
  const earlier = usable.find((s) => s !== latest && latest.timestamp - s.timestamp <= THRESHOLDS.progressWindowMs);
  if (earlier && movement === 'MOVING') {
    const then = projectOnRoute(earlier, hike.route)!;
    const moved = here.alongM - then.alongM;
    const minutes = (latest.timestamp - earlier.timestamp) / MIN;
    if (Math.abs(moved) >= THRESHOLDS.directionMinMoveM) measured = moved > 0 ? 'OUT' : 'BACK';
    if (minutes >= 5 && Math.abs(moved) / minutes >= THRESHOLDS.minPaceMPerMin) {
      pace = Math.min(THRESHOLDS.maxPaceMPerMin, Math.abs(moved) / minutes);
      paceMeasured = true;
    }
  }
  // From the plan: been near the goal (any fix in this history) → coming back; otherwise still going there.
  const reachedGoal = usable.some((s) => projectOnRoute(s, hike.route)!.alongM >= lengthM - 100);
  // At the goal there is only one way left: back.
  const direction: RouteProgress['direction'] = here.alongM >= lengthM - 50 ? 'BACK' : measured ?? (reachedGoal ? 'BACK' : 'OUT');

  const remainingM = here.offM + (direction === 'OUT' ? lengthM - here.alongM + lengthM : here.alongM);
  const etaAt = now + (remainingM / pace) * MIN;
  return {
    lengthM: Math.round(lengthM),
    alongM: Math.round(here.alongM),
    direction,
    directionMeasured: measured !== null,
    remainingM: Math.round(remainingM),
    paceMPerMin: Math.round(pace),
    paceMeasured,
    etaAt,
    projectedLateMin: Math.round((etaAt - hike.plannedReturnAt) / MIN),
  };
}

export function evaluateRisk(input: RiskInput): RiskEvaluation {
  const { now, hike, batteryLevel, sosActive } = input;
  const usable = usableSamples(input.samples, now);
  const gps = gpsStateFor(usable, now);
  const { movement, stationaryMs } = movementFor(usable, gps, now);
  const minutesToReturn = Math.round((now - hike.plannedReturnAt) / MIN);

  const latest = usable.at(-1);
  const routeDistanceM = gps === 'FRESH' && latest ? distanceToRouteM(latest, hike.route) : null;

  const routeProgress = routeProgressFor(usable, gps, movement, hike, now);

  const base = {
    evaluatedAt: now,
    gps,
    movement,
    stationaryMinutes: stationaryMs === null ? null : Math.round(stationaryMs / MIN),
    minutesToReturn,
    routeDistanceM: routeDistanceM === null ? null : Math.round(routeDistanceM),
    routeProgress,
  };

  // RULE 03 — "Resolved means resolved." Only an ACTIVE hike can raise risk.
  if (hike.status !== 'ACTIVE') {
    return { ...base, reasons: [], contributions: [], score: 0, level: 'LOW', shouldEscalate: false };
  }

  const reasons: RiskReason[] = [];
  const contributions: RiskContribution[] = [];
  let score = 0;
  const add = (reason: RiskReason, points: number) => {
    reasons.push(reason);
    contributions.push({ reason, points });
    score += points;
  };

  const overdueMs = now - hike.plannedReturnAt;
  if (overdueMs > 0) {
    const points = 30 + Math.min(40, Math.floor(overdueMs / MIN / 2));
    // From 30 min late the server alerts the contact (escalate_overdue_hikes): the screen must say HIGH then,
    // not "medium" (46 min late used to show 53 = MEDIUM while the contact was already being alerted).
    add('RETURN_OVERDUE', overdueMs >= THRESHOLDS.overdueEscalateMs ? Math.max(points, HIGH_FROM) : points);
  } else if (routeProgress) {
    // Not late yet: will the hiker make it back in time from where they are, at their pace?
    if (routeProgress.projectedLateMin > THRESHOLDS.projectedLateMarginMin) {
      add('LATE_PROJECTED', 10 + Math.min(30, Math.floor(routeProgress.projectedLateMin / 3)));
    }
  } else if (-overdueMs <= THRESHOLDS.returnApproachingMs) {
    // No route or no fresh fix: only the clock is known.
    add('RETURN_APPROACHING', 10);
  }

  if (movement === 'STATIONARY' && stationaryMs !== null) {
    if (stationaryMs >= THRESHOLDS.veryLongStationaryMs) {
      add('LONG_STATIONARY', 35);
    } else if (stationaryMs >= THRESHOLDS.longStationaryMs) {
      add('LONG_STATIONARY', 20);
    }
  }

  // Missing GPS is uncertainty — a signal of its own, never converted into "stationary".
  if (gps !== 'FRESH' && now - hike.startedAt > THRESHOLDS.gpsGraceMs) {
    add('GPS_UNKNOWN', 15);
  }

  if (routeDistanceM !== null) {
    if (routeDistanceM > THRESHOLDS.severeDeviationM) {
      add('SEVERE_DEVIATION', 30);
    } else if (routeDistanceM > THRESHOLDS.routeDeviationM) {
      add('ROUTE_DEVIATION', 15);
    }
  }

  if (batteryLevel !== null && batteryLevel < THRESHOLDS.lowBattery) {
    add('LOW_BATTERY', 10);
  }

  if (sosActive) {
    // SOS fills whatever is left up to 100.
    add('MANUAL_SOS', Math.max(0, 100 - score));
    score = 100;
  }

  score = Math.min(100, score);
  const level = levelFor(score);
  const shouldEscalate =
    sosActive || level === 'HIGH' || level === 'CRITICAL' || overdueMs >= THRESHOLDS.overdueEscalateMs;

  return { ...base, reasons, contributions, score, level, shouldEscalate };
}
