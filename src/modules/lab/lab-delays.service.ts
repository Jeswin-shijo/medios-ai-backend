import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isValidObjectId } from 'mongoose';
import type { Actor } from '../beds/actor';
import { COLLECT_MINUTES, LAB_TESTS, Priority, TRANSPORT_MINUTES, testByKey } from './lab-catalogue';
import { LabOrdersService } from './lab-orders.service';
import type { LabArea } from './schemas/lab-location.schema';
import { LabLine, LabLineDocument } from './schemas/lab-line.schema';
import { LabRequest, LabRequestDocument } from './schemas/lab-request.schema';
import { LabDelayReason, LabSample, LabSampleDocument } from './schemas/lab-sample.schema';

const MIN_MS = 60_000;
const DELAYED_MAX = 200;

/** The four steps between an order and its released result. */
export const LAB_STAGES = ['collection', 'transport', 'processing', 'verification'] as const;
export type LabStage = (typeof LAB_STAGES)[number];
export const STAGE_LABEL: Record<LabStage, string> = {
  collection: 'Collection',
  transport: 'Transport',
  processing: 'Processing',
  verification: 'Verification',
};

/** What staff pick when a step runs late. */
export const DELAY_REASONS = [
  'patient-unavailable',
  'staff-shortage',
  'transport-delay',
  'machine-down',
  'reagent-out',
  'repeat-run',
  'awaiting-verifier',
  'other',
] as const;
export type DelayReasonKey = (typeof DELAY_REASONS)[number];
export const DELAY_REASON_LABEL: Record<DelayReasonKey, string> = {
  'patient-unavailable': 'Patient not available',
  'staff-shortage': 'Staff shortage',
  'transport-delay': 'Sample not sent to the lab',
  'machine-down': 'Machine down',
  'reagent-out': 'Reagent out of stock',
  'repeat-run': 'Test had to be repeated',
  'awaiting-verifier': 'Waiting for a verifier',
  other: 'Other',
};

export type StageMinutes = Record<LabStage, number | null>;

export interface LabStageRow extends StageMinutes {
  test: string;
  label: string;
  count: number;
  totalMin: number | null;
}

export interface LabDelayedItem {
  kind: 'sample' | 'line';
  id: string;
  stage: LabStage;
  stageLabel: string;
  requestNumber: string;
  priority: Priority;
  tests: string[];
  /** For staff screens only: never in a message. */
  patientName: string;
  patientUhid: string;
  location: { area: LabArea; ward?: string };
  dueAt: string;
  lateMin: number;
  reason: { key: string; label: string; note: string; by: string; at: string } | null;
}

export interface LabDelays {
  at: string;
  /** Average minutes per step for results released today. */
  overall: StageMinutes & { count: number };
  byTest: LabStageRow[];
  /** The step with the longest average today; null before any result is released. */
  bottleneck: { stage: LabStage; label: string; avgMin: number; sharePct: number } | null;
  /** Work late right now, the latest first. */
  delayed: LabDelayedItem[];
  /** Reasons picked today, most common first. */
  reasons: { key: string; label: string; count: number }[];
  /** Targets the delayed list uses, per priority. */
  targets: { collection: Record<Priority, number>; transport: Record<Priority, number> };
  reasonOptions: { key: DelayReasonKey; label: string }[];
}

const mean = (xs: number[]): number | null => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const ms = (d?: Date | null): number | null => (d ? new Date(d).getTime() : null);
/** Minutes from a to b, or null when either is missing or b is before a. */
const span = (a: number | null, b: number | null): number | null => (a === null || b === null || b < a ? null : (b - a) / MIN_MS);

/**
 * The clinic clock shares the real time of day, but a pinned CLINIC_DATE moves its date. Older records only
 * carry the clinic stamp, so it stands in for the real one only when no date is pinned.
 */
const realFromClinic = (d?: Date | null): Date | null => (d && !process.env.CLINIC_DATE ? d : null);

const reasonView = (r?: LabDelayReason | null): LabDelayedItem['reason'] =>
  r ? { key: r.reason, label: DELAY_REASON_LABEL[r.reason as DelayReasonKey] ?? r.reason, note: r.note ?? '', by: r.by, at: new Date(r.at).toISOString() } : null;

/** Where each order spends its time, what is late now, and why. Read only, except for the reason staff pick. */
@Injectable()
export class LabDelaysService {
  constructor(
    @InjectModel(LabRequest.name) private readonly requests: Model<LabRequestDocument>,
    @InjectModel(LabLine.name) private readonly lines: Model<LabLineDocument>,
    @InjectModel(LabSample.name) private readonly samples: Model<LabSampleDocument>,
    private readonly orders: LabOrdersService,
  ) {}

  async delays(): Promise<LabDelays> {
    const now = Date.now();
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);

    const [released, waiting, inTransit, onBench, reasonSamples, reasonLines] = await Promise.all([
      this.lines.find({ releasedRealAt: { $gte: midnight } }).select('request test enteredAt enteredRealAt releasedRealAt').lean<any[]>().exec(),
      this.samples.find({ status: 'waiting', collectBy: { $lt: new Date(now) } }).sort({ collectBy: 1 }).limit(DELAYED_MAX).lean<any[]>().exec(),
      this.samples.find({ status: 'collected' }).sort({ collectedRealAt: 1 }).limit(DELAYED_MAX).lean<any[]>().exec(),
      this.lines
        .find({ status: { $in: ['received', 'awaiting-validation'] }, releasedRealAt: { $exists: false }, tatDueAt: { $lt: new Date(now) } })
        .sort({ tatDueAt: 1 })
        .limit(DELAYED_MAX)
        .lean<any[]>()
        .exec(),
      this.samples.find({ 'delayReason.at': { $gte: midnight } }).select('delayReason').lean<any[]>().exec(),
      this.lines.find({ 'delayReason.at': { $gte: midnight } }).select('delayReason').lean<any[]>().exec(),
    ]);

    // ----- time per step, for results released today -----
    const releasedIds = released.map((l) => l._id);
    const [releasedSamples, releasedParents] = await Promise.all([
      this.samples
        .find({ lines: { $in: releasedIds }, status: 'received' })
        .select('lines collectedRealAt receivedRealAt received')
        .lean<any[]>()
        .exec(),
      this.requests
        .find({ _id: { $in: [...new Set(released.map((l) => String(l.request)))] } })
        .select('createdAt scheduledFor')
        .lean<any[]>()
        .exec(),
    ]);
    const sampleOf = new Map<string, any>();
    for (const s of releasedSamples) for (const id of s.lines ?? []) sampleOf.set(String(id), s);
    const parentOf = new Map(releasedParents.map((r) => [String(r._id), r]));

    const stagesOf = (l: any): StageMinutes => {
      const r = parentOf.get(String(l.request));
      const s = sampleOf.get(String(l._id));
      const start = ms(r?.scheduledFor ?? r?.createdAt);
      const collected = ms(s?.collectedRealAt);
      const received = ms(s?.receivedRealAt ?? realFromClinic(s?.received?.at));
      const entered = ms(l.enteredRealAt ?? realFromClinic(l.enteredAt));
      const done = ms(l.releasedRealAt);
      return {
        collection: span(start, collected),
        transport: span(collected, received),
        processing: span(received, entered),
        verification: span(entered, done),
      };
    };
    const measured = released.map((l) => ({ test: l.test as string, stages: stagesOf(l), total: span(ms(parentOf.get(String(l.request))?.scheduledFor ?? parentOf.get(String(l.request))?.createdAt), ms(l.releasedRealAt)) }));
    const avgOf = (rows: typeof measured): StageMinutes => {
      const out = {} as StageMinutes;
      for (const st of LAB_STAGES) out[st] = mean(rows.map((m) => m.stages[st]).filter((v): v is number => v !== null));
      return out;
    };
    const overall = { ...avgOf(measured), count: measured.length };
    const byTest: LabStageRow[] = LAB_TESTS.map((t) => {
      const mine = measured.filter((m) => m.test === t.key);
      return { test: t.key, label: t.label, count: mine.length, ...avgOf(mine), totalMin: mean(mine.map((m) => m.total).filter((v): v is number => v !== null)) };
    }).filter((r) => r.count > 0);

    const known = LAB_STAGES.filter((st) => overall[st] !== null);
    const sum = known.reduce((a, st) => a + (overall[st] as number), 0);
    const worst = known.sort((a, b) => (overall[b] as number) - (overall[a] as number))[0];
    const bottleneck =
      worst && sum > 0 ? { stage: worst, label: STAGE_LABEL[worst], avgMin: overall[worst] as number, sharePct: Math.round(((overall[worst] as number) / sum) * 100) } : null;

    // ----- late right now -----
    const lateTransit = inTransit.filter((s) => s.collectedRealAt);
    const requestIds = new Set<string>([...waiting, ...lateTransit, ...onBench].map((x) => String(x.request)));
    const parents = await this.requests
      .find({ _id: { $in: [...requestIds] } })
      .select('number priority case patientName patientUhid scheduledFor')
      .lean<any[]>()
      .exec();
    const parent = new Map(parents.map((r) => [String(r._id), r]));
    const sampleLineIds = [...waiting, ...lateTransit].flatMap((s) => s.lines ?? []);
    const sampleLines = await this.lines.find({ _id: { $in: sampleLineIds } }).select('test').lean<any[]>().exec();
    const testOf = new Map(sampleLines.map((l) => [String(l._id), l.test as string]));
    const where = new Map<string, { area: LabArea; ward?: string }>();
    for (const c of new Set(parents.map((r) => String(r.case)))) where.set(c, await this.orders.location(c));
    const labelOf = (t: string) => testByKey(t)?.label ?? t;

    const item = (kind: 'sample' | 'line', doc: any, stage: LabStage, due: number, tests: string[]): LabDelayedItem | null => {
      const p = parent.get(String(doc.request));
      if (!p || due >= now) return null;
      return {
        kind,
        id: String(doc._id),
        stage,
        stageLabel: STAGE_LABEL[stage],
        requestNumber: p.number,
        priority: p.priority,
        tests: tests.map(labelOf),
        patientName: p.patientName ?? '',
        patientUhid: p.patientUhid ?? '',
        location: where.get(String(p.case)) ?? { area: 'OPD' },
        dueAt: new Date(due).toISOString(),
        lateMin: Math.round((now - due) / MIN_MS),
        reason: reasonView(doc.delayReason),
      };
    };
    const testsOfSample = (s: any) => (s.lines ?? []).map((id: unknown) => testOf.get(String(id))).filter((t: string | undefined): t is string => !!t);
    const delayed = [
      ...waiting.map((s) => item('sample', s, 'collection', new Date(s.collectBy).getTime(), testsOfSample(s))),
      ...lateTransit.map((s) => {
        const pr: Priority = parent.get(String(s.request))?.priority ?? 'routine';
        return item('sample', s, 'transport', new Date(s.collectedRealAt).getTime() + TRANSPORT_MINUTES[pr] * MIN_MS, testsOfSample(s));
      }),
      ...onBench.map((l) => item('line', l, l.status === 'received' ? 'processing' : 'verification', new Date(l.tatDueAt).getTime(), [l.test])),
    ]
      .filter((x): x is LabDelayedItem => !!x)
      .sort((a, b) => b.lateMin - a.lateMin)
      .slice(0, DELAYED_MAX);

    // ----- reasons picked today -----
    const counts = new Map<string, number>();
    for (const d of [...reasonSamples, ...reasonLines]) if (d.delayReason?.reason) counts.set(d.delayReason.reason, (counts.get(d.delayReason.reason) ?? 0) + 1);
    const reasons = [...counts.entries()]
      .map(([key, count]) => ({ key, label: DELAY_REASON_LABEL[key as DelayReasonKey] ?? key, count }))
      .sort((a, b) => b.count - a.count);

    return {
      at: new Date(now).toISOString(),
      overall,
      byTest,
      bottleneck,
      delayed,
      reasons,
      targets: { collection: COLLECT_MINUTES, transport: TRANSPORT_MINUTES },
      reasonOptions: DELAY_REASONS.map((key) => ({ key, label: DELAY_REASON_LABEL[key] })),
    };
  }

  /** Records why a sample's collection or transport, or a test's processing or verification, is late. A later pick replaces it. */
  async setReason(actor: Actor, kind: 'sample' | 'line', id: string, reason: DelayReasonKey, note?: string): Promise<void> {
    if (!isValidObjectId(id)) throw new NotFoundException(kind === 'sample' ? 'Sample not found' : 'Lab test not found');
    if (!DELAY_REASONS.includes(reason)) throw new BadRequestException(`"${reason}" is not a delay reason`);
    const text = (note ?? '').trim();
    if (reason === 'other' && !text) throw new BadRequestException('A note is required when the reason is "other"');
    if (kind === 'sample') {
      const s = await this.samples.findById(id).select('status').lean<{ status: string }>().exec();
      if (!s) throw new NotFoundException('Sample not found');
      if (s.status !== 'waiting' && s.status !== 'collected') throw new ConflictException('This sample is already in the lab.');
      const stage: LabStage = s.status === 'waiting' ? 'collection' : 'transport';
      await this.samples.updateOne({ _id: id }, { $set: { delayReason: { stage, reason, note: text, by: actor.name, at: new Date() } } }).exec();
      return;
    }
    const l = await this.lines.findById(id).select('status').lean<{ status: string }>().exec();
    if (!l) throw new NotFoundException('Lab test not found');
    if (l.status !== 'received' && l.status !== 'awaiting-validation') throw new ConflictException('This test is not being processed.');
    const stage: LabStage = l.status === 'received' ? 'processing' : 'verification';
    await this.lines.updateOne({ _id: id }, { $set: { delayReason: { stage, reason, note: text, by: actor.name, at: new Date() } } }).exec();
  }
}
