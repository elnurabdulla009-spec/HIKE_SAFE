// iOS/Android version of the map: the shared map page in a WebView (included in Expo Go).
//
// Stability: the page has MapLibre inside (no website needed) and gets its map data from the app
// (tileHost.ts: the offline map shipped with the app → cache → internet). If the WebView's page dies
// (Android can kill it under memory pressure, the GPU context can be lost) or does not start, the map
// is quietly re-created, up to a few times, instead of staying blank.
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { Linking, Platform, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { MAPLIBRE_CSS, MAPLIBRE_JS } from './maplibreInline';
import { MAP_BASE_URL, mapHtml, parseMapEvent, type MapFrameProps } from './mapPage.ts';
import { serveMapResource, warmUpOfflineMap } from './tileHost.ts';

const HTML = mapHtml({ site: null, inline: { js: MAPLIBRE_JS ?? '', css: MAPLIBRE_CSS ?? '' } });
/** The page says "ready" within this time, or it is re-created. */
const READY_TIMEOUT_MS = 12_000;
const MAX_RESTARTS = 3;

warmUpOfflineMap();

export function MapFrame({ state, onEvent, height }: MapFrameProps) {
  const { t } = useI18n();
  // WebView's default type parameter (undefined) turns its props into `never` with TS 6: pass `object`.
  const view = useRef<WebView<object>>(null);
  const ready = useRef(false);
  const latest = useRef(state);
  latest.current = state;
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  // A new key = a brand-new WebView (the way to recover from a dead page).
  const [generation, setGeneration] = useState(0);
  const restarts = useRef(0);
  const genRef = useRef(0);
  genRef.current = generation;
  const [gaveUp, setGaveUp] = useState(false);

  const restart = (why: string) => {
    console.warn('[map] restarting the map view:', why);
    ready.current = false;
    if (restarts.current >= MAX_RESTARTS) { setGaveUp(true); return; }
    restarts.current += 1;
    setGeneration((g) => g + 1);
  };

  // JSON is a valid JS expression, so the state can be passed straight into the page.
  const push = () => view.current?.injectJavaScript(`window.__hsReceive && window.__hsReceive(${JSON.stringify(latest.current)}); true;`);

  useEffect(() => {
    if (ready.current) push();
  }, [state]);

  // Watchdog: a page that never says "ready" (blank WebView) is re-created.
  useEffect(() => {
    const timer = setTimeout(() => { if (!ready.current) restart('no ready message'); }, READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [generation]);

  if (gaveUp) {
    return (
      <View style={{ height, alignItems: 'center', justifyContent: 'center', padding: 20, backgroundColor: '#eef0e8' }}>
        <Text style={{ color: '#1f3d2b', textAlign: 'center', fontSize: 15 }}>
          {t.map.failed}
        </Text>
      </View>
    );
  }

  return (
    <WebView<object>
      key={generation}
      ref={view}
      style={{ height, backgroundColor: '#eef0e8' }}
      originWhitelist={['*']}
      // A fixed https base address (nothing is loaded from it): gives the page a normal secure origin.
      source={{ html: HTML, baseUrl: MAP_BASE_URL }}
      scrollEnabled={false}
      bounces={false}
      overScrollMode="never"
      nestedScrollEnabled
      setBuiltInZoomControls={false}
      setDisplayZoomControls={false}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      javaScriptEnabled
      domStorageEnabled
      cacheEnabled
      // Android: the map only needs the GPU, not a separate software layer.
      androidLayerType={Platform.OS === 'android' ? 'hardware' : undefined}
      // Links in the map attribution open in the phone's browser instead of replacing the map.
      onShouldStartLoadWithRequest={(req) => {
        if (/^https?:/.test(req.url) && req.url !== MAP_BASE_URL) {
          Linking.openURL(req.url).catch(() => {});
          return false;
        }
        return true;
      }}
      onRenderProcessGone={() => restart('render process gone')}
      onContentProcessDidTerminate={() => restart('content process terminated')}
      onError={() => restart('load error')}
      onMessage={(e) => {
        const m = parseMapEvent(e.nativeEvent.data);
        if (!m) return;
        if (m.type === 'res') {
          // The page asks for a tile / font file: answer from the phone (never throws, null = none).
          serveMapResource(m.resource).then((b64) => {
            view.current?.injectJavaScript(`window.__hsRes(${m.id}, ${b64 ? `"${b64}"` : 'null'}); true;`);
          });
          return;
        }
        if (m.type === 'crash') { restart(m.reason); return; }
        if (m.type === 'ready') {
          ready.current = true;
          push();
          // Running fine for a minute: a later crash may restart it again.
          const gen = generation;
          setTimeout(() => { if (gen === genRef.current && ready.current) restarts.current = 0; }, 60_000);
        }
        onEventRef.current(m);
      }}
    />
  );
}
