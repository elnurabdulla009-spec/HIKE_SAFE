// The map is ONE small web page (MapLibre GL + our own map style + smooth hillshade) that runs:
//   - in an <iframe> on the web   (MapFrame.web.tsx)
//   - in a WebView on iOS/Android (MapFrame.tsx; works in Expo Go)
// so the map logic is written once and the web demo tests the phone version too.
//
// OFFLINE FIRST. Almaty and the mountains are INSIDE the app (assets/map/almaty-map.db, see
// scripts/build-offline-map.mjs). The page never fetches map data itself on the phone: every tile and
// font file is asked from the app ("hsmap://" protocol → MapFrame.tsx → tileHost.ts), which answers
// from the shipped map, then from its cache, then from the internet. MapLibre itself is inlined into the
// page on the phone (maplibreInline.ts), so the map works with no network at all.
// On the web the same data comes from our own site (dist/offline-map, made by export-web) or online.
//
// The app sends the whole MapState; the page sends back MapEvents.
import type { LatLng } from '../../domain/types.ts';
import { parseMapResource, type MapResource } from './tileCodec.ts';

export interface MapTrail {
  id: string;
  route: LatLng[];
}

export interface MapState {
  /** Faint background trails the user can tap to pick (plan screen). */
  trails: MapTrail[];
  /** The highlighted route (picked trail or drawn route). */
  route: LatLng[];
  /** Drawing mode: taps on the map add route points; vertices are shown. */
  drawing: boolean;
  /** Taps are reported (e.g. to place the simulated phone), without drawing anything. */
  placing?: boolean;
  /** Recent GPS fixes, oldest first. */
  track: LatLng[];
  /** Latest GPS fix. `fresh: false` = last KNOWN position (rule 01: unknown is not stationary). */
  position: (LatLng & { fresh: boolean; label: string }) | null;
  /** The view is re-fitted only when this changes, so live updates do not jump the map. */
  fitKey: string;
  /** Language of place names on the map. */
  language?: 'en' | 'ru' | 'kk';
  /** Show the "full screen" button (the small map on a screen). */
  expandable?: boolean;
}

export type MapEvent =
  | { type: 'ready' }
  | { type: 'tap'; lat: number; lng: number }
  | { type: 'trail'; id: string }
  | { type: 'expand' }
  /** The page needs a tile / font file (answered by the app on the phone). */
  | { type: 'res'; id: number; resource: MapResource }
  /** The map's graphics broke (e.g. the GPU context was lost): the app reloads the page. */
  | { type: 'crash'; reason: string };

export interface MapFrameProps {
  state: MapState;
  onEvent: (e: MapEvent) => void;
  height: number;
}

/** Messages from the page are untrusted strings: accept only the known shapes. */
export function parseMapEvent(data: unknown): MapEvent | null {
  try {
    const m = typeof data === 'string' ? JSON.parse(data) : data;
    if (!m || m.source !== 'hikesafe-map') return null;
    if (m.type === 'ready') return { type: 'ready' };
    if (m.type === 'expand') return { type: 'expand' };
    if (m.type === 'tap' && Number.isFinite(m.lat) && Number.isFinite(m.lng)) return { type: 'tap', lat: m.lat, lng: m.lng };
    if (m.type === 'trail' && typeof m.id === 'string') return { type: 'trail', id: m.id };
    if (m.type === 'crash') return { type: 'crash', reason: typeof m.reason === 'string' ? m.reason.slice(0, 200) : 'unknown' };
    if (m.type === 'res' && Number.isInteger(m.id)) {
      const resource = parseMapResource(m);
      return resource ? { type: 'res', id: m.id, resource } : null;
    }
  } catch {
    // not ours
  }
  return null;
}

/** MapLibre 4.7.1 (BSD licence). Web: served by our own site (public/vendor), CDN as a fallback. Phone: inlined. */
export const MAPLIBRE_DIR = 'vendor/maplibre-gl-4.7.1';
const MAPLIBRE_CDN = 'https://unpkg.com/maplibre-gl@4.7.1/dist';
const SRI_JS = 'sha384-SYKAG6cglRMN0RVvhNeBY0r3FYKNOJtznwA0v7B5Vp9tr31xAHsZC0DqkQ/pZDmj';
const SRI_CSS = 'sha384-MinO0mNliZ3vwppuPOUnGa+iq619pfMhLVUXfC4LHwSCvF9H+6P/KO4Q7qBOYV5V';
/** Base address of the map page inside the phone WebView (nothing is loaded from it). */
export const MAP_BASE_URL = 'https://elnurabdulla009-spec.github.io/HIKE_SAFE/';
/** Online sources, only for places outside the map that ships with the app. */
const ONLINE = {
  tilejson: 'https://tiles.openfreemap.org/planet',
  /** Used if the TileJSON cannot be read (the version the offline map was built from). */
  vectorFallback: 'https://tiles.openfreemap.org/planet/20261214_190122_pt/{z}/{x}/{y}.pbf',
  dem: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
};

/** Licences require these credits. The map shows them behind an "i" button; screens show this line below. */
export const MAP_CREDITS =
  'Map © OpenStreetMap contributors · OpenFreeMap, © OpenMapTiles · terrain: Mapzen/AWS · trails: OpenStreetMap (ODbL)';

const HEAD = `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
__MAPLIBRE_CSS__
<style>
html,body,#map{margin:0;padding:0;height:100%;background:#eef0e8;font:13px -apple-system,system-ui,Roboto,sans-serif;overflow:hidden;
  -webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;touch-action:none;overscroll-behavior:none}
#msg{position:absolute;inset:0;display:none;align-items:center;justify-content:center;text-align:center;padding:20px;color:#1f3d2b;font-size:15px;line-height:1.4}
.maplibregl-ctrl-group{border-radius:12px!important;overflow:hidden;box-shadow:0 1px 6px rgba(31,61,43,.25)!important}
.maplibregl-ctrl-group button{width:40px;height:40px}
.maplibregl-ctrl-scale{border-color:#5c6157;color:#3f4a40;background:rgba(255,255,255,.75);font-size:10px;border-radius:0 0 3px 3px}
#tools{position:absolute;top:10px;right:10px;z-index:5;display:flex;flex-direction:column;gap:8px}
#tools button{width:40px;height:40px;border-radius:12px;border:0;background:#fff;box-shadow:0 1px 6px rgba(31,61,43,.25);
  display:none;align-items:center;justify-content:center;padding:0;cursor:pointer}
#tools button.on{display:flex}
#tools button.attn{background:#1f3d2b}
#tools button.attn svg{stroke:#f5f0e6}
#tools svg{width:22px;height:22px;fill:none;stroke:#1f3d2b;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#credits-btn{position:absolute;right:8px;bottom:8px;z-index:5;width:24px;height:24px;border-radius:12px;border:0;
  background:rgba(255,255,255,.85);color:#5c6157;font:600 13px Georgia,serif;line-height:24px;padding:0;cursor:pointer}
#credits{position:absolute;right:8px;bottom:38px;z-index:5;display:none;max-width:78%;padding:8px 10px;border-radius:10px;
  background:rgba(255,255,255,.96);color:#1f3d2b;font-size:11px;line-height:1.45;box-shadow:0 1px 6px rgba(0,0,0,.15)}
#credits a{color:#1f6fb3}
#badge{position:absolute;left:10px;bottom:30px;z-index:4;display:none;padding:3px 8px;border-radius:8px;background:rgba(31,61,43,.82);
  color:#f5f0e6;font-size:10px;font-weight:700;letter-spacing:.6px}
.hs-pos{display:flex;flex-direction:column;align-items:center;pointer-events:none}
.hs-pos .tip{background:#1f3d2b;color:#f5f0e6;border-radius:8px;padding:3px 8px;font-weight:600;font-size:12px;white-space:nowrap;margin-bottom:4px;
  box-shadow:0 1px 4px rgba(0,0,0,.25)}
.hs-pos .dot{position:relative;width:16px;height:16px;border-radius:50%;background:#1f6fb3;border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.3)}
.hs-pos .dot:after{content:"";position:absolute;left:-11px;top:-11px;width:32px;height:32px;border-radius:50%;background:rgba(31,111,179,.35);
  animation:hs-pulse 2s ease-out infinite}
@keyframes hs-pulse{0%{transform:scale(.4);opacity:1}100%{transform:scale(1.6);opacity:0}}
.hs-pos.stale .tip{background:#5c6157}
.hs-pos.stale .dot{background:#8a8a80}
.hs-pos.stale .dot:after{display:none}
</style></head>
<body><div id="map"></div>
<div id="tools">
  <button id="expand-btn" aria-label="Full screen map"><svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button>
  <button id="fit-btn" aria-label="Show my route"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.2" fill="#1f3d2b"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg></button>
</div>
<div id="badge">OFFLINE MAP</div>
<button id="credits-btn" aria-label="Map credits">i</button>
<div id="credits">Map data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors
&middot; <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a>
&middot; terrain: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Mapzen / AWS Open Data</a> (SRTM, GMTED, ETOPO1)</div>
<div id="msg">Map could not start on this device.<br>Your route and GPS recording still work.</div>
__MAPLIBRE_JS__
<script>
window.__HS_CONFIG = __CONFIG__;
</script>
`;

// Plain JS inside the page. No backticks or ${} in the script below (it lives in a template string).
const SCRIPT = `<script>
var CFG = window.__HS_CONFIG;
var parentOrigin = window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
function send(m) {
  m.source = 'hikesafe-map';
  var s = JSON.stringify(m);
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(s);
  else if (window.parent !== window) window.parent.postMessage(s, parentOrigin);
}
window.addEventListener('error', function (e) { try { console.warn('[map page]', e.message); } catch (x) {} });

// ── Map data: "hsmap://omt/z/x/y", "hsmap://dem/z/x/y", "hsmap://glyph/<font>/<range>" ───────────
var waitingRes = {}, resSeq = 0;
window.__hsRes = function (id, b64) { var cb = waitingRes[id]; if (!cb) return; delete waitingRes[id]; cb(b64); };
function askApp(r) {
  return new Promise(function (resolve) {
    var id = ++resSeq;
    waitingRes[id] = resolve;
    var m = { type: 'res', id: id, kind: r.kind, z: r.z, x: r.x, y: r.y, fontstack: r.fontstack, range: r.range };
    send(m);
    setTimeout(function () { if (waitingRes[id]) { delete waitingRes[id]; resolve(null); } }, 60000); // first start: the app may still be copying the map file
  }).then(function (b64) { return b64 ? fromBase64(b64) : null; });
}
function fromBase64(s) {
  var bin = atob(s), n = bin.length, out = new Uint8Array(n);
  for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
  return out;
}
// Tiles of the offline map are stored gzip-compressed; online ones arrive already inflated by the browser.
function inflate(bytes) {
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  if (typeof DecompressionStream === 'undefined') return Promise.reject(new Error('gzip not supported'));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
function lon2tile(lng, z) { return Math.floor((lng + 180) / 360 * Math.pow(2, z)); }
function lat2tile(lat, z) { var r = lat * Math.PI / 180; return Math.floor((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * Math.pow(2, z)); }
function inAreas(areas, z, x, y) {
  return (areas || []).some(function (a) {
    var b = a.bbox;
    return z >= a.zooms[0] && z <= a.zooms[1] && x >= lon2tile(b[0], z) && x <= lon2tile(b[2], z) && y >= lat2tile(b[3], z) && y <= lat2tile(b[1], z);
  });
}
// Web only: our own site has the same offline map as files (export-web), else the internet.
var webIndex = null, vectorTemplate = null;
function siteIndex() {
  if (!webIndex) webIndex = fetch(CFG.site + 'offline-map/index.json').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  return webIndex;
}
function onlineVector() {
  if (!vectorTemplate) vectorTemplate = fetch(CFG.online.tilejson).then(function (r) { return r.json(); })
    .then(function (j) { return j.tiles[0]; }).catch(function () { return CFG.online.vectorFallback; });
  return vectorTemplate;
}
function getBytes(url) {
  return fetch(url).then(function (res) {
    if (res.status === 404 || res.status === 204) return null;
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.arrayBuffer().then(function (b) { return new Uint8Array(b); });
  });
}
function fill(t, r) { return t.replace('{z}', r.z).replace('{x}', r.x).replace('{y}', r.y); }
function webLoad(r) {
  return siteIndex().then(function (idx) {
    var local = !!idx && (r.kind === 'glyph' ? idx.glyphs.indexOf(r.range) >= 0 : inAreas(r.kind === 'dem' ? idx.dem : idx.omt, r.z, r.x, r.y));
    var path = r.kind === 'glyph' ? 'glyphs/' + r.range + '.pbf' : r.kind + '/' + r.z + '/' + r.x + '/' + r.y + (r.kind === 'dem' ? '.png' : '.pbf');
    function online() {
      if (r.kind === 'glyph') return getBytes(CFG.online.glyphs.replace('{fontstack}', encodeURIComponent(r.fontstack)).replace('{range}', r.range));
      if (r.kind === 'dem') return getBytes(fill(CFG.online.dem, r));
      return onlineVector().then(function (t) { return getBytes(fill(t, r)); });
    }
    if (!local) return online();
    return getBytes(CFG.site + 'offline-map/' + path).catch(function () { return null; }).then(function (b) { return b || online(); });
  });
}
function parseUrl(url) {
  var p = url.replace('hsmap://', '').split('/');
  if (p[0] === 'glyph') return { kind: 'glyph', fontstack: decodeURIComponent(p[1]), range: p[2].replace('.pbf', '') };
  return { kind: p[0], z: +p[1], x: +p[2], y: +p[3] };
}
var EMPTY_TILE = new ArrayBuffer(0);
function loadResource(params) {
  var r = parseUrl(params.url);
  var load = CFG.native ? askApp(r) : webLoad(r);
  return load.then(function (bytes) {
    // No data here (outside the offline map and no internet): an empty vector tile, nothing breaks.
    if (!bytes || !bytes.length) {
      if (r.kind === 'omt') return { data: EMPTY_TILE };
      throw new Error('not available offline');
    }
    return inflate(bytes).then(function (buf) { return { data: buf }; });
  });
}

// ── Start ──────────────────────────────────────────────────────────────────
function fail() {
  document.getElementById('msg').style.display = 'flex';
  document.getElementById('map').style.display = 'none';
}
function loadMapLibre(sources, i) {
  if (window.maplibregl || i >= sources.length) { start(); return; }
  var tag = document.createElement('script');
  tag.src = sources[i];
  tag.integrity = '${SRI_JS}';
  tag.crossOrigin = 'anonymous';
  tag.onload = start;
  tag.onerror = function () { loadMapLibre(sources, i + 1); };
  document.head.appendChild(tag);
}
var started = false;
function start() {
  if (started) return;
  started = true;
  var pending = null;
  var apply = function (s) { pending = s; };
  window.__hsReceive = function (s) { apply(s); };
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return;
    try {
      var d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
      if (d && d.type === 'state') apply(d.state);
    } catch (err) {}
  });

  var creditsBtn = document.getElementById('credits-btn'), credits = document.getElementById('credits');
  creditsBtn.onclick = function () { credits.style.display = credits.style.display === 'block' ? 'none' : 'block'; };

  if (!window.maplibregl) { fail(); send({ type: 'ready' }); return; }
  maplibregl.addProtocol('hsmap', loadResource);

  var FOREST = '#1f3d2b', TRAIL = '#3b2f6b', TRACK = '#1f6fb3', START = '#2e6b3f', END = '#b3591c';
  // Our own map style, in the app's palette: paper-like land, sage forests, soft relief, muted water,
  // thin roads, dashed footpaths, and only place and peak names. No shops, buildings, borders or shields.
  var LAND = '#f2eee3', INK = '#3f4a40';
  var FONT = ['Noto Sans Regular'];
  var NAME = { en: ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']],
    ru: ['coalesce', ['get', 'name:ru'], ['get', 'name']], kk: ['coalesce', ['get', 'name:kk'], ['get', 'name:ru'], ['get', 'name']] };
  var language = 'en';
  var METRES = { en: ' m', ru: ' м', kk: ' м' };
  var cls = function (list) { return ['in', ['get', 'class'], ['literal', list]]; };
  var STYLE = {
    version: 8,
    glyphs: 'hsmap://glyph/{fontstack}/{range}',
    sources: {
      omt: { type: 'vector', tiles: ['hsmap://omt/{z}/{x}/{y}'], minzoom: 0, maxzoom: 14 },
      dem: { type: 'raster-dem', tiles: ['hsmap://dem/{z}/{x}/{y}'], encoding: 'terrarium', tileSize: 256, maxzoom: 12 }
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': LAND } },
      { id: 'town', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: cls(['residential', 'suburb', 'neighbourhood', 'commercial', 'industrial']),
        paint: { 'fill-color': '#e9e2d3' } },
      { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': '#dfe6cf', 'fill-opacity': 0.55 } },
      { id: 'meadow', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: cls(['grass', 'farmland']), paint: { 'fill-color': '#e8e9d8', 'fill-opacity': 0.6 } },
      { id: 'forest', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: cls(['wood']), paint: { 'fill-color': '#d9e2cb', 'fill-opacity': 0.9 } },
      { id: 'rock', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: cls(['rock', 'sand']), paint: { 'fill-color': '#e9e3d8' } },
      { id: 'ice', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: cls(['ice']), paint: { 'fill-color': '#fbfcfc' } },
      { id: 'relief', type: 'hillshade', source: 'dem', paint: {
        'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 8, 0.38, 12, 0.28, 15, 0.2],
        'hillshade-shadow-color': '#56604f', 'hillshade-highlight-color': '#fffef7', 'hillshade-accent-color': '#6d6a57',
        'hillshade-illumination-direction': 315 } },
      { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#c6d6db' } },
      { id: 'rivers', type: 'line', source: 'omt', 'source-layer': 'waterway', paint: { 'line-color': '#b2c6cc',
        'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 15, 1.8] } },
      { id: 'roads-minor', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12, filter: cls(['minor', 'service', 'track']),
        layout: { 'line-cap': 'round' }, paint: { 'line-color': '#ddd4c2', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.6, 16, 2.5] } },
      { id: 'paths', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12, filter: cls(['path']),
        paint: { 'line-color': '#9a8a6c', 'line-width': 1.1, 'line-dasharray': [2, 2] } },
      { id: 'roads-casing', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: cls(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']),
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#d3c9b4', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.2, 15, 5] } },
      { id: 'roads', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: cls(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']),
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fffdf8', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 15, 3.2] } },
      { id: 'places', type: 'symbol', source: 'omt', 'source-layer': 'place', filter: cls(['city', 'town', 'village']),
        layout: { 'text-field': NAME.en, 'text-font': FONT, 'text-size': ['match', ['get', 'class'], 'city', 15, 'town', 13, 12], 'text-max-width': 8 },
        paint: { 'text-color': INK, 'text-halo-color': LAND, 'text-halo-width': 1.6 } },
      { id: 'peak-dots', type: 'circle', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 10.5, filter: ['all', ['has', 'name'], ['has', 'ele']],
        paint: { 'circle-radius': 2.5, 'circle-color': '#6b5a45', 'circle-stroke-color': LAND, 'circle-stroke-width': 1 } },
      { id: 'peaks', type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 10.5, filter: ['all', ['has', 'name'], ['has', 'ele']],
        layout: { 'text-field': ['concat', NAME.en, '\\n', ['to-string', ['get', 'ele']], ' m'], 'text-font': FONT, 'text-size': 11,
          'text-anchor': 'top', 'text-offset': [0, 0.35], 'text-max-width': 8 },
        paint: { 'text-color': '#5a4a38', 'text-halo-color': LAND, 'text-halo-width': 1.4 } }
    ]
  };
  function setLanguage(lang) {
    if (!NAME[lang] || lang === language) return;
    language = lang;
    map.setLayoutProperty('places', 'text-field', NAME[lang]);
    map.setLayoutProperty('peaks', 'text-field', ['concat', NAME[lang], '\\n', ['to-string', ['get', 'ele']], METRES[lang]]);
  }

  var map;
  try {
    map = new maplibregl.Map({
      container: 'map', style: STYLE, center: [77.0, 43.12], zoom: 10, minZoom: 2, maxZoom: 17,
      // Phones with 3x screens: drawing at 2x keeps panning smooth and the map still sharp.
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      fadeDuration: 150, renderWorldCopies: false, refreshExpiredTiles: false,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false
    });
  } catch (err) { fail(); send({ type: 'ready' }); return; } // e.g. no WebGL
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 90, unit: 'metric' }), 'bottom-left');
  // The GPU context can be lost (low memory, app in the background for long): tell the app to reload the map.
  map.getCanvas().addEventListener('webglcontextlost', function () { send({ type: 'crash', reason: 'webglcontextlost' }); });
  if (CFG.native) document.getElementById('badge').style.display = 'block';

  var drawing = false, placing = false, lastFit = null, loaded = false, posMarker = null, posEl = null;
  // follow = the app may move the view (fit the route, keep the dot in view). A hand on the map turns it off
  // until the hiker taps the "show my route" button: the map never jumps away from where the user looks.
  var follow = true, fitPoints = [];
  var expandBtn = document.getElementById('expand-btn'), fitBtn = document.getElementById('fit-btn');
  expandBtn.onclick = function () { send({ type: 'expand' }); };
  fitBtn.onclick = function () { follow = true; fitBtn.classList.remove('attn'); fit(fitPoints, true); };
  function userMoved(e) {
    if (!e || !e.originalEvent) return; // moves made by the app itself
    follow = false;
    if (fitPoints.length) fitBtn.classList.add('attn');
  }
  map.on('dragstart', userMoved);
  map.on('zoomstart', userMoved);
  // Room for the position label on top, the zoom buttons on the left and the tools on the right.
  var PAD = { top: 56, left: 60, right: 60, bottom: 34 };

  var EMPTY = { type: 'FeatureCollection', features: [] };
  function line(coords, props) { return { type: 'Feature', properties: props || {}, geometry: { type: 'LineString', coordinates: coords } }; }
  function point(c, props) { return { type: 'Feature', properties: props || {}, geometry: { type: 'Point', coordinates: c } }; }
  function lnglat(p) { return [p.lng, p.lat]; }

  map.on('load', function () {
    ['trails', 'route', 'vertices', 'ends', 'track'].forEach(function (id) { map.addSource(id, { type: 'geojson', data: EMPTY }); });
    map.addLayer({ id: 'trails-casing', type: 'line', source: 'trails', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 6, 'line-opacity': 0.8 } });
    map.addLayer({ id: 'trails-line', type: 'line', source: 'trails', layout: { 'line-join': 'round' },
      paint: { 'line-color': TRAIL, 'line-width': 3, 'line-dasharray': [2, 1.6] } });
    map.addLayer({ id: 'trails-hit', type: 'line', source: 'trails', paint: { 'line-color': '#000', 'line-width': 28, 'line-opacity': 0 } });
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 9, 'line-opacity': 0.9 } });
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': FOREST, 'line-width': 5 } });
    map.addLayer({ id: 'track-casing', type: 'line', source: 'track', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 6, 'line-opacity': 0.85 } });
    map.addLayer({ id: 'track-line', type: 'line', source: 'track', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': TRACK, 'line-width': 3.5 } });
    map.addLayer({ id: 'vertices', type: 'circle', source: 'vertices',
      paint: { 'circle-radius': 6, 'circle-color': FOREST, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'ends', type: 'circle', source: 'ends',
      paint: { 'circle-radius': ['match', ['get', 'kind'], 'start', 8, 7], 'circle-color': ['match', ['get', 'kind'], 'start', START, END],
        'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });

    map.on('click', 'trails-hit', function (e) {
      if (drawing || placing || !e.features || !e.features.length) return;
      send({ type: 'trail', id: String(e.features[0].properties.id) });
    });
    map.on('mouseenter', 'trails-hit', function () { if (!drawing) map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'trails-hit', function () { map.getCanvas().style.cursor = drawing ? 'crosshair' : ''; });

    loaded = true;
    if (pending) apply(pending);
  });
  map.on('click', function (e) { if (drawing || placing) send({ type: 'tap', lat: e.lngLat.lat, lng: e.lngLat.lng }); });
  map.on('idle', function () { document.body.setAttribute('data-idle', '1'); });
  map.on('dataloading', function () { document.body.removeAttribute('data-idle'); });
  // A missing tile (no internet outside the offline area) is normal: never turn it into a broken map.
  map.on('error', function (e) { try { console.warn('[map]', e && e.error && e.error.message); } catch (x) {} });

  function fit(points, animate) {
    if (!points.length) return;
    var b = new maplibregl.LngLatBounds(points[0], points[0]);
    points.forEach(function (p) { b.extend(p); });
    var c = map.getContainer();
    // A very small map (or one not laid out yet) cannot take the full padding.
    var pad = c.clientWidth > 220 && c.clientHeight > 160 ? PAD : 16;
    map.fitBounds(b, { padding: pad, maxZoom: 15, duration: animate ? 600 : 0 });
  }
  function onScreen(c) {
    var p = map.project(c), w = map.getContainer().clientWidth, h = map.getContainer().clientHeight;
    return p.x > PAD.left && p.x < w - PAD.right && p.y > PAD.top && p.y < h - PAD.bottom;
  }

  apply = function (s) {
    pending = s;
    if (!s || !loaded) return;
    drawing = !!s.drawing;
    placing = !!s.placing;
    if (s.language) setLanguage(s.language);
    map.getCanvas().style.cursor = drawing || placing ? 'crosshair' : '';
    expandBtn.classList.toggle('on', !!s.expandable);

    var trails = (s.trails || []).map(function (t) { return line(t.route.map(lnglat), { id: t.id }); });
    map.getSource('trails').setData({ type: 'FeatureCollection', features: trails });

    var route = (s.route || []).map(lnglat);
    map.getSource('route').setData(route.length >= 2 ? line(route) : EMPTY);
    map.getSource('vertices').setData({ type: 'FeatureCollection', features: drawing ? route.map(function (c) { return point(c); }) : [] });
    var ends = [];
    if (route.length >= 1) ends.push(point(route[0], { kind: 'start' }));
    if (route.length >= 2) ends.push(point(route[route.length - 1], { kind: 'end' }));
    map.getSource('ends').setData({ type: 'FeatureCollection', features: ends });

    var track = (s.track || []).map(lnglat);
    map.getSource('track').setData(track.length >= 2 ? line(track) : EMPTY);
    // Hooks for the e2e test (a WebGL map has no DOM elements to look at).
    document.body.setAttribute('data-route', String(route.length));
    document.body.setAttribute('data-trails', String(trails.length));

    // Rule 01: a stale fix is shown grey and labelled "Last known", never as the current position.
    if (s.position) {
      if (!posMarker) {
        posEl = document.createElement('div');
        posEl.className = 'hs-pos';
        posEl.innerHTML = '<div class="tip"></div><div class="dot"></div>';
        posMarker = new maplibregl.Marker({ element: posEl, anchor: 'bottom', offset: [0, 11] }).setLngLat(lnglat(s.position)).addTo(map);
      }
      posMarker.setLngLat(lnglat(s.position));
      posEl.className = 'hs-pos' + (s.position.fresh ? '' : ' stale');
      posEl.firstChild.textContent = String(s.position.label || '');
    } else if (posMarker) { posMarker.remove(); posMarker = null; }

    // What "show my route" fits: the route (or track) and the position; on the plan screen, all trails.
    var pts = route.length ? route.slice() : track.slice();
    if (s.position) pts.push(lnglat(s.position));
    if (!pts.length) trails.forEach(function (f) { pts = pts.concat(f.geometry.coordinates); });
    fitPoints = pts;
    fitBtn.classList.toggle('on', pts.length > 0 && !drawing);

    if (s.fitKey !== lastFit) {
      var first = lastFit === null;
      lastFit = s.fitKey;
      // A new route (picked trail, new hike) always shows itself; drawing keeps the user's view.
      if (s.fitKey !== 'drawing') { follow = true; fitBtn.classList.remove('attn'); fit(pts, !first); }
    } else if (follow && s.position && !onScreen(lnglat(s.position))) {
      // The hiker walked out of view (or off the route): widen the view so the dot and its label stay visible.
      fit(route.concat([lnglat(s.position)]), true);
    }
  };

  send({ type: 'ready' });
}
__START__
</script></body></html>`;

/**
 * The map page.
 * - Phone: `inline` = MapLibre's code (inlined: no network needed), data comes from the app.
 * - Web: `site` = where our site lives (e.g. "https://…/HIKE_SAFE/"): MapLibre and the offline map files are
 *   loaded from there first, then from the CDN / the internet.
 */
export function mapHtml(opts: { site: string | null; inline: { js: string; css: string } | null }): string {
  const site = opts.site ? opts.site.replace(/\/?$/, '/') : null;
  const config = { native: opts.inline !== null, site, online: ONLINE };
  const css = opts.inline
    ? `<style>${opts.inline.css}</style>`
    : `<link rel="stylesheet" href="${site}${MAPLIBRE_DIR}/maplibre-gl.css" integrity="${SRI_CSS}" crossorigin="anonymous"
  onerror="this.onerror=null;this.href='${MAPLIBRE_CDN}/maplibre-gl.css'">`;
  const js = opts.inline ? `<script>${opts.inline.js}</script>` : '';
  const startCall = opts.inline
    ? 'start();'
    : `loadMapLibre([${JSON.stringify(`${site}${MAPLIBRE_DIR}/maplibre-gl.js`)}, '${MAPLIBRE_CDN}/maplibre-gl.js'], 0);`;
  // split/join, not replace(): "$" in MapLibre's code must not be read as a replacement pattern.
  // MapLibre's code goes in last, so no placeholder is ever searched for inside it.
  return (HEAD + SCRIPT)
    .split('__CONFIG__').join(JSON.stringify(config))
    .split('__START__').join(startCall)
    .split('__MAPLIBRE_CSS__').join(css)
    .split('__MAPLIBRE_JS__').join(js);
}
