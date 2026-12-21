// Elevation profile of a route: a soft filled curve from the start to the goal, with the top marked.
import { Platform, Text, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';
import type { Profile } from '../domain/elevation.ts';
import { useI18n } from '../i18n/index.ts';
import { colors } from './ui.tsx';

const W = 320;
const H = 120;
const PAD = { l: 4, r: 4, t: 18, b: 18 };
const FONT = Platform.OS === 'web' ? 'system-ui, -apple-system, Roboto, "Segoe UI", sans-serif' : undefined;

/** `marker`: where the hiker is on the route (live screen); grey when GPS is not fresh (rule 01). */
export function ElevationProfile({ profile, marker }: { profile: Profile; marker?: { d: number; fresh: boolean; label: string } | null }) {
  const { t } = useI18n();
  const { points, lengthM, startM, topM, ascentM } = profile;
  const lo = Math.min(...points.map((p) => p.e));
  const hi = Math.max(...points.map((p) => p.e));
  const span = Math.max(100, hi - lo);
  const x = (d: number) => PAD.l + (d / (lengthM || 1)) * (W - PAD.l - PAD.r);
  const y = (e: number) => PAD.t + (1 - (e - lo + span * 0.08) / (span * 1.16)) * (H - PAD.t - PAD.b);
  const line = points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.d).toFixed(1)} ${y(p.e).toFixed(1)}`).join(' ');
  const area = `${line} L ${x(lengthM).toFixed(1)} ${H - PAD.b} L ${x(0).toFixed(1)} ${H - PAD.b} Z`;
  const top = points.reduce((a, b) => (b.e > a.e ? b : a));
  const topX = x(top.d);
  // A light grid: one line per kilometre, and the lowest / highest height on the left.
  const kmStep = lengthM > 8000 ? 2000 : 1000;
  const kmTicks = Array.from({ length: Math.floor(lengthM / kmStep) }, (_, i) => (i + 1) * kmStep).filter((d) => d < lengthM - kmStep * 0.3);
  const markerAt = marker ? Math.max(0, Math.min(lengthM, marker.d)) : null;
  const markerE = markerAt === null ? null : (() => {
    const i = points.findIndex((p) => p.d >= markerAt);
    if (i <= 0) return points[0].e;
    const a = points[i - 1], b = points[i];
    return a.e + (b.e - a.e) * ((markerAt - a.d) / (b.d - a.d || 1));
  })();
  const markerColor = marker?.fresh ? '#1f6fb3' : '#8a8a80';

  return (
    <View style={{ gap: 4 }} accessibilityLabel={t.profile.summary(startM, topM, ascentM)}>
      <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`}>
        <Defs>
          <LinearGradient id="profileFill" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={colors.forest} stopOpacity={0.35} />
            <Stop offset="1" stopColor={colors.forest} stopOpacity={0.03} />
          </LinearGradient>
        </Defs>
        {kmTicks.map((d) => (
          <Line key={d} x1={x(d)} x2={x(d)} y1={PAD.t - 6} y2={H - PAD.b} stroke={colors.border} strokeWidth={1} strokeDasharray="2 3" />
        ))}
        <Path d={area} fill="url(#profileFill)" />
        {markerAt !== null && <Rect x={x(0)} y={PAD.t - 6} width={Math.max(0, x(markerAt) - x(0))} height={H - PAD.b - PAD.t + 6} fill={colors.forest} fillOpacity={0.06} />}
        <Path d={line} stroke={colors.forest} strokeWidth={2} fill="none" strokeLinejoin="round" />
        <Circle cx={topX} cy={y(top.e)} r={3.5} fill={colors.forest} />
        {(markerAt === null || Math.abs(x(markerAt) - topX) > 60) && (
          <SvgText x={Math.min(W - 30, Math.max(30, topX))} y={y(top.e) - 7} fontSize={10} fontWeight="700" fontFamily={FONT}
          fill={colors.text} textAnchor="middle">{`${topM} m`}</SvgText>
        )}
        {markerAt !== null && markerE !== null && marker && (
          <G>
            <Line x1={x(markerAt)} x2={x(markerAt)} y1={y(markerE)} y2={H - PAD.b} stroke={markerColor} strokeWidth={1.5} />
            <Circle cx={x(markerAt)} cy={y(markerE)} r={6} fill={markerColor} stroke="#fff" strokeWidth={2.5} />
            <SvgText x={Math.min(W - 40, Math.max(40, x(markerAt)))} y={Math.max(11, y(markerE) - 11)} fontSize={10} fontWeight="800" fontFamily={FONT}
              fill={markerColor} textAnchor="middle">{`${marker.label} · ${Math.round(markerE)} m`}</SvgText>
          </G>
        )}
        <SvgText x={PAD.l} y={H - 4} fontSize={10} fontFamily={FONT} fill={colors.muted}>{`${startM} m`}</SvgText>
        <SvgText x={W - PAD.r} y={H - 4} fontSize={10} fontFamily={FONT} fill={colors.muted} textAnchor="end">
          {t.profile.distance((lengthM / 1000).toFixed(1))}
        </SvgText>
      </Svg>
      <Text style={{ fontSize: 13, color: colors.muted }}>{t.profile.summary(startM, topM, ascentM)}</Text>
    </View>
  );
}
