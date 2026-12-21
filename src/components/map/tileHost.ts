// Phone side of the offline map: answers the map page's tile requests (MapFrame.tsx).
//
// Order for every tile / font file:
//   1. the map that ships INSIDE the app (assets/map/almaty-map.db: Almaty + the mountains, built by
//      scripts/build-offline-map.mjs) → works without any network, always the same;
//   2. tiles fetched before (map-cache.db on the phone) → places outside the area seen once online;
//   3. the internet (OpenFreeMap / AWS terrain), then saved into the cache for next time.
// No network and not in 1 or 2 → "no tile": that part of the map stays empty, nothing breaks.
//
// Web: not used (MapFrame.web.tsx; the web page loads the same data from our own site).
import { importDatabaseFromAssetAsync, openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { bytesToBase64, type MapResource } from './tileCodec.ts';

/** Bump the name when the shipped map file changes: the phone copies the new asset once. */
const OFFLINE_DB = 'almaty-map-v1.db';
const CACHE_DB = 'map-cache.db';
/** Keep at most this many downloaded tiles (≈ 30–80 MB); the oldest go first. */
const CACHE_MAX_TILES = 3000;
const ONLINE_TIMEOUT_MS = 8_000;
/** After the network failed, do not try again for a while (no network in the mountains = no waiting). */
const OFFLINE_BACKOFF_MS = 30_000;
const MAX_PARALLEL_DOWNLOADS = 4;

const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const GLYPH_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

function once<T>(make: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => {
    if (!p) {
      p = make();
      p.catch(() => { p = null; }); // a failure is not remembered: the next request tries again
    }
    return p;
  };
}

const MAP_ASSET = require('../../../assets/map/almaty-map.db');

async function openOffline(forceOverwrite: boolean): Promise<SQLiteDatabase> {
  // Copies the asset into the app's database folder (only the first time unless forced).
  await importDatabaseFromAssetAsync(OFFLINE_DB, { assetId: MAP_ASSET, forceOverwrite });
  const db = await openDatabaseAsync(OFFLINE_DB, { useNewConnection: true });
  // A copy cut short (app killed during the first start) would be broken: check it can be read.
  await db.getFirstAsync("SELECT value FROM meta WHERE key = 'format'");
  return db;
}

const offlineDb = once(async (): Promise<SQLiteDatabase> => {
  try {
    return await openOffline(false);
  } catch {
    return openOffline(true); // broken copy: copy it again from the app
  }
});

const cacheDb = once(async (): Promise<SQLiteDatabase> => {
  const db = await openDatabaseAsync(CACHE_DB, { useNewConnection: true });
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS tiles (key TEXT PRIMARY KEY NOT NULL, data BLOB NOT NULL, saved_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS tiles_saved ON tiles (saved_at);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
  `);
  return db;
});

/** The shipped map file's own record of the online vector source it was built from (fallback URL). */
const builtFrom = once(async () =>
  (await (await offlineDb()).getFirstAsync<{ value: string }>("SELECT value FROM meta WHERE key = 'vector_source'"))?.value ?? null);

const keyOf = (r: MapResource) => (r.kind === 'glyph' ? `glyph/${r.fontstack}/${r.range}` : `${r.kind}/${r.z}/${r.x}/${r.y}`);

async function fromOffline(r: MapResource): Promise<Uint8Array | null> {
  const db = await offlineDb();
  const row = r.kind === 'glyph'
    ? await db.getFirstAsync<{ data: Uint8Array }>('SELECT data FROM glyphs WHERE fontstack = ? AND range = ?', r.fontstack, r.range)
    : await db.getFirstAsync<{ data: Uint8Array }>('SELECT data FROM tiles WHERE layer = ? AND z = ? AND x = ? AND y = ?', r.kind, r.z, r.x, r.y);
  return row?.data ?? null;
}

async function fromCache(key: string): Promise<Uint8Array | null> {
  const row = await (await cacheDb()).getFirstAsync<{ data: Uint8Array }>('SELECT data FROM tiles WHERE key = ?', key);
  return row?.data ?? null;
}

let saves = 0;
async function saveToCache(key: string, data: Uint8Array): Promise<void> {
  const db = await cacheDb();
  await db.runAsync('INSERT OR REPLACE INTO tiles (key, data, saved_at) VALUES (?, ?, ?)', key, data, Date.now());
  if (++saves % 50 === 0) {
    await db.runAsync('DELETE FROM tiles WHERE key IN (SELECT key FROM tiles ORDER BY saved_at DESC LIMIT -1 OFFSET ?)', CACHE_MAX_TILES);
  }
}

// ── the internet (optional) ──────────────────────────────────────────────────
let offlineUntil = 0;
let running = 0;
const waiting: (() => void)[] = [];

async function download(url: string): Promise<Uint8Array | null> {
  return request(url, (res) => res.arrayBuffer().then((b) => new Uint8Array(b)));
}

async function request<T>(url: string, read: (res: Response) => Promise<T>): Promise<T | null> {
  if (Date.now() < offlineUntil) return null;
  if (running >= MAX_PARALLEL_DOWNLOADS) await new Promise<void>((go) => waiting.push(go));
  running++;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ONLINE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (res.status === 404 || res.status === 204) return null; // no data there (e.g. the sea)
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await read(res);
  } catch {
    offlineUntil = Date.now() + OFFLINE_BACKOFF_MS;
    return null;
  } finally {
    clearTimeout(timer);
    running--;
    waiting.shift()?.();
  }
}

/** The current OpenFreeMap tile address (it changes with every map update), remembered on the phone. */
let vectorUrl: string | null = null;
let vectorUrlCheckedAt = 0;
async function vectorTemplate(): Promise<string | null> {
  if (vectorUrl && Date.now() - vectorUrlCheckedAt < 6 * 3_600_000) return vectorUrl;
  const db = await cacheDb().catch(() => null);
  const json = await request(TILEJSON_URL, (res) => res.text());
  if (json) {
    try {
      const url = (JSON.parse(json) as { tiles?: unknown[] }).tiles?.[0];
      if (typeof url === 'string' && url.startsWith('https://')) {
        vectorUrl = url;
        vectorUrlCheckedAt = Date.now();
        await db?.runAsync("INSERT OR REPLACE INTO meta (key, value) VALUES ('vector_url', ?)", url).catch(() => {});
        return url;
      }
    } catch { /* bad answer: use the remembered one */ }
  }
  vectorUrl ??= (await db?.getFirstAsync<{ value: string }>("SELECT value FROM meta WHERE key = 'vector_url'").catch(() => null))?.value
    ?? (await builtFrom().catch(() => null));
  return vectorUrl;
}

async function fromInternet(r: MapResource): Promise<Uint8Array | null> {
  if (r.kind === 'glyph') return download(GLYPH_URL.replace('{fontstack}', encodeURIComponent(r.fontstack)).replace('{range}', r.range));
  const template = r.kind === 'dem' ? DEM_URL : await vectorTemplate();
  if (!template) return null;
  return download(template.replace('{z}', String(r.z)).replace('{x}', String(r.x)).replace('{y}', String(r.y)));
}

/**
 * One tile or font file for the map page, as base64 (gzip-compressed tiles stay compressed: the page
 * inflates them). null = not available now. Never throws.
 */
export async function serveMapResource(r: MapResource): Promise<string | null> {
  try {
    const local = await fromOffline(r).catch((e) => {
      console.warn('[map] offline map file:', e instanceof Error ? e.message : e);
      return null;
    });
    if (local) return bytesToBase64(local);
    const key = keyOf(r);
    const cached = await fromCache(key).catch(() => null);
    if (cached) return bytesToBase64(cached);
    const fresh = await fromInternet(r);
    if (!fresh) return null;
    saveToCache(key, fresh).catch(() => {});
    return bytesToBase64(fresh);
  } catch {
    return null;
  }
}

/** Opens the shipped map early (first start copies ~25 MB once), so the first map shows at once. */
export function warmUpOfflineMap(): void {
  offlineDb().catch(() => {});
}
