import { AiImage, StructuredTask } from '../ai/ai-types';

/**
 * The AI's preliminary read of a study's images. The model looks at the pictures
 * themselves; the study only tells it the modality, body part and the clinical question.
 * It is a draft for the radiologist, never the report.
 */

export interface ImagingRead {
  findings: string[];
  impression: string;
  /** 0–100: how sure the model is of its impression, from image quality and how clear the signs are. */
  confidence: number;
  /** What it could not judge (one view only, image quality, a single slice...). */
  limitations: string[];
  imageQuality: 'Good' | 'Adequate' | 'Poor';
}

export interface ImagingReadInput {
  title: string;
  modality: string;
  bodyPart: string;
  age?: number;
  sex?: string;
  conditions?: string[];
  imageCount: number;
}

const MAX = { findings: 8, limitations: 4, text: 400 };

const str = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, MAX.text) : '');
const list = (v: unknown, n: number) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, n) : []);

export function validateImagingRead(raw: unknown): ImagingRead | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const findings = list(r.findings, MAX.findings);
  const impression = str(r.impression);
  const confidence = typeof r.confidence === 'number' && Number.isFinite(r.confidence) ? Math.round(Math.min(100, Math.max(0, r.confidence))) : NaN;
  const imageQuality = ['Good', 'Adequate', 'Poor'].includes(r.imageQuality as string) ? (r.imageQuality as ImagingRead['imageQuality']) : null;
  if (!findings.length || !impression || Number.isNaN(confidence) || !imageQuality) return null;
  // Patient identifiers must never come back (the images carry none, but the model could invent one).
  if ([...findings, impression].some((t) => /MHK\d+|\d[\d\s-]{8,}\d/.test(t))) return null;
  return { findings, impression, confidence, limitations: list(r.limitations, MAX.limitations), imageQuality };
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['findings', 'impression', 'confidence', 'limitations', 'imageQuality'],
  properties: {
    findings: { type: 'array', items: { type: 'string' }, description: 'Short observations, one per item, from what is visible in the images.' },
    impression: { type: 'string', description: 'One or two sentences.' },
    confidence: { type: 'integer', description: '0 to 100.' },
    limitations: { type: 'array', items: { type: 'string' } },
    imageQuality: { type: 'string', enum: ['Good', 'Adequate', 'Poor'] },
  },
};

const INSTRUCTIONS = `You are assisting a hospital radiologist. You are given the images of one imaging study and its details (modality, body part, the patient's age, sex and known conditions).
Write a preliminary read of these images for the radiologist to check.
- Describe only what you can see in the images. Do not report anything the images cannot show, and do not copy the patient's conditions into the findings unless the images show a sign of them.
- Findings: 2 to 6 short sentences in standard radiology English (e.g. "Lung fields are clear.", "Cardiothoracic ratio within normal limits.").
- Impression: one or two sentences. Say "No acute abnormality seen." when that is what the images show.
- Confidence: 0-100. Lower it for a single view, a single slice, poor exposure, or subtle signs.
- Limitations: what this read cannot judge (e.g. "Single axial slice only; the rest of the study is not available.").
- imageQuality: Good, Adequate or Poor.
- If the images do not match the stated modality or body part, say so in limitations and lower the confidence.
Never give a name, ID or date. Never give a treatment plan.`;

/** What the 'sample' provider (no AI service) returns: plainly a placeholder. */
function sampleRead(input: ImagingReadInput): ImagingRead {
  return {
    findings: [`Sample read for ${input.title}: no AI service is connected, so the images were not examined.`],
    impression: 'Sample only — connect an AI provider for a real preliminary read.',
    confidence: 0,
    limitations: ['Sample mode: the images were not read.'],
    imageQuality: 'Adequate',
  };
}

export function imagingReadTask(input: ImagingReadInput, images: AiImage[]): StructuredTask<ImagingRead> {
  return {
    feature: 'imagingRead',
    instructions: INSTRUCTIONS,
    input: { ...input },
    images,
    schema: SCHEMA,
    validate: validateImagingRead,
    timeoutMs: 60000,
    sample: () => sampleRead(input),
  };
}
