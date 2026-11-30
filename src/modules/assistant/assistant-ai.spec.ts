import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { assistTask, redactNumbers, validateAssist } from './assistant-ai';

const good = {
  answer: 'Fasting sugar has been above target on the last two readings.',
  points: ['Fasting sugar 168 mg/dL on the latest visit'],
  cautions: [],
  suggestedQuestions: ['Should HbA1c be repeated?'],
};

describe('clinical assistant AI', () => {
  test('accepts a valid answer', () => {
    assert.deepEqual(validateAssist(good), good);
  });

  test('rejects identifiers in the answer', () => {
    assert.equal(validateAssist({ ...good, answer: 'Call the patient on 9876543210.' }), null);
    assert.equal(validateAssist({ ...good, points: ['MHK202500321 has high sugar'] }), null);
  });

  test('rejects empty answers and oversized lists', () => {
    assert.equal(validateAssist({ ...good, answer: ' ' }), null);
    assert.equal(validateAssist({ ...good, points: Array(9).fill('x') }), null);
    assert.equal(validateAssist({ ...good, cautions: 'none' }), null);
  });

  test('numbers that identify a person are redacted, clinical numbers are kept', () => {
    assert.equal(redactNumbers('phone 98765 43210, BP 150/90'), 'phone [number], BP 150/90');
  });

  test('each context gets its own instructions and the sample is labelled', () => {
    const a = assistTask('prescription', {});
    const b = assistTask('lab-report', {});
    assert.notEqual(a.instructions, b.instructions);
    assert.match(a.instructions, /interactions/);
    assert.match(a.sample().answer, /^SAMPLE/);
    assert.equal(a.feature, 'useClinicalSuggestions');
  });
});
