// Visual explanation of the risk engine: a gauge, the points each signal adds, and the decision flow.
// Everything is drawn from a real RiskEvaluation (evaluateRisk), nothing is decorative guesswork.
import { Platform, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { clockTime } from '../domain/contactMessage.ts';
import type { RiskPoint } from '../domain/riskSeries.ts';
import type { RiskEvaluation, RiskReason } from '../domain/types.ts';
import { useI18n } from '../i18n/index.ts';
import { LEVEL_BANDS, LEVEL_COLOR, REASON_COLOR } from './riskText.ts';
import { colors } from './ui.tsx';
import { useTween, useTweenRecord } from './useTween.ts';

// ── Gauge ────────────────────────────────────────────────────────────────────
// SVG text defaults to a serif font in browsers; match the app's sans-serif UI.
const FONT = Platform.OS === 'web' ? 'system-ui, -apple-system, Roboto, "Segoe UI", sans-serif' : undefined;
const CX = 120;
const CY = 118;
const R = 92;
const polar = (v: number, r = R) => {
  const a = Math.PI - (Math.max(0, Math.min(100, v)) / 100) * Math.PI;
  return { x: CX + r * Math.cos(a), y: CY - r * Math.sin(a) };
};
const arc = (from: number, to: number) => {
  const a = polar(from);
  const b = polar(to);
  return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} A ${R} ${R} 0 0 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
};

export function RiskGauge({ evaluation }: { evaluation: Pick<RiskEvaluation, 'score' | 'level'> }) {
  const { t } = useI18n();
  const value = useTween(evaluation.score);
  const level = { label: t.risk.levels[evaluation.level], color: LEVEL_COLOR[evaluation.level] };
  const dot = polar(value);
  return (
    <View accessible accessibilityLabel={`${level.label}, ${t.risk.score(evaluation.score)}`} style={{ alignItems: 'center' }}>
      <Svg width="100%" height={150} viewBox="0 0 240 150">
        {LEVEL_BANDS.map((b) => {
          const gap = b.from === 0 ? 0 : 0.8;
          const color = LEVEL_COLOR[b.level];
          const filledTo = Math.min(b.to, value);
          return (
            <G key={b.level}>
              <Path d={arc(b.from + gap, b.to)} stroke={color} strokeOpacity={0.18} strokeWidth={16} fill="none" />
              {filledTo > b.from + gap && (
                <Path d={arc(b.from + gap, filledTo)} stroke={color} strokeWidth={16} fill="none" />
              )}
            </G>
          );
        })}
        {[30, 55, 80].map((t) => {
          const p = polar(t, R + 17);
          return (
            <SvgText key={t} x={p.x} y={p.y + 4} fontSize={10} fontFamily={FONT} fill={colors.muted} textAnchor="middle">{t}</SvgText>
          );
        })}
        <Circle cx={dot.x} cy={dot.y} r={11} fill={colors.cream} stroke={level.color} strokeWidth={4} />
        <SvgText x={CX} y={CY - 18} fontSize={44} fontWeight="800" fontFamily={FONT} fill={colors.text} textAnchor="middle">
          {Math.round(value)}
        </SvgText>
        <SvgText x={CX} y={CY + 6} fontSize={14} fontWeight="700" fontFamily={FONT} fill={level.color} textAnchor="middle">
          {level.label.toUpperCase()}
        </SvgText>
      </Svg>
    </View>
  );
}

// ── Breakdown: which signal added how many points ────────────────────────────
export function RiskBreakdown({ evaluation }: { evaluation: Pick<RiskEvaluation, 'contributions' | 'score' | 'shouldEscalate'> }) {
  const { t } = useI18n();
  const { contributions, score } = evaluation;
  const sum = contributions.reduce((s, c) => s + c.points, 0);
  // Bars show the capped score: if the signals add up to more than 100, every bar shrinks proportionally.
  const scale = sum > 100 ? 100 / sum : 1;
  const target: Record<string, number> = {};
  for (const c of contributions) target[c.reason] = c.points * scale;
  const widths = useTweenRecord(target);
  const order = [...new Set([...contributions.map((c) => c.reason), ...Object.keys(widths)])] as RiskReason[];

  return (
    <View style={{ gap: 10 }}>
      <View style={styles.bar} accessibilityLabel={t.risk.score(score)}>
        {order.map((r) => (
          <View key={r} style={{ width: `${Math.max(0, widths[r] ?? 0)}%`, backgroundColor: REASON_COLOR[r] }} />
        ))}
        {[30, 55, 80].map((t) => <View key={t} style={[styles.tick, { left: `${t}%` }]} />)}
      </View>
      <View style={styles.scale}>
        {['0', '30', '55', '80', '100'].map((t) => <Text key={t} style={styles.scaleText}>{t}</Text>)}
      </View>

      {contributions.length === 0 ? (
        <Text style={styles.muted}>{t.risk.noSignals}</Text>
      ) : (
        contributions.map((c) => (
          <View key={c.reason} style={styles.row}>
            <View style={[styles.dot, { backgroundColor: REASON_COLOR[c.reason] }]} />
            <View style={{ flex: 1 }}>
              <Text style={styles.reason}>{t.risk.reasons[c.reason].text}</Text>
              <Text style={styles.rule}>{t.risk.reasons[c.reason].rule}</Text>
            </View>
            <Text style={styles.points}>+{c.points}</Text>
          </View>
        ))
      )}
      {sum > 100 && <Text style={styles.muted}>{t.risk.capped(sum)}</Text>}
    </View>
  );
}

// ── Flow: signals → points → level → alert ───────────────────────────────────
export function RiskFlow({ evaluation }: { evaluation: Pick<RiskEvaluation, 'reasons' | 'score' | 'level' | 'shouldEscalate'> }) {
  const { t } = useI18n();
  const f = t.risk.flow;
  const steps = [
    { label: f.signals, value: String(evaluation.reasons.length), on: evaluation.reasons.length > 0, color: colors.forest },
    { label: f.points, value: `+${evaluation.score}`, on: evaluation.score > 0, color: colors.forest },
    { label: f.level, value: t.risk.shortLevels[evaluation.level], on: evaluation.level !== 'LOW', color: LEVEL_COLOR[evaluation.level] },
    { label: f.alert, value: evaluation.shouldEscalate ? f.yes : f.no, on: evaluation.shouldEscalate, color: colors.red },
  ];
  const lit = useTweenRecord(Object.fromEntries(steps.map((s) => [s.label, s.on ? 1 : 0])), 450);
  const isOn = (label: string) => (lit[label] ?? 0) > 0.5;
  return (
    <View style={styles.flow} accessibilityLabel={steps.map((x) => `${x.label} ${x.value}`).join(', ')}>
      {/* Connectors first, so they stay behind the circles on every platform. */}
      <View style={styles.flowTrack} pointerEvents="none">
        {steps.slice(1).map((s) => (
          <View key={s.label} style={[styles.flowLine, { backgroundColor: isOn(s.label) ? s.color : colors.border }]} />
        ))}
      </View>
      {steps.map((s) => (
        <View key={s.label} style={styles.flowStep}>
          <View style={[styles.flowNode, isOn(s.label)
            ? { borderColor: s.color, backgroundColor: s.color }
            : { borderColor: colors.border, backgroundColor: colors.card }]}>
            <Text style={[styles.flowValue, { color: isOn(s.label) ? colors.cream : colors.muted }]}>{s.value}</Text>
          </View>
          <Text style={styles.flowLabel}>{s.label}</Text>
        </View>
      ))}
    </View>
  );
}

// ── Risk over time: stacked by signal, on top of the level bands ─────────────
const CW = 320;
const CH = 160;
const PAD = { l: 4, r: 26, t: 10, b: 24 };
const REASON_ORDER = Object.keys(REASON_COLOR) as RiskReason[];

export function RiskChart({ series, plannedReturnAt }: { series: RiskPoint[]; plannedReturnAt: number }) {
  const { t } = useI18n();
  if (series.length < 2) return null;
  const t0 = series[0].t;
  const t1 = series[series.length - 1].t;
  const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0 || 1)) * (CW - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - Math.min(100, v) / 100) * (CH - PAD.t - PAD.b);

  // Cumulative height of each signal at each moment (scaled down when signals add up to more than 100).
  const stacks = series.map((p) => {
    const sum = p.contributions.reduce((a, c) => a + c.points, 0);
    const k = sum > 100 ? 100 / sum : 1;
    let acc = 0;
    const out: Partial<Record<RiskReason, [number, number]>> = {};
    for (const r of REASON_ORDER) {
      const pts = (p.contributions.find((c) => c.reason === r)?.points ?? 0) * k;
      out[r] = [acc, acc + pts];
      acc += pts;
    }
    return out;
  });
  const used = REASON_ORDER.filter((r) => series.some((p) => p.contributions.some((c) => c.reason === r)));
  const area = (r: RiskReason) => {
    const top = series.map((p, i) => `${x(p.t).toFixed(1)},${y(stacks[i][r]![1]).toFixed(1)}`);
    const bottom = series.map((p, i) => `${x(p.t).toFixed(1)},${y(stacks[i][r]![0]).toFixed(1)}`).reverse();
    return `M ${top.join(' L ')} L ${bottom.join(' L ')} Z`;
  };
  const scoreLine = `M ${series.map((p) => `${x(p.t).toFixed(1)},${y(p.score).toFixed(1)}`).join(' L ')}`;
  const last = series[series.length - 1];
  const returnX = plannedReturnAt > t0 && plannedReturnAt < t1 ? x(plannedReturnAt) : null;

  return (
    <View accessibilityLabel={t.risk.score(last.score)}>
      <Svg width="100%" height={CH + 10} viewBox={`0 0 ${CW} ${CH}`}>
        {LEVEL_BANDS.map((b) => (
          <Rect key={b.level} x={PAD.l} width={CW - PAD.l - PAD.r} y={y(b.to)} height={y(b.from) - y(b.to)}
            fill={LEVEL_COLOR[b.level]} fillOpacity={0.07} />
        ))}
        {[30, 55, 80].map((v) => (
          <G key={v}>
            <Line x1={PAD.l} x2={CW - PAD.r} y1={y(v)} y2={y(v)} stroke={colors.border} strokeDasharray="3 4" />
            <SvgText x={CW - PAD.r + 4} y={y(v) + 3} fontSize={9} fontFamily={FONT} fill={colors.muted}>{v}</SvgText>
          </G>
        ))}
        {used.map((r) => <Path key={r} d={area(r)} fill={REASON_COLOR[r]} fillOpacity={0.8} />)}
        <Path d={scoreLine} stroke={colors.forest} strokeWidth={2} fill="none" strokeLinejoin="round" />
        {returnX !== null && (
          <G>
            <Line x1={returnX} x2={returnX} y1={PAD.t} y2={CH - PAD.b} stroke={colors.text} strokeWidth={1.5} strokeDasharray="2 3" />
            <SvgText x={returnX} y={PAD.t - 2} fontSize={9} fontFamily={FONT} fill={colors.text} textAnchor="middle">{t.risk.chart.ret}</SvgText>
          </G>
        )}
        <Circle cx={x(last.t)} cy={y(last.score)} r={5} fill={LEVEL_COLOR[last.level]} stroke={colors.card} strokeWidth={2} />
        <SvgText x={PAD.l} y={CH - 6} fontSize={10} fontFamily={FONT} fill={colors.muted}>{`${t.risk.chart.start} ${clockTime(t0)}`}</SvgText>
        <SvgText x={CW - PAD.r} y={CH - 6} fontSize={10} fontFamily={FONT} fill={colors.text} textAnchor="end" fontWeight="700">{`${t.risk.chart.now} ${clockTime(t1)}`}</SvgText>
      </Svg>
      <View style={styles.legend}>
        {used.map((r) => (
          <View key={r} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: REASON_COLOR[r] }]} />
            <Text style={styles.legendText}>{t.risk.reasons[r].short}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 2 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendDot: { width: 9, height: 9, borderRadius: 2 },
  legendText: { fontSize: 12, color: colors.muted },
  bar: { height: 16, borderRadius: 8, overflow: 'hidden', flexDirection: 'row', backgroundColor: '#ebe5d6' },
  tick: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, backgroundColor: 'rgba(255,255,255,0.9)' },
  scale: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -6 },
  scaleText: { fontSize: 11, color: colors.muted },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  reason: { fontSize: 15, color: colors.text },
  rule: { fontSize: 12, color: colors.muted },
  points: { fontSize: 16, fontWeight: '800', color: colors.text, minWidth: 40, textAlign: 'right' },
  muted: { fontSize: 14, color: colors.muted },
  flow: { flexDirection: 'row', justifyContent: 'space-between' },
  flowStep: { flex: 1, alignItems: 'center', gap: 6 },
  // 4 equal columns: the track runs from the centre of the first (12.5%) to the centre of the last (87.5%).
  flowTrack: { position: 'absolute', top: 22, left: '12.5%', right: '12.5%', height: 3, flexDirection: 'row' },
  flowLine: { flex: 1, height: 3 },
  flowNode: { width: 46, height: 46, borderRadius: 23, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  flowValue: { fontSize: 11, fontWeight: '800' },
  flowLabel: { fontSize: 12, color: colors.muted, fontWeight: '600' },
});

// ── Score ring: the score as a small dial, for the coloured status box on the live screen ──────────
export function ScoreRing({ score, size = 76 }: { score: number; size?: number }) {
  const value = useTween(score);
  const r = size / 2 - 6;
  const c = 2 * Math.PI * r;
  const filled = (Math.max(0, Math.min(100, value)) / 100) * c;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ position: 'absolute' }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke="rgba(245,240,230,0.25)" strokeWidth={7} fill="none" />
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.cream} strokeWidth={7} fill="none" strokeLinecap="round"
          strokeDasharray={`${filled} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </Svg>
      <Text style={{ color: colors.cream, fontSize: size * 0.3, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{Math.round(value)}</Text>
      <Text style={{ color: colors.cream, fontSize: 9, fontWeight: '700', opacity: 0.85, marginTop: -2 }}>/100</Text>
    </View>
  );
}
