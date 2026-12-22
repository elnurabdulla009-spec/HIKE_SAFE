// The map used by screens. Picks the platform version of MapFrame automatically:
// the import below has NO extension on purpose, so Metro resolves MapFrame.web.tsx on the web
// and MapFrame.tsx on iOS/Android.
//
// Touch: while a finger is on the map the screen does not scroll (useScrollLock), so dragging moves the
// map, not the page. The ⤢ button opens the same map full screen (no page around it at all).
import { useMemo, useState } from 'react';
import { Modal, Platform, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { LatLng } from '../../domain/types.ts';
import { useI18n } from '../../i18n/index.ts';
import { colors, useScrollLock } from '../ui.tsx';
import { MapFrame } from './MapFrame';
import { MAP_CREDITS, type MapEvent, type MapState, type MapTrail } from './mapPage.ts';

export interface RouteMapProps {
  height?: number;
  /** Trails shown faintly; tapping one calls onTrailPress. */
  trails?: MapTrail[];
  /** The highlighted route. */
  route: LatLng[];
  /** Taps on the map call onMapPress (to draw a route). */
  drawing?: boolean;
  /** Taps on the map call onMapPress without drawing (e.g. place the simulated phone). */
  placing?: boolean;
  /** Language of place names on the map. */
  language?: 'en' | 'ru' | 'kk';
  track?: LatLng[];
  position?: MapState['position'];
  onMapPress?: (p: LatLng) => void;
  onTrailPress?: (id: string) => void;
  /** Title of the full-screen map (e.g. the hike's destination). */
  title?: string;
}

// Stable empty defaults, so an unchanged map does not get redrawn on every render.
const NO_TRAILS: MapTrail[] = [];
const NO_POINTS: LatLng[] = [];

const routeKey = (r: LatLng[]) =>
  r.length === 0 ? 'none' : `${r.length}:${r[0].lat},${r[0].lng}:${r[r.length - 1].lat},${r[r.length - 1].lng}`;

export function RouteMap({
  height = 260, trails = NO_TRAILS, route, drawing = false, placing = false, track = NO_POINTS, position = null, onMapPress, onTrailPress,
  language = 'en', title,
}: RouteMapProps) {
  const { t } = useI18n();
  const lock = useScrollLock();
  const [expanded, setExpanded] = useState(false);
  // Re-fit the view when the route changes, but not on every live update or every tap while drawing.
  const fitKey = drawing ? 'drawing' : route.length > 0 ? `route:${routeKey(route)}` : track.length > 0 || position ? 'track' : 'overview';

  const state = useMemo<MapState>(
    () => ({ trails, route, drawing, placing, track, position, fitKey, language, expandable: true }),
    [trails, route, drawing, placing, track, position, fitKey, language],
  );
  const fullState = useMemo<MapState>(() => ({ ...state, expandable: false }), [state]);

  function onEvent(e: MapEvent) {
    if (e.type === 'tap') onMapPress?.({ lat: e.lat, lng: e.lng });
    if (e.type === 'trail') onTrailPress?.(e.id);
    if (e.type === 'expand') setExpanded(true);
  }

  return (
    <>
      <View
        accessibilityLabel={t.map.label}
        onTouchStart={() => lock(true)}
        onTouchMove={() => lock(true)}
        onTouchEnd={() => lock(false)}
        onTouchCancel={() => lock(false)}
        style={{ height, borderRadius: 14, overflow: 'hidden', borderWidth: 2, borderColor: colors.border, backgroundColor: '#eef0e8' }}
      >
        {/* The small map is not drawn while the full-screen one is open (one map at a time is lighter). */}
        {!expanded && <MapFrame state={state} onEvent={onEvent} height={height - 4} />}
      </View>
      {expanded && (
        <FullScreenMap title={title} state={fullState} onEvent={onEvent} onClose={() => setExpanded(false)} hint={
          drawing ? t.map.drawHint : placing ? t.map.placeHint : trails.length > 0 ? t.map.pickHint : null
        } />
      )}
    </>
  );
}

function FullScreenMap({ title, state, onEvent, onClose, hint }: {
  title?: string;
  state: MapState;
  onEvent: (e: MapEvent) => void;
  onClose: () => void;
  hint: string | null;
}) {
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const [mapHeight, setMapHeight] = useState(0);
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} statusBarTranslucent={Platform.OS === 'android'}>
      {/* On a laptop the app is a phone-sized column (see app/_layout.tsx): the full-screen map stays in it. */}
      <View style={{ flex: 1, backgroundColor: '#20231f', alignItems: 'center' }}>
      <View style={{ flex: 1, width: '100%', maxWidth: 430, backgroundColor: colors.forest, paddingTop: insets.top }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, gap: 12 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.map.close}
            onPress={onClose}
            hitSlop={10}
            style={({ pressed }) => ({
              flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 20,
              backgroundColor: 'rgba(245,240,230,0.14)', opacity: pressed ? 0.7 : 1,
            })}
          >
            <Text style={{ color: colors.cream, fontSize: 18, fontWeight: '800', lineHeight: 20 }}>‹</Text>
            <Text style={{ color: colors.cream, fontSize: 15, fontWeight: '700' }}>{t.map.close}</Text>
          </Pressable>
          <Text numberOfLines={1} style={{ flex: 1, color: colors.cream, fontSize: 17, fontWeight: '700' }}>{title ?? ''}</Text>
        </View>
        <View style={{ flex: 1 }} onLayout={(e) => setMapHeight(Math.round(e.nativeEvent.layout.height))}>
          {mapHeight > 0 && <MapFrame state={state} onEvent={onEvent} height={mapHeight} />}
        </View>
        {hint && (
          <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 10 + insets.bottom }}>
            <Text style={{ color: colors.cream, fontSize: 14, textAlign: 'center' }}>{hint}</Text>
          </View>
        )}
        {!hint && <View style={{ height: insets.bottom }} />}
      </View>
      </View>
    </Modal>
  );
}

/** Small credits line for the bottom of a screen with a map (required by the map licences). */
export function Credits() {
  return <Text style={{ fontSize: 11, lineHeight: 15, color: colors.muted, opacity: 0.8 }}>{MAP_CREDITS}</Text>;
}
