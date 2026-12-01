import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { escapeRegex } from '../../common/utils/escape-regex';
import { isoDate } from '../../common/utils/clinic-time';
import {
  EYE_STAGES,
  EyeBill,
  EyeBillDocument,
  EyeCounter,
  EyeCounterDocument,
  EyeInvestigation,
  EyeInvestigationDocument,
  EyeStock,
  EyeStockDocument,
  EyePatient,
  EyePatientDocument,
  EyeStage,
  EyeSurgery,
  EyeSurgeryDocument,
  EyeVisit,
  EyeVisitDocument,
  INVESTIGATION_TESTS,
  OPTICAL_STATUSES,
  PRIORITIES,
  OpticalOrder,
  OpticalOrderDocument,
  SURGERY_STATUSES,
  VISIT_TYPES,
} from './schemas/eye.schemas';
import {
  EYE_DIAGNOSES,
  EYE_DROPS,
  EYE_PRICE_LIST,
  EYE_PROCEDURES,
  LENS_COATINGS,
  LENS_MATERIALS,
  LENS_TYPES,
  PRE_OP_CHECKS,
} from './eye-catalog';

/** Minutes the pupil takes to dilate after the drops. */
export const DILATION_MINUTES = 30;

const EYES = ['RE', 'LE', 'BE'];

// ---------- input cleaning (bodies arrive untyped; nothing unknown or oversized is stored) ----------

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const num = (v: unknown, min = 0, max = 10_000_000) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0;
};
const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Keeps a small tree of strings, numbers and booleans (the optometry and exam forms). */
function cleanTree(value: unknown, depth = 0): any {
  if (value == null) return null;
  if (typeof value === 'string') return value.slice(0, 300);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth >= 4 || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,30}$/.test(k)) continue;
    const c = cleanTree(v, depth + 1);
    if (c !== null && c !== '') out[k] = c;
  }
  return out;
}

const oid = (id: string) => {
  if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid id');
  return new Types.ObjectId(id);
};

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return isoDate(d);
};

@Injectable()
export class EyeService {
  constructor(
    @InjectModel(EyePatient.name) private patients: Model<EyePatientDocument>,
    @InjectModel(EyeVisit.name) private visits: Model<EyeVisitDocument>,
    @InjectModel(EyeSurgery.name) private surgeries: Model<EyeSurgeryDocument>,
    @InjectModel(OpticalOrder.name) private optical: Model<OpticalOrderDocument>,
    @InjectModel(EyeBill.name) private bills: Model<EyeBillDocument>,
    @InjectModel(EyeCounter.name) private counters: Model<EyeCounterDocument>,
    @InjectModel(EyeStock.name) private stock: Model<EyeStockDocument>,
    @InjectModel(EyeInvestigation.name) private investigations: Model<EyeInvestigationDocument>,
  ) {}

  today() {
    return isoDate(new Date());
  }

  private async nextSeq(key: string) {
    const c = await this.counters.findOneAndUpdate({ key }, { $inc: { seq: 1 } }, { upsert: true, new: true });
    return c.seq;
  }

  catalog() {
    return {
      stages: EYE_STAGES,
      visitTypes: VISIT_TYPES,
      surgeryStatuses: SURGERY_STATUSES,
      opticalStatuses: OPTICAL_STATUSES,
      priceList: EYE_PRICE_LIST,
      procedures: EYE_PROCEDURES,
      diagnoses: EYE_DIAGNOSES,
      drops: EYE_DROPS,
      lensTypes: LENS_TYPES,
      lensMaterials: LENS_MATERIALS,
      lensCoatings: LENS_COATINGS,
      preOpChecks: PRE_OP_CHECKS,
      dilationMinutes: DILATION_MINUTES,
      investigationTests: INVESTIGATION_TESTS,
    };
  }

  // ---------- dashboard ----------

  async dashboard(day = this.today()): Promise<Record<string, unknown>> {
    const [visits, surgeriesToday, upcoming, opticalOpen, bills, patientsTotal, newPatients] = await Promise.all([
      this.visits.find({ date: day }).sort({ token: 1 }).lean(),
      this.surgeries.find({ date: day, status: { $ne: 'cancelled' } }).sort({ time: 1 }),
      this.surgeries.countDocuments({ status: { $in: ['advised', 'scheduled', 'pre-op'] } }),
      this.optical.find({ status: { $in: ['ordered', 'in-lab', 'ready'] } }).lean(),
      this.bills.find({ date: day }).lean(),
      this.patients.countDocuments(),
      this.patients.countDocuments({ createdAt: { $gte: new Date(`${day}T00:00:00`) } }),
    ]);

    const byStage: Record<string, number> = Object.fromEntries(EYE_STAGES.map((s) => [s, 0]));
    for (const v of visits) byStage[v.stage] = (byStage[v.stage] ?? 0) + 1;

    const byType: Record<string, number> = {};
    for (const v of visits) byType[v.visitType] = (byType[v.visitType] ?? 0) + 1;

    // Diagnoses made today, most common first.
    const dx: Record<string, number> = {};
    for (const v of visits) for (const d of v.diagnoses ?? []) dx[d.name] = (dx[d.name] ?? 0) + 1;
    const diagnosisMix = Object.entries(dx)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    // Average minutes from check-in to finishing, for visits done today.
    const done = visits.filter((v) => v.stage === 'done' && v.stageLog?.length);
    const turnaround = done.length
      ? Math.round(
          done.reduce((sum, v) => {
            const first = new Date(v.stageLog[0].at).getTime();
            const last = new Date(v.stageLog[v.stageLog.length - 1].at).getTime();
            return sum + (last - first) / 60000;
          }, 0) / done.length,
        )
      : null;

    const now = Date.now();
    const dilationReady = visits.filter(
      (v) => v.stage === 'dilation' && v.dilatedAt && now - new Date(v.dilatedAt).getTime() >= DILATION_MINUTES * 60000,
    ).length;

    const collected = bills.reduce((s, b) => s + (b.paid ?? 0), 0);
    const billed = bills.reduce((s, b) => s + (b.total ?? 0), 0);
    const recalls = await this.recalls(day);
    const [lowStock, investigationsPending] = await Promise.all([
      this.stock.find({ $expr: { $lte: ['$qty', '$reorderLevel'] } }).select('kind name brand power qty reorderLevel').lean(),
      this.investigations.countDocuments({ status: { $in: ['ordered', 'done'] } }),
    ]);

    return {
      date: day,
      opd: { total: visits.length, waiting: visits.filter((v) => v.stage !== 'done').length, done: done.length, byStage, byType },
      turnaroundMinutes: turnaround,
      dilationReady,
      surgeriesToday,
      surgeriesPipeline: upcoming,
      optical: {
        open: opticalOpen.length,
        ready: opticalOpen.filter((o) => o.status === 'ready').length,
        inLab: opticalOpen.filter((o) => o.status === 'in-lab').length,
      },
      revenue: { billed, collected, pending: billed - collected, bills: bills.length },
      diagnosisMix,
      patients: { total: patientsTotal, newToday: newPatients },
      recallsDue: recalls.filter((r) => r.dueDate <= day).length,
      recallsUpcoming: recalls.length,
      lowStock: lowStock.map((x) => ({ ...x, id: String(x._id), _id: undefined })),
      investigationsPending,
    };
  }

  // ---------- patients ----------

  async listPatients(q?: string) {
    const term = str(q, 60);
    const filter = term
      ? { $or: [{ name: { $regex: escapeRegex(term), $options: 'i' } }, { mrn: { $regex: escapeRegex(term), $options: 'i' } }, { phone: { $regex: escapeRegex(term) } }] }
      : {};
    return this.patients.find(filter).sort({ updatedAt: -1 }).limit(50);
  }

  /** The registration fields a body may set (all optional except the name on create). */
  private patientFields(body: any, creating: boolean) {
    const out: Record<string, unknown> = {};
    const has = (k: string) => creating || body?.[k] !== undefined;
    if (has('name')) {
      const name = str(body?.name, 80);
      if (!name) throw new BadRequestException('Patient name is required');
      out.name = name;
    }
    if (has('phone')) {
      const phone = str(body?.phone, 15).replace(/[^\d+]/g, '');
      if (phone && phone.replace(/\D/g, '').length < 10) throw new BadRequestException('Phone number needs 10 digits');
      out.phone = phone;
    }
    if (has('age')) out.age = num(body?.age, 0, 120);
    if (has('systemic')) out.systemic = Array.isArray(body?.systemic) ? body.systemic.map((x: unknown) => str(x, 40)).filter(Boolean).slice(0, 10) : [];
    const texts: [string, number][] = [['sex', 10], ['city', 60], ['allergies', 200], ['ocularHistory', 300], ['address', 300], ['guardianName', 80], ['idType', 30], ['referralSource', 60], ['insuranceScheme', 80], ['insuranceId', 40], ['branch', 40]];
    for (const [k, max] of texts) if (has(k)) out[k] = str(body?.[k], max);
    if (has('idLast4')) out.idLast4 = str(body?.idLast4, 20).replace(/\D/g, '').slice(-4);
    if (has('photo')) {
      const photo = str(body?.photo, 400_000);
      if (photo && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)) throw new BadRequestException('Photo must be a JPEG, PNG or WebP image');
      out.photo = photo;
    }
    return out;
  }

  async createPatient(body: any) {
    const fields = this.patientFields(body, true);
    const seq = await this.nextSeq('mrn');
    return this.patients.create({ mrn: `EYE-${String(seq).padStart(6, '0')}`, ...fields });
  }

  async updatePatient(id: string, body: any) {
    const p = await this.patients.findByIdAndUpdate(oid(id), { $set: this.patientFields(body, false) }, { new: true });
    if (!p) throw new NotFoundException('Patient not found');
    return p;
  }

  /** Patients who may already be registered: same phone, or a name that starts the same. */
  async duplicates(phone?: string, name?: string) {
    const or: Record<string, unknown>[] = [];
    const digits = str(phone, 15).replace(/\D/g, '');
    if (digits.length >= 10) or.push({ phone: { $regex: escapeRegex(digits.slice(-10)) + '$' } });
    const n = str(name, 80);
    if (n.length >= 3) or.push({ name: { $regex: '^' + escapeRegex(n), $options: 'i' } });
    if (!or.length) return [];
    return this.patients.find({ $or: or }).select('-photo').limit(8);
  }

  async getPatient(id: string) {
    const patient = await this.patients.findById(oid(id));
    if (!patient) throw new NotFoundException('Patient not found');
    const [visits, surgeries, opticalOrders, bills] = await Promise.all([
      this.visits.find({ patientId: patient._id }).sort({ date: -1, token: -1 }),
      this.surgeries.find({ patientId: patient._id }).sort({ createdAt: -1 }),
      this.optical.find({ patientId: patient._id }).sort({ createdAt: -1 }),
      this.bills.find({ patientId: patient._id }).sort({ createdAt: -1 }),
    ]);
    return { patient, visits, surgeries, opticalOrders, bills };
  }

  // ---------- OPD visits ----------

  async checkIn(body: any, by: string) {
    const patient = await this.patients.findById(oid(str(body?.patientId, 40)));
    if (!patient) throw new NotFoundException('Patient not found');
    const date = this.today();
    const open = await this.visits.findOne({ patientId: patient._id, date, stage: { $ne: 'done' } });
    if (open) throw new BadRequestException(`${patient.name} is already checked in today (token ${open.token})`);
    const visitType = VISIT_TYPES.includes(body?.visitType) ? body.visitType : 'new';
    const now = new Date();
    // Token numbers are unique per day; on a race, take the next one.
    for (let attempt = 0; attempt < 5; attempt++) {
      const last = await this.visits.findOne({ date }).sort({ token: -1 }).select('token').lean();
      try {
        return await this.visits.create({
          patientId: patient._id,
          mrn: patient.mrn,
          patientName: patient.name,
          age: patient.age,
          sex: patient.sex,
          date,
          token: (last?.token ?? 0) + 1,
          visitType,
          complaint: str(body?.complaint, 300),
          doctor: str(body?.doctor, 60),
          department: str(body?.department, 60) || 'Comprehensive Ophthalmology',
          room: str(body?.room, 30),
          priority: PRIORITIES.includes(body?.priority) ? body.priority : visitType === 'emergency' ? 'urgent' : visitType === 'post-op' ? 'high' : 'normal',
          queueStatus: 'waiting',
          queuedAt: now,
          appointmentId: body?.appointmentId && Types.ObjectId.isValid(body.appointmentId) ? new Types.ObjectId(body.appointmentId) : null,
          branch: str(body?.branch, 40) || patient.branch,
          stage: 'vision',
          stageLog: [
            { stage: 'registered', at: now, by },
            { stage: 'vision', at: now, by },
          ],
        });
      } catch (err: any) {
        if (err?.code !== 11000) throw err;
      }
    }
    throw new BadRequestException('Could not issue a token, please try again');
  }

  listVisits(day?: string) {
    return this.visits.find({ date: isDay(day) ? day : this.today() }).sort({ token: 1 });
  }

  async getVisit(id: string) {
    const visit = await this.visits.findById(oid(id));
    if (!visit) throw new NotFoundException('Visit not found');
    // The last visit with a workup or prescription, to compare against.
    const previous = await this.visits
      .findOne({ patientId: visit.patientId, _id: { $ne: visit._id }, date: { $lte: visit.date } })
      .sort({ date: -1, token: -1 });
    const patient = await this.patients.findById(visit.patientId);
    return { visit, previous, patient };
  }

  async moveStage(id: string, stage: string, by: string) {
    if (!EYE_STAGES.includes(stage as EyeStage)) throw new BadRequestException('Unknown stage');
    const visit = await this.visits.findById(oid(id));
    if (!visit) throw new NotFoundException('Visit not found');
    if (visit.stage === stage) return visit;
    visit.stage = stage as EyeStage;
    visit.stageLog.push({ stage, at: new Date(), by });
    visit.queueStatus = 'waiting';
    visit.queuedAt = new Date();
    if (stage === 'dilation') visit.dilatedAt = new Date();
    return visit.save();
  }

  async saveWorkup(id: string, body: any, by: string) {
    const visit = await this.visits.findById(oid(id));
    if (!visit) throw new NotFoundException('Visit not found');
    visit.workup = cleanTree(body?.workup) ?? {};
    visit.markModified('workup');
    visit.workupBy = by;
    const next = str(body?.next, 20);
    if (next && EYE_STAGES.includes(next as EyeStage) && next !== visit.stage) {
      visit.stage = next as EyeStage;
      visit.stageLog.push({ stage: next, at: new Date(), by });
      visit.queueStatus = 'waiting';
      visit.queuedAt = new Date();
      if (next === 'dilation') visit.dilatedAt = new Date();
    }
    return visit.save();
  }

  async saveExam(id: string, body: any, by: string) {
    const visit = await this.visits.findById(oid(id));
    if (!visit) throw new NotFoundException('Visit not found');
    visit.exam = cleanTree(body?.exam) ?? {};
    visit.markModified('exam');
    visit.diagnoses = (Array.isArray(body?.diagnoses) ? body.diagnoses : [])
      .slice(0, 12)
      .map((d: any) => ({ eye: EYES.includes(d?.eye) ? d.eye : 'BE', name: str(d?.name, 120), code: str(d?.code, 20) }))
      .filter((d: any) => d.name);
    visit.drops = (Array.isArray(body?.drops) ? body.drops : [])
      .slice(0, 15)
      .map((d: any) => ({
        name: str(d?.name, 120),
        eye: EYES.includes(d?.eye) ? d.eye : 'BE',
        frequency: str(d?.frequency, 100),
        duration: str(d?.duration, 60),
        instructions: str(d?.instructions, 200),
      }))
      .filter((d: any) => d.name);
    visit.glassesRx = cleanTree(body?.glassesRx);
    visit.markModified('glassesRx');
    visit.advice = str(body?.advice, 1000);
    visit.followUpDate = isDay(body?.followUpDate) ? body.followUpDate : '';
    visit.surgeryAdvised = !!body?.surgeryAdvised;
    visit.examBy = by;
    visit.examAt = new Date();
    if (!visit.doctor) visit.doctor = by;
    const next = str(body?.next, 20);
    if (next && EYE_STAGES.includes(next as EyeStage) && next !== visit.stage) {
      visit.stage = next as EyeStage;
      visit.stageLog.push({ stage: next, at: new Date(), by });
      visit.queueStatus = 'waiting';
      visit.queuedAt = new Date();
    }
    return visit.save();
  }

  // ---------- surgery ----------

  listSurgeries(status?: string, day?: string) {
    const filter: Record<string, unknown> = {};
    if (status && SURGERY_STATUSES.includes(status as any)) filter.status = status;
    if (isDay(day)) filter.date = day;
    return this.surgeries.find(filter).sort({ date: 1, time: 1, createdAt: -1 }).limit(200);
  }

  async createSurgery(body: any) {
    const patient = await this.patients.findById(oid(str(body?.patientId, 40)));
    if (!patient) throw new NotFoundException('Patient not found');
    const eye = str(body?.eye, 2);
    if (eye !== 'RE' && eye !== 'LE') throw new BadRequestException('Choose the eye: RE or LE');
    const procedure = str(body?.procedure, 120);
    if (!procedure) throw new BadRequestException('Procedure is required');
    const known = EYE_PROCEDURES.find((p) => p.name === procedure);
    const date = isDay(body?.date) ? body.date : '';
    return this.surgeries.create({
      patientId: patient._id,
      mrn: patient.mrn,
      patientName: patient.name,
      age: patient.age,
      sex: patient.sex,
      visitId: body?.visitId && Types.ObjectId.isValid(body.visitId) ? new Types.ObjectId(body.visitId) : null,
      eye,
      procedure,
      anaesthesia: str(body?.anaesthesia, 40) || known?.anaesthesia || '',
      surgeon: str(body?.surgeon, 60),
      date,
      time: str(body?.time, 10),
      theatre: str(body?.theatre, 30),
      status: date ? 'scheduled' : 'advised',
      packagePrice: body?.packagePrice != null ? num(body.packagePrice) : known?.price ?? 0,
      checklist: {},
    });
  }

  async updateSurgery(id: string, body: any) {
    const s = await this.surgeries.findById(oid(id));
    if (!s) throw new NotFoundException('Surgery not found');
    if (body?.status !== undefined) {
      if (!SURGERY_STATUSES.includes(body.status)) throw new BadRequestException('Unknown status');
      if (['pre-op', 'in-ot', 'done'].includes(body.status) && !(isDay(body?.date) ? body.date : s.date)) {
        throw new BadRequestException('Book a surgery date first');
      }
      if (body.status === 'in-ot') {
        const missing = PRE_OP_CHECKS.filter((c) => !({ ...(s.checklist ?? {}), ...(cleanTree(body?.checklist) ?? {}) })[c.key]);
        if (missing.length) throw new BadRequestException(`Pre-op checklist incomplete: ${missing.map((m) => m.label).join(', ')}`);
      }
      // The lens used comes off the IOL shelf when the surgery is done.
      if (body.status === 'done' && s.status !== 'done') await this.issueIol(s);
      s.status = body.status;
    }
    if (body?.date !== undefined) {
      s.date = isDay(body.date) ? body.date : '';
      if (s.date && s.status === 'advised') s.status = 'scheduled';
    }
    for (const k of ['time', 'theatre', 'surgeon', 'anaesthesia', 'procedure'] as const) {
      if (body?.[k] !== undefined) (s as any)[k] = str(body[k], 120);
    }
    for (const k of ['preOpNotes', 'operativeNotes', 'complications'] as const) {
      if (body?.[k] !== undefined) (s as any)[k] = str(body[k], 2000);
    }
    if (body?.packagePrice !== undefined) s.packagePrice = num(body.packagePrice);
    if (body?.biometry !== undefined) {
      s.biometry = cleanTree(body.biometry);
      s.markModified('biometry');
    }
    if (body?.iol !== undefined) {
      s.iol = cleanTree(body.iol);
      s.markModified('iol');
    }
    if (body?.checklist !== undefined) {
      const c = cleanTree(body.checklist) ?? {};
      s.checklist = Object.fromEntries(PRE_OP_CHECKS.map((p) => [p.key, !!c[p.key]]));
      s.markModified('checklist');
    }
    return s.save();
  }

  /** Takes one IOL of the chosen power off the shelf (brand match first). Notes when the power was not in stock. */
  private async issueIol(s: EyeSurgeryDocument) {
    const power = Number(s.iol?.power);
    if (!Number.isFinite(power) || !s.iol) return;
    const shelf = await this.stock.find({ kind: 'IOL', power, qty: { $gt: 0 } });
    const brand = String(s.iol.brand ?? '').toLowerCase();
    const pick = shelf.find((x) => brand && (brand.includes(x.brand.toLowerCase()) || x.name.toLowerCase().includes(brand))) ?? shelf[0];
    if (!pick) {
      s.operativeNotes = [s.operativeNotes, `IOL ${power} D was not in stock records.`].filter(Boolean).join('\n');
      return;
    }
    pick.qty -= 1;
    await pick.save();
    s.iol = { ...s.iol, stockId: String(pick._id), stockName: `${pick.brand} ${pick.name}`.trim() };
    s.markModified('iol');
  }

  /** How many IOLs of a power are on the shelf. */
  async iolAvailability(power: number) {
    return this.stock.find({ kind: 'IOL', power }).select('name brand power qty price');
  }

  async addReview(id: string, body: any, by: string) {
    const s = await this.surgeries.findById(oid(id));
    if (!s) throw new NotFoundException('Surgery not found');
    if (s.status !== 'done') throw new BadRequestException('Post-op reviews start after the surgery is done');
    const label = str(body?.label, 30);
    if (!label) throw new BadRequestException('Which review (Day 1, Week 1…)?');
    s.reviews.push({ label, date: this.today(), va: str(body?.va, 20), iop: str(body?.iop, 10), notes: str(body?.notes, 1000), by });
    return s.save();
  }

  // ---------- optical ----------

  listOptical(status?: string) {
    const filter = status && OPTICAL_STATUSES.includes(status as any) ? { status } : {};
    return this.optical.find(filter).sort({ createdAt: -1 }).limit(200);
  }

  async createOptical(body: any) {
    const patient = await this.patients.findById(oid(str(body?.patientId, 40)));
    if (!patient) throw new NotFoundException('Patient not found');
    let rx = cleanTree(body?.rx);
    let visitId: Types.ObjectId | null = null;
    if (body?.visitId && Types.ObjectId.isValid(body.visitId)) {
      const v = await this.visits.findById(body.visitId);
      if (v) {
        visitId = v._id as Types.ObjectId;
        rx = rx && Object.keys(rx).length ? rx : v.glassesRx;
      }
    }
    if (!rx || !Object.keys(rx).length) throw new BadRequestException('No glasses prescription: the doctor writes one at the consultation');
    // A frame from the shelf comes off stock and brings its name and price.
    let frameStockId: Types.ObjectId | null = null;
    if (body?.frameStockId && Types.ObjectId.isValid(body.frameStockId)) {
      const fr = await this.stock.findOneAndUpdate({ _id: body.frameStockId, qty: { $gte: 1 } }, { $inc: { qty: -1 } }, { new: true });
      if (!fr) throw new BadRequestException('That frame is out of stock');
      frameStockId = fr._id as Types.ObjectId;
      if (!str(body?.frame, 80)) body.frame = `${fr.brand} ${fr.name}`.trim();
      if (body?.framePrice === undefined || body?.framePrice === '') body.framePrice = fr.price;
    }
    const framePrice = num(body?.framePrice);
    const lensPrice = num(body?.lensPrice);
    const total = framePrice + lensPrice;
    const advance = Math.min(total, num(body?.advance));
    const seq = await this.nextSeq('optical');
    return this.optical.create({
      orderNo: `OPT-${String(seq).padStart(5, '0')}`,
      patientId: patient._id,
      mrn: patient.mrn,
      patientName: patient.name,
      phone: patient.phone,
      visitId,
      rx,
      frame: str(body?.frame, 80),
      frameStockId,
      framePrice,
      lensType: str(body?.lensType, 40),
      lensMaterial: str(body?.lensMaterial, 40),
      coatings: Array.isArray(body?.coatings) ? body.coatings.map((c: unknown) => str(c, 40)).filter(Boolean).slice(0, 6) : [],
      lensPrice,
      total,
      advance,
      dueDate: isDay(body?.dueDate) ? body.dueDate : addDays(this.today(), 3),
    });
  }

  async setOpticalStatus(id: string, status: string, balancePaid?: boolean) {
    if (!OPTICAL_STATUSES.includes(status as any)) throw new BadRequestException('Unknown status');
    const o = await this.optical.findById(oid(id));
    if (!o) throw new NotFoundException('Order not found');
    if (status === 'delivered') {
      if (o.advance < o.total && !balancePaid) throw new BadRequestException(`Collect the balance ₹${o.total - o.advance} before delivery`);
      o.advance = o.total;
      o.deliveredAt = new Date();
    }
    o.status = status as any;
    return o.save();
  }

  // ---------- billing ----------

  listBills(day?: string) {
    return this.bills.find(isDay(day) ? { date: day } : {}).sort({ createdAt: -1 }).limit(200);
  }

  /**
   * One bill for any counter: OPD services, pharmacy, optical or a surgery package. Items with a stockId come off the
   * shelf (all or nothing), GST is worked out from each item's rate (prices include GST), and several payments
   * (cash + UPI, insurance…) can settle it.
   */
  async createBill(body: any, by: string) {
    const patient = await this.patients.findById(oid(str(body?.patientId, 40)));
    if (!patient) throw new NotFoundException('Patient not found');
    const raw = (Array.isArray(body?.items) ? body.items : []).slice(0, 40);
    const items: { label: string; category: string; qty: number; rate: number; gstRate: number; stockId: Types.ObjectId | null; batch: string; amount: number }[] = [];
    for (const i of raw) {
      const qty = Math.max(1, Math.round(num(i?.qty ?? 1, 1, 10_000)));
      let label = str(i?.label, 120);
      let rate = i?.rate !== undefined ? num(i.rate, 0, 1_000_000) : 0;
      let gstRate = num(i?.gstRate, 0, 28);
      let stockId: Types.ObjectId | null = null;
      let batch = '';
      if (i?.stockId && Types.ObjectId.isValid(i.stockId)) {
        const st = await this.stock.findById(i.stockId);
        if (!st) throw new BadRequestException('A stock item on the bill no longer exists');
        if (st.qty < qty) throw new BadRequestException(`Only ${st.qty} of ${st.name} in stock`);
        stockId = st._id as Types.ObjectId;
        label = label || `${st.brand ? st.brand + ' ' : ''}${st.name}`;
        if (i?.rate === undefined) rate = st.price;
        if (i?.gstRate === undefined) gstRate = st.gstRate ?? 0;
        batch = st.batch ?? '';
      }
      const amount = rate > 0 ? Math.round(rate * qty * 100) / 100 : num(i?.amount, 0, 1_000_000);
      if (label && amount > 0) items.push({ label, category: str(i?.category, 40), qty, rate: rate || amount / qty, gstRate, stockId, batch, amount });
    }
    if (!items.length) throw new BadRequestException('Add at least one item with an amount');
    const gross = items.reduce((s, i) => s + i.amount, 0);
    const discount = Math.min(gross, num(body?.discount));
    if (discount > 0 && discount >= gross * 0.2 && !str(body?.discountReason, 10)) throw new BadRequestException('A discount of 20% or more needs a reason');
    const total = Math.round((gross - discount) * 100) / 100;
    const scale = gross ? total / gross : 1;
    const gstAmount = Math.round(items.reduce((s, i) => s + (i.amount * scale * i.gstRate) / (100 + i.gstRate), 0) * 100) / 100;

    const payIn = Array.isArray(body?.payments) && body.payments.length ? body.payments : num(body?.paid) > 0 ? [{ mode: body?.paymentMode || 'Cash', amount: body.paid }] : [];
    const payments: { mode: string; amount: number; ref: string; at: Date; by: string }[] = [];
    let left = total;
    for (const p of payIn.slice(0, 5)) {
      const amount = Math.min(left, num(p?.amount));
      if (amount <= 0) continue;
      payments.push({ mode: str(p?.mode, 30) || 'Cash', amount, ref: str(p?.ref, 60), at: new Date(), by });
      left -= amount;
    }
    const paid = Math.round((total - left) * 100) / 100;
    const category = ['OPD', 'Pharmacy', 'Optical', 'Surgery'].includes(body?.category) ? body.category : items.every((i) => i.category === 'Pharmacy') ? 'Pharmacy' : 'OPD';

    // Take the goods off the shelf; if any line is short, put back what was taken.
    const taken: { id: Types.ObjectId; qty: number }[] = [];
    for (const i of items.filter((x) => x.stockId)) {
      const ok = await this.stock.findOneAndUpdate({ _id: i.stockId, qty: { $gte: i.qty } }, { $inc: { qty: -i.qty } });
      if (!ok) {
        for (const t of taken) await this.stock.updateOne({ _id: t.id }, { $inc: { qty: t.qty } });
        throw new BadRequestException(`${i.label} just went out of stock`);
      }
      taken.push({ id: i.stockId!, qty: i.qty });
    }

    const seq = await this.nextSeq('bill');
    const visitId = body?.visitId && Types.ObjectId.isValid(body.visitId) ? new Types.ObjectId(body.visitId) : null;
    const bill = await this.bills.create({
      billNo: `${category === 'Pharmacy' ? 'PH' : category === 'Optical' ? 'OP' : 'EB'}-${String(seq).padStart(5, '0')}`,
      patientId: patient._id,
      mrn: patient.mrn,
      patientName: patient.name,
      visitId,
      date: this.today(),
      category,
      items,
      discount,
      discountReason: str(body?.discountReason, 200),
      gstAmount,
      total,
      paid,
      payments,
      paymentMode: payments.map((p) => p.mode).join(' + '),
      status: paid >= total ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
      insuranceScheme: str(body?.insuranceScheme, 80),
      claimNo: str(body?.claimNo, 60),
      createdBy: by,
    });
    if (visitId) {
      const v = await this.visits.findById(visitId);
      if (v) {
        if (category === 'Pharmacy') v.pharmacyBillId = bill._id as Types.ObjectId;
        // A bill paid in full at the billing desk (the visit's last stop) finishes the visit; a fee taken at
        // registration does not.
        if (category === 'OPD' && bill.status === 'paid' && v.stage === 'billing') {
          v.stage = 'done';
          v.queueStatus = 'waiting';
          v.stageLog.push({ stage: 'done', at: new Date(), by });
        }
        await v.save();
      }
    }
    return bill;
  }

  async payBill(id: string, body: any, by = '') {
    const b = await this.bills.findById(oid(id));
    if (!b) throw new NotFoundException('Bill not found');
    const due = Math.round((b.total - b.paid) * 100) / 100;
    if (due <= 0) throw new BadRequestException('This bill is already paid');
    const amount = Math.min(due, num(body?.amount));
    if (amount <= 0) throw new BadRequestException('Enter the amount received');
    const mode = str(body?.paymentMode, 30) || 'Cash';
    b.payments.push({ mode, amount, ref: str(body?.ref, 60), at: new Date(), by });
    b.paid = Math.round((b.paid + amount) * 100) / 100;
    b.paymentMode = [...new Set(b.payments.map((p) => p.mode))].join(' + ');
    b.status = b.paid >= b.total ? 'paid' : 'partial';
    return b.save();
  }

  /** Money back to the patient (cancelled test, returned frame…). Stock lines are not put back automatically. */
  async refundBill(id: string, body: any, by = '') {
    const b = await this.bills.findById(oid(id));
    if (!b) throw new NotFoundException('Bill not found');
    const amount = num(body?.amount);
    const reason = str(body?.reason, 200);
    if (amount <= 0) throw new BadRequestException('Enter the refund amount');
    if (!reason) throw new BadRequestException('A refund needs a reason');
    if (amount > b.paid - b.refunded) throw new BadRequestException(`At most ₹${b.paid - b.refunded} can be refunded`);
    b.refunded = Math.round((b.refunded + amount) * 100) / 100;
    b.payments.push({ mode: `Refund (${str(body?.paymentMode, 20) || 'Cash'})`, amount: -amount, ref: reason, at: new Date(), by });
    return b.save();
  }

  // ---------- recalls / follow-ups ----------

  /** Who should come back in the next 14 days (or is overdue): review dates the doctor set, and post-op reviews. */
  async recalls(day = this.today()) {
    const horizon = addDays(day, 14);
    const since = addDays(day, -30);
    const [visits, surgeries] = await Promise.all([
      this.visits.find({ followUpDate: { $gte: since, $lte: horizon } }).sort({ followUpDate: 1 }).lean(),
      this.surgeries.find({ status: 'done', date: { $gte: addDays(day, -40) } }).lean(),
    ]);
    // A follow-up is kept once the patient has a later visit.
    const later = await this.visits
      .find({ patientId: { $in: visits.map((v) => v.patientId) }, date: { $gte: since } })
      .select('patientId date')
      .lean();
    const out: { kind: string; patientId: string; mrn: string; patientName: string; dueDate: string; reason: string; phone?: string }[] = [];
    for (const v of visits) {
      const came = later.some((l) => String(l.patientId) === String(v.patientId) && l.date > v.date && l.date >= v.followUpDate);
      if (came) continue;
      out.push({
        kind: 'review',
        patientId: String(v.patientId),
        mrn: v.mrn,
        patientName: v.patientName,
        dueDate: v.followUpDate,
        reason: v.diagnoses?.map((d) => `${d.name} (${d.eye})`).join(', ') || 'Review',
      });
    }
    const POST_OP = [
      { label: 'Day 1', days: 1 },
      { label: 'Week 1', days: 7 },
      { label: 'Month 1', days: 30 },
    ];
    for (const s of surgeries) {
      for (const r of POST_OP) {
        if (s.reviews?.some((x) => x.label === r.label)) continue;
        const due = addDays(s.date, r.days);
        if (due > horizon) continue;
        out.push({
          kind: 'post-op',
          patientId: String(s.patientId),
          mrn: s.mrn,
          patientName: s.patientName,
          dueDate: due,
          reason: `${r.label} post-op · ${s.procedure} (${s.eye})`,
        });
        break; // one pending review per surgery at a time
      }
    }
    const phones = await this.patients
      .find({ _id: { $in: [...new Set(out.map((o) => o.patientId))].map((i) => new Types.ObjectId(i)) } })
      .select('phone')
      .lean();
    for (const o of out) o.phone = phones.find((p) => String(p._id) === o.patientId)?.phone ?? '';
    return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  }
}
