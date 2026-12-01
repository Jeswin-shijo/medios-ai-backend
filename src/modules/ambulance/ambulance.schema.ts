import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export const TRIP_STATUSES = ['dispatched', 'to-scene', 'at-scene', 'to-hospital', 'arrived', 'cancelled'] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];
export const TRIP_PRIORITIES = ['critical', 'urgent', 'normal'] as const;
export type TripPriority = (typeof TRIP_PRIORITIES)[number];

@Schema({ _id: false })
export class GeoPoint {
  @Prop({ required: true }) lat: number;
  @Prop({ required: true }) lng: number;
  /** Metres, as the phone reported it. */
  @Prop() accuracy?: number;
  @Prop() speedKmh?: number;
  @Prop() heading?: number;
  @Prop({ required: true }) at: Date;
}
const GeoPointSchema = SchemaFactory.createForClass(GeoPoint);

@Schema({ _id: false })
export class TripEvent {
  @Prop({ required: true, type: String, enum: TRIP_STATUSES }) status: TripStatus;
  @Prop({ required: true }) at: Date;
  /** "driver", or the staff member's name. */
  @Prop({ default: '' }) by: string;
}
const TripEventSchema = SchemaFactory.createForClass(TripEvent);

/** A staff member saying they have seen the alert and are on it, for one phase of the run. */
@Schema({ _id: false })
export class TripAck {
  @Prop({ required: true }) userId: string;
  @Prop({ required: true }) name: string;
  @Prop({ default: '' }) role: string;
  /** 'dispatch' while the ambulance goes to the patient, 'incoming' once it heads to the hospital. */
  @Prop({ required: true }) phase: string;
  @Prop({ required: true }) at: Date;
}
const TripAckSchema = SchemaFactory.createForClass(TripAck);

@Schema({ _id: false })
export class TripNotification {
  @Prop({ required: true }) to: string;
  @Prop({ required: true }) phase: string;
  /** sent, simulated (development), failed or off. */
  @Prop({ required: true }) status: string;
  @Prop({ default: '' }) error: string;
  @Prop({ required: true }) at: Date;
}
const TripNotificationSchema = SchemaFactory.createForClass(TripNotification);

/** The doctor who took the case: the first "I'm on it". Later alerts for the run go to them alone. */
@Schema({ _id: false })
export class TripAssignee {
  @Prop({ required: true }) userId: string;
  @Prop({ required: true }) name: string;
  @Prop({ default: '' }) role: string;
  @Prop({ required: true }) at: Date;
}
const TripAssigneeSchema = SchemaFactory.createForClass(TripAssignee);

/** One ambulance run: dispatched to a patient, then (usually) back to the hospital, tracked by the driver's phone. */
@Schema({ timestamps: true })
export class AmbulanceTrip {
  @Prop({ required: true, unique: true }) code: string;
  @Prop({ required: true }) vehicle: string;
  @Prop({ required: true }) driverName: string;
  @Prop({ default: '' }) driverPhone: string;

  @Prop({ default: '' }) patientName: string;
  @Prop({ default: '' }) callerPhone: string;
  @Prop({ required: true }) complaint: string;
  @Prop({ default: '' }) ageSex: string;
  @Prop({ required: true, type: String, enum: TRIP_PRIORITIES, default: 'urgent' }) priority: TripPriority;

  @Prop({ default: '' }) pickupAddress: string;
  @Prop({ type: Number, default: null }) pickupLat: number | null;
  @Prop({ type: Number, default: null }) pickupLng: number | null;

  @Prop({ required: true, type: String, enum: TRIP_STATUSES, default: 'dispatched', index: true }) status: TripStatus;
  @Prop({ type: [TripEventSchema], default: [] }) events: TripEvent[];

  /** SHA-256 of the driver's link token; the token itself is shown once. */
  @Prop({ required: true, select: false }) tokenHash: string;
  @Prop({ required: true }) tokenExpiresAt: Date;

  @Prop({ type: GeoPointSchema, default: null }) last: GeoPoint | null;
  /** The route so far (thinned), oldest first. */
  @Prop({ type: [GeoPointSchema], default: [] }) track: GeoPoint[];

  /** To the patient while going there, to the hospital after pick-up. */
  @Prop({ type: Number, default: null }) distanceKm: number | null;
  @Prop({ type: Number, default: null }) etaMinutes: number | null;

  /** The ER "expected arrival" card made when the ambulance heads to the hospital. */
  @Prop({ default: '' }) erExpectedId: string;
  @Prop({ default: '' }) createdByName: string;
  @Prop({ type: [TripAckSchema], default: [] }) acks: TripAck[];
  @Prop({ type: TripAssigneeSchema, default: null }) assignedTo: TripAssignee | null;
  /** 'dispatch' (the hospital sent it) or 'driver' (the driver started it from the driver app, e.g. an accident). */
  @Prop({ default: 'dispatch' }) source: string;
  /** The signed-in driver who started or resumed the run (driver app). */
  @Prop({ default: '', index: true }) driverUserId: string;
  /** A readable place name for the pick-up point (from the map), when no address was typed. */
  @Prop({ default: '' }) pickupLabel: string;
  /** WhatsApp alerts sent for this run (one per number per phase). */
  @Prop({ type: [TripNotificationSchema], default: [] }) notifications: TripNotification[];
}

export type AmbulanceTripDocument = AmbulanceTrip & Document<Types.ObjectId>;
export const AmbulanceTripSchema = SchemaFactory.createForClass(AmbulanceTrip);
AmbulanceTripSchema.index({ status: 1, updatedAt: -1 });

/** Where the hospital is (the ambulances' destination). One document. */
@Schema({ timestamps: true })
export class AmbulanceBase {
  @Prop({ required: true, default: 'hospital', unique: true }) key: string;
  @Prop({ type: Number, default: null }) lat: number | null;
  @Prop({ type: Number, default: null }) lng: number | null;
  @Prop({ default: '' }) label: string;
  /** Mobiles that get a WhatsApp alert for every urgent or critical run (doctors on call, ER in-charge). */
  @Prop({ type: [String], default: [] }) alertNumbers: string[];
}
export type AmbulanceBaseDocument = AmbulanceBase & Document<Types.ObjectId>;
export const AmbulanceBaseSchema = SchemaFactory.createForClass(AmbulanceBase);
