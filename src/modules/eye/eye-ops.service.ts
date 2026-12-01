import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { escapeRegex } from '../../common/utils/escape-regex';
import { isoDate } from '../../common/utils/clinic-time';
import { EyeService } from './eye.service';
import {
  APPOINTMENT_STATUSES,
  EyeAppointment,
  EyeAppointmentDocument,
  EyeBill,
  EyeBillDocument,
  EyeInvestigation,
  EyeInvestigationDocument,
  EyePatient,
  EyePatientDocument,
  EyeSettings,
  EyeSettingsDocument,
  EyeStaff,
  EyeStaffDocument,
  EyeStock,
  EyeStockDocument,
  EyeSurgery,
  EyeSurgeryDocument,
  EyeVisit,
  EyeVisitDocument,
  OpticalOrder,
  OpticalOrderDocument,
  PRIORITIES,
} from './schemas/eye.schemas';
import { PRE_OP_CHECKS } from './eye-catalog';
import { AiService } from '../ai/ai.service';
import { providerErrorReason } from '../ai/ai-failure';
import { eyeBriefTask } from './eye-ai';
import { EyeMoreService, stageAt } from './eye-more.service';

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
const num = (v: unknown, min = 0, max = 10_000_000) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0;
};
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const oid = (id: string) => {
  if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid id');
  return new Types.ObjectId(id);
};
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return isoDate(d);
};
const minutesSince = (d?: Date | string | null) => (d ? Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60000)) : 0);
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : null);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Queue tabs: which stages each one covers. */
const DOCTOR_STAGES = ['dilation', 'doctor'];
const OPTICAL_KINDS = ['Frame', 'Sunglass', 'Contact lens', 'Spectacle lens', 'Optical accessory'];
const PHARMACY_KINDS = ['Drop', 'Tablet', 'Ointment', 'Pharmacy consumable'];

@Injectable()
export class EyeOpsService {
  constructor(
    @InjectModel(EyePatient.name) private patients: Model<EyePatientDocument>,
    @InjectModel(EyeVisit.name) private visits: Model<EyeVisitDocument>,
    @InjectModel(EyeSurgery.name) private surgeries: Model<EyeSurgeryDocument>,
    @InjectModel(OpticalOrder.name) private optical: Model<OpticalOrderDocument>,
    @InjectModel(EyeBill.name) private bills: Model<EyeBillDocument>,
    @InjectModel(EyeInvestigation.name) private investigations: Model<EyeInvestigationDocument>,
    @InjectModel(EyeStock.name) private stock: Model<EyeStockDocument>,
    @InjectModel(EyeAppointment.name) private appointments: Model<EyeAppointmentDocument>,
    @InjectModel(EyeStaff.name) private staff: Model<EyeStaffDocument>,
    @InjectModel(EyeSettings.name) private settingsModel: Model<EyeSettingsDocument>,
    private readonly eye: EyeService,
    private readonly ai: AiService,
    private readonly more: EyeMoreService,
  ) {}

  private today() {
    return isoDate(new Date());
  }

  // ---------- settings and staff ----------

  async settings() {
    return (await this.settingsModel.findOne({ key: 'main' })) ?? this.settingsModel.create({ key: 'main', departments: ['Comprehensive Ophthalmology'] });
  }

  async updateSettings(body: any) {
    const s = await this.settings();
    for (const k of ['productName', 'hospitalName', 'tagline', 'address', 'phone', 'accreditation'] as const) {
      if (body?.[k] !== undefined) (s as any)[k] = str(body[k], 200);
    }
    for (const k of ['branches', 'departments', 'insuranceSchemes'] as const) {
      if (Array.isArray(body?.[k])) (s as any)[k] = body[k].map((x: unknown) => str(x, 80)).filter(Boolean).slice(0, 80);
    }
    if (body?.waitTargetMinutes !== undefined) s.waitTargetMinutes = Math.round(num(body.waitTargetMinutes, 5, 240));
    if (Array.isArray(body?.rooms)) {
      s.rooms = body.rooms.slice(0, 60).map((r: any) => ({ name: str(r?.name, 40), type: str(r?.type, 30) || 'Consultation', capacity: Math.round(num(r?.capacity, 0, 500)) })).filter((r: any) => r.name);
      s.markModified('rooms');
    }
    if (Array.isArray(body?.equipment)) {
      s.equipment = body.equipment.slice(0, 80).map((e: any, i: number) => ({
        id: str(e?.id, 40) || `eq-${Date.now()}-${i}`,
        name: str(e?.name, 60),
        kind: str(e?.kind, 40),
        room: str(e?.room, 40),
        status: ['available', 'in-use', 'maintenance'].includes(e?.status) ? e.status : 'available',
      })).filter((e: any) => e.name);
      s.markModified('equipment');
    }
    return s.save();
  }

  async setEquipmentStatus(id: string, status: string) {
    if (!['available', 'in-use', 'maintenance'].includes(status)) throw new BadRequestException('Status is available, in-use or maintenance');
    const s = await this.settings();
    const e = s.equipment.find((x) => x.id === id);
    if (!e) throw new NotFoundException('Equipment not found');
    e.status = status;
    s.markModified('equipment');
    return s.save();
  }

  listStaff(role?: string) {
    return this.staff.find({ ...(role ? { role: str(role, 30) } : {}) }).sort({ role: 1, name: 1 });
  }

  async createStaff(body: any) {
    const name = str(body?.name, 80);
    const role = str(body?.role, 30);
    if (!name || !role) throw new BadRequestException('Name and role are required');
    return this.staff.create({ name, role, qualification: str(body?.qualification, 120), department: str(body?.department, 60), room: str(body?.room, 30), branch: str(body?.branch, 40), timings: str(body?.timings, 80) });
  }

  async updateStaff(id: string, body: any) {
    const s = await this.staff.findById(oid(id));
    if (!s) throw new NotFoundException('Staff member not found');
    for (const k of ['name', 'role', 'qualification', 'department', 'room', 'branch', 'timings'] as const) if (body?.[k] !== undefined) (s as any)[k] = str(body[k], 120);
    if (body?.active !== undefined) s.active = !!body.active;
    return s.save();
  }

  // ---------- live OP queue ----------

  private queueRow(v: EyeVisitDocument | any) {
    const o = typeof v.toJSON === 'function' ? v.toJSON() : v;
    return { ...o, id: String(v._id ?? o.id), waitMinutes: minutesSince(v.queuedAt ?? v.createdAt), inClinicMinutes: minutesSince(v.stageLog?.[0]?.at) };
  }

  async queue() {
    const day = this.today();
    const t = new Date(Date.now() - 86_400_000);
    const [visits, settings, investigations, yesterday, surgeriesToday, surgeriesYesterday] = await Promise.all([
      this.visits.find({ date: day }).select('-workup -exam -glassesRx -aiAssist').sort({ token: 1 }),
      this.settings(),
      this.investigations.find({ date: day, status: { $ne: 'reported' } }).select('visitId patientId'),
      this.visits.find({ date: addDays(day, -1) }).select('stageLog'),
      this.surgeries.countDocuments({ date: day, status: { $ne: 'cancelled' } }),
      this.surgeries.countDocuments({ date: addDays(day, -1), status: { $ne: 'cancelled' } }),
    ]);
    // The same moment yesterday, for the tiles' comparison.
    const yAt = yesterday.map((v) => stageAt(v, t)).filter(Boolean) as string[];
    const prev = {
      todayOp: yAt.length,
      waitingConsultation: yAt.filter((s) => DOCTOR_STAGES.includes(s)).length,
      completed: yAt.filter((s) => s === 'done').length,
      surgeriesToday: surgeriesYesterday,
    };
    const open = visits.filter((v) => v.stage !== 'done');
    const pendingDx = new Set(investigations.map((i) => String(i.patientId)));
    const rows = open
      .map((v) => ({ ...this.queueRow(v), hasPendingTests: pendingDx.has(String(v.patientId)) }))
      .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) || +new Date(a.queuedAt) - +new Date(b.queuedAt));
    const examined = visits.filter((v) => v.examAt && v.stageLog?.[0]);
    const waits = examined.map((v) => (new Date(v.examAt!).getTime() - new Date(v.stageLog[0].at).getTime()) / 60000);
    const target = settings.waitTargetMinutes || 30;
    const byDepartment: Record<string, number> = {};
    for (const v of open) byDepartment[v.department || 'General'] = (byDepartment[v.department || 'General'] ?? 0) + 1;
    return {
      rows,
      counts: {
        all: open.length,
        consultation: open.filter((v) => DOCTOR_STAGES.includes(v.stage)).length,
        screening: open.filter((v) => v.stage === 'vision').length,
        diagnostics: rows.filter((r) => r.hasPendingTests).length,
        surgery: open.filter((v) => v.surgeryAdvised || v.stage === 'counselling').length,
        followUp: open.filter((v) => v.visitType === 'review' || v.visitType === 'post-op').length,
        byPriority: Object.fromEntries(PRIORITIES.map((p) => [p, open.filter((v) => v.priority === p).length])),
        completed: visits.length - open.length,
        inConsultation: open.filter((v) => DOCTOR_STAGES.includes(v.stage) && v.queueStatus === 'in-progress').length,
        waitingConsultation: open.filter((v) => DOCTOR_STAGES.includes(v.stage) && v.queueStatus !== 'in-progress').length,
        surgeriesToday,
      },
      prev,
      byDepartment: Object.entries(byDepartment).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      quickInfo: {
        avgWaitMinutes: waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null,
        longestWaitMinutes: rows.length ? Math.max(...rows.map((r) => r.waitMinutes)) : 0,
        todayOp: visits.length,
        onTimePct: pct(waits.filter((w) => w <= target).length, waits.length),
        targetMinutes: target,
      },
      rooms: settings.rooms,
    };
  }

  /** Queue actions at a desk: call, start, hold, resume, skip (to the back), or send to a room. */
  async queueAction(id: string, body: any) {
    const v = await this.visits.findById(oid(id));
    if (!v) throw new NotFoundException('Visit not found');
    if (v.stage === 'done') throw new BadRequestException('This visit is already finished');
    const action = str(body?.action, 20);
    switch (action) {
      case 'call':
        v.queueStatus = 'called';
        break;
      case 'start':
        v.queueStatus = 'in-progress';
        break;
      case 'hold':
        v.queueStatus = 'on-hold';
        break;
      case 'resume':
        v.queueStatus = 'waiting';
        break;
      case 'skip':
        v.queueStatus = 'waiting';
        v.queuedAt = new Date();
        break;
      case 'room': {
        const room = str(body?.room, 30);
        if (!room) throw new BadRequestException('Choose a room');
        v.room = room;
        v.queueStatus = 'called';
        break;
      }
      case 'priority':
        if (!PRIORITIES.includes(body?.priority)) throw new BadRequestException('Unknown priority');
        v.priority = body.priority;
        break;
      case 'doctor':
        v.doctor = str(body?.doctor, 60);
        if (body?.department !== undefined) v.department = str(body.department, 60);
        break;
      default:
        throw new BadRequestException('Unknown queue action');
    }
    return v.save();
  }

  /** Calls the next patient for a desk: highest priority first, then longest waiting. */
  async callNext(body: any) {
    const stage = ['vision', 'doctor', 'counselling', 'optical', 'billing'].includes(body?.stage) ? body.stage : 'doctor';
    const filter: Record<string, unknown> = { date: this.today(), stage: stage === 'doctor' ? { $in: DOCTOR_STAGES } : stage, queueStatus: 'waiting' };
    const doctor = str(body?.doctor, 60);
    if (doctor) filter.$or = [{ doctor }, { doctor: '' }];
    const candidates = await this.visits.find(filter).select('priority queuedAt dilatedAt stage');
    // A dilating patient is not ready before the drops have worked.
    const ready = candidates.filter((c) => c.stage !== 'dilation' || minutesSince(c.dilatedAt) >= 30);
    ready.sort((a, b) => (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) || +new Date(a.queuedAt) - +new Date(b.queuedAt));
    const next = ready[0];
    if (!next) throw new BadRequestException('No one is waiting for this desk');
    const v = await this.visits.findById(next._id);
    v!.queueStatus = 'called';
    if (body?.room) v!.room = str(body.room, 30);
    if (doctor && !v!.doctor) v!.doctor = doctor;
    return v!.save();
  }

  // ---------- command center ----------

  async command() {
    const day = this.today();
    const yesterday = addDays(day, -1);
    const [visits, prevVisits, settings, surgeriesToday, prevSurgeries, investigations, invToday, invYesterday, optical, stockLow, upcoming, recentDone, appts] = await Promise.all([
      this.visits.find({ date: day }).select('-exam -glassesRx'),
      this.visits.countDocuments({ date: yesterday }),
      this.settings(),
      this.surgeries.find({ date: day, status: { $ne: 'cancelled' } }).sort({ time: 1 }),
      this.surgeries.countDocuments({ date: yesterday, status: { $ne: 'cancelled' } }),
      this.investigations.find({ status: { $in: ['ordered', 'done'] } }).select('status patientName mrn test date aiRead.urgency'),
      this.investigations.find({ date: day }).select('status'),
      this.investigations.countDocuments({ date: yesterday }),
      this.optical.find({ status: { $in: ['ordered', 'in-lab', 'ready'] } }).select('status orderNo patientName mrn dueDate updatedAt'),
      this.stock.find({ $expr: { $lte: ['$qty', '$reorderLevel'] } }).select('kind name brand power qty'),
      this.surgeries.find({ date: { $gte: day, $lte: addDays(day, 2) }, status: { $in: ['scheduled', 'pre-op'] } }).select('patientName mrn date checklist iol procedure eye'),
      this.surgeries.find({ status: 'done', date: { $gte: addDays(day, -30) } }).select('patientName mrn date reviews procedure eye'),
      this.appointments.countDocuments({ date: day, status: { $in: ['confirmed', 'pending'] } }),
    ]);
    const open = visits.filter((v) => v.stage !== 'done');
    const done = visits.filter((v) => v.stage === 'done');
    const waitingDoctor = open.filter((v) => DOCTOR_STAGES.includes(v.stage) && v.queueStatus !== 'in-progress');
    const postOp = recentDone.filter((s) => s.date >= addDays(day, -7));

    // The same moment yesterday, so every tile can say "+12%" honestly.
    const t = new Date(Date.now() - 86_400_000);
    const [yVisits, invPrev, postOpPrev] = await Promise.all([
      this.visits.find({ date: yesterday }).select('stageLog'),
      this.investigations.countDocuments({ createdAt: { $lte: t }, $or: [{ status: { $ne: 'reported' } }, { updatedAt: { $gt: t } }] }),
      this.surgeries.countDocuments({ status: 'done', date: { $gte: addDays(yesterday, -7), $lte: yesterday } }),
    ]);
    const yAt = yVisits.map((v) => stageAt(v, t)).filter(Boolean) as string[];
    const kpis = {
      totalOp: { value: visits.length, prev: yAt.length || prevVisits || null },
      waitingConsultation: { value: waitingDoctor.length, prev: yAt.filter((s) => DOCTOR_STAGES.includes(s)).length },
      investigationsPending: { value: investigations.length, prev: invPrev, today: invToday.length, prevToday: invYesterday },
      surgeriesToday: { value: surgeriesToday.length, prev: prevSurgeries },
      postOp: { value: postOp.length, prev: postOpPrev },
      completedToday: { value: done.length, prev: yAt.filter((s) => s === 'done').length },
      appointmentsPending: { value: appts, prev: null },
    };
    const recallsDue = (await this.eye.recalls(day)).filter((r) => r.dueDate <= day).length;

    const flow = [
      { key: 'registration', label: 'Registration', count: visits.length },
      { key: 'screening', label: 'Screening', count: open.filter((v) => v.stage === 'vision').length },
      { key: 'consultation', label: 'Consultation', count: open.filter((v) => DOCTOR_STAGES.includes(v.stage)).length },
      { key: 'diagnostics', label: 'Diagnostics', count: invToday.filter((i) => i.status !== 'reported').length },
      { key: 'treatment', label: 'Treatment Plan', count: open.filter((v) => v.stage === 'counselling').length },
      { key: 'surgery', label: 'Surgery', count: surgeriesToday.filter((s) => s.status !== 'done').length },
      { key: 'optical', label: 'Optical', count: open.filter((v) => v.stage === 'optical').length },
      { key: 'billing', label: 'Billing', count: open.filter((v) => v.stage === 'billing').length },
      { key: 'followup', label: 'Follow-up', count: recallsDue },
      { key: 'done', label: 'Completed', count: done.length },
    ];

    const priorityQueue = open
      .map((v) => this.queueRow(v))
      .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) || +new Date(a.queuedAt) - +new Date(b.queuedAt))
      .slice(0, 8)
      .map((r) => ({ id: r.id, token: r.token, patientName: r.patientName, mrn: r.mrn, department: r.department, priority: r.priority, waitMinutes: r.waitMinutes, stage: r.stage, queueStatus: r.queueStatus }));

    // Alerts: from the records, most serious first.
    const alerts: { level: 'critical' | 'warning' | 'info' | 'good'; title: string; detail: string; screen: string }[] = [];
    const highIop = recentDone.flatMap((s) => (s.reviews ?? []).filter((r) => parseFloat(r.iop) > 25 && r.date >= addDays(day, -7)).map((r) => ({ s, r })));
    const todayHighIop = visits.filter((v) => ['post-op', 'review'].includes(v.visitType) && (Number(v.workup?.iop?.re) > 25 || Number(v.workup?.iop?.le) > 25));
    for (const { s, r } of highIop) alerts.push({ level: 'critical', title: 'Post-op IOP high', detail: `${s.patientName} (${s.mrn}) · ${r.label} IOP ${r.iop}`, screen: 'surgery' });
    for (const v of todayHighIop) alerts.push({ level: 'critical', title: 'IOP above 25 mmHg', detail: `${v.patientName} (${v.mrn}) · RE ${v.workup?.iop?.re ?? '—'} / LE ${v.workup?.iop?.le ?? '—'}`, screen: 'queue' });
    for (const i of investigations.filter((x) => x.aiRead?.urgency === 'Urgent' && x.status !== 'reported')) alerts.push({ level: 'critical', title: 'AI flagged an urgent image', detail: `${i.patientName} · ${i.test}`, screen: 'investigations' });
    const target = settings.waitTargetMinutes || 30;
    const late = open.filter((v) => minutesSince(v.queuedAt) > target * 2 && v.queueStatus !== 'on-hold');
    if (late.length) alerts.push({ level: 'warning', title: `${late.length} waiting over ${target * 2} min`, detail: late.slice(0, 3).map((v) => `${v.patientName} (${minutesSince(v.queuedAt)} min)`).join(', '), screen: 'queue' });
    const clearance = upcoming.filter((s) => PRE_OP_CHECKS.some((c) => !s.checklist?.[c.key]));
    if (clearance.length) alerts.push({ level: 'warning', title: `${clearance.length} surgery clearance${clearance.length > 1 ? 's' : ''} pending (next 2 days)`, detail: clearance.slice(0, 3).map((s) => `${s.patientName} · ${s.procedure} ${s.eye} ${s.date === day ? 'today' : s.date}`).join(', '), screen: 'surgery' });
    if (stockLow.length) alerts.push({ level: 'warning', title: `${stockLow.length} stock items low`, detail: stockLow.slice(0, 3).map((x) => (x.kind === 'IOL' ? `IOL ${x.power} D ${x.brand}` : x.name) + ` (${x.qty})`).join(', '), screen: 'stock' });
    const reportsReady = investigations.filter((i) => i.status === 'done');
    if (reportsReady.length) alerts.push({ level: 'info', title: `${reportsReady.length} tests ready to report`, detail: reportsReady.slice(0, 3).map((i) => `${i.mrn} ${i.test}`).join(', '), screen: 'investigations' });
    const dilated = open.filter((v) => v.stage === 'dilation' && minutesSince(v.dilatedAt) >= 30);
    if (dilated.length) alerts.push({ level: 'info', title: `${dilated.length} fully dilated, ready for doctor`, detail: dilated.map((v) => `Token ${v.token}`).join(', '), screen: 'queue' });
    const ready = optical.filter((o) => o.status === 'ready');
    for (const o of ready.slice(0, 3)) alerts.push({ level: 'good', title: 'Optical order ready', detail: `${o.orderNo} · ${o.patientName}`, screen: 'optical' });

    // Department throughput today.
    const reachedDoctor = visits.filter((v) => v.stageLog?.some((m) => ['doctor', 'counselling', 'optical', 'billing', 'done'].includes(m.stage)));
    const withDrops = visits.filter((v) => v.drops?.length);
    const departmentStatus = [
      { name: 'Consultation', pct: pct(reachedDoctor.filter((v) => v.examAt).length, reachedDoctor.length) },
      { name: 'Diagnostics', pct: pct(invToday.filter((i) => i.status === 'reported').length, invToday.length) },
      { name: 'Surgery OT', pct: pct(surgeriesToday.filter((s) => s.status === 'done').length, surgeriesToday.length) },
      { name: 'Optical Shop', pct: pct(optical.filter((o) => o.status === 'ready').length, optical.length) },
      { name: 'Pharmacy', pct: pct(withDrops.filter((v) => v.pharmacyBillId).length, withDrops.length) },
    ];

    // OT readiness: share of pre-op checks done for today's open surgeries.
    const openOt = surgeriesToday.filter((s) => !['done', 'cancelled'].includes(s.status));
    const checks = openOt.reduce((n, s) => n + PRE_OP_CHECKS.filter((c) => s.checklist?.[c.key]).length, 0);
    const otReadiness = openOt.length ? Math.round((checks / (openOt.length * PRE_OP_CHECKS.length)) * 100) : null;
    const needIol = await Promise.all(
      upcoming.filter((s) => s.iol?.power).map(async (s) => ({ s, have: await this.stock.countDocuments({ kind: 'IOL', power: Number(s.iol!.power), qty: { $gt: 0 } }) })),
    );
    const iolShort = needIol.filter((x) => !x.have);
    const recalls = await this.eye.recalls(day);

    const highDept: Record<string, number> = {};
    for (const v of waitingDoctor.filter((x) => ['urgent', 'high'].includes(x.priority))) highDept[v.department] = (highDept[v.department] ?? 0) + 1;
    const topHigh = Object.entries(highDept).sort((a, b) => b[1] - a[1])[0];
    const highCount = waitingDoctor.filter((x) => ['urgent', 'high'].includes(x.priority)).length;
    const assistant = {
      headline: waitingDoctor.length
        ? `${waitingDoctor.length} patient${waitingDoctor.length > 1 ? 's are' : ' is'} waiting for consultation.${highCount ? ` ${highCount} ${highCount > 1 ? 'are' : 'is'} high priority${topHigh ? ` (${topHigh[0]})` : ''}.` : ''}`
        : open.length
          ? `${open.length} patient${open.length > 1 ? 's' : ''} in the clinic; no one is waiting for a doctor right now.`
          : 'The clinic is clear right now.',
      checks: [
        { ok: otReadiness === null || otReadiness >= 80, text: otReadiness === null ? 'No surgery left in OT today' : `Surgery OT readiness: ${otReadiness}%` },
        { ok: !iolShort.length, text: iolShort.length ? `IOL not in stock for ${iolShort.map((x) => `${x.s.patientName} (${x.s.iol!.power} D)`).join(', ')}` : 'Stock: IOL lenses OK for upcoming surgeries' },
        { ok: true, text: `Follow-up reminders due in 14 days: ${recalls.length}` },
      ],
    };

    // Hour by hour: check-ins and surgeries (both counts, one axis).
    const hours = Array.from({ length: 13 }, (_, i) => 8 + i);
    const hourly = hours.map((h) => ({
      hour: h,
      visits: visits.filter((v) => v.stageLog?.[0] && new Date(v.stageLog[0].at).getHours() === h).length,
      surgeries: surgeriesToday.filter((s) => s.time && Number(s.time.slice(0, 2)) === h).length,
    }));

    // The last 7 days, for the analytics "Week" view.
    const weekFrom = addDays(day, -6);
    const [wVisits, wSurg] = await Promise.all([
      this.visits.find({ date: { $gte: weekFrom, $lte: day } }).select('date'),
      this.surgeries.find({ date: { $gte: weekFrom, $lte: day }, status: { $ne: 'cancelled' } }).select('date'),
    ]);
    const weekly = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(weekFrom, i);
      return { date: d, visits: wVisits.filter((v) => v.date === d).length, surgeries: wSurg.filter((s) => s.date === d).length };
    });

    // Eye care highlights: satisfaction (feedback), waiting time against yesterday, surgery outcome (90 days).
    const fb = await this.more.feedbackSummary(30);
    const waitOf = (vs: { examAt?: Date | null; stageLog?: { at: Date }[] }[]) => {
      const w = vs.filter((v) => v.examAt && v.stageLog?.[0]).map((v) => (new Date(v.examAt!).getTime() - new Date(v.stageLog![0].at).getTime()) / 60000);
      return w.length ? Math.round(w.reduce((a, b) => a + b, 0) / w.length) : null;
    };
    const [yExam, outcome] = await Promise.all([
      this.visits.find({ date: yesterday }).select('examAt stageLog'),
      this.surgeries.find({ status: 'done', date: { $gte: addDays(day, -89) } }).select('complications'),
    ]);
    const clean = outcome.filter((s) => !s.complications || /^none$/i.test(s.complications.trim())).length;
    const highlights = {
      satisfactionPct: fb.satisfactionPct,
      averageRating: fb.average,
      feedbackCount: fb.count,
      avgWaitMinutes: waitOf(visits),
      avgWaitYesterday: waitOf(yExam),
      surgerySuccessPct: outcome.length ? Math.round((clean / outcome.length) * 1000) / 10 : null,
      surgeries90: outcome.length,
    };

    return {
      weekly,
      highlights,
      date: day,
      hospital: { productName: settings.productName, hospitalName: settings.hospitalName, tagline: settings.tagline },
      kpis,
      flow,
      priorityQueue,
      assistant,
      alerts: alerts.slice(0, 12),
      departmentStatus,
      equipment: settings.equipment,
      surgerySchedule: surgeriesToday.map((s) => ({ id: String(s._id), time: s.time, patientName: s.patientName, procedure: s.procedure, eye: s.eye, status: s.status, theatre: s.theatre })),
      otReadiness,
      hourly,
    };
  }

  /** The AI's brief of today, from counts only (no patient identities). */
  async brief() {
    const c = await this.command();
    const recent = await this.reports('7');
    const res = await this.ai.runStructured(
      eyeBriefTask({
        kpis: c.kpis,
        flow: c.flow.map((f) => ({ stage: f.label, count: f.count })),
        priorityCounts: c.priorityQueue.reduce<Record<string, number>>((m, r) => ({ ...m, [r.priority]: (m[r.priority] ?? 0) + 1 }), {}),
        longestWaitMinutes: c.priorityQueue.length ? Math.max(...c.priorityQueue.map((r) => r.waitMinutes)) : 0,
        departmentStatus: c.departmentStatus,
        otReadiness: c.otReadiness,
        surgeries: c.surgerySchedule.map((s) => ({ time: s.time, procedure: s.procedure, status: s.status })),
        alerts: c.alerts.map((a) => ({ level: a.level, title: a.title })),
        last7Days: recent.daily.map((d) => ({ date: d.date, newPatients: d.newPatients, reviews: d.reviews, revenue: d.revenue, surgeries: d.surgeries })),
      }),
    );
    if (res.ok === false) throw new BadRequestException(res.failure === 'provider_error' ? providerErrorReason(res.detail, 'The AI service could not be reached.') : 'The AI could not write the brief. Try again.');
    return { ...res.value, sample: res.sample, model: res.model, at: new Date().toISOString() };
  }

  // ---------- appointments ----------

  async listAppointments(q: { from?: string; to?: string; status?: string; q?: string; department?: string }) {
    const filter: Record<string, unknown> = {};
    const from = isDay(q.from) ? q.from : this.today();
    const to = isDay(q.to) ? q.to : from;
    filter.date = { $gte: from, $lte: to };
    if (q.status && (APPOINTMENT_STATUSES as readonly string[]).includes(q.status)) filter.status = q.status;
    if (q.department) filter.department = str(q.department, 60);
    if (q.q) filter.$or = [{ patientName: { $regex: escapeRegex(q.q), $options: 'i' } }, { phone: { $regex: escapeRegex(q.q) } }, { mrn: { $regex: escapeRegex(q.q), $options: 'i' } }];
    return this.appointments.find(filter).sort({ date: 1, time: 1 }).limit(500);
  }

  async appointmentStats(month?: string) {
    const day = this.today();
    const m = /^\d{4}-\d{2}$/.test(month ?? '') ? month! : day.slice(0, 7);
    const weekEnd = addDays(day, 6);
    const [monthRows, todayRows, tomorrow, week, walkIns, prevRows, prevWalkIns] = await Promise.all([
      this.appointments.find({ date: { $gte: `${m}-01`, $lte: `${m}-31` } }).select('date status'),
      this.appointments.find({ date: day }).select('status department time patientName doctor'),
      this.appointments.countDocuments({ date: addDays(day, 1), status: { $ne: 'cancelled' } }),
      this.appointments.countDocuments({ date: { $gte: day, $lte: weekEnd }, status: { $ne: 'cancelled' } }),
      this.visits.countDocuments({ date: day, appointmentId: null }),
      this.appointments.find({ date: addDays(day, -1) }).select('status'),
      this.visits.countDocuments({ date: addDays(day, -1), appointmentId: null }),
    ]);
    const prev = { today: prevRows.length, walkIns: prevWalkIns, completed: prevRows.filter((a) => a.status === 'completed').length };
    const perDay: Record<string, number> = {};
    for (const a of monthRows) if (a.status !== 'cancelled') perDay[a.date] = (perDay[a.date] ?? 0) + 1;
    const byStatus = Object.fromEntries(APPOINTMENT_STATUSES.map((s) => [s, todayRows.filter((a) => a.status === s).length]));
    const byDept: Record<string, number> = {};
    for (const a of todayRows) if (a.status !== 'cancelled') byDept[a.department] = (byDept[a.department] ?? 0) + 1;
    const now = new Date();
    const nowHm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const inThree = new Date(now.getTime() + 3 * 3600_000);
    const endHm = inThree.getDate() !== now.getDate() ? '23:59' : `${String(inThree.getHours()).padStart(2, '0')}:${String(inThree.getMinutes()).padStart(2, '0')}`;
    return {
      month: m,
      perDay,
      today: todayRows.length,
      tomorrow,
      week,
      walkIns,
      prev,
      byStatus,
      byDepartment: Object.entries(byDept).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      upcoming: todayRows.filter((a) => ['confirmed', 'pending'].includes(a.status) && a.time >= nowHm && a.time <= endHm).sort((a, b) => a.time.localeCompare(b.time)).slice(0, 6),
    };
  }

  async createAppointment(body: any) {
    if (!isDay(body?.date) || !isTime(body?.time)) throw new BadRequestException('Pick a date and time');
    if (body.date < this.today()) throw new BadRequestException('That date has passed');
    const department = str(body?.department, 60);
    if (!department) throw new BadRequestException('Choose a department');
    let patient: EyePatientDocument | null = null;
    if (body?.patientId && Types.ObjectId.isValid(body.patientId)) patient = await this.patients.findById(body.patientId);
    const patientName = patient?.name ?? str(body?.patientName, 80);
    if (!patientName) throw new BadRequestException('Patient name is required');
    const phone = patient?.phone ?? str(body?.phone, 15).replace(/[^\d+]/g, '');
    const doctor = str(body?.doctor, 60);
    if (doctor) {
      const clash = await this.appointments.countDocuments({ date: body.date, time: body.time, doctor, status: { $in: ['confirmed', 'pending'] } });
      if (clash >= 2) throw new BadRequestException(`${doctor} already has 2 patients at ${body.time}`);
    }
    return this.appointments.create({
      date: body.date,
      time: body.time,
      patientId: patient?._id ?? null,
      patientName,
      mrn: patient?.mrn ?? '',
      phone,
      age: patient?.age ?? num(body?.age, 0, 120),
      sex: patient?.sex ?? str(body?.sex, 10),
      department,
      doctor,
      room: str(body?.room, 30),
      reason: str(body?.reason, 200),
      source: str(body?.source, 30) || 'Phone',
      status: body?.status === 'confirmed' ? 'confirmed' : 'pending',
      branch: str(body?.branch, 40),
      notes: str(body?.notes, 300),
    });
  }

  async updateAppointment(id: string, body: any) {
    const a = await this.appointments.findById(oid(id));
    if (!a) throw new NotFoundException('Appointment not found');
    if (a.status === 'completed') throw new BadRequestException('This appointment is already checked in');
    if (body?.status !== undefined) {
      if (!['confirmed', 'pending', 'cancelled', 'no-show'].includes(body.status)) throw new BadRequestException('Unknown status');
      a.status = body.status;
    }
    if (body?.date !== undefined || body?.time !== undefined) {
      const date = body?.date ?? a.date;
      const time = body?.time ?? a.time;
      if (!isDay(date) || !isTime(time)) throw new BadRequestException('Pick a valid date and time');
      if (date < this.today()) throw new BadRequestException('That date has passed');
      a.date = date;
      a.time = time;
      if (a.status === 'cancelled' || a.status === 'no-show') a.status = 'pending';
    }
    for (const k of ['doctor', 'department', 'room', 'reason', 'notes'] as const) if (body?.[k] !== undefined) (a as any)[k] = str(body[k], 200);
    return a.save();
  }

  /** The patient has arrived: register them if new, then issue the OPD token. */
  async checkInAppointment(id: string, body: any, by: string) {
    const a = await this.appointments.findById(oid(id));
    if (!a) throw new NotFoundException('Appointment not found');
    if (a.status === 'completed') throw new BadRequestException('Already checked in');
    if (a.status === 'cancelled') throw new BadRequestException('This appointment was cancelled');
    if (a.date !== this.today()) throw new BadRequestException('Only today\'s appointments can be checked in');
    let patientId = a.patientId ? String(a.patientId) : '';
    if (!patientId) {
      const p = await this.eye.createPatient({ name: a.patientName, phone: a.phone, age: a.age, sex: a.sex, referralSource: a.source });
      patientId = String(p._id);
      a.patientId = p._id as Types.ObjectId;
      a.mrn = p.mrn;
    }
    const visit = await this.eye.checkIn(
      { patientId, visitType: body?.visitType ?? (a.mrn ? 'review' : 'new'), complaint: body?.complaint ?? a.reason, department: a.department, doctor: a.doctor, room: a.room, appointmentId: String(a._id), priority: body?.priority },
      by,
    );
    a.status = 'completed';
    a.visitId = visit._id as Types.ObjectId;
    await a.save();
    return { appointment: a, visit };
  }

  // ---------- pharmacy ----------

  /** Today's prescriptions not yet dispensed, each drop matched to shelf items. */
  async pharmacyQueue(): Promise<Record<string, unknown>[]> {
    const visits = await this.visits.find({ date: this.today(), 'drops.0': { $exists: true }, pharmacyBillId: null }).select('token patientId patientName mrn age sex drops doctor examBy stage');
    const shelf = await this.stock.find({ kind: { $in: PHARMACY_KINDS } }).select('name brand qty price batch expiry gstRate kind');
    const match = (drop: string) => {
      const words = drop.toLowerCase().replace(/[^a-z0-9 +.%]/g, ' ').split(/\s+/).filter((w) => w.length > 2);
      return shelf
        .map((s) => ({ s, score: words.filter((w) => s.name.toLowerCase().includes(w)).length }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.s.qty - a.s.qty)
        .slice(0, 3)
        .map((x) => x.s);
    };
    return visits.map((v) => ({ ...v.toJSON(), lines: v.drops.map((d) => ({ drop: d, candidates: match(d.name) })) }));
  }

  async pharmacyStats() {
    const day = this.today();
    const in60 = addDays(day, 60);
    const monthStart = addDays(day, -29);
    const [todayBills, monthBills, low, expiring, items] = await Promise.all([
      this.bills.find({ date: day, category: 'Pharmacy' }).select('total paid items'),
      this.bills.find({ date: { $gte: monthStart }, category: 'Pharmacy' }).select('items total'),
      this.stock.find({ kind: { $in: PHARMACY_KINDS }, $expr: { $lte: ['$qty', '$reorderLevel'] } }),
      this.stock.find({ kind: { $in: PHARMACY_KINDS }, expiry: { $ne: '', $lte: in60 }, qty: { $gt: 0 } }).sort({ expiry: 1 }),
      this.stock.find({ kind: { $in: PHARMACY_KINDS } }).select('qty price'),
    ]);
    const top: Record<string, { qty: number; amount: number }> = {};
    for (const b of monthBills) for (const i of b.items) {
      top[i.label] ??= { qty: 0, amount: 0 };
      top[i.label].qty += i.qty ?? 1;
      top[i.label].amount += i.amount;
    }
    return {
      todaySales: round2(todayBills.reduce((s, b) => s + b.total, 0)),
      todayBills: todayBills.length,
      monthSales: round2(monthBills.reduce((s, b) => s + b.total, 0)),
      stockValue: round2(items.reduce((s, i) => s + i.qty * i.price, 0)),
      lowStock: low,
      expiring,
      topItems: Object.entries(top).map(([label, v]) => ({ label, ...v })).sort((a, b) => b.qty - a.qty).slice(0, 6),
    };
  }

  /** Goods received from a supplier: quantity in, batch and expiry updated. */
  async receiveStock(id: string, body: any) {
    const qty = Math.round(num(body?.qty, 1, 100_000));
    if (!qty) throw new BadRequestException('Enter the quantity received');
    const item = await this.stock.findById(oid(id));
    if (!item) throw new NotFoundException('Item not found');
    item.qty += qty;
    if (str(body?.batch, 40)) item.batch = str(body.batch, 40);
    if (isDay(body?.expiry)) item.expiry = body.expiry;
    if (body?.price !== undefined && num(body.price) > 0) item.price = num(body.price);
    return item.save();
  }

  // ---------- optical shop ----------

  async opticalDashboard() {
    const day = this.today();
    const monthStart = addDays(day, -29);
    const weekStart = addDays(day, -6);
    const [orders, monthOrders, bills, monthBills, inventory, queue, appts] = await Promise.all([
      this.optical.find().select('patientId createdAt total frame framePrice lensPrice frameStockId status'),
      this.optical.find({ createdAt: { $gte: new Date(`${monthStart}T00:00:00`) } }).select('total frame framePrice lensPrice frameStockId createdAt'),
      this.bills.find({ category: 'Optical' }).select('patientId'),
      this.bills.find({ category: 'Optical', date: { $gte: addDays(day, -35) } }).select('items total date'),
      this.stock.find({ kind: { $in: OPTICAL_KINDS } }),
      this.visits.find({ date: day, stage: 'optical' }).select('token patientName mrn patientId glassesRx'),
      this.appointments.find({ date: day, department: { $in: ['Optical', 'Contact Lens Clinic'] }, status: { $ne: 'cancelled' } }).sort({ time: 1 }),
    ]);
    const kindOf = new Map(inventory.map((i) => [String(i._id), i.kind]));
    const customers = new Set([...orders.map((o) => String(o.patientId)), ...bills.map((b) => String(b.patientId))]).size;
    const monthBillRows = monthBills.filter((b) => b.date >= monthStart);
    const monthSales = monthOrders.reduce((s, o) => s + o.total, 0) + monthBillRows.reduce((s, b) => s + b.total, 0);
    const framesSold = monthOrders.filter((o) => o.frame).length + monthBillRows.reduce((s, b) => s + b.items.filter((i) => kindOf.get(String(i.stockId)) === 'Frame').reduce((n, i) => n + (i.qty ?? 1), 0), 0);

    // Daily sales this week.
    const trend = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(weekStart, i);
      const o = orders.filter((x) => isoDate(new Date((x as any).createdAt)) === d).reduce((s, x) => s + x.total, 0);
      const b = monthBills.filter((x) => x.date === d).reduce((s, x) => s + x.total, 0);
      return { date: d, amount: round2(o + b) };
    });
    // By category this month.
    const cat: Record<string, number> = { Frames: 0, 'Spectacle lenses': 0, Sunglasses: 0, 'Contact lenses': 0, Accessories: 0 };
    for (const o of monthOrders) {
      cat.Frames += o.framePrice;
      cat['Spectacle lenses'] += o.lensPrice;
    }
    const top: Record<string, number> = {};
    for (const b of monthBillRows)
      for (const i of b.items) {
        const k = kindOf.get(String(i.stockId));
        const bucket = k === 'Frame' ? 'Frames' : k === 'Sunglass' ? 'Sunglasses' : k === 'Contact lens' ? 'Contact lenses' : k === 'Spectacle lens' ? 'Spectacle lenses' : 'Accessories';
        cat[bucket] += i.amount;
        top[i.label] = (top[i.label] ?? 0) + (i.qty ?? 1);
      }
    for (const o of monthOrders) if (o.frame) top[o.frame] = (top[o.frame] ?? 0) + 1;
    // Revenue by week of this month.
    // Four rolling weeks, oldest first (the last one ends today).
    const weeks = [3, 2, 1, 0].map((w) => ({ week: w === 0 ? 'This week' : `${w} wk ago`, from: addDays(day, -(w * 7 + 6)), to: addDays(day, -w * 7), amount: 0 }));
    const bucket = (d: string) => weeks.find((w) => d >= w.from && d <= w.to);
    for (const o of monthOrders) {
      const w = bucket(isoDate(new Date((o as any).createdAt)));
      if (w) w.amount += o.total;
    }
    for (const b of monthBillRows) {
      const w = bucket(b.date);
      if (w) w.amount += b.total;
    }
    const invBy = (k: string) => inventory.filter((i) => i.kind === k).reduce((s, i) => s + i.qty, 0);

    // The 30 days before, for the tiles' comparison, and 30 days of daily sales for the "Month" view.
    const prevFrom = addDays(day, -59);
    const prevTo = addDays(day, -30);
    const [prevOrders, prevBills] = await Promise.all([
      this.optical.find({ createdAt: { $gte: new Date(`${prevFrom}T00:00:00`), $lt: new Date(`${monthStart}T00:00:00`) } }).select('total frame'),
      this.bills.find({ category: 'Optical', date: { $gte: prevFrom, $lte: prevTo } }).select('total'),
    ]);
    const firstBuy = new Map<string, string>();
    for (const o of orders) {
      const d = isoDate(new Date((o as any).createdAt));
      const k = String(o.patientId);
      if (!firstBuy.has(k) || d < firstBuy.get(k)!) firstBuy.set(k, d);
    }
    const prev = {
      customers: [...firstBuy.values()].filter((d) => d < monthStart).length || null,
      monthSales: round2(prevOrders.reduce((s, o) => s + o.total, 0) + prevBills.reduce((s, b) => s + b.total, 0)),
      framesSold: prevOrders.filter((o) => o.frame).length,
    };
    const trend30 = Array.from({ length: 30 }, (_, i) => {
      const d = addDays(monthStart, i);
      const o = monthOrders.filter((x) => isoDate(new Date((x as any).createdAt)) === d).reduce((s, x) => s + x.total, 0);
      const b = monthBillRows.filter((x) => x.date === d).reduce((s, x) => s + x.total, 0);
      return { date: d, amount: round2(o + b) };
    });
    const offers = await this.more.activeOffers();
    const newArrivals = inventory.filter((i) => (i as any).createdAt && new Date((i as any).createdAt).getTime() > Date.now() - 14 * 86_400_000);
    return {
      prev,
      trend30,
      offers,
      newArrivals: newArrivals.map((i) => ({ id: String(i._id), name: i.name, brand: i.brand, kind: i.kind, price: i.price })),
      kpis: { customers, monthSales: round2(monthSales), appointmentsToday: appts.length, framesSold },
      trend,
      byCategory: Object.entries(cat).map(([name, amount]) => ({ name, amount: round2(amount) })).filter((c) => c.amount > 0),
      revenueByWeek: weeks.map((w) => ({ week: w.week, from: w.from, to: w.to, amount: round2(w.amount) })),
      topProducts: Object.entries(top).map(([label, qty]) => ({ label, qty })).sort((a, b) => b.qty - a.qty).slice(0, 5),
      inventory: OPTICAL_KINDS.map((k) => ({ kind: k, qty: invBy(k), items: inventory.filter((i) => i.kind === k).length })).filter((x) => x.items),
      lowStock: inventory.filter((i) => i.qty <= i.reorderLevel),
      queue,
      appointments: appts,
      readyOrders: orders.filter((o) => o.status === 'ready').length,
      inLab: orders.filter((o) => o.status === 'in-lab' || o.status === 'ordered').length,
    };
  }

  // ---------- billing summary ----------

  async billingSummary(day?: string) {
    const d = isDay(day) ? day : this.today();
    const [bills, dues] = await Promise.all([
      this.bills.find({ date: d }),
      this.bills.find({ status: { $in: ['unpaid', 'partial'] } }).sort({ createdAt: -1 }).limit(50),
    ]);
    const byMode: Record<string, number> = {};
    const byCategory: Record<string, number> = {};
    for (const b of bills) {
      byCategory[b.category || 'OPD'] = (byCategory[b.category || 'OPD'] ?? 0) + b.total;
      for (const p of b.payments ?? []) if (isoDate(new Date(p.at)) === d) byMode[p.mode] = (byMode[p.mode] ?? 0) + p.amount;
      if (!b.payments?.length && b.paid) byMode[b.paymentMode || 'Cash'] = (byMode[b.paymentMode || 'Cash'] ?? 0) + b.paid;
    }
    return {
      date: d,
      billed: round2(bills.reduce((s, b) => s + b.total, 0)),
      collected: round2(Object.values(byMode).reduce((s, n) => s + n, 0)),
      discount: round2(bills.reduce((s, b) => s + b.discount, 0)),
      gst: round2(bills.reduce((s, b) => s + (b.gstAmount ?? 0), 0)),
      refunded: round2(bills.reduce((s, b) => s + (b.refunded ?? 0), 0)),
      count: bills.length,
      byMode: Object.entries(byMode).map(([mode, amount]) => ({ mode, amount: round2(amount) })).sort((a, b) => b.amount - a.amount),
      byCategory: Object.entries(byCategory).map(([name, amount]) => ({ name, amount: round2(amount) })),
      dues: dues.map((b) => ({ id: String(b._id), billNo: b.billNo, patientName: b.patientName, mrn: b.mrn, date: b.date, due: round2(b.total - b.paid), category: b.category })),
    };
  }

  /** Items a visit's bill should carry, from what was done at it. */
  async billSuggest(visitId: string) {
    const v = await this.visits.findById(oid(visitId));
    if (!v) throw new NotFoundException('Visit not found');
    const cat = this.eye.catalog();
    const price = (label: string) => cat.priceList.find((p) => p.label === label);
    const out: { label: string; category: string; amount: number; why: string }[] = [];
    const push = (label: string, why: string) => {
      const p = price(label);
      if (p && p.amount > 0) out.push({ label: p.label, category: p.category, amount: p.amount, why });
    };
    push(v.visitType === 'new' || v.visitType === 'emergency' ? 'Consultation (new)' : 'Consultation (review)', `${v.visitType} visit`);
    if (v.workup?.subjective) push('Refraction / glasses test', 'Refraction recorded');
    if (v.workup?.iop?.method === 'Applanation') push('IOP (applanation tonometry)', 'Applanation IOP');
    if (v.dilatedAt) push('Dilated fundus examination', 'Pupil dilated');
    const TEST_PRICE: Record<string, string> = {
      'Fundus photograph': 'Fundus photography',
      'OCT macula': 'OCT macula',
      'OCT RNFL (glaucoma)': 'OCT RNFL (glaucoma)',
      'Visual field (perimetry)': 'Visual field (perimetry)',
      'A-scan biometry': 'A-scan biometry',
      'B-scan ultrasound': 'B-scan ultrasound',
      'Corneal topography': 'Corneal topography',
      'FFA (fluorescein angiography)': 'FFA (fluorescein angiography)',
      'Slit-lamp / anterior segment photo': 'Slit-lamp photography',
    };
    const tests = await this.investigations.find({ patientId: v.patientId, date: v.date });
    for (const t of tests) push(TEST_PRICE[t.test] ?? t.test, `${t.test} (${t.eye}) ordered`);
    const already = await this.bills.find({ visitId: v._id, category: 'OPD' }).select('items');
    const billed = new Set(already.flatMap((b) => b.items.map((i) => i.label)));
    const patient = await this.patients.findById(v.patientId).select('insuranceScheme insuranceId');
    return { items: out.filter((i) => !billed.has(i.label)), alreadyBilled: [...billed], insuranceScheme: patient?.insuranceScheme ?? '', insuranceId: patient?.insuranceId ?? '' };
  }

  // ---------- reports ----------

  async reports(daysIn?: string) {
    const days = Math.round(num(daysIn ?? 30, 7, 365)) || 30;
    const to = this.today();
    const from = addDays(to, -(days - 1));
    const [visits, bills, surgeries, staff] = await Promise.all([
      this.visits.find({ date: { $gte: from, $lte: to } }).select('date visitType department doctor examBy diagnoses stage stageLog'),
      this.bills.find({ date: { $gte: from, $lte: to } }).select('date total category paid'),
      this.surgeries.find({ date: { $gte: from, $lte: to }, status: 'done' }).select('procedure date surgeon'),
      this.staff.find({ role: 'Doctor' }).select('name'),
    ]);
    const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
    const daily = dates.map((d) => {
      const vs = visits.filter((v) => v.date === d);
      const bs = bills.filter((b) => b.date === d);
      return { date: d, newPatients: vs.filter((v) => v.visitType === 'new').length, reviews: vs.filter((v) => v.visitType !== 'new').length, revenue: round2(bs.reduce((s, b) => s + b.total, 0)), surgeries: surgeries.filter((s) => s.date === d).length };
    });
    const count = <T>(rows: T[], key: (r: T) => string) => {
      const m: Record<string, number> = {};
      for (const r of rows) {
        const k = key(r);
        if (k) m[k] = (m[k] ?? 0) + 1;
      }
      return Object.entries(m).map(([name, n]) => ({ name, count: n })).sort((a, b) => b.count - a.count);
    };
    const revenueByCategory: Record<string, number> = {};
    for (const b of bills) revenueByCategory[b.category || 'OPD'] = (revenueByCategory[b.category || 'OPD'] ?? 0) + b.total;
    const doneVisits = visits.filter((v) => v.stage === 'done' && v.stageLog?.length > 1);
    const tat = doneVisits.map((v) => (new Date(v.stageLog[v.stageLog.length - 1].at).getTime() - new Date(v.stageLog[0].at).getTime()) / 60000);
    return {
      from,
      to,
      days,
      totals: {
        visits: visits.length,
        newPatients: visits.filter((v) => v.visitType === 'new').length,
        revenue: round2(bills.reduce((s, b) => s + b.total, 0)),
        collected: round2(bills.reduce((s, b) => s + b.paid, 0)),
        surgeries: surgeries.length,
        avgTurnaroundMinutes: tat.length ? Math.round(tat.reduce((a, b) => a + b, 0) / tat.length) : null,
      },
      daily,
      byDepartment: count(visits, (v) => v.department || 'General'),
      byDoctor: count(visits, (v) => v.examBy || v.doctor || ''),
      topDiagnoses: count(visits.flatMap((v) => v.diagnoses ?? []), (d) => d.name).slice(0, 10),
      surgeriesByProcedure: count(surgeries, (s) => s.procedure),
      revenueByCategory: Object.entries(revenueByCategory).map(([name, amount]) => ({ name, amount: round2(amount) })),
      doctors: staff.map((s) => s.name),
    };
  }
}
