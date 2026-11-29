// iOS/Android version of the map: the shared map page in a WebView (included in Expo Go).
import { useEffect, useRef } from 'react';
import { Linking } from 'react-native';
import { WebView } from 'react-native-webview';
import { MAP_BASE_URL, mapHtml, parseMapEvent, type MapFrameProps } from './mapPage.ts';

const HTML = mapHtml(MAP_BASE_URL); // MapLibre from the public web demo, CDN as fallback

export function MapFrame({ state, onEvent, height }: MapFrameProps) {
  // WebView's default type parameter (undefined) turns its props into `never` with TS 6: pass `object`.
  const view = useRef<WebView<object>>(null);
  const ready = useRef(false);
  const latest = useRef(state);
  latest.current = state;

  // JSON is a valid JS expression, so the state can be passed straight into the page.
  const push = () => view.current?.injectJavaScript(`window.__hsReceive(${JSON.stringify(latest.current)}); true;`);

  useEffect(() => {
    if (ready.current) push();
  }, [state]);

  return (
    <WebView<object>
      ref={view}
      style={{ height, backgroundColor: '#e8e2d2' }}
      originWhitelist={['*']}
      // A real https base address: with "about:blank" the map's web worker cannot load vector tiles.
      source={{ html: HTML, baseUrl: MAP_BASE_URL }}
      scrollEnabled={false}
      // Links in the map attribution open in the phone's browser instead of replacing the map.
      onShouldStartLoadWithRequest={(req) => {
        if (/^https?:/.test(req.url) && req.url !== MAP_BASE_URL) {
          Linking.openURL(req.url).catch(() => {});
          return false;
        }
        return true;
      }}
      onMessage={(e) => {
        const m = parseMapEvent(e.nativeEvent.data);
        if (!m) return;
        if (m.type === 'ready') {
          ready.current = true;
          push();
        }
        onEvent(m);
      }}
    />
  );
}
