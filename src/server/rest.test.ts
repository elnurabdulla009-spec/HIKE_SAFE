/// <reference types="node" />
// The server reads how contacts see the hiker: profile name, else metadata name, else the e-mail; and the language.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { postgrestNotifyStore, type Rest } from './rest.ts';

function fakeRest(profile: { display_name: string } | null, user: { email?: string; user_metadata?: Record<string, unknown> } | null): Rest {
  return {
    async get<T>(path: string) { return (path.startsWith('profiles?') && profile ? [profile] : []) as T[]; },
    async patch<T>() { return [] as T[]; },
    async upsert() {},
    async admin<T>() { return user as T | null; },
  };
}

describe('server: the hiker for alerts', () => {
  it('profile name and the app language from the user metadata', async () => {
    const store = postgrestNotifyStore(fakeRest({ display_name: 'Elnur' }, { email: 'x@y.kz', user_metadata: { lang: 'kk' } }));
    assert.deepEqual(await store.hiker('11111111-1111-1111-1111-111111111111'), { name: 'Elnur', lang: 'kk' });
  });

  it('no profile: the metadata name, else the e-mail; unknown language = English', async () => {
    const meta = postgrestNotifyStore(fakeRest(null, { email: 'aigerim@x.kz', user_metadata: { display_name: 'Aigerim', lang: 'ru' } }));
    assert.deepEqual(await meta.hiker('11111111-1111-1111-1111-111111111111'), { name: 'Aigerim', lang: 'ru' });
    const mail = postgrestNotifyStore(fakeRest(null, { email: 'elnur.a@x.kz', user_metadata: { lang: 'de' } }));
    assert.deepEqual(await mail.hiker('11111111-1111-1111-1111-111111111111'), { name: 'Elnur.a', lang: 'en' });
  });
});
