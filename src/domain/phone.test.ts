/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatKzPhoneInput, isKzPhone } from './phone.ts';

describe('formatKzPhoneInput', () => {
  it('keeps a correct number as it is', () => {
    assert.equal(formatKzPhoneInput('+77477777878'), '+77477777878');
  });
  it('stops at 10 digits after +7', () => {
    assert.equal(formatKzPhoneInput('+78939349300345003420'), '+78939349300');
  });
  it('turns a local 8... number into +7...', () => {
    assert.equal(formatKzPhoneInput('87011234567'), '+77011234567');
  });
  it('removes spaces, brackets and dashes', () => {
    assert.equal(formatKzPhoneInput('+7 (701) 123-45-67'), '+77011234567');
  });
  it('never lets the +7 prefix disappear', () => {
    assert.equal(formatKzPhoneInput(''), '+7');
    assert.equal(formatKzPhoneInput('+'), '+7');
    assert.equal(formatKzPhoneInput('701'), '+7701');
    assert.equal(formatKzPhoneInput('77011234567'), '+77011234567');
  });
});

describe('isKzPhone', () => {
  it('accepts exactly +7 and 10 digits', () => {
    assert.equal(isKzPhone('+77011234567'), true);
  });
  it('rejects too short, too long and other prefixes', () => {
    assert.equal(isKzPhone('+7701123456'), false);
    assert.equal(isKzPhone('+770112345678'), false);
    assert.equal(isKzPhone('87011234567'), false);
    assert.equal(isKzPhone('+447011234567'), false);
  });
});
