/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withTimeout } from './timeout.ts';

describe('withTimeout', () => {
  it('passes the value through when the promise is fast enough', async () => {
    assert.equal(await withTimeout(Promise.resolve(42), 50), 42);
  });
  it('passes the error through', async () => {
    await assert.rejects(withTimeout(Promise.reject(new Error('boom')), 50), /boom/);
  });
  it('gives up with "timeout" when the promise hangs', async () => {
    await assert.rejects(withTimeout(new Promise(() => {}), 20), /^Error: timeout$/);
  });
});
