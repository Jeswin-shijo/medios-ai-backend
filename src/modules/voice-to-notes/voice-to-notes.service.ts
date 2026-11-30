import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { providerErrorReason } from '../ai/ai-failure';
import { AiService } from '../ai/ai.service';
import { Patient, PatientDocument } from '../patients/schemas/patient.schema';
import { SourceLanguage, VoiceNote, templateVoiceNote, voiceNoteTask } from './voice-note-ai';

/** Where the note came from: the real AI, the canned sample (AI_PROVIDER=sample) or the plain transcript (AI off or failed). */
export type VoiceNoteSource = 'ai' | 'sample' | 'transcript';

export interface VoiceNoteResult extends VoiceNote {
  source: VoiceNoteSource;
  /** Why the AI was not used, when source is 'transcript'. */
  reason?: string;
}

const sexOf = (g: unknown): 'M' | 'F' | 'Other' | null => {
  const s = typeof g === 'string' ? g.trim().toLowerCase() : '';
  return s === 'male' || s === 'm' ? 'M' : s === 'female' || s === 'f' ? 'F' : s ? 'Other' : null;
};

const REASONS: Record<string, string> = {
  off: 'AI is off: turn on Voice-to-Notes in Settings → AI, or set AI_PROVIDER=claude and ANTHROPIC_API_KEY on the server.',
  timeout: 'The AI took too long. Try again, or record a shorter part.',
  invalid: 'The AI answer could not be used. Try again.',
  provider_error: 'The AI service returned an error. Check the API key and try again.',
};

@Injectable()
export class VoiceToNotesService {
  private readonly logger = new Logger(VoiceToNotesService.name);

  constructor(
    private readonly ai: AiService,
    @InjectModel(Patient.name) private readonly patients: Model<PatientDocument>,
  ) {}

  /** Turns a raw transcript (any supported language, or mixed) into a standard English clinical note. */
  async structure(input: { transcript: string; language: SourceLanguage; template?: string; uhid?: string }): Promise<VoiceNoteResult> {
    const transcript = input.transcript.trim();
    // Only age and sex leave the system, never the name or UHID.
    const patient = input.uhid ? await this.patients.findOne({ uhid: input.uhid }).select('age gender').lean().exec() : null;
    const task = voiceNoteTask({
      transcript,
      language: input.language,
      template: input.template?.trim() || 'SOAP',
      patient: { age: typeof patient?.age === 'number' ? patient.age : null, sex: sexOf(patient?.gender) },
    });

    try {
      const res = await this.ai.runStructured(task);
      if (res.ok === true) return { ...res.value, source: res.sample ? 'sample' : 'ai' };
      const { failure, detail } = res as Extract<typeof res, { ok: false }>;
      if (failure !== 'off') this.logger.warn(`Voice note AI failed: ${failure}`);
      const reason = failure === 'provider_error' ? providerErrorReason(detail, REASONS[failure]) : REASONS[failure];
      return { ...templateVoiceNote(transcript), source: 'transcript', reason };
    } catch (e) {
      // Only the kind of failure: the message could carry what was sent.
      this.logger.warn(`Voice note AI request failed (${e instanceof Error ? e.name : typeof e})`);
      return { ...templateVoiceNote(transcript), source: 'transcript', reason: REASONS.provider_error };
    }
  }

  getTemplates() {
    return [
      { id: 'qt-1', name: 'Standard SOAP Consultation', category: 'General' },
      { id: 'qt-2', name: 'Chronic Disease Follow-up (HTN/T2D)', category: 'Chronic Care' },
      { id: 'qt-3', name: 'Comprehensive Discharge Summary', category: 'Inpatient' },
      { id: 'qt-4', name: 'Pre-operative Clearance Note', category: 'Surgical' },
      { id: 'qt-5', name: 'Teleconsultation Summary', category: 'Outpatient' },
      { id: 'qt-6', name: 'Urgent Care / ER Encounter', category: 'Emergency' },
    ];
  }
}
