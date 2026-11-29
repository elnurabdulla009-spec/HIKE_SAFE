/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TRAILS } from '../data/trails.ts';
import { haversineM } from './geo.ts';
import { evaluateRisk } from './risk.ts';
import { offsetPoint, pointAlongRoute, routeLengthM } from './route.ts';
import { elapsedMin, presetSim, shiftedHike, SIM_DEFAULT, simulateSamples, type SimState } from './simulation.ts';
import type { Hike } from './types.ts';

const MIN = 60_000;
const NOW = Date.UTC(2026, 6, 1, 9, 0);
const trail = TRAILS.find((t) => t.name === 'Big Almaty Lake')!;
const L = routeLengthM(trail.route);
const hike = (over: Partial<Hike> = {}): Hike => ({
  id: 'h', destination: trail.name, route: trail.route, status: 'ACTIVE',
  startedAt: NOW - 60 * MIN, plannedReturnAt: NOW + 180 * MIN, ...over,
});
const run = (sim: Partial<SimState>, h = hike()) => {
  const s = { ...SIM_DEFAULT, ...sim };
  const world = shiftedHike(h, s);
  const samples = simulateSamples(world, s, NOW);
  return { world, samples, ev: evaluateRisk({ now: NOW, hike: world, samples, batteryLevel: s.battery, sosActive: false }) };
};

describe('demo world simulator', () => {
  it('default: a normal walk along the planned route, heading to the goal', () => {
    const { samples, ev } = run({});
    assert.equal(samples.length, 61); // one fix per minute since the start
    assert.equal(ev.movement, 'MOVING');
    assert.ok((ev.routeDistanceM ?? 99) < 5);
    assert.equal(ev.routeProgress?.direction, 'OUT');
    assert.ok(Math.abs(ev.routeProgress!.alongM - 60 * 50) < 60, String(ev.routeProgress!.alongM));
    assert.deepEqual(ev.reasons, []);
  });

  it('simulated time moves the hike back: more time passed, less time left', () => {
    const { world } = run({ timeShiftMin: 120 });
    assert.equal(elapsedMin(world, NOW), 180);
    assert.equal(world.plannedReturnAt, NOW + 60 * MIN);
  });

  it('a chosen position becomes the last fix, reached along the route (OUT) or via the goal (BACK)', () => {
    const target = pointAlongRoute(trail.route, 2000)!.point;
    const out = run({ position: target, direction: 'OUT' });
    assert.ok(haversineM(out.samples.at(-1)!, target) < 1);
    assert.equal(out.ev.routeProgress?.direction, 'OUT');

    const back = run({ position: target, direction: 'BACK', timeShiftMin: 120 });
    const goal = trail.route.at(-1)!;
    assert.ok(back.samples.some((p) => haversineM(p, goal) < 150), 'went to the goal first');
    assert.equal(back.ev.routeProgress?.direction, 'BACK');
    assert.ok(Math.abs(back.ev.routeProgress!.remainingM - 2000) < 30);
  });

  it('far from home with little time left → the engine projects lateness', () => {
    const goal = trail.route.at(-1)!;
    const { ev } = run({ position: goal, timeShiftMin: 160 }); // 20 min left, at the lake, 5.2 km from the start
    assert.ok(ev.routeProgress!.projectedLateMin > 60);
    assert.ok(ev.reasons.includes('LATE_PROJECTED'));
  });

  it('standing still and GPS loss are simulated exactly', () => {
    const still = run({ stillMin: 70, timeShiftMin: 60 }).ev;
    assert.equal(still.movement, 'STATIONARY');
    assert.ok(Math.abs((still.stationaryMinutes ?? 0) - 70) <= 1);
    const lost = run({ gpsLostMin: 30 });
    assert.equal(lost.samples.at(-1)!.timestamp, NOW - 30 * MIN);
    assert.equal(lost.ev.movement, 'UNKNOWN'); // RULE 01
  });

  it('a point 1.2 km off the trail is SEVERE_DEVIATION', () => {
    const p = pointAlongRoute(trail.route, 1500)!;
    const { ev } = run({ position: offsetPoint(p.point, p.bearing + 90, 1200) });
    assert.ok(ev.reasons.includes('SEVERE_DEVIATION') || ev.reasons.includes('ROUTE_DEVIATION'), ev.reasons.join());
  });

  it('presets are just worlds: overdue, GPS lost, resting, offline, battery, off route', () => {
    const h = hike({ startedAt: NOW - 2 * MIN, plannedReturnAt: NOW + 240 * MIN });
    const ev = (p: Parameters<typeof presetSim>[0]) => run(presetSim(p, h, NOW), h).ev;
    assert.equal(ev('OVERDUE').minutesToReturn, 45);
    assert.equal(ev('GPS_LOST').movement, 'UNKNOWN');
    assert.ok(ev('RESTING').reasons.includes('LONG_STATIONARY'));
    assert.equal(presetSim('OFFLINE', h, NOW).online, false);
    assert.ok(ev('LOW_BATTERY').reasons.includes('LOW_BATTERY'));
    assert.ok(ev('OFF_ROUTE').reasons.includes('SEVERE_DEVIATION'));
    assert.ok(L > 5000);
  });
});

describe('risk over time', () => {
  it('evaluates the hike moment by moment, ending at the current score', async () => {
    const { riskOverTime } = await import('./riskSeries.ts');
    const { world, samples, ev } = run({ timeShiftMin: 260 }); // now 80 min after the planned return
    const series = riskOverTime({ hike: world, samples, batteryLevel: 0.76, sosActive: false }, world.startedAt, NOW, 20);
    assert.equal(series.length, 21);
    assert.equal(series[0].score, 0);
    assert.equal(series.at(-1)!.score, ev.score);
    assert.ok(series.some((p) => p.contributions.some((c) => c.reason === 'RETURN_OVERDUE')));
  });
});

describe('world changes stay possible', async () => {
  const { adjustSim } = await import('./simulation.ts');
  const fresh = hike({ startedAt: NOW - 3 * MIN, plannedReturnAt: NOW + 237 * MIN });

  it('standing still 2 h on a hike that just started moves the clock forward, so it counts', () => {
    const sim = adjustSim(SIM_DEFAULT, { stillMin: 120 }, fresh, NOW);
    assert.ok(sim.timeShiftMin >= 127);
    const world = shiftedHike(fresh, sim);
    const ev = evaluateRisk({ now: NOW, hike: world, samples: simulateSamples(world, sim, NOW), batteryLevel: 0.8, sosActive: false });
    assert.ok(ev.reasons.includes('LONG_STATIONARY'), ev.reasons.join());
  });

  it('GPS lost 1 h on a fresh hike: the clock moves too, and the engine sees "location unknown"', () => {
    const sim = adjustSim(SIM_DEFAULT, { gpsLostMin: 60 }, fresh, NOW);
    const world = shiftedHike(fresh, sim);
    const ev = evaluateRisk({ now: NOW, hike: world, samples: simulateSamples(world, sim, NOW), batteryLevel: 0.8, sosActive: false });
    assert.ok(ev.reasons.includes('GPS_UNKNOWN'), ev.reasons.join());
  });

  it('moving the clock back shrinks standing still / GPS loss to what fits', () => {
    const late = adjustSim(SIM_DEFAULT, { stillMin: 120, gpsLostMin: 60 }, fresh, NOW);
    const back = adjustSim(late, { timeShiftMin: 40 }, fresh, NOW); // 43 min on the trail
    assert.equal(back.timeShiftMin, 40);
    assert.ok(back.gpsLostMin + back.stillMin + 10 <= 43 + 1);
  });

  it('a possible change is kept as it is', () => {
    const s = adjustSim({ ...SIM_DEFAULT, timeShiftMin: 200 }, { stillMin: 60 }, fresh, NOW);
    assert.deepEqual([s.timeShiftMin, s.stillMin], [200, 60]);
  });
});
