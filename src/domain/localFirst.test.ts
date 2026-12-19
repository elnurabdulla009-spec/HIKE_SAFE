/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateRisk } from './risk.ts';
import {
  incidentBase,
  newRecord,
  offlineStep,
  onlineStep,
  pendingCount,
  provisionalIncidentId,
  requestSos,
  sosActive,
  sosPending,
  type LocalHikeRecord,
} from './localFirst.ts';
import type { Hike, Incident } from './types.ts';

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 20, 9, 0);
const hike: Hike = {
  id: 'h1', destination: 'Kok-Zhailau', route: [],
  startedAt: NOW - 60 * MIN, plannedReturnAt: NOW + 120 * MIN, status: 'ACTIVE',
};
const fresh = [{ lat: 43.15, lng: 77.05, timestamp: NOW - MIN, accuracy: 8 }];
const evalAt = (sos: boolean, h: Hike = hike) => evaluateRisk({ now: NOW, hike: h, samples: fresh, batteryLevel: null, sosActive: sos });
const ids = () => { let n = 0; return () => `local-${++n}`; };
const serverIncident = (reasons: Incident['reasons'], delivery: Incident['delivery'] = 'SENT_TO_SERVER'): Incident => ({
  id: 'srv-1', hikeId: 'h1', status: 'OPEN', openedAt: NOW - 30 * MIN, updatedAt: NOW - 30 * MIN, resolvedAt: null,
  peakLevel: 'HIGH', peakScore: 60, reasons, delivery,
});

describe('local first: SOS without network', () => {
  it('SOS is stored on the phone first, once, and only for an active hike', () => {
    const rec = requestSos(newRecord(hike, 'u1'), NOW);
    assert.equal(rec.sosRequestedAt, NOW);
    assert.equal(requestSos(rec, NOW + MIN).sosRequestedAt, NOW, 'a second tap keeps the first time');
    assert.equal(requestSos(newRecord({ ...hike, status: 'COMPLETED' }, 'u1'), NOW).sosRequestedAt, null);
    assert.equal(sosActive(rec), true);
    assert.equal(sosPending(rec), true);
  });

  it('offline: SOS opens a provisional incident that is QUEUED, never sent or notified (rule 04)', () => {
    const rec = requestSos(newRecord(hike, 'u1'), NOW);
    const { rec: next, incident } = offlineStep(rec, evalAt(true), ids());
    assert.ok(incident);
    assert.equal(incident.status, 'OPEN');
    assert.ok(incident.reasons.includes('MANUAL_SOS'));
    assert.equal(incident.delivery, 'QUEUED_OFFLINE');
    assert.equal(next.incidentOnServer, false);
    assert.equal(provisionalIncidentId(next), 'local-1');
    assert.equal(pendingCount(next, 5), 5 + 1 + 1);
  });

  it('SOS offline after the contact got the overdue alert: never "notified" until the server relays the SOS', () => {
    const notified: LocalHikeRecord = {
      ...requestSos(newRecord(hike, 'u1'), NOW),
      incident: serverIncident(['RETURN_OVERDUE'], 'CONTACT_NOTIFIED'),
      incidentOnServer: true,
    };
    const { rec, incident } = offlineStep(notified, evalAt(true), ids());
    assert.equal(incident?.id, 'srv-1', 'same incident (rule 02)');
    assert.ok(incident?.reasons.includes('MANUAL_SOS'));
    assert.equal(incident?.delivery, 'QUEUED_OFFLINE');
    assert.equal(offlineStep(rec, evalAt(true), ids()).incident?.delivery, 'QUEUED_OFFLINE', 'stays honest on the next refresh');
    // Without SOS nothing changes: the overdue alert really was delivered.
    const noSos = { ...notified, sosRequestedAt: null };
    assert.equal(offlineStep(noSos, evalAt(false), ids()).incident?.delivery, 'CONTACT_NOTIFIED');
  });

  it('offline again: the same provisional incident is updated, not a second one (rule 02)', () => {
    const first = offlineStep(requestSos(newRecord(hike, 'u1'), NOW), evalAt(true), ids()).rec;
    const second = offlineStep(first, evalAt(true), () => 'local-NEW').rec;
    assert.equal(second.incident?.id, 'local-1');
  });

  it('offline: an incident the server already has keeps its real delivery state (SOS already relayed)', () => {
    const rec: LocalHikeRecord = { ...newRecord(hike, 'u1'), incident: serverIncident(['RETURN_OVERDUE', 'MANUAL_SOS'], 'CONTACT_NOTIFIED'), incidentOnServer: true };
    const { incident, rec: next } = offlineStep(requestSos(rec, NOW), evalAt(true), ids());
    assert.equal(incident?.id, 'srv-1');
    assert.equal(incident?.delivery, 'CONTACT_NOTIFIED');
    assert.ok(incident?.reasons.includes('MANUAL_SOS'));
    assert.equal(next.incidentOnServer, true);
    assert.equal(sosPending(next), false, 'the server already has MANUAL_SOS: nothing waits');
  });

  it('nothing to escalate offline → no incident is invented', () => {
    const { incident } = offlineStep(newRecord(hike, 'u1'), evalAt(false), ids());
    assert.equal(incident, null);
  });
});

describe('local first: back online', () => {
  it('the provisional incident is the base for the upload (same id), unless the server has one', () => {
    const offline = offlineStep(requestSos(newRecord(hike, 'u1'), NOW), evalAt(true), ids()).rec;
    assert.equal(incidentBase(offline, null)?.id, 'local-1');
    assert.equal(incidentBase(offline, serverIncident(['RETURN_OVERDUE']))?.id, 'srv-1');
    assert.equal(incidentBase(newRecord(hike, 'u1'), null), null);
  });

  it('once the server has MANUAL_SOS, the request is cleared and the server copy is kept', () => {
    const offline = offlineStep(requestSos(newRecord(hike, 'u1'), NOW), evalAt(true), ids()).rec;
    const online = onlineStep(offline, hike, { ...serverIncident(['MANUAL_SOS']), id: 'local-1' });
    assert.equal(online.sosRequestedAt, null);
    assert.equal(online.incidentOnServer, true);
    assert.equal(provisionalIncidentId(online), null);
    assert.equal(pendingCount(online, 0), 0);
  });

  it('if the server does not have the SOS yet, the request stays', () => {
    const rec = requestSos(newRecord(hike, 'u1'), NOW);
    assert.equal(onlineStep(rec, hike, serverIncident(['RETURN_OVERDUE'])).sosRequestedAt, NOW);
  });

  it('a hike closed on the server drops a pending SOS (rule 03: resolved means resolved)', () => {
    const rec = requestSos(newRecord(hike, 'u1'), NOW);
    const closed = onlineStep(rec, { ...hike, status: 'COMPLETED' }, null);
    assert.equal(closed.sosRequestedAt, null);
    assert.equal(closed.hike.status, 'COMPLETED');
    assert.equal(sosActive(closed), false);
  });
});
