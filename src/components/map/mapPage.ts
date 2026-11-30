// The map is ONE small web page (MapLibre GL + OpenFreeMap vector map + smooth hillshade) that runs:
//   - in an <iframe> on the web   (MapFrame.web.tsx)
//   - in a WebView on iOS/Android (MapFrame.tsx; works in Expo Go)
// so the map logic is written once and the web demo tests the phone version too.
//
// The app sends the whole MapState; the page sends back MapEvents (ready / tap / trail).
// Tiles need internet. Without it the page says so; GPS recording does not depend on the map.
import type { LatLng } from '../../domain/types.ts';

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
}

export type MapEvent =
  | { type: 'ready' }
  | { type: 'tap'; lat: number; lng: number }
  | { type: 'trail'; id: string };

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
    if (m.type === 'tap' && Number.isFinite(m.lat) && Number.isFinite(m.lng)) return { type: 'tap', lat: m.lat, lng: m.lng };
    if (m.type === 'trail' && typeof m.id === 'string') return { type: 'trail', id: m.id };
  } catch {
    // not ours
  }
  return null;
}

/** MapLibre 4.7.1 is served by our own site (public/vendor), with the public CDN only as a fallback. */
export const MAPLIBRE_DIR = 'vendor/maplibre-gl-4.7.1';
const MAPLIBRE_CDN = 'https://unpkg.com/maplibre-gl@4.7.1/dist';
const SRI_JS = 'sha384-SYKAG6cglRMN0RVvhNeBY0r3FYKNOJtznwA0v7B5Vp9tr31xAHsZC0DqkQ/pZDmj';
const SRI_CSS = 'sha384-MinO0mNliZ3vwppuPOUnGa+iq619pfMhLVUXfC4LHwSCvF9H+6P/KO4Q7qBOYV5V';
/** Base address of the map page inside the phone WebView: the public web demo (sent as the Referer for map requests). */
export const MAP_BASE_URL = 'https://elnurabdulla009-spec.github.io/HIKE_SAFE/';
/** Free vector map, no API key: https://openfreemap.org */
const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
/** Open elevation tiles (Terrarium encoding) on AWS Open Data, for the hillshade. */
const DEM_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

/** Licences require these credits. The map shows them behind an "i" button; screens show this line below. */
export const MAP_CREDITS =
  'Map © OpenStreetMap contributors · OpenFreeMap, © OpenMapTiles · terrain: Mapzen/AWS · trails: OpenStreetMap (ODbL)';

// Plain JS inside the page. No backticks or ${} in the script below (it lives in a template string).
const TEMPLATE = `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<link rel="stylesheet" href="__LOCAL__/maplibre-gl.css" integrity="${SRI_CSS}" crossorigin="anonymous"
  onerror="this.onerror=null;this.href='${MAPLIBRE_CDN}/maplibre-gl.css'">
<style>
html,body,#map{margin:0;padding:0;height:100%;background:#eef0e8;font:13px -apple-system,system-ui,sans-serif}
#msg{position:absolute;inset:0;display:none;align-items:center;justify-content:center;text-align:center;padding:20px;color:#1f3d2b;font-size:15px;line-height:1.4}
.maplibregl-ctrl-group{border-radius:12px!important;overflow:hidden;box-shadow:0 1px 6px rgba(31,61,43,.25)!important}
.maplibregl-ctrl-group button{width:32px;height:32px}
#credits-btn{position:absolute;right:8px;bottom:8px;z-index:5;width:22px;height:22px;border-radius:11px;border:0;
  background:rgba(255,255,255,.8);color:#5c6157;font:600 13px Georgia,serif;line-height:22px;padding:0;cursor:pointer}
#credits{position:absolute;right:8px;bottom:36px;z-index:5;display:none;max-width:78%;padding:8px 10px;border-radius:10px;
  background:rgba(255,255,255,.96);color:#1f3d2b;font-size:11px;line-height:1.45;box-shadow:0 1px 6px rgba(0,0,0,.15)}
#credits a{color:#1f6fb3}
.hs-pos{display:flex;flex-direction:column;align-items:center;pointer-events:none}
.hs-pos .tip{background:#1f3d2b;color:#f5f0e6;border-radius:8px;padding:3px 8px;font-weight:600;font-size:12px;white-space:nowrap;margin-bottom:4px}
.hs-pos .dot{width:16px;height:16px;border-radius:50%;background:#1f6fb3;border:3px solid #fff;box-shadow:0 0 0 6px rgba(31,111,179,.25)}
.hs-pos.stale .tip{background:#5c6157}
.hs-pos.stale .dot{background:#8a8a80;box-shadow:none}
</style></head>
<body><div id="map"></div>
<button id="credits-btn" aria-label="Map credits">i</button>
<div id="credits">Map data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors
&middot; <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a>
&middot; terrain: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Mapzen / AWS Open Data</a> (SRTM, GMTED, ETOPO1)</div>
<div id="msg">Map unavailable (no internet).<br>Your route and GPS recording still work.</div>
<script>
// Load MapLibre from our own site first, then from the CDN; start the map either way (it shows a message if both fail).
function loadMapLibre(sources, i) {
  if (i >= sources.length) { start(); return; }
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
  var parentOrigin = window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
  function send(m) {
    m.source = 'hikesafe-map';
    var s = JSON.stringify(m);
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(s);
    else if (window.parent !== window) window.parent.postMessage(s, parentOrigin);
  }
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
  function fail() {
    document.getElementById('msg').style.display = 'flex';
    document.getElementById('map').style.display = 'none';
  }

  var creditsBtn = document.getElementById('credits-btn'), credits = document.getElementById('credits');
  creditsBtn.onclick = function () { credits.style.display = credits.style.display === 'block' ? 'none' : 'block'; };

  if (!window.maplibregl) { fail(); send({ type: 'ready' }); return; }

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
    glyphs: '__GLYPHS__',
    sources: {
      omt: { type: 'vector', url: '__TILEJSON__' },
      dem: { type: 'raster-dem', tiles: ['__DEM_TILES__'], encoding: 'terrarium', tileSize: 256, maxzoom: 14 }
    },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': LAND } },
      { id: 'town', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: cls(['residential', 'suburb', 'neighbourhood', 'commercial', 'industrial']),
        paint: { 'fill-color': '#e9e2d3' } },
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
      container: 'map', style: STYLE, center: [77.0, 43.12], zoom: 10, maxZoom: 17,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false
    });
  } catch (err) { fail(); send({ type: 'ready' }); return; } // e.g. no WebGL
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');

  var drawing = false, placing = false, lastFit = null, loaded = false, posMarker = null, posEl = null;
  // Room for the position label on top and the zoom buttons on the left.
  var PAD = { top: 52, left: 56, right: 28, bottom: 28 };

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
    map.addLayer({ id: 'trails-hit', type: 'line', source: 'trails', paint: { 'line-color': '#000', 'line-width': 24, 'line-opacity': 0 } });
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 9, 'line-opacity': 0.9 } });
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': FOREST, 'line-width': 5 } });
    map.addLayer({ id: 'track-line', type: 'line', source: 'track', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': TRACK, 'line-width': 3, 'line-dasharray': [0.5, 2] } });
    map.addLayer({ id: 'vertices', type: 'circle', source: 'vertices',
      paint: { 'circle-radius': 5, 'circle-color': FOREST, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'ends', type: 'circle', source: 'ends',
      paint: { 'circle-radius': ['match', ['get', 'kind'], 'start', 8, 7], 'circle-color': ['match', ['get', 'kind'], 'start', START, END],
        'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });

    map.on('click', 'trails-hit', function (e) {
      if (drawing || !e.features || !e.features.length) return;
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
  map.on('error', function (e) { if (!loaded && e && e.error && /style|Failed to fetch/i.test(String(e.error.message))) fail(); });

  function fit(points, animate) {
    if (!points.length) return;
    var b = new maplibregl.LngLatBounds(points[0], points[0]);
    points.forEach(function (p) { b.extend(p); });
    map.fitBounds(b, { padding: PAD, maxZoom: 15, duration: animate ? 600 : 0 });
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

    if (s.fitKey !== lastFit) {
      var first = lastFit === null;
      lastFit = s.fitKey;
      var pts = route.length ? route.slice() : track.slice();
      if (s.position) pts.push(lnglat(s.position));
      if (!pts.length) trails.forEach(function (f) { pts = pts.concat(f.geometry.coordinates); });
      fit(pts, !first);
    } else if (s.position && !onScreen(lnglat(s.position))) {
      // The hiker walked out of view (or off the route): widen the view so the dot and its label stay visible.
      fit(route.concat([lnglat(s.position)]), true);
    }
  };

  send({ type: 'ready' });
}
loadMapLibre(['__LOCAL__/maplibre-gl.js', '${MAPLIBRE_CDN}/maplibre-gl.js'], 0);
</script></body></html>`
  .replace('__TILEJSON__', TILEJSON_URL)
  .replace('__GLYPHS__', GLYPHS_URL)
  .replace('__DEM_TILES__', DEM_TILES);

/**
 * The map page. `siteBase` is where our site lives (e.g. "https://…/HIKE_SAFE/"): MapLibre is loaded from there
 * first, and from the CDN only if that fails.
 */
export function mapHtml(siteBase: string): string {
  const local = `${siteBase.replace(/\/?$/, '/')}${MAPLIBRE_DIR}`;
  return TEMPLATE.split('__LOCAL__').join(local);
}
