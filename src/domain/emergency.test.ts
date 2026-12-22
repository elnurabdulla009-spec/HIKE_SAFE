/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  backupSmsReason,
  buildBackupSms,
  dialable,
  EMERGENCY_NUMBER,
  smsUrl,
  telUrl,
  type BackupSmsInput,
  type EmergencyLang,
} from './emergency.ts';

const T0 = Date.UTC(2026, 11, 20, 12, 0);
const fmt = (ms: number) => `${new Date(ms).getUTCHours()}:${String(new Date(ms).getUTCMinutes()).padStart(2, '0')}`;
const base: BackupSmsInput = {
  reason: 'SOS',
  hikerName: null,
  destination: 'Kok-Zhailau',
  plannedReturnAt: T0 + 3 * 3600_000, // 15:00
  minutesLate: 0,
  lastFix: { lat: 43.15751, lng: 77.05872, timestamp: T0 + 100 * 60_000, accuracy: 12.4 }, // 13:40
  lang: 'en',
  formatTime: fmt,
};

describe('phone numbers for the dialer and Messages', () => {
  it('112 opens the dialer with 112 (the hiker taps Call)', () => {
    assert.equal(telUrl(EMERGENCY_NUMBER), 'tel:112');
  });
  it('keeps + and digits only', () => {
    assert.equal(dialable('+7 (701) 123-45-67'), '+77011234567');
    assert.equal(telUrl('+77011234567'), 'tel:+77011234567');
  });
  it('nothing dialable → null (the button is hidden)', () => {
    assert.equal(dialable(null), null);
    assert.equal(dialable('  '), null);
    assert.equal(telUrl('+7'), null);
  });
  it('sms: URL carries the text, encoded', () => {
    assert.equal(smsUrl('+77011234567', 'SOS: help & call 112'), 'sms:+77011234567?body=SOS%3A%20help%20%26%20call%20112');
  });
});

describe('backup SMS text', () => {
  it('SOS: who needs help, route, planned return, last KNOWN position with time and map link, what to do', () => {
    assert.equal(
      buildBackupSms(base),
      'HIKE SAFE SOS: I need help.\n' +
        'Hike: Kok-Zhailau. Planned return 15:00.\n' +
        'Call me. If I do not answer, call 112.\n' +
        'Last known position at 13:40 (±12 m):\n' +
        'https://maps.google.com/?q=43.15751,77.05872',
    );
  });

  it('says who is writing when the name is known (EN/RU/KK)', () => {
    assert.match(buildBackupSms({ ...base, hikerName: 'Elnur' }), /^HIKE SAFE SOS from Elnur: I need help\./);
    assert.match(buildBackupSms({ ...base, hikerName: 'Elnur', lang: 'ru' }), /^HIKE SAFE SOS от Elnur: мне нужна помощь\./);
    assert.match(buildBackupSms({ ...base, hikerName: 'Elnur', lang: 'kk', reason: 'LATE', minutesLate: 5 }), /^HIKE SAFE, Elnur: мен кешігіп жатырмын\./);
    assert.match(buildBackupSms({ ...base, hikerName: '  ' }), /^HIKE SAFE SOS: I need help\./, 'blank name = no name');
  });

  it('late: says how late', () => {
    const text = buildBackupSms({ ...base, reason: 'LATE', minutesLate: 95 });
    assert.match(text, /^HIKE SAFE: I am late\./);
    assert.match(text, /Now 1 h 35 min late\./);
  });

  it('offline: says app alerts may not arrive', () => {
    const text = buildBackupSms({ ...base, reason: 'OFFLINE' });
    assert.match(text, /no internet/);
    assert.match(text, /may not reach you/);
  });

  it('RULE 01: without any fix the position is unknown, never "stopped"', () => {
    for (const lang of ['en', 'ru', 'kk'] as EmergencyLang[]) {
      const text = buildBackupSms({ ...base, lang, lastFix: null });
      assert.doesNotMatch(text, /maps\.google/);
      assert.doesNotMatch(text, /stopped|not moving|остановил|не двига|тоқта/i);
    }
    assert.match(buildBackupSms({ ...base, lastFix: null }), /Position unknown \(no GPS fix\)\./);
  });

  it('never claims an exact or current location, a guarantee, or that the app called 112', () => {
    for (const lang of ['en', 'ru', 'kk'] as EmergencyLang[]) {
      for (const reason of ['SOS', 'LATE', 'OFFLINE'] as const) {
        const text = buildBackupSms({ ...base, lang, reason, minutesLate: 40 });
        assert.doesNotMatch(text, /exact|current|guarant|точн|гарант|нақты|кепіл/i, `${lang}/${reason}`);
        assert.match(text, /112/, `${lang}/${reason} must tell the contact to call 112`);
        assert.match(text, /HIKE SAFE/);
        assert.match(text, /Kok-Zhailau/);
        assert.match(text, /13:40/, 'the time of the last known position');
      }
    }
  });

  it('Russian and Kazakh are translated', () => {
    assert.match(buildBackupSms({ ...base, lang: 'ru', reason: 'LATE', minutesLate: 40 }), /^HIKE SAFE: я опаздываю\.\n.*Опаздываю на 40 мин\./);
    assert.match(buildBackupSms({ ...base, lang: 'kk' }), /^HIKE SAFE SOS: маған көмек керек\.\n[\s\S]*Соңғы белгілі орным 13:40 \(±12 м\):\nhttps:/);
  });

  it('stays short: at most 5 Cyrillic SMS segments', () => {
    const longest = buildBackupSms({ ...base, hikerName: 'Abdullaelnur009', lang: 'kk', reason: 'OFFLINE', minutesLate: 125, destination: 'Big Almaty Lake (BAO)' });
    assert.ok(longest.length <= 5 * 67, `${longest.length} characters`);
  });
});

describe('when the live screen offers the backup SMS', () => {
  it('SOS first, then late, then offline; otherwise nothing', () => {
    assert.equal(backupSmsReason({ sosActive: true, minutesLate: 10, offline: true }), 'SOS');
    assert.equal(backupSmsReason({ sosActive: false, minutesLate: 10, offline: true }), 'LATE');
    assert.equal(backupSmsReason({ sosActive: false, minutesLate: -30, offline: true }), 'OFFLINE');
    assert.equal(backupSmsReason({ sosActive: false, minutesLate: -30, offline: false }), null);
  });
});
