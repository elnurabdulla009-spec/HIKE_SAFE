// Turns an hourly mountain forecast into what matters for one hike: the range of temperatures,
// the strongest wind, the rain or snow chance, thunderstorms, and whether any of the hike is in the dark.
// Pure TypeScript, unit-tested. The forecast itself comes from Open-Meteo (src/data/openMeteo.ts).

export interface Forecast {
  /** Hour starts, epoch ms. */
  time: number[];
  temperature: number[];
  /** %, may be missing for some hours. */
  rainChance: (number | null)[];
  /** km/h at 10 m. */
  wind: number[];
  /** WMO weather code (95–99 = thunderstorm). */
  code: number[];
  /** Sunsets of the forecast days, epoch ms. */
  sunsets: number[];
  /** Sunrises of the forecast days, epoch ms (optional: older callers only had sunsets). */
  sunrises?: number[];
}

export interface HikeWeather {
  tMin: number;
  tMax: number;
  windMax: number;
  rainMax: number;
  /** First hour with a thunderstorm during the hike, or null. */
  stormFrom: number | null;
  /** Sunset on the way (the first one after the start), or null. */
  sunset: number | null;
  /** Any part of the hike in the dark: starts at night, ends after sunset, or a sunset falls inside it. */
  afterDark: boolean;
  /** The hike starts while it is already dark (after sunset / before sunrise). */
  startsInDark: boolean;
  /** The next sunrise after the start, or null (shown when the hike starts in the dark). */
  sunrise: number | null;
  /** What falls from the sky: snow (snow codes, or too cold for rain) or rain. */
  precip: 'rain' | 'snow';
  freezing: boolean;
  strongWind: boolean;
  wet: boolean;
}

const HOUR = 3_600_000;
/** WMO weather codes: snow fall, snow grains, snow showers. */
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
/** WMO weather codes: drizzle, rain, freezing rain, rain showers, thunderstorms. */
const isRainCode = (c: number) => (c >= 51 && c <= 67) || (c >= 80 && c <= 82) || c >= 95;

/**
 * Is it dark at `t`? The last sunrise/sunset before `t` decides; before the first known one, the next one does
 * (a sunrise still to come = night). Unknown (no data) = not dark.
 */
function darkAt(t: number, sunrises: number[], sunsets: number[]): boolean {
  const events = [...sunrises.map((x) => ({ x, day: true })), ...sunsets.map((x) => ({ x, day: false }))].sort((a, b) => a.x - b.x);
  let last: { x: number; day: boolean } | null = null;
  for (const e of events) { if (e.x <= t) last = e; else break; }
  if (last) return !last.day;
  const next = events.find((e) => e.x > t);
  return next ? next.day : false;
}
/** Simple, explainable warning levels (design choices, not standards). */
export const WEATHER_LIMITS = { strongWindKmh: 40, wetRainChance: 60 } as const;

export function summarizeForecast(f: Forecast, from: number, to: number): HikeWeather | null {
  const idx = f.time.map((t, i) => [t, i] as const).filter(([t]) => t + HOUR > from && t <= to).map(([, i]) => i);
  if (idx.length === 0) return null;
  const temps = idx.map((i) => f.temperature[i]);
  const tMin = Math.round(Math.min(...temps));
  const tMax = Math.round(Math.max(...temps));
  const windMax = Math.round(Math.max(...idx.map((i) => f.wind[i])));
  const rainMax = Math.max(0, ...idx.map((i) => f.rainChance[i] ?? 0));
  const storm = idx.find((i) => f.code[i] >= 95);
  const sunset = f.sunsets.find((s) => s > from) ?? null;
  const sunrises = f.sunrises ?? [];
  // Before, only "back after the next sunset" counted: a hike started in the evening (after today's sunset)
  // compared with TOMORROW's sunset and got no warning at all, although it is entirely in the dark.
  const startsInDark = darkAt(from, sunrises, f.sunsets);
  const afterDark = startsInDark || darkAt(to, sunrises, f.sunsets) || f.sunsets.some((s) => s > from && s < to);
  // Precipitation chance is for rain OR snow: at -15 °C it is snow, never "rain".
  const codes = idx.map((i) => f.code[i]);
  const precip: 'rain' | 'snow' = codes.some((c) => SNOW_CODES.has(c)) || (!codes.some(isRainCode) && tMax <= 1) ? 'snow' : 'rain';
  return {
    tMin,
    tMax,
    windMax,
    rainMax,
    stormFrom: storm === undefined ? null : f.time[storm],
    sunset,
    afterDark,
    startsInDark,
    sunrise: sunrises.find((r) => r > from) ?? null,
    precip,
    freezing: tMin < 0,
    strongWind: windMax >= WEATHER_LIMITS.strongWindKmh,
    wet: rainMax >= WEATHER_LIMITS.wetRainChance,
  };
}
