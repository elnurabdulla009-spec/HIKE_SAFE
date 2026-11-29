// HIKE SAFE — core domain types.
// Pure TypeScript: no React, no Expo, no network. This keeps the safety rules testable.

export type HikeStatus = 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Hike {
  id: string;
  destination: string;
  /** Planned route as a polyline. Empty array = no route given. */
  route: LatLng[];
  startedAt: number; // epoch ms
  plannedReturnAt: number; // epoch ms
  status: HikeStatus;
}

export interface LocationSample extends LatLng {
  timestamp: number; // epoch ms
  /** Horizontal accuracy in metres, as reported by the device. */
  accuracy: number | null;
}

export type GpsState = 'FRESH' | 'STALE' | 'NO_FIX';
export type Movement = 'MOVING' | 'STATIONARY' | 'UNKNOWN';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type RiskReason =
  | 'RETURN_APPROACHING'
  | 'LATE_PROJECTED'
  | 'RETURN_OVERDUE'
  | 'LONG_STATIONARY'
  | 'GPS_UNKNOWN'
  | 'ROUTE_DEVIATION'
  | 'SEVERE_DEVIATION'
  | 'LOW_BATTERY'
  | 'MANUAL_SOS';

export interface RiskInput {
  now: number;
  hike: Hike;
  samples: LocationSample[];
  /** 0..1, or null if unknown. */
  batteryLevel: number | null;
  sosActive: boolean;
}

export interface RiskEvaluation {
  evaluatedAt: number;
  gps: GpsState;
  movement: Movement;
  /** Minutes without meaningful movement; null unless movement === 'STATIONARY'. */
  stationaryMinutes: number | null;
  /** Positive = minutes late; negative = minutes left. */
  minutesToReturn: number;
  /** Distance from planned route in metres; null if no route or no fresh fix. */
  routeDistanceM: number | null;
  /** Where the hiker is on the planned route and when they will be back; null without a route or fresh GPS. */
  routeProgress: RouteProgress | null;
  reasons: RiskReason[];
  /**
   * How many points each reason added, in the same order as `reasons` (explainability for the UI).
   * The sum can exceed 100; `score` is capped. With SOS, MANUAL_SOS fills the score up to 100.
   */
  contributions: RiskContribution[];
  score: number; // 0..100
  level: RiskLevel;
  shouldEscalate: boolean;
}

/**
 * Position on an out-and-back route and the estimated return to the trailhead.
 * remaining = (to the goal and back) when heading OUT, (back to the start) when heading BACK or unknown.
 */
export interface RouteProgress {
  /** One-way length of the planned route. */
  lengthM: number;
  /** Distance from the trailhead along the route (the GPS fix projected onto the route). */
  alongM: number;
  /** Heading to the goal or back home (used for `remainingM`). */
  direction: 'OUT' | 'BACK';
  /**
   * true = seen in recent movement along the route. false = assumed from the plan: going to the goal
   * until the hiker has been near it, then back (e.g. while standing still).
   */
  directionMeasured: boolean;
  /** Still to walk to be back at the trailhead (includes getting back onto the route). */
  remainingM: number;
  /** Pace used for the estimate: measured from recent movement, else a default mountain pace. */
  paceMPerMin: number;
  paceMeasured: boolean;
  /** Estimated arrival back at the trailhead (epoch ms). */
  etaAt: number;
  /** > 0: at this pace the hiker will be back this many minutes after the planned return. */
  projectedLateMin: number;
}

export interface RiskContribution {
  reason: RiskReason;
  points: number;
}

export type IncidentStatus = 'OPEN' | 'RESOLVED';

/** How far the incident has travelled. A queued alert is NOT a delivered alert. */
export type DeliveryState = 'LOCAL_ONLY' | 'QUEUED_OFFLINE' | 'SENT_TO_SERVER' | 'CONTACT_NOTIFIED';

export interface Incident {
  id: string;
  hikeId: string;
  status: IncidentStatus;
  openedAt: number;
  updatedAt: number;
  resolvedAt: number | null;
  peakLevel: RiskLevel;
  peakScore: number;
  reasons: RiskReason[];
  delivery: DeliveryState;
}
