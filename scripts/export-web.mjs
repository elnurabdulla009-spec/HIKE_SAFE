// Builds the static web version for GitHub Pages: `npm run export:web`.
// Cross-platform (works on Windows too), no extra packages.
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

rmSync('dist', { recursive: true, force: true });
// The public demo uses ONLY the mock backend, so it must not contain any
// Supabase URL or key: ignore .env (EXPO_NO_DOTENV) and unset the variables,
// and --clear Metro's cache so no old inlined values survive.
const env = { ...process.env, EXPO_NO_DOTENV: '1' };
for (const k of Object.keys(env)) if (k.startsWith('EXPO_PUBLIC_')) delete env[k];
execSync('npx expo export --platform web --clear', { stdio: 'inherit', env });

// GitHub Pages has no file for /HIKE_SAFE/live etc. It serves 404.html instead,
// so 404.html = the app itself, and expo-router then shows the right screen.
// "Add to Home Screen" (iPhone Safari, Android Chrome): app name, icon, full screen, header colour.
// The files come from public/ (manifest.webmanifest, icons/); here we only link them from the page.
const base = (JSON.parse(readFileSync('app.json', 'utf8')).expo.experiments?.baseUrl ?? '').replace(/\/$/, '');
const headTags = [
  `<link rel="manifest" href="${base}/manifest.webmanifest">`,
  `<link rel="icon" type="image/png" href="${base}/icons/favicon.png">`,
  `<link rel="apple-touch-icon" href="${base}/icons/apple-touch-icon.png">`,
  '<meta name="theme-color" content="#1f3d2b">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-title" content="HIKE SAFE">',
  '<meta name="apple-mobile-web-app-status-bar-style" content="black">',
].join('');
const page = readFileSync('dist/index.html', 'utf8');
if (!page.includes('</head>')) throw new Error('dist/index.html has no </head>');
writeFileSync('dist/index.html', page.replace('</head>', `${headTags}</head>`));

copyFileSync('dist/index.html', 'dist/404.html');

// GitHub Pages runs Jekyll by default, which DROPS folders starting with "_"
// (our JavaScript lives in dist/_expo). This empty file turns Jekyll off.
writeFileSync('dist/.nojekyll', '');

// The offline map (assets/map/almaty-map.db) as plain files, so the web demo shows Almaty and the
// mountains from OUR site, without depending on the online map servers (the map page falls back to
// them only outside this area). Needs Node >= 22.13 (node:sqlite); with older Node the web map is online-only.
async function exportOfflineMap() {
  const src = 'assets/map/almaty-map.db';
  if (!existsSync(src)) return console.warn('No offline map file: the web map stays online-only.');
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch {
    return console.warn('This Node has no node:sqlite (needs >= 22.13): the web map stays online-only.');
  }
  const db = new DatabaseSync(src, { readOnly: true });
  const meta = Object.fromEntries(db.prepare('SELECT key, value FROM meta').all().map((r) => [r.key, r.value]));
  const write = (path, data) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, data); };
  let n = 0;
  for (const t of db.prepare('SELECT layer, z, x, y, data FROM tiles').iterate()) {
    write(`dist/offline-map/${t.layer}/${t.z}/${t.x}/${t.y}.${t.layer === 'dem' ? 'png' : 'pbf'}`, t.data);
    n++;
  }
  const glyphs = db.prepare('SELECT range, data FROM glyphs').all();
  for (const g of glyphs) write(`dist/offline-map/glyphs/${g.range}.pbf`, g.data);
  writeFileSync('dist/offline-map/index.json', JSON.stringify({
    omt: JSON.parse(meta.areas), dem: JSON.parse(meta.dem_areas), glyphs: glyphs.map((g) => g.range), builtAt: meta.built_at,
  }));
  db.close();
  console.log(`Offline map: ${n} tiles + ${glyphs.length} font files → dist/offline-map/`);
}
await exportOfflineMap();

console.log('\nReady: dist/ (with 404.html and .nojekyll)');
