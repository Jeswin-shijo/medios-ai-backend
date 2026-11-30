import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Medication, MedicationDocument } from '../medications/schemas/medication.schema';
import { LabRequest, LabRequestDocument } from '../lab/schemas/lab-request.schema';
import { LabSample, LabSampleDocument } from '../lab/schemas/lab-sample.schema';
import { LabLine, LabLineDocument } from '../lab/schemas/lab-line.schema';
import { testByKey, TUBE_LABEL } from '../lab/lab-catalogue';
import { TaskAlertItem, TaskAlertDocument } from '../tasks-alerts/schemas/task-alert.schema';
import { VitalsService } from '../vitals/vitals.service';
import { displayDateTime } from '../../common/utils/clinic-time';
import {
  ActorStamp,
  IoEntry,
  IoEntryDocument,
  MedAdministration,
  MedAdministrationDocument,
  NursingNote,
  NursingNoteDocument,
  NursingTask,
  NursingTaskDocument,
  PatientRequest,
  PatientRequestDocument,
} from './schemas/nursing.schemas';
import {
  balanceTrend,
  doseSlots,
  DoseState,
  doseState,
  FREQUENCY_TEXT,
  INTAKE_GOAL_ML,
  parseDisplayDate,
  Priority,
  PRIORITY_RANK,
  taskTiming,
  TaskTiming,
  URINE_GOAL_ML,
} from './nursing-rules';
import { NursingContextService, WardPatient } from './nursing-context.service';
import {
  AdministerDto,
  CreateTaskDto,
  IoEntryDto,
  NoteDto,
  PatientRequestDto,
  RequestActionDto,
  TaskActionDto,
  VitalsEntryDto,
} from './dto/nursing.dto';

export const actorOf = (user: any): ActorStamp => ({ id: String(user?._id ?? user?.id ?? ''), name: user?.name ?? 'Staff' });

export const startOfDay = (d: Date) => {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  return s;
};
const endOfDay = (d: Date) => new Date(startOfDay(d).getTime() + 24 * 3600_000);

/** Allergy words and the medicines they rule out (by name). A match blocks "Given" on the MAR. */
const ALLERGY_CLASSES: Record<string, string[]> = {
  penicillin: ['penicillin', 'amoxicillin', 'ampicillin', 'cloxacillin', 'piperacillin', 'augmentin', 'clavulan', 'benzathine'],
  sulfa: ['sulfa', 'sulpha', 'co-trimoxazole', 'cotrimoxazole', 'sulfamethoxazole', 'septran', 'bactrim', 'sulfasalazine'],
  nsaid: ['ibuprofen', 'diclofenac', 'naproxen', 'aspirin', 'ketorolac', 'aceclofenac', 'mefenamic'],
  aspirin: ['aspirin', 'ecosprin'],
  cephalosporin: ['cef', 'ceph'],
  paracetamol: ['paracetamol', 'acetaminophen', 'dolo', 'crocin'],
};

/** The patient's allergy that rules this medicine out, or null. */
export function allergyClash(allergies: string[], medicine: string, brand = ''): string | null {
  const name = `${medicine} ${brand}`.toLowerCase();
  for (const raw of allergies) {
    const a = raw.toLowerCase().trim();
    if (!a) continue;
    if (name.includes(a.split(/\s+/)[0])) return raw;
    for (const [key, words] of Object.entries(ALLERGY_CLASSES)) {
      if (a.includes(key) && words.some((w) => name.includes(w))) return raw;
    }
  }
  return null;
}

const REQUEST_LABEL: Record<string, string> = {
  bathroom: 'Bathroom assistance',
  water: 'Water please',
  food: 'Food request',
  pain: 'Pain / discomfort',
  'bed-adjustment': 'Bed adjustment',
  'call-bell': 'Call bell (general)',
  medication: 'Medication query',
  other: 'Other',
};
const REQUEST_DEFAULT_PRIORITY: Record<string, Priority> = {
  bathroom: 'urgent',
  pain: 'high',
  water: 'high',
  medication: 'high',
  food: 'normal',
  'bed-adjustment': 'normal',
  'call-bell': 'low',
  other: 'normal',
};

export interface DoseRow {
  /** medicationId|slot ISO (an SOS dose: medicationId|sos). */
  key: string;
  medicationId: string;
  uhid: string;
  patientName: string;
  bedShort: string;
  wardCode: string;
  medicine: string;
  brand: string;
  dose: string;
  route: string;
  frequency: string;
  frequencyText: string;
  instructions: string;
  indication: string;
  /** The planned time; absent for an SOS line. */
  slot?: string;
  sos: boolean;
  state: DoseState | 'prn';
  /** The patient's allergy that rules this medicine out. */
  allergyClash: string | null;
  recorded?: { outcome: string; by: string; at: string; reason: string; note: string };
  /** SOS: the doses given today. */
  givenToday?: { at: string; by: string }[];
  /** The next planned dose of this medicine after this one, today. */
  nextSlot?: string;
}

export interface WardTask {
  id: string;
  /** stored: a nursing task; vitals, dose and sample come from the ward's other records. */
  source: 'task' | 'vitals' | 'dose' | 'sample';
  uhid: string;
  patientName: string;
  bedShort: string;
  wardCode: string;
  age: number | null;
  gender: string;
  kind: string;
  title: string;
  detail: string;
  priority: Priority;
  dueAt: string;
  timing: TaskTiming;
  status: 'pending' | 'in-progress' | 'completed' | 'cancelled';
  notes: string;
  /** What the button does: record vitals, give the dose, collect the sample, or complete the task. */
  action: 'record-vitals' | 'administer' | 'collect-sample' | 'complete';
  doseKey?: string;
  sampleNumber?: string;
  startedAt?: string;
  completedAt?: string;
  completedBy?: string;
  createdBy?: string;
  snoozeCount?: number;
}

@Injectable()
export class NursingRecordsService {
  constructor(
    private readonly ctx: NursingContextService,
    private readonly vitalsService: VitalsService,
    @InjectModel(NursingTask.name) private readonly tasks: Model<NursingTaskDocument>,
    @InjectModel(MedAdministration.name) private readonly doses: Model<MedAdministrationDocument>,
    @InjectModel(IoEntry.name) private readonly io: Model<IoEntryDocument>,
    @InjectModel(NursingNote.name) private readonly notes: Model<NursingNoteDocument>,
    @InjectModel(PatientRequest.name) private readonly requests: Model<PatientRequestDocument>,
    @InjectModel(Medication.name) private readonly meds: Model<MedicationDocument>,
    @InjectModel(LabRequest.name) private readonly labRequests: Model<LabRequestDocument>,
    @InjectModel(LabSample.name) private readonly labSamples: Model<LabSampleDocument>,
    @InjectModel(LabLine.name) private readonly labLines: Model<LabLineDocument>,
    @InjectModel(TaskAlertItem.name) private readonly alerts: Model<TaskAlertDocument>,
  ) {}

  private async requirePatient(uhid: string): Promise<WardPatient> {
    const p = await this.ctx.wardPatient(uhid);
    if (!p) throw new NotFoundException('This patient is not in a ward bed now.');
    return p;
  }

  // ---------- vitals ----------

  /** Records a set of vitals from the ward. The vitals record works out its own status and updates the patient's snapshot. */
  async recordVitals(user: any, dto: VitalsEntryDto) {
    await this.requirePatient(dto.uhid);
    const record = await this.vitalsService.create({
      uhid: dto.uhid,
      bpSystolic: dto.bpSystolic,
      bpDiastolic: dto.bpDiastolic,
      heartRate: dto.heartRate,
      temperature: dto.temperature,
      spo2: dto.spo2,
      respiratoryRate: dto.respiratoryRate,
      notes: dto.notes ?? '',
      recordedBy: user?.name ?? 'Nurse',
      recordedAt: displayDateTime(new Date()),
    });
    return { id: String(record._id), status: record.status };
  }

  // ---------- the medication round (MAR) ----------

  /** Every dose of the day for the patients in scope: planned slots with their state, and SOS medicines. */
  async marDay(wardCode?: string, now = new Date(), patients?: WardPatient[]): Promise<DoseRow[]> {
    const list = patients ?? (await this.ctx.wardPatients(wardCode, now));
    if (!list.length) return [];
    const byUhid = new Map(list.map((p) => [p.uhid, p]));
    const dayStart = startOfDay(now);
    const dayEnd = endOfDay(now);
    const meds = await this.meds.find({ uhid: { $in: [...byUhid.keys()] }, status: 'Active' }).lean();
    const recorded = await this.doses
      .find({ uhid: { $in: [...byUhid.keys()] }, slot: { $gte: dayStart, $lt: dayEnd } })
      .lean();
    const recByKey = new Map(recorded.map((r) => [`${String(r.medication)}|${new Date(r.slot).toISOString()}`, r]));
    const rows: DoseRow[] = [];
    for (const m of meds as any[]) {
      const p = byUhid.get(m.uhid)!;
      const started = parseDisplayDate(m.startDate);
      if (started && started.getTime() > dayEnd.getTime()) continue;
      const base = {
        medicationId: String(m._id),
        uhid: m.uhid,
        patientName: p.name,
        bedShort: p.bedShort,
        wardCode: p.wardCode,
        medicine: m.medicine,
        brand: m.brand ?? '',
        dose: m.dose,
        route: m.route ?? 'Oral',
        frequency: m.frequency,
        frequencyText: FREQUENCY_TEXT[m.frequency] ?? m.frequency,
        instructions: m.instructions ?? '',
        indication: m.indication ?? '',
        allergyClash: allergyClash(p.allergies, m.medicine, m.brand),
      };
      if (m.frequency === 'SOS') {
        const given = recorded
          .filter((r) => String(r.medication) === String(m._id) && r.outcome === 'given')
          .map((r) => ({ at: new Date(r.at).toISOString(), by: r.by.name }));
        rows.push({ ...base, key: `${base.medicationId}|sos`, sos: true, state: 'prn', givenToday: given });
        continue;
      }
      // Doses before the patient came in (or before the medicine was written up) are not theirs to miss.
      const admitted = new Date(p.admittedAt);
      const written = m.createdAt ? new Date(m.createdAt) : admitted;
      const from = new Date(Math.max(admitted.getTime(), written.getTime()));
      const slots = doseSlots(m.frequency, now, from.getTime() > dayStart.getTime() ? from : undefined);
      slots.forEach((slot, i) => {
        const key = `${base.medicationId}|${slot.toISOString()}`;
        const r = recByKey.get(key);
        rows.push({
          ...base,
          key,
          slot: slot.toISOString(),
          sos: false,
          state: doseState(slot, now, r?.outcome as any),
          recorded: r
            ? { outcome: r.outcome, by: r.by.name, at: new Date(r.at).toISOString(), reason: r.reason ?? '', note: r.note ?? '' }
            : undefined,
          nextSlot: slots[i + 1]?.toISOString(),
        });
      });
    }
    const order: Record<string, number> = { overdue: 0, due: 1, pending: 2, upcoming: 3, prn: 4, given: 5, held: 6, skipped: 7 };
    return rows.sort(
      (a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || (a.slot ?? '').localeCompare(b.slot ?? '') || a.patientName.localeCompare(b.patientName),
    );
  }

  /** Gives, skips or holds a dose. A medicine the patient is allergic to cannot be marked given. */
  async administer(user: any, dto: AdministerDto, now = new Date()) {
    const med = await this.meds.findById(dto.medicationId).lean();
    if (!med) throw new NotFoundException('That medicine is not on the chart.');
    if (med.status !== 'Active') throw new ConflictException(`${med.medicine} is ${med.status.toLowerCase()}; it cannot be given from the chart.`);
    const patient = await this.requirePatient(med.uhid);
    const sos = med.frequency === 'SOS';
    let slot: Date;
    if (sos) {
      slot = now;
    } else {
      if (!dto.slot) throw new BadRequestException('Choose the dose time.');
      slot = new Date(dto.slot);
      const valid = doseSlots(med.frequency, slot).some((s) => s.getTime() === slot.getTime());
      if (!valid) throw new BadRequestException(`${dto.slot} is not a dose time of ${med.medicine} (${med.frequency}).`);
      if (slot.getTime() - now.getTime() > 2 * 3600_000) throw new ConflictException('That dose is more than 2 hours away; it cannot be recorded yet.');
      if (startOfDay(slot).getTime() < startOfDay(now).getTime() - 24 * 3600_000) throw new ConflictException('Only today’s and yesterday’s doses can be recorded.');
    }
    if (dto.outcome === 'given') {
      const clash = allergyClash(patient.allergies, med.medicine, med.brand);
      if (clash) {
        throw new ConflictException(
          `${patient.name} is allergic to ${clash}. ${med.medicine} cannot be marked given: hold it and inform ${patient.doctor || 'the doctor'}.`,
        );
      }
    }
    if ((dto.outcome === 'skipped' || dto.outcome === 'held') && !dto.reason) {
      throw new BadRequestException(`Give the reason the dose was ${dto.outcome}.`);
    }
    const existing = await this.doses.findOne({ medication: med._id, slot }).lean();
    if (existing) {
      throw new ConflictException(`This dose was already recorded ${existing.outcome} by ${existing.by.name} at ${new Date(existing.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}.`);
    }
    try {
      const doc = await this.doses.create({
        medication: med._id,
        uhid: med.uhid,
        medicine: med.medicine,
        dose: med.dose,
        slot,
        outcome: dto.outcome,
        reason: dto.reason ?? '',
        note: dto.note ?? '',
        by: actorOf(user),
        at: now,
      });
      return { ok: true, id: String(doc._id) };
    } catch (e: any) {
      if (e?.code === 11000) throw new ConflictException('This dose was just recorded by someone else.');
      throw e;
    }
  }

  // ---------- tasks ----------

  async createTask(user: any, dto: CreateTaskDto) {
    const p = await this.requirePatient(dto.uhid);
    const doc = await this.tasks.create({
      uhid: p.uhid,
      patientName: p.name,
      admission: new Types.ObjectId(p.admissionId),
      title: dto.title,
      detail: dto.detail ?? '',
      kind: dto.kind,
      priority: dto.priority,
      dueAt: new Date(dto.dueAt),
      createdBy: actorOf(user),
    });
    return { id: String(doc._id) };
  }

  async taskAction(user: any, id: string, dto: TaskActionDto, now = new Date()) {
    const t = await this.tasks.findById(id);
    if (!t) throw new NotFoundException('That task no longer exists.');
    const closed = t.status === 'completed' || t.status === 'cancelled';
    switch (dto.action) {
      case 'start':
        if (closed) throw new ConflictException('This task is already closed.');
        t.status = 'in-progress';
        t.startedAt = now;
        break;
      case 'complete':
        if (closed) throw new ConflictException('This task is already closed.');
        t.status = 'completed';
        t.completedAt = now;
        t.completedBy = actorOf(user);
        if (dto.notes) t.notes = dto.notes;
        break;
      case 'snooze': {
        if (closed) throw new ConflictException('This task is already closed.');
        if (t.priority === 'urgent') throw new ConflictException('An urgent task cannot be snoozed.');
        const mins = dto.minutes ?? 15;
        t.dueAt = new Date(Math.max(now.getTime(), t.dueAt.getTime()) + mins * 60_000);
        t.snoozeCount += 1;
        break;
      }
      case 'cancel':
        if (closed) throw new ConflictException('This task is already closed.');
        t.status = 'cancelled';
        t.completedAt = now;
        t.completedBy = actorOf(user);
        if (dto.notes) t.notes = dto.notes;
        break;
      case 'reopen':
        if (!closed) throw new ConflictException('This task is still open.');
        t.status = 'pending';
        t.completedAt = undefined;
        t.completedBy = undefined;
        break;
    }
    await t.save();
    return { ok: true };
  }

  /**
   * The ward's task list: stored nursing tasks (open, and those closed today), with the work the other records make:
   * vitals due by the early-warning score, doses on the MAR, and samples waiting to be collected.
   */
  async taskList(wardCode?: string, now = new Date(), patients?: WardPatient[], mar?: DoseRow[]): Promise<WardTask[]> {
    const list = patients ?? (await this.ctx.wardPatients(wardCode, now));
    if (!list.length) return [];
    const byUhid = new Map(list.map((p) => [p.uhid, p]));
    const dayStart = startOfDay(now);
    const out: WardTask[] = [];
    const base = (p: WardPatient) => ({ uhid: p.uhid, patientName: p.name, bedShort: p.bedShort, wardCode: p.wardCode, age: p.age, gender: p.gender });

    const stored = await this.tasks
      .find({
        uhid: { $in: [...byUhid.keys()] },
        $or: [{ status: { $in: ['pending', 'in-progress'] } }, { completedAt: { $gte: dayStart } }],
      })
      .lean();
    for (const t of stored) {
      const p = byUhid.get(t.uhid)!;
      out.push({
        ...base(p),
        id: String(t._id),
        source: 'task',
        kind: t.kind,
        title: t.title,
        detail: t.detail,
        priority: t.priority as Priority,
        dueAt: new Date(t.dueAt).toISOString(),
        timing: taskTiming(new Date(t.dueAt), now),
        status: t.status as WardTask['status'],
        notes: t.notes,
        action: 'complete',
        startedAt: t.startedAt?.toISOString(),
        completedAt: t.completedAt?.toISOString(),
        completedBy: t.completedBy?.name,
        createdBy: t.createdBy?.name,
        snoozeCount: t.snoozeCount,
      });
    }

    for (const p of list) {
      const due = new Date(p.vitalsDueAt);
      if (due.getTime() - now.getTime() > 2 * 3600_000) continue;
      const flags = p.flags.map((f) => f.text).join('; ');
      out.push({
        ...base(p),
        id: `vitals:${p.uhid}`,
        source: 'vitals',
        kind: 'vitals',
        title: 'Check vitals',
        detail: flags ? `BP, HR, SpO₂, Temp, RR — last: ${flags}` : p.latest ? 'BP, HR, SpO₂, Temp, RR' : 'First set of vitals after admission',
        priority: p.status === 'critical' ? 'urgent' : p.status === 'watch' ? 'high' : 'normal',
        dueAt: due.toISOString(),
        timing: taskTiming(due, now),
        status: 'pending',
        notes: '',
        action: 'record-vitals',
      });
    }

    const doses = mar ?? (await this.marDay(wardCode, now, list));
    for (const d of doses) {
      if (!d.slot || !['due', 'overdue', 'pending'].includes(d.state)) continue;
      const p = byUhid.get(d.uhid)!;
      out.push({
        ...base(p),
        id: `dose:${d.key}`,
        source: 'dose',
        kind: 'medication',
        title: 'Give medication',
        detail: `${d.medicine} ${d.dose} · ${d.route}${d.allergyClash ? ` · ALLERGY: ${d.allergyClash}` : ''}`,
        priority: d.allergyClash ? 'urgent' : d.state === 'overdue' ? 'high' : 'normal',
        dueAt: d.slot,
        timing: taskTiming(new Date(d.slot), now),
        status: 'pending',
        notes: '',
        action: 'administer',
        doseKey: d.key,
      });
    }

    const samples = await this.waitingSamples([...byUhid.keys()]);
    for (const s of samples) {
      const p = byUhid.get(s.uhid)!;
      out.push({
        ...base(p),
        id: `sample:${s.id}`,
        source: 'sample',
        kind: 'sample',
        title: 'Collect sample',
        detail: `${s.tests} · ${s.tube} · ${s.number}`,
        priority: s.priority === 'stat' ? 'urgent' : s.priority === 'urgent' ? 'high' : 'normal',
        dueAt: s.collectBy,
        timing: taskTiming(new Date(s.collectBy), now),
        status: 'pending',
        notes: '',
        action: 'collect-sample',
        sampleNumber: s.number,
      });
    }

    const statusRank = { 'in-progress': 0, pending: 0, completed: 1, cancelled: 2 } as const;
    return out.sort(
      (a, b) =>
        statusRank[a.status] - statusRank[b.status] ||
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        a.dueAt.localeCompare(b.dueAt),
    );
  }

  /** Samples waiting to be collected from these patients. */
  async waitingSamples(uhids: string[]) {
    if (!uhids.length) return [];
    const reqs = await this.labRequests.find({ patientUhid: { $in: uhids }, doneAt: { $exists: false } }).lean();
    if (!reqs.length) return [];
    const reqById = new Map(reqs.map((r) => [String(r._id), r]));
    const samples = await this.labSamples.find({ request: { $in: reqs.map((r) => r._id) }, status: 'waiting' }).lean();
    const lineIds = samples.flatMap((s) => s.lines);
    const lines = await this.labLines.find({ _id: { $in: lineIds } }).lean();
    const lineById = new Map(lines.map((l) => [String(l._id), l]));
    return samples
      .filter((s) => {
        const r = reqById.get(String(s.request))!;
        return !r.scheduledFor || new Date(r.scheduledFor).getTime() <= Date.now() + 2 * 3600_000;
      })
      .map((s) => {
        const r = reqById.get(String(s.request))!;
        return {
          id: String(s._id),
          number: s.number,
          uhid: r.patientUhid,
          priority: r.priority,
          tube: TUBE_LABEL[s.tube] ?? s.tube,
          tests: s.lines.map((id) => testByKey(lineById.get(String(id))?.test ?? '')?.label ?? lineById.get(String(id))?.test ?? '').filter(Boolean).join(', '),
          collectBy: new Date(s.collectBy).toISOString(),
        };
      });
  }

  /** What the ward closed today: tasks, doses given, vitals sets and samples collected. */
  async completedToday(uhids: string[], now = new Date()) {
    const dayStart = startOfDay(now);
    const [tasks, doses] = await Promise.all([
      this.tasks.countDocuments({ uhid: { $in: uhids }, status: 'completed', completedAt: { $gte: dayStart } }),
      this.doses.countDocuments({ uhid: { $in: uhids }, outcome: 'given', at: { $gte: dayStart } }),
    ]);
    const vitalsMap = await this.ctx.vitalsSinceMany(uhids, dayStart);
    const vitals = [...vitalsMap.values()].reduce((n, l) => n + l.length, 0);
    const reqs = await this.labRequests.find({ patientUhid: { $in: uhids } }, { _id: 1 }).lean();
    const samples = reqs.length
      ? await this.labSamples.countDocuments({ request: { $in: reqs.map((r) => r._id) }, 'collected.at': { $gte: dayStart } })
      : 0;
    return { tasks, doses, vitals, samples, total: tasks + doses + vitals + samples };
  }

  // ---------- intake and output ----------

  async addIo(user: any, dto: IoEntryDto, now = new Date()) {
    const p = await this.requirePatient(dto.uhid);
    const at = dto.at ? new Date(dto.at) : now;
    if (at.getTime() > now.getTime() + 5 * 60_000) throw new BadRequestException('An entry cannot be in the future.');
    if (at.getTime() < new Date(p.admittedAt).getTime() - 3600_000) throw new BadRequestException('That time is before the admission.');
    const doc = await this.io.create({
      uhid: p.uhid,
      admission: new Types.ObjectId(p.admissionId),
      direction: dto.direction,
      kind: dto.kind,
      volumeMl: Math.round(dto.volumeMl),
      at,
      note: dto.note ?? '',
      by: actorOf(user),
    });
    return { id: String(doc._id) };
  }

  async removeIo(user: any, id: string, now = new Date()) {
    const e = await this.io.findById(id);
    if (!e) throw new NotFoundException('That entry no longer exists.');
    if (e.by.id !== actorOf(user).id && user?.role !== 'admin') throw new ForbiddenException('Only the nurse who made an entry (or an admin) can remove it.');
    if (now.getTime() - new Date((e as any).createdAt ?? e.at).getTime() > 2 * 3600_000) throw new ConflictException('Entries older than 2 hours cannot be removed; add a correcting note instead.');
    await e.deleteOne();
    return { ok: true };
  }

  private rangeStart(range: string, now: Date) {
    if (range === '24h') return new Date(now.getTime() - 24 * 3600_000);
    if (range === '48h') return new Date(now.getTime() - 48 * 3600_000);
    if (range === '7d') return new Date(startOfDay(now).getTime() - 6 * 24 * 3600_000);
    return startOfDay(now);
  }

  /** The fluid chart: each patient's totals over the range, the chosen patient's entries and trend. */
  async ioBoard(wardCode: string | undefined, range: 'today' | '24h' | '48h' | '7d' = 'today', uhid?: string, now = new Date()) {
    const patients = await this.ctx.wardPatients(wardCode, now);
    const since = this.rangeStart(range, now);
    const entries = await this.io.find({ uhid: { $in: patients.map((p) => p.uhid) }, at: { $gte: since, $lte: new Date(now.getTime() + 5 * 60_000) } }).sort({ at: -1 }).lean();
    const days = Math.max(1, (now.getTime() - since.getTime()) / (24 * 3600_000));
    const rows = patients.map((p) => {
      const mine = entries.filter((e) => e.uhid === p.uhid);
      const sum = (dir: string, kind?: string) => mine.filter((e) => e.direction === dir && (!kind || e.kind === kind)).reduce((n, e) => n + e.volumeMl, 0);
      const intake = sum('intake');
      const output = sum('output');
      return {
        uhid: p.uhid,
        name: p.name,
        bedShort: p.bedShort,
        wardCode: p.wardCode,
        age: p.age,
        gender: p.gender,
        status: p.status,
        intake,
        output,
        balance: intake - output,
        trend: balanceTrend(intake, output),
        byKind: {
          intake: { oral: sum('intake', 'oral'), iv: sum('intake', 'iv'), 'ng-feed': sum('intake', 'ng-feed'), blood: sum('intake', 'blood'), other: sum('intake', 'other') },
          output: { urine: sum('output', 'urine'), drain: sum('output', 'drain'), vomit: sum('output', 'vomit'), stool: sum('output', 'stool'), 'ng-aspirate': sum('output', 'ng-aspirate'), other: sum('output', 'other') },
        },
        entries: mine.length,
        lastAt: mine[0] ? new Date(mine[0].at).toISOString() : null,
        intakeGoal: Math.round(INTAKE_GOAL_ML * days),
        urineGoal: Math.round(URINE_GOAL_ML * days),
      };
    });
    const chosen = uhid && rows.some((r) => r.uhid === uhid) ? uhid : rows[0]?.uhid;
    let series: { at: string; intake: number; output: number }[] = [];
    let recent: { id: string; direction: string; kind: string; volumeMl: number; at: string; by: string; byId: string; note: string }[] = [];
    if (chosen) {
      const mine = entries.filter((e) => e.uhid === chosen).sort((a, b) => +new Date(a.at) - +new Date(b.at));
      const stepH = range === '7d' ? 24 : range === '48h' ? 6 : 3;
      const buckets: { at: string; intake: number; output: number }[] = [];
      let cumIn = 0;
      let cumOut = 0;
      let i = 0;
      for (let t = since.getTime() + stepH * 3600_000; t <= now.getTime() + stepH * 3600_000; t += stepH * 3600_000) {
        const end = Math.min(t, now.getTime());
        while (i < mine.length && +new Date(mine[i].at) <= end) {
          if (mine[i].direction === 'intake') cumIn += mine[i].volumeMl;
          else cumOut += mine[i].volumeMl;
          i++;
        }
        buckets.push({ at: new Date(end).toISOString(), intake: cumIn, output: cumOut });
        if (end === now.getTime()) break;
      }
      series = [{ at: since.toISOString(), intake: 0, output: 0 }, ...buckets];
      recent = entries
        .filter((e) => e.uhid === chosen)
        .slice(0, 30)
        .map((e) => ({ id: String(e._id), direction: e.direction, kind: e.kind, volumeMl: e.volumeMl, at: new Date(e.at).toISOString(), by: e.by.name, byId: e.by.id, note: e.note }));
    }
    const totals = rows.reduce((t, r) => ({ intake: t.intake + r.intake, output: t.output + r.output }), { intake: 0, output: 0 });
    return { range, since: since.toISOString(), rows, chosen: chosen ?? null, series, recent, totals };
  }

  /** One patient's fluids today, for side panels. */
  async ioToday(uhid: string, now = new Date()) {
    const entries = await this.io.find({ uhid, at: { $gte: startOfDay(now) } }).lean();
    const intake = entries.filter((e) => e.direction === 'intake').reduce((n, e) => n + e.volumeMl, 0);
    const output = entries.filter((e) => e.direction === 'output').reduce((n, e) => n + e.volumeMl, 0);
    return { intake, output, balance: intake - output };
  }

  // ---------- nursing notes ----------

  async addNote(user: any, dto: NoteDto, now = new Date()) {
    const p = await this.requirePatient(dto.uhid);
    const doc = await this.notes.create({
      uhid: p.uhid,
      patientName: p.name,
      admission: new Types.ObjectId(p.admissionId),
      type: dto.type,
      text: dto.text,
      tags: [...new Set((dto.tags ?? []).map((t) => t.trim()).filter(Boolean))],
      important: dto.type === 'critical' ? true : !!dto.important,
      by: actorOf(user),
      at: now,
    });
    return { id: String(doc._id) };
  }

  async reviewNote(user: any, id: string, now = new Date()) {
    const n = await this.notes.findById(id);
    if (!n) throw new NotFoundException('That note no longer exists.');
    if (!n.important) throw new ConflictException('Only important and critical notes need a review.');
    if (n.reviewedAt) throw new ConflictException(`Already reviewed by ${n.reviewedBy?.name}.`);
    if (n.by.id === actorOf(user).id) throw new ForbiddenException('Someone other than the writer must review a note.');
    n.reviewedBy = actorOf(user);
    n.reviewedAt = now;
    await n.save();
    return { ok: true };
  }

  async notesList(wardCode: string | undefined, q: { uhid?: string; type?: string; range?: string }, now = new Date()) {
    const patients = await this.ctx.wardPatients(wardCode, now);
    const uhids = q.uhid ? [q.uhid] : patients.map((p) => p.uhid);
    const since =
      q.range === '24h' ? new Date(now.getTime() - 24 * 3600_000) : q.range === '7d' ? new Date(now.getTime() - 7 * 24 * 3600_000) : q.range === 'all' ? new Date(0) : startOfDay(now);
    const filter: any = { uhid: { $in: uhids }, at: { $gte: since } };
    if (q.type) filter.type = q.type;
    const rows = await this.notes.find(filter).sort({ at: -1 }).limit(200).lean();
    const all = await this.notes.find({ uhid: { $in: patients.map((p) => p.uhid) } }, { at: 1, important: 1, reviewedAt: 1, type: 1 }).lean();
    const dayStart = startOfDay(now);
    return {
      notes: rows.map((n) => ({
        id: String(n._id),
        uhid: n.uhid,
        patientName: n.patientName,
        type: n.type,
        text: n.text,
        tags: n.tags,
        important: n.important,
        by: n.by.name,
        byId: n.by.id,
        at: new Date(n.at).toISOString(),
        reviewedBy: n.reviewedBy?.name ?? null,
        reviewedAt: n.reviewedAt ? new Date(n.reviewedAt).toISOString() : null,
      })),
      counts: {
        total: all.length,
        today: all.filter((n) => new Date(n.at) >= dayStart).length,
        pendingReview: all.filter((n) => n.important && !n.reviewedAt).length,
        critical: all.filter((n) => n.type === 'critical' && !n.reviewedAt).length,
      },
    };
  }

  // ---------- patient requests ----------

  async raiseRequest(user: any, dto: PatientRequestDto, now = new Date()) {
    const p = await this.requirePatient(dto.uhid);
    const open = await this.requests.findOne({ uhid: p.uhid, type: dto.type, status: { $ne: 'resolved' } }).lean();
    if (open) throw new ConflictException(`${p.name} already has an open "${REQUEST_LABEL[dto.type]}" request.`);
    const priority = (dto.priority as Priority) ?? REQUEST_DEFAULT_PRIORITY[dto.type] ?? 'normal';
    const via = dto.via ?? 'call-bell';
    const doc = await this.requests.create({
      uhid: p.uhid,
      patientName: p.name,
      admission: new Types.ObjectId(p.admissionId),
      bedLabel: p.bedShort,
      type: dto.type,
      priority,
      via,
      note: dto.note ?? '',
      raisedAt: now,
      timeline: [{ at: now, text: via === 'call-bell' ? 'Patient pressed the call bell' : via === 'family' ? 'Family asked for help' : `Raised by ${user?.name ?? 'staff'}`, by: user?.name ?? '' }],
    });
    return { id: String(doc._id) };
  }

  async requestAction(user: any, id: string, dto: RequestActionDto, now = new Date()) {
    const r = await this.requests.findById(id);
    if (!r) throw new NotFoundException('That request no longer exists.');
    const me = actorOf(user);
    if (r.status === 'resolved' && dto.action !== 'note') throw new ConflictException('This request is already resolved.');
    switch (dto.action) {
      case 'respond':
        if (r.status === 'in-progress' && r.assignedTo?.id === me.id) throw new ConflictException('You are already on this request.');
        r.status = 'in-progress';
        r.assignedTo = me;
        r.respondedAt ??= now;
        r.timeline.push({ at: now, text: `${me.name} is attending`, by: me.name });
        break;
      case 'resolve':
        r.status = 'resolved';
        r.resolvedAt = now;
        r.respondedAt ??= now;
        r.assignedTo ??= me;
        r.timeline.push({ at: now, text: dto.note ? `Resolved: ${dto.note}` : 'Resolved', by: me.name });
        break;
      case 'note':
        if (!dto.note) throw new BadRequestException('Write the note.');
        r.timeline.push({ at: now, text: dto.note, by: me.name });
        break;
      case 'escalate': {
        r.priority = 'urgent';
        r.timeline.push({ at: now, text: `Care team notified${dto.note ? `: ${dto.note}` : ''}`, by: me.name });
        await this.alerts.create({
          title: `${REQUEST_LABEL[r.type]} — ${r.patientName} (${r.bedLabel})`,
          subtitle: dto.note || `Raised ${r.raisedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}, escalated by ${me.name}`,
          patientName: r.patientName,
          uhid: r.uhid,
          type: 'Patient Communication',
          priority: 'High',
          category: 'Critical',
          status: 'Pending',
          dueDateTime: displayDateTime(now),
        });
        break;
      }
    }
    r.markModified('timeline');
    await r.save();
    return { ok: true };
  }

  async requestList(wardCode: string | undefined, now = new Date()) {
    const patients = await this.ctx.wardPatients(wardCode, now);
    const byUhid = new Map(patients.map((p) => [p.uhid, p]));
    const dayStart = startOfDay(now);
    const rows = await this.requests
      .find({ uhid: { $in: [...byUhid.keys()] }, $or: [{ status: { $ne: 'resolved' } }, { resolvedAt: { $gte: dayStart } }] })
      .sort({ raisedAt: -1 })
      .lean();
    const resolvedToday = rows.filter((r) => r.status === 'resolved');
    const responseMins = resolvedToday.filter((r) => r.respondedAt).map((r) => (+new Date(r.respondedAt!) - +new Date(r.raisedAt)) / 60_000);
    const rank = { pending: 0, 'in-progress': 1, resolved: 2 } as Record<string, number>;
    const list = rows
      .map((r) => {
        const p = byUhid.get(r.uhid);
        return {
          id: String(r._id),
          uhid: r.uhid,
          patientName: r.patientName,
          age: p?.age ?? null,
          gender: p?.gender ?? '',
          wardName: p?.wardName ?? '',
          bedShort: r.bedLabel,
          type: r.type,
          typeLabel: REQUEST_LABEL[r.type] ?? r.type,
          priority: r.priority,
          status: r.status,
          note: r.note,
          via: r.via,
          assignedTo: r.assignedTo?.name ?? null,
          raisedAt: new Date(r.raisedAt).toISOString(),
          respondedAt: r.respondedAt ? new Date(r.respondedAt).toISOString() : null,
          resolvedAt: r.resolvedAt ? new Date(r.resolvedAt).toISOString() : null,
          timeline: r.timeline.map((e) => ({ at: new Date(e.at).toISOString(), text: e.text, by: e.by })),
        };
      })
      .sort((a, b) => rank[a.status] - rank[b.status] || PRIORITY_RANK[a.priority as Priority] - PRIORITY_RANK[b.priority as Priority] || a.raisedAt.localeCompare(b.raisedAt));
    return {
      requests: list,
      counts: {
        total: list.length,
        open: list.filter((r) => r.status !== 'resolved').length,
        urgent: list.filter((r) => r.status !== 'resolved' && r.priority === 'urgent').length,
        inProgress: list.filter((r) => r.status === 'in-progress').length,
        resolvedToday: resolvedToday.length,
        avgResponseMin: responseMins.length ? Math.round(responseMins.reduce((a, b) => a + b, 0) / responseMins.length) : null,
      },
    };
  }
}
