import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isValidObjectId, Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { ErVisitsService } from '../er/er-visits.service';
import { WhatsappService } from './whatsapp.service';
import type { Actor } from '../beds/actor';
import {
  AmbulanceBase,
  AmbulanceBaseDocument,
  AmbulanceTrip,
  AmbulanceTripDocument,
  TRIP_PRIORITIES,
  TripPriority,
  TripStatus,
} from './ambulance.schema';
import { estimate, haversineKm, validLat, validLng } from './geo';

/** A driver link works for a day. */
const TOKEN_HOURS = 24;
/** Keep the route light: a new point only after this many metres, and at most this many points. */
const TRACK_MIN_METRES = 25;
const TRACK_MAX = 600;

const ACTIVE: TripStatus[] = ['dispatched', 'to-scene', 'at-scene', 'to-hospital'];
/** What can follow each status (staff may also cancel any active trip). */
const NEXT: Record<TripStatus, TripStatus[]> = {
  dispatched: ['to-scene', 'at-scene', 'to-hospital'],
  'to-scene': ['at-scene', 'to-hospital'],
  'at-scene': ['to-hospital', 'arrived'],
  'to-hospital': ['arrived'],
  arrived: [],
  cancelled: [],
};

export interface DispatchInput {
  vehicle?: unknown;
  driverName?: unknown;
  driverPhone?: unknown;
  patientName?: unknown;
  callerPhone?: unknown;
  complaint?: unknown;
  ageSex?: unknown;
  priority?: unknown;
  pickupAddress?: unknown;
  pickupLat?: unknown;
  pickupLng?: unknown;
}

export interface LocationInput {
  lat?: unknown;
  lng?: unknown;
  accuracy?: unknown;
  speed?: unknown;
  heading?: unknown;
}

/**
 * The alert phase of a run: a new run, the patient on the way in, five minutes out, one minute out, and arrived.
 * Each phase alerts once (to everyone until a doctor takes the case, then to that doctor alone).
 */
export type AlertPhase = 'dispatch' | 'incoming' | 'eta5' | 'eta1' | 'arrived';
export const alertPhase = (t: { status?: TripStatus; etaMinutes?: number | null }): AlertPhase => {
  if (t.status === 'arrived') return 'arrived';
  if (t.status !== 'to-hospital') return 'dispatch';
  if (t.etaMinutes != null && t.etaMinutes <= 1) return 'eta1';
  if (t.etaMinutes != null && t.etaMinutes <= 5) return 'eta5';
  return 'incoming';
};
/** An arrival keeps alerting for this long after the ambulance reached the hospital. */
const ARRIVED_ALERT_MS = 15 * 60_000;

export interface DriverStartInput {
  vehicle?: unknown;
  /** 'to-hospital': the patient is on board; 'to-scene': going to an emergency, no patient yet. */
  mode?: unknown;
  lat?: unknown;
  lng?: unknown;
  accuracy?: unknown;
  complaint?: unknown;
  ageSex?: unknown;
  patientName?: unknown;
  landmark?: unknown;
  priority?: unknown;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Ambulance runs. Staff dispatch a vehicle and send the driver a link; the driver's phone shares its GPS through that
 * link (no login), and the hospital sees where the ambulance is, how far, and when it will arrive. When it turns for
 * the hospital, the ER gets an expected-arrival card whose ETA follows the GPS.
 */
@Injectable()
export class AmbulanceService {
  private readonly logger = new Logger(AmbulanceService.name);

  constructor(
    @InjectModel(AmbulanceTrip.name) private readonly trips: Model<AmbulanceTripDocument>,
    @InjectModel(AmbulanceBase.name) private readonly bases: Model<AmbulanceBaseDocument>,
    private readonly er: ErVisitsService,
    private readonly whatsapp: WhatsappService,
    private readonly config: ConfigService,
  ) {}

  // ---------- the hospital's location ----------

  async base() {
    const b = await this.bases.findOne({ key: 'hospital' }).lean().exec();
    return { lat: b?.lat ?? null, lng: b?.lng ?? null, label: b?.label ?? '', alertNumbers: b?.alertNumbers ?? [], whatsappProvider: this.whatsapp.provider };
  }

  /** The mobiles that get WhatsApp emergency alerts. */
  async setAlertNumbers(input: unknown) {
    const raw = Array.isArray(input) ? input : [];
    const numbers = [...new Set(raw.map((n) => String(n ?? '').replace(/\D/g, '')).filter(Boolean))];
    if (numbers.length > 20) throw new BadRequestException('At most 20 alert numbers.');
    const bad = numbers.find((n) => n.length < 10 || n.length > 13);
    if (bad) throw new BadRequestException(`${bad} is not a valid mobile number.`);
    await this.bases.updateOne({ key: 'hospital' }, { alertNumbers: numbers }, { upsert: true }).exec();
    return this.base();
  }

  /** A test message to every alert number, to check the WhatsApp setup. */
  async testAlert(actor: Actor) {
    const { alertNumbers } = await this.base();
    if (!alertNumbers.length) throw new BadRequestException('Add an alert number first.');
    const text = `✅ MediOS test alert from ${actor.name}. Ambulance emergency alerts will come to this number.`;
    return Promise.all(alertNumbers.map((n) => this.whatsapp.send(n, text, ['TEST', 'Test alert', actor.name, '-', '-'])));
  }

  /**
   * WhatsApp alert for an urgent or critical run: when it is dispatched, and when the patient is on the way in.
   * Runs after the response; each result is kept on the run.
   */
  private notify(tripId: string, phase: 'dispatch' | 'incoming') {
    void (async () => {
      try {
        const trip = await this.trips.findById(tripId).exec();
        if (!trip || (trip.priority !== 'critical' && trip.priority !== 'urgent')) return;
        const { alertNumbers } = await this.base();
        if (!alertNumbers.length) return;
        const web = this.config.get<string>('reception.publicWebUrl') || this.config.get<string>('publicWebUrl') || (process.env.CORS_ORIGIN ?? '').split(',')[0].trim();
        const headline = phase === 'incoming' ? `Patient arriving${trip.etaMinutes != null ? ` in ${trip.etaMinutes} min` : ''}` : 'Ambulance dispatched';
        const who = [trip.patientName, trip.ageSex].filter(Boolean).join(', ') || 'details not given';
        const lines = [
          `🚨 EMERGENCY (${trip.priority.toUpperCase()}) – ${headline}`,
          `🚑 ${trip.vehicle} · ${trip.code}`,
          `Case: ${trip.complaint}`,
          `Patient: ${who}`,
          trip.pickupAddress ? `Pick-up: ${trip.pickupAddress}` : '',
          trip.distanceKm != null ? `Distance: ${trip.distanceKm} km` : '',
          web ? `Live map: ${web}` : '',
        ].filter(Boolean);
        const params = [trip.priority.toUpperCase(), headline, `${trip.vehicle} (${trip.code})`, trip.complaint, who];
        const results = await Promise.all(alertNumbers.map((n) => this.whatsapp.send(n, lines.join('\n'), params)));
        const at = new Date();
        await this.trips
          .updateOne({ _id: trip._id }, { $push: { notifications: { $each: results.map((r) => ({ to: r.to, phase, status: r.status, error: r.error ?? '', at })) } } })
          .exec();
        const failed = results.filter((r) => r.status === 'failed');
        if (failed.length) this.logger.warn(`WhatsApp alert for ${trip.code} failed for ${failed.map((f) => `${f.to} (${f.error})`).join(', ')}`);
      } catch (err) {
        this.logger.warn(`WhatsApp alert for run ${tripId} failed: ${(err as Error).message}`);
      }
    })();
  }

  async setBase(input: { lat?: unknown; lng?: unknown; label?: unknown }) {
    if (!validLat(input.lat) || !validLng(input.lng)) throw new BadRequestException('Give the hospital latitude and longitude.');
    await this.bases
      .updateOne({ key: 'hospital' }, { lat: input.lat, lng: input.lng, label: str(input.label, 80) || 'Hospital' }, { upsert: true })
      .exec();
    return this.base();
  }

  // ---------- staff ----------

  async list(activeOnly: boolean) {
    const filter = activeOnly ? { status: { $in: ACTIVE } } : {};
    const rows = await this.trips.find(filter).sort({ updatedAt: -1 }).limit(activeOnly ? 50 : 100).lean().exec();
    return rows.map((t) => this.view(t, false));
  }

  async get(id: string) {
    return this.view(await this.load(id), true);
  }

  /** Creates the run and returns the driver's link token (shown once). */
  async dispatch(actor: Actor, input: DispatchInput) {
    const vehicle = str(input.vehicle, 30);
    const driverName = str(input.driverName, 60);
    const complaint = str(input.complaint, 200);
    if (!vehicle) throw new BadRequestException('Give the ambulance number.');
    if (!driverName) throw new BadRequestException("Give the driver's name.");
    if (!complaint) throw new BadRequestException('Say what the emergency is.');
    const priority = (TRIP_PRIORITIES as readonly string[]).includes(String(input.priority)) ? (input.priority as TripPriority) : 'urgent';
    const pickupLat = validLat(input.pickupLat) ? input.pickupLat : null;
    const pickupLng = validLng(input.pickupLng) ? input.pickupLng : null;
    const pickupLabel = pickupLat !== null && pickupLng !== null ? await this.placeName(pickupLat, pickupLng) : '';
    const token = randomBytes(24).toString('base64url');
    const now = new Date();
    const doc = await this.trips.create({
      code: await this.nextCode(),
      vehicle,
      driverName,
      driverPhone: str(input.driverPhone, 20),
      patientName: str(input.patientName, 80),
      callerPhone: str(input.callerPhone, 20),
      complaint,
      ageSex: str(input.ageSex, 40),
      priority,
      pickupAddress: str(input.pickupAddress, 200),
      pickupLat: pickupLat !== null && pickupLng !== null ? pickupLat : null,
      pickupLng: pickupLat !== null && pickupLng !== null ? pickupLng : null,
      pickupLabel,
      status: 'dispatched',
      events: [{ status: 'dispatched', at: now, by: actor.name }],
      tokenHash: hash(token),
      tokenExpiresAt: new Date(now.getTime() + TOKEN_HOURS * 3600_000),
      createdByName: actor.name,
    });
    this.notify(String(doc._id), 'dispatch');
    return { trip: this.view(doc.toObject(), true), driverToken: token };
  }

  /** A fresh driver link (the old one stops working), e.g. when the driver lost it. */
  async newLink(id: string) {
    const trip = await this.load(id);
    if (!ACTIVE.includes(trip.status)) throw new BadRequestException('This run is finished.');
    const token = randomBytes(24).toString('base64url');
    trip.tokenHash = hash(token);
    trip.tokenExpiresAt = new Date(Date.now() + TOKEN_HOURS * 3600_000);
    await trip.save();
    return { driverToken: token };
  }

  async staffStatus(actor: Actor, id: string, status: unknown) {
    const trip = await this.load(id);
    if (status === 'cancelled') {
      if (!ACTIVE.includes(trip.status)) throw new BadRequestException('This run is already finished.');
      return this.applyStatus(trip, 'cancelled', actor.name);
    }
    return this.applyStatus(trip, this.checkNext(trip.status, status), actor.name);
  }

  /**
   * "I'm on it" for the run's current phase. The first person to answer takes the case: from then on the alerts for
   * this run go to them alone, and everyone else is told who took it.
   */
  async acknowledge(actor: Actor, id: string) {
    const trip = await this.load(id);
    if (!this.alerting(trip)) throw new BadRequestException('This run is finished.');
    const phase = alertPhase(trip);
    let changed = false;
    if (!trip.acks.some((a) => a.userId === actor.id && a.phase === phase)) {
      trip.acks.push({ userId: actor.id, name: actor.name, role: actor.role, phase, at: new Date() });
      changed = true;
    }
    if (!trip.assignedTo) {
      trip.assignedTo = { userId: actor.id, name: actor.name, role: actor.role, at: new Date() };
      changed = true;
    }
    if (changed) await trip.save();
    return this.view(trip.toObject(), false);
  }

  /** The runs the emergency alerts look at: every active run, and arrivals of the last few minutes. */
  async alerts() {
    const since = new Date(Date.now() - ARRIVED_ALERT_MS);
    const rows = await this.trips
      .find({ $or: [{ status: { $in: ACTIVE } }, { status: 'arrived', updatedAt: { $gte: since } }] })
      .sort({ updatedAt: -1 })
      .limit(30)
      .lean()
      .exec();
    return rows.map((t) => this.view(t, false));
  }

  private alerting(trip: AmbulanceTripDocument) {
    if (ACTIVE.includes(trip.status)) return true;
    const updated = (trip as unknown as { updatedAt?: Date }).updatedAt;
    return trip.status === 'arrived' && !!updated && Date.now() - updated.getTime() < ARRIVED_ALERT_MS;
  }

  // ---------- the driver app (signed-in driver) ----------

  /**
   * One tap from the driver: an emergency starts from where the ambulance is. "Patient on board" heads straight for
   * the hospital (the ER and the doctors are alerted); "Going to an emergency" starts a run to a scene not yet known.
   * A driver with a run still open gets that run back instead of a second one.
   */
  async driverStart(actor: Actor, input: DriverStartInput) {
    const open = await this.trips.findOne({ driverUserId: actor.id, status: { $in: ACTIVE } }).exec();
    if (open) return this.issueDriverToken(open);
    const vehicle = str(input.vehicle, 30);
    if (!vehicle) throw new BadRequestException('Enter the ambulance number.');
    if (!validLat(input.lat) || !validLng(input.lng)) throw new BadRequestException('Turn on location (GPS) and try again.');
    const onBoard = input.mode !== 'to-scene';
    const priority = (TRIP_PRIORITIES as readonly string[]).includes(String(input.priority)) ? (input.priority as TripPriority) : 'critical';
    const now = new Date();
    const point = { lat: input.lat, lng: input.lng, accuracy: num(input.accuracy), at: now };
    const label = await this.placeName(input.lat, input.lng);
    const landmark = str(input.landmark, 120);
    const token = randomBytes(24).toString('base64url');
    const trip = await this.trips.create({
      code: await this.nextCode(),
      vehicle,
      driverName: actor.name,
      driverUserId: actor.id,
      source: 'driver',
      patientName: str(input.patientName, 80),
      complaint: str(input.complaint, 200) || 'Emergency (details on the way)',
      ageSex: str(input.ageSex, 40),
      priority,
      pickupAddress: landmark,
      pickupLabel: onBoard ? label : '',
      pickupLat: onBoard ? input.lat : null,
      pickupLng: onBoard ? input.lng : null,
      status: onBoard ? 'at-scene' : 'to-scene',
      events: [{ status: onBoard ? 'at-scene' : 'to-scene', at: now, by: 'driver' }],
      last: point,
      track: [point],
      tokenHash: hash(token),
      tokenExpiresAt: new Date(now.getTime() + TOKEN_HOURS * 3600_000),
      createdByName: `${actor.name} (driver)`,
    });
    if (onBoard) {
      // Straight to the hospital: the ER card, the ETA and the "patient on the way" alerts follow from here.
      const view = await this.applyStatus(trip, 'to-hospital', 'driver');
      return { trip: view, driverToken: token };
    }
    this.notify(String(trip._id), 'dispatch');
    return { trip: this.view(trip.toObject(), true), driverToken: token };
  }

  /** The driver's open run on this device or another, with a fresh link token; null when there is none. */
  async driverResume(actor: Actor) {
    const open = await this.trips.findOne({ driverUserId: actor.id, status: { $in: ACTIVE } }).exec();
    return open ? this.issueDriverToken(open) : null;
  }

  private async issueDriverToken(trip: AmbulanceTripDocument) {
    const token = randomBytes(24).toString('base64url');
    trip.tokenHash = hash(token);
    trip.tokenExpiresAt = new Date(Date.now() + TOKEN_HOURS * 3600_000);
    await trip.save();
    return { trip: this.view(trip.toObject(), true), driverToken: token };
  }

  /**
   * A short place name for a point ("Kottar, Nagercoil") from OpenStreetMap's Nominatim, so a doctor sees where the
   * patient is coming from. Best effort: empty when the lookup is slow or fails.
   */
  private async placeName(lat: number, lng: number): Promise<string> {
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=en&lat=${lat}&lon=${lng}`, {
        headers: { 'User-Agent': 'MediOS-Hospital/1.0 (ambulance pick-up names)' },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return '';
      const j = (await res.json()) as { address?: Record<string, string>; display_name?: string };
      const a = j.address ?? {};
      const parts = [a.road, a.neighbourhood || a.suburb || a.village || a.hamlet, a.town || a.city || a.county].filter(Boolean);
      return [...new Set(parts)].join(', ').slice(0, 160) || (j.display_name ?? '').split(',').slice(0, 3).join(',').slice(0, 160);
    } catch {
      return '';
    }
  }

  // ---------- the driver (link token, no login) ----------

  async driverView(id: string, token: unknown) {
    const trip = await this.authorise(id, token);
    const base = await this.base();
    const v = this.view(trip.toObject(), false);
    return { ...v, hospital: base };
  }

  async driverLocation(id: string, token: unknown, input: LocationInput) {
    const trip = await this.authorise(id, token);
    if (!ACTIVE.includes(trip.status)) return { ok: false, status: trip.status };
    if (!validLat(input.lat) || !validLng(input.lng)) throw new BadRequestException('Bad location.');
    const speedMs = num(input.speed);
    const point = {
      lat: input.lat,
      lng: input.lng,
      accuracy: num(input.accuracy),
      speedKmh: speedMs !== undefined && speedMs >= 0 ? Math.round(speedMs * 3.6) : undefined,
      heading: num(input.heading),
      at: new Date(),
    };
    const prev = trip.track.at(-1);
    if (!prev || haversineKm(prev, point) * 1000 >= TRACK_MIN_METRES) {
      trip.track.push(point);
      if (trip.track.length > TRACK_MAX) trip.track.splice(0, trip.track.length - TRACK_MAX);
    }
    trip.last = point;
    if (trip.status === 'dispatched') {
      trip.status = 'to-scene';
      trip.events.push({ status: 'to-scene', at: point.at, by: 'driver' });
    }
    await this.refreshEta(trip);
    await trip.save();
    if (trip.status === 'to-hospital' && trip.erExpectedId && trip.etaMinutes !== null) {
      await this.er.updateExpectedEta(trip.erExpectedId, trip.etaMinutes).catch(() => undefined);
    }
    return { ok: true, status: trip.status, etaMinutes: trip.etaMinutes, distanceKm: trip.distanceKm };
  }

  async driverStatus(id: string, token: unknown, status: unknown) {
    const trip = await this.authorise(id, token);
    return this.applyStatus(trip, this.checkNext(trip.status, status), 'driver');
  }

  // ---------- internals ----------

  private checkNext(current: TripStatus, next: unknown): TripStatus {
    if (!NEXT[current].includes(next as TripStatus)) throw new BadRequestException(`Cannot go from ${current} to ${String(next)}.`);
    return next as TripStatus;
  }

  private async applyStatus(trip: AmbulanceTripDocument, status: TripStatus, by: string) {
    trip.status = status;
    trip.events.push({ status, at: new Date(), by });
    await this.refreshEta(trip);
    if (status === 'to-hospital' && !trip.erExpectedId) {
      // Tell the ER the patient is coming; the card's ETA then follows the GPS.
      try {
        const card = await this.er.addExpected(
          { id: 'ambulance', name: `Ambulance ${trip.vehicle}`, role: 'staff' as Actor['role'] },
          { complaint: trip.complaint, ageSex: trip.ageSex || 'not known', mode: 'ambulance', etaMinutes: Math.max(1, Math.min(240, trip.etaMinutes ?? 15)), phone: trip.callerPhone || undefined },
        );
        trip.erExpectedId = card.id;
      } catch (err) {
        this.logger.warn(`Could not add the ER expected arrival for ${trip.code}: ${(err as Error).message}`);
      }
    }
    const goingIn = status === 'to-hospital' && !trip.notifications.some((n) => n.phase === 'incoming');
    if (status === 'arrived' || status === 'cancelled') {
      trip.etaMinutes = status === 'arrived' ? 0 : null;
      trip.distanceKm = status === 'arrived' ? 0 : null;
    }
    await trip.save();
    if (goingIn) this.notify(String(trip._id), 'incoming');
    return this.view(trip.toObject(), true);
  }

  /** Distance and ETA to where the ambulance is heading now. */
  private async refreshEta(trip: AmbulanceTripDocument) {
    if (!trip.last) return;
    let dest: { lat: number; lng: number } | null = null;
    if (trip.status === 'to-hospital' || trip.status === 'at-scene') {
      const base = await this.base();
      if (base.lat !== null && base.lng !== null && trip.status === 'to-hospital') dest = { lat: base.lat, lng: base.lng };
    } else if (trip.pickupLat !== null && trip.pickupLng !== null) {
      dest = { lat: trip.pickupLat, lng: trip.pickupLng };
    }
    if (!dest) {
      trip.distanceKm = null;
      trip.etaMinutes = null;
      return;
    }
    const e = estimate(trip.last, dest, trip.last.speedKmh);
    trip.distanceKm = e.distanceKm;
    trip.etaMinutes = e.etaMinutes;
  }

  private async authorise(id: string, token: unknown) {
    if (!isValidObjectId(id) || typeof token !== 'string' || !token) throw new ForbiddenException('This link is not valid.');
    const trip = await this.trips.findById(id).select('+tokenHash').exec();
    if (!trip) throw new ForbiddenException('This link is not valid.');
    const a = Buffer.from(trip.tokenHash, 'hex');
    const b = Buffer.from(hash(token), 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ForbiddenException('This link is not valid.');
    if (trip.tokenExpiresAt.getTime() < Date.now()) throw new ForbiddenException('This link has expired. Ask the hospital for a new one.');
    return trip;
  }

  private async load(id: string) {
    const trip = isValidObjectId(id) ? await this.trips.findById(id).exec() : null;
    if (!trip) throw new NotFoundException('Ambulance run not found.');
    return trip;
  }

  private async nextCode() {
    const last = await this.trips.findOne().sort({ createdAt: -1 }).select('code').lean().exec();
    const n = Number(String(last?.code ?? 'AMB-0000').replace(/\D/g, '')) || 0;
    return `AMB-${String(n + 1).padStart(4, '0')}`;
  }

  private view(t: Partial<AmbulanceTrip> & { _id?: unknown; createdAt?: Date; updatedAt?: Date }, withTrack: boolean) {
    return {
      id: String(t._id),
      code: t.code,
      vehicle: t.vehicle,
      driverName: t.driverName,
      driverPhone: t.driverPhone,
      patientName: t.patientName,
      callerPhone: t.callerPhone,
      complaint: t.complaint,
      ageSex: t.ageSex,
      priority: t.priority,
      pickupAddress: t.pickupAddress,
      pickup: t.pickupLat != null && t.pickupLng != null ? { lat: t.pickupLat, lng: t.pickupLng } : null,
      status: t.status,
      events: t.events ?? [],
      last: t.last ?? null,
      distanceKm: t.distanceKm ?? null,
      etaMinutes: t.etaMinutes ?? null,
      erExpectedId: t.erExpectedId || null,
      linkExpiresAt: t.tokenExpiresAt,
      createdAt: t.createdAt,
      createdByName: t.createdByName,
      phase: alertPhase(t),
      assignedTo: t.assignedTo ?? null,
      source: t.source ?? 'dispatch',
      pickupLabel: t.pickupLabel ?? '',
      pickedUpAt: (t.events ?? []).find((e) => e.status === 'to-hospital')?.at ?? null,
      notifications: (t.notifications ?? []).map((n) => ({ to: n.to, phase: n.phase, status: n.status, error: n.error || undefined, at: n.at })),
      acks: (t.acks ?? []).map((a) => ({ userId: a.userId, name: a.name, role: a.role, phase: a.phase, at: a.at })),
      ...(withTrack ? { track: (t.track ?? []).map((p) => ({ lat: p.lat, lng: p.lng, at: p.at })) } : {}),
    };
  }
}
