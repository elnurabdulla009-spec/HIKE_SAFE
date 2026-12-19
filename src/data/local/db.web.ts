// Web (GitHub Pages demo): no on-device SQLite. The demo runs on the mock backend.
import type { HikeStore } from './hikeStore.ts';
import type { PointSink } from './pointSink.ts';
import type { SqlDb } from './sqlDb.ts';

export function getLocalDb(): Promise<SqlDb> {
  return Promise.reject(new Error('The on-device database is not available on the web demo.'));
}

export function getPointSink(): Promise<PointSink> {
  return Promise.reject(new Error('The on-device database is not available on the web demo.'));
}

export function getHikeStore(): Promise<HikeStore> {
  return Promise.reject(new Error('The on-device database is not available on the web demo.'));
}
