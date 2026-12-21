import { Redirect, router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { api, ApiError } from '../src/data/index.ts';
import { mockApi } from '../src/data/mockApi.ts';
import { fetchElevations } from '../src/data/openMeteo.ts';
import { trailLabel, TRAILS } from '../src/data/trails.ts';
import { profileOf, resampleRoute, smooth, type Profile } from '../src/domain/elevation.ts';
import { difficultyFor, estimateRoundTripHours, pickReturnOption, routeLengthM } from '../src/domain/route.ts';
import type { LatLng } from '../src/domain/types.ts';
import { ElevationProfile } from '../src/components/ElevationProfile.tsx';
import { Credits, RouteMap } from '../src/components/map/RouteMap.tsx';
import { Body, Button, Card, Chip, DifficultyBadge, ErrorText, FactTiles, Field, Screen, Title, colors } from '../src/components/ui.tsx';
import { useSignedIn } from '../src/components/useSignedIn.ts';
import { WeatherCard } from '../src/components/WeatherCard.tsx';
import { BatteryTip } from '../src/components/BatteryTip.tsx';
import { apiErrorText, distanceText, useI18n } from '../src/i18n/index.ts';
import { finishTaskIfRunning } from '../src/pilot/pilotLog.ts';

const DURATIONS = [2, 4, 6, 8]; // hours from now
const MAP_TRAILS = TRAILS.map((t) => ({ id: t.id, route: t.route }));

type RouteMode = { kind: 'none' } | { kind: 'trail'; id: string } | { kind: 'draw' };

export default function Plan() {
  const signedIn = useSignedIn();
  const { t, lang } = useI18n();
  const [destination, setDestination] = useState('');
  const [mode, setMode] = useState<RouteMode>({ kind: 'none' });
  const [drawn, setDrawn] = useState<LatLng[]>([]);
  const [drawnProfile, setDrawnProfile] = useState<{ profile: Profile; points: LatLng[] } | null>(null);
  const [hours, setHours] = useState<number | null>(4);
  const [hoursPicked, setHoursPicked] = useState(false); // the user chose a time → stop suggesting
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trail = mode.kind === 'trail' ? TRAILS.find((x) => x.id === mode.id) ?? null : null;
  const route = useMemo<LatLng[]>(
    () => (trail ? trail.route : mode.kind === 'draw' && drawn.length >= 2 ? drawn : []),
    [trail, mode.kind, drawn],
  );
  const mapRoute = mode.kind === 'draw' ? drawn : route; // show the first tapped point too
  const lengthM = routeLengthM(route);

  // Elevation: stored for the ready-made trails, fetched (Open-Meteo) for a drawn route.
  const profile = trail ? profileOf(trail.route, trail.elevations) : mode.kind === 'draw' ? drawnProfile?.profile ?? null : null;
  const profilePoints = trail ? trail.route : drawnProfile?.points ?? [];
  const ascent = trail ? trail.ascentM : profile?.ascentM ?? null;
  const estimate = route.length >= 2 ? estimateRoundTripHours(lengthM, ascent) : null;
  const top = profile ? profile.points.reduce((best, p, i) => (p.e > profile.points[best].e ? i : best), 0) : null;

  const returnAt = hours ? Date.now() + hours * 3_600_000 : null;
  const label = trail ? trailLabel(trail, lang) : null;

  function suggestTime(estimateHours: number) {
    if (!hoursPicked) setHours(pickReturnOption(DURATIONS, estimateHours));
  }

  function pickTrail(id: string) {
    const x = TRAILS.find((tr) => tr.id === id);
    if (!x) return;
    setMode({ kind: 'trail', id });
    setDestination(trailLabel(x, lang).name);
    suggestTime(estimateRoundTripHours(routeLengthM(x.route), x.ascentM));
  }

  function startDrawing() {
    setMode({ kind: 'draw' });
    if (TRAILS.some((x) => [x.name, x.nameRu, x.nameKk].includes(destination))) setDestination('');
  }

  function addPoint(p: LatLng) {
    // Functional update: quick taps must not lose points.
    setDrawn((prev) => [...prev, p]);
  }

  // A drawn route: fetch its elevations (after a short pause in tapping), then suggest a return time.
  useEffect(() => {
    if (mode.kind !== 'draw' || drawn.length < 2) { setDrawnProfile(null); return; }
    suggestTime(estimateRoundTripHours(routeLengthM(drawn), null));
    let alive = true;
    const timer = setTimeout(() => {
      const points = resampleRoute(drawn, Math.min(80, Math.max(10, Math.round(routeLengthM(drawn) / 100))));
      fetchElevations(points).then((elev) => {
        if (!alive) return;
        const p = profileOf(points, smooth(elev));
        setDrawnProfile(p ? { profile: p, points } : null);
        if (p) suggestTime(estimateRoundTripHours(p.lengthM, p.ascentM));
      }, () => alive && setDrawnProfile(null));
    }, 700);
    return () => { alive = false; clearTimeout(timer); };
  }, [drawn, mode.kind]);

  async function start() {
    setError(null);
    if (!returnAt) { setError(t.plan.chooseTime); return; }
    setBusy(true);
    // The server writes the contact's alert in the hiker's app language (best effort, never blocks the start).
    api.updateProfile({ lang }).catch(() => {});
    try {
      const hike = await api.startHike({ destination, route, plannedReturnAt: returnAt });
      finishTaskIfRunning('A'); // Pilot Task A "plan a hike" is done when the hike starts.
      router.replace({ pathname: '/live', params: { id: hike.id } });
    } catch (e) {
      setError(e instanceof ApiError ? apiErrorText(t, e) : t.plan.startError);
    } finally {
      setBusy(false);
    }
  }

  if (signedIn === false) return <Redirect href="/sign-in" />;
  if (signedIn === null) return <Screen><Body muted>{t.common.loading}</Body></Screen>;

  return (
    <Screen>
      <Title>{t.plan.title}</Title>

      <RouteMap
        trails={MAP_TRAILS}
        route={mapRoute}
        drawing={mode.kind === 'draw'}
        language={lang}
        onTrailPress={pickTrail}
        onMapPress={addPoint}
        title={t.plan.title}
      />

      <Body>{t.plan.pick}</Body>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {TRAILS.map((x) => (
          <Chip key={x.id} label={trailLabel(x, lang).name} selected={trail?.id === x.id} onPress={() => pickTrail(x.id)} />
        ))}
        <Chip label={t.plan.drawOwn} selected={mode.kind === 'draw'} onPress={startDrawing} />
      </View>

      {trail && label && estimate !== null && (
        <Card>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text style={{ flex: 1, fontSize: 19, fontWeight: '800', color: colors.text }}>{label.name}</Text>
            <DifficultyBadge level={difficultyFor(estimate, trail.ascentM)} text={t.plan.difficulty[difficultyFor(estimate, trail.ascentM)]} />
          </View>
          <FactTiles items={[
            { label: t.plan.tileDistance, value: distanceText(t, lengthM), note: t.plan.tileOneWay },
            { label: t.plan.tileClimb, value: `↑ ${trail.ascentM} ${t.common.m}`, note: t.plan.tileOneWay },
            { label: t.plan.tileTop, value: `▲ ${trail.highestM} ${t.common.m}` },
            { label: t.plan.tileTime, value: `≈ ${estimate} ${t.common.h}`, note: t.plan.tileEstimate },
          ]} />
          <Body muted>{t.plan.start(label.from)}</Body>
          <Body muted>{t.plan.usual(estimate)}</Body>
        </Card>
      )}

      {mode.kind === 'draw' && (
        <Card>
          <Body>
            {drawn.length === 0 ? t.plan.draw0 : drawn.length === 1 ? t.plan.draw1 : t.plan.drawn(distanceText(t, lengthM), drawn.length)}
          </Body>
          {estimate !== null && <Body muted>{profile ? t.plan.usual(estimate) : t.plan.drawnEstimate(estimate)}</Body>}
          {drawn.length > 0 && (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Chip label={t.plan.undo} onPress={() => setDrawn(drawn.slice(0, -1))} />
              <Chip label={t.plan.clear} onPress={() => setDrawn([])} />
            </View>
          )}
        </Card>
      )}

      {profile && (
        <Card>
          <Text style={{ fontSize: 13, fontWeight: '800', letterSpacing: 1.2, color: colors.muted }}>{t.profile.title.toUpperCase()}</Text>
          <ElevationProfile profile={profile} />
        </Card>
      )}

      {profile && top !== null && profilePoints[top] && returnAt && (
        <WeatherCard point={profilePoints[top]} elevationM={profile.topM} from={Date.now()} to={returnAt} />
      )}

      <Field
        label={mode.kind === 'draw' ? t.plan.nameRoute : t.plan.whereGoing}
        value={destination}
        onChangeText={setDestination}
        placeholder={t.plan.destPlaceholder}
      />

      {route.length < 2 && destination.trim() !== '' && <Body muted>{t.plan.noRoute}</Body>}

      <Body>{t.plan.whenBack}</Body>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {DURATIONS.map((h) => (
          <Chip key={h} label={t.plan.inHours(h)} selected={hours === h} onPress={() => { setHours(h); setHoursPicked(true); }} />
        ))}
      </View>
      {returnAt && (
        <Body muted>{t.plan.plannedReturn(new Date(returnAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</Body>
      )}
      {estimate !== null && hours !== null && hours < estimate && <Body muted>{t.plan.tooShort}</Body>}

      {/* Real app on Android: explain the "Allow all the time" step BEFORE the system asks. */}
      {api !== mockApi && Platform.OS === 'android' && <Body muted>{t.tracking.permissionNote}</Body>}
      <BatteryTip />
      <ErrorText message={error} />
      <Button title={t.plan.startHike} busy={busy} onPress={start} />

      <Body muted>{t.plan.planningOnly}</Body>
      <Credits />
    </Screen>
  );
}
