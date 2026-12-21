import { test } from 'node:test';
import assert from 'node:assert/strict';
import { climbAheadM, elevationAt, fixAgeS, sameRoute, trackLengthM } from './hikeStats.ts';
import type { Profile } from '../../domain/elevation.ts';

const profile: Profile = {
  points: [{ d: 0, e: 1000 }, { d: 1000, e: 1200 }, { d: 2000, e: 1100 }, { d: 3000, e: 1500 }],
  lengthM: 3000, startM: 1000, topM: 1500, ascentM: 600,
};

test('elevation is interpolated along the route and clamped at the ends', () => {
  assert.equal(elevationAt(profile, 500), 1100);
  assert.equal(elevationAt(profile, -10), 1000);
  assert.equal(elevationAt(profile, 9999), 1500);
  assert.equal(elevationAt(null, 10), null);
});

test('climb ahead counts only the rises still to come', () => {
  assert.equal(climbAheadM(profile, 0), 600);
  assert.equal(climbAheadM(profile, 1500), 400); // 1150 → 1100 (down), then up to 1500
  assert.equal(climbAheadM(profile, 3000), 0);
});

test('track length and fix age', () => {
  const a = { lat: 43, lng: 77 }, b = { lat: 43.01, lng: 77 };
  assert.ok(Math.abs(trackLengthM([a, b]) - 1112) < 5);
  assert.equal(trackLengthM([a]), 0);
  assert.equal(fixAgeS([{ ...a, timestamp: 1000, accuracy: 5 }], 31_000), 30);
  assert.equal(fixAgeS([], 1), null);
});

test('a saved route is recognised as the same trail', () => {
  const r = [{ lat: 43, lng: 77 }, { lat: 43.1, lng: 77.1 }, { lat: 43.2, lng: 77.2 }];
  assert.equal(sameRoute(r, r.map((p) => ({ ...p }))), true);
  assert.equal(sameRoute(r, r.slice(0, 2)), false);
});
