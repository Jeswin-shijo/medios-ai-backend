import { StructuredTask } from '../ai/ai-types';

/**
 * The clinical assistant behind every "Ask AI" box: a question (typed or spoken, in English,
 * Tamil or Tanglish) plus a de-identified view of the patient's record. It answers only from
 * what it is given and never acts: suggestions are for the doctor to accept or ignore.
 */

export const ASSIST_CONTEXTS = ['dashboard', 'consultation', 'clinical-notes', 'lab-report', 'prescription', 'knowledge'] as const;
export type AssistContext = (typeof ASSIST_CONTEXTS)[number];

export const QUESTION_MAX = 1_000;
export const DRAFT_MAX = 8_000;
const ANSWER_MAX = 2_500;
const ITEM_MAX = 300;
const POINTS_MAX = 8;
const CAUTIONS_MAX = 5;
const QUESTIONS_MAX = 4;

export interface AssistAnswer {
  answer: string;
  /** Short suggestions or findings, each one line. */
  points: string[];
  /** Safety notes: allergies, interactions, red flags, missing data. */
  cautions: string[];
  /** Follow-up questions the user may want to ask next. */
  suggestedQuestions: string[];
}

/** Long digit runs (phone, Aadhaar, UHID numbers) are never sent and never returned. */
export const redactNumbers = (s: string) => s.replace(/\d[\d\s-]{8,}\d/g, '[number]');
const leaks = (s: string) => /\d{9,}/.test(s.replace(/[\s-]/g, '')) || /[a-f\d]{24}/i.test(s) || /MHK\d+/i.test(s);

function list(raw: unknown, max: number): string[] | null {
  if (!Array.isArray(raw) || raw.length > max) return null;
  const out: string[] = [];
  for (const r of raw) {
    const t = typeof r === 'string' ? r.trim() : '';
    if (!t || t.length > ITEM_MAX || leaks(t)) return null;
    out.push(t);
  }
  return out;
}

export function validateAssist(raw: unknown): AssistAnswer | null {
  const r = raw as Partial<Record<keyof AssistAnswer, unknown>> | null;
  if (!r || typeof r !== 'object') return null;
  const answer = typeof r.answer === 'string' ? r.answer.trim() : '';
  if (!answer || answer.length > ANSWER_MAX || leaks(answer)) return null;
  const points = list(r.points, POINTS_MAX);
  const cautions = list(r.cautions, CAUTIONS_MAX);
  const suggestedQuestions = list(r.suggestedQuestions, QUESTIONS_MAX);
  if (!points || !cautions || !suggestedQuestions) return null;
  return { answer, points, cautions, suggestedQuestions };
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answer', 'points', 'cautions', 'suggestedQuestions'],
  properties: {
    answer: { type: 'string' },
    points: { type: 'array', items: { type: 'string' } },
    cautions: { type: 'array', items: { type: 'string' } },
    suggestedQuestions: { type: 'array', items: { type: 'string' } },
  },
};

const CONTEXT_HINTS: Record<AssistContext, string> = {
  dashboard: 'The user is on the hospital dashboard. Questions may be about the selected patient or general clinical or hospital questions.',
  consultation: 'The doctor is in a consultation. "draft" holds the note and medicines being written now. Suggest considerations, missing history or examination points, investigations and follow-up that fit the record.',
  'clinical-notes': 'The doctor is writing or reviewing a clinical (SOAP) note. "draft" holds it. Help improve completeness and clarity; point out gaps.',
  'lab-report': 'The user is looking at a lab report ("report"). Explain the results in plain clinical English: what is abnormal, how it compares with earlier results if given, and what is usually considered next.',
  prescription: 'The doctor is prescribing. "draft" lists the medicines. Check them against allergies, conditions, other active medicines, age and kidney or liver issues in the record; name interactions and duplications. Say clearly when you cannot check something.',
  knowledge: 'The user is asking a general medical or hospital-process question, not about one patient. Answer from established clinical knowledge and mention when local hospital protocol should be followed.',
};

const INSTRUCTIONS = (context: AssistContext) =>
  [
    'You are the clinical assistant inside MediOS, a hospital system in Tamil Nadu, India. Your users are doctors, nurses and hospital staff.',
    CONTEXT_HINTS[context],
    'The question may be typed or spoken, in English, Tamil, or Tamil written in English letters (Tanglish), and may contain speech-recognition errors. Understand it, and answer in clear English unless the user asks for Tamil.',
    'Use only the patient data given in "patient" (and "draft" or "report"). If the record does not contain something, say it is not recorded; never invent values, results, diagnoses or history.',
    'You support, not replace, the clinician: phrase treatment ideas as considerations, use generic drug names with usual adult doses only when asked, and flag anything that needs urgent attention in cautions.',
    `answer: a direct answer in at most ${ANSWER_MAX} characters, short paragraphs. points: up to ${POINTS_MAX} one-line suggestions or findings. cautions: up to ${CAUTIONS_MAX} safety notes (allergies, interactions, red flags, missing data), empty if none. suggestedQuestions: up to ${QUESTIONS_MAX} short follow-up questions the user may ask next. Each list item under ${ITEM_MAX} characters.`,
    'Never include patient names, phone numbers, ID numbers or addresses.',
    'When asked what to write in a note section, every item in points must be note-ready clinical text the doctor could paste as is (e.g. "Bilateral pitting pedal oedema"). Never put comments about the note, the record or your reasoning in points (e.g. "Note that…", "Keep the Subjective as…"); put such remarks in answer or cautions instead.',
  ].join('\n');

export function assistTask(context: AssistContext, input: Record<string, unknown>): StructuredTask<AssistAnswer> {
  return {
    feature: 'useClinicalSuggestions',
    instructions: INSTRUCTIONS(context),
    input,
    schema: SCHEMA,
    validate: validateAssist,
    timeoutMs: 45_000,
    sample: () => ({
      answer:
        'SAMPLE: AI is in sample mode, so this answer is demo text and was not generated from the record or your question. Set AI_PROVIDER=claude with an Anthropic API key on the server for real answers.',
      points: ['SAMPLE: Review the latest vitals and lab results', 'SAMPLE: Confirm allergies before prescribing'],
      cautions: [],
      suggestedQuestions: ['Summarise this patient', 'Any abnormal lab results?', 'Check medicine interactions'],
    }),
  };
}
