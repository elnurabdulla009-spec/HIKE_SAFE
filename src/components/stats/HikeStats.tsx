// "Trail instruments": the numbers the app already computes during a hike (risk engine route progress,
// the trail's elevation profile, the GPS track), laid out like a navigation instrument panel.
// Display only: nothing here changes the risk score or what is sent to anyone.
import { StyleSheet, Text, View } from 'react-native';
import type { Profile } from '../../domain/elevation.ts';
import { clockTime } from '../../domain/contactMessage.ts';
import type { LocationSample, RiskEvaluation } from '../../domain/types.ts';
import { distanceText, useI18n } from '../../i18n/index.ts';
import { colors } from '../ui.tsx';
import { climbAheadM, elevationAt, fixAgeS, trackLengthM } from './hikeStats.ts';

export function HikeStats({ evaluation: ev, track, profile }: {
  evaluation: RiskEvaluation;
  track: LocationSample[];
  profile: Profile | null;
}) {
  const { t } = useI18n();
  const s = t.stats;
  const p = ev.routeProgress;
  const km = (m: number) => distanceText(t, m);
  const fresh = ev.gps === 'FRESH';
  const last = track.at(-1) ?? null;
  const age = fixAgeS(track, ev.evaluatedAt);
  const ageText = age === null ? '—' : age < 90 ? s.seconds(age) : `${Math.round(age / 60)} ${t.common.min}`;
  const along = p ? Math.min(p.alongM, p.lengthM) : null;
  const altitude = p && fresh ? elevationAt(profile, p.alongM) : null;
  const climb = p && fresh && p.direction === 'OUT' ? climbAheadM(profile, p.alongM) : null;
  const pct = p && p.lengthM > 0 ? Math.max(0, Math.min(1, (along ?? 0) / p.lengthM)) : 0;

  const tiles: { label: string; value: string; note?: string; dim?: boolean }[] = [];
  if (p) {
    tiles.push({ label: s.remaining, value: km(p.remainingM), note: s.remainingNote });
    tiles.push({ label: s.pace, value: s.kmh(((p.paceMPerMin * 60) / 1000).toFixed(1)), note: p.paceMeasured ? s.measured : s.assumed, dim: !p.paceMeasured });
    tiles.push({ label: s.eta, value: clockTime(p.etaAt), note: s.etaNote });
  }
  if (altitude !== null) tiles.push({ label: s.altitude, value: `${Math.round(altitude)} ${t.common.m}`, note: s.altitudeNote });
  if (climb !== null && climb > 0) tiles.push({ label: s.climbAhead, value: `↑ ${climb} ${t.common.m}`, note: s.climbNote });
  tiles.push({ label: s.track, value: km(trackLengthM(track)), note: s.fixes(track.length) });
  tiles.push({
    label: s.accuracy,
    value: last?.accuracy != null ? `±${Math.round(last.accuracy)} ${t.common.m}` : '—',
    note: `${s.lastFix}: ${age === null ? '—' : s.ago(ageText)}`,
    dim: !fresh,
  });

  return (
    <View style={{ gap: 14 }}>
      <Text style={styles.heading}>{s.title.toUpperCase()}</Text>

      {p ? (
        <View style={{ gap: 6 }}>
          <View style={styles.rowBetween}>
            <Text style={styles.label}>{s.progress.toUpperCase()}</Text>
            <Text style={styles.small}>{p.direction === 'OUT' ? s.toGoal : s.goingBack}</Text>
          </View>
          <Text style={styles.big}>{s.alongOf(km(along ?? 0), km(p.lengthM))}</Text>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${pct * 100}%` }]} />
            <View style={[styles.marker, { left: `${pct * 100}%`, backgroundColor: fresh ? '#1f6fb3' : '#8a8a80' }]} />
          </View>
          <View style={styles.rowBetween}>
            <Text style={styles.small}>● {s.start}</Text>
            <Text style={styles.small}>{Math.round(pct * 100)}%</Text>
            <Text style={styles.small}>{s.goal} ⚑</Text>
          </View>
        </View>
      ) : (
        <Text style={styles.note}>{s.noProgress}</Text>
      )}

      <View style={styles.grid}>
        {tiles.map((x) => (
          <View key={x.label} style={styles.tile}>
            <Text style={styles.label}>{x.label.toUpperCase()}</Text>
            <Text style={[styles.value, x.dim && { color: colors.muted }]} numberOfLines={1} adjustsFontSizeToFit>{x.value}</Text>
            {x.note ? <Text style={styles.small} numberOfLines={1}>{x.note}</Text> : null}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 13, fontWeight: '800', letterSpacing: 1.2, color: colors.muted },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.9, color: colors.muted },
  big: { fontSize: 22, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
  small: { fontSize: 12, color: colors.muted },
  note: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  track: { height: 10, borderRadius: 5, backgroundColor: '#e6dfcf', marginVertical: 4 },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 5, backgroundColor: colors.forest },
  marker: { position: 'absolute', top: -5, width: 20, height: 20, marginLeft: -10, borderRadius: 10, borderWidth: 3, borderColor: '#fff' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: {
    flexGrow: 1, flexBasis: '46%', backgroundColor: colors.cream, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12,
    borderWidth: 1, borderColor: colors.border, gap: 2,
  },
  value: { fontSize: 20, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
});
