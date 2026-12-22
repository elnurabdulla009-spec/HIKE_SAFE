// The "notify contacts" job (Edge Function `notify-contacts`, run every minute by pg_cron).
//
// For every OPEN incident: send the alert once to every trusted contact who connected Telegram,
// with the last known position as a map pin. If the hiker presses SOS AFTER a contact got the
// overdue alert, that contact gets one more, urgent alert (kind 'SOS'): an SOS is never silent. After Telegram confirms at least one message,
// set incidents.contact_notified_at (RULE 04: only the server, only after a real confirmation).
// For every recently RESOLVED incident: tell the notified contacts that the hiker is back.
//
// The risk text is built by the SAME engine as in the app (evaluateRisk + buildContactAlert),
// from the GPS points on the server: if the phone died, the message says "location unknown".
import { buildBackSafeMessage, buildContactAlert, buildSosUpdateLine, type AlertLang } from '../domain/contactMessage.ts';
import { evaluateRisk, usableSamples } from '../domain/risk.ts';
import type { Hike, LocationSample, RiskReason } from '../domain/types.ts';
import { almatyTime, type Messenger } from './telegram.ts';

const MIN = 60_000;
/** Give up on a contact after this many failed tries (e.g. they blocked the bot). */
export const MAX_ATTEMPTS = 5;

export interface IncidentForNotify {
  id: string;
  userId: string;
  status: 'OPEN' | 'RESOLVED';
  reasons: RiskReason[];
  resolvedAt: number | null;
  contactNotifiedAt: number | null;
  hike: Hike;
}

export interface ConnectedContact {
  id: string;
  name: string;
  telegramChatId: number;
}

/** ALERT = first alert (overdue or SOS); SOS = SOS pressed after the ALERT; RESOLVED = back safe. */
export type NotificationKind = 'ALERT' | 'SOS' | 'RESOLVED';

export interface NotificationRow {
  incidentId: string;
  contactId: string;
  kind: NotificationKind;
  attempts: number;
  sentAt: number | null;
  lastError: string | null;
}

/** Data access for the job. Real version: src/server/rest.ts (PostgREST); tests use an in-memory fake. */
export interface NotifyStore {
  openIncidents(): Promise<IncidentForNotify[]>;
  resolvedSince(since: number): Promise<IncidentForNotify[]>;
  connectedContacts(userId: string): Promise<ConnectedContact[]>;
  notifications(incidentId: string): Promise<NotificationRow[]>;
  samples(hikeId: string, since: number): Promise<LocationSample[]>;
  /** How contacts see the hiker: name (profile, else the e-mail's first part) and the hiker's app language. */
  hiker(userId: string): Promise<{ name: string; lang: AlertLang }>;
  saveNotification(row: NotificationRow): Promise<void>;
  markContactNotified(incidentId: string, at: number): Promise<void>;
}

export interface NotifyResult {
  alertsSent: number;
  backSafeSent: number;
  failed: number;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** First line of the SOS update to a contact who already got the overdue alert. */
export function sosUpdateLine(hikerName: string, lang?: AlertLang): string {
  return buildSosUpdateLine(hikerName, lang);
}

export async function runNotifyJob(store: NotifyStore, bot: Messenger, now: number): Promise<NotifyResult> {
  const result: NotifyResult = { alertsSent: 0, backSafeSent: 0, failed: 0 };

  // ── Alerts for open incidents ──
  for (const incident of await store.openIncidents()) {
    const contacts = await store.connectedContacts(incident.userId);
    if (contacts.length === 0) continue;
    const done = await store.notifications(incident.id);
    const isSos = incident.reasons.includes('MANUAL_SOS');
    const row = (c: ConnectedContact, kind: NotificationKind) => done.find((n) => n.contactId === c.id && n.kind === kind);
    const owed = (r: NotificationRow | undefined) => !r || (r.sentAt === null && r.attempts < MAX_ATTEMPTS);
    // Which message each contact still needs: the first alert, or (it was sent before the SOS) the SOS update.
    const pending = contacts.flatMap((c): { c: ConnectedContact; kind: NotificationKind }[] => {
      const alert = row(c, 'ALERT');
      if (!alert || alert.sentAt === null) {
        if (owed(alert)) return [{ c, kind: 'ALERT' }];
        // The first alert gave up (e.g. Telegram was down). An SOS still gets its own, fresh tries.
        return isSos && owed(row(c, 'SOS')) ? [{ c, kind: 'SOS' }] : [];
      }
      // The ALERT was delivered. An SOS row records "this contact was told about the SOS" (an ALERT
      // sent while the SOS was already known writes one too), so the SOS update goes out once.
      return isSos && owed(row(c, 'SOS')) ? [{ c, kind: 'SOS' }] : [];
    });
    if (pending.length === 0) continue;

    const samples = await store.samples(incident.hike.id, now - 180 * MIN);
    const evaluation = evaluateRisk({
      now,
      hike: incident.hike,
      samples,
      batteryLevel: null,
      sosActive: incident.reasons.includes('MANUAL_SOS'),
    });
    // The server may know less than the phone did (e.g. no points since it died); keep the device's SOS.
    if (incident.reasons.includes('MANUAL_SOS') && !evaluation.reasons.includes('MANUAL_SOS')) evaluation.reasons.push('MANUAL_SOS');
    const lastFix = usableSamples(samples, now).at(-1) ?? null;
    const { name: hikerName, lang } = await store.hiker(incident.userId);

    let anySent = false;
    for (const { c, kind } of pending) {
      const previous = row(c, kind);
      const alertText = buildContactAlert({
        hikerName,
        contactName: c.name,
        destination: incident.hike.destination,
        plannedReturnAt: incident.hike.plannedReturnAt,
        evaluation,
        lastFixAt: lastFix?.timestamp ?? null,
        lastFixPosition: lastFix ? { lat: lastFix.lat, lng: lastFix.lng } : null,
        formatTime: almatyTime,
        lang,
      });
      const text = kind === 'SOS' ? `${sosUpdateLine(hikerName, lang)}\n\n${alertText}` : alertText;
      try {
        await bot.sendMessage(c.telegramChatId, text);
        anySent = true;
        result.alertsSent++;
        await store.saveNotification({ incidentId: incident.id, contactId: c.id, kind, attempts: (previous?.attempts ?? 0) + 1, sentAt: now, lastError: null });
        // This first alert already said "pressed SOS": no separate SOS update for this contact.
        // Its own try: if only this marker fails, the alert above still counts as delivered.
        if (kind === 'ALERT' && isSos) {
          await store.saveNotification({ incidentId: incident.id, contactId: c.id, kind: 'SOS', attempts: 0, sentAt: now, lastError: null })
            .catch((e) => console.error('could not save the SOS marker:', errorText(e)));
        }
        // The pin is a bonus: if it fails, the alert text was still delivered.
        if (lastFix) await bot.sendLocation(c.telegramChatId, lastFix.lat, lastFix.lng).catch(() => {});
      } catch (e) {
        result.failed++;
        await store.saveNotification({ incidentId: incident.id, contactId: c.id, kind, attempts: (previous?.attempts ?? 0) + 1, sentAt: null, lastError: errorText(e) })
          .catch((e2) => console.error('could not log a failed send:', errorText(e2)));
      }
    }
    // contact_notified_at is cleared by a DB trigger when SOS is added to a notified incident, so
    // the app says "notified" again only after the SOS update was confirmed (RULE 04).
    if (anySent && incident.contactNotifiedAt === null) await store.markContactNotified(incident.id, now);
  }

  // ── "Back safe" for incidents closed in the last 24 h, only to contacts who got the alert ──
  for (const incident of await store.resolvedSince(now - 24 * 60 * MIN)) {
    if (incident.resolvedAt === null) continue;
    const done = await store.notifications(incident.id);
    const alerted = done.filter((n) => n.kind !== 'RESOLVED' && n.sentAt !== null).map((n) => n.contactId);
    if (alerted.length === 0) continue;
    const contacts = (await store.connectedContacts(incident.userId)).filter((c) => alerted.includes(c.id));
    const { name: hikerName, lang } = await store.hiker(incident.userId);
    for (const c of contacts) {
      const previous = done.find((n) => n.contactId === c.id && n.kind === 'RESOLVED');
      if (previous && (previous.sentAt !== null || previous.attempts >= MAX_ATTEMPTS)) continue;
      try {
        await bot.sendMessage(c.telegramChatId, buildBackSafeMessage({
          hikerName, destination: incident.hike.destination, resolvedAt: incident.resolvedAt, formatTime: almatyTime, lang,
        }));
        result.backSafeSent++;
        await store.saveNotification({ incidentId: incident.id, contactId: c.id, kind: 'RESOLVED', attempts: (previous?.attempts ?? 0) + 1, sentAt: now, lastError: null });
      } catch (e) {
        result.failed++;
        await store.saveNotification({ incidentId: incident.id, contactId: c.id, kind: 'RESOLVED', attempts: (previous?.attempts ?? 0) + 1, sentAt: null, lastError: errorText(e) });
      }
    }
  }

  return result;
}
