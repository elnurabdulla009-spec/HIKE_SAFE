import { Redirect, router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, Platform, Text, View } from 'react-native';
import { api, ApiError, type LiveStatus, type Session, type TrustedContact } from '../src/data/index.ts';
import { hikerName } from '../src/components/hikerName.ts';
import { mockApi, mockControls } from '../src/data/mockApi.ts';
import { clockTime } from '../src/domain/contactMessage.ts';
import { Body, Button, Card, ErrorText, Screen, Title, colors } from '../src/components/ui.tsx';
import { Credits, RouteMap } from '../src/components/map/RouteMap.tsx';
import { HoldButton } from '../src/components/HoldButton.tsx';
import { BatteryTip } from '../src/components/BatteryTip.tsx';
import { LEVEL_COLOR } from '../src/components/riskText.ts';
import { apiErrorText, durationText, useI18n } from '../src/i18n/index.ts';
import { RiskBreakdown, RiskChart, RiskFlow, ScoreRing } from '../src/components/RiskVisuals.tsx';
import { ElevationProfile } from '../src/components/ElevationProfile.tsx';
import { HikeStats } from '../src/components/stats/HikeStats.tsx';
import { sameRoute } from '../src/components/stats/hikeStats.ts';
import { TRAILS } from '../src/data/trails.ts';
import { profileOf } from '../src/domain/elevation.ts';
import { HikeTimeline } from '../src/components/HikeTimeline.tsx';
import { riskOverTime } from '../src/domain/riskSeries.ts';
import { logPilot } from '../src/pilot/pilotLog.ts';
import { BackupSms, EmergencyActions } from '../src/components/EmergencyActions.tsx';
import { backupSmsReason, buildBackupSms, type SmsReason } from '../src/domain/emergency.ts';

import { withTimeout } from '../src/lib/timeout.ts';

/** Saving the SOS must not keep the emergency buttons hidden for long (no network in the mountains). */
const SOS_SAVE_TIMEOUT_MS = 10_000;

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
  // null = could not load (offline, nothing cached) — not the same as "no contact has a phone".
  const [contacts, setContacts] = useState<TrustedContact[] | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  // After the hiker confirmed SOS: did the app manage to save it? (null = no SOS attempt yet)
  const [sosAttempt, setSosAttempt] = useState<{ saved: boolean } | null>(null);
  const [confirmBack, setConfirmBack] = useState(false);
  // Only a hike that no longer exists sends the hiker home. A slow or missing network keeps this screen
  // (with the phone's copy and the SOS buttons): before, any error here left the live screen.
  const goneIfNotFound = useCallback((e: unknown) => {
    if (e instanceof ApiError && (e.code === 'NOT_FOUND' || e.code === 'NOT_SIGNED_IN')) setLost(true);
  }, []);

  // Loaded once, while there is usually still network; the real API also keeps an offline copy.
  useEffect(() => {
    api.listContacts().then(setContacts, () => {});
    api.getSession().then(setSession, () => {});
  }, []);

  useEffect(() => {
    if (!id) return;
    // The hike can be gone (e.g. after "Reset demo" in another tab):
    // go back to the start instead of loading forever.
    api.getLiveStatus(id).catch(goneIfNotFound);
    return api.subscribeLiveStatus(id, setStatus);
  }, [id]);

  // Coming back from Pilot mode: the observer may have reset the demo meanwhile.
  useFocusEffect(useCallback(() => {
    if (id) api.getLiveStatus(id).then(setStatus, goneIfNotFound);
  }, [id]));

  // Android "back" during a hike would leave the SOS screen: it stays here (the hike ends only with "I'm back safe").
  const [backHint, setBackHint] = useState(false);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setBackHint(true); return true; });
    return () => sub.remove();
  }, []));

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

  // The elevation profile, when the hike follows one of our trails (their heights ship with the app).
  const profile = useMemo(() => {
    const route = status?.hike.route ?? [];
    const trail = route.length >= 2 ? TRAILS.find((x) => sameRoute(x.route, route)) : undefined;
    return trail ? profileOf(trail.route, trail.elevations) : null;
  }, [status?.hike.route]);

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
  const sosActive = ev.reasons.includes('MANUAL_SOS');
  const smsBody = (reason: SmsReason) => buildBackupSms({
    reason,
    hikerName: hikerName(session),
    destination: hike.destination,
    plannedReturnAt: hike.plannedReturnAt,
    minutesLate: ev.minutesToReturn,
    lastFix: status.track.at(-1) ?? null,
    lang,
  });
  const backupReason = backupSmsReason({ sosActive: false, minutesLate: ev.minutesToReturn, offline: network === 'OFFLINE' });

  // SOS: save it first (incident + queued alert), THEN show the call / SMS buttons, even if saving failed.
  async function confirmAndSendSos() {
    setBusy(true);
    setError(null);
    logPilot('SOS_CONFIRM');
    let saved = false;
    try {
      await withTimeout(api.sendSos(hike.id), SOS_SAVE_TIMEOUT_MS);
      saved = true;
    } catch (e) {
      if (e instanceof ApiError) setError(apiErrorText(t, e));
    } finally {
      setBusy(false);
      setConfirmSos(false);
      setSosAttempt({ saved });
    }
  }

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

      <View style={{ backgroundColor: level.color, borderRadius: 14, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.cream, fontSize: 22, fontWeight: '700' }}>{level.label} · {ev.score}/100</Text>
          <Text style={{ color: colors.cream, fontSize: 16, marginTop: 4 }}>{where} · {gps}</Text>
          <Text style={{ color: colors.cream, fontSize: 16 }}>{t.live.returnLine(back)}</Text>
        </View>
        <ScoreRing score={ev.score} />
      </View>

      {backHint && <Card tone="warn"><Body>{t.live.backBlocked}</Body></Card>}

      <Card>
        <HikeTimeline startedAt={hike.startedAt} plannedReturnAt={hike.plannedReturnAt} now={ev.evaluatedAt}
          etaAt={ev.routeProgress?.etaAt ?? null} />
      </Card>

      {map && <RouteMap height={230} route={hike.route} track={map.track} position={map.position} language={lang} title={hike.destination} />}
      {map?.caption && <Body muted>{map.caption}</Body>}
      {/* GPS went quiet during an active hike: the most common cause on Android is battery saving. */}
      {ev.gps !== 'FRESH' && !sosActive && <BatteryTip lost />}
      {hike.route.length < 2 && <Body muted>{t.live.noRoute}</Body>}

      {/* Why the score is what it is: each signal and its points (from the engine itself). */}
      <Card tone={ev.reasons.length > 0 ? 'warn' : undefined}>
        <Body>{ev.reasons.length > 0 ? t.live.why : t.live.signals}</Body>
        <RiskFlow evaluation={ev} />
        <RiskBreakdown evaluation={ev} />
        {series.length > 2 && <Text style={{ fontSize: 13, fontWeight: '700', color: colors.text, marginTop: 4 }}>{t.live.riskDuring}</Text>}
        {series.length > 2 && <RiskChart series={series} plannedReturnAt={hike.plannedReturnAt} />}
      </Card>

      {network === 'OFFLINE' && (
        <Card tone="warn"><Body>{t.live.offline(queuedEvents)}</Body></Card>
      )}

      {/* Backup channel when the app alone may not be enough: late, or no internet. Never "notified" (rule 4). */}
      {!sosActive && !sosAttempt && backupReason && (
        <Card tone="warn"><BackupSms contacts={contacts} smsBody={smsBody(backupReason)} /></Card>
      )}

      {incident && incident.status === 'OPEN' && (
        <Card tone={incident.delivery === 'CONTACT_NOTIFIED' ? 'ok' : 'danger'}>
          <Body>{t.live.alertTitle}</Body>
          <Body muted>{t.delivery[incident.delivery]}</Body>
          {incident.delivery !== 'CONTACT_NOTIFIED' && contacts !== null && contacts.length > 0 && !contacts.some((c) => c.telegramConnected) && (
            <Body>{t.live.noTelegram}</Body>
          )}
          <Button title={t.live.preview} variant="secondary"
            onPress={() => router.push({ pathname: '/contact-preview', params: { id: hike.id } })} />
        </Card>
      )}

      <ErrorText message={error} />

      {/* Safety rule 5: SOS always asks first. */}
      {sosActive || sosAttempt ? (
        <Card tone="danger">
          <Body>{status.sosPending ? (network === 'OFFLINE' ? t.emergency.sosQueued : t.emergency.sosSending)
            : sosActive || sosAttempt?.saved ? t.live.sosActive : t.emergency.sosNotSaved}</Body>
          <Text style={{ fontSize: 20, fontWeight: '700', color: colors.text }}>{t.emergency.title}</Text>
          <EmergencyActions contacts={contacts} smsBody={smsBody('SOS')} />
          {!sosActive && !sosAttempt?.saved && (
            <Button title={t.live.sosYes} variant="secondary" busy={busy} onPress={confirmAndSendSos} />
          )}
        </Card>
      ) : confirmSos ? (
        <Card tone="danger">
          <Body>{t.live.sosConfirm}</Body>
          <Body muted>{t.live.sosNo112}</Body>
          <Button title={t.live.sosYes} variant="danger" busy={busy} onPress={confirmAndSendSos} />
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

      {/* Ending the hike stops GPS and the watching: one accidental tap must not do that. */}
      {confirmBack ? (
        <Card tone="ok">
          <Body>{t.live.backSafeConfirm}</Body>
          <Button title={t.live.backSafeYes} busy={busy}
            onPress={() => act(async () => {
              await api.finishHike(hike.id);
              logPilot('BACK_SAFE');
              if (api === mockApi) mockControls.setScenario('WALKING');
              // Go back to the existing home screen instead of stacking a second copy of it.
              if (router.canDismiss()) router.dismissAll(); else router.replace('/');
            })} />
          <Button title={t.common.cancel} variant="secondary" onPress={() => setConfirmBack(false)} />
        </Card>
      ) : (
        <Button title={t.live.backSafe} busy={busy} onPress={() => setConfirmBack(true)} />
      )}

      {/* Trail instruments: progress, pace, altitude… from the same data the risk engine uses. */}
      <Card>
        <HikeStats evaluation={ev} track={status.track} profile={profile} />
      </Card>

      {profile && (
        <Card>
          <Text style={{ fontSize: 13, fontWeight: '800', letterSpacing: 1.2, color: colors.muted }}>{t.stats.profileTitle.toUpperCase()}</Text>
          <ElevationProfile profile={profile} marker={ev.routeProgress
            ? { d: ev.routeProgress.alongM, fresh: ev.gps === 'FRESH', label: t.stats.you }
            : null} />
        </Card>
      )}

      <Body muted>{t.common.no112Short}</Body>
      <Credits />

    </Screen>
  );
}
