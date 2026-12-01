import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AiService } from '../ai/ai.service';
import { providerErrorReason } from '../ai/ai-failure';
import { AiImage } from '../ai/ai-types';
import { loadImage } from '../imaging/imaging-images';
import { isoDate } from '../../common/utils/clinic-time';
import { eyeAssistTask, eyeCounselTask, eyeImageReadTask } from './eye-ai';
import {
  EyeCamp,
  EyeCampDocument,
  EyeInvestigation,
  EyeInvestigationDocument,
  EyePatient,
  EyePatientDocument,
  EyeStock,
  EyeStockDocument,
  EyeVisit,
  EyeVisitDocument,
  INVESTIGATION_TESTS,
} from './schemas/eye.schemas';

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const num = (v: unknown, min = 0, max = 10_000_000) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0;
};
const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const oid = (id: string) => {
  if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid id');
  return new Types.ObjectId(id);
};

/** An uploaded image (data: URL, ~1 MB request limit) or a picture already on the web app. */
const IMAGE_SRC = /^(data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+|\/demo\/eye\/[\w.-]+\.(jpg|jpeg|png|webp))$/;

const AI_REASONS = {
  off: 'AI is switched off for the eye hospital (Settings → AI).',
  timeout: 'The AI took too long. Try again.',
  invalid: 'The AI answer could not be used. Try again.',
  provider_error: 'The AI service could not be reached. Try again in a moment.',
};

@Injectable()
export class EyeExtraService {
  constructor(
    @InjectModel(EyePatient.name) private patients: Model<EyePatientDocument>,
    @InjectModel(EyeVisit.name) private visits: Model<EyeVisitDocument>,
    @InjectModel(EyeInvestigation.name) private investigations: Model<EyeInvestigationDocument>,
    @InjectModel(EyeStock.name) private stock: Model<EyeStockDocument>,
    @InjectModel(EyeCamp.name) private camps: Model<EyeCampDocument>,
    private readonly ai: AiService,
    private readonly config: ConfigService,
  ) {}

  private aiError(res: { failure: keyof typeof AI_REASONS; detail?: string }) {
    const reason = res.failure === 'provider_error' ? providerErrorReason(res.detail, AI_REASONS.provider_error) : AI_REASONS[res.failure];
    throw new BadRequestException(reason);
  }

  // ---------- AI ----------

  async aiStatus() {
    return this.ai.status();
  }

  /** A second opinion on one visit, from its findings only (no name, MRN or phone goes to the AI). */
  async assist(visitId: string) {
    const visit = await this.visits.findById(oid(visitId));
    if (!visit) throw new NotFoundException('Visit not found');
    if (!visit.workup && !visit.exam) throw new BadRequestException('Record the optometry work-up or the examination first');
    const [patient, previous] = await Promise.all([
      this.patients.findById(visit.patientId).lean(),
      this.visits.findOne({ patientId: visit.patientId, _id: { $ne: visit._id }, date: { $lte: visit.date } }).sort({ date: -1 }).lean(),
    ]);
    const res = await this.ai.runStructured(
      eyeAssistTask({
        age: visit.age,
        sex: visit.sex,
        systemic: patient?.systemic ?? [],
        visitType: visit.visitType,
        complaint: visit.complaint,
        workup: visit.workup ?? {},
        exam: visit.exam ?? {},
        previous: previous ? { date: previous.date, workup: previous.workup, diagnoses: previous.diagnoses?.map((d) => `${d.name} (${d.eye})`) } : undefined,
      }),
    );
    if (res.ok === false) return this.aiError(res);
    const out = { ...res.value, sample: res.sample, model: res.model, latencyMs: res.latencyMs, at: new Date().toISOString() };
    await this.visits.updateOne({ _id: visit._id }, { $set: { aiAssist: out } });
    return out;
  }

  /** Patient leaflet in Tamil and English for a diagnosis or surgery. */
  async counsel(body: any) {
    const topic = str(body?.topic, 120);
    if (!topic) throw new BadRequestException('Choose a topic');
    const res = await this.ai.runStructured(
      eyeCounselTask({
        topic,
        eye: str(body?.eye, 4) || undefined,
        age: body?.age ? num(body.age, 0, 120) : undefined,
        systemic: Array.isArray(body?.systemic) ? body.systemic.map((s: unknown) => str(s, 40)).slice(0, 6) : undefined,
      }),
    );
    if (res.ok === false) return this.aiError(res);
    return { ...res.value, sample: res.sample, model: res.model };
  }

  // ---------- investigations ----------

  listInvestigations(q: { patientId?: string; status?: string; date?: string }) {
    const filter: Record<string, unknown> = {};
    if (q.patientId && Types.ObjectId.isValid(q.patientId)) filter.patientId = new Types.ObjectId(q.patientId);
    if (q.status && ['ordered', 'done', 'reported'].includes(q.status)) filter.status = q.status;
    if (isDay(q.date)) filter.date = q.date;
    return this.investigations.find(filter).sort({ createdAt: -1 }).limit(100);
  }

  async createInvestigation(body: any, by: string) {
    const patient = await this.patients.findById(oid(str(body?.patientId, 40)));
    if (!patient) throw new NotFoundException('Patient not found');
    const test = str(body?.test, 80);
    if (!INVESTIGATION_TESTS.includes(test as any)) throw new BadRequestException('Unknown test');
    return this.investigations.create({
      patientId: patient._id,
      mrn: patient.mrn,
      patientName: patient.name,
      age: patient.age,
      sex: patient.sex,
      visitId: body?.visitId && Types.ObjectId.isValid(body.visitId) ? new Types.ObjectId(body.visitId) : null,
      test,
      eye: ['RE', 'LE', 'BE'].includes(body?.eye) ? body.eye : 'BE',
      date: isoDate(new Date()),
      orderedBy: by,
    });
  }

  async updateInvestigation(id: string, body: any, by: string) {
    const inv = await this.investigations.findById(oid(id));
    if (!inv) throw new NotFoundException('Investigation not found');
    if (body?.images !== undefined) {
      const images = (Array.isArray(body.images) ? body.images : []).map((s: unknown) => str(s, 1_400_000)).filter(Boolean);
      if (images.length > 3) throw new BadRequestException('At most 3 images per test');
      if (images.some((s: string) => !IMAGE_SRC.test(s))) throw new BadRequestException('Only JPEG, PNG or WebP images can be attached');
      inv.images = images;
      if (images.length && inv.status === 'ordered') inv.status = 'done';
      // New pictures make an old AI read stale.
      inv.aiRead = null;
      inv.markModified('aiRead');
    }
    if (body?.findings !== undefined) inv.findings = str(body.findings, 3000);
    if (body?.report !== undefined) {
      inv.report = str(body.report, 3000);
      if (inv.report) {
        inv.status = 'reported';
        inv.reportedBy = by;
      }
    }
    return inv.save();
  }

  /** The AI looks at the test's images and drafts a read. */
  async readInvestigation(id: string) {
    const inv = await this.investigations.findById(oid(id));
    if (!inv) throw new NotFoundException('Investigation not found');
    if (!inv.images.length) throw new BadRequestException('Attach an image first');
    const origins = this.config.get<string[]>('cors.origins') ?? [];
    const loaded = await Promise.allSettled(inv.images.map((src) => loadImage(src, origins)));
    const images: AiImage[] = loaded.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    if (!images.length) throw new BadRequestException('The images could not be opened');
    const patient = await this.patients.findById(inv.patientId).lean();
    const res = await this.ai.runStructured(
      eyeImageReadTask({ test: inv.test, eye: inv.eye, age: inv.age, sex: inv.sex, systemic: patient?.systemic ?? [], imageCount: images.length }, images),
    );
    if (res.ok === false) return this.aiError(res);
    inv.aiRead = { ...res.value, sample: res.sample, model: res.model, readAt: new Date().toISOString(), imagesRead: images.length };
    inv.markModified('aiRead');
    return inv.save();
  }

  // ---------- stock ----------

  listStock(kind?: string) {
    return this.stock.find(kind ? { kind: str(kind, 20) } : {}).sort({ kind: 1, name: 1, power: 1 });
  }

  async createStock(body: any) {
    const kind = str(body?.kind, 20);
    const KINDS = ['IOL', 'Drop', 'Tablet', 'Ointment', 'Pharmacy consumable', 'Consumable', 'Frame', 'Sunglass', 'Contact lens', 'Spectacle lens', 'Optical accessory'];
    if (!KINDS.includes(kind)) throw new BadRequestException(`Kind is one of: ${KINDS.join(', ')}`);
    const name = str(body?.name, 120);
    if (!name) throw new BadRequestException('Name is required');
    return this.stock.create({
      kind,
      name,
      brand: str(body?.brand, 60),
      power: kind === 'IOL' ? num(body?.power, -10, 40) : 0,
      qty: Math.round(num(body?.qty, 0, 100000)),
      reorderLevel: Math.round(num(body?.reorderLevel, 0, 100000)),
      price: num(body?.price),
      expiry: isDay(body?.expiry) ? body.expiry : '',
      sku: str(body?.sku, 40),
      batch: str(body?.batch, 40),
      gstRate: num(body?.gstRate, 0, 28) || (['Frame', 'Sunglass', 'Contact lens', 'Spectacle lens', 'Optical accessory'].includes(kind) ? 12 : 0),
    });
  }

  /** Receive (+) or issue (−) stock. */
  async adjustStock(id: string, delta: unknown) {
    const d = Math.round(num(delta, -100000, 100000));
    if (!d) throw new BadRequestException('Enter a quantity');
    const item = await this.stock.findById(oid(id));
    if (!item) throw new NotFoundException('Item not found');
    if (item.qty + d < 0) throw new BadRequestException(`Only ${item.qty} in stock`);
    item.qty += d;
    return item.save();
  }

  // ---------- camps ----------

  listCamps() {
    return this.camps.find().sort({ date: -1 }).limit(100);
  }

  async createCamp(body: any) {
    const name = str(body?.name, 120);
    const place = str(body?.place, 120);
    if (!name || !place || !isDay(body?.date)) throw new BadRequestException('Name, place and date are required');
    return this.camps.create({ name, place, date: body.date, sponsor: str(body?.sponsor, 120), team: str(body?.team, 200), notes: str(body?.notes, 1000) });
  }

  async updateCamp(id: string, body: any) {
    const camp = await this.camps.findById(oid(id));
    if (!camp) throw new NotFoundException('Camp not found');
    for (const k of ['screened', 'cataract', 'refractive', 'glassesGiven', 'diabeticScreened', 'referred', 'surgeriesBooked'] as const) {
      if (body?.[k] !== undefined) (camp as any)[k] = Math.round(num(body[k], 0, 100000));
    }
    if (body?.notes !== undefined) camp.notes = str(body.notes, 1000);
    if (body?.status === 'done' || body?.status === 'planned') camp.status = body.status;
    return camp.save();
  }
}
