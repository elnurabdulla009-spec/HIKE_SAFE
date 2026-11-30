// The map used by screens. Picks the platform version of MapFrame automatically:
// the import below has NO extension on purpose, so Metro resolves MapFrame.web.tsx on the web
// and MapFrame.tsx on iOS/Android.
import { useMemo } from 'react';
import { Text, View } from 'react-native';
import type { LatLng } from '../../domain/types.ts';
import { colors } from '../ui.tsx';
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
}

// Stable empty defaults, so an unchanged map does not get redrawn on every render.
const NO_TRAILS: MapTrail[] = [];
const NO_POINTS: LatLng[] = [];

const routeKey = (r: LatLng[]) =>
  r.length === 0 ? 'none' : `${r.length}:${r[0].lat},${r[0].lng}:${r[r.length - 1].lat},${r[r.length - 1].lng}`;

export function RouteMap({
  height = 260, trails = NO_TRAILS, route, drawing = false, placing = false, track = NO_POINTS, position = null, onMapPress, onTrailPress, language = 'en',
}: RouteMapProps) {
  // Re-fit the view when the route changes, but not on every live update or every tap while drawing.
  const fitKey = drawing ? 'drawing' : route.length > 0 ? `route:${routeKey(route)}` : track.length > 0 || position ? 'track' : 'overview';

  const state = useMemo<MapState>(
    () => ({ trails, route, drawing, placing, track, position, fitKey, language }),
    [trails, route, drawing, placing, track, position, fitKey, language],
  );

  function onEvent(e: MapEvent) {
    if (e.type === 'tap') onMapPress?.({ lat: e.lat, lng: e.lng });
    if (e.type === 'trail') onTrailPress?.(e.id);
  }

  return (
    <View
      accessibilityLabel="Map of the route"
      style={{ height, borderRadius: 14, overflow: 'hidden', borderWidth: 2, borderColor: colors.border, backgroundColor: '#e8e2d2' }}
    >
      <MapFrame state={state} onEvent={onEvent} height={height - 4} />
    </View>
  );
}

/** Small credits line for the bottom of a screen with a map (required by the map licences). */
export function Credits() {
  return <Text style={{ fontSize: 11, lineHeight: 15, color: colors.muted, opacity: 0.8 }}>{MAP_CREDITS}</Text>;
}
