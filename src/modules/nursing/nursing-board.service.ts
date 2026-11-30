import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LabRequest, LabRequestDocument } from '../lab/schemas/lab-request.schema';
import { LabSample, LabSampleDocument } from '../lab/schemas/lab-sample.schema';
import { LabLine, LabLineDocument } from '../lab/schemas/lab-line.schema';
import { testByKey, TUBE_LABEL } from '../lab/lab-catalogue';
import { TaskAlertItem, TaskAlertDocument } from '../tasks-alerts/schemas/task-alert.schema';
import { displayDateTime, isoDate } from '../../common/utils/clinic-time';
import { NursingNote, NursingNoteDocument, ShiftHandover, ShiftHandoverDocument } from './schemas/nursing.schemas';
import { earlyWarning, nextShift, queueBucket, QueueBucket, shiftOf } from './nursing-rules';
import { NursingContextService, WardPatient } from './nursing-context.service';
import { actorOf, DoseRow, NursingRecordsService, startOfDay, WardTask } from './nursing-records.service';
import { NursingSuppliesService } from './nursing-supplies.service';
import { HandoverCompleteDto, HandoverSaveDto } from './dto/nursing.dto';

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });

@Injectable()
export class NursingBoardService {
  constructor(
    private readonly ctx: NursingContextService,
    private readonly records: NursingRecordsService,
    private readonly supplies: NursingSuppliesService,
    @InjectModel(LabRequest.name) private readonly labRequests: Model<LabRequestDocument>,
    @InjectModel(LabSample.name) private readonly labSamples: Model<LabSampleDocument>,
    @InjectModel(LabLine.name) private readonly labLines: Model<LabLineDocument>,
    @InjectModel(TaskAlertItem.name) private readonly alerts: Model<TaskAlertDocument>,
    @InjectModel(NursingNote.name) private readonly notes: Model<NursingNoteDocument>,
    @InjectModel(ShiftHandover.name) private readonly handovers: Model<ShiftHandoverDocument>,
  ) {}

  /** Everything one load of a nurse screen needs: the patients, their tasks and the day's doses. */
  private async load(wardCode?: string, now = new Date()) {
    const patients = await this.ctx.wardPatients(wardCode, now);
    const mar = await this.records.marDay(wardCode, now, patients);
    const tasks = await this.records.taskList(wardCode, now, patients, mar);
    return { patients, mar, tasks };
  }

  private nextTaskOf(tasks: WardTask[], uhid: string) {
    const open = tasks.filter((t) => t.uhid === uhid && (t.status === 'pending' || t.status === 'in-progress'));
    open.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    return open[0] ?? null;
  }

  // ---------- my patients ----------

  async patients(wardCode?: string, now = new Date()) {
    const { patients, tasks } = await this.load(wardCode, now);
    const labs = await this.labStatusByPatient(patients.map((p) => p.uhid));
    const rows = patients.map((p) => {
      const next = this.nextTaskOf(tasks, p.uhid);
      const lab = labs.get(p.uhid);
      const label =
        p.status === 'critical'
          ? 'Critical'
          : p.status === 'watch'
            ? 'Watch'
            : lab?.awaitingResult
              ? 'Investigations'
              : Date.now() - new Date(p.admittedAt).getTime() < 6 * 3600_000
                ? 'New admission'
                : 'Stable';
      return {
        ...this.patientCard(p),
        statusLabel: label,
        nextTask: next ? { title: next.title, detail: next.detail, dueAt: next.dueAt, timing: next.timing, source: next.source } : null,
        openTasks: tasks.filter((t) => t.uhid === p.uhid && (t.status === 'pending' || t.status === 'in-progress')).length,
      };
    });
    return {
      patients: rows,
      counts: {
        total: rows.length,
        stable: rows.filter((r) => r.status === 'stable').length,
        watch: rows.filter((r) => r.status === 'watch').length,
        critical: rows.filter((r) => r.status === 'critical').length,
      },
    };
  }

  private patientCard(p: WardPatient) {
    return {
      uhid: p.uhid,
      patientId: p.patientId,
      admissionId: p.admissionId,
      name: p.name,
      age: p.age,
      gender: p.gender,
      avatar: p.avatar,
      bloodGroup: p.bloodGroup,
      allergies: p.allergies,
      conditions: p.conditions,
      bedLabel: p.bedLabel,
      bedShort: p.bedShort,
      wardCode: p.wardCode,
      wardName: p.wardName,
      doctor: p.doctor,
      department: p.department,
      reason: p.reason,
      admittedAt: p.admittedAt,
      expectedStayDays: p.expectedStayDays,
      status: p.status,
      score: p.warning?.score ?? null,
      flags: p.flags.map((f) => f.text),
      latest: p.latest,
      vitalsDueAt: p.vitalsDueAt,
    };
  }

  /** One patient's side panel: who they are, vitals trend, the day's doses, open tasks, notes and fluids. */
  async patientDetail(uhid: string, now = new Date()) {
    const p = await this.ctx.wardPatient(uhid);
    if (!p) throw new NotFoundException('This patient is not in a ward bed now.');
    const [trend, mar, io, notes] = await Promise.all([
      this.ctx.vitalsSince(uhid, new Date(now.getTime() - 48 * 3600_000), 24),
      this.records.marDay(undefined, now, [p]),
      this.records.ioToday(uhid, now),
      this.notes.find({ uhid }).sort({ at: -1 }).limit(5).lean(),
    ]);
    const tasks = await this.records.taskList(undefined, now, [p], mar);
    return {
      patient: this.patientCard(p),
      trend,
      doses: mar,
      tasks: tasks.filter((t) => t.status === 'pending' || t.status === 'in-progress'),
      io,
      notes: notes.map((n) => ({ id: String(n._id), type: n.type, text: n.text, by: n.by.name, at: new Date(n.at).toISOString(), important: n.important })),
    };
  }

  // ---------- vitals ----------

  async vitalsBoard(wardCode: string | undefined, hours: number, now = new Date()) {
    const patients = await this.ctx.wardPatients(wardCode, now);
    const since = new Date(now.getTime() - hours * 3600_000);
    const series = await this.ctx.vitalsSinceMany(patients.map((p) => p.uhid), since);
    // The reading before the window too, so a change shows against it.
    const longer = await this.ctx.vitalsSinceMany(patients.map((p) => p.uhid), new Date(now.getTime() - 7 * 24 * 3600_000));
    const rows = patients.map((p) => {
      const all = longer.get(p.uhid) ?? [];
      const prev = all.length >= 2 ? all[all.length - 2] : null;
      return {
        ...this.patientCard(p),
        previous: prev,
        series: series.get(p.uhid) ?? [],
        overdue: new Date(p.vitalsDueAt).getTime() < now.getTime(),
      };
    });
    const alerts = rows
      .flatMap((r) =>
        r.latest
          ? r.flags.map((text) => ({ uhid: r.uhid, name: r.name, bedShort: r.bedShort, text, at: r.latest!.at, status: r.status }))
          : [],
      )
      .sort((a, b) => b.at.localeCompare(a.at));
    const order = { critical: 0, watch: 1, stable: 2 } as const;
    rows.sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));
    return {
      rows,
      alerts,
      counts: {
        monitored: rows.length,
        alerts: rows.filter((r) => r.status === 'critical').length,
        watch: rows.filter((r) => r.status === 'watch').length,
        stable: rows.filter((r) => r.status === 'stable').length,
        overdue: rows.filter((r) => r.overdue).length,
      },
    };
  }

  // ---------- tasks and the priority queue ----------

  async tasks(wardCode?: string, now = new Date()) {
    const { patients, tasks } = await this.load(wardCode, now);
    const done = await this.records.completedToday(patients.map((p) => p.uhid), now);
    const open = tasks.filter((t) => t.status === 'pending' || t.status === 'in-progress');
    return {
      tasks,
      counts: {
        total: open.length + done.total,
        completed: done.total,
        completedBreakdown: done,
        pending: open.filter((t) => t.timing !== 'overdue').length,
        overdue: open.filter((t) => t.timing === 'overdue').length,
      },
    };
  }

  /** The queue: every open item ranked, in the four buckets, with patient requests and critical vitals on top. */
  async priority(wardCode?: string, now = new Date()) {
    const { patients, tasks } = await this.load(wardCode, now);
    const reqs = await this.records.requestList(wardCode, now);
    const done = await this.records.completedToday(patients.map((p) => p.uhid), now);
    type Item = WardTask & { bucket: QueueBucket; reason: string };
    const items: Item[] = [];
    for (const t of tasks) {
      if (t.status !== 'pending' && t.status !== 'in-progress') continue;
      const p = patients.find((x) => x.uhid === t.uhid);
      // A critical patient's vitals are immediate whenever they fall due.
      const priority = t.source === 'vitals' && p?.status === 'critical' ? 'urgent' : t.priority;
      const bucket = queueBucket(priority, t.timing);
      if (!bucket) continue;
      const reason =
        t.source === 'vitals' && p?.flags.length ? p.flags[0].text : t.source === 'dose' && t.timing === 'overdue' ? 'Dose overdue' : t.priority === 'urgent' ? 'Urgent' : '';
      items.push({ ...t, priority, bucket, reason });
    }
    for (const r of reqs.requests) {
      if (r.status === 'resolved') continue;
      const p = patients.find((x) => x.uhid === r.uhid);
      if (!p) continue;
      const mins = (now.getTime() - new Date(r.raisedAt).getTime()) / 60_000;
      const priority = r.priority as WardTask['priority'];
      const bucket: QueueBucket = priority === 'urgent' || mins > 15 ? 'immediate' : priority === 'high' ? 'due-soon' : 'upcoming';
      items.push({
        id: `request:${r.id}`,
        source: 'task',
        uhid: r.uhid,
        patientName: r.patientName,
        bedShort: r.bedShort,
        wardCode: p.wardCode,
        age: p.age,
        gender: p.gender,
        kind: 'request',
        title: r.typeLabel,
        detail: r.note || `Patient request · ${r.status === 'in-progress' ? `${r.assignedTo} attending` : 'waiting'}`,
        priority,
        dueAt: r.raisedAt,
        timing: mins > 5 ? 'overdue' : 'due-now',
        status: r.status === 'in-progress' ? 'in-progress' : 'pending',
        notes: '',
        action: 'complete',
        bucket,
        reason: `Waiting ${Math.round(mins)} min`,
      });
    }
    const rank: Record<QueueBucket, number> = { immediate: 0, overdue: 1, 'due-soon': 2, upcoming: 3 };
    const prank = { urgent: 0, high: 1, normal: 2, low: 3 } as const;
    items.sort((a, b) => rank[a.bucket] - rank[b.bucket] || prank[a.priority] - prank[b.priority] || a.dueAt.localeCompare(b.dueAt));
    return {
      items,
      counts: {
        immediate: items.filter((i) => i.bucket === 'immediate').length,
        overdue: items.filter((i) => i.bucket === 'overdue').length,
        dueSoon: items.filter((i) => i.bucket === 'due-soon').length,
        upcoming: items.filter((i) => i.bucket === 'upcoming').length,
        completedToday: done.total,
      },
    };
  }

  // ---------- the MAR page ----------

  async mar(wardCode?: string, now = new Date()) {
    const patients = await this.ctx.wardPatients(wardCode, now);
    const doses = await this.records.marDay(wardCode, now, patients);
    const planned = doses.filter((d) => !d.sos);
    return {
      doses,
      counts: {
        today: planned.length,
        given: planned.filter((d) => d.state === 'given').length,
        pending: planned.filter((d) => ['due', 'pending', 'upcoming'].includes(d.state)).length,
        overdue: planned.filter((d) => d.state === 'overdue').length,
        notGiven: planned.filter((d) => d.state === 'skipped' || d.state === 'held').length,
        allergyBlocks: doses.filter((d) => d.allergyClash).length,
      },
    };
  }

  // ---------- the lab tracker ----------

  private async labStatusByPatient(uhids: string[]) {
    const out = new Map<string, { awaitingResult: number }>();
    if (!uhids.length) return out;
    const reqs = await this.labRequests.find({ patientUhid: { $in: uhids }, doneAt: { $exists: false } }, { _id: 1, patientUhid: 1 }).lean();
    for (const r of reqs) out.set(r.patientUhid, { awaitingResult: (out.get(r.patientUhid)?.awaitingResult ?? 0) + 1 });
    return out;
  }

  async lab(wardCode?: string, now = new Date()) {
    const patients = await this.ctx.wardPatients(wardCode, now);
    const byUhid = new Map(patients.map((p) => [p.uhid, p]));
    const dayStart = startOfDay(now);
    const reqs = await this.labRequests
      .find({ patientUhid: { $in: [...byUhid.keys()] }, $or: [{ doneAt: { $exists: false } }, { doneAt: { $gte: new Date(dayStart.getTime() - 24 * 3600_000) } }] })
      .sort({ orderedAt: -1 })
      .lean();
    const reqIds = reqs.map((r) => r._id);
    const [lines, samples] = await Promise.all([
      this.labLines.find({ request: { $in: reqIds } }).lean(),
      this.labSamples.find({ request: { $in: reqIds } }).sort({ createdAt: -1 }).lean(),
    ]);
    const reqById = new Map(reqs.map((r) => [String(r._id), r]));
    const rows = lines
      .filter((l) => l.status !== 'cancelled')
      .map((l) => {
        const r = reqById.get(String(l.request))!;
        const p = byUhid.get(r.patientUhid)!;
        const sample = samples.find((s) => s.lines.some((id) => String(id) === String(l._id)) && s.status !== 'rejected' && s.status !== 'cancelled');
        const test = testByKey(l.test);
        const stage =
          l.status === 'released'
            ? 'completed'
            : l.status === 'received' || l.status === 'awaiting-validation'
              ? 'processing'
              : l.status === 'collected'
                ? 'collected'
                : r.scheduledFor && new Date(r.scheduledFor) > now
                  ? 'scheduled'
                  : 'pending';
        const collectBy = sample?.collectBy ?? r.collectBy;
        const delayed =
          stage !== 'completed' &&
          (now.getTime() > new Date(l.tatDueAt).getTime() || (stage === 'pending' && now.getTime() > new Date(collectBy).getTime()));
        const steps = [
          { key: 'order', label: 'Order', at: new Date(r.orderedAt).toISOString(), done: true },
          { key: 'sample', label: 'Sample', at: sample?.collected?.at ? new Date(sample.collected.at).toISOString() : null, done: !!sample?.collected?.at },
          { key: 'processing', label: 'Processing', at: sample?.received?.at ? new Date(sample.received.at).toISOString() : null, done: ['processing', 'completed'].includes(stage) },
          { key: 'result', label: 'Result', at: l.releasedAt ? new Date(l.releasedAt).toISOString() : null, done: stage === 'completed' },
        ];
        const events = [
          { at: new Date(r.orderedAt).toISOString(), text: `Ordered by ${r.orderedBy?.name ?? 'doctor'}` },
          sample?.collected?.at && { at: new Date(sample.collected.at).toISOString(), text: `Sample collected by ${sample.collected.by}` },
          sample?.received?.at && { at: new Date(sample.received.at).toISOString(), text: `Received in lab by ${sample.received.by}` },
          l.enteredAt && { at: new Date(l.enteredAt).toISOString(), text: `Result entered${l.enteredBy?.name ? ` by ${l.enteredBy.name}` : ''}` },
          l.releasedAt && { at: new Date(l.releasedAt).toISOString(), text: `Result released${l.validatedBy?.name ? `, validated by ${l.validatedBy.name}` : ''}` },
          l.delayReason?.reason && { at: new Date(l.delayReason.at as any).toISOString(), text: `Delay: ${l.delayReason.reason}${l.delayReason.note ? ` (${l.delayReason.note})` : ''}` },
        ].filter(Boolean) as { at: string; text: string }[];
        return {
          lineId: String(l._id),
          requestId: String(r._id),
          requestNumber: r.number,
          uhid: r.patientUhid,
          patientName: r.patientName,
          age: p.age,
          gender: p.gender,
          bedShort: p.bedShort,
          wardName: p.wardName,
          test: test?.label ?? l.test,
          category: test?.category ?? '',
          priority: r.priority,
          orderedBy: r.orderedBy?.name ?? '',
          orderedAt: new Date(r.orderedAt).toISOString(),
          sampleNumber: sample?.number ?? null,
          sampleStatus: sample?.status ?? null,
          tube: sample ? TUBE_LABEL[sample.tube] ?? sample.tube : null,
          sampleTime: (sample?.collected?.at ? new Date(sample.collected.at) : new Date(collectBy)).toISOString(),
          sampleTimeKind: sample?.collected?.at ? 'collected' : 'due',
          tatDueAt: new Date(l.tatDueAt).toISOString(),
          stage,
          delayed,
          critical: !!l.critical?.active,
          results:
            stage === 'completed'
              ? l.results.map((x) => ({ param: x.param, value: String(x.value), unit: x.unit, flag: x.flag, critical: x.critical }))
              : [],
          steps,
          events: events.sort((a, b) => a.at.localeCompare(b.at)),
        };
      });
    const prank: Record<string, number> = { stat: 0, urgent: 1, routine: 2 };
    const srank: Record<string, number> = { pending: 0, collected: 1, processing: 2, scheduled: 3, completed: 4 };
    rows.sort((a, b) => Number(b.delayed) - Number(a.delayed) || srank[a.stage] - srank[b.stage] || prank[a.priority] - prank[b.priority] || b.orderedAt.localeCompare(a.orderedAt));
    return {
      rows,
      counts: {
        total: rows.length,
        pending: rows.filter((r) => r.stage !== 'completed').length,
        completed: rows.filter((r) => r.stage === 'completed').length,
        delayed: rows.filter((r) => r.delayed).length,
      },
    };
  }

  /** Asks the lab about one test: a Lab alert on Tasks & Alerts, once an hour per test at most. */
  async notifyLab(user: any, lineId: string, note: string | undefined, now = new Date()) {
    const line = await this.labLines.findById(lineId).lean();
    if (!line) throw new NotFoundException('That test no longer exists.');
    const req = await this.labRequests.findById(line.request).lean();
    if (!req) throw new NotFoundException('That request no longer exists.');
    const label = testByKey(line.test)?.label ?? line.test;
    const recent = await this.alerts.findOne({ uhid: req.patientUhid, type: 'Lab Alert', title: { $regex: `^Ward asks: ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` }, createdAt: { $gte: new Date(now.getTime() - 3600_000) } }).lean();
    if (recent) throw new ConflictException('The lab was asked about this test less than an hour ago.');
    await this.alerts.create({
      title: `Ward asks: ${label} for ${req.patientName}`,
      subtitle: `${req.number} · ${note || 'Please share the status'} — ${user?.name ?? 'Ward nurse'}`,
      patientName: req.patientName,
      uhid: req.patientUhid,
      type: 'Lab Alert',
      priority: req.priority === 'routine' ? 'Medium' : 'High',
      category: 'Lab',
      status: 'Pending',
      dueDateTime: displayDateTime(now),
    });
    return { ok: true };
  }

  // ---------- shift handover ----------

  private handoverKey(shiftStart: Date, shift: string, ward: string) {
    return `${isoDate(shiftStart)}:${shift}:${ward || 'ALL'}`;
  }

  async handover(wardCode?: string, now = new Date()) {
    const shift = shiftOf(now);
    const next = nextShift(shift);
    const { patients, tasks } = await this.load(wardCode, now);
    const key = this.handoverKey(shift.start, shift.key, wardCode ?? '');
    const saved = await this.handovers.findOne({ key }).lean();
    const since = shift.start;
    const [shiftNotes, reqs, io, labs] = await Promise.all([
      this.notes.find({ uhid: { $in: patients.map((p) => p.uhid) }, at: { $gte: since } }).sort({ at: -1 }).lean(),
      this.records.requestList(wardCode, now),
      Promise.all(patients.map((p) => this.records.ioToday(p.uhid, now))),
      this.lab(wardCode, now),
    ]);
    const mar = await this.records.marDay(wardCode, now, patients);
    const open = tasks.filter((t) => t.status === 'pending' || t.status === 'in-progress');

    const rows = patients.map((p, i) => {
      const points: string[] = [];
      if (p.latest) {
        const v = p.latest;
        if (p.flags.length) points.push(...p.flags.slice(0, 2).map((f) => f.text));
        else points.push(`Vitals stable (BP ${v.bpSystolic}/${v.bpDiastolic}, HR ${v.heartRate}${v.spo2 ? `, SpO₂ ${v.spo2}%` : ''})`);
      } else points.push('No vitals recorded yet');
      const given = mar.filter((d) => d.uhid === p.uhid && d.recorded && new Date(d.recorded.at) >= since);
      if (given.length) points.push(`${given.filter((d) => d.state === 'given').map((d) => d.medicine).join(', ') || 'Doses'} given this shift`);
      const nextDose = mar.find((d) => d.uhid === p.uhid && d.slot && ['due', 'pending', 'upcoming', 'overdue'].includes(d.state));
      if (nextDose) points.push(`${nextDose.state === 'overdue' ? 'Overdue' : 'Next'} med: ${nextDose.medicine} ${hhmm(nextDose.slot!)}`);
      const pendingLab = labs.rows.filter((l) => l.uhid === p.uhid && l.stage !== 'completed');
      if (pendingLab.length) points.push(`Awaiting: ${pendingLab.map((l) => l.test).slice(0, 2).join(', ')}`);
      const bal = io[i];
      if (bal.intake || bal.output) points.push(`I/O ${bal.intake}/${bal.output} ml (${bal.balance >= 0 ? '+' : ''}${bal.balance})`);
      const lastNote = shiftNotes.find((n) => n.uhid === p.uhid);
      if (lastNote) points.push(`Note: ${lastNote.text.slice(0, 80)}${lastNote.text.length > 80 ? '…' : ''}`);
      const label = p.status === 'critical' ? 'Critical' : p.status === 'watch' ? 'Watch' : Date.now() - new Date(p.admittedAt).getTime() < 8 * 3600_000 ? 'New' : 'Stable';
      return {
        uhid: p.uhid,
        name: p.name,
        age: p.age,
        gender: p.gender,
        bedShort: p.bedShort,
        wardName: p.wardName,
        status: p.status,
        statusLabel: label,
        points: points.slice(0, 4),
        openTasks: open.filter((t) => t.uhid === p.uhid).length,
        reviewed: saved?.reviewed?.includes(p.uhid) ?? false,
      };
    });
    const order = { critical: 0, watch: 1, stable: 2 } as const;
    rows.sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));
    const alerts = patients.filter((p) => p.status !== 'stable' && p.latest).map((p) => ({ uhid: p.uhid, name: p.name, text: p.flags[0]?.text ?? 'Watch', at: p.latest!.at }));
    const admittedThisShift = patients.filter((p) => new Date(p.admittedAt) >= since);
    const updates = [
      ...admittedThisShift.map((p) => ({ at: p.admittedAt, text: `${p.name} admitted to ${p.bedShort}` })),
      ...shiftNotes.slice(0, 8).map((n) => ({ at: new Date(n.at).toISOString(), text: `${n.patientName}: ${n.text.slice(0, 90)}` })),
      ...reqs.requests.filter((r) => new Date(r.raisedAt) >= since).map((r) => ({ at: r.raisedAt, text: `${r.patientName}: ${r.typeLabel} (${r.status})` })),
    ].sort((a, b) => b.at.localeCompare(a.at));

    const suggestedActions = [
      ...patients.filter((p) => p.status !== 'stable').map((p) => `Recheck vitals – ${p.name} (${p.flags[0]?.text ?? 'watch'})`),
      ...open.filter((t) => t.timing === 'overdue').slice(0, 5).map((t) => `${t.title} – ${t.patientName}`),
      ...labs.rows.filter((l) => l.stage !== 'completed').slice(0, 4).map((l) => `Follow ${l.test} – ${l.patientName}`),
    ];
    const reviewedCount = rows.filter((r) => r.reviewed).length;
    return {
      shift: { key: shift.key, label: shift.label, hours: shift.hours, start: shift.start.toISOString(), end: shift.end.toISOString() },
      next: { key: next.key, label: next.label, hours: next.hours },
      ward: wardCode ?? '',
      rows,
      pendingTasks: open.map((t) => ({ id: t.id, title: t.title, detail: t.detail, patientName: t.patientName, bedShort: t.bedShort, dueAt: t.dueAt, timing: t.timing, priority: t.priority })),
      alerts,
      updates: updates.slice(0, 12),
      highlights: {
        admissions: admittedThisShift.length,
        dosesGiven: mar.filter((d) => d.recorded?.outcome === 'given' && new Date(d.recorded.at) >= since).length,
        notes: shiftNotes.length,
        requestsResolved: reqs.requests.filter((r) => r.resolvedAt && new Date(r.resolvedAt) >= since).length,
        closeMonitoring: patients.filter((p) => p.status !== 'stable').length,
      },
      counts: { patients: rows.length, pendingTasks: open.length, critical: patients.filter((p) => p.status === 'critical').length, alerts: alerts.length },
      suggestedActions,
      draft: {
        status: saved?.status ?? 'draft',
        summary: saved?.summary ?? '',
        actions: saved?.actions ?? [],
        questions: saved?.questions ?? [],
        reviewed: saved?.reviewed ?? [],
        givenBy: saved?.givenBy?.name ?? null,
        receivedBy: saved?.receivedBy ?? '',
        completedAt: saved?.completedAt ? new Date(saved.completedAt).toISOString() : null,
        updatedAt: (saved as any)?.updatedAt ? new Date((saved as any).updatedAt).toISOString() : null,
      },
      progress: rows.length ? Math.round((reviewedCount / rows.length) * 100) : 0,
    };
  }

  async saveHandover(user: any, dto: HandoverSaveDto, now = new Date()) {
    const shift = shiftOf(now);
    const key = this.handoverKey(shift.start, shift.key, dto.ward ?? '');
    const existing = await this.handovers.findOne({ key }).lean();
    if (existing?.status === 'completed') throw new ConflictException(`This shift was handed over at ${hhmm(new Date(existing.completedAt!).toISOString())}.`);
    const set: Record<string, unknown> = { shift: shift.key, ward: dto.ward ?? '', shiftStart: shift.start, givenBy: actorOf(user) };
    if (dto.summary !== undefined) set.summary = dto.summary;
    if (dto.actions) set.actions = dto.actions;
    if (dto.questions) set.questions = dto.questions;
    if (dto.reviewed) set.reviewed = [...new Set(dto.reviewed)];
    await this.handovers.updateOne({ key }, { $set: set, $setOnInsert: { key, status: 'draft' } }, { upsert: true });
    return this.handover(dto.ward, now);
  }

  async completeHandover(user: any, dto: HandoverCompleteDto, now = new Date()) {
    const board = await this.handover(dto.ward, now);
    if (board.draft.status === 'completed') throw new ConflictException('This shift is already handed over.');
    const unreviewed = board.rows.filter((r) => !r.reviewed && r.status !== 'stable');
    if (unreviewed.length) {
      throw new ConflictException(`Go through ${unreviewed.map((r) => r.name).join(', ')} with the next shift first (${unreviewed[0].status}).`);
    }
    if (!board.draft.summary.trim()) throw new ConflictException('Write the handover summary first.');
    const shift = shiftOf(now);
    const key = this.handoverKey(shift.start, shift.key, dto.ward ?? '');
    await this.handovers.updateOne(
      { key },
      {
        $set: {
          status: 'completed',
          completedAt: now,
          receivedBy: dto.receivedBy,
          givenBy: actorOf(user),
          snapshot: { rows: board.rows, pendingTasks: board.pendingTasks, alerts: board.alerts, highlights: board.highlights },
        },
      },
    );
    return this.handover(dto.ward, now);
  }

  async handoverHistory(wardCode?: string) {
    const rows = await this.handovers.find({ status: 'completed', ...(wardCode ? { ward: wardCode } : {}) }).sort({ completedAt: -1 }).limit(20).lean();
    return rows.map((h) => ({
      key: h.key,
      shift: h.shift,
      ward: h.ward,
      shiftStart: new Date(h.shiftStart).toISOString(),
      givenBy: h.givenBy?.name ?? '',
      receivedBy: h.receivedBy,
      completedAt: h.completedAt ? new Date(h.completedAt).toISOString() : null,
      summary: h.summary,
      patients: (h.snapshot as any)?.rows?.length ?? 0,
    }));
  }

  // ---------- the dashboard ----------

  async dashboard(wardCode?: string, now = new Date()) {
    const [pq, reqs, notes, supplies] = await Promise.all([
      this.priority(wardCode, now),
      this.records.requestList(wardCode, now),
      this.records.notesList(wardCode, {}, now),
      this.supplies.summary(),
    ]);
    const patientsBoard = await this.patients(wardCode, now);
    const marBoard = await this.mar(wardCode, now);
    const shift = shiftOf(now);
    return {
      shift: { key: shift.key, label: shift.label, hours: shift.hours, end: shift.end.toISOString() },
      counts: {
        patients: patientsBoard.counts.total,
        critical: patientsBoard.counts.critical,
        watch: patientsBoard.counts.watch,
        immediate: pq.counts.immediate,
        overdue: pq.counts.overdue,
        dueSoon: pq.counts.dueSoon,
        completedToday: pq.counts.completedToday,
        dosesDue: marBoard.counts.pending + marBoard.counts.overdue,
        dosesOverdue: marBoard.counts.overdue,
        dosesGiven: marBoard.counts.given,
        openRequests: reqs.counts.open,
        urgentRequests: reqs.counts.urgent,
        notesToReview: notes.counts.pendingReview,
        lowStock: supplies.lowStock,
        equipmentDown: supplies.equipmentDown,
      },
      queue: pq.items.slice(0, 6),
      patients: patientsBoard.patients,
      requests: reqs.requests.filter((r) => r.status !== 'resolved').slice(0, 5),
      supplyAlerts: supplies.alerts.slice(0, 4),
    };
  }

  /** The vitals a nurse just entered, scored the way the board will show them (for the form's preview). */
  preview(v: { bpSystolic?: number; bpDiastolic?: number; heartRate?: number; temperature?: number; spo2?: number; respiratoryRate?: number }) {
    return earlyWarning(v);
  }
}
