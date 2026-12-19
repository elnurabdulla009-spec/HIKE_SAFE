import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GPS_RETENTION_DAYS, retentionCutoff } from './retention.ts';

describe('GPS retention', () => {
  it('keeps 30 days, the same as the server migration', () => {
    assert.equal(GPS_RETENTION_DAYS, 30);
    const now = Date.UTC(2026, 11, 31);
    assert.equal(retentionCutoff(now), Date.UTC(2026, 11, 1));
  });
});
