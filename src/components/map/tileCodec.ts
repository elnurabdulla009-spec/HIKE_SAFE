// Small pure helpers for the offline map (no React, no Expo): tested in node (tileCodec.test.ts).

/** A box on the map ([west, south, east, north] in degrees) and the zoom levels stored for it. */
export interface TileArea {
  bbox: [number, number, number, number];
  zooms: [number, number];
}

/** What the map page asks the app for. */
export type MapResource =
  | { kind: 'omt' | 'dem'; z: number; x: number; y: number }
  | { kind: 'glyph'; fontstack: string; range: string };

export const lon2tile = (lng: number, z: number) => Math.floor(((lng + 180) / 360) * 2 ** z);
export const lat2tile = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z);
};

/** True if tile z/x/y lies (at least partly) inside one of the areas at a stored zoom. */
export function tileInAreas(areas: TileArea[], z: number, x: number, y: number): boolean {
  return areas.some(({ bbox: [w, s, e, n], zooms: [z0, z1] }) =>
    z >= z0 && z <= z1 && x >= lon2tile(w, z) && x <= lon2tile(e, z) && y >= lat2tile(n, z) && y <= lat2tile(s, z));
}

const isTileNo = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;

/** Requests come from the WebView page: accept only well-formed ones (never build SQL or URLs from anything else). */
export function parseMapResource(m: { kind?: unknown; z?: unknown; x?: unknown; y?: unknown; fontstack?: unknown; range?: unknown }): MapResource | null {
  if (m.kind === 'omt' || m.kind === 'dem') {
    if (!isTileNo(m.z, 22)) return null;
    const n = 2 ** (m.z as number) - 1;
    if (!isTileNo(m.x, n) || !isTileNo(m.y, n)) return null;
    return { kind: m.kind, z: m.z as number, x: m.x as number, y: m.y as number };
  }
  if (m.kind === 'glyph' && typeof m.fontstack === 'string' && typeof m.range === 'string'
    && /^[A-Za-z ]{1,64}$/.test(m.fontstack) && /^\d{1,5}-\d{1,5}$/.test(m.range)) {
    return { kind: 'glyph', fontstack: m.fontstack, range: m.range };
  }
  return null;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Bytes → base64 (Hermes has no Buffer). Fast enough for map tiles (~100 kB in a few ms). */
export function bytesToBase64(bytes: Uint8Array): string {
  const out: string[] = [];
  let chunk = '';
  const len = bytes.length;
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    chunk += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    if (chunk.length >= 8192) { out.push(chunk); chunk = ''; }
  }
  if (i < len) {
    const n = (bytes[i] << 16) | ((i + 1 < len ? bytes[i + 1] : 0) << 8);
    chunk += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < len ? B64[(n >> 6) & 63] : '=') + '=';
  }
  out.push(chunk);
  return out.join('');
}
