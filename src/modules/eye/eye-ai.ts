import { AiImage, StructuredTask } from '../ai/ai-types';

// The Eye Hospital's three AI helpers. None of them sees a name, MRN or phone: only age, sex, systemic illness and
// the clinical findings. Each is a draft for the eye doctor, never the decision.

const MAX_TEXT = 600;
const str = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, MAX_TEXT) : '');
const list = (v: unknown, n: number) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, n) : []);
const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(100, Math.max(0, v))) : NaN);
/** Identifiers must never come back (MRN, phone numbers). */
const leaks = (texts: string[]) => texts.some((t) => /EYE-\d+|\d[\d\s-]{8,}\d/.test(t));

// ---------- 1. Clinical assist at the consultation ----------

export interface EyeAssist {
  summary: string;
  differentials: { name: string; eye: 'RE' | 'LE' | 'BE'; likelihood: 'High' | 'Medium' | 'Low'; why: string }[];
  redFlags: string[];
  investigations: string[];
  plan: string[];
  adviceEnglish: string;
  adviceTamil: string;
}

export interface EyeAssistInput {
  age: number;
  sex: string;
  systemic: string[];
  visitType: string;
  complaint: string;
  workup: unknown;
  exam: unknown;
  previous?: unknown;
}

const ASSIST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'differentials', 'redFlags', 'investigations', 'plan', 'adviceEnglish', 'adviceTamil'],
  properties: {
    summary: { type: 'string', description: 'Two or three sentences summarising the findings in clinical English.' },
    differentials: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'eye', 'likelihood', 'why'],
        properties: {
          name: { type: 'string' },
          eye: { type: 'string', enum: ['RE', 'LE', 'BE'] },
          likelihood: { type: 'string', enum: ['High', 'Medium', 'Low'] },
          why: { type: 'string', description: 'Which findings support it, one sentence.' },
        },
      },
    },
    redFlags: { type: 'array', items: { type: 'string' } },
    investigations: { type: 'array', items: { type: 'string' } },
    plan: { type: 'array', items: { type: 'string' } },
    adviceEnglish: { type: 'string', description: 'What to tell the patient, simple English, 2-4 sentences.' },
    adviceTamil: { type: 'string', description: 'The same advice in simple spoken Tamil script.' },
  },
};

const ASSIST_INSTRUCTIONS = `You assist an ophthalmologist at an Indian eye hospital. You get one OPD visit: age, sex, systemic illness, complaint, the optometrist's work-up (visual acuity in Snellen 6/x, pinhole, IOP in mmHg, auto-refraction and subjective refraction in dioptres, keratometry) and the doctor's slit-lamp and fundus notes for the right eye (re) and left eye (le), and sometimes the previous visit.
Give the doctor a second opinion to check:
- summary: what the findings show, both eyes.
- differentials: 1 to 5 likely diagnoses with the eye and likelihood, each with the finding that supports it. Use standard names (e.g. "Immature senile cataract", "Primary open-angle glaucoma", "Non-proliferative diabetic retinopathy", "Myopia with astigmatism"). Pinhole improving vision means refractive error; not improving suggests media opacity or retinal cause. IOP above 21 mmHg or CDR 0.6 or more, or asymmetry of 0.2 or more, raises glaucoma suspicion. Diabetes needs a dilated retinal check.
- redFlags: anything urgent (sudden vision loss, IOP above 30, flashes/floaters with field loss, corneal ulcer, painful red eye with reduced vision, chemical injury). Empty if none.
- investigations: tests worth ordering (OCT macula, OCT RNFL, visual field, gonioscopy, fundus photo, B-scan, biometry, blood sugar...).
- plan: short next steps (glasses, drops, surgery counselling, review interval).
- adviceEnglish and adviceTamil: what the doctor can tell the patient, plain words, no jargon.
Do not invent findings that were not given. If data is missing, say what is missing. Never give a name, ID or phone number.`;

export function validateAssist(raw: unknown): EyeAssist | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, any>;
  const differentials = (Array.isArray(r.differentials) ? r.differentials : [])
    .slice(0, 6)
    .map((d: any) => ({
      name: str(d?.name),
      eye: ['RE', 'LE', 'BE'].includes(d?.eye) ? d.eye : 'BE',
      likelihood: ['High', 'Medium', 'Low'].includes(d?.likelihood) ? d.likelihood : 'Medium',
      why: str(d?.why),
    }))
    .filter((d: any) => d.name);
  const out: EyeAssist = {
    summary: str(r.summary),
    differentials,
    redFlags: list(r.redFlags, 6),
    investigations: list(r.investigations, 8),
    plan: list(r.plan, 8),
    adviceEnglish: str(r.adviceEnglish),
    adviceTamil: str(r.adviceTamil),
  };
  if (!out.summary || !differentials.length) return null;
  if (leaks([out.summary, out.adviceEnglish, ...out.plan])) return null;
  return out;
}

export function eyeAssistTask(input: EyeAssistInput): StructuredTask<EyeAssist> {
  return {
    feature: 'eyeAssist',
    instructions: ASSIST_INSTRUCTIONS,
    input: input as unknown as Record<string, unknown>,
    schema: ASSIST_SCHEMA,
    validate: validateAssist,
    timeoutMs: 45_000,
    sample: () => ({
      summary: 'SAMPLE — no AI service is connected, so these findings were not analysed.',
      differentials: [{ name: 'Sample differential', eye: 'BE', likelihood: 'Low', why: 'Sample mode: connect the AI provider for a real second opinion.' }],
      redFlags: [],
      investigations: ['Sample only'],
      plan: ['Sample only'],
      adviceEnglish: 'Sample advice.',
      adviceTamil: 'மாதிரி ஆலோசனை.',
    }),
  };
}

// ---------- 2. Image read (fundus photo, OCT, slit-lamp / anterior segment photo) ----------

export interface EyeImageRead {
  imageType: string;
  findings: string[];
  impression: string;
  grading: string;
  urgency: 'Routine' | 'Soon' | 'Urgent';
  confidence: number;
  limitations: string[];
  imageQuality: 'Good' | 'Adequate' | 'Poor';
}

const READ_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['imageType', 'findings', 'impression', 'grading', 'urgency', 'confidence', 'limitations', 'imageQuality'],
  properties: {
    imageType: { type: 'string', description: 'What the image actually is: Fundus photograph, OCT scan, Anterior segment / slit-lamp photo, External eye photo, Other.' },
    findings: { type: 'array', items: { type: 'string' } },
    impression: { type: 'string' },
    grading: { type: 'string', description: 'Disease grade when applicable, e.g. "Moderate NPDR, no CSME" (ETDRS / ICDR), "Cataract: nuclear sclerosis grade 3", "CDR about 0.7", otherwise "Not applicable".' },
    urgency: { type: 'string', enum: ['Routine', 'Soon', 'Urgent'] },
    confidence: { type: 'integer', description: '0 to 100.' },
    limitations: { type: 'array', items: { type: 'string' } },
    imageQuality: { type: 'string', enum: ['Good', 'Adequate', 'Poor'] },
  },
};

const READ_INSTRUCTIONS = `You assist an ophthalmologist. You get one or more eye images of one eye (fundus photograph, OCT, slit-lamp or external photo) with the test name, the eye, age, sex and systemic illness.
Write a preliminary read for the doctor to check:
- imageType: what the image really is (if it is not what the test name says, say so in limitations).
- findings: 2 to 6 short observations of what is visible: optic disc (cup-disc ratio, pallor, rim), macula (foveal reflex, exudates, oedema, drusen), vessels (AV ratio, nicking, new vessels), haemorrhages, microaneurysms, cotton-wool spots, laser scars, detachment; or for anterior photos the lids, conjunctiva, cornea, lens opacity, pterygium.
- impression: one or two sentences.
- grading: diabetic retinopathy grade (no DR / mild / moderate / severe NPDR / PDR, with or without macular oedema), cataract type and grade, or estimated CDR; "Not applicable" otherwise.
- urgency: Urgent for PDR, vitreous haemorrhage, retinal detachment, papilloedema, corneal ulcer; Soon for moderate/severe NPDR, macular oedema, suspicious disc; else Routine.
- confidence 0-100 and limitations (single field photo, poor focus, small pupil).
Describe only what the image shows. Never give a name, ID or date.`;

export function validateImageRead(raw: unknown): EyeImageRead | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const findings = list(r.findings, 8);
  const impression = str(r.impression);
  const confidence = pct(r.confidence);
  const imageQuality = ['Good', 'Adequate', 'Poor'].includes(r.imageQuality as string) ? (r.imageQuality as EyeImageRead['imageQuality']) : null;
  const urgency = ['Routine', 'Soon', 'Urgent'].includes(r.urgency as string) ? (r.urgency as EyeImageRead['urgency']) : 'Routine';
  if (!findings.length || !impression || Number.isNaN(confidence) || !imageQuality) return null;
  if (leaks([...findings, impression])) return null;
  return { imageType: str(r.imageType) || 'Eye image', findings, impression, grading: str(r.grading) || 'Not applicable', urgency, confidence, limitations: list(r.limitations, 4), imageQuality };
}

export function eyeImageReadTask(input: { test: string; eye: string; age: number; sex: string; systemic: string[]; imageCount: number }, images: AiImage[]): StructuredTask<EyeImageRead> {
  return {
    feature: 'eyeImageRead',
    instructions: READ_INSTRUCTIONS,
    input,
    images,
    schema: READ_SCHEMA,
    validate: validateImageRead,
    timeoutMs: 60_000,
    sample: () => ({
      imageType: input.test,
      findings: ['SAMPLE — no AI service is connected, so the image was not examined.'],
      impression: 'Sample only — connect the AI provider for a real preliminary read.',
      grading: 'Not applicable',
      urgency: 'Routine',
      confidence: 0,
      limitations: ['Sample mode: the image was not read.'],
      imageQuality: 'Adequate',
    }),
  };
}

// ---------- 3. Patient counselling in Tamil and English ----------

export interface EyeCounsel {
  titleEnglish: string;
  titleTamil: string;
  whatIsItEnglish: string;
  whatIsItTamil: string;
  treatmentEnglish: string;
  treatmentTamil: string;
  dosEnglish: string[];
  dosTamil: string[];
  dontsEnglish: string[];
  dontsTamil: string[];
  comeBackEnglish: string;
  comeBackTamil: string;
}

const COUNSEL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['titleEnglish', 'titleTamil', 'whatIsItEnglish', 'whatIsItTamil', 'treatmentEnglish', 'treatmentTamil', 'dosEnglish', 'dosTamil', 'dontsEnglish', 'dontsTamil', 'comeBackEnglish', 'comeBackTamil'],
  properties: Object.fromEntries(
    ['titleEnglish', 'titleTamil', 'whatIsItEnglish', 'whatIsItTamil', 'treatmentEnglish', 'treatmentTamil', 'comeBackEnglish', 'comeBackTamil']
      .map((k) => [k, { type: 'string' }])
      .concat(['dosEnglish', 'dosTamil', 'dontsEnglish', 'dontsTamil'].map((k) => [k, { type: 'array', items: { type: 'string' } }])),
  ),
};

const COUNSEL_INSTRUCTIONS = `You write patient education for an eye hospital in Tamil Nadu, India. Patients are often elderly, from villages, with little schooling.
You get a topic (a diagnosis or a surgery), optionally which eye, the patient's age and systemic illness.
Write it twice: simple English, and simple spoken Tamil in Tamil script (not formal literary Tamil; common words like "கண்ணாடி", "சொட்டு மருந்து", "ஆபரேஷன்" are fine).
- title, whatIsIt (2-3 short sentences), treatment (2-4 sentences: what will be done, how long, is it painful),
- dos and donts: 3 to 6 short items each, practical (eye drops technique, no head bath, sugar control, wear dark glasses, do not rub the eye...),
- comeBack: the warning signs to come back immediately and the usual review schedule.
Be accurate, kind and reassuring without false promises. No prices. No names or IDs.`;

const okText = (r: Record<string, unknown>, k: string) => str(r[k]);

export function validateCounsel(raw: unknown): EyeCounsel | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const out: EyeCounsel = {
    titleEnglish: okText(r, 'titleEnglish'),
    titleTamil: okText(r, 'titleTamil'),
    whatIsItEnglish: okText(r, 'whatIsItEnglish'),
    whatIsItTamil: okText(r, 'whatIsItTamil'),
    treatmentEnglish: okText(r, 'treatmentEnglish'),
    treatmentTamil: okText(r, 'treatmentTamil'),
    dosEnglish: list(r.dosEnglish, 8),
    dosTamil: list(r.dosTamil, 8),
    dontsEnglish: list(r.dontsEnglish, 8),
    dontsTamil: list(r.dontsTamil, 8),
    comeBackEnglish: okText(r, 'comeBackEnglish'),
    comeBackTamil: okText(r, 'comeBackTamil'),
  };
  if (!out.titleEnglish || !out.whatIsItEnglish || !out.whatIsItTamil) return null;
  return out;
}

export function eyeCounselTask(input: { topic: string; eye?: string; age?: number; systemic?: string[] }): StructuredTask<EyeCounsel> {
  return {
    feature: 'eyeCounsel',
    instructions: COUNSEL_INSTRUCTIONS,
    input,
    schema: COUNSEL_SCHEMA,
    validate: validateCounsel,
    timeoutMs: 60_000,
    sample: () => ({
      titleEnglish: `${input.topic} (SAMPLE)`,
      titleTamil: `${input.topic} (மாதிரி)`,
      whatIsItEnglish: 'SAMPLE — no AI service is connected. Use the built-in leaflet or connect the AI provider.',
      whatIsItTamil: 'மாதிரி — AI இணைக்கப்படவில்லை.',
      treatmentEnglish: 'Sample.',
      treatmentTamil: 'மாதிரி.',
      dosEnglish: ['Sample'],
      dosTamil: ['மாதிரி'],
      dontsEnglish: ['Sample'],
      dontsTamil: ['மாதிரி'],
      comeBackEnglish: 'Sample.',
      comeBackTamil: 'மாதிரி.',
    }),
  };
}

// ---------- 4. The day's operations brief for the medical director ----------

export interface EyeBrief {
  headline: string;
  highlights: string[];
  risks: string[];
  actions: string[];
}

const BRIEF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'highlights', 'risks', 'actions'],
  properties: {
    headline: { type: 'string' },
    highlights: { type: 'array', items: { type: 'string' } },
    risks: { type: 'array', items: { type: 'string' } },
    actions: { type: 'array', items: { type: 'string' } },
  },
};

export function validateBrief(raw: unknown): EyeBrief | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const out = { headline: str(r.headline), highlights: list(r.highlights, 6), risks: list(r.risks, 6), actions: list(r.actions, 6) };
  if (!out.headline || !out.actions.length) return null;
  if (leaks([out.headline, ...out.highlights, ...out.risks, ...out.actions])) return null;
  return out;
}

export function eyeBriefTask(input: Record<string, unknown>): StructuredTask<EyeBrief> {
  return {
    feature: 'eyeBrief',
    instructions: `You brief the medical director of an Indian eye hospital on today's operations. You get counts only (no patient identities): OPD numbers by stage, waits, priorities, departments, surgeries and OT readiness, tests pending, stock alerts, revenue, and a few recent days for comparison.
Write: headline (one sentence), highlights (2-4 short points of what is going well, with numbers), risks (0-4: bottlenecks, long waits, stock, pending clearances, unreported tests), actions (2-5 concrete steps for the next hours, e.g. "Open a second refraction lane", "Call pharmacy to reorder IOL 22.5 D").
Use only the numbers given. Be brief and practical. Never invent names or IDs.`,
    input,
    schema: BRIEF_SCHEMA,
    validate: validateBrief,
    timeoutMs: 45_000,
    sample: () => ({ headline: 'SAMPLE — AI is not connected.', highlights: ['Sample only'], risks: [], actions: ['Connect the AI provider for a real brief'] }),
  };
}
