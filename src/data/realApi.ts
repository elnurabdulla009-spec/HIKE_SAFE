// Real backend on the phone: wires the phone's parts (Supabase client, AsyncStorage, SQLite,
// background GPS) into the platform-free core (realApiCore.ts, tested in node).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ensureTracking, requestTrackingPermissions, startTracking, stopTracking } from '../lib/locationTask';
import { getSupabase } from '../lib/supabase.ts';
import type { HikeSafeApi } from './api.ts';
import { getHikeStore, getLocalDb, getPointSink } from './local/db';
import { getBattery } from './local/trackingState.ts';
import { createRealApiCore } from './realApiCore.ts';

export function createRealApi(): HikeSafeApi {
  return createRealApiCore({
    db: getSupabase,
    storage: AsyncStorage,
    hikeStore: getHikeStore,
    pointSink: getPointSink,
    battery: async () => getBattery(await getLocalDb()),
    tracking: {
      requestPermissions: requestTrackingPermissions,
      start: startTracking,
      stop: stopTracking,
      ensure: ensureTracking,
    },
  });
}
