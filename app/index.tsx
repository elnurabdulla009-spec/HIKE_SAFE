import { Redirect, router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { api, type TrustedContact } from '../src/data/index.ts';
import type { Hike } from '../src/domain/types.ts';
import { Body, Button, Card, Screen, Title, colors } from '../src/components/ui.tsx';
import { mockApi, mockControls } from '../src/data/mockApi.ts';
import { usePilot } from '../src/pilot/usePilot.ts';
import { LanguagePicker } from '../src/components/LanguagePicker.tsx';
import { useI18n } from '../src/i18n/index.ts';

// Home: decides where the user should be, and shows the next step.
export default function Home() {
  const pilot = usePilot();
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [past, setPast] = useState<Hike[]>([]);
  const [unsent, setUnsent] = useState<{ hikeId: string; destination: string }[]>([]);
  const [goTo, setGoTo] = useState<Href | null>(null);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      (async () => {
        const session = await api.getSession();
        if (!session) { if (alive) setGoTo('/welcome'); return; }
        const active = await api.getActiveHike();
        if (active) { if (alive) setGoTo({ pathname: '/live', params: { id: active.id } }); return; }
        const [c, p, u] = await Promise.all([api.listContacts(), api.listPastHikes(), api.pendingBackSafe().catch(() => [])]);
        if (alive) { setContacts(c); setPast(p); setUnsent(u); setLoading(false); }
      })();
      return () => { alive = false; };
    }, []),
  );

  // Redirect as a component: navigating from an effect on first load leaves a blank page on web.
  if (goTo) return <Redirect href={goTo} />;

  if (loading) {
    return <View style={{ flex: 1, justifyContent: 'center', backgroundColor: colors.cream }}><ActivityIndicator color={colors.forest} /></View>;
  }

  const hasContact = contacts.length > 0;
  return (
    <Screen>
      <Title>{t.home.title}</Title>

      {unsent.map((u) => (
        <Card key={u.hikeId} tone="warn"><Body>{t.home.backSafePending(u.destination)}</Body></Card>
      ))}

      <Card tone={hasContact ? 'ok' : 'warn'}>
        <Body>{hasContact ? t.home.contactOk(contacts.map((c) => c.name).join(', ')) : t.home.contactMissing}</Body>
        <Button title={hasContact ? t.home.manageContacts : t.home.addContact} variant={hasContact ? 'secondary' : 'primary'}
          onPress={() => router.push('/contacts')} />
      </Card>

      <Card>
        <Body>{t.home.step2}</Body>
        <Button title={t.home.planHike} disabled={!hasContact} onPress={() => router.push('/plan')} />
      </Card>

      {past.length > 0 && (
        <Card>
          <Body>{t.home.pastHikes}</Body>
          {past.map((h) => (
            <Body key={h.id} muted>• {h.destination} — {new Date(h.startedAt).toLocaleDateString()} ({h.status === 'COMPLETED' ? t.home.backSafe : t.home.cancelled})</Body>
          ))}
        </Card>
      )}

      <Body muted>{t.common.no112}</Body>
      <LanguagePicker />
      <Button title={t.home.signOut} variant="secondary" onPress={async () => { await api.signOut(); router.replace('/welcome'); }} />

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
