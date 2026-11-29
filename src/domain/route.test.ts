/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TRAILS } from '../data/trails.ts';
import { distanceToRouteM, haversineM } from './geo.ts';
import {
  bearingDeg,
  difficultyFor,
  estimateRoundTripHours,
  formatDistance,
  offsetPoint,
  osmLink,
  pickReturnOption,
  pointAlongRoute,
  routeLengthM,
} from './route.ts';

const A = { lat: 43.1575, lng: 77.0587 }; // Medeu
const B = { lat: 43.1475, lng: 77.0587 }; // ~1.11 km south of A

describe('route geometry', () => {
  it('measures a polyline', () => {
    assert.equal(routeLengthM([]), 0);
    assert.equal(routeLengthM([A]), 0);
    assert.ok(Math.abs(routeLengthM([A, B]) - haversineM(A, B)) < 1e-6);
    assert.ok(Math.abs(routeLengthM([A, B, A]) - 2 * haversineM(A, B)) < 1e-6);
  });

  it('offsets a point by the requested distance and direction', () => {
    const east = offsetPoint(A, 90, 500);
    assert.ok(Math.abs(haversineM(A, east) - 500) < 2);
    assert.ok(Math.abs(east.lat - A.lat) < 1e-9);
    assert.ok(Math.abs(bearingDeg(A, east) - 90) < 0.5);
    assert.ok(Math.abs(bearingDeg(A, B) - 180) < 0.5);
  });

  it('finds the point along the route and clamps at both ends', () => {
    const route = [A, B];
    const len = routeLengthM(route);
    assert.deepEqual(pointAlongRoute(route, -50)!.point, A);
    assert.deepEqual(pointAlongRoute(route, len + 500)!.point, B);
    const mid = pointAlongRoute(route, len / 2)!;
    assert.ok(Math.abs(haversineM(A, mid.point) - len / 2) < 1);
    assert.ok(Math.abs(mid.bearing - 180) < 0.5);
    assert.equal(pointAlongRoute([], 10), null);
  });

  it('a point pushed sideways from the route is that far from the route', () => {
    const route = TRAILS[0].route;
    const { point, bearing } = pointAlongRoute(route, 1500)!;
    const away = offsetPoint(point, bearing + 90, 1200);
    const d = distanceToRouteM(away, route)!;
    // The trail can bend back towards the point, so only a lower bound is guaranteed.
    assert.ok(d > 300, `expected > 300 m, got ${Math.round(d)}`);
  });
});

describe('planning estimates', () => {
  it("uses Naismith's rule for out-and-back, rounded up to 30 min", () => {
    assert.equal(estimateRoundTripHours(5000, 0), 2); // 10 km flat
    assert.equal(estimateRoundTripHours(5000, 600), 3); // + 1 h of climbing
    assert.equal(estimateRoundTripHours(5200, 710), 3.5); // Big Almaty Lake: 2.08 h + 1.18 h
    assert.equal(estimateRoundTripHours(100, null), 0.5); // never below 30 min
  });

  it('labels difficulty', () => {
    assert.equal(difficultyFor(2, 150), 'EASY');
    assert.equal(difficultyFor(3.5, 710), 'MODERATE');
    assert.equal(difficultyFor(7, 1840), 'HARD');
    assert.equal(difficultyFor(2, 1300), 'HARD');
  });

  it('picks the smallest return option that covers the estimate', () => {
    assert.equal(pickReturnOption([2, 4, 6, 8], 3.5), 4);
    assert.equal(pickReturnOption([8, 2, 6, 4], 4), 4);
    assert.equal(pickReturnOption([2, 4, 6, 8], 11), 8);
  });

  it('formats distances and map links', () => {
    assert.equal(formatDistance(847), '850 m');
    assert.equal(formatDistance(5220), '5.2 km');
    assert.equal(osmLink({ lat: 43.05061, lng: 76.98502 }),
      'https://www.openstreetmap.org/?mlat=43.05061&mlon=76.98502#map=15/43.05061/76.98502');
  });
});

describe('Almaty trail data', () => {
  it('has unique ids and names', () => {
    assert.equal(new Set(TRAILS.map((t) => t.id)).size, TRAILS.length);
    assert.equal(new Set(TRAILS.map((t) => t.name)).size, TRAILS.length);
  });

  for (const t of TRAILS) {
    it(`${t.name}: a plausible trail in the Almaty mountains`, () => {
      assert.ok(t.route.length >= 10, 'too few points');
      for (const p of t.route) {
        assert.ok(p.lat > 42.9 && p.lat < 43.3 && p.lng > 76.7 && p.lng < 77.3, `point outside Almaty area: ${p.lat},${p.lng}`);
      }
      const km = routeLengthM(t.route) / 1000;
      assert.ok(km > 1 && km < 15, `length ${km.toFixed(1)} km`);
      // No big jumps. Simplification turns straight stretches into one long segment
      // (up to ~450 m here), and the source data has gaps under 300 m.
      for (let i = 1; i < t.route.length; i++) {
        assert.ok(haversineM(t.route[i - 1], t.route[i]) < 600, `jump at point ${i}`);
      }
      assert.ok(t.ascentM >= 0 && t.ascentM < 2500);
      assert.ok(t.highestM > 1000 && t.highestM < 4500);
    });
  }
});
