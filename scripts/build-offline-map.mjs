// Builds the OFFLINE MAP that ships inside the app: assets/map/almaty-map.db (one SQLite file).
//
//   node scripts/build-offline-map.mjs        (Node >= 22.13: uses the built-in node:sqlite)
//
// Run it once (and again only to refresh the map data). It downloads:
//   - vector tiles (OpenFreeMap, OpenMapTiles schema = the same data the online map used):
//       full detail (z0-14) for Almaty city + the mountains with our 7 trails,
//       less detail for the region around it, and only a few overview tiles for Kazakhstan;
//   - terrain tiles for the hillshade (Terrarium PNG, AWS Open Data) for the same focus area;
//   - the font glyphs the style needs (Latin + Cyrillic, incl. Kazakh letters).
// Everything outside these boxes is NOT in the app: the map fetches it online and caches it.
//
// Size: only the layers our style draws are kept (no buildings, shops, house numbers), and every
// tile is stored gzip-compressed. The map page (src/components/map/mapPage.ts) inflates them.
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import { mkdirSync, rmSync, statSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'assets/map/almaty-map.db');
const TILEJSON = 'https://tiles.openfreemap.org/planet';
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const GLYPHS = 'https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/{range}.pbf';
const FONT = 'Noto Sans Regular';

/** [west, south, east, north] and the zoom levels stored for each box. Keep in sync with OFFLINE_AREA in mapPage.ts. */
const FOCUS = [76.70, 42.98, 77.32, 43.40]; // Almaty city + Ile-Alatau foothills with all 7 trails
const AREAS = [
  // z0-1: the whole world in 5 tiles (the very first view); z2-4 tiles cover whole continents and are
  // big, so they come from the internet (cached) like the rest of the world.
  { name: 'world', bbox: [-180, -85, 180, 85], zooms: [0, 1] },
  { name: 'kazakhstan', bbox: [46.0, 40.5, 87.5, 55.5], zooms: [5, 5] },
  { name: 'region', bbox: [73.5, 41.5, 80.5, 45.5], zooms: [6, 8] },
  { name: 'around', bbox: [76.20, 42.75, 77.80, 43.65], zooms: [9, 11] },
  { name: 'focus', bbox: FOCUS, zooms: [12, 14] },
];
const DEM_AREAS = [
  { bbox: [73.5, 41.5, 80.5, 45.5], zooms: [5, 7] },
  { bbox: [76.20, 42.75, 77.80, 43.65], zooms: [8, 10] },
  { bbox: FOCUS, zooms: [11, 12] },
];
/** Layers our style uses (+ park). Everything else is dropped from the tiles. */
const KEEP_LAYERS = new Set(['landuse', 'landcover', 'water', 'waterway', 'transportation', 'place', 'mountain_peak', 'park']);
/** Unicode ranges: Basic Latin..Latin Ext, Cyrillic (incl. Kazakh), punctuation, symbols. */
const GLYPH_RANGES = ['0-255', '256-511', '1024-1279', '1280-1535', '8192-8447', '8448-8703', '8704-8959'];

// ── tile maths ───────────────────────────────────────────────────────────────
const lon2x = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z);
};
function tilesIn([w, s, e, n], z) {
  const out = [];
  const x0 = lon2x(w, z), x1 = lon2x(e, z), y0 = lat2y(n, z), y1 = lat2y(s, z);
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([z, x, y]);
  return out;
}
function collect(areas) {
  const seen = new Map();
  for (const a of areas) for (let z = a.zooms[0]; z <= a.zooms[1]; z++) for (const t of tilesIn(a.bbox, z)) seen.set(t.join('/'), t);
  return [...seen.values()];
}

// ── minimal protobuf: keep only the wanted layers of a Mapbox Vector Tile ─────
function readVarint(buf, pos) {
  let result = 0, shift = 0, b;
  do { b = buf[pos++]; result += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
  return [result, pos];
}
function layerName(layer) {
  let pos = 0;
  while (pos < layer.length) {
    const [key, p1] = readVarint(layer, pos);
    const field = Math.floor(key / 8), wire = key & 7;
    if (wire === 2) {
      const [len, p2] = readVarint(layer, p1);
      if (field === 1) return layer.subarray(p2, p2 + len).toString('utf8');
      pos = p2 + len;
    } else if (wire === 0) pos = readVarint(layer, p1)[1];
    else if (wire === 5) pos = p1 + 4;
    else if (wire === 1) pos = p1 + 8;
    else throw new Error('bad wire type');
  }
  return '';
}
function filterTile(pbf) {
  const parts = [];
  let pos = 0;
  while (pos < pbf.length) {
    const start = pos;
    const [key, p1] = readVarint(pbf, pos);
    if ((key & 7) !== 2) throw new Error('unexpected top-level field');
    const [len, p2] = readVarint(pbf, p1);
    pos = p2 + len;
    if (KEEP_LAYERS.has(layerName(pbf.subarray(p2, pos)))) parts.push(pbf.subarray(start, pos));
  }
  return Buffer.concat(parts);
}

// ── download with a few parallel requests and retries ────────────────────────
async function get(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'hikesafe-offline-map-builder' } });
      if (res.status === 404 || res.status === 204) return null; // empty sea / no data
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 800 * i));
    }
  }
}
async function pool(items, n, fn) {
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
      if (++done % 100 === 0) process.stdout.write(`  ${done}/${items.length}\n`);
    }
  }));
}
const gunzipIfNeeded = (b) => (b.length > 2 && b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b);

// ── build ────────────────────────────────────────────────────────────────────
const tilejson = await (await fetch(TILEJSON)).json();
const vectorUrl = tilejson.tiles[0];
console.log('vector tiles from', vectorUrl);

mkdirSync(dirname(OUT), { recursive: true });
const TMP = `${OUT}.tmp`;
rmSync(TMP, { force: true });
const db = new DatabaseSync(TMP);
db.exec(`
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE tiles (layer TEXT NOT NULL, z INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, data BLOB NOT NULL,
    PRIMARY KEY (layer, z, x, y)) WITHOUT ROWID;
  CREATE TABLE glyphs (fontstack TEXT NOT NULL, range TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (fontstack, range));
`);
const putTile = db.prepare('INSERT OR REPLACE INTO tiles (layer, z, x, y, data) VALUES (?, ?, ?, ?, ?)');
const putMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
let bytes = 0;

const vec = collect(AREAS);
console.log(`vector: ${vec.length} tiles`);
await pool(vec, 4, async ([z, x, y]) => {
  const raw = await get(vectorUrl.replace('{z}', z).replace('{x}', x).replace('{y}', y));
  if (!raw) return;
  const data = gzipSync(filterTile(gunzipIfNeeded(raw)), { level: 9 });
  bytes += data.length;
  putTile.run('omt', z, x, y, data);
});

const dem = collect(DEM_AREAS);
console.log(`terrain: ${dem.length} tiles`);
await pool(dem, 4, async ([z, x, y]) => {
  const png = await get(DEM.replace('{z}', z).replace('{x}', x).replace('{y}', y));
  if (!png) return;
  bytes += png.length;
  putTile.run('dem', z, x, y, png);
});

console.log('glyphs');
const putGlyph = db.prepare('INSERT OR REPLACE INTO glyphs (fontstack, range, data) VALUES (?, ?, ?)');
for (const range of GLYPH_RANGES) {
  const g = await get(GLYPHS.replace('{range}', range));
  if (g) putGlyph.run(FONT, range, gzipSync(gunzipIfNeeded(g), { level: 9 }));
}

putMeta.run('format', 'hikesafe-offline-map-1');
putMeta.run('vector_source', vectorUrl);
putMeta.run('focus_bbox', JSON.stringify(FOCUS));
putMeta.run('areas', JSON.stringify(AREAS));
putMeta.run('dem_areas', JSON.stringify(DEM_AREAS));
putMeta.run('glyph_ranges', JSON.stringify(GLYPH_RANGES));
putMeta.run('built_at', new Date().toISOString());
putMeta.run('attribution', '© OpenStreetMap contributors, © OpenMapTiles, OpenFreeMap; terrain: Mapzen/AWS Open Data');
db.exec('VACUUM');
db.close();
renameSync(TMP, OUT);
console.log(`done: ${OUT} (${(statSync(OUT).size / 1e6).toFixed(1)} MB, tile data ${(bytes / 1e6).toFixed(1)} MB)`);
