export type AiProviderName = 'none' | 'sample' | 'claude';
export type AiFeature = 'bedSuggestions' | 'coordinatorChat' | 'erAssist' | 'labSummary' | 'pharmacyExplain' | 'schedulingSummary' | 'revenueExplain' | 'revenueSummary' | 'dischargeCourse' | 'dischargeSummary' | 'supportSummary' | 'voiceToNotes' | 'useClinicalSuggestions' | 'imagingRead' | 'eyeAssist' | 'eyeImageRead' | 'eyeCounsel' | 'eyeBrief';
export type AiFailure = 'off' | 'timeout' | 'invalid' | 'provider_error';

export interface AiImage {
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  data: string;
}

/** One structured question for the AI; each feature builds its own. */
export interface StructuredTask<T> {
  feature: AiFeature;
  /** System prompt. */
  instructions: string;
  /** Sent as JSON in the user turn. */
  input: Record<string, unknown>;
  /** JSON schema: additionalProperties:false everywhere; no minLength/maxLength/maxItems (the API rejects them). */
  schema: Record<string, unknown>;
  /** Returns null when the answer is invalid. */
  validate(raw: unknown): T | null;
  /** Images sent before the JSON input (e.g. an X-ray), base64 without the data: prefix. */
  images?: AiImage[];
  /** Overrides AI_TIMEOUT_MS for a task that needs longer (e.g. a whole consultation transcript). */
  timeoutMs?: number;
  /** What the 'sample' provider returns. */
  sample(): T;
}

export type AiResult<T> =
  | { ok: true; value: T; sample: boolean; provider: AiProviderName; model: string; latencyMs: number }
  | { ok: false; failure: AiFailure; provider: AiProviderName; model: string; latencyMs: number; detail?: string };
