// Web version of the map: the shared map page in an <iframe>, talking through postMessage.
import { useEffect, useRef, useState } from 'react';
import { mapHtml, parseMapEvent, type MapFrameProps } from './mapPage.ts';

// The page is loaded from a blob: URL, not `srcdoc`. In a srcdoc frame the address is "about:srcdoc",
// which MapLibre passes to its web worker as the referrer, and vector tiles then silently fail to load.
// For blob: pages MapLibre uses the parent page's address instead. Same origin as the app either way.
let pageUrl: string | null = null;
// Our own site (with the base path, e.g. /HIKE_SAFE) serves MapLibre; the CDN is only a fallback.
const siteBase = () => `${window.location.origin}${process.env.EXPO_BASE_URL ?? ''}/`;
const mapPageUrl = () => (pageUrl ??= URL.createObjectURL(new Blob([mapHtml({ site: siteBase(), inline: null })], { type: 'text/html' })));

export function MapFrame({ state, onEvent, height }: MapFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const ready = useRef(false);
  const latest = useRef(state);
  latest.current = state;
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  // A new key = a new iframe: recovers from a lost GPU context (rare, but a blank map in a demo is bad).
  const [generation, setGeneration] = useState(0);
  const restarts = useRef(0);

  // blob: frames share our origin, so the hike's location never goes to another site.
  const push = () =>
    frame.current?.contentWindow?.postMessage(JSON.stringify({ type: 'state', state: latest.current }), window.location.origin);

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = parseMapEvent(e.data);
      if (!m) return;
      if (m.type === 'crash') {
        ready.current = false;
        if (restarts.current++ < 3) setGeneration((g) => g + 1);
        return;
      }
      if (m.type === 'ready') {
        ready.current = true;
        push();
      }
      onEventRef.current(m);
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (ready.current) push();
  }, [state]);

  return (
    <iframe
      key={generation}
      ref={frame}
      src={mapPageUrl()}
      title="Route map"
      style={{ border: 0, width: '100%', height, display: 'block' }}
    />
  );
}
