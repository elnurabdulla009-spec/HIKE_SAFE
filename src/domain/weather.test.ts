/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TRAILS } from '../data/trails.ts';
import { profileOf, resampleRoute, smooth } from './elevation.ts';
import { routeLengthM } from './route.ts';
import { summarizeForecast, type Forecast } from './weather.ts';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 6, 4, 0); // 09:00 in Almaty

const forecast = (over: Partial<Forecast> = {}): Forecast => ({
  time: Array.from({ length: 24 }, (_, i) => T0 + i * H),
  temperature: Array.from({ length: 24 }, (_, i) => -2 + i * 0.5),
  rainChance: Array.from({ length: 24 }, (_, i) => (i === 5 ? 70 : 10)),
  wind: Array.from({ length: 24 }, (_, i) => (i === 3 ? 45 : 15)),
  code: Array.from({ length: 24 }, (_, i) => (i === 6 ? 95 : 2)),
  sunsets: [T0 + 8 * H],
  ...over,
});

describe('hike weather', () => {
  it('summarizes only the hours of the hike', () => {
    const w = summarizeForecast(forecast(), T0, T0 + 2 * H)!;
    assert.deepEqual([w.tMin, w.tMax], [-2, -1]);
    assert.equal(w.windMax, 15);
    assert.equal(w.rainMax, 10);
    assert.equal(w.stormFrom, null);
    assert.equal(w.freezing, true);
    assert.equal(w.afterDark, false);
  });

  it('warns about wind, rain, thunderstorms and coming back after dark', () => {
    const w = summarizeForecast(forecast(), T0, T0 + 9 * H)!;
    assert.equal(w.strongWind, true);
    assert.equal(w.wet, true);
    assert.equal(w.stormFrom, T0 + 6 * H);
    assert.equal(w.sunset, T0 + 8 * H);
    assert.equal(w.afterDark, true);
  });

  it('no hours in range → no summary', () => {
    assert.equal(summarizeForecast(forecast(), T0 + 30 * H, T0 + 32 * H), null);
  });
});

describe('elevation profile', () => {
  it('every trail has one elevation per point and a sensible profile', () => {
    for (const t of TRAILS) {
      assert.equal(t.elevations.length, t.route.length, t.id);
      const p = profileOf(t.route, t.elevations)!;
      assert.ok(Math.abs(p.lengthM - routeLengthM(t.route)) < 1);
      assert.ok(p.topM >= p.startM);
      assert.ok(p.ascentM >= p.topM - p.startM - 10, `${t.id}: ascent ${p.ascentM}`);
    }
  });

  it('resamples a route evenly and smooths noise', () => {
    const r = resampleRoute(TRAILS[0].route, 20);
    assert.equal(r.length, 20);
    assert.deepEqual(r[0], TRAILS[0].route[0]);
    assert.deepEqual(smooth([0, 30, 0]), [15, 10, 15]);
    assert.equal(profileOf([TRAILS[0].route[0]], [1]), null);
  });
});

describe('hike weather: darkness and snow', () => {
  // Almaty, December: sunrise ~03:10 UTC (08:10 local), sunset ~11:20 UTC (16:20 local).
  const D0 = Date.UTC(2026, 11, 21, 0, 0);
  const day = (h: number) => D0 + h * H;
  const winter = (over: Partial<Forecast> = {}): Forecast => ({
    time: Array.from({ length: 48 }, (_, i) => D0 + i * H),
    temperature: Array.from({ length: 48 }, () => -15),
    rainChance: Array.from({ length: 48 }, () => 99),
    wind: Array.from({ length: 48 }, () => 10),
    code: Array.from({ length: 48 }, () => 73),
    sunrises: [day(3.2), day(27.2)],
    sunsets: [day(11.3), day(35.3)],
    ...over,
  });

  it('a hike started in the evening (after sunset) is in the dark, not "fine until tomorrow\'s sunset"', () => {
    const w = summarizeForecast(winter(), day(15), day(23))!; // 20:00 → 04:00 local
    assert.equal(w.startsInDark, true);
    assert.equal(w.afterDark, true);
    assert.equal(w.sunrise, day(27.2));
  });

  it('a daytime hike that ends after sunset is in the dark; one that ends before is not', () => {
    assert.equal(summarizeForecast(winter(), day(6), day(14))!.afterDark, true); // 11:00 → 19:00 local
    const ok = summarizeForecast(winter(), day(4), day(9))!; // 09:00 → 14:00 local
    assert.equal(ok.afterDark, false);
    assert.equal(ok.startsInDark, false);
  });

  it('-15 °C with 99 % precipitation is snow, never rain', () => {
    assert.equal(summarizeForecast(winter(), day(4), day(9))!.precip, 'snow');
    // Frost but no weather code for snow or rain: still snow (too cold for rain).
    assert.equal(summarizeForecast(winter({ code: Array.from({ length: 48 }, () => 3) }), day(4), day(9))!.precip, 'snow');
    // Warm with rain showers: rain.
    const warm = winter({ temperature: Array.from({ length: 48 }, () => 12), code: Array.from({ length: 48 }, () => 80) });
    assert.equal(summarizeForecast(warm, day(4), day(9))!.precip, 'rain');
  });
});
