// App language (English, Russian, Kazakh). The choice is saved on the device; the first time,
// the device language decides. Screens read texts with `const { t } = useI18n()`.
import { useSyncExternalStore } from 'react';
import { loadJson, saveJson } from '../lib/kvStore.ts';
import { STRINGS, type Lang, type Strings } from './strings.ts';
export { distanceText, durationText } from './strings.ts';

export type { Lang, Strings };
export const LANGS: { value: Lang; label: string }[] = [
  { value: 'en', label: 'EN' },
  { value: 'ru', label: 'РУ' },
  { value: 'kk', label: 'ҚАЗ' },
];

const KEY = 'hikesafe.lang.v1';
const isLang = (x: unknown): x is Lang => x === 'en' || x === 'ru' || x === 'kk';

function deviceLang(): Lang {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase();
    return locale.startsWith('ru') ? 'ru' : locale.startsWith('kk') ? 'kk' : 'en';
  } catch {
    return 'en';
  }
}

let current: Lang = loadJson(KEY, (raw) => (isLang(raw) ? raw : null)) ?? deviceLang();
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  saveJson(KEY, lang);
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useI18n(): { lang: Lang; t: Strings; setLang: (l: Lang) => void } {
  const lang = useSyncExternalStore(subscribe, getLang, getLang);
  return { lang, t: STRINGS[lang], setLang };
}

/** Errors from the API are English sentences; show the translation when we have one. */
export function apiErrorText(t: Strings, e: unknown): string {
  if (e instanceof Error && e.name === 'ApiError') return t.apiErrors[e.message] ?? e.message;
  return t.common.genericError;
}
