import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isValidObjectId } from 'mongoose';
import { providerErrorReason } from '../ai/ai-failure';
import { AiService } from '../ai/ai.service';
import { Consultation, ConsultationDocument } from '../consultations/schemas/consultation.schema';
import { LabTestReport, LabReportDocument } from '../lab-reports/schemas/lab-report.schema';
import { Medication, MedicationDocument } from '../medications/schemas/medication.schema';
import { Patient, PatientDocument } from '../patients/schemas/patient.schema';
import { VitalsRecord, VitalsRecordDocument } from '../vitals/schemas/vitals.schema';
import { AssistAnswer, AssistContext, assistTask, redactNumbers } from './assistant-ai';

/** 'ai': real answer; 'sample': canned demo (AI_PROVIDER=sample); 'record': AI off or failed, facts from the record only. */
export type AssistSource = 'ai' | 'sample' | 'record';

export interface AssistResult extends AssistAnswer {
  source: AssistSource;
  reason?: string;
}

export interface AssistRequest {
  question: string;
  context: AssistContext;
  uhid?: string;
  draft?: string;
  reportId?: string;
}

const REASONS: Record<string, string> = {
  off: 'AI is off: turn on Clinical Suggestions in Settings → AI, or set AI_PROVIDER=claude and ANTHROPIC_API_KEY on the server.',
  timeout: 'The AI took too long to answer. Try again.',
  invalid: 'The AI answer could not be used. Try asking again.',
  provider_error: 'The AI service returned an error. Check the API key and try again.',
};

const clip = (s: unknown, max: number) => (typeof s === 'string' ? redactNumbers(s.trim()).slice(0, max) : '');
const sexOf = (g: unknown): 'M' | 'F' | 'Other' | null => {
  const s = typeof g === 'string' ? g.trim().toLowerCase() : '';
  return s === 'male' || s === 'm' ? 'M' : s === 'female' || s === 'f' ? 'F' : s ? 'Other' : null;
};

type Lean<T> = T & { _id?: unknown };

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  constructor(
    private readonly ai: AiService,
    @InjectModel(Patient.name) private readonly patients: Model<PatientDocument>,
    @InjectModel(Medication.name) private readonly medications: Model<MedicationDocument>,
    @InjectModel(VitalsRecord.name) private readonly vitals: Model<VitalsRecordDocument>,
    @InjectModel(LabTestReport.name) private readonly labs: Model<LabReportDocument>,
    @InjectModel(Consultation.name) private readonly consultations: Model<ConsultationDocument>,
  ) {}

  async ask(req: AssistRequest): Promise<AssistResult> {
    const record = req.uhid ? await this.record(req.uhid) : null;
    const report = req.reportId ? await this.report(req.reportId, req.uhid) : null;

    // Built from a whitelist: never the name, UHID, phone, address or database ids.
    const input: Record<string, unknown> = {
      question: redactNumbers(req.question.trim()),
      patient: record?.forAi ?? null,
      ...(req.draft?.trim() ? { draft: clip(req.draft, 8_000) } : {}),
      ...(report ? { report: report.forAi } : {}),
    };

    const fallback = (reason: string): AssistResult => ({ ...this.recordAnswer(record?.forAi ?? null, report?.forAi ?? null), source: 'record', reason });
    try {
      const res = await this.ai.runStructured(assistTask(req.context, input));
      if (res.ok === true) return { ...res.value, source: res.sample ? 'sample' : 'ai' };
      const { failure, detail } = res as Extract<typeof res, { ok: false }>;
      if (failure !== 'off') this.logger.warn(`Assistant AI failed: ${failure}`);
      return fallback(failure === 'provider_error' ? providerErrorReason(detail, REASONS[failure]) : REASONS[failure]);
    } catch (e) {
      // Only the kind of failure: the message could carry what was sent.
      this.logger.warn(`Assistant AI request failed (${e instanceof Error ? e.name : typeof e})`);
      return fallback(REASONS.provider_error);
    }
  }

  /** A de-identified view of the patient's chart for the AI. */
  private async record(uhid: string) {
    const p = await this.patients.findOne({ uhid }).lean().exec();
    if (!p) throw new NotFoundException('Patient not found');
    const [meds, vitals, labs, visits] = await Promise.all([
      this.medications.find({ uhid }).lean().exec(),
      this.vitals.find({ uhid }).sort({ recordedAt: -1 }).limit(5).lean().exec(),
      this.labs.find({ uhid }).sort({ date: -1, time: -1 }).limit(6).lean().exec(),
      this.consultations.find({ uhid }).sort({ visitDate: -1, visitTime: -1 }).limit(3).lean().exec(),
    ]);
    const forAi = {
      age: typeof p.age === 'number' ? p.age : null,
      sex: sexOf(p.gender),
      bloodGroup: p.bloodGroup || null,
      department: p.department || null,
      status: p.status || null,
      conditions: (p.conditions ?? []).map((c) => clip(c, 120)),
      allergies: (p.allergies ?? []).map((a) => clip(a, 120)),
      medications: (meds as Lean<Medication>[]).map((m) => ({
        medicine: clip(m.medicine, 120),
        dose: clip(m.dose, 60),
        frequency: clip(m.frequency, 60),
        route: clip(m.route, 40),
        indication: clip(m.indication, 120),
        status: clip(m.status, 30),
        since: clip(m.startDate, 20),
      })),
      vitals: (vitals as Lean<VitalsRecord>[]).map((v) => ({
        at: clip(v.recordedAt, 30),
        bp: v.bpSystolic && v.bpDiastolic ? `${v.bpSystolic}/${v.bpDiastolic}` : null,
        heartRate: v.heartRate ?? null,
        temperature: v.temperature ?? null,
        respiratoryRate: v.respiratoryRate ?? null,
        sugarFasting: v.bloodSugarFasting ?? null,
        sugarPostMeal: v.bloodSugarPostPrandial ?? null,
        weightKg: v.weightKg ?? null,
        bmi: v.bmi ?? null,
      })),
      labs: (labs as Lean<LabTestReport>[]).map((l) => this.labForAi(l)),
      recentVisits: (visits as Lean<Consultation>[]).map((c) => ({
        date: clip(c.visitDate, 20),
        type: clip(c.visitType, 40),
        department: clip(c.department, 60),
        reason: clip(c.reason, 300),
        subjective: clip(c.subjective, 800),
        objective: clip(c.objective, 800),
        assessment: clip(c.assessment, 600),
        plan: clip(c.plan, 800),
      })),
    };
    return { forAi };
  }

  private labForAi(l: Lean<LabTestReport>) {
    return {
      test: clip(l.testName, 120),
      date: clip(l.date, 20),
      status: clip(l.status, 20),
      results: (l.groups ?? []).flatMap((g) =>
        (g.parameters ?? []).map((x) => ({
          name: clip(x.name, 80),
          value: typeof x.result === 'number' ? x.result : clip(String(x.result ?? ''), 60),
          unit: clip(x.unit, 20),
          range: clip(x.referenceRange, 60),
          flag: clip(x.status, 20),
          critical: Boolean(x.critical),
        })),
      ),
    };
  }

  private async report(id: string, uhid?: string) {
    const l = isValidObjectId(id) ? await this.labs.findById(id).lean().exec() : null;
    if (!l || (uhid && l.uhid !== uhid)) throw new NotFoundException('Lab report not found');
    return { forAi: this.labForAi(l as Lean<LabTestReport>) };
  }

  /** What can be said without AI: the record's own facts, nothing interpreted. */
  private recordAnswer(patient: Record<string, any> | null, report: Record<string, any> | null): AssistAnswer {
    const points: string[] = [];
    const cautions: string[] = [];
    if (report) {
      const abnormal = (report.results as any[]).filter((r) => (r.flag && !/normal/i.test(r.flag)) || r.critical);
      points.push(`${report.test} (${report.date || 'date not recorded'}): ${abnormal.length ? `${abnormal.length} value(s) outside range` : 'no values flagged'}`);
      for (const r of abnormal.slice(0, 5)) points.push(`${r.name}: ${r.value} ${r.unit} (${r.flag}${r.range ? `, range ${r.range}` : ''})`);
      if (abnormal.some((r) => r.critical)) cautions.push('Critical value in this report: confirm the doctor has acknowledged it.');
    }
    if (patient) {
      const p = patient;
      points.push(`${p.age ?? '—'} y, ${p.sex ?? '—'}${p.conditions.length ? `; conditions: ${p.conditions.join(', ')}` : '; no conditions recorded'}`);
      const active = p.medications.filter((m: any) => !/stop|discontinu|complete/i.test(m.status));
      if (active.length) points.push(`Medicines: ${active.slice(0, 6).map((m: any) => `${m.medicine} ${m.dose}`.trim()).join(', ')}`);
      const v = p.vitals[0];
      if (v) points.push(`Last vitals (${v.at}): BP ${v.bp ?? '—'}, HR ${v.heartRate ?? '—'}`);
      if (p.allergies.length) cautions.push(`Allergies: ${p.allergies.join(', ')}`);
    }
    return {
      answer: patient || report
        ? 'AI is not available, so your question was not answered. These are the facts from the record.'
        : 'AI is not available, so your question was not answered. Open a patient to see facts from their record.',
      points: points.slice(0, 8),
      cautions: cautions.slice(0, 5),
      suggestedQuestions: [],
    };
  }
}
