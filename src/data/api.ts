// ─────────────────────────────────────────────────────────────────────────────
// HIKE SAFE — the contract between frontend (screens) and backend (data layer).
//
// Frontend: call ONLY these functions. Never import supabase or SQLite in a screen.
// Backend:  implement this interface for real (Supabase + SQLite + sync queue).
//
// Changing this file changes the agreement: discuss it with your teammate first,
// and change it in a Pull Request that both of you review.
// ─────────────────────────────────────────────────────────────────────────────
import type { Hike, Incident, LatLng, LocationSample, RiskEvaluation } from '../domain/types.ts';

export interface Session {
  userId: string;
  email: string;
  displayName: string | null;
}

export interface TrustedContact {
  id: string;
  name: string;
  /** E.164 format, e.g. "+77011234567". */
  phone: string | null;
  /** True once the contact has started the HIKE SAFE Telegram bot. */
  telegramConnected: boolean;
  /**
   * Personal link the contact opens to connect Telegram (t.me/<bot>?start=<secret code>).
   * null when no bot is configured (e.g. the demo). Only the server can mark a contact as connected.
   */
  telegramLink: string | null;
}

/** How the hiker appears in alerts: name and the language contacts get messages in. */
export interface ProfileUpdate {
  /** 1–80 characters. */
  displayName?: string;
  lang?: 'en' | 'ru' | 'kk';
}

export interface NewContact {
  name: string;
  phone: string;
}

export interface HikePlan {
  destination: string;
  /** Optional planned route; empty array = no route. */
  route: LatLng[];
  /** Epoch ms. Must be in the future. */
  plannedReturnAt: number;
}

export type NetworkState = 'ONLINE' | 'OFFLINE';

/** Everything the live hike screen needs, in one object. */
export interface LiveStatus {
  hike: Hike;
  evaluation: RiskEvaluation;
  incident: Incident | null;
  network: NetworkState;
  /** Events stored on the phone, not yet on the server. */
  queuedEvents: number;
  /**
   * SOS was confirmed on this phone but the server does not have it yet (no network).
   * The screen must say so: the contact has NOT been told by the app (rule 04).
   */
  sosPending: boolean;
  /** Epoch ms of the last usable GPS fix, or null. */
  lastFixAt: number | null;
  /**
   * Recent usable GPS fixes for the map, oldest first (at most TRACK_LIMIT). Empty if none.
   * The last one is the latest KNOWN position: if evaluation.gps is not FRESH, show it as
   * "last known", never as "here now" (rule 01).
   */
  track: LocationSample[];
}

export const TRACK_LIMIT = 200;

/** Errors the UI should show to the user. Anything else = unexpected bug. */
export type ApiErrorCode =
  | 'NOT_SIGNED_IN'
  | 'INVALID_CODE'
  | 'INVALID_INPUT'
  | 'HIKE_ALREADY_ACTIVE'
  | 'NO_CONTACT'
  | 'NOT_FOUND'
  | 'LOCATION_PERMISSION_DENIED';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  constructor(code: ApiErrorCode, message: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

export interface HikeSafeApi {
  // ── Sign-in (email + 6-digit code; no passwords to leak) ──
  getSession(): Promise<Session | null>;
  requestSignInCode(email: string): Promise<void>;
  verifySignInCode(email: string, code: string): Promise<Session>;
  signOut(): Promise<void>;
  /**
   * Saves the hiker's name and/or app language for the server's alerts (the contact sees this name, in this
   * language). Throws INVALID_INPUT for an empty or too long name. Needs network on the real backend.
   */
  updateProfile(p: ProfileUpdate): Promise<void>;

  // ── Trusted contacts ──
  listContacts(): Promise<TrustedContact[]>;
  /** Throws INVALID_INPUT if the phone is not E.164. */
  addContact(input: NewContact): Promise<TrustedContact>;
  removeContact(id: string): Promise<void>;

  // ── Hikes ──
  getActiveHike(): Promise<Hike | null>;
  /**
   * Saves the plan locally, starts GPS tracking, syncs when online.
   * Throws NO_CONTACT (no trusted contact yet), HIKE_ALREADY_ACTIVE,
   * INVALID_INPUT (return time in the past), LOCATION_PERMISSION_DENIED.
   */
  startHike(plan: HikePlan): Promise<Hike>;
  /** "I'm back safe." Stops tracking, closes the hike and any open incident. */
  finishHike(hikeId: string): Promise<void>;
  listPastHikes(): Promise<Hike[]>;
  /**
   * "I'm back safe" was pressed without network and the server does not know yet: until it does,
   * the server may still alert the contact. The home screen says so. Empty when all is sent.
   */
  pendingBackSafe(): Promise<{ hikeId: string; destination: string; finishedAt: number }[]>;

  // ── Live hike ──
  getLiveStatus(hikeId: string): Promise<LiveStatus>;
  /** Calls `onChange` whenever the status changes. Returns an unsubscribe function. */
  subscribeLiveStatus(hikeId: string, onChange: (s: LiveStatus) => void): () => void;
  /** Manual SOS. The UI must ask for confirmation BEFORE calling this. */
  sendSos(hikeId: string): Promise<Incident>;
}
