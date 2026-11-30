import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, isValidObjectId } from 'mongoose';
import { clinicNow } from '../../common/utils/clinic-time';
import type { Actor } from '../beds/actor';
import type { Priority as CasePriority } from '../coordinator/coordinator-types';
import { MessagesService } from '../coordinator/messages.service';
import { COLLECT_MINUTES, Priority, TRANSPORT_MINUTES, TUBE_LABEL, testByKey } from './lab-catalogue';
import { LabOrdersService, escalateAt } from './lab-orders.service';
import { LabLine, LabLineDocument } from './schemas/lab-line.schema';
import { LabArea } from './schemas/lab-location.schema';
import { LabRequest, LabRequestDocument } from './schemas/lab-request.schema';
import { LabSample, LabSampleDocument } from './schemas/lab-sample.schema';

const MIN_MS = 60_000;
const SUMMARY_MAX = 140;
/** A repeat may be drawn this many minutes before its scheduled time, no earlier. */
export const REPEAT_EARLY_MINUTES = 15;
const CLOSED_LINE = ['released', 'cancelled'];
const CASE_PRIORITY: Record<Priority, CasePriority> = { stat: 'high', urgent: 'medium', routine: 'low' };
const PRIORITY_RANK: Record<Priority, number> = { stat: 0, urgent: 1, routine: 2 };

export const REJECT_REASONS = ['haemolysed', 'clotted', 'wrong-tube', 'unlabelled', 'insufficient', 'other'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export interface CollectionItem {
  sampleId: string;
  sampleNumber: string;
  tube: string;
  tubeLabel: string;
  tests: string[];
  requestId: string;
  requestNumber: string;
  priority: Priority;
  /** For staff screens only: never in a message. */
  patientName: string;
  patientUhid: string;
  location: { area: LabArea; ward?: string };
  collectBy: string;
  overdue: boolean;
  /** A repeat's scheduled time (real, ISO); null for an order due now. */
  scheduledFor: string | null;
  /** The earliest a repeat may be drawn: 15 minutes before its scheduled time. Null for an order due now. */
  notBefore: string | null;
}

export interface WorklistSample {
  sampleId: string;
  sampleNumber: string;
  tube: string;
  tubeLabel: string;
  tests: string[];
  requestId: string;
  requestNumber: string;
  priority: Priority;
  patientName: string;
  patientUhid: string;
  collectedAt: string | null;
  collectedBy: string | null;
}

export interface WorklistLine {
  lineId: string;
  test: string;
  label: string;
  requestId: string;
  requestNumber: string;
  priority: Priority;
  patientName: string;
  patientUhid: string;
  tatDueAt: string;
  results: { param: string; value: string | number; unit: string; flag: string; critical: boolean }[];
  critical: boolean;
  enteredBy: { id: string; name: string } | null;
  enteredAt: string | null;
  validatedBy: { id: string; name: string } | null;
  releasedRealAt: string | null;
  lastReleasedRealAt: string | null;
  version: number;
  sentBack: { by: string; reason: string; at: string } | null;
  /** Set while an amendment waits for validation: why, and the released values it would replace. Null for a first entry. */
  amendment: { reason: string; previous: { param: string; value: string | number; unit: string; flag: string }[] } | null;
}

export interface Worklist {
  /** Collected, waiting for the lab to receive them. */
  toReceive: WorklistSample[];
  /** Received tests with no results yet (a first entry). */
  toEnter: WorklistLine[];
  /** Entered results waiting for a second person; criticals first. */
  toValidate: WorklistLine[];
  /** Received tests a validator sent back for correction. */
  sentBack: WorklistLine[];
}

const WORKLIST_MAX = 200;
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const pad2 = (n: number) => String(n).padStart(2, '0');

/** A pending amendment: its reason and the last released values (from history). Null otherwise. */
function amendmentOf(l: LabLineDocument): WorklistLine['amendment'] {
  const last = l.history?.[l.history.length - 1];
  if (l.status !== 'awaiting-validation' || !l.pendingAmendReason || !last) return null;
  return { reason: l.pendingAmendReason, previous: (last.results ?? []).map((r) => ({ param: r.param, value: r.value, unit: r.unit, flag: r.flag })) };
}
/** "14:30": the time of day, which the clinic clock shares with the real one. */
const hhmm = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const cut = (s: string) => s.slice(0, SUMMARY_MAX);

/** The bench: collecting, receiving and rejecting samples. */
@Injectable()
export class LabBenchService {
  constructor(
    @InjectModel(LabRequest.name) private readonly requests: Model<LabRequestDocument>,
    @InjectModel(LabLine.name) private readonly lines: Model<LabLineDocument>,
    @InjectModel(LabSample.name) private readonly samples: Model<LabSampleDocument>,
    private readonly orders: LabOrdersService,
    private readonly messages: MessagesService,
  ) {}

  // ---------- collecting ----------

  async collect(actor: Actor, sampleNumber: string): Promise<void> {
    const sample = await this.samples.findOne({ number: text(sampleNumber) }).exec();
    if (!sample) throw new NotFoundException('Sample not found');
    const notWaiting = () => new ConflictException("This sample isn't waiting to be collected.");
    if (sample.status !== 'waiting') throw notWaiting();
    // A repeat drawn too early spoils the series it is timed for.
    const parent = await this.requests.findById(sample.request).select('scheduledFor').lean<{ scheduledFor?: Date }>().exec();
    if (parent?.scheduledFor && new Date(parent.scheduledFor).getTime() > Date.now() + REPEAT_EARLY_MINUTES * MIN_MS) {
      throw new ConflictException(`This repeat is due at ${hhmm(new Date(parent.scheduledFor))}.`);
    }
    const claimed = await this.samples
      .findOneAndUpdate({ _id: sample._id, status: 'waiting' }, { $set: { status: 'collected', collected: { by: actor.name, at: clinicNow() }, collectedRealAt: new Date() } }, { new: true })
      .exec();
    if (!claimed) throw notWaiting();
    await this.lines.updateMany({ _id: { $in: claimed.lines }, status: 'ordered' }, { $set: { status: 'collected' } }).exec();

    const request = await this.requests.findById(claimed.request).exec();
    if (!request) throw new NotFoundException('Lab request not found');
    const sampleLines = await this.lines.find({ _id: { $in: claimed.lines } }).sort({ _id: 1 }).exec();
    const tests = sampleLines.map((l) => l.test);
    await this.messages.send({
      case: String(request.case),
      from: 'lab',
      to: ['coordinator'],
      type: 'lab.collected',
      priority: CASE_PRIORITY[request.priority],
      summary: cut(`${request.number}: ${claimed.number} collected (${TUBE_LABEL[claimed.tube]}: ${tests.map((t) => testByKey(t)?.label ?? t).join(', ')})`),
      payload: {
        requestId: String(request._id),
        sampleId: String(claimed._id),
        sampleNumber: claimed.number,
        tube: claimed.tube,
        tests,
        // When the transport clock escalates if the sample has not reached the lab.
        receiveBy: new Date((claimed.collectedRealAt ?? new Date()).getTime() + TRANSPORT_MINUTES[request.priority] * MIN_MS),
      },
      dedupeKey: `lab.collected:${claimed._id}`,
    });

    const fresh = await this.requests.findById(request._id).exec();
    if (fresh && !(await this.samples.exists({ request: fresh._id, status: 'waiting' }).exec())) {
      await this.orders.announceDone(fresh._id as Types.ObjectId, 'lab.collection-done');
    }
  }

  // ---------- receiving ----------

  async receive(actor: Actor, sampleId: string): Promise<void> {
    const sample = await this.sampleById(sampleId);
    const notCollected = () => new ConflictException("This sample hasn't been collected, or was already received.");
    if (sample.status !== 'collected') throw notCollected();
    const claimed = await this.samples
      .findOneAndUpdate({ _id: sample._id, status: 'collected' }, { $set: { status: 'received', received: { by: actor.name, at: clinicNow() }, receivedRealAt: new Date() } }, { new: true })
      .exec();
    if (!claimed) throw notCollected();
    await this.lines.updateMany({ _id: { $in: claimed.lines }, status: 'collected' }, { $set: { status: 'received' } }).exec();

    const request = await this.requests.findById(claimed.request).exec();
    if (!request) throw new NotFoundException('Lab request not found');
    const receivedAt = new Date();
    const first = await this.requests.findOneAndUpdate({ _id: request._id, firstReceivedAt: { $exists: false } }, { $set: { firstReceivedAt: receivedAt } }).exec();
    const open = await this.lines.find({ request: request._id, status: { $nin: CLOSED_LINE } }).sort({ _id: 1 }).select('test tatDueAt').lean<{ test: string; tatDueAt: Date }[]>().exec();
    const tatDueAt = open.length ? new Date(Math.min(...open.map((l) => l.tatDueAt.getTime()))) : new Date();
    const firstReceivedAt = first ? receivedAt : request.firstReceivedAt;
    const escalate = escalateAt({ createdAt: (request as unknown as { createdAt?: Date }).createdAt, scheduledFor: request.scheduledFor, firstReceivedAt }, open) ?? tatDueAt;
    await this.messages.send({
      case: String(request.case),
      from: 'lab',
      to: ['coordinator'],
      type: 'lab.received',
      priority: CASE_PRIORITY[request.priority],
      summary: cut(`${request.number}: ${claimed.number} received (${TUBE_LABEL[claimed.tube]})`),
      payload: { requestId: String(request._id), requestNumber: request.number, sampleId: String(claimed._id), firstReceive: !!first, tests: open.map((l) => l.test), tatDueAt, escalateAt: escalate },
      dedupeKey: `lab.received:${claimed._id}`,
    });
  }

  // ---------- rejecting ----------

  async reject(actor: Actor, sampleId: string, reason: string, note?: string): Promise<void> {
    if (!(REJECT_REASONS as readonly string[]).includes(reason)) throw new BadRequestException(`Reason must be one of: ${REJECT_REASONS.join(', ')}`);
    const why = text(note);
    if (reason === 'other' && !why) throw new BadRequestException('Say what was wrong with the sample');
    const sample = await this.sampleById(sampleId);
    const cannot = () => new ConflictException('Only a collected or received sample can be rejected.');
    if (sample.status !== 'collected' && sample.status !== 'received') throw cannot();
    const redoable = await this.lines.exists({ _id: { $in: sample.lines }, status: { $in: ['collected', 'received'] } }).exec();
    if (!redoable) throw new ConflictException('Nothing left to recollect on this sample.');
    const claimed = await this.samples
      .findOneAndUpdate(
        { _id: sample._id, status: { $in: ['collected', 'received'] } },
        { $set: { status: 'rejected', rejected: { by: actor.name, reason, note: why, at: clinicNow() } } },
        { new: true },
      )
      .exec();
    if (!claimed) throw cannot();

    const request = await this.requests.findById(claimed.request).exec();
    if (!request) throw new NotFoundException('Lab request not found');
    const redo = await this.lines.find({ _id: { $in: claimed.lines }, status: { $in: ['collected', 'received'] } }).sort({ _id: 1 }).exec();
    const recollectBy = new Date(Date.now() + COLLECT_MINUTES[request.priority] * MIN_MS);
    const replacement = await this.samples.create({
      number: await this.orders.nextSampleNumber(),
      request: request._id,
      tube: claimed.tube,
      lines: redo.map((l) => l._id),
      status: 'waiting',
      collectBy: recollectBy,
      replaces: claimed._id,
    });
    // Only lines still waiting on this sample go back to "ordered": one cancelled meanwhile stays cancelled.
    await this.lines.updateMany({ _id: { $in: redo.map((l) => l._id) }, status: { $in: ['collected', 'received'] } }, { $set: { status: 'ordered' } }).exec();
    // Collection is open again: the next full collection says "done" again and stops the recollect clock.
    await this.requests.updateOne({ _id: request._id }, { $unset: { collectionDoneAt: '' } }).exec();
    await this.messages.send({
      case: String(request.case),
      from: 'lab',
      to: ['coordinator'],
      type: 'lab.rejected',
      priority: CASE_PRIORITY[request.priority],
      summary: cut(`${request.number}: ${claimed.number} rejected (${reason}), recollect as ${replacement.number}`),
      payload: {
        requestId: String(request._id),
        requestNumber: request.number,
        sampleId: String(claimed._id),
        newSampleId: String(replacement._id),
        reason,
        tests: redo.map((l) => l.test),
        recollectBy,
      },
      dedupeKey: `lab.rejected:${claimed._id}`,
    });
  }

  // ---------- the collection list ----------

  async collectionList(area?: LabArea): Promise<CollectionItem[]> {
    const waiting = await this.samples.find({ status: 'waiting' }).sort({ _id: 1 }).exec();
    if (!waiting.length) return [];
    const requests = await this.requests.find({ _id: { $in: [...new Set(waiting.map((s) => String(s.request)))] }, doneAt: { $exists: false } }).exec();
    const byId = new Map(requests.map((r) => [String(r._id), r]));
    const lines = await this.lines.find({ _id: { $in: waiting.flatMap((s) => s.lines) } }).exec();
    const lineById = new Map(lines.map((l) => [String(l._id), l]));
    const where = new Map<string, { area: LabArea; ward?: string }>();
    const now = Date.now();
    const out: CollectionItem[] = [];
    for (const s of waiting) {
      const r = byId.get(String(s.request));
      if (!r) continue;
      const key = String(r.case);
      if (!where.has(key)) where.set(key, await this.orders.location(key));
      const location = where.get(key)!;
      if (area && location.area !== area) continue;
      const tests = s.lines.map((id) => lineById.get(String(id))?.test).filter((t): t is string => !!t);
      out.push({
        sampleId: String(s._id),
        sampleNumber: s.number,
        tube: s.tube,
        tubeLabel: TUBE_LABEL[s.tube],
        tests: tests.map((t) => testByKey(t)?.label ?? t),
        requestId: String(r._id),
        requestNumber: r.number,
        priority: r.priority,
        patientName: r.patientName,
        patientUhid: r.patientUhid,
        location,
        collectBy: s.collectBy.toISOString(),
        overdue: s.collectBy.getTime() < now,
        scheduledFor: r.scheduledFor ? r.scheduledFor.toISOString() : null,
        notBefore: r.scheduledFor ? new Date(r.scheduledFor.getTime() - REPEAT_EARLY_MINUTES * MIN_MS).toISOString() : null,
      });
    }
    return out.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.collectBy.localeCompare(b.collectBy));
  }

  // ---------- helpers ----------

  private async sampleById(id: string): Promise<LabSampleDocument> {
    const s = isValidObjectId(id) ? await this.samples.findById(id).exec() : null;
    if (!s) throw new NotFoundException('Sample not found');
    return s;
  }

  // ---------- the bench worklist ----------

  async worklist(): Promise<Worklist> {
    const [collected, received, awaiting] = await Promise.all([
      this.samples.find({ status: 'collected' }).sort({ _id: 1 }).limit(WORKLIST_MAX).exec(),
      this.lines.find({ status: 'received' }).sort({ _id: 1 }).limit(WORKLIST_MAX).exec(),
      this.lines.find({ status: 'awaiting-validation' }).sort({ _id: 1 }).limit(WORKLIST_MAX).exec(),
    ]);
    const lineIds = collected.flatMap((s) => s.lines);
    const sampleLines = lineIds.length ? await this.lines.find({ _id: { $in: lineIds } }).select('test').lean<{ _id: Types.ObjectId; test: string }[]>().exec() : [];
    const testOf = new Map(sampleLines.map((l) => [String(l._id), l.test]));
    const requestIds = [...new Set([...collected.map((s) => String(s.request)), ...received.map((l) => String(l.request)), ...awaiting.map((l) => String(l.request))])];
    const requests = requestIds.length ? await this.requests.find({ _id: { $in: requestIds } }).exec() : [];
    const byId = new Map(requests.map((r) => [String(r._id), r]));
    const iso = (d?: Date | null) => (d ? new Date(d).toISOString() : null);

    const toReceive: WorklistSample[] = [];
    for (const s of collected) {
      const r = byId.get(String(s.request));
      if (!r) continue;
      toReceive.push({
        sampleId: String(s._id),
        sampleNumber: s.number,
        tube: s.tube,
        tubeLabel: TUBE_LABEL[s.tube],
        tests: s.lines.map((id) => testOf.get(String(id))).filter((t): t is string => !!t).map((t) => testByKey(t)?.label ?? t),
        requestId: String(r._id),
        requestNumber: r.number,
        priority: r.priority,
        patientName: r.patientName,
        patientUhid: r.patientUhid,
        collectedAt: iso(s.collected?.at),
        collectedBy: s.collected?.by ?? null,
      });
    }
    toReceive.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);

    const lineView = (l: LabLineDocument): WorklistLine | null => {
      const r = byId.get(String(l.request));
      if (!r) return null;
      const critical = (l.results ?? []).some((x) => x.critical);
      return {
        lineId: String(l._id),
        test: l.test,
        label: testByKey(l.test)?.label ?? l.test,
        requestId: String(r._id),
        requestNumber: r.number,
        priority: r.priority,
        patientName: r.patientName,
        patientUhid: r.patientUhid,
        tatDueAt: iso(l.tatDueAt)!,
        results: l.results ?? [],
        critical,
        enteredBy: l.enteredBy ? { id: l.enteredBy.id, name: l.enteredBy.name } : null,
        enteredAt: iso(l.enteredAt),
        validatedBy: l.validatedBy ? { id: l.validatedBy.id, name: l.validatedBy.name } : null,
        releasedRealAt: iso(l.releasedRealAt),
        lastReleasedRealAt: iso(l.lastReleasedRealAt),
        version: l.version ?? 0,
        sentBack: l.sentBack ? { by: l.sentBack.by, reason: l.sentBack.reason, at: iso(l.sentBack.at)! } : null,
        amendment: amendmentOf(l),
      };
    };
    const order = (a: WorklistLine, b: WorklistLine) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.tatDueAt.localeCompare(b.tatDueAt);
    const received_ = received.map(lineView).filter((v): v is WorklistLine => !!v);
    const toValidate = awaiting.map(lineView).filter((v): v is WorklistLine => !!v);
    toValidate.sort((a, b) => Number(b.critical) - Number(a.critical) || order(a, b));
    return {
      toReceive,
      toEnter: received_.filter((v) => !v.sentBack).sort(order),
      toValidate,
      sentBack: received_.filter((v) => !!v.sentBack).sort(order),
    };
  }
}
