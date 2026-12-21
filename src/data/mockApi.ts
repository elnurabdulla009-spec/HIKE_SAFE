// ─────────────────────────────────────────────────────────────────────────────
// Fake backend for building screens before the real one exists.
// Data lives in memory only (lost on reload). Uses the REAL risk engine,
// so the screens show realistic scores, levels and reasons.
//
// Sign-in code is always 123456.
// The demo world (time, where the phone is, GPS, battery, network) is a SimState
// (src/domain/simulation.ts), changed by the Simulator screen or by quick presets
// (`mockControls.setScenario(...)`, used by Pilot mode and tests).
// ─────────────────────────────────────────────────────────────────────────────
import { advanceDelivery, applyEvaluation, resolveIncident } from '../domain/incident.ts';
import { evaluateRisk, usableSamples } from '../domain/risk.ts';
import { adjustSim, presetSim, shiftedHike, SIM_DEFAULT, simulateSamples, type SimPreset, type SimState } from '../domain/simulation.ts';
import type { Hike, Incident } from '../domain/types.ts';
import { loadJson, removeKey, saveJson } from '../lib/kvStore.ts';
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

const MIN = 60_000;
const DEMO_CODE = '123456';
const E164 = /^\+[1-9]\d{7,14}$/;

export type MockScenario = SimPreset;

let seq = 0;
const id = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++seq}`;
const delay = (ms = 300) => new Promise((r) => setTimeout(r, ms));

const state = {
  session: null as Session | null,
  contacts: [] as TrustedContact[],
  hikes: [] as Hike[],
  incidents: new Map<string, Incident>(), // hikeId → incident
  sos: new Set<string>(),
  /** Last quick preset (for highlighting in Pilot mode); the world itself is `sim`. */
  scenario: 'WALKING' as MockScenario,
  sim: { ...SIM_DEFAULT } as SimState,
  listeners: new Map<string, Set<(s: LiveStatus) => void>>(),
};

// ── Persistence: a page reload (F5) keeps the demo data ──────────────────────
const STORAGE_KEY = 'hikesafe.mock.v1';
const SCENARIOS: MockScenario[] = ['WALKING', 'RESTING', 'GPS_LOST', 'OVERDUE', 'OFFLINE', 'LOW_BATTERY', 'OFF_ROUTE'];

interface StoredState {
  v: 1;
  session: Session | null;
  contacts: TrustedContact[];
  hikes: Hike[];
  incidents: [string, Incident][];
  sos: string[];
  scenario: MockScenario;
  /** Added later; older saved data without it starts from the default world. */
  sim?: SimState;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
function validSim(x: unknown): x is SimState {
  if (!isObj(x)) return false;
  const p = x.position;
  return num(x.timeShiftMin) && num(x.stillMin) && num(x.gpsLostMin) && num(x.battery) && typeof x.online === 'boolean'
    && (x.direction === 'OUT' || x.direction === 'BACK') && (p === null || (isObj(p) && num(p.lat) && num(p.lng)));
}

/** Accepts stored data only if it has the expected shape; anything else → start fresh. */
function validateStored(raw: unknown): StoredState | null {
  if (!isObj(raw) || raw.v !== 1) return null;
  const { session, contacts, hikes, incidents, sos, scenario } = raw;
  if (session !== null && !(isObj(session) && typeof session.userId === 'string' && typeof session.email === 'string')) return null;
  if (!Array.isArray(contacts) || !contacts.every((c) => isObj(c) && typeof c.id === 'string' && typeof c.name === 'string')) return null;
  if (!Array.isArray(hikes) || !hikes.every((h) => isObj(h) && typeof h.id === 'string' && typeof h.status === 'string'
    && typeof h.startedAt === 'number' && typeof h.plannedReturnAt === 'number' && Array.isArray(h.route))) return null;
  if (!Array.isArray(incidents) || !incidents.every((e) => Array.isArray(e) && typeof e[0] === 'string' && isObj(e[1]) && typeof e[1].status === 'string')) return null;
  if (!Array.isArray(sos) || !sos.every((s) => typeof s === 'string')) return null;
  if (!SCENARIOS.includes(scenario as MockScenario)) return null;
  return raw as unknown as StoredState;
}

function persist() {
  const stored: StoredState = {
    v: 1,
    session: state.session,
    contacts: state.contacts,
    hikes: state.hikes,
    incidents: [...state.incidents.entries()],
    sos: [...state.sos],
    scenario: state.scenario,
    sim: state.sim,
  };
  saveJson(STORAGE_KEY, stored);
}

function hydrate() {
  const s = loadJson(STORAGE_KEY, validateStored);
  state.session = s?.session ?? null;
  state.contacts = s?.contacts ?? [];
  state.hikes = s?.hikes ?? [];
  state.incidents = new Map(s?.incidents ?? []);
  state.sos = new Set(s?.sos ?? []);
  state.scenario = s?.scenario ?? 'WALKING';
  state.sim = validSim(s?.sim) ? { ...s!.sim! } : { ...SIM_DEFAULT };
}

hydrate();

function requireSession(): Session {
  if (!state.session) throw new ApiError('NOT_SIGNED_IN', 'Please sign in first.');
  return state.session;
}

function findHike(hikeId: string): Hike {
  const hike = state.hikes.find((h) => h.id === hikeId);
  if (!hike) throw new ApiError('NOT_FOUND', 'Hike not found.');
  return hike;
}

function buildStatus(stored: Hike): LiveStatus {
  // The simulated world: the same hike, with its times moved back by the simulated time shift.
  const now = Date.now();
  const hike = shiftedHike(stored, state.sim);
  const samples = simulateSamples(hike, state.sim, now);
  const evaluation = evaluateRisk({ now, hike, samples, batteryLevel: state.sim.battery, sosActive: state.sos.has(hike.id) });
  const offline = !state.sim.online;

  let incident = applyEvaluation(hike, state.incidents.get(hike.id) ?? null, evaluation, () => id('inc'));
  if (incident) {
    // A queue is not a rescue (RULE 04): offline, the alert only waits on the phone.
    incident = advanceDelivery(incident, offline ? 'QUEUED_OFFLINE' : 'SENT_TO_SERVER');
    // Simulates the server's Telegram delivery (src/server/notify.ts): only online, and only to a connected contact.
    if (!offline && incident.status === 'OPEN' && state.contacts.some((c) => c.telegramConnected)) {
      incident = advanceDelivery(incident, 'CONTACT_NOTIFIED');
    }
    state.incidents.set(hike.id, incident);
    persist();
  }

  // Only fixes the risk engine trusts.
  const track = usableSamples(samples, now).slice(-TRACK_LIMIT);
  return {
    hike,
    evaluation,
    incident,
    network: offline ? 'OFFLINE' : 'ONLINE',
    queuedEvents: offline ? 12 : 0,
    // The demo SOS made offline never reached the "server" until the network comes back.
    sosPending: offline && state.sos.has(hike.id) && incident !== null &&
      (incident.delivery === 'LOCAL_ONLY' || incident.delivery === 'QUEUED_OFFLINE'),
    lastFixAt: track.at(-1)?.timestamp ?? null,
    track,
  };
}

function notifyActive() {
  state.hikes.filter((h) => h.status === 'ACTIVE').forEach((h) => notify(h.id));
}

function notify(hikeId: string) {
  const hike = state.hikes.find((h) => h.id === hikeId);
  const subs = state.listeners.get(hikeId);
  if (!hike || !subs) return;
  const status = buildStatus(hike);
  subs.forEach((fn) => fn(status));
}

export const mockApi: HikeSafeApi = {
  async getSession() {
    await delay(100);
    return state.session;
  },

  async requestSignInCode(email) {
    await delay();
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new ApiError('INVALID_INPUT', 'Enter a valid email.');
  },

  async verifySignInCode(email, code) {
    await delay();
    if (code !== DEMO_CODE) throw new ApiError('INVALID_CODE', 'Wrong code. (Mock code is 123456.)');
    state.session = { userId: 'mock-user', email, displayName: null };
    persist();
    return state.session;
  },

  async signOut() {
    await delay(100);
    state.session = null;
    persist();
  },

  async updateProfile(p) {
    await delay(100);
    const session = requireSession();
    if (p.displayName !== undefined) {
      const name = p.displayName.trim();
      if (!name || name.length > 80) throw new ApiError('INVALID_INPUT', 'Name is required.');
      state.session = { ...session, displayName: name };
      persist();
    }
    // The demo has no server: the language only matters for the (simulated) contact message.
  },

  async listContacts() {
    requireSession();
    await delay();
    return [...state.contacts];
  },

  async addContact(input: NewContact) {
    requireSession();
    await delay();
    if (!input.name.trim()) throw new ApiError('INVALID_INPUT', 'Name is required.');
    if (!E164.test(input.phone)) throw new ApiError('INVALID_INPUT', 'Phone must look like +77011234567.');
    // The demo has no Telegram bot: no link; "connecting" is simulated with mockControls.connectTelegram().
    const contact: TrustedContact = { id: id('contact'), name: input.name.trim(), phone: input.phone, telegramConnected: false, telegramLink: null };
    state.contacts.push(contact);
    persist();
    return contact;
  },

  async removeContact(contactId) {
    requireSession();
    await delay();
    state.contacts = state.contacts.filter((c) => c.id !== contactId);
    persist();
  },

  async getActiveHike() {
    requireSession();
    await delay(100);
    return state.hikes.find((h) => h.status === 'ACTIVE') ?? null;
  },

  async startHike(plan: HikePlan) {
    requireSession();
    await delay();
    if (state.contacts.length === 0) throw new ApiError('NO_CONTACT', 'Add a trusted contact first.');
    if (state.hikes.some((h) => h.status === 'ACTIVE')) throw new ApiError('HIKE_ALREADY_ACTIVE', 'Finish your current hike first.');
    if (!plan.destination.trim()) throw new ApiError('INVALID_INPUT', 'Destination is required.');
    if (plan.plannedReturnAt <= Date.now()) throw new ApiError('INVALID_INPUT', 'Return time must be in the future.');
    const hike: Hike = {
      id: id('hike'),
      destination: plan.destination.trim(),
      route: plan.route,
      startedAt: Date.now(),
      plannedReturnAt: plan.plannedReturnAt,
      status: 'ACTIVE',
    };
    state.hikes.push(hike);
    // A new hike starts in a normal world (no leftover simulated time or position).
    state.sim = { ...SIM_DEFAULT };
    state.scenario = 'WALKING';
    persist();
    return hike;
  },

  async finishHike(hikeId) {
    requireSession();
    await delay();
    const hike = findHike(hikeId);
    hike.status = 'COMPLETED';
    const incident = state.incidents.get(hikeId);
    if (incident) state.incidents.set(hikeId, resolveIncident(incident, Date.now()));
    state.sos.delete(hikeId);
    persist();
    notify(hikeId);
  },

  async pendingBackSafe() {
    return []; // the demo "server" always gets "I'm back safe" at once
  },

  async listPastHikes() {
    requireSession();
    await delay();
    return state.hikes.filter((h) => h.status !== 'ACTIVE').sort((a, b) => b.startedAt - a.startedAt);
  },

  async getLiveStatus(hikeId) {
    requireSession();
    await delay(150);
    return buildStatus(findHike(hikeId));
  },

  subscribeLiveStatus(hikeId, onChange) {
    const subs = state.listeners.get(hikeId) ?? new Set();
    subs.add(onChange);
    state.listeners.set(hikeId, subs);
    notify(hikeId);
    const timer = setInterval(() => notify(hikeId), 5_000); // real API pushes on change
    return () => {
      clearInterval(timer);
      subs.delete(onChange);
    };
  },

  async sendSos(hikeId) {
    requireSession();
    await delay();
    const hike = findHike(hikeId);
    if (hike.status !== 'ACTIVE') throw new ApiError('NOT_FOUND', 'This hike is already closed.');
    state.sos.add(hikeId);
    persist();
    const status = buildStatus(hike);
    notify(hikeId);
    return status.incident!;
  },
};

/** Development-only helpers for the mock. Not part of the real API. */
export const mockControls = {
  /** Quick preset: replaces the whole simulated world (Pilot mode, tests). */
  setScenario(s: MockScenario) {
    state.scenario = s;
    const active = state.hikes.find((h) => h.status === 'ACTIVE');
    state.sim = active ? presetSim(s, active, Date.now()) : { ...SIM_DEFAULT };
    persist();
    notifyActive();
  },
  /** The simulated world (Simulator screen). */
  get sim(): SimState {
    return state.sim;
  },
  setSim(patch: Partial<SimState>) {
    // Keep the world possible (e.g. "standing still 2 h" moves the clock forward on a fresh hike).
    const active = state.hikes.find((h) => h.status === 'ACTIVE');
    state.sim = active ? adjustSim(state.sim, patch, active, Date.now()) : { ...state.sim, ...patch };
    persist();
    notifyActive();
  },
  /** Demo: is SOS active for this hike? (The Simulator recomputes the world locally.) */
  isSos(hikeId: string): boolean {
    return state.sos.has(hikeId);
  },
  /** The stored (real-time) active hike, for the Simulator's timeline. */
  activeHike(): Hike | null {
    return state.hikes.find((h) => h.status === 'ACTIVE') ?? null;
  },
  get scenario() {
    return state.scenario;
  },
  /** Demo: pretend the contact opened the Telegram link and tapped Start. */
  connectTelegram(contactId: string) {
    const c = state.contacts.find((x) => x.id === contactId);
    if (!c) return;
    c.telegramConnected = true;
    persist();
    notifyActive();
  },
  /** "Reset demo": wipes ALL demo data, in memory and in storage (pilot logs are separate). */
  reset() {
    state.session = null;
    state.contacts = [];
    state.hikes = [];
    state.incidents.clear();
    state.sos.clear();
    state.scenario = 'WALKING';
    state.sim = { ...SIM_DEFAULT };
    removeKey(STORAGE_KEY);
  },
  /** Tests only: forget memory and load again from storage, like a page reload (F5). */
  reloadFromStorage() {
    hydrate();
  },
};
