import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { alertPhase } from './ambulance.service';

describe('ambulance alert phases', () => {
  test('before pick-up every status is the dispatch alert', () => {
    for (const status of ['dispatched', 'to-scene', 'at-scene'] as const) assert.equal(alertPhase({ status, etaMinutes: 3 }), 'dispatch');
  });
  test('on the way in: incoming, then five minutes, then one minute', () => {
    assert.equal(alertPhase({ status: 'to-hospital', etaMinutes: 12 }), 'incoming');
    assert.equal(alertPhase({ status: 'to-hospital', etaMinutes: null }), 'incoming');
    assert.equal(alertPhase({ status: 'to-hospital', etaMinutes: 5 }), 'eta5');
    assert.equal(alertPhase({ status: 'to-hospital', etaMinutes: 2 }), 'eta5');
    assert.equal(alertPhase({ status: 'to-hospital', etaMinutes: 1 }), 'eta1');
  });
  test('arrived is its own alert', () => {
    assert.equal(alertPhase({ status: 'arrived', etaMinutes: 0 }), 'arrived');
  });
});
