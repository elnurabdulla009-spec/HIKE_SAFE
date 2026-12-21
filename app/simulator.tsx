// Simulator (demo only): the one place to change the demo world. The app reacts exactly as on the trail,
// because the REAL risk engine scores the simulated GPS history (src/domain/simulation.ts).
// Layout: the result is pinned on top; below, each setting is a few tap targets (no fiddly sliders), and each
// one says whether it adds points right now and from which threshold it counts.
import { Redirect, router } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api } from '../src/data/index.ts';
import { mockApi, mockControls } from '../src/data/mockApi.ts';
import { evaluateRisk } from '../src/domain/risk.ts';
import { riskOverTime } from '../src/domain/riskSeries.ts';
import { elapsedMin, shiftedHike, simulateSamples, type SimState } from '../src/domain/simulation.ts';
import type { RiskEvaluation, RiskReason } from '../src/domain/types.ts';
import { HikeTimeline } from '../src/components/HikeTimeline.tsx';
import { RouteMap } from '../src/components/map/RouteMap.tsx';
import { LEVEL_COLOR, REASON_COLOR } from '../src/components/riskText.ts';
import { RiskBreakdown, RiskChart, RiskFlow, RiskGauge } from '../src/components/RiskVisuals.tsx';
import { Segmented } from '../src/components/Segmented.tsx';
import { Body, Button, Card, Chip, LockableScrollView, Screen, Title, colors } from '../src/components/ui.tsx';
import { useTween } from '../src/components/useTween.ts';
import { distanceText, durationText, useI18n } from '../src/i18n/index.ts';

const MIN = 60_000;

export default function Simulator() {
  const { t, lang } = useI18n();
  const s = t.sim;
  const km = (m: number) => distanceText(t, m);
  const dur = (min: number) => durationText(t, min);
  const [sim, setSimState] = useState<SimState>(mockControls.sim);
  const [clockMoved, setClockMoved] = useState(false);
  const set = (patch: Partial<SimState>) => {
    const before = mockControls.sim.timeShiftMin;
    mockControls.setSim(patch);
    setSimState(mockControls.sim);
    setClockMoved(patch.timeShiftMin === undefined && mockControls.sim.timeShiftMin > before);
  };
  const stored = mockControls.activeHike();

  const world = useMemo(() => {
    if (!stored) return null;
    const now = Date.now();
    const hike = shiftedHike(stored, sim);
    const samples = simulateSamples(hike, sim, now);
    const input = { hike, samples, batteryLevel: sim.battery, sosActive: mockControls.isSos(stored.id) };
    const evaluation = evaluateRisk({ ...input, now });
    const series = riskOverTime(input, hike.startedAt, now, 60);
    const track = samples.map((p) => ({ lat: p.lat, lng: p.lng }));
    return { now, hike, evaluation, series, track, last: samples.at(-1) ?? null };
  }, [stored, sim]);

  if (api !== mockApi) return <Redirect href="/" />;
  if (!stored || !world) {
    return (
      <Screen>
        <Title>{s.title}</Title>
        <Card>
          <Body>{s.needHike}</Body>
          <Button title={t.home.planHike} onPress={() => router.push('/plan')} />
        </Card>
      </Screen>
    );
  }

  const { now, hike, evaluation: ev, series, track, last } = world;
  const realElapsed = Math.max(0, Math.ceil((now - stored.startedAt) / MIN));
  const plannedMin = Math.round((stored.plannedReturnAt - stored.startedAt) / MIN);
  const elapsed = elapsedMin(hike, now);
  const setElapsed = (m: number) => set({ timeShiftMin: Math.max(0, Math.round(m) - realElapsed) });
  const fresh = ev.gps === 'FRESH';
  const p = ev.routeProgress;
  const heading = (p?.direction === 'OUT' ? s.headingOut : s.headingBack) + (p && !p.directionMeasured ? s.fromPlan : '');
  const points = (reasons: RiskReason[]) => ev.contributions.filter((c) => reasons.includes(c.reason)).reduce((a, c) => a + c.points, 0);

  const quickTimes = [
    { label: s.quickTime.start, m: realElapsed },
    { label: s.quickTime.half, m: Math.round(plannedMin / 2) },
    { label: s.quickTime.before, m: plannedMin - 30 },
    { label: s.quickTime.atReturn, m: plannedMin },
    { label: s.quickTime.late45, m: plannedMin + 45 },
    { label: s.quickTime.late120, m: plannedMin + 120 },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: colors.cream }}>
      <Summary ev={ev} onOpen={() => router.dismissTo({ pathname: '/live', params: { id: stored.id } })} />

      <LockableScrollView contentContainerStyle={styles.page}>
        <Text style={styles.intro}>{s.intro}</Text>

        <Section title={s.time} effect={points(['RETURN_OVERDUE', 'LATE_PROJECTED', 'RETURN_APPROACHING'])} hint={s.timeHint}>
          <HikeTimeline startedAt={hike.startedAt} plannedReturnAt={hike.plannedReturnAt} now={now} etaAt={p?.etaAt ?? null} />
          <View style={styles.chips}>
            {quickTimes.map((q) => (
              <Chip key={q.label} label={q.label} selected={Math.abs(elapsed - Math.max(q.m, realElapsed)) <= 1}
                disabled={q.m < realElapsed} onPress={() => setElapsed(q.m)} />
            ))}
          </View>
          <View style={styles.stepper}>
            <Pressable accessibilityRole="button" accessibilityLabel={`${s.timeOnTrail} ${s.minus15}`} style={styles.step}
              disabled={elapsed <= realElapsed} onPress={() => setElapsed(Math.max(realElapsed, elapsed - 15))}>
              <Text style={[styles.stepText, elapsed <= realElapsed && { opacity: 0.35 }]}>{s.minus15}</Text>
            </Pressable>
            <View style={{ alignItems: 'center' }}>
              <Text style={styles.stepValue}>{dur(elapsed)}</Text>
              <Text style={styles.stepLabel}>{s.timeOnTrail}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={`${s.timeOnTrail} ${s.plus15}`} style={styles.step}
              onPress={() => setElapsed(elapsed + 15)}>
              <Text style={styles.stepText}>{s.plus15}</Text>
            </Pressable>
          </View>
          {clockMoved && <Text style={styles.note}>{s.timeMoved}</Text>}
        </Section>

        <Section title={s.where} effect={points(['ROUTE_DEVIATION', 'SEVERE_DEVIATION'])} hint={s.whereHint}>
          <RouteMap
            height={260}
            route={hike.route}
            track={track}
            placing
            language={lang}
            position={last ? { lat: last.lat, lng: last.lng, fresh, label: fresh ? s.hiker : s.lastFix } : null}
            onMapPress={(pos) => set({ position: pos })}
          />
          <Text style={styles.hint}>{s.tapHint}</Text>
          <Segmented
            accessibilityLabel={s.where}
            value={sim.position ? sim.direction : null}
            onChange={(direction) => set({ direction, position: sim.position ?? last ?? hike.route[0] ?? null })}
            options={[{ value: 'OUT', label: s.goingOut }, { value: 'BACK', label: s.goingBack }]}
          />
          {sim.position && <Chip label={s.walkNormally} onPress={() => set({ position: null })} />}
          <Text style={styles.readout}>
            {p
              ? s.progress(km(p.alongM), km(p.lengthM), heading, km(p.remainingM),
                `${(p.paceMPerMin * 0.06).toFixed(1)} ${t.common.km}/${t.common.h}${p.paceMeasured ? '' : s.assumed}`)
              : fresh ? s.noRoute : s.noGps}
            {ev.routeDistanceM !== null && ev.routeDistanceM > 50 ? s.offRoute(km(ev.routeDistanceM)) : ''}
          </Text>
        </Section>

        <Section title={s.hikerPhone}>
          <Choice label={s.still} hint={s.stillHint} effect={points(['LONG_STATIONARY'])}
            options={[0, 30, 60, 120].map((m) => ({ value: m, text: m === 0 ? s.moving : dur(m) }))}
            value={sim.stillMin} onPick={(m) => set({ stillMin: m })} />
          <Choice label={s.gpsLost} hint={s.gpsHint} effect={points(['GPS_UNKNOWN'])}
            options={[0, 15, 60, 120].map((m) => ({ value: m, text: m === 0 ? s.gpsWorks : dur(m) }))}
            value={sim.gpsLostMin} onPick={(m) => set({ gpsLostMin: m })} />
          <Choice label={s.battery} hint={s.batteryHint} effect={points(['LOW_BATTERY'])}
            options={[76, 30, 14, 5].map((v) => ({ value: v, text: `${v}%` }))}
            value={Math.round(sim.battery * 100)} onPick={(v) => set({ battery: v / 100 })} />
          <Segmented accessibilityLabel={s.network} value={sim.online ? 'ON' : 'OFF'}
            onChange={(v) => set({ online: v === 'ON' })}
            options={[{ value: 'ON', label: s.network }, { value: 'OFF', label: s.noNetwork }]} />
        </Section>

        <Section title={s.details}>
          <RiskGauge evaluation={ev} />
          <RiskFlow evaluation={ev} />
          <Text style={styles.sub}>{s.overTime}</Text>
          <RiskChart series={series} plannedReturnAt={hike.plannedReturnAt} />
          <Text style={styles.sub}>{s.points}</Text>
          <RiskBreakdown evaluation={ev} />
        </Section>

        <Button title={s.reset} variant="secondary" onPress={() => { mockControls.setScenario('WALKING'); setSimState(mockControls.sim); setClockMoved(false); }} />
        <Text style={styles.note}>{s.sosNote}</Text>
      </LockableScrollView>
    </View>
  );
}

/** Pinned result: score, level, alert, and which signals add how much. */
function Summary({ ev, onOpen }: { ev: RiskEvaluation; onOpen: () => void }) {
  const { t } = useI18n();
  const score = useTween(ev.score, 500);
  return (
    <View style={styles.summary} accessibilityLabel={`${t.risk.levels[ev.level]}, ${t.risk.score(ev.score)}`}>
      <View style={[styles.scoreBox, { backgroundColor: LEVEL_COLOR[ev.level] }]}>
        <Text style={styles.score}>{Math.round(score)}</Text>
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={[styles.level, { color: LEVEL_COLOR[ev.level] }]}>{t.risk.levels[ev.level]}</Text>
        <Text style={[styles.alert, { color: ev.shouldEscalate ? colors.red : colors.muted }]}>
          {ev.shouldEscalate ? t.sim.summaryAlertOpen : t.sim.summaryAlertNone}
        </Text>
        <View style={styles.pills}>
          {ev.contributions.map((c) => (
            <View key={c.reason} style={[styles.pill, { backgroundColor: REASON_COLOR[c.reason] }]}>
              <Text style={styles.pillText}>{t.risk.reasons[c.reason].short} +{c.points}</Text>
            </View>
          ))}
        </View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={t.sim.openHike} onPress={onOpen} style={styles.open}>
        <Text style={styles.openText}>{t.sim.toHike}</Text>
      </Pressable>
    </View>
  );
}

function Section({ title, effect, hint, children }: { title: string; effect?: number; hint?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text style={styles.sectionTitle}>{title.toUpperCase()}</Text>
        {effect !== undefined && <Effect points={effect} />}
      </View>
      {hint && <Text style={styles.hint}>{hint}</Text>}
      {children}
    </View>
  );
}

/** One setting as a row of tap targets, with its current effect on the score. */
function Choice({ label, hint, effect, options, value, onPick }: {
  label: string;
  hint: string;
  effect: number;
  options: { value: number; text: string }[];
  value: number;
  onPick: (v: number) => void;
}) {
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.sectionHead}>
        <Text style={styles.choiceLabel}>{label}</Text>
        <Effect points={effect} />
      </View>
      <View style={styles.chips}>
        {options.map((o) => (
          <Chip key={o.value} label={o.text} accessibilityLabel={`${label}: ${o.text}`} selected={o.value === value} onPress={() => onPick(o.value)} />
        ))}
      </View>
      <Text style={styles.hint}>{hint}</Text>
    </View>
  );
}

function Effect({ points }: { points: number }) {
  const { t } = useI18n();
  return points > 0
    ? <View style={styles.effectOn}><Text style={styles.effectOnText}>+{points}</Text></View>
    : <Text style={styles.effectOff}>{t.sim.noEffect}</Text>;
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 14, paddingBottom: 40 },
  intro: { fontSize: 14, lineHeight: 20, color: colors.muted },
  summary: {
    flexDirection: 'row', gap: 12, alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12,
    backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  scoreBox: { width: 58, height: 58, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  score: { color: colors.cream, fontSize: 26, fontWeight: '800' },
  level: { fontSize: 15, fontWeight: '800' },
  alert: { fontSize: 13, fontWeight: '600' },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 2 },
  pill: { borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2 },
  pillText: { color: colors.cream, fontSize: 11, fontWeight: '700' },
  open: { paddingVertical: 8, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1.5, borderColor: colors.forest },
  openText: { color: colors.forest, fontWeight: '800', fontSize: 13 },
  section: { backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 12 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  sectionTitle: { fontSize: 12, letterSpacing: 1.5, fontWeight: '800', color: colors.muted },
  choiceLabel: { fontSize: 15, fontWeight: '700', color: colors.text },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  hint: { fontSize: 13, color: colors.muted },
  note: { fontSize: 13, lineHeight: 18, color: colors.amber },
  readout: { fontSize: 14, color: colors.text, lineHeight: 20 },
  sub: { fontSize: 13, fontWeight: '700', color: colors.text, marginTop: 6 },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  step: { minWidth: 96, paddingVertical: 12, borderRadius: 12, borderWidth: 2, borderColor: colors.forest, alignItems: 'center' },
  stepText: { fontSize: 16, fontWeight: '800', color: colors.forest },
  stepValue: { fontSize: 20, fontWeight: '800', color: colors.text },
  stepLabel: { fontSize: 12, color: colors.muted },
  effectOn: { backgroundColor: colors.forest, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 3 },
  effectOnText: { color: colors.cream, fontWeight: '800', fontSize: 13 },
  effectOff: { color: colors.muted, fontSize: 12 },
});
