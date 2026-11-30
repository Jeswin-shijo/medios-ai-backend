import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { timelineSortKey } from './timeline-record';
import { allergyNameChecks } from '../pharmacy/pharmacy-rules';

describe('timeline order', () => {
  test('orders by the record date and time, not the entry time', () => {
    const keys = [
      ['12 Mar 2026', '10:15 AM'],
      ['26 Sep 2026', '10:40 AM'],
      ['18 Jun 2026', '11:00 AM'],
      ['26 Sep 2026', '09:05 PM'],
    ].map(([d, t]) => timelineSortKey(d, t));
    const order = [...keys].sort((a, b) => b - a).map((k) => keys.indexOf(k));
    assert.deepEqual(order, [3, 1, 2, 0]);
  });

  test('12 AM / 12 PM and unreadable dates', () => {
    assert.ok(timelineSortKey('26 Sep 2026', '12:30 PM') > timelineSortKey('26 Sep 2026', '11:59 AM'));
    assert.ok(timelineSortKey('26 Sep 2026', '12:30 AM') < timelineSortKey('26 Sep 2026', '01:00 AM'));
    assert.equal(timelineSortKey('yesterday', ''), 0);
  });
});

describe('allergy check on typed medicine names', () => {
  test('sulfa allergy flags co-trimoxazole, by any of its names', () => {
    for (const name of ['Co-trimoxazole', 'Cotrimoxazole 960', 'Septran']) {
      const flags = allergyNameChecks([name, 'Metformin'], ['Sulfa drugs (rash)']);
      assert.equal(flags.length, 1, name);
      assert.equal(flags[0].severity, 'red');
    }
  });

  test('penicillin allergy flags amoxicillin; no allergy, no flag', () => {
    assert.equal(allergyNameChecks(['Amoxicillin'], ['Allergy: Penicillin'])[0]?.severity, 'red');
    assert.deepEqual(allergyNameChecks(['Amoxicillin', 'Telmisartan'], []), []);
  });
});
