import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Admission, AdmissionDocument } from '../beds/schemas/admission.schema';
import { Bed, BedDocument } from '../beds/schemas/bed.schema';
import { Ward, WardDocument } from '../beds/schemas/ward.schema';
import { Patient, PatientDocument } from '../patients/schemas/patient.schema';
import { VitalsRecord, VitalsRecordDocument } from '../vitals/schemas/vitals.schema';
import { bpHighFlag, earlyWarning, EarlyWarning, VitalFlag, vitalsIntervalMinutes, WardStatus } from './nursing-rules';

/** One reading, with the time it was taken (the record's text time when it can be read). */
export interface VitalsPoint {
  id: string;
  at: string;
  bpSystolic: number;
  bpDiastolic: number;
  heartRate: number;
  temperature?: number;
  spo2?: number;
  respiratoryRate?: number;
  recordedBy: string;
  notes: string;
}

/** A patient in a ward bed, with what every nurse screen needs to show them. */
export interface WardPatient {
  uhid: string;
  patientId: string;
  admissionId: string;
  name: string;
  age: number | null;
  gender: string;
  avatar: string;
  bloodGroup: string;
  allergies: string[];
  conditions: string[];
  bedLabel: string;
  /** "B-1" style short bed. */
  bedShort: string;
  wardCode: string;
  wardName: string;
  floor: number;
  doctor: string;
  department: string;
  /** Why they are in: the admission's notes. */
  reason: string;
  needs: string[];
  admittedAt: string;
  expectedStayDays: number;
  /** The latest set of vitals, null with none on record. */
  latest: VitalsPoint | null;
  warning: EarlyWarning | null;
  /** Stable, watch or critical from the early-warning score; stable when no vitals yet. */
  status: WardStatus;
  /** Every flag on the latest vitals, scored or not (high BP is watched but not scored). */
  flags: VitalFlag[];
  /** When the next vitals are due, by the score. */
  vitalsDueAt: string;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "30 Nov 2026, 09:45 AM" → a Date; null when it cannot be read. */
export function parseRecordedAt(text?: string): Date | null {
  const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4}),?\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec((text ?? '').trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[2].toLowerCase());
  if (month < 0) return null;
  const hour = (Number(m[4]) % 12) + (m[6].toUpperCase() === 'PM' ? 12 : 0);
  return new Date(Number(m[3]), month, Number(m[1]), hour, Number(m[5]));
}

export const vitalsTime = (v: { recordedAt?: string; createdAt?: Date }) =>
  parseRecordedAt(v.recordedAt) ?? (v.createdAt ? new Date(v.createdAt) : new Date(0));

export const toPoint = (v: VitalsRecordDocument): VitalsPoint => ({
  id: String(v._id),
  at: vitalsTime(v as any).toISOString(),
  bpSystolic: v.bpSystolic,
  bpDiastolic: v.bpDiastolic,
  heartRate: v.heartRate,
  temperature: v.temperature ?? undefined,
  spo2: v.spo2 ?? undefined,
  respiratoryRate: v.respiratoryRate ?? undefined,
  recordedBy: v.recordedBy ?? '',
  notes: v.notes ?? '',
});

/** "Ward B • Bed 1" → "B-1"; anything else stays as it is. */
export const shortBed = (label: string) => {
  const m = /Ward\s+(\w+)\s*•\s*Bed\s*(\d+)/i.exec(label);
  return m ? `${m[1]}-${m[2]}` : label;
};

@Injectable()
export class NursingContextService {
  constructor(
    @InjectModel(Admission.name) private readonly admissions: Model<AdmissionDocument>,
    @InjectModel(Bed.name) private readonly beds: Model<BedDocument>,
    @InjectModel(Ward.name) private readonly wards: Model<WardDocument>,
    @InjectModel(Patient.name) private readonly patients: Model<PatientDocument>,
    @InjectModel(VitalsRecord.name) private readonly vitals: Model<VitalsRecordDocument>,
  ) {}

  /** The wards, for the ward picker: code, name and how many patients are in. */
  async wardList() {
    const [wards, counts] = await Promise.all([
      this.wards.find({}).sort({ floor: 1, name: 1 }).lean(),
      this.beds.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { state: 'occupied' } }, { $group: { _id: '$ward', n: { $sum: 1 } } }]),
    ]);
    const byWard = new Map(counts.map((c) => [String(c._id), c.n]));
    return wards.map((w) => ({ code: w.code, name: w.name, shortName: w.shortName, floor: w.floor, patients: byWard.get(String(w._id)) ?? 0 }));
  }

  /** Every patient in a bed now (in one ward when `wardCode` is given), with their latest vitals and status. */
  async wardPatients(wardCode?: string, now = new Date()): Promise<WardPatient[]> {
    let wardFilter: Types.ObjectId[] | null = null;
    if (wardCode) {
      const ward = await this.wards.findOne({ code: wardCode }).lean();
      if (!ward) return [];
      wardFilter = [ward._id as Types.ObjectId];
    }
    const admissions = await this.admissions.find({ status: 'active' }).sort({ admittedAt: 1 }).lean();
    if (!admissions.length) return [];
    const beds = await this.beds.find({ _id: { $in: admissions.map((a) => a.bed) } }).lean();
    const bedById = new Map(beds.map((b) => [String(b._id), b]));
    const wards = await this.wards.find({ _id: { $in: [...new Set(beds.map((b) => String(b.ward)))] } }).lean();
    const wardById = new Map(wards.map((w) => [String(w._id), w]));
    const inScope = admissions.filter((a) => {
      const bed = bedById.get(String(a.bed));
      return bed && (!wardFilter || wardFilter.some((id) => String(id) === String(bed.ward)));
    });
    const uhids = inScope.map((a) => a.patientUhid);
    const [patients, latest] = await Promise.all([
      this.patients.find({ uhid: { $in: uhids } }).lean(),
      this.latestVitals(uhids),
    ]);
    const patientByUhid = new Map(patients.map((p) => [p.uhid, p]));

    return inScope.map((a) => {
      const bed = bedById.get(String(a.bed))!;
      const ward = wardById.get(String(bed.ward));
      const p = patientByUhid.get(a.patientUhid) as any;
      const v = latest.get(a.patientUhid) ?? null;
      const warning = v ? earlyWarning(v) : null;
      const flags = warning ? [...warning.flags] : [];
      const high = v ? bpHighFlag(v) : null;
      if (high && !flags.some((f) => f.key === 'bp')) flags.push(high);
      const status: WardStatus = warning ? warning.status : 'stable';
      const lastAt = v ? new Date(v.at) : new Date(a.admittedAt);
      const due = v && warning ? new Date(lastAt.getTime() + vitalsIntervalMinutes(warning) * 60_000) : new Date(new Date(a.admittedAt).getTime() + 30 * 60_000);
      return {
        uhid: a.patientUhid,
        patientId: String(a.patient),
        admissionId: String(a._id),
        name: a.patientName,
        age: p?.age ?? null,
        gender: p?.gender ?? '',
        avatar: p?.avatar ?? '',
        bloodGroup: p?.bloodGroup ?? '',
        allergies: (p?.allergies ?? []).filter((x: string) => x && !/^(none|nil|nkda|no known)/i.test(x)),
        conditions: p?.conditions ?? [],
        bedLabel: bed.label,
        bedShort: shortBed(bed.label),
        wardCode: ward?.code ?? '',
        wardName: ward?.shortName ?? ward?.name ?? '',
        floor: ward?.floor ?? 0,
        doctor: a.doctor ?? '',
        department: a.department ?? '',
        reason: a.notes || a.department || '',
        needs: a.needs ?? [],
        admittedAt: new Date(a.admittedAt).toISOString(),
        expectedStayDays: a.expectedStayDays,
        latest: v,
        warning,
        status,
        flags,
        vitalsDueAt: due.toISOString(),
      } satisfies WardPatient;
    });
  }

  /** One patient in a bed now, or null. */
  async wardPatient(uhid: string): Promise<WardPatient | null> {
    const all = await this.wardPatients();
    return all.find((p) => p.uhid === uhid) ?? null;
  }

  /** The newest reading of each patient. */
  async latestVitals(uhids: string[]): Promise<Map<string, VitalsPoint>> {
    if (!uhids.length) return new Map();
    const rows = await this.vitals.find({ uhid: { $in: uhids } }).sort({ createdAt: -1 }).limit(uhids.length * 30).exec();
    const best = new Map<string, VitalsPoint>();
    for (const r of rows) {
      const point = toPoint(r);
      const cur = best.get(r.uhid);
      if (!cur || point.at > cur.at) best.set(r.uhid, point);
    }
    return best;
  }

  /** A patient's readings since `since`, oldest first. */
  async vitalsSince(uhid: string, since: Date, limit = 60): Promise<VitalsPoint[]> {
    const rows = await this.vitals.find({ uhid }).sort({ createdAt: -1 }).limit(200).exec();
    return rows
      .map(toPoint)
      .filter((p) => new Date(p.at) >= since)
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(-limit);
  }

  /** Readings of several patients since `since`. */
  async vitalsSinceMany(uhids: string[], since: Date): Promise<Map<string, VitalsPoint[]>> {
    const out = new Map<string, VitalsPoint[]>(uhids.map((u) => [u, []]));
    if (!uhids.length) return out;
    const rows = await this.vitals.find({ uhid: { $in: uhids } }).sort({ createdAt: -1 }).limit(uhids.length * 60).exec();
    for (const r of rows) {
      const p = toPoint(r);
      if (new Date(p.at) >= since) out.get(r.uhid)?.push(p);
    }
    for (const list of out.values()) list.sort((a, b) => a.at.localeCompare(b.at));
    return out;
  }
}
