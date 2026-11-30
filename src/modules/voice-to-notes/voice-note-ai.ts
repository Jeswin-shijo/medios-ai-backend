import { StructuredTask } from '../ai/ai-types';

/**
 * Voice to Notes: the browser's speech recognition gives a raw transcript (English, Tamil,
 * Tanglish or a mix, with recognition mistakes). The AI rewrites it as a standard English
 * clinical note. It only restates what was said: it never adds findings, vitals or diagnoses.
 */

export const TRANSCRIPT_MAX = 20_000;
const SECTION_MAX = 4_000;
const SUMMARY_MAX = 1_000;
const ACTIONS_MAX = 12;
const ACTION_MAX = 200;

export const SOURCE_LANGUAGES = ['English', 'Tamil + English', 'Tamil', 'Hindi', 'Malayalam'] as const;
export type SourceLanguage = (typeof SOURCE_LANGUAGES)[number];

export interface VoiceNote {
  /** The conversation translated into plain English, close to what was said. */
  englishTranscript: string;
  subjective: string;
  objective: string;
  assessment: string;
  /** One item per line. */
  plan: string;
  summary: string;
  actionItems: string[];
}

export interface VoiceNoteInput {
  transcript: string;
  language: SourceLanguage;
  template: string;
  patient: { age: number | null; sex: 'M' | 'F' | 'Other' | null };
}

/** Long digit runs (phone, Aadhaar, UHID numbers) are not needed for the note: never sent, never returned. */
export const redactNumbers = (s: string) => s.replace(/\d[\d\s-]{8,}\d/g, '[number]');
const leaks = (s: string) => /\d{9,}/.test(s.replace(/[\s-]/g, '')) || /[a-f\d]{24}/i.test(s) || /MHK\d+/i.test(s);

const text = (raw: unknown, max: number, allowEmpty = true): string | null => {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if ((!t && !allowEmpty) || t.length > max || leaks(t)) return null;
  return t;
};

export function validateVoiceNote(raw: unknown): VoiceNote | null {
  const r = raw as Partial<Record<keyof VoiceNote, unknown>> | null;
  if (!r || typeof r !== 'object') return null;
  const englishTranscript = text(r.englishTranscript, TRANSCRIPT_MAX, false);
  const subjective = text(r.subjective, SECTION_MAX);
  const objective = text(r.objective, SECTION_MAX);
  const assessment = text(r.assessment, SECTION_MAX);
  const plan = text(r.plan, SECTION_MAX);
  const summary = text(r.summary, SUMMARY_MAX, false);
  if (englishTranscript === null || subjective === null || objective === null || assessment === null || plan === null || summary === null) return null;
  if (!Array.isArray(r.actionItems) || r.actionItems.length > ACTIONS_MAX) return null;
  const actionItems: string[] = [];
  for (const a of r.actionItems) {
    const t = text(a, ACTION_MAX, false);
    if (t === null) return null;
    actionItems.push(t);
  }
  return { englishTranscript, subjective, objective, assessment, plan, summary, actionItems };
}

/** Used when the AI is off, slow or gives an invalid answer: the words as captured, nothing interpreted. */
export function templateVoiceNote(transcript: string): VoiceNote {
  return {
    englishTranscript: transcript,
    subjective: transcript,
    objective: '',
    assessment: '',
    plan: '',
    summary: 'AI is not connected, so the transcript was not translated or structured. Review it and complete the note yourself.',
    actionItems: [],
  };
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['englishTranscript', 'subjective', 'objective', 'assessment', 'plan', 'summary', 'actionItems'],
  properties: {
    englishTranscript: { type: 'string' },
    subjective: { type: 'string' },
    objective: { type: 'string' },
    assessment: { type: 'string' },
    plan: { type: 'string' },
    summary: { type: 'string' },
    actionItems: { type: 'array', items: { type: 'string' } },
  },
};

const INSTRUCTIONS = [
  'You are a medical scribe for a hospital in Tamil Nadu, India. The input is a raw speech-recognition transcript of a doctor-patient consultation or a doctor\'s dictation.',
  'The transcript may be in English, Tamil script, Tamil written in English letters (Tanglish), Hindi, Malayalam, or a mix of these within one sentence. Speech recognition makes mistakes: fix obvious mis-recognitions of medical terms and drug names only when the intended word is clear from context.',
  'Write everything you return in clear, standard clinical English, the way an Indian hospital EMR note is written.',
  'englishTranscript: the whole conversation translated into plain English, in order, close to the original meaning. Do not summarise it.',
  'subjective: complaints, history and what the patient reports. objective: only examination findings, vitals and test results that were actually said aloud. assessment: only the impressions or diagnoses the doctor actually stated. plan: medicines, tests, advice and follow-up the doctor stated, one item per line, no numbering.',
  'Leave a section as an empty string if nothing in the transcript belongs in it. Never invent vitals, findings, doses, diagnoses or plans that were not said. If a drug dose or number is unclear, write it as "(unclear)" instead of guessing.',
  `summary: 2 to 4 sentences for the doctor, under ${SUMMARY_MAX} characters. actionItems: at most ${ACTIONS_MAX} short tasks for staff (tests to order, prescriptions to send, follow-ups to book) taken only from the plan, each under ${ACTION_MAX} characters.`,
  'Do not include the patient\'s name, phone numbers, ID numbers or addresses in any field; refer to them as "the patient". Keep doctors\' names out as well.',
  'The note template tells you the kind of note (for example SOAP, Follow-up or Discharge); keep the same fields either way.',
].join('\n');

export function voiceNoteTask(input: VoiceNoteInput): StructuredTask<VoiceNote> {
  const transcript = redactNumbers(input.transcript);
  return {
    feature: 'voiceToNotes',
    instructions: INSTRUCTIONS,
    input: { ...input, transcript },
    schema: SCHEMA,
    validate: validateVoiceNote,
    // A whole consultation takes longer than the 8 s default used for short answers.
    timeoutMs: 60_000,
    sample: () => ({
      englishTranscript: transcript,
      subjective: 'SAMPLE: Patient reports fever and body pain for 3 days with mild cough. No breathlessness.',
      objective: '',
      assessment: '',
      plan: 'SAMPLE: Paracetamol 650 mg when needed for fever\nComplete blood count\nReview after 3 days',
      summary: 'SAMPLE text: AI is in sample mode, so this is not generated from what was said. Set AI_PROVIDER=claude with an Anthropic key for real notes.',
      actionItems: ['SAMPLE: Order complete blood count', 'SAMPLE: Book review visit in 3 days'],
    }),
  };
}
