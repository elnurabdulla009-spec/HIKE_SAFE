import { Redirect, router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { api, ApiError, type Session, type TrustedContact } from '../src/data/index.ts';
import { hikerName } from '../src/components/hikerName.ts';
import type { Hike } from '../src/domain/types.ts';
import { Body, Button, Card, ErrorText, Screen, StatusLine, Title, colors } from '../src/components/ui.tsx';
import { mockApi, mockControls } from '../src/data/mockApi.ts';
import { usePilot } from '../src/pilot/usePilot.ts';
import { LanguagePicker } from '../src/components/LanguagePicker.tsx';
import { useI18n } from '../src/i18n/index.ts';

// Home: decides where the user should be, and shows the next step.
// Never stuck on a spinner: anything that cannot be loaded (no network) shows a message and "Try again".
export default function Home() {
  const pilot = usePilot();
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [past, setPast] = useState<Hike[]>([]);
  const [unsent, setUnsent] = useState<{ hikeId: string; destination: string }[]>([]);
  const [goTo, setGoTo] = useState<Href | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [attempt, setAttempt] = useState(0);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      (async () => {
        try {
          const session = await api.getSession();
          if (!session) { if (alive) setGoTo('/welcome'); return; }
          if (alive) setSession(session);
          // An active hike always wins: its live screen (SOS) must open even without network.
          const active = await api.getActiveHike();
          if (active) { if (alive) setGoTo({ pathname: '/live', params: { id: active.id } }); return; }
          const [c, p, u] = await Promise.all([
            api.listContacts(),
            api.listPastHikes().catch(() => [] as Hike[]),
            api.pendingBackSafe().catch(() => []),
          ]);
          if (alive) { setContacts(c); setPast(p); setUnsent(u); setFailed(false); setLoading(false); }
        } catch (e) {
          if (!alive) return;
          if (e instanceof ApiError && e.code === 'NOT_SIGNED_IN') { setGoTo('/welcome'); return; }
          setFailed(true);
          setLoading(false);
        }
      })();
      return () => { alive = false; };
    }, [attempt]),
  );

  // Redirect as a component: navigating from an effect on first load leaves a blank page on web.
  if (goTo) return <Redirect href={goTo} />;

  if (loading) {
    return <View style={{ flex: 1, justifyContent: 'center', backgroundColor: colors.cream }}><ActivityIndicator color={colors.forest} /></View>;
  }

  if (failed) {
    return (
      <Screen>
        <Title>{t.home.title}</Title>
        <Card tone="warn">
          <ErrorText message={t.common.offlineRetry} />
          <Button title={t.common.tryAgain} onPress={() => { setLoading(true); setAttempt((a) => a + 1); }} />
        </Card>
        <LanguagePicker />
      </Screen>
    );
  }

  const hasContact = contacts.length > 0;
  const tgMissing = contacts.filter((c) => !c.telegramConnected);
  const completed = past.filter((h) => h.status === 'COMPLETED').length;
  return (
    <Screen>
      <Title>{t.home.title}</Title>

      {unsent.map((u) => (
        <Card key={u.hikeId} tone="warn"><Body>{t.home.backSafePending(u.destination)}</Body></Card>
      ))}

      <Card tone={!hasContact ? 'warn' : tgMissing.length > 0 ? 'warn' : 'ok'}>
        <Text style={stepTitle}>{t.home.step1}</Text>
        {!hasContact && <Body>{t.home.contactMissing}</Body>}
        {hasContact && <Body>{t.home.contactOk(contacts.map((c) => c.name).join(', '))}</Body>}
        {contacts.map((c) => (
          <StatusLine key={c.id} ok={c.telegramConnected} text={c.telegramConnected ? t.home.tgOk(c.name) : t.home.tgOff(c.name)} />
        ))}
        {hasContact && (
          <StatusLine ok={!!session?.displayName}
            text={session?.displayName ? t.home.nameOk(hikerName(session) ?? '') : t.home.nameMissing} />
        )}
        <Button
          title={!hasContact ? t.home.addContact : tgMissing.length > 0 ? t.home.connectTelegram : t.home.manageContacts}
          variant={!hasContact || tgMissing.length > 0 ? 'primary' : 'secondary'}
          onPress={() => router.push('/contacts')}
        />
      </Card>

      <Card>
        <Text style={stepTitle}>{t.home.step2Title}</Text>
        <Body>{t.home.step2}</Body>
        <Button title={t.home.planHike} disabled={!hasContact} onPress={() => router.push('/plan')} />
      </Card>

      {past.length > 0 && (
        <Card>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <Text style={stepTitle}>{t.home.pastHikes}</Text>
            <Text style={{ color: colors.muted, fontSize: 13 }}>{t.home.hikesDone(completed)}</Text>
          </View>
          {past.slice(0, 8).map((h) => (
            <View key={h.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: h.status === 'COMPLETED' ? colors.green : colors.muted }} />
              <Text style={{ flex: 1, color: colors.text, fontSize: 15 }} numberOfLines={1}>{h.destination}</Text>
              <Text style={{ color: colors.muted, fontSize: 13 }}>
                {new Date(h.startedAt).toLocaleDateString()} · {h.status === 'COMPLETED' ? t.home.backSafe : t.home.cancelled}
              </Text>
            </View>
          ))}
        </Card>
      )}

      <Body muted>{t.common.no112}</Body>
      <LanguagePicker />
      <Button title={t.home.signOut} variant="secondary" onPress={async () => {
        await api.signOut().catch(() => {});
        router.replace('/welcome');
      }} />

      {/* Observer only (turned on in Pilot mode). Pilot logs are kept. */}
      {api === mockApi && pilot.showDemoPanel && (
        <Card>
          <Body>{t.home.resetText}</Body>
          <Button title={t.home.reset} variant="secondary" onPress={() => { mockControls.reset(); router.replace('/welcome'); }} />
        </Card>
      )}
    </Screen>
  );
}

const stepTitle = { fontSize: 13, fontWeight: '800' as const, letterSpacing: 0.8, color: colors.muted, textTransform: 'uppercase' as const };
