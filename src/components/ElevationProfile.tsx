// Elevation profile of a route: a soft filled curve from the start to the goal, with the top marked.
import { Platform, Text, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Stop, Text as SvgText } from 'react-native-svg';
import type { Profile } from '../domain/elevation.ts';
import { useI18n } from '../i18n/index.ts';
import { colors } from './ui.tsx';

const W = 320;
const H = 120;
const PAD = { l: 4, r: 4, t: 18, b: 18 };
const FONT = Platform.OS === 'web' ? 'system-ui, -apple-system, Roboto, "Segoe UI", sans-serif' : undefined;

export function ElevationProfile({ profile }: { profile: Profile }) {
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

  return (
    <View style={{ gap: 4 }} accessibilityLabel={t.profile.summary(startM, topM, ascentM)}>
      <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`}>
        <Defs>
          <LinearGradient id="profileFill" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={colors.forest} stopOpacity={0.35} />
            <Stop offset="1" stopColor={colors.forest} stopOpacity={0.03} />
          </LinearGradient>
        </Defs>
        <Path d={area} fill="url(#profileFill)" />
        <Path d={line} stroke={colors.forest} strokeWidth={2} fill="none" strokeLinejoin="round" />
        <Circle cx={topX} cy={y(top.e)} r={3.5} fill={colors.forest} />
        <SvgText x={Math.min(W - 30, Math.max(30, topX))} y={y(top.e) - 7} fontSize={10} fontWeight="700" fontFamily={FONT}
          fill={colors.text} textAnchor="middle">{`${topM} m`}</SvgText>
        <SvgText x={PAD.l} y={H - 4} fontSize={10} fontFamily={FONT} fill={colors.muted}>{`${startM} m`}</SvgText>
        <SvgText x={W - PAD.r} y={H - 4} fontSize={10} fontFamily={FONT} fill={colors.muted} textAnchor="end">
          {t.profile.distance((lengthM / 1000).toFixed(1))}
        </SvgText>
      </Svg>
      <Text style={{ fontSize: 13, color: colors.muted }}>{t.profile.summary(startM, topM, ascentM)}</Text>
    </View>
  );
}
