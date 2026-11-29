// The hike on one line: start → now → (estimated arrival) → planned return.
// Shows time spent, time left or how late, and, with a route, when the hiker can realistically be back.
import { StyleSheet, Text, View } from 'react-native';
import { clockTime } from '../domain/contactMessage.ts';
import { durationText, useI18n } from '../i18n/index.ts';
import { colors } from './ui.tsx';

const MIN = 60_000;

export function HikeTimeline({ startedAt, plannedReturnAt, now, etaAt = null }: {
  startedAt: number;
  plannedReturnAt: number;
  now: number;
  /** Estimated arrival back at the trailhead (from the risk engine), if known. */
  etaAt?: number | null;
}) {
  const { t } = useI18n();
  const formatDuration = (min: number) => durationText(t, min);
  const end = Math.max(plannedReturnAt, now, etaAt ?? 0);
  const span = (end - startedAt) * 1.08 || 1;
  const x = (t: number) => `${Math.max(0, Math.min(100, ((t - startedAt) / span) * 100))}%` as const;
  const late = now > plannedReturnAt;
  const etaLate = etaAt !== null && etaAt > plannedReturnAt + 5 * MIN;

  const spent = formatDuration((now - startedAt) / MIN);
  const left = late ? t.live.late(formatDuration((now - plannedReturnAt) / MIN)) : t.live.left(formatDuration((plannedReturnAt - now) / MIN));

  return (
    <View accessibilityLabel={`${t.timeline.onTrail(spent)}, ${left}`} style={{ gap: 6 }}>
      {/* labels above: planned return and estimated arrival */}
      <View style={styles.row}>
        {parseFloat(x(plannedReturnAt)) > 32 && <Label at="0%" color={colors.muted} text={t.timeline.start(clockTime(startedAt))} align="left" />}
        <Label at={x(plannedReturnAt)} color={late ? colors.red : colors.text} text={t.timeline.backBy(clockTime(plannedReturnAt))} />
      </View>
      <View style={styles.bar}>
        <View style={[styles.seg, { left: 0, width: x(Math.min(now, plannedReturnAt)), backgroundColor: colors.forest }]} />
        {late && <View style={[styles.seg, { left: x(plannedReturnAt), width: `${parseFloat(x(now)) - parseFloat(x(plannedReturnAt))}%`, backgroundColor: colors.red }]} />}
        {etaAt !== null && etaAt > now && (
          <View style={[styles.eta, { left: x(now), width: `${parseFloat(x(etaAt)) - parseFloat(x(now))}%`, borderColor: etaLate ? colors.orange : colors.green }]} />
        )}
        <View style={[styles.tick, { left: x(plannedReturnAt), backgroundColor: late ? colors.red : colors.text }]} />
        <View style={[styles.now, { left: x(now) }]} />
        {etaAt !== null && <View style={[styles.etaDot, { left: x(etaAt), borderColor: etaLate ? colors.orange : colors.green }]} />}
      </View>
      <View style={styles.row}>
        <Label at={x(now)} color={colors.text} text={t.timeline.now(clockTime(now))} bold />
      </View>
      <Text style={styles.summary}>
        {t.timeline.onTrail(spent)} · <Text style={{ color: late ? colors.red : colors.text, fontWeight: '800' }}>{left}</Text>
      </Text>
      {etaAt !== null && (
        <Text style={[styles.etaText, { color: etaLate ? colors.orange : colors.green }]}>
          {etaLate
            ? t.timeline.etaLate(clockTime(etaAt), formatDuration((etaAt - plannedReturnAt) / MIN))
            : t.timeline.etaOk(clockTime(etaAt))}
        </Text>
      )}
    </View>
  );
}

/** A label centred on its point, but pinned to the edge when the point is near one (never cut off). */
function Label({ at, text, color, bold, align }: { at: string; text: string; color: string; bold?: boolean; align?: 'left' }) {
  const p = parseFloat(at);
  const place = align === 'left' || p < 15 ? { left: 0 } : p > 85 ? { right: 0 } : { left: at as `${number}%`, transform: [{ translateX: -50 }], width: 100, textAlign: 'center' as const };
  return (
    <Text numberOfLines={1} style={[styles.label, { color, fontWeight: bold ? '800' : '600' }, place]}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  row: { height: 16 },
  label: { position: 'absolute', fontSize: 12 },
  bar: { height: 10, borderRadius: 5, backgroundColor: '#e6dfcf', marginHorizontal: 2 },
  seg: { position: 'absolute', top: 0, bottom: 0, borderRadius: 5 },
  eta: { position: 'absolute', top: 4, height: 0, borderTopWidth: 2, borderStyle: 'dashed' },
  tick: { position: 'absolute', top: -5, width: 3, height: 20, marginLeft: -1.5, borderRadius: 2 },
  now: { position: 'absolute', top: -5, width: 20, height: 20, marginLeft: -10, borderRadius: 10, backgroundColor: colors.card, borderWidth: 4, borderColor: colors.forest },
  etaDot: { position: 'absolute', top: -3, width: 16, height: 16, marginLeft: -8, borderRadius: 8, backgroundColor: colors.cream, borderWidth: 3 },
  summary: { fontSize: 15, color: colors.muted, marginTop: 2 },
  etaText: { fontSize: 14, fontWeight: '700' },
});
