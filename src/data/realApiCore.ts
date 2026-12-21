// ─────────────────────────────────────────────────────────────────────────────
// Real backend: Supabase (Auth + Postgres with Row Level Security).
//
// This file has NO Expo / React Native imports: the phone parts (Supabase client, storage, SQLite,
// GPS task) come in as `RealApiPorts`, wired in realApi.ts. So the whole offline logic runs in
// node tests against a fake server (realApiCore.test.ts).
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
  sosActive,
  sosPending,
  type LocalHikeRecord,
} from '../domain/localFirst.ts';
import { isAuthRetryableFetchError, type SupabaseClient } from '@supabase/supabase-js';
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
import type { HikeStore } from './local/hikeStore.ts';
import { uploadFixes } from './pointUpload.ts';
import { retentionCutoff } from '../domain/retention.ts';
import type { PointSink } from './local/pointSink.ts';
import type { BatteryReading } from './local/trackingState.ts';
import {
  ApiError,
  type HikePlan,
  type HikeSafeApi,
  type LiveStatus,
  type NetworkState,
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
/** After the network failed, use the remembered identity for this long before asking again. */
const FALLBACK_SESSION_MS = 30_000;
/** A button the user pressed (sign in, save contact, start hike) waits at most this long for the server. */
const ACTION_TIMEOUT_MS = 15_000;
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

/**
 * Public username of the HIKE SAFE Telegram bot (not a secret). EXPO_PUBLIC_TELEGRAM_BOT overrides it; the
 * default is our live bot, so a build made without that variable still shows the "Send link" button
 * (before, such a build said "bot not configured" and contacts could never connect).
 */
export const DEFAULT_TELEGRAM_BOT = 'hikesafe_almaty_bot';
const TELEGRAM_BOT = (process.env.EXPO_PUBLIC_TELEGRAM_BOT || DEFAULT_TELEGRAM_BOT).replace(/^@/, '');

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

// ── Ports: everything that touches the phone ───────────────────────────────
export interface RealApiPorts {
  db: () => SupabaseClient;
  /** Async key/value storage (AsyncStorage on the phone). */
  storage: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
    removeItem(key: string): Promise<void>;
  };
  hikeStore: () => Promise<HikeStore>;
  pointSink: () => Promise<PointSink>;
  /** The last battery reading of the GPS task, or null. */
  battery: () => Promise<BatteryReading | null>;
  tracking: {
    requestPermissions(): Promise<void>;
    start(hikeId: string): Promise<void>;
    stop(): Promise<void>;
    ensure(hikeId: string): Promise<void>;
  };
  now?: () => number;
  newId?: () => string;
  /** Tests use small values. */
  timeoutMs?: number;
  /** Limit for a button the user pressed (sign in, save contact, start hike). */
  actionTimeoutMs?: number;
  pollMs?: number;
  fallbackSessionMs?: number;
}

// ── Implementation ──────────────────────────────────────────────────────────
export function createRealApiCore(p: RealApiPorts): HikeSafeApi {
  const db = p.db;
  const AsyncStorage = p.storage;
  const clock = p.now ?? Date.now;
  const makeId = p.newId ?? uuidv4;
  const SERVER_TIMEOUT = p.timeoutMs ?? SERVER_TIMEOUT_MS;
  const POLL = p.pollMs ?? POLL_MS;
  const ACTION_TIMEOUT = p.actionTimeoutMs ?? ACTION_TIMEOUT_MS;

  /**
   * The signed-in user. Offline, Supabase cannot refresh an expired token and says "no session",
   * although nobody signed out: then the identity remembered on this phone is used, so the live
   * screen and SOS still open. Such a session is NOT `live`: without a valid token the server
   * would answer as an anonymous visitor (RLS → no rows), so nothing may conclude anything from
   * the server then. Any other auth error (e.g. a revoked token) means signed out.
   */
  let fallbackUntil = 0;
  let fallbackSession: Session | null = null;

  async function loadSessionInfo(): Promise<{ session: Session | null; live: boolean }> {
    // Do not wait for the network again and again while it is known to be gone.
    if (clock() < fallbackUntil) return { session: fallbackSession, live: false };
    let user: { id: string; email?: string; user_metadata?: { display_name?: unknown } } | undefined;
    let error: unknown = null;
    try {
      const r = await withTimeout(db().auth.getSession(), SERVER_TIMEOUT);
      user = r.data.session?.user;
      error = r.error;
    } catch (e) {
      error = e; // timeout or network
    }
    if (user) {
      const meta = user.user_metadata?.display_name;
      const session: Session = { userId: user.id, email: user.email ?? '', displayName: typeof meta === 'string' && meta.trim() ? meta.trim() : null };
      await AsyncStorage.setItem(IDENTITY_KEY, JSON.stringify(session)).catch(() => {});
      return { session, live: true };
    }
    const offline = error !== null && (isAuthRetryableFetchError(error) || (error instanceof Error && error.message === 'timeout'));
    if (!offline) return { session: null, live: false };
    const cached = await AsyncStorage.getItem(IDENTITY_KEY).catch(() => null);
    let session: Session | null = null;
    try { session = cached ? (JSON.parse(cached) as Session) : null; } catch { session = null; }
    fallbackSession = session;
    fallbackUntil = clock() + (p.fallbackSessionMs ?? FALLBACK_SESSION_MS);
    return { session, live: false };
  }

  async function loadSession(): Promise<Session | null> {
    return (await loadSessionInfo()).session;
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
   * Active hike for the screens. LOCAL FIRST: the phone's copy answers at once (the home screen
   * must lead to the live screen and its SOS buttons without waiting for the network); the
   * server's answer is copied to the phone in the background. Only a `live` session may conclude
   * from the server that a hike is no longer active. Also restarts GPS if the OS stopped it.
   */
  let purgedThisRun = false;
  async function getActiveHike(): Promise<Hike | null> {
    const { session, live } = await loadSessionInfo();
    if (!session) throw new ApiError('NOT_SIGNED_IN', 'Please sign in first.');
    const userId = session.userId;
    const store = await p.hikeStore();
    if (!purgedThisRun) {
      purgedThisRun = true; // once per app start: old GPS history leaves the phone (privacy)
      await store.purgeOld(retentionCutoff(clock())).catch(() => {});
    }
    const local = (await store.active(userId))?.hike ?? null;

    const fromServer = async (): Promise<Hike | null> => {
      const h = await withTimeout(fetchActiveHike(), SERVER_TIMEOUT);
      if (h) {
        const rec = (await store.get(h.id)) ?? newRecord(h, userId);
        await store.put({ ...rec, hike: h });
      }
      await store.closeOthers(userId, h?.id ?? null);
      return h;
    };

    let hike = local;
    if (live) {
      // Tell the server about "I'm back safe" made offline BEFORE asking it what is active.
      const flushed = flushFinishes(userId).then(() => true, () => false);
      const ask = async () => ((await flushed) ? fromServer() : local);
      if (local) void ask().catch(() => {});
      else hike = await ask().catch(() => null);
    }
    if (hike) {
      await p.tracking.ensure(hike.id).catch((e) =>
        console.warn('[gps] could not resume tracking:', e instanceof Error ? e.message : e),
      );
    }
    return hike;
  }

  /** Closes the hike and its incident on the server (idempotent: only ACTIVE / OPEN rows change). */
  async function finishOnServer(hikeId: string, at: number): Promise<void> {
    const iso = new Date(at).toISOString();
    // Upload the last fixes first: they show where the hike really ended.
    await uploadFixes(db(), await p.pointSink(), hikeId, clock).catch(() => {});
    check(
      await db().from('hikes').update({ status: 'COMPLETED', completed_at: iso }).eq('id', hikeId).eq('status', 'ACTIVE'),
      'Finish hike',
    );
    // RULE 03: close the incident too. A resolved incident can never re-open (DB trigger).
    check(
      await db().from('incidents').update({ status: 'RESOLVED', resolved_at: iso }).eq('hike_id', hikeId).eq('status', 'OPEN'),
      'Resolve incident',
    );
  }

  /** Sends every "I'm back safe" made without network. Stops at the first failure (still offline). */
  async function flushFinishes(userId: string): Promise<void> {
    const store = await p.hikeStore();
    for (const f of await store.pendingFinishes(userId)) {
      await withTimeout(finishOnServer(f.hikeId, f.finishedAt), SERVER_TIMEOUT);
      await store.clearFinish(f.hikeId);
    }
  }

  /** Battery level the GPS task last saw (0..1), if it is recent. Feeds LOW_BATTERY. */
  async function recentBattery(now: number): Promise<number | null> {
    const b = await p.battery().catch(() => null);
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
    const next = applyEvaluation(hike, base, evaluation, () => makeId());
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

  // ── Live status ───────────────────────────────────────────────────────────
  // Two kinds: localStatus() reads only the phone (instant, also offline) and syncStatus() asks
  // the server too (at most SERVER_TIMEOUT). Syncs of one hike run one after another (serial),
  // so two refreshes can never interleave their writes.
  const listeners = new Map<string, Set<(s: LiveStatus) => void>>();
  const queues = new Map<string, Promise<unknown>>();
  /** What the last server attempt found. Before any attempt we assume online. */
  let lastNetwork: NetworkState = 'ONLINE';

  function emit(s: LiveStatus): void {
    listeners.get(s.hike.id)?.forEach((fn) => fn(s));
  }

  function serial<T>(hikeId: string, fn: () => Promise<T>): Promise<T> {
    const run = (queues.get(hikeId) ?? Promise.resolve()).catch(() => {}).then(fn);
    queues.set(hikeId, run.catch(() => {}));
    return run;
  }

  /** A full sync of one hike, queued behind any running one; subscribers get the result. */
  function refresh(hikeId: string): Promise<LiveStatus> {
    return serial(hikeId, () => syncStatus(hikeId)).then((s) => { emit(s); return s; });
  }

  async function phoneData(hikeId: string, now: number) {
    const sink = await p.pointSink();
    const [samples, unsyncedFixes, batteryLevel] = await Promise.all([
      sink.recent(hikeId, now - SAMPLE_WINDOW_MS),
      sink.unsyncedCount(hikeId),
      recentBattery(now),
    ]);
    return { samples, unsyncedFixes, batteryLevel };
  }

  function buildStatus(rec: LocalHikeRecord, evaluation: RiskEvaluation, incident: Incident | null,
    network: NetworkState, unsyncedFixes: number, samples: LocationSample[], now: number): LiveStatus {
    const track = usableSamples(samples, now).slice(-TRACK_LIMIT);
    return {
      hike: rec.hike,
      evaluation,
      incident,
      network, // OFFLINE = the server could not be reached (last attempt)
      queuedEvents: pendingCount(rec, unsyncedFixes), // honest: what the server does not have yet
      sosPending: sosPending(rec),
      lastFixAt: track.at(-1)?.timestamp ?? null,
      track,
    };
  }

  /** From the phone only: instant, works without network. Writes nothing. null = hike unknown here. */
  async function localStatus(hikeId: string): Promise<LiveStatus | null> {
    const rec = await (await p.hikeStore()).get(hikeId);
    if (!rec) return null;
    const now = clock();
    const { samples, unsyncedFixes, batteryLevel } = await phoneData(hikeId, now);
    const evaluation = evaluateRisk({ now, hike: rec.hike, samples, batteryLevel, sosActive: sosActive(rec) });
    // Display only: a new incident here is "saved on this phone" (queued if we know we are offline).
    const { rec: next, incident } = offlineStep(rec, evaluation, makeId, lastNetwork === 'OFFLINE');
    return buildStatus(next, evaluation, incident, lastNetwork, unsyncedFixes, samples, now);
  }

  /**
   * The live status with the server. A server that cannot be reached (or a session that is not
   * live) means: build it from the phone's copy, say OFFLINE, keep everything for later.
   */
  async function syncStatus(hikeId: string): Promise<LiveStatus> {
    const { session, live } = await loadSessionInfo();
    if (!session) throw new ApiError('NOT_SIGNED_IN', 'Please sign in first.');
    const userId = session.userId;
    const now = clock();
    const store = await p.hikeStore();
    let rec: LocalHikeRecord | null = await store.get(hikeId);

    let server: Awaited<ReturnType<typeof loadServerView>> | null = null;
    if (live) {
      try {
        server = await withTimeout(loadServerView(hikeId, now), SERVER_TIMEOUT);
      } catch (e) {
        if (!rec) throw e instanceof ApiError ? e : new ApiError('NOT_FOUND', 'Hike not found.');
      }
    }
    if (!rec && !server) throw new ApiError('NOT_FOUND', 'Hike not found.');
    if (server) {
      // GPS fixes recorded on the phone → server (idempotent). Best effort: a failure keeps them for next time.
      await withTimeout(uploadFixes(db(), await p.pointSink(), hikeId, clock), SERVER_TIMEOUT).catch(() => {});
    }
    // A hike closed on this phone stays closed (rule 03), even if the server has not heard yet.
    const closedHere = rec !== null && rec.hike.status !== 'ACTIVE';
    rec = { ...(rec ?? newRecord(server!.hike, userId)), hike: closedHere || !server ? rec!.hike : server.hike };
    const hike = rec.hike;

    const { samples: localSamples, unsyncedFixes, batteryLevel } = await phoneData(hikeId, now);
    const samples = sanitizeSamples([...localSamples, ...(server?.samples ?? [])], now);

    if (hike.status === 'ACTIVE') {
      await p.tracking.ensure(hike.id).catch(() => { /* the live screen shows the GPS state honestly */ });
    }

    const evaluation = evaluateRisk({ now, hike, samples, batteryLevel, sosActive: sosActive(rec, server?.incident ?? null) });

    let incident: Incident | null = null;
    let online = server !== null;
    if (server) {
      try {
        // Closed hike: only read the server's incident, never open or raise one (rule 03).
        const written = hike.status !== 'ACTIVE' ? server.incident : await withTimeout(
          writeIncident(hike, server.incident, incidentBase(rec, server.incident), evaluation, userId),
          SERVER_TIMEOUT,
        );
        const hadSos = rec.sosRequestedAt !== null;
        rec = onlineStep(rec, hike, written);
        // The server has the SOS (or the hike is closed): only now may the phone forget the request.
        if (hadSos && rec.sosRequestedAt === null) await store.clearSos(hikeId);
        incident = written;
      } catch {
        online = false; // the server answered the read but not the write: treat as offline
      }
    }
    if (!online) {
      const step = offlineStep(rec, evaluation, makeId, true);
      rec = step.rec;
      incident = step.incident;
    }
    await store.put(rec);
    lastNetwork = online ? 'ONLINE' : 'OFFLINE';
    return buildStatus(rec, evaluation, incident, lastNetwork, unsyncedFixes, samples, now);
  }

  return {
    // ── Sign-in ──
    getSession: loadSession,

    async requestSignInCode(email) {
      const clean = email.trim().toLowerCase();
      if (!EMAIL.test(clean)) throw new ApiError('INVALID_INPUT', 'Enter a valid email.');
      const { error } = await withTimeout(db().auth.signInWithOtp({ email: clean, options: { shouldCreateUser: true } }), ACTION_TIMEOUT)
        .catch(() => ({ error: new Error('timeout') }));
      if (error) throw new ApiError('INVALID_INPUT', 'Could not send the code. Try again in a minute.');
    },

    async verifySignInCode(email, code) {
      const result = await withTimeout(db().auth.verifyOtp({
        email: email.trim().toLowerCase(),
        token: code.trim(),
        type: 'email',
      }), ACTION_TIMEOUT).catch(() => null);
      if (!result) throw new Error('Sign-in timed out (no network?)');
      const { data, error } = result;
      if (error || !data.user) throw new ApiError('INVALID_CODE', 'Wrong or expired code.');
      const meta = (data.user.user_metadata as { display_name?: unknown } | undefined)?.display_name;
      return { userId: data.user.id, email: data.user.email ?? email, displayName: typeof meta === 'string' && meta.trim() ? meta.trim() : null };
    },

    async signOut() {
      const session = await loadSession();
      if (session) await AsyncStorage.removeItem(contactsCacheKey(session.userId)).catch(() => {});
      await AsyncStorage.removeItem(IDENTITY_KEY).catch(() => {});
      await db().auth.signOut();
    },

    /**
     * Name → the `profiles` row (RLS: own row only) that the server's alert reads first, and the user's
     * metadata (so the app shows it at once). Language → the user's metadata, read by the server's alert job.
     */
    async updateProfile(update) {
      const userId = await requireUserId();
      const data: Record<string, string> = {};
      if (update.displayName !== undefined) {
        const name = update.displayName.trim();
        if (!name || name.length > 80) throw new ApiError('INVALID_INPUT', 'Name is required.');
        check(await withTimeout(Promise.resolve(
          db().from('profiles').upsert({ id: userId, display_name: name }, { onConflict: 'id' }),
        ), ACTION_TIMEOUT), 'Save name');
        data.display_name = name;
      }
      if (update.lang) data.lang = update.lang;
      if (Object.keys(data).length === 0) return;
      const { error } = await withTimeout(db().auth.updateUser({ data }), ACTION_TIMEOUT);
      if (error) throw new Error(`Save profile failed: ${error.message}`);
      // The remembered identity (offline start) shows the new name too.
      if (data.display_name) {
        const cached = await AsyncStorage.getItem(IDENTITY_KEY).catch(() => null);
        try {
          if (cached) await AsyncStorage.setItem(IDENTITY_KEY, JSON.stringify({ ...JSON.parse(cached), displayName: data.display_name }));
        } catch { /* only a cache */ }
      }
    },

    // ── Contacts ──
    async listContacts() {
      const userId = await requireUserId();
      const key = contactsCacheKey(userId);
      try {
        // Works before and after the Telegram migration: without it, Telegram simply stays off.
        let result: Result = await withTimeout(
          Promise.resolve(db().from('trusted_contacts').select(CONTACT_COLUMNS).order('created_at')),
          SERVER_TIMEOUT,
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
      let result: Result = await withTimeout(insert(CONTACT_COLUMNS), ACTION_TIMEOUT);
      // Before the Telegram migration the column is missing; the failed request inserted nothing, so retry.
      if (isMissingColumn(result)) result = await withTimeout(insert(CONTACT_COLUMNS_BEFORE_TELEGRAM), ACTION_TIMEOUT);
      const row = check(result, 'Add contact') as ContactRow;
      return toContact(row);
    },

    async removeContact(contactId) {
      await requireUserId();
      check(await withTimeout(Promise.resolve(db().from('trusted_contacts').delete().eq('id', contactId)), ACTION_TIMEOUT), 'Remove contact');
    },

    // ── Hikes ──
    getActiveHike,

    async startHike(plan: HikePlan) {
      const userId = await requireUserId();
      const destination = plan.destination.trim();
      if (!destination) throw new ApiError('INVALID_INPUT', 'Destination is required.');
      if (plan.plannedReturnAt <= clock()) throw new ApiError('INVALID_INPUT', 'Return time must be in the future.');

      // Each server step has a time limit (weak signal at the trailhead must not freeze "Start hike").
      // The location permission dialog below has none: the hiker may take their time there.
      const { count } = await withTimeout(Promise.resolve(db().from('trusted_contacts').select('id', { count: 'exact', head: true })), ACTION_TIMEOUT);
      if (!count) throw new ApiError('NO_CONTACT', 'Add a trusted contact first.');
      if (await withTimeout(fetchActiveHike(), ACTION_TIMEOUT)) throw new ApiError('HIKE_ALREADY_ACTIVE', 'Finish your current hike first.');
      // Ask for GPS BEFORE creating the hike: no hike on the server that nobody can record.
      await p.tracking.requestPermissions();

      const hikeId = makeId(); // generated on the device: safe to retry offline later (stage 3)
      const inserted = await withTimeout(Promise.resolve(db()
        .from('hikes')
        .insert({
          id: hikeId,
          user_id: userId,
          destination,
          route: plan.route,
          started_at: new Date(clock()).toISOString(),
          planned_return_at: new Date(plan.plannedReturnAt).toISOString(),
          status: 'ACTIVE',
        })
        .select('id, destination, route, started_at, planned_return_at, status')
        .single()), ACTION_TIMEOUT).catch((e) => {
        // No answer in time: the insert may still arrive later. Cancel that hike (best effort), so a hike
        // the phone does not record can never wait on the server and alert the contact by itself.
        void Promise.resolve(db().from('hikes').update({ status: 'CANCELLED' }).eq('id', hikeId).eq('status', 'ACTIVE')).catch(() => {});
        throw e;
      });
      const row = check(inserted, 'Start hike') as HikeRow;

      try {
        await p.tracking.start(row.id);
      } catch (e) {
        // A hike we cannot record must not look ACTIVE (the server would escalate it later).
        await p.tracking.stop().catch(() => {});
        await db().from('hikes').update({ status: 'CANCELLED' }).eq('id', row.id).eq('status', 'ACTIVE');
        throw e;
      }
      const hike = toHike(row);
      await (await p.hikeStore()).put(newRecord(hike, userId)); // the phone's copy, for offline use
      return hike;
    },

    /**
     * "I'm back safe": works without network. GPS stops and the hike closes ON THE PHONE first;
     * then the server is told (now, or later by flushFinishes). Never throws because of the network.
     */
    async finishHike(hikeId) {
      await requireUserId();
      // Stop GPS FIRST and locally: tracking must end even if the network call below fails.
      await p.tracking.stop().catch((e) =>
        console.warn('[gps] could not stop tracking:', e instanceof Error ? e.message : e),
      );
      const store = await p.hikeStore();
      const at = clock();
      // In the hike's queue: no sync of this hike runs at the same time.
      await serial(hikeId, async () => {
        await store.requestFinish(hikeId, at);
        await withTimeout(finishOnServer(hikeId, at), SERVER_TIMEOUT)
          .then(() => store.clearFinish(hikeId))
          .catch(() => { /* offline: pendingBackSafe() tells the home screen; sent later */ });
      });
    },

    async pendingBackSafe() {
      const session = await loadSession();
      if (!session) return [];
      return (await p.hikeStore()).pendingFinishes(session.userId);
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
            SERVER_TIMEOUT,
          ),
          'Load past hikes',
        ) as HikeRow[];
        return rows.map(toHike);
      } catch {
        return []; // offline: the history is not needed to plan or to get help
      }
    },

    // ── Live hike ──
    /** The phone's copy at once (also offline); a full sync runs behind it and reaches subscribers. */
    async getLiveStatus(hikeId) {
      const local = await localStatus(hikeId).catch(() => null);
      if (local) {
        void refresh(hikeId).catch(() => {});
        return local;
      }
      return refresh(hikeId);
    },

    subscribeLiveStatus(hikeId, onChange) {
      let stopped = false;
      let gotFull = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const fn = (s: LiveStatus) => { if (!stopped) { gotFull = true; onChange(s); } };
      if (!listeners.has(hikeId)) listeners.set(hikeId, new Set());
      listeners.get(hikeId)!.add(fn);
      // 1. Instantly from the phone (the SOS buttons must not wait for the network).
      localStatus(hikeId).then((s) => { if (s && !stopped && !gotFull) onChange(s); }, () => {});
      // 2. Then with the server, again and again; the next sync starts only after the last one ended.
      const loop = () => {
        refresh(hikeId).catch(() => { /* keep going; the screen shows the last status */ }).finally(() => {
          if (!stopped) timer = setTimeout(loop, POLL);
        });
      };
      loop();
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        listeners.get(hikeId)?.delete(fn);
      };
    },

    /**
     * SOS: stored on the phone FIRST (one atomic insert, no network), answered at once from the
     * phone, then uploaded by a queued sync that reaches the live screen as soon as it is done.
     */
    async sendSos(hikeId) {
      const store = await p.hikeStore();
      if (!(await store.get(hikeId))) await refresh(hikeId); // never seen on this phone: ask once
      const rec = await store.get(hikeId);
      if (!rec) throw new ApiError('NOT_FOUND', 'Hike not found.');
      if (rec.hike.status !== 'ACTIVE') throw new ApiError('NOT_FOUND', 'This hike is already closed.');
      await store.requestSos(hikeId, clock());
      const status = await localStatus(hikeId);
      if (!status?.incident) throw new Error('SOS could not be recorded.');
      emit(status);
      void refresh(hikeId).catch(() => {});
      return status.incident;
    },
  };
}
