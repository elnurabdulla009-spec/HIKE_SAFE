// Web (GitHub Pages demo): no GPS recording. The demo runs on the mock backend, which never
// calls these. Same exports as locationTask.ts so the shared code type-checks and bundles.
const notOnWeb = async (): Promise<never> => { throw new Error('GPS recording is not available on the web demo.'); };

export const LOCATION_TASK = 'hikesafe-background-location';
export const requestTrackingPermissions = notOnWeb;
export const startTracking = notOnWeb;
export const ensureTracking = async (): Promise<void> => {};
export const stopTracking = async (): Promise<void> => {};
