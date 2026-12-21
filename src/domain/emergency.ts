// Emergency actions on the hiker's own phone: call 112, call the contact, backup SMS.
// Pure TypeScript (no React, no Expo) so the wording and the numbers are unit-tested.
//
// The app NEVER calls or texts by itself. These helpers only build what the phone's dialer
// (`tel:`) and Messages app get pre-filled with; the hiker taps Call / Send.
//
// RULE 01: a position is always "last known at HH:MM", never "here now" and never "stopped".
// RULE 04: an SMS the hiker opened is not a confirmed delivery. The app can never know if it
//          was sent, so it never shows "contact notified" for an SMS.
import type { LatLng } from './types.ts';

/** Kazakhstan's single emergency number (police, fire, ambulance, rescue). */
export const EMERGENCY_NUMBER = '112';

export type EmergencyLang = 'en' | 'ru' | 'kk';

/** Why the hiker sends the backup SMS. */
export type SmsReason = 'SOS' | 'LATE' | 'OFFLINE';

export interface LastFix extends LatLng {
  /** Epoch ms of the fix. */
  timestamp: number;
  /** Metres, or null if the phone did not say. */
  accuracy: number | null;
}

export interface BackupSmsInput {
  reason: SmsReason;
  /**
   * Who is writing ("who" for the contact, in case they did not save the hiker's number).
   * Same name the Telegram alert uses: profile name, else the email's first part. null = none.
   */
  hikerName: string | null;
  destination: string;
  plannedReturnAt: number;
  /** Minutes after the planned return (> 0 = late). */
  minutesLate: number;
  /** The last usable GPS fix, or null when the phone never had one. */
  lastFix: LastFix | null;
  lang: EmergencyLang;
  /** Formats a clock time; injectable so tests do not depend on the time zone. */
  formatTime?: (ms: number) => string;
}

/**
 * Short map link for an SMS (every character counts: Cyrillic segments hold 70). Opens the map app
 * on the contact's phone with a pin. Always labelled as the LAST KNOWN position, with its time.
 */
export function smsMapLink(p: LatLng): string {
  return `https://maps.google.com/?q=${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
}

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * `tel:` / `sms:` address for a phone number: keeps a leading + and the digits only.
 * Returns null when nothing dialable is left (the UI then hides the button).
 */
export function dialable(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 3) return null;
  return (trimmed.startsWith('+') ? '+' : '') + digits;
}

/** URL that opens the dialer with the number filled in. The hiker still has to tap Call. */
export function telUrl(phone: string): string | null {
  const n = dialable(phone);
  return n ? `tel:${n}` : null;
}

/**
 * URL that opens Messages with the number and text filled in (fallback when expo-sms is not
 * available). Android reads `?body=`.
 */
export function smsUrl(phone: string, body: string): string | null {
  const n = dialable(phone);
  return n ? `sms:${n}?body=${encodeURIComponent(body)}` : null;
}

interface SmsWords {
  head: Record<SmsReason, string>;
  /** The head with the hiker's name, e.g. "HIKE SAFE SOS from Elnur: I need help." */
  named: (reason: SmsReason, name: string) => string;
  hike: (dest: string) => string;
  planned: (time: string) => string;
  late: (dur: string) => string;
  noNet: string;
  position: (time: string, acc: string) => string;
  accuracy: (m: number) => string;
  noPosition: string;
  ask: string;
  h: string;
  min: string;
}

const WORDS: Record<EmergencyLang, SmsWords> = {
  en: {
    head: { SOS: 'HIKE SAFE SOS: I need help.', LATE: 'HIKE SAFE: I am late.', OFFLINE: 'HIKE SAFE: I have no internet.' },
    named: (r, n) => ({ SOS: `HIKE SAFE SOS from ${n}: I need help.`, LATE: `HIKE SAFE, ${n}: I am late.`, OFFLINE: `HIKE SAFE, ${n}: I have no internet.` })[r],
    hike: (d) => `Hike: ${d}.`,
    planned: (t) => `Planned return ${t}.`,
    late: (d) => `Now ${d} late.`,
    noNet: 'App alerts may not reach you.',
    position: (t, acc) => `Last known position at ${t}${acc}:`,
    accuracy: (m) => ` (±${m} m)`,
    noPosition: 'Position unknown (no GPS fix).',
    ask: 'Call me. If I do not answer, call 112.',
    h: 'h',
    min: 'min',
  },
  ru: {
    head: { SOS: 'HIKE SAFE SOS: мне нужна помощь.', LATE: 'HIKE SAFE: я опаздываю.', OFFLINE: 'HIKE SAFE: у меня нет интернета.' },
    named: (r, n) => ({ SOS: `HIKE SAFE SOS от ${n}: мне нужна помощь.`, LATE: `HIKE SAFE, ${n}: я опаздываю.`, OFFLINE: `HIKE SAFE, ${n}: у меня нет интернета.` })[r],
    hike: (d) => `Маршрут: ${d}.`,
    planned: (t) => `Планировал(а) вернуться в ${t}.`,
    late: (d) => `Опаздываю на ${d}.`,
    noNet: 'Уведомления из приложения могут не дойти.',
    position: (t, acc) => `Последнее известное место в ${t}${acc}:`,
    accuracy: (m) => ` (±${m} м)`,
    noPosition: 'Местоположение неизвестно (нет GPS).',
    ask: 'Позвони мне. Если не отвечу, звони 112.',
    h: 'ч',
    min: 'мин',
  },
  kk: {
    head: { SOS: 'HIKE SAFE SOS: маған көмек керек.', LATE: 'HIKE SAFE: мен кешігіп жатырмын.', OFFLINE: 'HIKE SAFE: менде интернет жоқ.' },
    named: (r, n) => ({ SOS: `HIKE SAFE SOS (${n}): маған көмек керек.`, LATE: `HIKE SAFE, ${n}: мен кешігіп жатырмын.`, OFFLINE: `HIKE SAFE, ${n}: менде интернет жоқ.` })[r],
    hike: (d) => `Маршрут: ${d}.`,
    planned: (t) => `${t}-де оралуды жоспарладым.`,
    late: (d) => `${d} кешіктім.`,
    noNet: 'Қосымшадан хабар жетпеуі мүмкін.',
    position: (t, acc) => `Соңғы белгілі орным ${t}${acc}:`,
    accuracy: (m) => ` (±${m} м)`,
    noPosition: 'Орным белгісіз (GPS жоқ).',
    ask: 'Маған қоңырау шал. Жауап бермесем, 112-ге қоңырау шал.',
    h: 'сағ',
    min: 'мин',
  },
};

function duration(w: SmsWords, minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  return m >= 60 ? `${Math.floor(m / 60)} ${w.h} ${m % 60} ${w.min}` : `${m} ${w.min}`;
}

/**
 * The backup SMS the hiker sends from their own phone (first person: the contact sees the
 * hiker's number as the sender). Short on purpose: Cyrillic SMS segments hold only 70 characters.
 */
export function buildBackupSms(i: BackupSmsInput): string {
  const w = WORDS[i.lang];
  const t = i.formatTime ?? clock;
  const name = i.hikerName?.trim();
  const head = name ? w.named(i.reason, name) : w.head[i.reason];
  // Line breaks instead of spaces: same length (no extra SMS segments), much easier to read.
  // No emoji here: in an English SMS one emoji would halve the characters per segment.
  const facts: string[] = [w.hike(i.destination), w.planned(t(i.plannedReturnAt))];
  if (i.minutesLate > 0) facts.push(w.late(duration(w, i.minutesLate)));
  const lines: string[] = [head, facts.join(' ')];
  if (i.reason === 'OFFLINE') lines.push(w.noNet);
  lines.push(w.ask);
  if (i.lastFix) {
    // The map link goes last, on its own line: tappable and never in the middle of a sentence.
    const acc = i.lastFix.accuracy !== null ? w.accuracy(Math.round(i.lastFix.accuracy)) : '';
    lines.push(w.position(t(i.lastFix.timestamp), acc), smsMapLink(i.lastFix));
  } else {
    lines.push(w.noPosition);
  }
  return lines.join('\n');
}

/**
 * When the live screen offers the backup SMS outside SOS: the hiker is late, or the phone has
 * no internet (so the server and Telegram may not hear from it). SOS shows it in its own panel.
 */
export function backupSmsReason(i: { sosActive: boolean; minutesLate: number; offline: boolean }): SmsReason | null {
  if (i.sosActive) return 'SOS';
  if (i.minutesLate > 0) return 'LATE';
  if (i.offline) return 'OFFLINE';
  return null;
}
