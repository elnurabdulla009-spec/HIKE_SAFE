// The alert text a trusted contact would receive, built from real hike data.
// Pure TypeScript (no React) so the safety wording is unit-tested.
//
// RULE 01: if GPS is not fresh, the location is UNKNOWN. Never say "stopped" / "not moving".
// RULE 04: a preview is not a delivery. Only CONTACT_NOTIFIED may say "notified".
import { osmLink } from './route.ts';
import type { DeliveryState, LatLng, RiskEvaluation } from './types.ts';

/** Language of the alert: the hiker's app language (the contact usually shares it). */
export type AlertLang = 'en' | 'ru' | 'kk';

export interface ContactAlertInput {
  hikerName: string;
  contactName: string;
  destination: string;
  plannedReturnAt: number;
  evaluation: Pick<RiskEvaluation, 'gps' | 'movement' | 'stationaryMinutes' | 'minutesToReturn' | 'reasons'>;
  /** Epoch ms of the last usable GPS fix, or null. */
  lastFixAt: number | null;
  /** Where that last usable fix was. Optional: without it the message has no map link. */
  lastFixPosition?: LatLng | null;
  /** Formats a clock time; injectable so tests do not depend on the time zone. */
  formatTime?: (ms: number) => string;
  /** Default English. */
  lang?: AlertLang;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const clockTime = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const UNITS: Record<AlertLang, { h: string; min: string }> = { en: { h: 'h', min: 'min' }, ru: { h: 'ч', min: 'мин' }, kk: { h: 'сағ', min: 'мин' } };

export function formatDuration(min: number, lang: AlertLang = 'en'): string {
  const m = Math.abs(Math.round(min));
  const u = UNITS[lang];
  return m >= 60 ? `${Math.floor(m / 60)} ${u.h} ${m % 60} ${u.min}` : `${m} ${u.min}`;
}

/** Every sentence of the alert in each language. RULE 01 wording is kept in all three (unit-tested). */
interface AlertWords {
  header: (contact: string) => string;
  late: (name: string, dest: string, time: string, dur: string) => string;
  onHike: (name: string, dest: string, time: string) => string;
  sos: (name: string) => string;
  unknownSince: (time: string) => string;
  unknownNoFix: string;
  /** Only with FRESH GPS and STATIONARY movement. */
  still: (time: string, name: string, dur: string) => string;
  moving: (time: string, name: string) => string;
  unknownTime: string;
  battery: (name: string) => string;
  todo: (name: string) => string[];
  position: (time: string) => string;
  backSafe: (name: string, dest: string, time: string) => string;
  closed: string;
  sosUpdate: (name: string) => string;
}

const WORDS: Record<AlertLang, AlertWords> = {
  en: {
    header: (c) => `🚨 HIKE SAFE alert for ${c}`,
    late: (n, d, t, dur) => `${n} planned to return from ${d} by ${t} and is now ${dur} late.`,
    onHike: (n, d, t) => `${n} is on a hike to ${d} and planned to return by ${t}.`,
    sos: (n) => `🆘 ${n} pressed SOS in the app.`,
    unknownSince: (t) => `📡 Last known location: unknown since ${t} (no GPS signal; the phone may be out of coverage).`,
    unknownNoFix: '📡 Last known location: unknown (no GPS fix since the hike started).',
    still: (t, n, dur) => `📡 GPS is working. Last fix at ${t}; ${n} has not moved for ${dur}.`,
    moving: (t, n) => `📡 GPS is working. Last fix at ${t}; ${n} was moving.`,
    unknownTime: 'unknown time',
    battery: (n) => `🔋 ${n}'s phone battery is low.`,
    todo: (n) => [
      'What to do:',
      `1) Call ${n}.`,
      '2) If there is no answer, contact others on the hike or local rescue.',
      `3) Call 112 if you believe ${n} is in danger.`,
      'HIKE SAFE does not call 112.',
    ],
    position: (t) => `📍 Last saved position (${t}):`,
    backSafe: (n, d, t) => `✅ HIKE SAFE: ${n} marked the hike to ${d} as finished at ${t} ("I'm back safe").`,
    closed: 'The alert is closed.',
    sosUpdate: (n) => `‼️ URGENT UPDATE: ${n} has now pressed SOS in the app.`,
  },
  ru: {
    header: (c) => `🚨 Тревога HIKE SAFE для: ${c}`,
    late: (n, d, t, dur) => `${n} планировал(а) вернуться с маршрута «${d}» к ${t} и опаздывает уже на ${dur}.`,
    onHike: (n, d, t) => `${n} в походе: «${d}», планирует вернуться к ${t}.`,
    sos: (n) => `🆘 ${n} нажал(а) SOS в приложении.`,
    unknownSince: (t) => `📡 Местоположение неизвестно с ${t} (нет сигнала GPS; телефон может быть вне зоны связи).`,
    unknownNoFix: '📡 Местоположение неизвестно (с начала похода не было сигнала GPS).',
    still: (t, n, dur) => `📡 GPS работает. Последняя точка в ${t}; ${n} не двигается уже ${dur}.`,
    moving: (t, n) => `📡 GPS работает. Последняя точка в ${t}; ${n} был(а) в движении.`,
    unknownTime: 'неизвестное время',
    battery: (n) => `🔋 ${n}: батарея телефона почти разряжена.`,
    todo: (n) => [
      'Что делать:',
      `1) Позвоните: ${n}.`,
      '2) Если не отвечает, свяжитесь с другими участниками похода или с местными спасателями.',
      `3) Звоните 112, если считаете, что ${n} в опасности.`,
      'HIKE SAFE сам не звонит в 112.',
    ],
    position: (t) => `📍 Последнее сохранённое местоположение (${t}):`,
    backSafe: (n, d, t) => `✅ HIKE SAFE: ${n} завершил(а) поход «${d}» в ${t} («Я вернулся(ась)»).`,
    closed: 'Тревога закрыта.',
    sosUpdate: (n) => `‼️ СРОЧНО: ${n} только что нажал(а) SOS в приложении.`,
  },
  kk: {
    header: (c) => `🚨 HIKE SAFE дабылы: ${c}`,
    late: (n, d, t, dur) => `${n} «${d}» маршрутынан ${t}-ге дейін оралуды жоспарлаған, қазір ${dur} кешігіп жатыр.`,
    onHike: (n, d, t) => `${n} жорықта: «${d}», ${t}-ге дейін оралуды жоспарлаған.`,
    sos: (n) => `🆘 ${n} қосымшада SOS басты.`,
    unknownSince: (t) => `📡 Соңғы белгілі орны: ${t} бастап белгісіз (GPS сигналы жоқ; телефон байланыс аймағынан тыс болуы мүмкін).`,
    unknownNoFix: '📡 Орны белгісіз (жорық басталғалы GPS сигналы болмады).',
    still: (t, n, dur) => `📡 GPS жұмыс істеп тұр. Соңғы нүкте ${t}; ${n} ${dur} бойы қозғалмай тұр.`,
    moving: (t, n) => `📡 GPS жұмыс істеп тұр. Соңғы нүкте ${t}; ${n} қозғалыста болды.`,
    unknownTime: 'белгісіз уақыт',
    battery: (n) => `🔋 ${n}: телефон батареясы азайып қалды.`,
    todo: (n) => [
      'Не істеу керек:',
      `1) Қоңырау шалыңыз: ${n}.`,
      '2) Жауап бермесе, жорықтағы басқа адамдармен немесе жергілікті құтқарушылармен хабарласыңыз.',
      `3) ${n} қауіпте деп ойласаңыз, 112-ге қоңырау шалыңыз.`,
      'HIKE SAFE 112-ге өзі қоңырау шалмайды.',
    ],
    position: (t) => `📍 Соңғы сақталған орны (${t}):`,
    backSafe: (n, d, t) => `✅ HIKE SAFE: ${n} «${d}» жорығын ${t}-де аяқтады («Аман оралдым»).`,
    closed: 'Дабыл жабылды.',
    sosUpdate: (n) => `‼️ ШҰҒЫЛ: ${n} қосымшада қазір ғана SOS басты.`,
  },
};

const words = (lang: AlertLang | undefined) => WORDS[lang ?? 'en'] ?? WORDS.en;

/**
 * Plain text (Telegram shows it as is), laid out to be read in seconds:
 *   header · what happened (late / SOS / location / battery) · what to do, step by step · the map link LAST,
 * so the long link never sits in the middle of a sentence. In the hiker's app language.
 */
export function buildContactAlert(i: ContactAlertInput): string {
  const t = i.formatTime ?? clockTime;
  const lang = i.lang ?? 'en';
  const w = words(lang);
  const name = i.hikerName;
  const ev = i.evaluation;
  const dur = (m: number) => formatDuration(m, lang);
  const facts: string[] = [];

  facts.push(ev.minutesToReturn > 0
    ? w.late(name, i.destination, t(i.plannedReturnAt), dur(ev.minutesToReturn))
    : w.onHike(name, i.destination, t(i.plannedReturnAt)));

  if (ev.reasons.includes('MANUAL_SOS')) facts.push(w.sos(name));

  // RULE 01 — unknown is not stationary.
  const fixTime = i.lastFixAt !== null ? t(i.lastFixAt) : w.unknownTime;
  if (ev.gps !== 'FRESH') {
    facts.push(i.lastFixAt !== null ? w.unknownSince(t(i.lastFixAt)) : w.unknownNoFix);
  } else if (ev.movement === 'STATIONARY' && ev.stationaryMinutes !== null) {
    facts.push(w.still(fixTime, name, dur(ev.stationaryMinutes)));
  } else {
    facts.push(w.moving(fixTime, name));
  }

  if (ev.reasons.includes('LOW_BATTERY')) facts.push(w.battery(name));

  const blocks = [w.header(i.contactName), facts.join('\n'), w.todo(name).join('\n')];
  // A labelled, timestamped position helps whoever searches; it is never called "current".
  if (i.lastFixPosition && i.lastFixAt !== null) {
    blocks.push(`${w.position(t(i.lastFixAt))}\n${osmLink(i.lastFixPosition)}`);
  }
  return blocks.join('\n\n');
}

/** Follow-up for contacts who got an alert, once the hiker taps "I'm back safe" (RULE 03: closed stays closed). */
export function buildBackSafeMessage(i: { hikerName: string; destination: string; resolvedAt: number; formatTime?: (ms: number) => string; lang?: AlertLang }): string {
  const t = i.formatTime ?? clockTime;
  const w = words(i.lang);
  return `${w.backSafe(i.hikerName, i.destination, t(i.resolvedAt))}\n\n${w.closed}`;
}

/** First line of the extra message when SOS comes after an overdue alert was already sent. */
export function buildSosUpdateLine(hikerName: string, lang?: AlertLang): string {
  return words(lang).sosUpdate(hikerName);
}

/** RULE 04 — "Queued" and "Sent" are not "notified". Shared by the live screen and the preview. */
export const DELIVERY_TEXT: Record<DeliveryState, string> = {
  LOCAL_ONLY: 'Alert saved on this phone only. Your contact has NOT been told yet.',
  QUEUED_OFFLINE: 'No network. Alert is queued and will be sent when the phone is online. Your contact has NOT been told yet.',
  SENT_TO_SERVER: 'Alert reached our server. Waiting for delivery to your contact.',
  CONTACT_NOTIFIED: 'Contact notified.',
};

/** Banner for the preview screen: what is shown is a preview, plus the REAL delivery state. */
export function previewNotice(delivery: DeliveryState | null): string {
  const real = delivery === null ? 'There is no alert right now, so nothing would be sent.' : `Real status: ${DELIVERY_TEXT[delivery]}`;
  return `PREVIEW: this is what your contact would receive. Opening this preview does not send anything. ${real}`;
}
