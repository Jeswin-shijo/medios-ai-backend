import * as assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { Types } from 'mongoose';
import { closeTestDb, connectTestDb, models, resetTestDb } from '../../test/test-db';
import { Actor } from '../beds/actor';
import { AgentRegistry } from '../coordinator/agent-registry';
import { CasesService } from '../coordinator/cases.service';
import { ClocksService } from '../coordinator/clocks.service';
import { CoordinatorEvents } from '../coordinator/coordinator-events';
import { EscalationsService } from '../coordinator/escalations.service';
import { MessagesService } from '../coordinator/messages.service';
import { PatientsService } from '../patients/patients.service';
import { SettingsService } from '../settings/settings.service';
import { TimelineService } from '../timeline/timeline.service';
import { UserRole } from '../users/schemas/user.schema';
import { LabBenchService } from './lab-bench.service';
import { LabCoordinatorRegistration } from './lab-coordinator.registration';
import { LabDelaysService } from './lab-delays.service';
import { LabOrdersService } from './lab-orders.service';
import { LabSettingsService } from './lab-settings.service';

const DOC: Actor = { id: 'user-doc', name: 'Dr. Shajin', role: UserRole.DOCTOR };
const NURSE: Actor = { id: 'user-nurse', name: 'Nurse Anita', role: UserRole.NURSE };
const LAB: Actor = { id: 'user-lab', name: 'Meera', role: UserRole.LAB };
const MIN = 60_000;

describe('LabDelaysService', () => {
  const m = models();
  let clocks: ClocksService;
  let orders: LabOrdersService;
  let bench: LabBenchService;
  let delays: LabDelaysService;
  let patientId: string;

  const order = (tests: string[], priority: 'stat' | 'urgent' | 'routine' = 'routine') => orders.order(DOC, { patientId, tests, priority }).then((r) => r[0]);
  const ago = (minutes: number) => new Date(Date.now() - minutes * MIN);

  before(async () => {
    await connectTestDb();
  });
  after(async () => {
    await closeTestDb();
  });

  beforeEach(async () => {
    await resetTestDb();
    const registry = new AgentRegistry();
    const events = new CoordinatorEvents();
    const messages = new MessagesService(m.AgentMessage, registry, events);
    const escalations = new EscalationsService(m.Escalation, m.DutyTitle, m.Ladder, m.TaskAlertItem, m.User, messages, events);
    await escalations.ensureDefaults();
    clocks = new ClocksService(m.Clock, registry, messages, escalations);
    const cases = new CasesService(m.Case, m.CoordinatorCounter, messages, registry, new TimelineService(m.TimelineEvent));
    orders = new LabOrdersService(m.LabRequest, m.LabLine, m.LabSample, m.LabLocation, m.CoordinatorCounter, new PatientsService(m.Patient), cases, messages, new LabSettingsService(new SettingsService(m.HospitalSettings)), m.LabTestReport);
    new LabCoordinatorRegistration(registry, orders, messages, m.LabRequest, m.LabLine).onModuleInit();
    bench = new LabBenchService(m.LabRequest, m.LabLine, m.LabSample, orders, messages);
    delays = new LabDelaysService(m.LabRequest, m.LabLine, m.LabSample, orders);
    const p = await m.Patient.create({ uhid: 'MHK202600902', name: 'Kala Devi', age: 61, gender: 'Female', phone: '9100000002' });
    patientId = String(p._id);
  });

  test('time per step and the bottleneck come from the real stamps of each step', async () => {
    const r = await order(['cbc']);
    const sample = r.samples[0];
    const line = (await m.LabLine.findOne({ request: r.id }).lean()) as any;
    // Ordered 100 min ago, collected after 10, received after 40 more, entered after 30, released after 20.
    await m.LabRequest.collection.updateOne({ _id: new Types.ObjectId(r.id) }, { $set: { createdAt: ago(100) } });
    await m.LabSample.collection.updateOne(
      { number: sample.number },
      { $set: { status: 'received', collectedRealAt: ago(90), receivedRealAt: ago(50), received: { by: 'Meera', at: ago(50) } } },
    );
    await m.LabLine.collection.updateOne({ _id: line._id }, { $set: { status: 'released', enteredRealAt: ago(20), releasedRealAt: ago(0) } });

    const out = await delays.delays();
    assert.equal(out.overall.count, 1);
    assert.deepEqual(
      { c: out.overall.collection, t: out.overall.transport, p: out.overall.processing, v: out.overall.verification },
      { c: 10, t: 40, p: 30, v: 20 },
    );
    assert.equal(out.byTest[0].test, 'cbc');
    assert.equal(out.byTest[0].totalMin, 100);
    assert.equal(out.bottleneck?.stage, 'transport');
    assert.equal(out.bottleneck?.sharePct, 40);
  });

  test('the delayed list shows late collection, transport and processing with their minutes late, latest first', async () => {
    // Late collection: past collectBy by 25 min.
    const a = await order(['cbc']);
    await m.LabSample.collection.updateOne({ number: a.samples[0].number }, { $set: { collectBy: ago(25) } });
    // Late transport: routine target 60 min, collected 90 min ago.
    const b = await order(['crp']);
    await bench.collect(NURSE, b.samples[0].number);
    await m.LabSample.collection.updateOne({ number: b.samples[0].number }, { $set: { collectedRealAt: ago(90) } });
    // Late processing: received, past its turnaround due by 5 min.
    const c = await order(['lft']);
    await bench.collect(NURSE, c.samples[0].number);
    const cs = (await m.LabSample.findOne({ number: c.samples[0].number }).lean()) as any;
    await bench.receive(LAB, String(cs._id));
    await m.LabLine.collection.updateOne({ request: new Types.ObjectId(c.id) }, { $set: { tatDueAt: ago(5) } });

    const out = await delays.delays();
    assert.deepEqual(
      out.delayed.map((d) => [d.stage, d.requestNumber, d.lateMin]),
      [
        ['transport', b.number, 30],
        ['collection', a.number, 25],
        ['processing', c.number, 5],
      ],
    );
    assert.equal(out.delayed[0].patientName, 'Kala Devi');
    assert.deepEqual(out.delayed[1].tests, ['Complete blood count']);
  });

  test('a picked reason shows on the delayed item and in today\'s counts; "other" needs a note; a received sample is refused', async () => {
    const a = await order(['cbc']);
    await m.LabSample.collection.updateOne({ number: a.samples[0].number }, { $set: { collectBy: ago(25) } });
    const sampleId = String(((await m.LabSample.findOne({ number: a.samples[0].number }).lean()) as any)._id);

    await assert.rejects(delays.setReason(NURSE, 'sample', sampleId, 'other'), { status: 400 });
    await delays.setReason(NURSE, 'sample', sampleId, 'patient-unavailable');
    const out = await delays.delays();
    assert.equal(out.delayed[0].reason?.label, 'Patient not available');
    assert.equal(out.delayed[0].reason?.by, 'Nurse Anita');
    assert.deepEqual(out.reasons, [{ key: 'patient-unavailable', label: 'Patient not available', count: 1 }]);
    const saved = (await m.LabSample.findById(sampleId).lean()) as any;
    assert.equal(saved.delayReason.stage, 'collection');

    await bench.collect(NURSE, a.samples[0].number);
    await bench.receive(LAB, sampleId);
    await assert.rejects(delays.setReason(NURSE, 'sample', sampleId, 'staff-shortage'), { status: 409 });
  });

  test('receiving stamps the real time', async () => {
    const r = await order(['glucose']);
    await bench.collect(NURSE, r.samples[0].number);
    const s = (await m.LabSample.findOne({ number: r.samples[0].number }).lean()) as any;
    await bench.receive(LAB, String(s._id));
    assert.ok(((await m.LabSample.findById(s._id).lean()) as any).receivedRealAt instanceof Date);
  });

  test('a collected sample that has not reached the lab escalates on the transport clock; receipt stops it', async () => {
    const r = await order(['cbc', 'rft'], 'stat');
    const [edta, serum] = [r.samples.find((s) => s.tube === 'edta')!, r.samples.find((s) => s.tube === 'serum')!];
    await bench.collect(NURSE, edta.number);
    await bench.collect(NURSE, serum.number);
    const running = (await m.Clock.find({ def: 'lab-transport' }).lean()) as any[];
    assert.equal(running.length, 2, 'one transport clock per sample');
    const edtaId = String(((await m.LabSample.findOne({ number: edta.number }).lean()) as any)._id);
    await bench.receive(LAB, edtaId);
    assert.equal(((await m.Clock.findOne({ def: 'lab-transport', ref: edtaId }).lean()) as any).state, 'met');

    await clocks.checkDue(new Date(Date.now() + 16 * MIN));
    await clocks.checkDue(new Date(Date.now() + 16 * MIN));
    const serumClock = (await m.Clock.findOne({ def: 'lab-transport', ref: { $ne: edtaId } }).lean()) as any;
    assert.equal(serumClock.state, 'expired');
    assert.ok(serumClock.escalation, 'the late transport raised the lab ladder');
    assert.equal(((await m.Escalation.findById(serumClock.escalation).lean()) as any).ladder, 'lab');
    assert.match(serumClock.detail, /^S-\d{6}-\d{4} · Kidney function$/);
  });
});
