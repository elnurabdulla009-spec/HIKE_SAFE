// ─────────────────────────────────────────────────────────────────────────────
// Real backend: Supabase (Auth + Postgres with Row Level Security).
//
// Sign-in, contacts, hikes, incidents and SOS on the server.
// GPS (stage 4): background task → local SQLite. Risk is evaluated from the fixes stored
// ON THE PHONE (local first), merged with any the server already has.
// Offline (stage 5): every hike is also kept on the phone (src/data/local/hikeStore.ts). If the
// server cannot be reached, the live screen is built from that copy, an SOS is stored on the
// phone first and uploaded (same ids, idempotent) as soon as the server answers again.
// The rules live in src/domain/localFirst.ts.
//
// Security notes:
// - The anon/publishable key is public by design; RLS decides which rows a user sees.
// - The device never sets `contact_notified_at`; a DB trigger enforces this.
// ─────────────────────────────────────────────────────────────────────────────
import AsyncStorage from '@react-native-async-storage/async-storage';
import { uuidv4 } from '../lib/uuid.ts';
import { applyEvaluation } from '../domain/incident.ts';
import { evaluateRisk, usableSamples } from '../domain/risk.ts';
import { sanitizeSamples } from '../domain/tracking.ts';
import {
  incidentBase,
  newRecord,
  offlineStep,
  onlineStep,
  pendingCount,
  requestSos,
  sosActive,
  sosPending,
  type LocalHikeRecord,
} from '../domain/localFirst.ts';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { withTimeout } from '../lib/timeout.ts';
import type {
  Hike,
  HikeStatus,
  Incident,
  LatLng,
  LocationSample,
  RiskEvaluation,
  RiskLevel,
  RiskReason,
} from '../domain/types.ts';
import { ensureTracking, requestTrackingPermissions, startTracking, stopTracking } from '../lib/locationTask';
import { getSupabase } from '../lib/supabase.ts';
import { getHikeStore, getLocalDb, getPointSink } from './local/db';
import { getBattery } from './local/trackingState.ts';
import {
  ApiError,
  type HikePlan,
  type HikeSafeApi,
  type LiveStatus,
  type NewContact,
  type Session,
  type TrustedContact,
  TRACK_LIMIT,
} from './api.ts';

const E164 = /^\+[1-9]\d{7,14}$/;
const EMAIL = /^\S+@\S+\.\S+$/;
const POLL_MS = 15_000;
const SAMPLE_WINDOW_MS = 6 * 60 * 60_000; // last 6 hours of GPS is enough for the engine
/** An older battery reading says nothing about now. */
const BATTERY_MAX_AGE_MS = 60 * 60_000;
/**
 * With no or very weak signal a request can hang for a long time. After this the app stops
 * waiting and works from the phone's own data (the live screen and SOS must never wait long).
 */
const SERVER_TIMEOUT_MS = 8_000;
/** Who was signed in on this phone: lets the app open offline after the 1-hour token expired. */
const IDENTITY_KEY = 'hikesafe.identity.v1';

// ── Row shapes (what Postgres returns) ──────────────────────────────────────
interface HikeRow {
  id: string;
  destination: string;
  route: LatLng[] | null;
  started_at: string;
  planned_return_at: string;
  status: HikeStatus;
}
interface PointRow {
  recorded_at: string;
  lat: number;
  lng: number;
  accuracy_m: number | null;
}
interface IncidentRow {
  id: string;
  hike_id: string;
  status: 'OPEN' | 'RESOLVED';
  opened_at: string;
  updated_at: string;
  resolved_at: string | null;
  peak_level: RiskLevel;
  peak_score: number;
  reasons: RiskReason[];
  contact_notified_at: string | null;
}
interface ContactRow {
  id: string;
  name: string;
  phone: string | null;
  telegram_chat_id: number | null;
  /** Missing until the Telegram migration (20261128000000) is applied. */
  telegram_link_code?: string | null;
}

const INCIDENT_COLUMNS = 'id, hike_id, status, opened_at, updated_at, resolved_at, peak_level, peak_score, reasons, contact_notified_at';
const CONTACT_COLUMNS = 'id, name, phone, telegram_chat_id, telegram_link_code';
const CONTACT_COLUMNS_BEFORE_TELEGRAM = 'id, name, phone, telegram_chat_id';
/** Postgres "undefined column": the database does not have the Telegram migration yet. */
const isMissingColumn = (r: { error: { code?: string } | null }) => r.error?.code === '42703';
type Result = { data: unknown; error: { code?: string; message: string } | null };

/** Public username of the HIKE SAFE Telegram bot (not a secret), e.g. EXPO_PUBLIC_TELEGRAM_BOT=HikeSafeAlertsBot. */
const TELEGRAM_BOT = process.env.EXPO_PUBLIC_TELEGRAM_BOT || null;

// ── Mappers ─────────────────────────────────────────────────────────────────
const toHike = (r: HikeRow): Hike => ({
  id: r.id,
  destination: r.destination,
  route: r.route ?? [],
  startedAt: Date.parse(r.started_at),
  plannedReturnAt: Date.parse(r.planned_return_at),
  status: r.status,
});

const toSample = (r: PointRow): LocationSample => ({
  lat: r.lat,
  lng: r.lng,
  timestamp: Date.parse(r.recorded_at),
  accuracy: r.accuracy_m,
});

const toIncident = (r: IncidentRow): Incident => ({
  id: r.id,
  hikeId: r.hike_id,
  status: r.status,
  openedAt: Date.parse(r.opened_at),
  updatedAt: Date.parse(r.updated_at),
  resolvedAt: r.resolved_at ? Date.parse(r.resolved_at) : null,
  peakLevel: r.peak_level,
  peakScore: r.peak_score,
  reasons: r.reasons ?? [],
  // The row exists on the server, so it is at least SENT_TO_SERVER.
  // Only the server can mark the contact as notified.
  delivery: r.contact_notified_at ? 'CONTACT_NOTIFIED' : 'SENT_TO_SERVER',
});

const toContact = (r: ContactRow): TrustedContact => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  telegramConnected: r.telegram_chat_id !== null,
  telegramLink: TELEGRAM_BOT && r.telegram_link_code ? `https://t.me/${TELEGRAM_BOT}?start=${encodeURIComponent(r.telegram_link_code)}` : null,
});

/**
 * The last contact list seen online, kept on the phone: the SOS screen needs the contacts'
 * numbers for "Call" / "SMS" exactly when there is no network. Per user, never shared.
 */
const contactsCacheKey = (userId: string) => `hikesafe.contacts.v1.${userId}`;

/** Turns a Supabase/PostgREST error into an exception. Never leaks raw details to the UI. */
function check<T>(result: { data: T; error: { message: string } | null }, what: string): T {
  if (result.error) throw new Error(`${what} failed: ${result.error.message}`);
  return result.data;
}

// ── Implementation ──────────────────────────────────────────────────────────
export function createRealApi(): HikeSafeApi {
  const db = () => getSupabase();

  /**
   * The signed-in user. Offline, Supabase cannot refresh an expired token and says "no session",
   * although nobody signed out: then the identity remembered on this phone is used, so the live
   * screen and SOS still open. Server requests still need a valid token (RLS), so this only
   * unlocks the phone's own copy. Any other auth error (e.g. revoked) means signed out.
   */
  async function loadSession(): Promise<Session | null> {
    let user: { id: string; email?: string } | undefined;
    let error: unknown = null;
    try {
      const r = await withTimeout(db().auth.getSession(), SERVER_TIMEOUT_MS);
      user = r.data.session?.user;
      error = r.error;
    } catch (e) {
      error = e; // timeout or network
    }
    if (user) {
      const session: Session = { userId: user.id, email: user.email ?? '', displayName: null };
      await AsyncStorage.setItem(IDENTITY_KEY, JSON.stringify(session)).catch(() => {});
      return session;
    }
    const offline = error !== null && (isAuthRetryableFetchError(error) || (error instanceof Error && error.message === 'timeout'));
    if (!offline) return null;
    const cached = await AsyncStorage.getItem(IDENTITY_KEY).catch(() => null);
    try { return cached ? (JSON.parse(cached) as Session) : null; } catch { return null; }
  }

  async function requireUserId(): Promise<string> {
    const session = await loadSession();
    if (!session) throw new ApiError('NOT_SIGNED_IN', 'Please sign in first.');
    return session.userId;
  }

  async function fetchHike(hikeId: string): Promise<Hike> {
    const row = check(
      await db().from('hikes').select('id, destination, route, started_at, planned_return_at, status').eq('id', hikeId).maybeSingle(),
      'Load hike',
    ) as HikeRow | null;
    if (!row) throw new ApiError('NOT_FOUND', 'Hike not found.');
    return toHike(row);
  }

  async function fetchIncident(hikeId: string): Promise<IncidentRow | null> {
    return check(
      await db()
        .from('incidents')
        .select(INCIDENT_COLUMNS)
        .eq('hike_id', hikeId)
        .maybeSingle(),
      'Load incident',
    ) as IncidentRow | null;
  }

  async function fetchSamples(hikeId: string, now: number): Promise<LocationSample[]> {
    const rows = check(
      await db()
        .from('location_points')
        .select('recorded_at, lat, lng, accuracy_m')
        .eq('hike_id', hikeId)
        .gte('recorded_at', new Date(now - SAMPLE_WINDOW_MS).toISOString())
        .order('recorded_at', { ascending: true })
        .limit(1000),
      'Load GPS points',
    ) as PointRow[];
    return rows.map(toSample);
  }

  async function fetchActiveHike(): Promise<Hike | null> {
    await requireUserId();
    const row = check(
      await db()
        .from('hikes')
        .select('id, destination, route, started_at, planned_return_at, status')
        .eq('status', 'ACTIVE')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      'Load active hike',
    ) as HikeRow | null;
    return row ? toHike(row) : null;
  }

  /**
   * Active hike for the screens: the server's answer (copied to the phone), or the phone's copy
   * when the server cannot be reached. Also restarts GPS if the OS stopped it (reboot, update...).
   */
  async function getActiveHike(): Promise<Hike | null> {
    const userId = await requireUserId();
    const store = await getHikeStore();
    let hike: Hike | null;
    try {
      hike = await withTimeout(fetchActiveHike(), SERVER_TIMEOUT_MS);
      if (hike) {
        const rec = (await store.get(hike.id)) ?? newRecord(hike, userId);
        await store.put({ ...rec, hike });
      }
      await store.closeOthers(userId, hike?.id ?? null);
    } catch {
      hike = (await store.active(userId))?.hike ?? null; // offline: the phone's copy
    }
    if (hike) {
      await ensureTracking(hike.id).catch((e) =>
        console.warn('[gps] could not resume tracking:', e instanceof Error ? e.message : e),
      );
    }
    return hike;
  }

  /** Battery level the GPS task last saw (0..1), if it is recent. Feeds LOW_BATTERY. */
  async function recentBattery(now: number): Promise<number | null> {
    const b = await getBattery(await getLocalDb()).catch(() => null);
    return b && now - b.at <= BATTERY_MAX_AGE_MS ? b.level : null;
  }

  /** Everything the server knows about a hike, or an error if it cannot be reached. */
  async function loadServerView(hikeId: string, now: number) {
    const [hike, incidentRow, samples] = await Promise.all([
      fetchHike(hikeId),
      fetchIncident(hikeId),
      fetchSamples(hikeId, now).catch(() => [] as LocationSample[]),
    ]);
    return { hike, incident: incidentRow ? toIncident(incidentRow) : null, samples };
  }

  /**
   * Writes the (single) incident to the server if it was created or changed (RULE 02, also
   * enforced by UNIQUE(hike_id)). `base` is the server's incident, or our provisional offline one
   * (then it is inserted with ITS id, so a retry can never create a second one).
   */
  async function writeIncident(hike: Hike, server: Incident | null, base: Incident | null, evaluation: RiskEvaluation, userId: string): Promise<Incident | null> {
    const next = applyEvaluation(hike, base, evaluation, () => uuidv4());
    if (next && !server) {
      const inserted = await db()
        .from('incidents')
        .insert({
          id: next.id,
          hike_id: hike.id,
          user_id: userId,
          source: 'DEVICE',
          peak_level: next.peakLevel,
          peak_score: next.peakScore,
          reasons: next.reasons,
        })
        .select(INCIDENT_COLUMNS)
        .maybeSingle();
      // Already there (a retry, or the server opened one first): read back the server's copy.
      const row = inserted.error ? await fetchIncident(hike.id) : (inserted.data as IncidentRow | null);
      if (inserted.error && !row) throw new Error(`Save incident failed: ${inserted.error.message}`);
      return row ? toIncident(row) : null;
    }
    if (next && server && next.status === 'OPEN' &&
        (next.peakScore !== server.peakScore || next.reasons.length !== server.reasons.length)) {
      const updated = check(
        await db()
          .from('incidents')
          .update({ peak_level: next.peakLevel, peak_score: next.peakScore, reasons: next.reasons })
          .eq('id', server.id)
          .select(INCIDENT_COLUMNS)
          .maybeSingle(),
        'Update incident',
      ) as IncidentRow | null;
      return updated ? toIncident(updated) : server;
    }
    return server;
  }

  /**
   * The live status. LOCAL FIRST: the SOS request is saved on the phone before any network call;
   * then the server is asked (at most SERVER_TIMEOUT_MS). Without an answer, the status is built
   * from the phone's copy and says OFFLINE, so the live screen and its SOS buttons always open.
   */
  async function syncStatus(hikeId: string, opts: { sos?: boolean } = {}): Promise<LiveStatus> {
    const userId = await requireUserId();
    const now = Date.now();
    const store = await getHikeStore();
    const sink = await getPointSink();

    let rec: LocalHikeRecord | null = await store.get(hikeId);
    if (opts.sos && rec) {
      rec = requestSos(rec, now);
      await store.put(rec); // saved on the phone FIRST
    }

    let server: Awaited<ReturnType<typeof loadServerView>> | null = null;
    try {
      server = await withTimeout(loadServerView(hikeId, now), SERVER_TIMEOUT_MS);
    } catch (e) {
      // Unknown on the phone AND not on the server: there is nothing to show.
      if (!rec) throw e instanceof ApiError ? e : new ApiError('NOT_FOUND', 'Hike not found.');
    }

    if (!rec) {
      rec = newRecord(server!.hike, userId);
      if (opts.sos) rec = requestSos(rec, now);
    }
    const hike = server?.hike ?? rec.hike;
    rec = { ...rec, hike };

    const [localSamples, unsyncedFixes, batteryLevel] = await Promise.all([
      sink.recent(hikeId, now - SAMPLE_WINDOW_MS),
      sink.unsyncedCount(hikeId),
      recentBattery(now),
    ]);
    const samples = sanitizeSamples([...localSamples, ...(server?.samples ?? [])], now);

    if (hike.status === 'ACTIVE') {
      await ensureTracking(hike.id).catch(() => { /* the live screen shows the GPS state honestly */ });
    }

    const evaluation = evaluateRisk({ now, hike, samples, batteryLevel, sosActive: sosActive(rec, server?.incident ?? null) });

    let incident: Incident | null = null;
    let online = server !== null;
    if (server) {
      try {
        const written = await withTimeout(
          writeIncident(hike, server.incident, incidentBase(rec, server.incident), evaluation, userId),
          SERVER_TIMEOUT_MS,
        );
        rec = onlineStep(rec, hike, written);
        incident = written;
      } catch {
        online = false; // the server answered the read but not the write: treat as offline
      }
    }
    if (!online) {
      const step = offlineStep(rec, evaluation, () => uuidv4());
      rec = step.rec;
      incident = step.incident;
    }
    await store.put(rec);

    const track = usableSamples(samples, now).slice(-TRACK_LIMIT);
    return {
      hike,
      evaluation,
      incident,
      network: online ? 'ONLINE' : 'OFFLINE', // OFFLINE = the server could not be reached just now
      queuedEvents: pendingCount(rec, unsyncedFixes), // honest: what the server does not have yet
      sosPending: sosPending(rec),
      lastFixAt: track.at(-1)?.timestamp ?? null,
      track,
    };
  }

  return {
    // ── Sign-in ──
    getSession: loadSession,

    async requestSignInCode(email) {
      const clean = email.trim().toLowerCase();
      if (!EMAIL.test(clean)) throw new ApiError('INVALID_INPUT', 'Enter a valid email.');
      const { error } = await db().auth.signInWithOtp({ email: clean, options: { shouldCreateUser: true } });
      if (error) throw new ApiError('INVALID_INPUT', 'Could not send the code. Try again in a minute.');
    },

    async verifySignInCode(email, code) {
      const { data, error } = await db().auth.verifyOtp({
        email: email.trim().toLowerCase(),
        token: code.trim(),
        type: 'email',
      });
      if (error || !data.user) throw new ApiError('INVALID_CODE', 'Wrong or expired code.');
      return { userId: data.user.id, email: data.user.email ?? email, displayName: null };
    },

    async signOut() {
      const session = await loadSession();
      if (session) await AsyncStorage.removeItem(contactsCacheKey(session.userId)).catch(() => {});
      await AsyncStorage.removeItem(IDENTITY_KEY).catch(() => {});
      await db().auth.signOut();
    },

    // ── Contacts ──
    async listContacts() {
      const userId = await requireUserId();
      const key = contactsCacheKey(userId);
      try {
        // Works before and after the Telegram migration: without it, Telegram simply stays off.
        let result: Result = await withTimeout(
          Promise.resolve(db().from('trusted_contacts').select(CONTACT_COLUMNS).order('created_at')),
          SERVER_TIMEOUT_MS,
        );
        if (isMissingColumn(result)) result = await db().from('trusted_contacts').select(CONTACT_COLUMNS_BEFORE_TELEGRAM).order('created_at');
        const contacts = (check(result, 'Load contacts') as ContactRow[]).map(toContact);
        await AsyncStorage.setItem(key, JSON.stringify(contacts)).catch(() => {});
        return contacts;
      } catch (e) {
        // Offline: the last list seen online is better than no numbers to call.
        const cached = await AsyncStorage.getItem(key).catch(() => null);
        if (cached) return JSON.parse(cached) as TrustedContact[];
        throw e;
      }
    },

    async addContact(input: NewContact) {
      const userId = await requireUserId();
      const name = input.name.trim();
      if (!name) throw new ApiError('INVALID_INPUT', 'Name is required.');
      if (!E164.test(input.phone)) throw new ApiError('INVALID_INPUT', 'Phone must look like +77011234567.');
      const insert = async (columns: string): Promise<Result> =>
        db().from('trusted_contacts').insert({ user_id: userId, name, phone: input.phone }).select(columns).single();
      let result: Result = await insert(CONTACT_COLUMNS);
      // Before the Telegram migration the column is missing; the failed request inserted nothing, so retry.
      if (isMissingColumn(result)) result = await insert(CONTACT_COLUMNS_BEFORE_TELEGRAM);
      const row = check(result, 'Add contact') as ContactRow;
      return toContact(row);
    },

    async removeContact(contactId) {
      await requireUserId();
      check(await db().from('trusted_contacts').delete().eq('id', contactId), 'Remove contact');
    },

    // ── Hikes ──
    getActiveHike,

    async startHike(plan: HikePlan) {
      const userId = await requireUserId();
      const destination = plan.destination.trim();
      if (!destination) throw new ApiError('INVALID_INPUT', 'Destination is required.');
      if (plan.plannedReturnAt <= Date.now()) throw new ApiError('INVALID_INPUT', 'Return time must be in the future.');

      const { count } = await db().from('trusted_contacts').select('id', { count: 'exact', head: true });
      if (!count) throw new ApiError('NO_CONTACT', 'Add a trusted contact first.');
      if (await fetchActiveHike()) throw new ApiError('HIKE_ALREADY_ACTIVE', 'Finish your current hike first.');
      // Ask for GPS BEFORE creating the hike: no hike on the server that nobody can record.
      await requestTrackingPermissions();

      const row = check(
        await db()
          .from('hikes')
          .insert({
            id: uuidv4(), // generated on the device: safe to retry offline later (stage 3)
            user_id: userId,
            destination,
            route: plan.route,
            started_at: new Date().toISOString(),
            planned_return_at: new Date(plan.plannedReturnAt).toISOString(),
            status: 'ACTIVE',
          })
          .select('id, destination, route, started_at, planned_return_at, status')
          .single(),
        'Start hike',
      ) as HikeRow;

      try {
        await startTracking(row.id);
      } catch (e) {
        // A hike we cannot record must not look ACTIVE (the server would escalate it later).
        await stopTracking().catch(() => {});
        await db().from('hikes').update({ status: 'CANCELLED' }).eq('id', row.id).eq('status', 'ACTIVE');
        throw e;
      }
      const hike = toHike(row);
      await (await getHikeStore()).put(newRecord(hike, userId)); // the phone's copy, for offline use
      return hike;
    },

    async finishHike(hikeId) {
      await requireUserId();
      // Stop GPS FIRST and locally: tracking must end even if the network call below fails.
      await stopTracking().catch((e) =>
        console.warn('[gps] could not stop tracking:', e instanceof Error ? e.message : e),
      );
      const now = new Date().toISOString();
      check(
        await db().from('hikes').update({ status: 'COMPLETED', completed_at: now }).eq('id', hikeId).eq('status', 'ACTIVE'),
        'Finish hike',
      );
      // RULE 03: close the incident too. A resolved incident can never re-open (DB trigger).
      check(
        await db().from('incidents').update({ status: 'RESOLVED', resolved_at: now }).eq('hike_id', hikeId).eq('status', 'OPEN'),
        'Resolve incident',
      );
    },

    async listPastHikes() {
      await requireUserId();
      try {
        const rows = check(
          await withTimeout(
            Promise.resolve(db()
              .from('hikes')
              .select('id, destination, route, started_at, planned_return_at, status')
              .in('status', ['COMPLETED', 'CANCELLED'])
              .order('started_at', { ascending: false })
              .limit(50)),
            SERVER_TIMEOUT_MS,
          ),
          'Load past hikes',
        ) as HikeRow[];
        return rows.map(toHike);
      } catch {
        return []; // offline: the history is not needed to plan or to get help
      }
    },

    // ── Live hike ──
    getLiveStatus(hikeId) {
      return syncStatus(hikeId);
    },

    subscribeLiveStatus(hikeId, onChange) {
      let stopped = false;
      const tick = () =>
        syncStatus(hikeId)
          .then((s) => { if (!stopped) onChange(s); })
          .catch(() => { /* keep polling; the screen shows the last known status */ });
      tick();
      const timer = setInterval(tick, POLL_MS);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },

    async sendSos(hikeId) {
      // No server call first: the SOS is stored on the phone inside syncStatus, then uploaded.
      const status = await syncStatus(hikeId, { sos: true });
      if (status.hike.status !== 'ACTIVE') throw new ApiError('NOT_FOUND', 'This hike is already closed.');
      if (!status.incident) throw new Error('SOS could not be recorded.');
      return status.incident;
    },
  };
}
