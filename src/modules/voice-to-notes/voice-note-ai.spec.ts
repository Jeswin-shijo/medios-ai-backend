import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { redactNumbers, templateVoiceNote, validateVoiceNote, voiceNoteTask } from './voice-note-ai';

const good = {
  englishTranscript: 'Doctor: How long have you had fever? Patient: Three days.',
  subjective: 'Fever for 3 days.',
  objective: '',
  assessment: '',
  plan: 'Paracetamol 650 mg when needed\nComplete blood count',
  summary: 'Fever for 3 days; symptomatic treatment and blood count advised.',
  actionItems: ['Order complete blood count'],
};

describe('voice note AI', () => {
  test('accepts a valid note, with empty sections', () => {
    assert.deepEqual(validateVoiceNote(good), good);
  });

  test('rejects a note that returns a phone number or UHID', () => {
    assert.equal(validateVoiceNote({ ...good, summary: 'Call 98765 43210 tomorrow.' }), null);
    assert.equal(validateVoiceNote({ ...good, subjective: 'Patient MHK202500324 reports fever.' }), null);
  });

  test('rejects missing fields or too many action items', () => {
    assert.equal(validateVoiceNote({ ...good, summary: '' }), null);
    assert.equal(validateVoiceNote({ ...good, actionItems: Array(13).fill('Task') }), null);
    assert.equal(validateVoiceNote(null), null);
  });

  test('long digit runs never leave the system', () => {
    assert.equal(redactNumbers('en number 9876543210, Aadhaar 1234 5678 9012'), 'en number [number], Aadhaar [number]');
    assert.equal(redactNumbers('BP 140/90, sugar 180, 650 mg'), 'BP 140/90, sugar 180, 650 mg');
    const task = voiceNoteTask({ transcript: 'call me on 9876543210', language: 'Tamil + English', template: 'SOAP', patient: { age: 40, sex: 'M' } });
    assert.equal((task.input as { transcript: string }).transcript, 'call me on [number]');
  });

  test('without AI, the transcript is kept as the subjective and nothing is invented', () => {
    const t = templateVoiceNote('enakku moonu naala fever irukku');
    assert.equal(t.subjective, 'enakku moonu naala fever irukku');
    assert.equal(t.assessment, '');
    assert.deepEqual(t.actionItems, []);
  });
});
