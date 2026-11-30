/// <reference types="node" />
// The Edge Functions use COPIES of src/domain and src/server (see scripts/sync-functions.mjs).
// If this test fails, run:  npm run sync:functions
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const ROOT = new URL('../../', import.meta.url);
const sources = (dir: string) => readdirSync(new URL(`src/${dir}/`, ROOT)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

describe('Edge Function copies are up to date', () => {
  for (const dir of ['domain', 'server']) {
    it(`supabase/functions/_shared/${dir} matches src/${dir}`, () => {
      const copies = readdirSync(new URL(`supabase/functions/_shared/${dir}/`, ROOT)).sort();
      assert.deepEqual(copies, sources(dir).sort(), 'file list differs: run npm run sync:functions');
      for (const f of sources(dir)) {
        const a = readFileSync(new URL(`src/${dir}/${f}`, ROOT), 'utf8');
        const b = readFileSync(new URL(`supabase/functions/_shared/${dir}/${f}`, ROOT), 'utf8');
        assert.equal(b, a, `${dir}/${f} is outdated: run npm run sync:functions`);
      }
    });
  }
});
