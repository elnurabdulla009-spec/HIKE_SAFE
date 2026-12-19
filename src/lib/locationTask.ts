// ─────────────────────────────────────────────────────────────────────────────
// Background GPS: the OS wakes this task with batches of fixes, even with the screen off.
// Android shows a foreground-service notification the whole time (honest: the hiker always
// sees that the hike is being recorded) — that notification is also what keeps it alive.
//
// IMPORTANT: defineTask() must run in the GLOBAL scope when the bundle loads, because the
// OS may start the app headless just to deliver locations. That is why the root
// `index.js` imports this file before expo-router.
//
// Flow: device fix → sanitizeSamples → local SQLite (PointSink). LOCAL FIRST: nothing here
// needs the network. Uploading to Supabase is the sync stage.
//
// Battery-aware: the GPS interval follows trackingProfileFor(battery). The profile is chosen
// when tracking starts and re-checked whenever the app is open (ensureTracking). The task
// itself only RECORDS the battery level: restarting the location service from the background
// is restricted on newer Android versions and could stop tracking altogether.
//
// Expo Go cannot run background location. There we record only while the app is open
// (foreground watch), so `npm run start:real` still works for quick tests.
// Web: see locationTask.web.ts (no GPS recording on the web demo).
// ─────────────────────────────────────────────────────────────────────────────
import * as Battery from 'expo-battery';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { PermissionsAndroid, Platform } from 'react-native';
import { ApiError } from '../data/api.ts';
import { getLocalDb, getPointSink } from '../data/local/db';
import { uploadFixes } from '../data/pointUpload.ts';
import { withTimeout } from './timeout.ts';
import { getSupabase } from './supabase.ts';
import {
  clearTrackedHikeId,
  getTrackedHikeId,
  getTrackingProfile,
  setBattery,
  setTrackedHikeId,
  setTrackingProfile,
} from '../data/local/trackingState.ts';
import { fromDeviceLocation, sanitizeSamples, trackingProfileFor, type TrackingProfile } from '../domain/tracking.ts';
import { getLang } from '../i18n/index.ts';
import { STRINGS } from '../i18n/strings.ts';

export const LOCATION_TASK = 'hikesafe-background-location';

/** Expo Go (the store app) has no background location. */
const IN_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

function taskOptions(p: TrackingProfile): Location.LocationTaskOptions {
  const t = STRINGS[getLang()].tracking;
  return {
    accuracy: Location.Accuracy.High,
    timeInterval: p.timeIntervalMs, // Android
    distanceInterval: p.distanceIntervalM, // 0: a resting hiker must still get fixes (rule 01)
    // iOS: tell the OS this is a walk, and never pause by itself — a resting hiker still matters.
    activityType: Location.ActivityType.Fitness,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    // Android: a visible notification is required for a background location service.
    foregroundService: {
      notificationTitle: t.notificationTitle,
      notificationBody: t.notificationBody,
      notificationColor: '#1f3d2b',
    },
  };
}

async function readBattery(): Promise<number | null> {
  try {
    const level = await Battery.getBatteryLevelAsync();
    return Number.isFinite(level) && level >= 0 && level <= 1 ? level : null; // -1 = unknown
  } catch {
    return null;
  }
}

async function recordBattery(): Promise<number | null> {
  const level = await readBattery();
  if (level !== null) await setBattery(await getLocalDb(), { level, at: Date.now() });
  return level;
}

async function store(hikeId: string, locations: Location.LocationObject[]): Promise<void> {
  const samples = sanitizeSamples(locations.map(fromDeviceLocation), Date.now());
  await (await getPointSink()).add(hikeId, samples);
}

/**
 * Screen off, app in the background: still send the fixes to the server now and then, so the
 * server knows the last position even if the phone dies later (the Telegram map pin).
 * At most once a minute, never longer than 15 s, and never blocking the recording.
 */
const UPLOAD_EVERY_MS = 60_000;
let lastUploadTry = 0;
async function tryUpload(hikeId: string): Promise<void> {
  if (process.env.EXPO_PUBLIC_API !== 'real' || Date.now() - lastUploadTry < UPLOAD_EVERY_MS) return;
  lastUploadTry = Date.now();
  await withTimeout(uploadFixes(getSupabase(), await getPointSink(), hikeId), 15_000);
}

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
  if (error) {
    console.warn('[gps] task error:', error.message);
    return;
  }
  try {
    const hikeId = await getTrackedHikeId(await getLocalDb());
    if (!hikeId) {
      // No active hike on this phone: stop. We do not track people outside a hike.
      await stopUpdatesIfRunning();
      return;
    }
    await store(hikeId, data?.locations ?? []);
    await recordBattery();
    await tryUpload(hikeId).catch(() => { /* offline: the fixes wait on the phone */ });
  } catch (e) {
    // Never crash the task: the next batch will try again.
    console.warn('[gps] could not store fixes:', e instanceof Error ? e.message : e);
  }
});

async function stopUpdatesIfRunning(): Promise<void> {
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false)) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  }
}

// ── Expo Go only: record while the app is open ──────────────────────────────
let foregroundWatch: { hikeId: string; sub: Location.LocationSubscription } | null = null;

async function startForegroundWatch(hikeId: string, p: TrackingProfile): Promise<void> {
  foregroundWatch?.sub.remove();
  const sub = await Location.watchPositionAsync(
    { accuracy: Location.Accuracy.High, timeInterval: p.timeIntervalMs, distanceInterval: p.distanceIntervalM },
    (loc) => { store(hikeId, [loc]).catch(() => {}); },
  );
  foregroundWatch = { hikeId, sub };
}

// ── Used by the real API ─────────────────────────────────────────────────────

/**
 * Foreground first, then "Allow all the time". Both are needed to record with the screen off.
 * (Expo Go: foreground only, because it cannot record in the background anyway.)
 */
export async function requestTrackingPermissions(): Promise<void> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') {
    throw new ApiError('LOCATION_PERMISSION_DENIED', 'HIKE SAFE needs location access to record your hike.');
  }
  if (IN_EXPO_GO) return;
  const bg = await Location.requestBackgroundPermissionsAsync();
  if (bg.status !== 'granted') {
    throw new ApiError(
      'LOCATION_PERMISSION_DENIED',
      'Allow location "Always" so your hike is recorded while the screen is off.',
    );
  }
  await requestNotificationPermission();
}

/**
 * Android 13+: without this the "HIKE SAFE is recording your hike" notice is hidden, so the hiker
 * would not SEE that tracking runs. Recording itself works either way, so a "no" does not block.
 */
async function requestNotificationPermission(): Promise<void> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return;
  await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => null);
}

async function startWithProfile(hikeId: string, p: TrackingProfile): Promise<void> {
  if (IN_EXPO_GO) await startForegroundWatch(hikeId, p);
  else await Location.startLocationUpdatesAsync(LOCATION_TASK, taskOptions(p));
  await setTrackingProfile(await getLocalDb(), p.name);
}

export async function startTracking(hikeId: string): Promise<void> {
  // Save the hike id BEFORE starting, so the very first batch knows where to go.
  await setTrackedHikeId(await getLocalDb(), hikeId);
  await startWithProfile(hikeId, trackingProfileFor(await recordBattery()));
}

export async function stopTracking(): Promise<void> {
  // Clear the id first: even if stopping fails, the task will stop itself on its next batch.
  await clearTrackedHikeId(await getLocalDb());
  foregroundWatch?.sub.remove();
  foregroundWatch = null;
  await stopUpdatesIfRunning();
}

/**
 * Called while the app is open (active hike shown). Restarts tracking if the OS stopped it
 * (reboot, app update, Expo Go reload) and switches the battery profile if needed.
 */
export async function ensureTracking(hikeId: string): Promise<void> {
  const db = await getLocalDb();
  const profile = trackingProfileFor(await recordBattery());
  const running = IN_EXPO_GO
    ? foregroundWatch?.hikeId === hikeId
    : await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false);
  const sameHike = (await getTrackedHikeId(db)) === hikeId;

  if (running && sameHike) {
    if ((await getTrackingProfile(db)) !== profile.name) await startWithProfile(hikeId, profile);
    return;
  }
  const permission = IN_EXPO_GO ? await Location.getForegroundPermissionsAsync() : await Location.getBackgroundPermissionsAsync();
  if (permission.status !== 'granted') return; // cannot ask from here; the live screen shows "location unknown"
  await setTrackedHikeId(db, hikeId);
  await startWithProfile(hikeId, profile);
}
