import { Redirect, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { api, type LiveStatus, type Session, type TrustedContact } from '../src/data/index.ts';
import { buildContactAlert, clockTime } from '../src/domain/contactMessage.ts';
import { useI18n } from '../src/i18n/index.ts';
import { Body, Screen, Title, colors } from '../src/components/ui.tsx';
import { useSignedIn } from '../src/components/useSignedIn.ts';
import { hikerName } from '../src/components/hikerName.ts';
import { logPilot } from '../src/pilot/pilotLog.ts';


// "What your contact sees": a PREVIEW of the alert text, built from the real hike data.
// Safety rule 4: opening this screen sends nothing and never claims delivery.
export default function ContactPreview() {
  const signedIn = useSignedIn();
  const { t, lang } = useI18n();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [contacts, setContacts] = useState<TrustedContact[] | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [lost, setLost] = useState(false);

  useEffect(() => { logPilot('PREVIEW_OPEN'); }, []);

  useEffect(() => {
    if (!signedIn || !id) return;
    api.getSession().then(setSession, () => {});
    api.listContacts().then(setContacts, () => setContacts([]));
    api.getLiveStatus(id).catch(() => setLost(true));
    return api.subscribeLiveStatus(id, setStatus);
  }, [signedIn, id]);

  if (signedIn === false || !id || lost) return <Redirect href="/" />;
  if (!status || !contacts) return <Screen><Body muted>{t.preview.loading}</Body></Screen>;

  const { hike, evaluation, incident, lastFixAt, track } = status;
  const lastFix = track.at(-1);
  // RULE 04: the banner says it is a preview, plus the REAL delivery state.
  const delivery = incident?.status === 'OPEN' ? incident.delivery : null;
  const notice = `${t.preview.notice} ${delivery === null ? t.preview.noAlert : t.preview.real(t.delivery[delivery])}`;

  return (
    <Screen>
      <View style={{ backgroundColor: colors.amber, borderRadius: 14, padding: 14, gap: 4 }}>
        <Text style={{ color: colors.cream, fontSize: 20, fontWeight: '800', letterSpacing: 1 }}>{t.preview.banner}</Text>
        <Text style={{ color: colors.cream, fontSize: 15 }}>{notice}</Text>
      </View>

      <Title>{t.preview.title}</Title>

      {contacts.length === 0 && <Body muted>{t.preview.noContact}</Body>}

      {contacts.map((c) => (
        <View key={c.id} style={{ gap: 8 }}>
          <Body muted>
            {t.preview.to(c.name)} · {c.telegramConnected ? t.preview.viaTelegram : t.preview.notConnected}
          </Body>
          {/* Looks like the chat the contact really gets from the bot (text = the real message builder). */}
          <View style={chat.phone}>
            <View style={chat.bar}>
              <View style={chat.avatar}><Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>HS</Text></View>
              <View>
                <Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>HIKE SAFE alerts</Text>
                <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 12 }}>bot</Text>
              </View>
            </View>
            <View style={chat.body}>
              <View style={chat.bubble}>
                <Text accessibilityLabel="Alert message" style={{ fontSize: 16, lineHeight: 23, color: '#1b1b1b' }}>
                  {buildContactAlert({
                    hikerName: hikerName(session) ?? 'Your hiker',
                    contactName: c.name,
                    destination: hike.destination,
                    plannedReturnAt: hike.plannedReturnAt,
                    evaluation,
                    lastFixAt,
                    lastFixPosition: lastFix ? { lat: lastFix.lat, lng: lastFix.lng } : null,
                    lang,
                  })}
                </Text>
                <Text style={chat.time}>{clockTime(evaluation.evaluatedAt)}</Text>
              </View>
              {lastFix && (
                <View style={[chat.bubble, chat.pin]}>
                  <Text style={{ fontSize: 26 }}>📍</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '700', color: '#1b1b1b' }}>{lastFix.lat.toFixed(5)}, {lastFix.lng.toFixed(5)}</Text>
                    <Text style={{ color: '#5c6157', fontSize: 13 }}>{clockTime(lastFix.timestamp)}{lastFix.accuracy != null ? ` · ±${Math.round(lastFix.accuracy)} m` : ''}</Text>
                  </View>
                </View>
              )}
            </View>
          </View>
        </View>
      ))}

      <Body muted>{t.common.no112}</Body>
    </Screen>
  );
}

const chat = StyleSheet.create({
  phone: { borderRadius: 16, overflow: 'hidden', borderWidth: 1, borderColor: colors.border },
  bar: { backgroundColor: '#517da2', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
  avatar: { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.forest, alignItems: 'center', justifyContent: 'center' },
  body: { backgroundColor: '#dfe7d6', padding: 10, gap: 6 },
  bubble: { backgroundColor: '#ffffff', borderRadius: 14, borderTopLeftRadius: 4, padding: 10, maxWidth: '92%', alignSelf: 'flex-start' },
  pin: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  time: { alignSelf: 'flex-end', fontSize: 11, color: '#8a8a80', marginTop: 4 },
});
