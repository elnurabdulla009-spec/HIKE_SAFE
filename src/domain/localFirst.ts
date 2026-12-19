// LOCAL FIRST: what the phone remembers about a hike, and how it changes online vs. offline.
// Pure TypeScript (no Expo, no Supabase) so the rules are unit-tested.
//
// The phone keeps one record per hike. With the server reachable, the server is the truth and
// the record is a copy. Without it, the live screen (and its SOS buttons) is built from the record.
//
// RULE 02: one hike, one incident — a provisional incident made offline keeps its id, so the
//          upload later is idempotent, and it merges into a server incident if one exists.
// RULE 03: resolved means resolved — applyEvaluation never reopens a closed hike or incident.
// RULE 04: a queue is not a rescue — an incident made offline is QUEUED_OFFLINE, never "notified".
import { advanceDelivery, applyEvaluation } from './incident.ts';
import type { Hike, Incident, RiskEvaluation } from './types.ts';

export interface LocalHikeRecord {
  hike: Hike;
  userId: string;
  /** When the hiker confirmed SOS on this phone; null once the server has an incident with MANUAL_SOS. */
  sosRequestedAt: number | null;
  /** Last known incident: the server's copy, or a provisional one made offline. */
  incident: Incident | null;
  /** false = `incident` was made on this phone and the server does not have it yet. */
  incidentOnServer: boolean;
}

export function newRecord(hike: Hike, userId: string): LocalHikeRecord {
  return { hike, userId, sosRequestedAt: null, incident: null, incidentOnServer: false };
}

/** SOS is stored on the phone FIRST, before any network call. Only for an active hike, only once. */
export function requestSos(rec: LocalHikeRecord, now: number): LocalHikeRecord {
  if (rec.hike.status !== 'ACTIVE' || rec.sosRequestedAt !== null) return rec;
  if (rec.incident?.status === 'OPEN' && rec.incident.reasons.includes('MANUAL_SOS') && rec.incidentOnServer) return rec;
  return { ...rec, sosRequestedAt: now };
}

/** SOS counts as active if this phone asked for it, or the known incident already has it. */
export function sosActive(rec: LocalHikeRecord, serverIncident: Incident | null = null): boolean {
  const has = (i: Incident | null) => i?.status === 'OPEN' && i.reasons.includes('MANUAL_SOS');
  return rec.sosRequestedAt !== null || has(serverIncident) || has(rec.incident);
}

/** The id a provisional (offline) incident must keep when it is uploaded. */
export function provisionalIncidentId(rec: LocalHikeRecord): string | null {
  return !rec.incidentOnServer && rec.incident ? rec.incident.id : null;
}

/**
 * No server: evaluate on the phone. A NEW incident (or one the server never got) is queued.
 * An incident the server already has keeps its delivery state (it really did reach the server).
 */
export function offlineStep(
  rec: LocalHikeRecord,
  evaluation: RiskEvaluation,
  newId: () => string,
  /** true = known to be offline (QUEUED_OFFLINE); false = not tried yet (LOCAL_ONLY, "saved on this phone"). */
  queued = true,
): { rec: LocalHikeRecord; incident: Incident | null } {
  let incident = applyEvaluation(rec.hike, rec.incident, evaluation, newId);
  const onServer = rec.incidentOnServer && incident !== null && incident.id === rec.incident?.id;
  if (incident && !onServer && queued) incident = advanceDelivery(incident, 'QUEUED_OFFLINE');
  // RULE 04: the contact was told about the overdue hike, NOT about this new SOS. Until the server
  // relays the SOS (and sets contact_notified_at again), the phone must not say "contact notified".
  const sosIsNew = incident?.reasons.includes('MANUAL_SOS') && !rec.incident?.reasons.includes('MANUAL_SOS');
  if (incident && sosIsNew && incident.delivery === 'CONTACT_NOTIFIED') {
    incident = { ...incident, delivery: queued ? 'QUEUED_OFFLINE' : 'LOCAL_ONLY' };
  }
  return { rec: { ...rec, incident, incidentOnServer: onServer }, incident };
}

/**
 * Online: the incident to write to the server is built on the server's incident, or else on our
 * provisional one (so an offline incident is uploaded with ITS id and never dropped because the
 * score went down meanwhile: an open incident only closes when the hiker is back).
 */
export function incidentBase(rec: LocalHikeRecord, serverIncident: Incident | null): Incident | null {
  if (serverIncident) return serverIncident;
  return provisionalIncidentId(rec) !== null ? rec.incident : null;
}

/** After the server answered and our incident was written there: copy its truth. */
export function onlineStep(rec: LocalHikeRecord, hike: Hike, serverIncident: Incident | null): LocalHikeRecord {
  const sosOnServer = serverIncident?.reasons.includes('MANUAL_SOS') === true;
  return {
    ...rec,
    hike,
    incident: serverIncident,
    incidentOnServer: serverIncident !== null,
    // Keep the request until the server really has it (e.g. the write failed).
    sosRequestedAt: sosOnServer || hike.status !== 'ACTIVE' ? null : rec.sosRequestedAt,
  };
}

/** SOS confirmed on this phone but not on the server yet: the live screen must say so (rule 04). */
export function sosPending(rec: LocalHikeRecord): boolean {
  return rec.sosRequestedAt !== null;
}

/** Things on the phone the server does not have yet (GPS fixes + SOS + a provisional incident). */
export function pendingCount(rec: LocalHikeRecord, unsyncedFixes: number): number {
  return unsyncedFixes + (rec.sosRequestedAt !== null ? 1 : 0) + (provisionalIncidentId(rec) !== null ? 1 : 0);
}
