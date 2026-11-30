/// <reference types="node" />
// Demo scenarios on a hike that has JUST started — exactly what happens during
// the live presentation: sign in, plan a hike, then tap a scenario chip.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { mockApi as api, mockControls } from './mockApi.ts';
import { TRAILS } from './trails.ts';

const HOUR = 3_600_000;

async function startFreshHike() {
  await api.verifySignInCode('demo@hikesafe.kz', '123456');
  await api.addContact({ name: 'Aigerim', phone: '+77011234567' });
  return api.startHike({ destination: 'Big Almaty Lake', route: [], plannedReturnAt: Date.now() + 4 * HOUR });
}

/** Same, but with the real Big Almaty Lake trail picked on the map. */
async function startTrailHike() {
  await api.verifySignInCode('demo@hikesafe.kz', '123456');
  await api.addContact({ name: 'Aigerim', phone: '+77011234567' });
  const trail = TRAILS.find((t) => t.name === 'Big Almaty Lake')!;
  return api.startHike({ destination: trail.name, route: trail.route, plannedReturnAt: Date.now() + 4 * HOUR });
}

describe('mock scenarios on a just-started hike', () => {
  beforeEach(() => mockControls.reset());
  afterEach(() => mockControls.reset());

  it('GPS_LOST → movement UNKNOWN with GPS_UNKNOWN, never STATIONARY (RULE 01)', async () => {
    const hike = await startFreshHike();
    mockControls.setScenario('GPS_LOST');
    const { evaluation: ev, lastFixAt } = await api.getLiveStatus(hike.id);
    assert.equal(ev.movement, 'UNKNOWN');
    assert.notEqual(ev.gps, 'FRESH');
    assert.ok(ev.reasons.includes('GPS_UNKNOWN'), `reasons were ${ev.reasons.join(',')}`);
    assert.ok(!ev.reasons.includes('LONG_STATIONARY'));
    assert.equal(ev.stationaryMinutes, null);
    assert.ok(lastFixAt !== null && lastFixAt < Date.now() - 10 * 60_000, 'last fix should be old');
  });

  it('RESTING → movement STATIONARY', async () => {
    const hike = await startFreshHike();
    mockControls.setScenario('RESTING');
    const { evaluation: ev } = await api.getLiveStatus(hike.id);
    assert.equal(ev.movement, 'STATIONARY');
    assert.equal(ev.gps, 'FRESH');
    assert.ok((ev.stationaryMinutes ?? 0) >= 60);
    assert.ok(ev.reasons.includes('LONG_STATIONARY'));
  });

  it('OVERDUE → minutesToReturn > 0 and an incident is opened', async () => {
    const hike = await startFreshHike();
    mockControls.setScenario('OVERDUE');
    const { evaluation: ev, incident } = await api.getLiveStatus(hike.id);
    assert.ok(ev.minutesToReturn > 0, `minutesToReturn was ${ev.minutesToReturn}`);
    assert.ok(ev.reasons.includes('RETURN_OVERDUE'));
    assert.equal(incident?.status, 'OPEN');
    assert.equal(incident?.hikeId, hike.id);
  });

  it('OFFLINE → incident is QUEUED_OFFLINE, never CONTACT_NOTIFIED (RULE 04)', async () => {
    const hike = await startFreshHike();
    mockControls.setScenario('OFFLINE');
    const live = await api.getLiveStatus(hike.id);
    assert.equal(live.network, 'OFFLINE');
    assert.ok(live.incident, 'an incident should exist while offline');
    assert.equal(live.incident.delivery, 'QUEUED_OFFLINE');
    // Repeated polling while offline must never claim delivery.
    for (let i = 0; i < 3; i++) {
      const again = await api.getLiveStatus(hike.id);
      assert.notEqual(again.incident?.delivery, 'CONTACT_NOTIFIED');
    }
  });

  it('pressing SOS twice gives only one incident (RULE 02)', async () => {
    const hike = await startFreshHike();
    const first = await api.sendSos(hike.id);
    const second = await api.sendSos(hike.id);
    assert.equal(second.id, first.id);
    const live = await api.getLiveStatus(hike.id);
    assert.equal(live.incident?.id, first.id);
    assert.ok(live.evaluation.reasons.includes('MANUAL_SOS'));
  });

  it('with a real trail, WALKING stays on the route and the map gets a track', async () => {
    const hike = await startTrailHike();
    const { evaluation: ev, track, lastFixAt } = await api.getLiveStatus(hike.id);
    assert.equal(ev.movement, 'MOVING');
    assert.ok(ev.routeDistanceM !== null && ev.routeDistanceM < 30, `routeDistanceM was ${ev.routeDistanceM}`);
    assert.ok(!ev.reasons.includes('ROUTE_DEVIATION') && !ev.reasons.includes('SEVERE_DEVIATION'));
    assert.ok(track.length >= 1);
    assert.equal(track.at(-1)?.timestamp, lastFixAt);
  });

  it('OFF_ROUTE → the hiker is far from the planned route', async () => {
    const hike = await startTrailHike();
    mockControls.setScenario('OFF_ROUTE');
    const { evaluation: ev } = await api.getLiveStatus(hike.id);
    assert.ok((ev.routeDistanceM ?? 0) > 300, `routeDistanceM was ${ev.routeDistanceM}`);
    assert.ok(ev.reasons.includes('ROUTE_DEVIATION') || ev.reasons.includes('SEVERE_DEVIATION'), `reasons were ${ev.reasons.join(',')}`);
  });

  it('GPS_LOST with a trail: the map shows only the old track, ending at the last known fix (RULE 01)', async () => {
    const hike = await startTrailHike();
    mockControls.setScenario('GPS_LOST');
    const { evaluation: ev, track, lastFixAt } = await api.getLiveStatus(hike.id);
    assert.notEqual(ev.gps, 'FRESH');
    assert.equal(track.at(-1)?.timestamp, lastFixAt);
    assert.ok(track.every((p) => p.timestamp <= Date.now() - 30 * 60_000), 'no fresh points while GPS is lost');
  });

  it('Telegram (demo): the alert reaches the contact only once they connected, and never while offline (RULE 04)', async () => {
    const hike = await startFreshHike();
    const [contact] = await api.listContacts();
    assert.equal(contact.telegramConnected, false);
    assert.equal(contact.telegramLink, null); // the demo has no bot

    mockControls.setScenario('OFFLINE'); // late and no network: the alert waits on the phone
    assert.equal((await api.getLiveStatus(hike.id)).incident?.delivery, 'QUEUED_OFFLINE');
    mockControls.connectTelegram(contact.id);
    assert.equal((await api.getLiveStatus(hike.id)).incident?.delivery, 'QUEUED_OFFLINE'); // still offline
    mockControls.setScenario('OVERDUE'); // network is back
    assert.equal((await api.getLiveStatus(hike.id)).incident?.delivery, 'CONTACT_NOTIFIED');
    assert.equal((await api.listContacts())[0].telegramConnected, true);
  });

  it('Telegram (demo): without a connected contact the alert stops at the server', async () => {
    const hike = await startFreshHike();
    mockControls.setScenario('OVERDUE');
    assert.equal((await api.getLiveStatus(hike.id)).incident?.delivery, 'SENT_TO_SERVER');
  });

  it('after finishHike the hike never raises an alert again (RULE 03)', async () => {
    const hike = await startFreshHike();
    await api.finishHike(hike.id);
    for (const s of ['OVERDUE', 'GPS_LOST', 'RESTING', 'OFFLINE', 'LOW_BATTERY', 'OFF_ROUTE'] as const) {
      mockControls.setScenario(s);
      const live = await api.getLiveStatus(hike.id);
      assert.equal(live.incident, null, `scenario ${s} opened an incident`);
      assert.equal(live.evaluation.shouldEscalate, false, `scenario ${s} wanted to escalate`);
      assert.equal(live.evaluation.level, 'LOW');
    }
    await assert.rejects(api.sendSos(hike.id));
  });
});
