import { Redirect, router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Share, Text, View } from 'react-native';
import { api, ApiError, type TrustedContact } from '../src/data/index.ts';
import { mockApi, mockControls } from '../src/data/mockApi.ts';
import { Body, Button, Card, ErrorText, Field, Screen, StatusLine, Title, colors } from '../src/components/ui.tsx';
import { useSignedIn } from '../src/components/useSignedIn.ts';
import { formatKzPhoneInput, isKzPhone } from '../src/domain/phone.ts';
import { apiErrorText, useI18n, type Strings } from '../src/i18n/index.ts';

/** While a contact still has to tap Start, the status is re-checked this often (screen open only). */
const TG_POLL_MS = 8_000;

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

/** Numbered "how to connect" steps: the whole Telegram flow visible in one place. */
function Steps({ items }: { items: string[] }) {
  return (
    <View style={{ gap: 8 }}>
      {items.map((text, i) => (
        <View key={text} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
          <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.forest, alignItems: 'center', justifyContent: 'center', marginTop: 1 }}>
            <Text style={{ color: colors.forest, fontWeight: '800', fontSize: 12 }}>{i + 1}</Text>
          </View>
          <Text style={{ flex: 1, fontSize: 15, lineHeight: 21, color: colors.text }}>{text}</Text>
        </View>
      ))}
    </View>
  );
}

function TelegramStatus({ contact: c, onChange, checking }: { contact: TrustedContact; onChange: () => void; checking: boolean }) {
  const { t } = useI18n();
  if (c.telegramConnected) return <StatusLine ok text={t.contacts.tgConnected(c.name)} />;
  return (
    <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
      <Text style={{ fontSize: 13, fontWeight: '800', letterSpacing: 0.8, color: colors.muted }}>{t.contacts.tgTitle.toUpperCase()}</Text>
      <StatusLine ok={false} text={t.contacts.tgWaiting(c.name)} />
      {c.telegramLink ? (
        <>
          <Body>{t.contacts.tgHow(c.name)}</Body>
          <Steps items={[t.contacts.tgStep1(c.name), t.contacts.tgStep2(c.name), t.contacts.tgStep3]} />
          <Button title={t.contacts.tgSend(c.name)} onPress={() => sendTelegramLink(c, t)} />
          <Button title={checking ? t.contacts.tgChecking : t.contacts.tgCheck} variant="secondary" busy={checking} onPress={onChange} />
        </>
      ) : api === mockApi ? (
        <>
          {/* The demo has no bot: same steps, and step 2 is simulated by the button. */}
          <Body>{t.contacts.tgHow(c.name)}</Body>
          <Steps items={[t.contacts.tgStep1(c.name), t.contacts.tgStep2(c.name), t.contacts.tgStep3]} />
          <Button title={t.contacts.tgDemo(c.name)} variant="secondary"
            onPress={() => { mockControls.connectTelegram(c.id); onChange(); }} />
        </>
      ) : (
        <Body muted>{t.contacts.tgNoBot}</Body>
      )}
    </View>
  );
}

/** The hiker's own name: what contacts see in the Telegram alert and the SMS (server: profiles.display_name). */
function MyName() {
  const { t, lang } = useI18n();
  const [name, setName] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.getSession().then((s) => { if (s?.displayName) setName(s.displayName); }, () => {});
  }, []);
  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api.updateProfile({ displayName: name, lang });
      setSaved(true);
    } catch (e) {
      setError(e instanceof ApiError ? apiErrorText(t, e) : t.contacts.meError);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <Text style={{ fontSize: 13, fontWeight: '800', letterSpacing: 0.8, color: colors.muted }}>{t.contacts.meTitle.toUpperCase()}</Text>
      <Body muted>{t.contacts.meIntro}</Body>
      <Field label={t.contacts.meLabel} value={name} onChangeText={(v) => { setName(v); setSaved(false); }}
        placeholder={t.contacts.mePlaceholder} maxLength={80} autoCapitalize="words" />
      <ErrorText message={error} />
      {saved && <StatusLine ok text={t.contacts.meSaved} />}
      <Button title={t.contacts.meSave} variant="secondary" busy={busy} disabled={!name.trim()} onPress={save} />
    </Card>
  );
}

export default function Contacts() {
  const signedIn = useSignedIn();
  const { t } = useI18n();
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('+7');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const reload = useCallback(async () => {
    try {
      const list = await api.listContacts();
      if (alive.current) { setContacts(list); setLoadFailed(false); }
    } catch {
      if (alive.current) setLoadFailed(true);
    }
  }, []);
  useEffect(() => { if (signedIn) void reload(); }, [signedIn, reload]);

  // The contact taps Start on THEIR phone: keep checking while this screen is open, so it turns green by itself.
  const waiting = contacts.some((c) => !c.telegramConnected && c.telegramLink);
  useFocusEffect(useCallback(() => {
    if (!signedIn || !waiting) return;
    const timer = setInterval(() => { void reload(); }, TG_POLL_MS);
    return () => clearInterval(timer);
  }, [signedIn, waiting, reload]));

  async function checkNow() {
    setChecking(true);
    await reload();
    setChecking(false);
  }

  async function add() {
    if (!name.trim()) {
      setError(t.apiErrors['Name is required.'] ?? 'Name is required.');
      return;
    }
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

  async function remove(id: string) {
    setRemoveError(null);
    try {
      await api.removeContact(id);
      setConfirmRemove(null);
      await reload();
    } catch {
      setRemoveError(t.contacts.removeError);
    }
  }

  if (signedIn === false) return <Redirect href="/sign-in" />;
  if (signedIn === null) return <Screen><Body muted>{t.common.loading}</Body></Screen>;

  return (
    <Screen>
      <Title>{t.contacts.title}</Title>
      <MyName />
      <Body muted>{t.contacts.intro}</Body>

      {loadFailed && (
        <Card tone="warn">
          <ErrorText message={t.contacts.loadError} />
          <Button title={t.common.tryAgain} variant="secondary" onPress={() => { void reload(); }} />
        </Card>
      )}

      {contacts.map((c) => (
        <Card key={c.id} tone={c.telegramConnected ? 'ok' : 'warn'}>
          <Text style={{ fontSize: 18, fontWeight: '800', color: colors.text }}>{c.name}</Text>
          <Body muted>{c.phone}</Body>
          <TelegramStatus contact={c} onChange={checkNow} checking={checking} />
          {confirmRemove === c.id ? (
            <View style={{ gap: 8 }}>
              <Body>{t.contacts.removeConfirm(c.name)}</Body>
              <ErrorText message={removeError} />
              <Button title={t.contacts.removeYes} variant="danger" onPress={() => remove(c.id)} />
              <Button title={t.common.cancel} variant="secondary" onPress={() => { setConfirmRemove(null); setRemoveError(null); }} />
            </View>
          ) : (
            <Button title={t.contacts.remove} variant="secondary" onPress={() => setConfirmRemove(c.id)} />
          )}
        </Card>
      ))}

      {contacts.length > 0 && (
        <Button title={t.contacts.nextPlan} onPress={() => router.push('/plan')} />
      )}

      <Card>
        <View style={{ gap: 12 }}>
          <Field label={t.contacts.name} value={name} onChangeText={setName} placeholder={t.contacts.namePlaceholder} />
          <Field label={t.contacts.phone} value={phone}
            onChangeText={(v) => setPhone(formatKzPhoneInput(v))} placeholder="+77011234567" keyboardType="phone-pad" />
          <ErrorText message={error} />
          <Button title={t.contacts.save} busy={busy} variant={contacts.length > 0 ? 'secondary' : 'primary'} onPress={add} />
        </View>
      </Card>
    </Screen>
  );
}
