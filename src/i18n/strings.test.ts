/// <reference types="node" />
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { distanceText, durationText, STRINGS } from './strings.ts';

/** Every leaf string of a dictionary (functions are called with sample arguments). */
function leaves(x: unknown, path = ''): [string, string][] {
  if (typeof x === 'string') return [[path, x]];
  if (typeof x === 'function') return [[path, String((x as (...a: unknown[]) => unknown)('A', 'B', 'C', 'D', 'E'))]];
  if (Array.isArray(x)) return x.flatMap((v, i) => leaves(v, `${path}[${i}]`));
  if (x && typeof x === 'object') return Object.entries(x).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
  return [];
}

describe('translations', () => {
  it('no language has an empty text', () => {
    for (const [lang, dict] of Object.entries(STRINGS)) {
      for (const [path, text] of leaves(dict)) assert.ok(text.trim().length > 0, `${lang}.${path} is empty`);
    }
  });

  it('Russian and Kazakh translate every error message the demo and real backends can show', () => {
    const src = ['../data/mockApi.ts', '../data/realApiCore.ts', '../lib/locationTask.ts']
      .map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
    const messages = [...src.matchAll(/new ApiError\(\s*'[A-Z_]+',\s*'([^']+)',?\s*\)/g)].map((m) => m[1]);
    assert.ok(messages.length >= 8);
    for (const m of messages) {
      assert.ok(STRINGS.ru.apiErrors[m], `ru misses: ${m}`);
      assert.ok(STRINGS.kk.apiErrors[m], `kk misses: ${m}`);
    }
  });

  it('formats durations and distances per language', () => {
    assert.equal(durationText(STRINGS.en, 95), '1 h 35 min');
    assert.equal(durationText(STRINGS.ru, 95), '1 ч 35 мин');
    assert.equal(durationText(STRINGS.kk, 40), '40 мин');
    assert.equal(distanceText(STRINGS.en, 5220), '5.2 km');
    assert.equal(distanceText(STRINGS.ru, 847), '850 м');
  });

  it('English keeps the safety wording the tests and the defence rely on', () => {
    assert.equal(STRINGS.en.delivery.CONTACT_NOTIFIED, 'Contact notified.');
    assert.match(STRINGS.en.delivery.QUEUED_OFFLINE, /has NOT been told yet/);
    assert.match(STRINGS.ru.common.no112, /112/);
    assert.match(STRINGS.kk.common.no112, /112/);
  });
});
