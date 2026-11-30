import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { doseSlots, doseState, earlyWarning, nextShift, queueBucket, shiftOf, taskTiming, tempC, vitalsIntervalMinutes } from './nursing-rules';
import { allergyClash } from './nursing-records.service';
import { parseRecordedAt, shortBed } from './nursing-context.service';

const at = (h: number, m = 0) => new Date(2026, 10, 30, h, m);

describe('earlyWarning', () => {
  test('normal vitals score 0 and are stable', () => {
    const w = earlyWarning({ bpSystolic: 122, bpDiastolic: 80, heartRate: 76, temperature: 98.6, spo2: 98, respiratoryRate: 16 });
    assert.equal(w.score, 0);
    assert.equal(w.status, 'stable');
  });

  test('a single parameter at 3 needs watching', () => {
    const w = earlyWarning({ bpSystolic: 88, bpDiastolic: 50, heartRate: 80, spo2: 97, respiratoryRate: 16 });
    assert.equal(w.redFlag, true);
    assert.equal(w.status, 'watch');
  });

  test('7 or more is critical', () => {
    const w = earlyWarning({ bpSystolic: 92, bpDiastolic: 58, heartRate: 128, temperature: 101.5, spo2: 91, respiratoryRate: 26 });
    assert.ok(w.score >= 7, `score ${w.score}`);
    assert.equal(w.status, 'critical');
    assert.ok(w.flags.some((f) => f.key === 'spo2'));
  });

  test('temperature in °F is converted', () => {
    assert.equal(tempC(98.6), 37);
    assert.equal(tempC(37.2), 37.2);
  });

  test('vitals are due sooner as the score rises', () => {
    assert.equal(vitalsIntervalMinutes({ score: 0, status: 'stable' }), 480);
    assert.equal(vitalsIntervalMinutes({ score: 2, status: 'stable' }), 240);
    assert.equal(vitalsIntervalMinutes({ score: 5, status: 'watch' }), 60);
    assert.equal(vitalsIntervalMinutes({ score: 8, status: 'critical' }), 30);
  });
});

describe('shifts', () => {
  test('day, evening and night', () => {
    assert.equal(shiftOf(at(10)).key, 'day');
    assert.equal(shiftOf(at(15)).key, 'evening');
    assert.equal(shiftOf(at(23, 30)).key, 'night');
    const early = shiftOf(at(3));
    assert.equal(early.key, 'night');
    assert.equal(early.start.getDate(), 29);
  });

  test('the next shift follows', () => {
    assert.equal(nextShift(shiftOf(at(10))).key, 'evening');
    assert.equal(nextShift(shiftOf(at(20))).key, 'night');
    assert.equal(nextShift(shiftOf(at(2))).key, 'day');
  });
});

describe('the medication round', () => {
  test('TDS gives three slots; slots before admission are dropped', () => {
    assert.equal(doseSlots('TDS', at(0)).length, 3);
    const after = doseSlots('TDS', at(0), at(12));
    assert.deepEqual(after.map((d) => d.getHours()), [14, 20]);
    assert.equal(doseSlots('SOS', at(0)).length, 0);
  });

  test('dose states against the clock', () => {
    const slot = at(14);
    assert.equal(doseState(slot, at(11)), 'upcoming');
    assert.equal(doseState(slot, at(12, 30)), 'pending');
    assert.equal(doseState(slot, at(13, 45)), 'due');
    assert.equal(doseState(slot, at(14, 20)), 'due');
    assert.equal(doseState(slot, at(14, 45)), 'overdue');
    assert.equal(doseState(slot, at(16), 'given'), 'given');
  });

  test('an allergy rules out its medicines', () => {
    assert.equal(allergyClash(['Penicillin'], 'Amoxicillin + Clavulanic acid', 'Augmentin'), 'Penicillin');
    assert.equal(allergyClash(['Sulfa drugs'], 'Co-trimoxazole'), 'Sulfa drugs');
    assert.equal(allergyClash(['Penicillin'], 'Paracetamol'), null);
    assert.equal(allergyClash([], 'Paracetamol'), null);
  });
});

describe('the queue', () => {
  test('task timing', () => {
    assert.equal(taskTiming(at(10), at(10, 20)), 'overdue');
    assert.equal(taskTiming(at(10), at(9, 57)), 'due-now');
    assert.equal(taskTiming(at(10), at(9, 40)), 'due-soon');
    assert.equal(taskTiming(at(10), at(8, 30)), 'upcoming');
    assert.equal(taskTiming(at(14), at(8)), 'later');
  });

  test('buckets', () => {
    assert.equal(queueBucket('urgent', 'due-soon'), 'immediate');
    assert.equal(queueBucket('normal', 'overdue'), 'overdue');
    assert.equal(queueBucket('high', 'due-now'), 'due-soon');
    assert.equal(queueBucket('low', 'upcoming'), 'upcoming');
    assert.equal(queueBucket('normal', 'later'), null);
  });
});

describe('record helpers', () => {
  test('reads the vitals record time', () => {
    const d = parseRecordedAt('30 Nov 2026, 09:45 PM')!;
    assert.equal(d.getHours(), 21);
    assert.equal(d.getDate(), 30);
    assert.equal(parseRecordedAt('yesterday'), null);
  });

  test('short bed names', () => {
    assert.equal(shortBed('Ward B • Bed 1'), 'B-1');
    assert.equal(shortBed('ICU-3'), 'ICU-3');
  });
});
