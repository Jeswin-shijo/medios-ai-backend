import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { toWhatsappNumber } from './whatsapp.service';

describe('WhatsApp numbers', () => {
  test('a 10-digit Indian mobile gets the 91 country code', () => {
    assert.equal(toWhatsappNumber('89257 25472'), '918925725472');
    assert.equal(toWhatsappNumber('08925725472'), '918925725472');
  });
  test('a number already with the country code is kept', () => {
    assert.equal(toWhatsappNumber('+91 89257 25472'), '918925725472');
  });
});
