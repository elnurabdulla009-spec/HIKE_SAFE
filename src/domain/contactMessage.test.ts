/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildBackSafeMessage, buildContactAlert, buildSosUpdateLine, DELIVERY_TEXT, previewNotice, type ContactAlertInput } from './contactMessage.ts';
import type { DeliveryState } from './types.ts';

const T0 = Date.UTC(2026, 11, 6, 10, 0);
const fmt = (ms: number) => `@${(ms - T0) / 60_000}`; // time-zone free: minutes after T0

const base = (over: Partial<ContactAlertInput['evaluation']> = {}, lastFixAt: number | null = T0 + 200 * 60_000): ContactAlertInput => ({
  hikerName: 'Elnur',
  contactName: 'Aigerim',
  destination: 'Big Almaty Lake',
  plannedReturnAt: T0 + 480 * 60_000,
  lastFixAt,
  formatTime: fmt,
  evaluation: { gps: 'FRESH', movement: 'MOVING', stationaryMinutes: null, minutesToReturn: -60, reasons: [], ...over },
});

const CLAIMS_STOPPED = /not moved|not moving|stopped|stationary|standing still/i;

describe('back safe message', () => {
  it('says the hike is finished and the alert closed', () => {
    const text = buildBackSafeMessage({ hikerName: 'Elnur', destination: 'Big Almaty Lake', resolvedAt: T0 + 300 * 60_000, formatTime: fmt });
    assert.equal(text, '✅ HIKE SAFE: Elnur marked the hike to Big Almaty Lake as finished at @300 ("I\'m back safe").\n\nThe alert is closed.');
  });
});

describe('contact alert message', () => {
  it('adds a map link to the last saved position, labelled with its time', () => {
    const lost = buildContactAlert({
      ...base({ gps: 'STALE', movement: 'UNKNOWN', minutesToReturn: 45, reasons: ['RETURN_OVERDUE', 'GPS_UNKNOWN'] }),
      lastFixPosition: { lat: 43.05061, lng: 76.98502 },
    });
    assert.match(lost, /📍 Last saved position \(@200\):\nhttps:\/\/www\.openstreetmap\.org\/\?mlat=43\.05061&mlon=76\.98502/);
    // The long link is the very last line, never in the middle of a sentence.
    assert.match(lost, /\nhttps:\/\/www\.openstreetmap\.org\/\S+$/);
    assert.doesNotMatch(lost, CLAIMS_STOPPED);
    assert.doesNotMatch(lost, /current (location|position)/i);
    // No position or no fix time → no link.
    assert.doesNotMatch(buildContactAlert(base()), /openstreetmap/);
    assert.doesNotMatch(buildContactAlert({ ...base({}, null), lastFixPosition: { lat: 43, lng: 77 } }), /openstreetmap/);
  });


  it('overdue + GPS lost: says late and location UNKNOWN since the last fix (RULE 01)', () => {
    const text = buildContactAlert(base({ gps: 'STALE', movement: 'UNKNOWN', minutesToReturn: 45, reasons: ['RETURN_OVERDUE', 'GPS_UNKNOWN'] }));
    assert.match(text, /^🚨 HIKE SAFE alert for Aigerim\n\n/);
    assert.match(text, /Elnur planned to return from Big Almaty Lake by @480 and is now 45 min late\./);
    assert.match(text, /Last known location: unknown since @200/);
    assert.doesNotMatch(text, CLAIMS_STOPPED);
  });

  it('GPS never fixed: location unknown, never "stopped"', () => {
    const text = buildContactAlert(base({ gps: 'NO_FIX', movement: 'UNKNOWN', reasons: ['GPS_UNKNOWN'] }, null));
    assert.match(text, /Last known location: unknown/);
    assert.doesNotMatch(text, CLAIMS_STOPPED);
  });

  it('"has not moved" is said ONLY when GPS is fresh and movement is STATIONARY', () => {
    const still = buildContactAlert(base({ movement: 'STATIONARY', stationaryMinutes: 95, reasons: ['LONG_STATIONARY'] }));
    assert.match(still, /GPS is working\..*has not moved for 1 h 35 min/);
    const moving = buildContactAlert(base());
    assert.match(moving, /was moving/);
    assert.doesNotMatch(moving, CLAIMS_STOPPED);
  });

  it('SOS and low battery are mentioned; 1-2-3 steps and the 112 disclaimer are always there', () => {
    const text = buildContactAlert(base({ reasons: ['MANUAL_SOS', 'LOW_BATTERY'] }));
    assert.match(text, /Elnur pressed SOS in the app\./);
    assert.match(text, /battery is low/);
    assert.match(text, /What to do:\n1\) Call Elnur\.\n2\) .*\n3\) Call 112 if you believe Elnur is in danger\.\nHIKE SAFE does not call 112\./);
  });

  it('the message itself never claims delivery (RULE 04)', () => {
    const text = buildContactAlert(base({ minutesToReturn: 45, reasons: ['RETURN_OVERDUE', 'MANUAL_SOS'] }));
    assert.doesNotMatch(text, /notified|delivered|has been told/i);
  });

  it('preview notice: says PREVIEW, and "Contact notified" ONLY for CONTACT_NOTIFIED (RULE 04)', () => {
    const states: DeliveryState[] = ['LOCAL_ONLY', 'QUEUED_OFFLINE', 'SENT_TO_SERVER', 'CONTACT_NOTIFIED'];
    for (const s of states) {
      const n = previewNotice(s);
      assert.match(n, /^PREVIEW:/);
      assert.match(n, /does not send anything/);
      assert.equal(/contact notified/i.test(n), s === 'CONTACT_NOTIFIED', s);
      assert.equal(/contact notified/i.test(DELIVERY_TEXT[s]), s === 'CONTACT_NOTIFIED', s);
    }
    assert.match(DELIVERY_TEXT.QUEUED_OFFLINE, /NOT been told/);
    assert.match(previewNotice(null), /nothing would be sent/);
  });
});

describe('contact alert in the hiker\'s language (RU / KK)', () => {
  // "stopped / not moving" in Russian and Kazakh: allowed ONLY with fresh GPS + STATIONARY (RULE 01).
  const CLAIMS_STOPPED_LOCAL = /не двига|остановил|стоит на месте|қозғалмай|тоқта/i;
  const lost = { gps: 'STALE' as const, movement: 'UNKNOWN' as const, minutesToReturn: 46, reasons: ['RETURN_OVERDUE', 'GPS_UNKNOWN'] as ContactAlertInput['evaluation']['reasons'] };

  for (const lang of ['ru', 'kk'] as const) {
    it(`${lang}: no English left, the hiker\'s name, lateness, location UNKNOWN, 112, map link last`, () => {
      const text = buildContactAlert({ ...base(lost), lang, lastFixPosition: { lat: 43.05, lng: 76.98 } });
      assert.doesNotMatch(text, /planned|late|What to do|Last known|does not call/);
      assert.match(text, /Elnur/);
      assert.match(text, /46 мин/);
      assert.match(text, /@200/);
      assert.match(text, /112/);
      assert.doesNotMatch(text, CLAIMS_STOPPED_LOCAL);
      assert.match(text, /\nhttps:\/\/www\.openstreetmap\.org\/\S+$/);
    });

    it(`${lang}: "not moving" only with fresh GPS and STATIONARY`, () => {
      const still = buildContactAlert({ ...base({ movement: 'STATIONARY', stationaryMinutes: 95, reasons: ['LONG_STATIONARY'] }), lang });
      assert.match(still, CLAIMS_STOPPED_LOCAL);
      assert.match(still, /1 (ч|сағ) 35 мин/);
      assert.doesNotMatch(buildContactAlert({ ...base(), lang }), CLAIMS_STOPPED_LOCAL);
    });
  }

  it('back safe and the SOS update follow the language too; unknown language = English', () => {
    const back = (lang: 'ru' | 'kk') => buildBackSafeMessage({ hikerName: 'Elnur', destination: 'Kok-Zhailau', resolvedAt: T0, formatTime: fmt, lang });
    assert.match(back('ru'), /Тревога закрыта\./);
    assert.match(back('kk'), /Дабыл жабылды\./);
    assert.match(buildSosUpdateLine('Elnur', 'ru'), /^‼️ СРОЧНО: Elnur/);
    assert.match(buildSosUpdateLine('Elnur', 'kk'), /^‼️ ШҰҒЫЛ: Elnur/);
    assert.match(buildContactAlert({ ...base(), lang: 'de' as never }), /^🚨 HIKE SAFE alert for Aigerim/);
  });
});
