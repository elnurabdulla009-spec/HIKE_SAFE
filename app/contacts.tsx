import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, Share, Text, View } from 'react-native';
import { api, ApiError, type TrustedContact } from '../src/data/index.ts';
import { mockApi, mockControls } from '../src/data/mockApi.ts';
import { Body, Button, Card, ErrorText, Field, Screen, Title, colors } from '../src/components/ui.tsx';
import { useSignedIn } from '../src/components/useSignedIn.ts';
import { formatKzPhoneInput, isKzPhone } from '../src/domain/phone.ts';
import { apiErrorText, useI18n, type Strings } from '../src/i18n/index.ts';

/** The invitation the hiker sends to the contact (WhatsApp, SMS, Telegram… whatever they use). */
async function sendTelegramLink(c: TrustedContact, t: Strings) {
  if (!c.telegramLink) return;
  const message = t.contacts.tgInvite(c.name, c.telegramLink);
  try {
    await Share.share({ message });
  } catch {
    // No share sheet (e.g. a desktop browser): open Telegram's own share page instead.
    Linking.openURL(`https://t.me/share/url?url=${encodeURIComponent(c.telegramLink)}&text=${encodeURIComponent(message)}`).catch(() => {});
  }
}

function TelegramStatus({ contact: c, onChange }: { contact: TrustedContact; onChange: () => void }) {
  const { t } = useI18n();
  if (c.telegramConnected) {
    return <Text style={{ color: colors.green, fontWeight: '700', fontSize: 15 }}>{t.contacts.tgConnected(c.name)}</Text>;
  }
  return (
    <View style={{ gap: 8 }}>
      <Body muted>{t.contacts.tgWaiting(c.name)}</Body>
      {c.telegramLink ? (
        <Button title={t.contacts.tgSend(c.name)} variant="secondary" onPress={() => sendTelegramLink(c, t)} />
      ) : api === mockApi ? (
        <Button title={t.contacts.tgDemo(c.name)} variant="secondary"
          onPress={() => { mockControls.connectTelegram(c.id); onChange(); }} />
      ) : (
        <Body muted>{t.contacts.tgNoBot}</Body>
      )}
    </View>
  );
}

export default function Contacts() {
  const signedIn = useSignedIn();
  const { t } = useI18n();
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('+7');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = () => api.listContacts().then(setContacts, () => {});
  useEffect(() => { if (signedIn) reload(); }, [signedIn]);

  async function add() {
    if (!isKzPhone(phone)) {
      setError(t.contacts.phoneInvalid);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.addContact({ name, phone });
      setName('');
      setPhone('+7');
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? apiErrorText(t, e) : t.contacts.saveError);
    } finally {
      setBusy(false);
    }
  }

  if (signedIn === false) return <Redirect href="/sign-in" />;
  if (signedIn === null) return <Screen><Body muted>{t.common.loading}</Body></Screen>;

  return (
    <Screen>
      <Title>{t.contacts.title}</Title>
      <Body muted>{t.contacts.intro}</Body>

      {contacts.map((c) => (
        <Card key={c.id} tone="ok">
          <Body>{c.name}</Body>
          <Body muted>{c.phone}</Body>
          <TelegramStatus contact={c} onChange={reload} />
          <Button title={t.contacts.remove} variant="secondary" onPress={async () => { await api.removeContact(c.id); reload(); }} />
        </Card>
      ))}

      <View style={{ gap: 12 }}>
        <Field label={t.contacts.name} value={name} onChangeText={setName} placeholder={t.contacts.namePlaceholder} />
        <Field label={t.contacts.phone} value={phone}
          onChangeText={(v) => setPhone(formatKzPhoneInput(v))} placeholder="+77011234567" keyboardType="phone-pad" />
        <ErrorText message={error} />
        <Button title={t.contacts.save} busy={busy} onPress={add} />
      </View>
    </Screen>
  );
}
