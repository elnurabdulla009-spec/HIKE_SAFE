// Free weather and elevation data from Open-Meteo (https://open-meteo.com): no key, no account.
// Only coordinates of a planned route are sent, never anything about the user.
import type { LatLng } from '../domain/types.ts';
import type { Forecast } from '../domain/weather.ts';

const TIMEOUT_MS = 10_000;

async function getJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const coord = (v: number) => v.toFixed(4);

/** Hourly forecast for the next 2 days at a point; `elevationM` makes Open-Meteo correct the temperature for height. */
export async function fetchForecast(p: LatLng, elevationM: number): Promise<Forecast> {
  const url = 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${coord(p.lat)}&longitude=${coord(p.lng)}&elevation=${Math.round(elevationM)}`
    + '&hourly=temperature_2m,precipitation_probability,wind_speed_10m,weather_code&daily=sunrise,sunset'
    + '&timeformat=unixtime&timezone=GMT&forecast_days=2';
  const j = (await getJson(url)) as {
    hourly: { time: number[]; temperature_2m: number[]; precipitation_probability: (number | null)[]; wind_speed_10m: number[]; weather_code: number[] };
    daily: { sunset: number[]; sunrise?: number[] };
  };
  return {
    time: j.hourly.time.map((s) => s * 1000),
    temperature: j.hourly.temperature_2m,
    rainChance: j.hourly.precipitation_probability,
    wind: j.hourly.wind_speed_10m,
    code: j.hourly.weather_code,
    sunsets: j.daily.sunset.map((s) => s * 1000),
    sunrises: (j.daily.sunrise ?? []).map((s) => s * 1000),
  };
}

/** Elevations (m) of up to 100 points. */
export async function fetchElevations(points: LatLng[]): Promise<number[]> {
  const pts = points.slice(0, 100);
  const url = 'https://api.open-meteo.com/v1/elevation'
    + `?latitude=${pts.map((p) => coord(p.lat)).join(',')}&longitude=${pts.map((p) => coord(p.lng)).join(',')}`;
  const j = (await getJson(url)) as { elevation: number[] };
  if (!Array.isArray(j.elevation) || j.elevation.length !== pts.length) throw new Error('Open-Meteo: bad elevation answer');
  return j.elevation;
}
