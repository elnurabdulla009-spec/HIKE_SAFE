import { Redirect, router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { api, ApiError, type LiveStatus } from '../src/data/index.ts';
import { mockApi, mockControls } from '../src/data/mockApi.ts';
import { clockTime } from '../src/domain/contactMessage.ts';
import { Body, Button, Card, ErrorText, Screen, Title, colors } from '../src/components/ui.tsx';
import { Credits, RouteMap } from '../src/components/map/RouteMap.tsx';
import { HoldButton } from '../src/components/HoldButton.tsx';
import { LEVEL_COLOR } from '../src/components/riskText.ts';
import { apiErrorText, durationText, useI18n } from '../src/i18n/index.ts';
import { RiskBreakdown, RiskChart } from '../src/components/RiskVisuals.tsx';
import { HikeTimeline } from '../src/components/HikeTimeline.tsx';
import { riskOverTime } from '../src/domain/riskSeries.ts';
import { logPilot } from '../src/pilot/pilotLog.ts';

// Safety rule 4: a queue is not a rescue. Only CONTACT_NOTIFIED says "notified" (t.delivery).

export default function Live() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useI18n();
  const fmtMinutes = (min: number) => durationText(t, min);
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [confirmSos, setConfirmSos] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lost, setLost] = useState(false);

  useEffect(() => {
    if (!id) return;
    // The hike can be gone (e.g. after "Reset demo" in another tab):
    // go back to the start instead of loading forever.
    api.getLiveStatus(id).catch(() => setLost(true));
    return api.subscribeLiveStatus(id, setStatus);
  }, [id]);

  // Coming back from Pilot mode: the observer may have reset the demo meanwhile.
  useFocusEffect(useCallback(() => {
    if (id) api.getLiveStatus(id).then(setStatus, () => setLost(true));
  }, [id]));

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try { await action(); } catch (e) {
      setError(e instanceof ApiError ? apiErrorText(t, e) : t.common.genericError);
    } finally { setBusy(false); }
  }

  // Map data. Rule 01: when GPS is not fresh, the dot is the LAST KNOWN position, shown in grey.
  const map = useMemo(() => {
    if (!status) return null;
    const last = status.track.at(-1);
    const fresh = status.evaluation.gps === 'FRESH';
    return {
      track: status.track.map((p) => ({ lat: p.lat, lng: p.lng })),
      position: last ? { lat: last.lat, lng: last.lng, fresh, label: fresh ? t.live.you : t.live.lastKnown(clockTime(last.timestamp)) } : null,
      caption: !last ? t.live.noFix : fresh ? null : t.live.gpsLostCaption(clockTime(last.timestamp)),
    };
  }, [status, t]);

  // How the risk developed during the hike, from the GPS fixes the app has (same engine, moment by moment).
  const series = useMemo(() => {
    if (!status || status.track.length < 2) return [];
    const from = Math.max(status.hike.startedAt, status.track[0].timestamp);
    return riskOverTime(
      { hike: status.hike, samples: status.track, batteryLevel: null, sosActive: status.evaluation.reasons.includes('MANUAL_SOS') },
      from, status.evaluation.evaluatedAt, 40,
    );
  }, [status]);

  if (!id || lost) return <Redirect href="/" />;
  if (!status) return <Screen><Body muted>{t.common.loading}</Body></Screen>;

  const { hike, evaluation: ev, incident, network, queuedEvents } = status;
  const level = { label: t.risk.levels[ev.level], color: LEVEL_COLOR[ev.level] };

  // Safety rule 1: unknown is not stationary.
  const where =
    ev.movement === 'UNKNOWN' ? t.live.locationUnknown
      : ev.movement === 'STATIONARY' ? t.live.notMoving(fmtMinutes(ev.stationaryMinutes ?? 0))
        : t.live.moving;
  const gps = ev.gps === 'FRESH' ? t.live.gpsOk : ev.gps === 'STALE' ? t.live.gpsLost : t.live.gpsNoFix;
  const back = ev.minutesToReturn > 0 ? t.live.late(fmtMinutes(ev.minutesToReturn)) : t.live.left(fmtMinutes(ev.minutesToReturn));

  return (
    <Screen>
      {/* During a hike there is no way "back": the hike ends only with "I'm back safe". */}
      <Stack.Screen options={{ headerBackVisible: false, headerLeft: () => null, gestureEnabled: false }} />
      <Title>{hike.destination}</Title>

      <View style={{ backgroundColor: level.color, borderRadius: 14, padding: 16 }}>
        <Text style={{ color: colors.cream, fontSize: 22, fontWeight: '700' }}>{level.label} · {ev.score}/100</Text>
        <Text style={{ color: colors.cream, fontSize: 16, marginTop: 4 }}>{where} · {gps}</Text>
        <Text style={{ color: colors.cream, fontSize: 16 }}>{t.live.returnLine(back)}</Text>
      </View>

      <Card>
        <HikeTimeline startedAt={hike.startedAt} plannedReturnAt={hike.plannedReturnAt} now={ev.evaluatedAt}
          etaAt={ev.routeProgress?.etaAt ?? null} />
      </Card>

      {map && <RouteMap height={210} route={hike.route} track={map.track} position={map.position} language={lang} />}
      {map?.caption && <Body muted>{map.caption}</Body>}
      {hike.route.length < 2 && <Body muted>{t.live.noRoute}</Body>}

      {/* Why the score is what it is: each signal and its points (from the engine itself). */}
      <Card tone={ev.reasons.length > 0 ? 'warn' : undefined}>
        <Body>{ev.reasons.length > 0 ? t.live.why : t.live.signals}</Body>
        <RiskBreakdown evaluation={ev} />
        {series.length > 2 && <Text style={{ fontSize: 13, fontWeight: '700', color: colors.text, marginTop: 4 }}>{t.live.riskDuring}</Text>}
        {series.length > 2 && <RiskChart series={series} plannedReturnAt={hike.plannedReturnAt} />}
      </Card>

      {network === 'OFFLINE' && (
        <Card tone="warn"><Body>{t.live.offline(queuedEvents)}</Body></Card>
      )}

      {incident && incident.status === 'OPEN' && (
        <Card tone={incident.delivery === 'CONTACT_NOTIFIED' ? 'ok' : 'danger'}>
          <Body>{t.live.alertTitle}</Body>
          <Body muted>{t.delivery[incident.delivery]}</Body>
          <Button title={t.live.preview} variant="secondary"
            onPress={() => router.push({ pathname: '/contact-preview', params: { id: hike.id } })} />
        </Card>
      )}

      <ErrorText message={error} />

      {/* Safety rule 5: SOS always asks first. */}
      {ev.reasons.includes('MANUAL_SOS') ? (
        <Card tone="danger">
          <Body>{t.live.sosActive}</Body>
        </Card>
      ) : confirmSos ? (
        <Card tone="danger">
          <Body>{t.live.sosConfirm}</Body>
          <Body muted>{t.live.sosNo112}</Body>
          <Button title={t.live.sosYes} variant="danger" busy={busy}
            onPress={() => act(async () => { await api.sendSos(hike.id); logPilot('SOS_CONFIRM'); setConfirmSos(false); })} />
          <Button title={t.common.cancel} variant="secondary" onPress={() => { logPilot('SOS_CANCEL'); setConfirmSos(false); }} />
        </Card>
      ) : (
        <HoldButton
          label="SOS"
          accessibilityLabel="SOS"
          accessibilityHint={t.live.sosHint}
          onComplete={() => { logPilot('SOS_OPEN'); setConfirmSos(true); }}
        />
      )}

      <Button title={t.live.backSafe} busy={busy}
        onPress={() => act(async () => {
          await api.finishHike(hike.id);
          logPilot('BACK_SAFE');
          if (api === mockApi) mockControls.setScenario('WALKING');
          // Go back to the existing home screen instead of stacking a second copy of it.
          if (router.canDismiss()) router.dismissAll(); else router.replace('/');
        })} />

      <Body muted>{t.common.no112Short}</Body>
      <Credits />

    </Screen>
  );
}
