import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

// The nurse workstation's own records. Each one names the patient by UHID and, while they are in, the admission.
// Times are real Dates; the screens format them.

export const NURSING_TASK_KINDS = ['vitals', 'medication', 'iv', 'sample', 'dressing', 'assessment', 'hygiene', 'mobility', 'other'] as const;
export const NURSING_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export const NURSING_TASK_STATUSES = ['pending', 'in-progress', 'completed', 'cancelled'] as const;

@Schema({ _id: false })
export class ActorStamp {
  @Prop({ required: true }) id: string;
  @Prop({ required: true }) name: string;
}
export const ActorStampSchema = SchemaFactory.createForClass(ActorStamp);

/** A nursing task: a check, a dressing, an IV change. Recurring ward work (vitals, doses, samples) is not stored; the board derives it. */
@Schema({ timestamps: true })
export class NursingTask {
  @Prop({ required: true, index: true }) uhid: string;
  @Prop({ required: true }) patientName: string;
  @Prop({ type: MongooseSchema.Types.ObjectId, index: true }) admission?: Types.ObjectId;
  @Prop({ required: true }) title: string;
  @Prop({ default: '' }) detail: string;
  @Prop({ type: String, enum: NURSING_TASK_KINDS, default: 'other' }) kind: string;
  @Prop({ type: String, enum: NURSING_PRIORITIES, default: 'normal' }) priority: string;
  @Prop({ type: Date, required: true, index: true }) dueAt: Date;
  @Prop({ type: String, enum: NURSING_TASK_STATUSES, default: 'pending', index: true }) status: string;
  @Prop({ default: '' }) notes: string;
  @Prop({ type: ActorStampSchema, required: true }) createdBy: ActorStamp;
  @Prop({ type: Date }) startedAt?: Date;
  @Prop({ type: ActorStampSchema }) completedBy?: ActorStamp;
  @Prop({ type: Date }) completedAt?: Date;
  @Prop({ default: 0 }) snoozeCount: number;
}
export type NursingTaskDocument = NursingTask & Document;
export const NursingTaskSchema = SchemaFactory.createForClass(NursingTask);

export const DOSE_OUTCOMES = ['given', 'skipped', 'held'] as const;

/** One dose on the medication administration record: given, skipped or held, against a slot of a medicine. */
@Schema({ timestamps: true })
export class MedAdministration {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, index: true }) medication: Types.ObjectId;
  @Prop({ required: true, index: true }) uhid: string;
  @Prop({ required: true }) medicine: string;
  @Prop({ required: true }) dose: string;
  /** The dose's planned time; for an SOS dose, when it was given. */
  @Prop({ type: Date, required: true, index: true }) slot: Date;
  @Prop({ type: String, enum: DOSE_OUTCOMES, required: true }) outcome: string;
  @Prop({ default: '' }) reason: string;
  @Prop({ default: '' }) note: string;
  @Prop({ type: ActorStampSchema, required: true }) by: ActorStamp;
  @Prop({ type: Date, required: true }) at: Date;
}
export type MedAdministrationDocument = MedAdministration & Document;
export const MedAdministrationSchema = SchemaFactory.createForClass(MedAdministration);
MedAdministrationSchema.index({ medication: 1, slot: 1 }, { unique: true });

/** One fluid entry on the intake and output chart. */
@Schema({ timestamps: true })
export class IoEntry {
  @Prop({ required: true, index: true }) uhid: string;
  @Prop({ type: MongooseSchema.Types.ObjectId }) admission?: Types.ObjectId;
  @Prop({ type: String, enum: ['intake', 'output'], required: true }) direction: string;
  @Prop({ required: true }) kind: string;
  @Prop({ required: true, min: 1, max: 5000 }) volumeMl: number;
  @Prop({ type: Date, required: true, index: true }) at: Date;
  @Prop({ default: '' }) note: string;
  @Prop({ type: ActorStampSchema, required: true }) by: ActorStamp;
}
export type IoEntryDocument = IoEntry & Document;
export const IoEntrySchema = SchemaFactory.createForClass(IoEntry);

export const NOTE_TYPES = ['general', 'medication', 'assessment', 'io', 'wound', 'procedure', 'critical'] as const;

/** A nursing note. An important or critical note waits for a second person to read it. */
@Schema({ timestamps: true })
export class NursingNote {
  @Prop({ required: true, index: true }) uhid: string;
  @Prop({ required: true }) patientName: string;
  @Prop({ type: MongooseSchema.Types.ObjectId }) admission?: Types.ObjectId;
  @Prop({ type: String, enum: NOTE_TYPES, default: 'general' }) type: string;
  @Prop({ required: true }) text: string;
  @Prop({ type: [String], default: [] }) tags: string[];
  @Prop({ default: false }) important: boolean;
  @Prop({ type: ActorStampSchema, required: true }) by: ActorStamp;
  @Prop({ type: Date, required: true, index: true }) at: Date;
  @Prop({ type: ActorStampSchema }) reviewedBy?: ActorStamp;
  @Prop({ type: Date }) reviewedAt?: Date;
}
export type NursingNoteDocument = NursingNote & Document;
export const NursingNoteSchema = SchemaFactory.createForClass(NursingNote);

export const REQUEST_TYPES = ['bathroom', 'water', 'food', 'pain', 'bed-adjustment', 'call-bell', 'medication', 'other'] as const;
export const REQUEST_STATUSES = ['pending', 'in-progress', 'resolved'] as const;

@Schema({ _id: false })
export class RequestEvent {
  @Prop({ type: Date, required: true }) at: Date;
  @Prop({ required: true }) text: string;
  @Prop({ default: '' }) by: string;
}
export const RequestEventSchema = SchemaFactory.createForClass(RequestEvent);

/** A patient's call: the bell, or a need told to staff. */
@Schema({ timestamps: true })
export class PatientRequest {
  @Prop({ required: true, index: true }) uhid: string;
  @Prop({ required: true }) patientName: string;
  @Prop({ type: MongooseSchema.Types.ObjectId }) admission?: Types.ObjectId;
  @Prop({ default: '' }) bedLabel: string;
  @Prop({ type: String, enum: REQUEST_TYPES, required: true }) type: string;
  @Prop({ type: String, enum: NURSING_PRIORITIES, default: 'normal' }) priority: string;
  @Prop({ type: String, enum: REQUEST_STATUSES, default: 'pending', index: true }) status: string;
  @Prop({ default: '' }) note: string;
  @Prop({ type: String, enum: ['call-bell', 'staff', 'family'], default: 'call-bell' }) via: string;
  @Prop({ type: ActorStampSchema }) assignedTo?: ActorStamp;
  @Prop({ type: Date, required: true, index: true }) raisedAt: Date;
  @Prop({ type: Date }) respondedAt?: Date;
  @Prop({ type: Date }) resolvedAt?: Date;
  @Prop({ type: [RequestEventSchema], default: [] }) timeline: RequestEvent[];
}
export type PatientRequestDocument = PatientRequest & Document;
export const PatientRequestSchema = SchemaFactory.createForClass(PatientRequest);

@Schema({ _id: false })
export class HandoverAction {
  @Prop({ required: true }) text: string;
  @Prop({ default: false }) done: boolean;
}
export const HandoverActionSchema = SchemaFactory.createForClass(HandoverAction);

/** One shift's handover: the outgoing nurse's notes, the patients gone through, and the questions for the next shift. */
@Schema({ timestamps: true })
export class ShiftHandover {
  /** "2026-11-30:day:GWB" (the day the shift starts, the shift, the ward or ALL). */
  @Prop({ required: true, unique: true }) key: string;
  @Prop({ required: true }) shift: string;
  @Prop({ required: true }) ward: string;
  @Prop({ type: Date, required: true }) shiftStart: Date;
  @Prop({ default: '' }) summary: string;
  @Prop({ type: [HandoverActionSchema], default: [] }) actions: HandoverAction[];
  @Prop({ type: [HandoverActionSchema], default: [] }) questions: HandoverAction[];
  /** UHIDs gone through with the incoming nurse. */
  @Prop({ type: [String], default: [] }) reviewed: string[];
  @Prop({ type: String, enum: ['draft', 'completed'], default: 'draft' }) status: string;
  @Prop({ type: ActorStampSchema }) givenBy?: ActorStamp;
  @Prop({ default: '' }) receivedBy: string;
  @Prop({ type: Date }) completedAt?: Date;
  /** What the board showed when it was completed, kept for the record. */
  @Prop({ type: Object }) snapshot?: Record<string, unknown>;
}
export type ShiftHandoverDocument = ShiftHandover & Document;
export const ShiftHandoverSchema = SchemaFactory.createForClass(ShiftHandover);

export const SUPPLY_CATEGORIES = ['Consumables', 'Medicines', 'IV Fluids', 'Dressings', 'Linen'] as const;

/** An item in the ward store. */
@Schema({ timestamps: true })
export class SupplyItem {
  @Prop({ required: true, unique: true }) code: string;
  @Prop({ required: true }) name: string;
  @Prop({ type: String, enum: SUPPLY_CATEGORIES, required: true }) category: string;
  @Prop({ required: true }) unit: string;
  @Prop({ required: true, min: 0 }) stock: number;
  @Prop({ required: true, min: 0 }) minLevel: number;
}
export type SupplyItemDocument = SupplyItem & Document;
export const SupplyItemSchema = SchemaFactory.createForClass(SupplyItem);

/** A change to the ward store: used on a patient, restocked, or counted. */
@Schema({ timestamps: true })
export class SupplyMovement {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, index: true }) item: Types.ObjectId;
  @Prop({ type: String, enum: ['use', 'restock', 'count'], required: true }) kind: string;
  /** Signed: negative for use. */
  @Prop({ required: true }) change: number;
  @Prop({ required: true }) balance: number;
  @Prop({ default: '' }) note: string;
  @Prop({ type: ActorStampSchema, required: true }) by: ActorStamp;
  @Prop({ type: Date, required: true, index: true }) at: Date;
}
export type SupplyMovementDocument = SupplyMovement & Document;
export const SupplyMovementSchema = SchemaFactory.createForClass(SupplyMovement);

@Schema({ _id: false })
export class SupplyRequestLine {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true }) item: Types.ObjectId;
  @Prop({ required: true }) name: string;
  @Prop({ required: true, min: 1 }) qty: number;
}
export const SupplyRequestLineSchema = SchemaFactory.createForClass(SupplyRequestLine);

/** A request to the main store for the ward. Receiving it restocks the ward store. */
@Schema({ timestamps: true })
export class SupplyRequest {
  @Prop({ required: true, unique: true }) number: string;
  @Prop({ type: [SupplyRequestLineSchema], required: true }) lines: SupplyRequestLine[];
  @Prop({ type: String, enum: ['requested', 'received', 'cancelled'], default: 'requested', index: true }) status: string;
  @Prop({ default: '' }) note: string;
  @Prop({ type: ActorStampSchema, required: true }) by: ActorStamp;
  @Prop({ type: Date, required: true }) at: Date;
  @Prop({ type: ActorStampSchema }) closedBy?: ActorStamp;
  @Prop({ type: Date }) closedAt?: Date;
}
export type SupplyRequestDocument = SupplyRequest & Document;
export const SupplyRequestSchema = SchemaFactory.createForClass(SupplyRequest);

export const EQUIPMENT_STATUSES = ['available', 'in-use', 'maintenance', 'out-of-service'] as const;

/** A piece of ward equipment. */
@Schema({ timestamps: true })
export class Equipment {
  @Prop({ required: true, unique: true }) code: string;
  @Prop({ required: true }) name: string;
  @Prop({ required: true }) type: string;
  @Prop({ required: true }) location: string;
  @Prop({ type: String, enum: EQUIPMENT_STATUSES, default: 'available', index: true }) status: string;
  /** The patient it is on, while in use. */
  @Prop({ default: '' }) assignedUhid: string;
  @Prop({ default: '' }) assignedName: string;
  @Prop({ type: Date }) lastServiceAt?: Date;
  @Prop({ type: Date }) nextServiceAt?: Date;
  @Prop({ default: '' }) issue: string;
  @Prop({ type: Date }) statusSince?: Date;
  @Prop({ default: '' }) statusBy: string;
}
export type EquipmentDocument = Equipment & Document;
export const EquipmentSchema = SchemaFactory.createForClass(Equipment);
