import { Logger } from '@nestjs/common';
import { Connection } from 'mongoose';

/**
 * Puts a clinical record on the patient's timeline: one event per record, updated in place
 * when the record changes (keyed by details.source + details.sourceId), dated with the
 * record's own date. Uses the TimelineEvent model registered on the same connection, so a
 * module can write here without importing TimelineModule. Never throws: the record's own
 * save must not fail because of the timeline.
 */
export interface TimelineRecord {
  uhid: string;
  date: string;
  time: string;
  category: 'Consultation' | 'Lab' | 'Imaging' | 'Prescription' | 'Vitals' | 'Emergency' | 'Admission' | 'Outpatient' | 'Communication';
  title: string;
  subtitle?: string;
  doctor?: string;
  department?: string;
  status?: 'Completed' | 'In Progress' | 'Scheduled' | 'Reviewed';
  /** What made the event, e.g. 'consultation', and its id. */
  source: string;
  sourceId: string;
}

const logger = new Logger('Timeline');

export async function recordOnTimeline(db: Connection | undefined, e: TimelineRecord): Promise<void> {
  try {
    const model = db?.models?.TimelineEvent;
    if (!model || !e.uhid || !e.date) return;
    const { source, sourceId, ...fields } = e;
    await model
      .updateOne(
        { uhid: e.uhid, 'details.source': source, 'details.sourceId': sourceId },
        { $set: { ...fields, subtitle: fields.subtitle ?? '', status: fields.status ?? 'Completed', details: { source, sourceId } } },
        { upsert: true },
      )
      .exec();
  } catch (err) {
    logger.warn(`Timeline event for ${e.source} ${e.sourceId} not written: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A lab report on the timeline, used by both the Lab agent and reports entered by hand. */
export function labReportOnTimeline(
  db: Connection | undefined,
  r: { _id?: unknown; uhid: string; testName: string; date: string; time: string; status?: string; groups?: { parameters?: { name: string; status?: string; critical?: boolean }[] }[] },
): Promise<void> {
  const params = (r.groups ?? []).flatMap((g) => g.parameters ?? []);
  const out = params.filter((p) => p.critical || (p.status && !/^normal$/i.test(p.status)));
  const subtitle = out.length
    ? `${out.some((p) => p.critical) ? 'Critical: ' : 'Abnormal: '}${out.map((p) => p.name).slice(0, 5).join(', ')}`
    : r.status === 'Pending' ? 'Pending' : 'All values within range';
  return recordOnTimeline(db, {
    uhid: r.uhid,
    date: r.date,
    time: r.time,
    category: 'Lab',
    title: r.testName,
    subtitle,
    status: r.status === 'Pending' ? 'In Progress' : 'Completed',
    source: 'lab-report',
    sourceId: String(r._id),
  });
}

const MONTHS =['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "26 Sep 2026" + "10:40 AM" as a sortable number; 0 when unreadable. */
export function timelineSortKey(date: string, time: string): number {
  const d = /^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})/.exec(date ?? '');
  if (!d) return 0;
  const month = MONTHS.indexOf(d[2].toLowerCase());
  if (month < 0) return 0;
  const t = /^(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(time ?? '');
  let h = t ? Number(t[1]) % 12 : 0;
  if (t && t[3].toUpperCase() === 'PM') h += 12;
  return new Date(Number(d[3]), month, Number(d[1]), h, t ? Number(t[2]) : 0).getTime();
}
