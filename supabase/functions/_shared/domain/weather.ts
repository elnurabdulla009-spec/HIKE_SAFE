// Turns an hourly mountain forecast into what matters for one hike: the range of temperatures,
// the strongest wind, the rain chance, thunderstorms, and whether the return is after sunset.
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
  afterDark: boolean;
  freezing: boolean;
  strongWind: boolean;
  wet: boolean;
}

const HOUR = 3_600_000;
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
  return {
    tMin,
    tMax,
    windMax,
    rainMax,
    stormFrom: storm === undefined ? null : f.time[storm],
    sunset,
    afterDark: sunset !== null && to > sunset,
    freezing: tMin < 0,
    strongWind: windMax >= WEATHER_LIMITS.strongWindKmh,
    wet: rainMax >= WEATHER_LIMITS.wetRainChance,
  };
}
