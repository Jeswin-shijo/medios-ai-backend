// Pure ward rules for the nurse workstation: the early-warning score on a set of vitals, how often vitals are due,
// when a medicine's doses fall in the day, shifts, and how a dose or a task is shown against the clock.
// No database and no clock reads: every function takes the moment it works on.

export type WardStatus = 'stable' | 'watch' | 'critical';

export interface VitalsInput {
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  heartRate?: number | null;
  temperature?: number | null;
  spo2?: number | null;
  respiratoryRate?: number | null;
}

export interface VitalFlag {
  /** bp, hr, spo2, temp, rr */
  key: 'bp' | 'hr' | 'spo2' | 'temp' | 'rr';
  /** 0 to 3, as the early-warning score scores this parameter. */
  points: number;
  /** "BP low (92/58 mmHg)" */
  text: string;
}

export interface EarlyWarning {
  /** The sum of the parameters measured (NEWS2 without consciousness and oxygen, which the ward record does not hold). */
  score: number;
  status: WardStatus;
  /** Any one parameter scored 3. */
  redFlag: boolean;
  flags: VitalFlag[];
}

/** The record keeps temperature in °F (98.6); a value under 45 is taken as °C. */
export const tempC = (t: number) => (t > 45 ? Math.round(((t - 32) * 5) / 9 * 10) / 10 : t);

const band = (v: number, rules: [number, number][]) => {
  for (const [upTo, points] of rules) if (v <= upTo) return points;
  return 0;
};

/**
 * The National Early Warning Score 2 on what the record has: respiration, SpO2 (scale 1), systolic BP, pulse and
 * temperature. 7 or more is critical; 5–6, or any single parameter at 3, needs a closer watch.
 */
export function earlyWarning(v: VitalsInput): EarlyWarning {
  const flags: VitalFlag[] = [];
  const add = (key: VitalFlag['key'], points: number, text: string) => {
    if (points > 0) flags.push({ key, points, text });
  };
  if (v.respiratoryRate != null) {
    const rr = v.respiratoryRate;
    const p = rr <= 8 ? 3 : rr <= 11 ? 1 : rr <= 20 ? 0 : rr <= 24 ? 2 : 3;
    add('rr', p, `${rr <= 11 ? 'Respiration low' : 'Respiration high'} (${rr}/min)`);
  }
  if (v.spo2 != null) {
    add('spo2', band(v.spo2, [[91, 3], [93, 2], [95, 1]]), `SpO₂ ${v.spo2 <= 91 ? 'low' : 'dropped'} (${v.spo2}%)`);
  }
  if (v.bpSystolic != null) {
    const s = v.bpSystolic;
    const p = s <= 90 ? 3 : s <= 100 ? 2 : s <= 110 ? 1 : s <= 219 ? 0 : 3;
    add('bp', p, `BP ${s >= 220 ? 'very high' : 'low'} (${s}/${v.bpDiastolic ?? '–'} mmHg)`);
  }
  if (v.heartRate != null) {
    const h = v.heartRate;
    const p = h <= 40 ? 3 : h <= 50 ? 1 : h <= 90 ? 0 : h <= 110 ? 1 : h <= 130 ? 2 : 3;
    add('hr', p, `HR ${h <= 50 ? 'low' : 'elevated'} (${h} bpm)`);
  }
  if (v.temperature != null) {
    const c = tempC(v.temperature);
    const p = c <= 35 ? 3 : c <= 36 ? 1 : c <= 38 ? 0 : c <= 39 ? 1 : 2;
    add('temp', p, `${c <= 36 ? 'Temperature low' : 'Fever'} (${v.temperature}${v.temperature > 45 ? '°F' : '°C'})`);
  }
  const score = flags.reduce((s, f) => s + f.points, 0);
  const redFlag = flags.some((f) => f.points === 3);
  const status: WardStatus = score >= 7 ? 'critical' : score >= 5 || redFlag ? 'watch' : 'stable';
  return { score, status, redFlag, flags };
}

/**
 * Hypertension does not score in NEWS2, but the ward still watches it: a systolic of 160+ or diastolic of 100+ is
 * flagged (not scored), as the record's own vitals status does.
 */
export function bpHighFlag(v: VitalsInput): VitalFlag | null {
  if ((v.bpSystolic ?? 0) >= 160 || (v.bpDiastolic ?? 0) >= 100) {
    return { key: 'bp', points: 0, text: `BP high (${v.bpSystolic}/${v.bpDiastolic} mmHg)` };
  }
  return null;
}

/** How long until the next set of vitals is due, by the score (NEWS2 monitoring frequency, ward version). */
export function vitalsIntervalMinutes(w: Pick<EarlyWarning, 'score' | 'status'>): number {
  if (w.status === 'critical') return 30;
  if (w.status === 'watch') return 60;
  if (w.score >= 1) return 4 * 60;
  return 8 * 60;
}

// ---------- shifts ----------

export type ShiftKey = 'day' | 'evening' | 'night';

export interface Shift {
  key: ShiftKey;
  label: string;
  /** "07:00 AM – 03:00 PM" */
  hours: string;
  start: Date;
  end: Date;
}

const SHIFT_DEFS: { key: ShiftKey; label: string; startHour: number; hours: string }[] = [
  { key: 'day', label: 'Day shift', startHour: 7, hours: '07:00 AM – 03:00 PM' },
  { key: 'evening', label: 'Evening shift', startHour: 15, hours: '03:00 PM – 11:00 PM' },
  { key: 'night', label: 'Night shift', startHour: 23, hours: '11:00 PM – 07:00 AM' },
];

const shiftAt = (def: (typeof SHIFT_DEFS)[number], day: Date): Shift => {
  const start = new Date(day);
  start.setHours(def.startHour, 0, 0, 0);
  const end = new Date(start.getTime() + 8 * 3600_000);
  return { key: def.key, label: def.label, hours: def.hours, start, end };
};

/** The shift running at `now` (07–15 day, 15–23 evening, 23–07 night). */
export function shiftOf(now: Date): Shift {
  const h = now.getHours();
  if (h >= 7 && h < 15) return shiftAt(SHIFT_DEFS[0], now);
  if (h >= 15 && h < 23) return shiftAt(SHIFT_DEFS[1], now);
  const day = new Date(now);
  if (h < 7) day.setDate(day.getDate() - 1);
  return shiftAt(SHIFT_DEFS[2], day);
}

/** The shift after `shift`. */
export function nextShift(shift: Shift): Shift {
  return shiftOf(new Date(shift.end.getTime() + 60_000));
}

// ---------- the medication round ----------

/** The ward's dose times by frequency, as minutes after midnight. SOS has none: it is given when needed. */
export const DOSE_TIMES: Record<string, number[]> = {
  OD: [9 * 60],
  BD: [9 * 60, 21 * 60],
  TDS: [8 * 60, 14 * 60, 20 * 60],
  QID: [6 * 60, 12 * 60, 18 * 60, 22 * 60],
  HS: [22 * 60],
  SOS: [],
};

export const FREQUENCY_TEXT: Record<string, string> = {
  OD: 'once a day',
  BD: 'twice a day',
  TDS: 'three times a day',
  QID: 'four times a day',
  HS: 'at bedtime',
  SOS: 'when needed',
};

/** The day's dose slots of one medicine, from `from` (the admission, or the start of the day) to the end of the day. */
export function doseSlots(frequency: string, day: Date, from?: Date): Date[] {
  const times = DOSE_TIMES[frequency] ?? [];
  return times
    .map((m) => {
      const d = new Date(day);
      d.setHours(Math.floor(m / 60), m % 60, 0, 0);
      return d;
    })
    .filter((d) => !from || d.getTime() >= from.getTime() - 30 * 60_000);
}

export type DoseState = 'given' | 'skipped' | 'held' | 'due' | 'overdue' | 'upcoming' | 'pending';

/** A dose may be given 30 minutes either side of its time; after that it is overdue. More than 2 hours ahead it is upcoming. */
export const DOSE_WINDOW_MIN = 30;

export function doseState(slot: Date, now: Date, recorded?: 'given' | 'skipped' | 'held'): DoseState {
  if (recorded) return recorded;
  const diff = (now.getTime() - slot.getTime()) / 60_000;
  if (diff > DOSE_WINDOW_MIN) return 'overdue';
  if (diff >= -DOSE_WINDOW_MIN) return 'due';
  if (diff >= -120) return 'pending';
  return 'upcoming';
}

/** "26 Sep 2026" (the medication record's start date) → a local day; null when it cannot be read. */
export function parseDisplayDate(text: string | undefined): Date | null {
  const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})/.exec((text ?? '').trim());
  if (!m) return null;
  const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase());
  if (month < 0) return null;
  return new Date(Number(m[3]), month, Number(m[1]));
}

// ---------- tasks against the clock ----------

export type TaskTiming = 'overdue' | 'due-now' | 'due-soon' | 'upcoming' | 'later';

/** Overdue once past due; due now within 5 minutes; due soon within 30; upcoming within 2 hours. */
export function taskTiming(dueAt: Date, now: Date): TaskTiming {
  const mins = (dueAt.getTime() - now.getTime()) / 60_000;
  if (mins < -5) return 'overdue';
  if (mins <= 5) return 'due-now';
  if (mins <= 30) return 'due-soon';
  if (mins <= 120) return 'upcoming';
  return 'later';
}

export type Priority = 'urgent' | 'high' | 'normal' | 'low';
export const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/** Which bucket of the priority queue an item goes in. */
export type QueueBucket = 'immediate' | 'overdue' | 'due-soon' | 'upcoming';

export function queueBucket(priority: Priority, timing: TaskTiming): QueueBucket | null {
  if (priority === 'urgent' && timing !== 'later') return 'immediate';
  if (timing === 'overdue') return 'overdue';
  if (timing === 'due-now' || timing === 'due-soon') return 'due-soon';
  if (timing === 'upcoming') return 'upcoming';
  return null;
}

// ---------- fluids ----------

export const INTAKE_KINDS = ['oral', 'iv', 'ng-feed', 'blood', 'other'] as const;
export const OUTPUT_KINDS = ['urine', 'drain', 'vomit', 'stool', 'ng-aspirate', 'other'] as const;
export type IntakeKind = (typeof INTAKE_KINDS)[number];
export type OutputKind = (typeof OUTPUT_KINDS)[number];

/** The ward's daily targets: 1.5 L in, at least 1 L of urine. */
export const INTAKE_GOAL_ML = 1500;
export const URINE_GOAL_ML = 1000;

/** "Positive", "Negative" or "Balanced" (within 100 ml). */
export function balanceTrend(intake: number, output: number): 'positive' | 'negative' | 'balanced' {
  const b = intake - output;
  if (Math.abs(b) <= 100) return 'balanced';
  return b > 0 ? 'positive' : 'negative';
}
