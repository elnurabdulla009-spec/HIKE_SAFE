// Big "Call 112" / "Call <contact>" / "SMS <contact>" buttons.
//
// The app never calls or texts by itself (no CALL_PHONE / SEND_SMS permission):
// - a call button opens the phone's dialer with the number filled in (`tel:`), the hiker taps Call;
// - the SMS button opens Messages with the number and a ready text, the hiker taps Send.
// RULE 04: the app cannot see whether the SMS was sent, so it says "check it was sent",
//          never "contact notified".
import * as SMS from 'expo-sms';
import { useState } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import type { TrustedContact } from '../data/api.ts';
import { dialable, EMERGENCY_NUMBER, smsUrl, telUrl } from '../domain/emergency.ts';
import { useI18n } from '../i18n/index.ts';
import { Body, colors } from './ui.tsx';

async function openDialer(phone: string): Promise<boolean> {
  const url = telUrl(phone);
  if (!url) return false;
  // No canOpenURL check: on Android 11+ it needs extra manifest <queries> and may say "no"
  // although the dialer opens fine. Just try, and show the number if it fails.
  try { await Linking.openURL(url); return true; } catch { return false; }
}

async function openMessages(phone: string, body: string): Promise<boolean> {
  const to = dialable(phone);
  if (!to) return false;
  try {
    if (Platform.OS !== 'web' && await SMS.isAvailableAsync()) {
      await SMS.sendSMSAsync([to], body); // opens the composer; the hiker taps Send
      return true;
    }
  } catch { /* fall back to the sms: link below */ }
  const url = smsUrl(phone, body);
  if (!url) return false;
  try { await Linking.openURL(url); return true; } catch { return false; }
}

function BigButton({ label, onPress, tone }: { label: string; onPress: () => void; tone: 'red' | 'forest' | 'outline' }) {
  const bg = tone === 'red' ? colors.red : tone === 'forest' ? colors.forest : colors.cream;
  const fg = tone === 'outline' ? colors.forest : colors.cream;
  return (
    <Pressable accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 64, borderRadius: 14, paddingHorizontal: 16, justifyContent: 'center', alignItems: 'center',
        backgroundColor: bg, opacity: pressed ? 0.8 : 1,
        borderWidth: tone === 'outline' ? 2 : 0, borderColor: colors.forest,
      })}>
      <Text style={{ color: fg, fontSize: 20, fontWeight: '700', textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );
}

/** Contacts that have a phone number the dialer can use. */
function callable(contacts: TrustedContact[]): (TrustedContact & { phone: string })[] {
  return contacts.filter((c): c is TrustedContact & { phone: string } => dialable(c.phone) !== null);
}

/** The full set after a confirmed SOS: 112, then each contact's call + SMS. */
/** contacts: null = the list could not be loaded (offline, nothing cached). 112 always works. */
export function EmergencyActions({ contacts, smsBody }: { contacts: TrustedContact[] | null; smsBody: string }) {
  const { t } = useI18n();
  const [smsOpened, setSmsOpened] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState<string | null>(null);

  const call = async (phone: string) => { setFailed((await openDialer(phone)) ? null : phone); };
  const sms = async (id: string, phone: string) => {
    if (await openMessages(phone, smsBody)) { setSmsOpened((s) => ({ ...s, [id]: true })); setFailed(null); }
    else setFailed(phone);
  };

  return (
    <View style={{ gap: 10 }}>
      <BigButton label={t.emergency.call112} tone="red" onPress={() => call(EMERGENCY_NUMBER)} />
      <Body muted>{t.emergency.dialerNote}</Body>
      {callable(contacts ?? []).map((c) => (
        <View key={c.id} style={{ gap: 10 }}>
          <BigButton label={t.emergency.callContact(c.name)} tone="forest" onPress={() => call(c.phone)} />
          <BigButton label={t.emergency.smsContact(c.name)} tone="outline" onPress={() => sms(c.id, c.phone)} />
          {smsOpened[c.id] && <Body>{t.emergency.smsOpened}</Body>}
        </View>
      ))}
      {contacts === null && <Body muted>{t.emergency.contactsUnavailable}</Body>}
      {contacts !== null && callable(contacts).length === 0 && <Body muted>{t.emergency.noPhone}</Body>}
      {failed && <Body>{t.emergency.openFailed(failed)}</Body>}
    </View>
  );
}

/** Backup only: SMS to each contact (live screen, when late or without internet). */
export function BackupSms({ contacts, smsBody }: { contacts: TrustedContact[] | null; smsBody: string }) {
  const { t } = useI18n();
  const [smsOpened, setSmsOpened] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const list = callable(contacts ?? []);
  if (list.length === 0) return null;
  return (
    <View style={{ gap: 10 }}>
      <Body>{t.emergency.backupTitle}</Body>
      {list.map((c) => (
        <View key={c.id} style={{ gap: 8 }}>
          <BigButton label={t.emergency.smsContact(c.name)} tone="outline"
            onPress={async () => {
              if (await openMessages(c.phone, smsBody)) { setSmsOpened((s) => ({ ...s, [c.id]: true })); setFailed(null); }
              else setFailed(c.phone);
            }} />
          {smsOpened[c.id] && <Body>{t.emergency.smsOpened}</Body>}
        </View>
      ))}
      <Body muted>{t.emergency.smsNote}</Body>
      {failed && <Body>{t.emergency.openFailed(failed)}</Body>}
    </View>
  );
}
