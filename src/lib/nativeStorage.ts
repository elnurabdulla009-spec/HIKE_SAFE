// Phones: make kvStore (language, pilot logs, mock demo data) survive an app restart.
// kvStore needs a SYNCHRONOUS store (it is read before the first screen renders);
// expo-sqlite's kv-store offers exactly that. Imported first by the root index.js.
import Storage from 'expo-sqlite/kv-store';
import { setStorageBackend } from './kvStore.ts';

try {
  setStorageBackend({
    getItem: (key) => Storage.getItemSync(key),
    setItem: (key, value) => Storage.setItemSync(key, value),
    removeItem: (key) => { Storage.removeItemSync(key); },
  });
} catch {
  // Keep the in-memory fallback: storage problems never crash the app.
}
