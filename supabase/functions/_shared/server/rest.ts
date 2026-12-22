// Data access for the Edge Functions through the Supabase Data API (PostgREST) with the SERVICE ROLE key.
// The service role bypasses RLS, so this code runs ONLY on the server (Edge Functions), never in the app.
// Plain fetch, no SDK, so the same code runs in Deno and in Node tests.
import type { AlertLang } from '../domain/contactMessage.ts';
import type { LatLng, RiskReason } from '../domain/types.ts';
import type { ConnectedContact, IncidentForNotify, NotificationKind, NotificationRow, NotifyStore } from './notify.ts';
import type { LinkStore } from './webhook.ts';

type FetchFn = typeof fetch;

export interface Rest {
  get<T>(path: string): Promise<T[]>;
  patch<T>(path: string, body: unknown): Promise<T[]>;
  upsert(table: string, onConflict: string, body: unknown): Promise<void>;
  admin<T>(path: string): Promise<T | null>;
}

export function restClient(url: string, serviceKey: string, fetchFn: FetchFn): Rest {
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' };
  const fail = (what: string, status: number) => new Error(`${what} failed: HTTP ${status}`); // no URLs or keys in errors
  return {
    async get<T>(path: string) {
      const res = await fetchFn(`${url}/rest/v1/${path}`, { headers });
      if (!res.ok) throw fail(`read ${path.split('?')[0]}`, res.status);
      return (await res.json()) as T[];
    },
    async patch<T>(path: string, body: unknown) {
      const res = await fetchFn(`${url}/rest/v1/${path}`, {
        method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' }, body: JSON.stringify(body),
      });
      if (!res.ok) throw fail(`update ${path.split('?')[0]}`, res.status);
      return (await res.json()) as T[];
    },
    async upsert(table: string, onConflict: string, body: unknown) {
      const res = await fetchFn(`${url}/rest/v1/${table}?on_conflict=${onConflict}`, {
        method: 'POST', headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(body),
      });
      if (!res.ok) throw fail(`save ${table}`, res.status);
    },
    async admin<T>(path: string) {
      const res = await fetchFn(`${url}/auth/v1/admin/${path}`, { headers });
      return res.ok ? ((await res.json()) as T) : null;
    },
  };
}

const id = (v: string) => encodeURIComponent(v);
const iso = (ms: number) => new Date(ms).toISOString();
const ms = (v: string | null) => (v ? Date.parse(v) : null);

interface IncidentRow {
  id: string;
  user_id: string;
  status: 'OPEN' | 'RESOLVED';
  reasons: RiskReason[] | null;
  resolved_at: string | null;
  contact_notified_at: string | null;
  hike: { id: string; destination: string; route: LatLng[] | null; started_at: string; planned_return_at: string; status: 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED' };
}
const INCIDENT_SELECT =
  'select=id,user_id,status,reasons,resolved_at,contact_notified_at,hike:hikes(id,destination,route,started_at,planned_return_at,status)';

const toIncident = (r: IncidentRow): IncidentForNotify => ({
  id: r.id,
  userId: r.user_id,
  status: r.status,
  reasons: r.reasons ?? [],
  resolvedAt: ms(r.resolved_at),
  contactNotifiedAt: ms(r.contact_notified_at),
  hike: {
    id: r.hike.id,
    destination: r.hike.destination,
    route: r.hike.route ?? [],
    startedAt: Date.parse(r.hike.started_at),
    plannedReturnAt: Date.parse(r.hike.planned_return_at),
    status: r.hike.status,
  },
});

/**
 * How contacts see the hiker. Name: the profile's display name (set in the app), else the first part of the
 * e-mail, else a neutral fallback. Language: the app language the hiker last used (kept in the user's metadata
 * by the app), else English.
 */
async function hikerProfile(rest: Rest, userId: string): Promise<{ name: string; lang: AlertLang }> {
  const [profile] = await rest.get<{ display_name: string }>(`profiles?id=eq.${id(userId)}&select=display_name`);
  const user = await rest.admin<{ email?: string; user_metadata?: { lang?: unknown; display_name?: unknown } }>(`users/${id(userId)}`);
  const meta = user?.user_metadata ?? {};
  const lang: AlertLang = meta.lang === 'ru' || meta.lang === 'kk' ? meta.lang : 'en';
  const metaName = typeof meta.display_name === 'string' ? meta.display_name.trim() : '';
  if (profile?.display_name) return { name: profile.display_name, lang };
  if (metaName) return { name: metaName, lang };
  const raw = user?.email?.split('@')[0] ?? '';
  return { name: raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : 'Your hiker', lang };
}

export function postgrestNotifyStore(rest: Rest): NotifyStore {
  return {
    async openIncidents() {
      return (await rest.get<IncidentRow>(`incidents?status=eq.OPEN&${INCIDENT_SELECT}`)).map(toIncident);
    },
    async resolvedSince(since) {
      return (await rest.get<IncidentRow>(
        `incidents?status=eq.RESOLVED&resolved_at=gte.${iso(since)}&contact_notified_at=not.is.null&${INCIDENT_SELECT}`,
      )).map(toIncident);
    },
    async connectedContacts(userId) {
      const rows = await rest.get<{ id: string; name: string; telegram_chat_id: number }>(
        `trusted_contacts?user_id=eq.${id(userId)}&telegram_chat_id=not.is.null&select=id,name,telegram_chat_id`,
      );
      return rows.map((r): ConnectedContact => ({ id: r.id, name: r.name, telegramChatId: r.telegram_chat_id }));
    },
    async notifications(incidentId) {
      const rows = await rest.get<{ incident_id: string; contact_id: string; kind: NotificationKind; attempts: number; sent_at: string | null; last_error: string | null }>(
        `notifications?incident_id=eq.${id(incidentId)}&select=incident_id,contact_id,kind,attempts,sent_at,last_error`,
      );
      return rows.map((r): NotificationRow => ({
        incidentId: r.incident_id, contactId: r.contact_id, kind: r.kind, attempts: r.attempts, sentAt: ms(r.sent_at), lastError: r.last_error,
      }));
    },
    async samples(hikeId, since) {
      const rows = await rest.get<{ recorded_at: string; lat: number; lng: number; accuracy_m: number | null }>(
        `location_points?hike_id=eq.${id(hikeId)}&recorded_at=gte.${iso(since)}&order=recorded_at.asc&limit=1000&select=recorded_at,lat,lng,accuracy_m`,
      );
      return rows.map((r) => ({ lat: r.lat, lng: r.lng, timestamp: Date.parse(r.recorded_at), accuracy: r.accuracy_m }));
    },
    hiker: (userId) => hikerProfile(rest, userId),
    async saveNotification(n) {
      await rest.upsert('notifications', 'incident_id,contact_id,kind', {
        incident_id: n.incidentId, contact_id: n.contactId, kind: n.kind, attempts: n.attempts,
        sent_at: n.sentAt === null ? null : iso(n.sentAt), last_error: n.lastError, updated_at: new Date().toISOString(),
      });
    },
    async markContactNotified(incidentId, at) {
      // Only if still empty: the first confirmed delivery time is the one that counts.
      await rest.patch(`incidents?id=eq.${id(incidentId)}&contact_notified_at=is.null`, { contact_notified_at: iso(at) });
    },
  };
}

export function postgrestLinkStore(rest: Rest): LinkStore {
  return {
    async findContactByCode(code) {
      const [row] = await rest.get<{ id: string; user_id: string; name: string }>(
        `trusted_contacts?telegram_link_code=eq.${id(code)}&select=id,user_id,name`,
      );
      return row ? { id: row.id, userId: row.user_id, name: row.name } : null;
    },
    async linkChat(contactId, chatId) {
      await rest.patch(`trusted_contacts?id=eq.${id(contactId)}`, { telegram_chat_id: chatId });
    },
    async unlinkChat(chatId) {
      return (await rest.patch(`trusted_contacts?telegram_chat_id=eq.${chatId}`, { telegram_chat_id: null })).length;
    },
    hiker: (userId) => hikerProfile(rest, userId),
  };
}
