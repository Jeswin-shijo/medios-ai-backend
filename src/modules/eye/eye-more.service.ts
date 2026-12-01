import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { isoDate } from '../../common/utils/clinic-time';
import {
  EyeBill,
  EyeBillDocument,
  EyeFeedback,
  EyeFeedbackDocument,
  EyeOffer,
  EyeOfferDocument,
  EyePatient,
  EyePatientDocument,
  EyeSurgery,
  EyeSurgeryDocument,
  EyeVisit,
  EyeVisitDocument,
  OpticalOrder,
  OpticalOrderDocument,
} from './schemas/eye.schemas';

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const num = (v: unknown, min = 0, max = 10_000_000) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0;
};
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const oid = (id: string) => {
  if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid id');
  return new Types.ObjectId(id);
};
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return isoDate(d);
};

/** Where a visit stood at a moment in time, from its stage log (null: not yet checked in). */
export function stageAt(v: { stageLog?: { stage: string; at: Date }[] }, t: Date): string | null {
  let s: string | null = null;
  for (const m of v.stageLog ?? []) if (new Date(m.at).getTime() <= t.getTime()) s = m.stage;
  return s;
}

/** The nurse's checklists in the day-care ward. */
export const PRE_OP_NURSING = [
  { key: 'idBand', label: 'Identity band on, name & eye confirmed' },
  { key: 'consent', label: 'Consent form signed and in file' },
  { key: 'jewellery', label: 'Jewellery, dentures, hairpins removed' },
  { key: 'gown', label: 'OT gown and cap on' },
  { key: 'dilated', label: 'Dilating drops given ×3 (cataract)' },
  { key: 'antibiotic', label: 'Antibiotic drop instilled' },
  { key: 'marked', label: 'Operative eye marked' },
  { key: 'vitals', label: 'BP, pulse and sugar recorded' },
];
export const POST_OP_NURSING = [
  { key: 'shield', label: 'Eye pad / shield applied' },
  { key: 'postVitals', label: 'Post-op BP and pulse recorded' },
  { key: 'dropsTaught', label: 'Patient & attender taught to put drops' },
  { key: 'instructions', label: 'Post-op instructions sheet given (Tamil)' },
  { key: 'review', label: 'Day-1 review date given' },
];

@Injectable()
export class EyeMoreService {
  constructor(
    @InjectModel(EyePatient.name) private patients: Model<EyePatientDocument>,
    @InjectModel(EyeVisit.name) private visits: Model<EyeVisitDocument>,
    @InjectModel(EyeSurgery.name) private surgeries: Model<EyeSurgeryDocument>,
    @InjectModel(OpticalOrder.name) private optical: Model<OpticalOrderDocument>,
    @InjectModel(EyeBill.name) private bills: Model<EyeBillDocument>,
    @InjectModel(EyeFeedback.name) private feedback: Model<EyeFeedbackDocument>,
    @InjectModel(EyeOffer.name) private offers: Model<EyeOfferDocument>,
  ) {}

  private today() {
    return isoDate(new Date());
  }

  // ---------- desk notes ----------

  async addNote(visitId: string, text: unknown, by: string) {
    const t = str(text, 1000);
    if (!t) throw new BadRequestException('Write the note first');
    const v = await this.visits.findByIdAndUpdate(oid(visitId), { $push: { notes: { at: new Date(), by, text: t } } }, { new: true });
    if (!v) throw new NotFoundException('Visit not found');
    return v;
  }

  // ---------- patient feedback ----------

  async addFeedback(body: any) {
    const rating = Math.round(num(body?.rating, 0, 5));
    if (rating < 1) throw new BadRequestException('Choose 1 to 5 stars');
    const p = await this.patients.findById(oid(str(body?.patientId, 40)));
    if (!p) throw new NotFoundException('Patient not found');
    return this.feedback.create({
      patientId: p._id,
      visitId: body?.visitId && Types.ObjectId.isValid(body.visitId) ? new Types.ObjectId(body.visitId) : null,
      date: this.today(),
      rating,
      comment: str(body?.comment, 500),
      source: str(body?.source, 30) || 'Billing desk',
    });
  }

  async feedbackSummary(days = 30) {
    const from = addDays(this.today(), -(days - 1));
    const rows = await this.feedback.find({ date: { $gte: from } }).sort({ createdAt: -1 });
    const happy = rows.filter((r) => r.rating >= 4).length;
    return {
      count: rows.length,
      satisfactionPct: rows.length ? Math.round((happy / rows.length) * 100) : null,
      average: rows.length ? Math.round((rows.reduce((s, r) => s + r.rating, 0) / rows.length) * 10) / 10 : null,
      byStars: [5, 4, 3, 2, 1].map((s) => ({ stars: s, count: rows.filter((r) => r.rating === s).length })),
      recent: rows.filter((r) => r.comment).slice(0, 6).map((r) => ({ rating: r.rating, comment: r.comment, date: r.date, source: r.source })),
    };
  }

  // ---------- offers ----------

  listOffers() {
    return this.offers.find().sort({ active: -1, createdAt: -1 });
  }

  async createOffer(body: any) {
    const name = str(body?.name, 80);
    const appliesTo = str(body?.appliesTo, 40);
    const percent = num(body?.percent, 0, 90);
    if (!name || !appliesTo || percent <= 0) throw new BadRequestException('Name, what it applies to and a percentage are required');
    return this.offers.create({ name, appliesTo, percent, from: isDay(body?.from) ? body.from : this.today(), to: isDay(body?.to) ? body.to : '', active: true });
  }

  async updateOffer(id: string, body: any) {
    const o = await this.offers.findById(oid(id));
    if (!o) throw new NotFoundException('Offer not found');
    if (body?.active !== undefined) o.active = !!body.active;
    if (body?.percent !== undefined) o.percent = num(body.percent, 0, 90);
    if (body?.to !== undefined) o.to = isDay(body.to) ? body.to : '';
    return o.save();
  }

  /** Offers running today. */
  async activeOffers() {
    const d = this.today();
    return this.offers.find({ active: true, from: { $lte: d }, $or: [{ to: '' }, { to: { $gte: d } }] });
  }

  // ---------- optical customers ----------

  async opticalCustomers(q?: string) {
    const [orders, bills] = await Promise.all([
      this.optical.find().select('patientId patientName mrn phone total createdAt status'),
      this.bills.find({ category: 'Optical' }).select('patientId patientName mrn total date createdAt'),
    ]);
    const map = new Map<string, { patientId: string; name: string; mrn: string; phone: string; orders: number; purchases: number; spent: number; last: string; openOrders: number }>();
    const touch = (id: string, name: string, mrn: string) => {
      if (!map.has(id)) map.set(id, { patientId: id, name, mrn, phone: '', orders: 0, purchases: 0, spent: 0, last: '', openOrders: 0 });
      return map.get(id)!;
    };
    for (const o of orders) {
      const c = touch(String(o.patientId), o.patientName, o.mrn);
      c.orders += 1;
      c.spent += o.total;
      c.phone = c.phone || o.phone;
      const d = isoDate(new Date((o as any).createdAt));
      if (d > c.last) c.last = d;
      if (['ordered', 'in-lab', 'ready'].includes(o.status)) c.openOrders += 1;
    }
    for (const b of bills) {
      const c = touch(String(b.patientId), b.patientName, b.mrn);
      c.purchases += 1;
      c.spent += b.total;
      if (b.date > c.last) c.last = b.date;
    }
    let rows = [...map.values()];
    if (q) rows = rows.filter((r) => `${r.name} ${r.mrn} ${r.phone}`.toLowerCase().includes(q.toLowerCase()));
    const missing = rows.filter((r) => !r.phone).map((r) => new Types.ObjectId(r.patientId));
    if (missing.length) {
      const ps = await this.patients.find({ _id: { $in: missing } }).select('phone');
      for (const p of ps) {
        const r = rows.find((x) => x.patientId === String(p._id));
        if (r) r.phone = p.phone;
      }
    }
    return rows.sort((a, b) => b.last.localeCompare(a.last)).slice(0, 300).map((r) => ({ ...r, spent: Math.round(r.spent) }));
  }

  // ---------- Nursing OS: the day-care ward ----------

  private nursingStage(s: EyeSurgeryDocument) {
    const n = s.nursing ?? {};
    if (n.dischargedAt) return 'discharged';
    if (s.status === 'done') return 'recovery';
    if (s.status === 'in-ot') return 'in-ot';
    if (PRE_OP_NURSING.every((c) => n.checks?.[c.key])) return 'ready';
    return 'pre-op';
  }

  async nursingBoard(): Promise<Record<string, unknown>> {
    const day = this.today();
    const [list, dilation] = await Promise.all([
      this.surgeries.find({ $or: [{ date: day }, { date: addDays(day, -1), status: 'done', 'nursing.dischargedAt': { $exists: false } }], status: { $ne: 'cancelled' } }).sort({ time: 1 }),
      this.visits.find({ date: day, stage: 'dilation' }).select('token patientName mrn age sex dilatedAt department doctor'),
    ]);
    const patients = await this.patients.find({ _id: { $in: list.map((s) => s.patientId) } }).select('systemic allergies phone photo');
    const rows = list.map((s) => {
      const p = patients.find((x) => String(x._id) === String(s.patientId));
      const n = s.nursing ?? {};
      const lastVitals = (n.vitals ?? [])[(n.vitals ?? []).length - 1] ?? null;
      const flags: string[] = [];
      if (lastVitals) {
        const [sys, dia] = String(lastVitals.bp ?? '').split('/').map(Number);
        if (sys >= 160 || dia >= 100) flags.push(`BP ${lastVitals.bp} — inform anaesthetist`);
        if (Number(lastVitals.rbs) >= 200) flags.push(`RBS ${lastVitals.rbs} — inform doctor`);
      }
      if (p?.systemic?.includes('On blood thinners')) flags.push('On blood thinners');
      if (p?.allergies) flags.push(`Allergy: ${p.allergies}`);
      return {
        ...s.toJSON(),
        nursingStage: this.nursingStage(s),
        preDone: PRE_OP_NURSING.filter((c) => n.checks?.[c.key]).length,
        postDone: POST_OP_NURSING.filter((c) => n.checks?.[c.key]).length,
        lastVitals,
        flags,
        systemic: p?.systemic ?? [],
        phone: p?.phone ?? '',
      };
    });
    const count = (st: string) => rows.filter((r) => r.nursingStage === st).length;
    return {
      date: day,
      checklists: { pre: PRE_OP_NURSING, post: POST_OP_NURSING },
      rows,
      dilation: dilation.map((v) => ({ ...v.toJSON(), minutes: v.dilatedAt ? Math.round((Date.now() - new Date(v.dilatedAt).getTime()) / 60000) : 0 })),
      kpis: { total: rows.length, preOp: count('pre-op'), ready: count('ready'), inOt: count('in-ot'), recovery: count('recovery'), discharged: count('discharged'), dilating: dilation.length },
    };
  }

  async nursingUpdate(id: string, body: any, by: string) {
    const s = await this.surgeries.findById(oid(id));
    if (!s) throw new NotFoundException('Surgery not found');
    const n: Record<string, any> = { checks: {}, vitals: [], drops: [], notes: [], ...(s.nursing ?? {}) };
    if (body?.checks && typeof body.checks === 'object') {
      for (const c of [...PRE_OP_NURSING, ...POST_OP_NURSING]) if (body.checks[c.key] !== undefined) n.checks[c.key] = !!body.checks[c.key];
    }
    if (body?.vitals) {
      const bp = str(body.vitals.bp, 9);
      if (bp && !/^\d{2,3}\/\d{2,3}$/.test(bp)) throw new BadRequestException('BP as 130/80');
      const v = { at: new Date(), bp, pulse: Math.round(num(body.vitals.pulse, 0, 250)) || null, rbs: Math.round(num(body.vitals.rbs, 0, 800)) || null, by };
      if (!v.bp && !v.pulse && !v.rbs) throw new BadRequestException('Enter BP, pulse or sugar');
      n.vitals = [...n.vitals, v];
      if (s.status !== 'done') n.checks.vitals = true;
      else n.checks.postVitals = true;
    }
    if (body?.drop) {
      const drug = str(body.drop, 80);
      if (!drug) throw new BadRequestException('Which drop?');
      n.drops = [...n.drops, { at: new Date(), drug, by }];
      if (/tropic|phenyl|dilat/i.test(drug) && n.drops.filter((d: any) => /tropic|phenyl|dilat/i.test(d.drug)).length >= 3) n.checks.dilated = true;
      if (/moxi|antibiot|cipro/i.test(drug)) n.checks.antibiotic = true;
    }
    if (body?.note) n.notes = [...n.notes, { at: new Date(), text: str(body.note, 500), by }];
    if (body?.discharge) {
      if (s.status !== 'done') throw new BadRequestException('Discharge after the surgery is done');
      const missing = POST_OP_NURSING.filter((c) => !n.checks[c.key]);
      if (missing.length) throw new BadRequestException(`Before discharge: ${missing.map((m) => m.label).join(', ')}`);
      n.dischargedAt = new Date();
      n.dischargedBy = by;
    }
    s.nursing = n;
    s.markModified('nursing');
    // Pre-op complete in the ward moves the patient to "pre-op" on the OT list.
    if (s.status === 'scheduled' && PRE_OP_NURSING.filter((c) => n.checks[c.key]).length >= 3) s.status = 'pre-op';
    return s.save();
  }

  // ---------- vision screening numbers, with the same time yesterday ----------

  async screeningStats() {
    const day = this.today();
    const t = new Date(Date.now() - 86_400_000);
    const [today, yesterday] = await Promise.all([
      this.visits.find({ date: day }).select('stage stageLog workup queueStatus'),
      this.visits.find({ date: addDays(day, -1) }).select('stage stageLog'),
    ]);
    const prevIn = yesterday.filter((v) => stageAt(v, t));
    return {
      today: today.length,
      completed: today.filter((v) => v.workup).length,
      inProgress: today.filter((v) => v.stage === 'vision' && ['called', 'in-progress'].includes(v.queueStatus)).length,
      pending: today.filter((v) => v.stage === 'vision' && v.queueStatus === 'waiting').length,
      prev: { today: prevIn.length, completed: prevIn.filter((v) => !['registered', 'vision'].includes(stageAt(v, t) ?? '')).length },
    };
  }
}
