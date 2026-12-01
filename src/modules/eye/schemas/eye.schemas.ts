import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';

// The eye hospital keeps its own records, apart from the main hospital's patients: an eye account never sees those,
// and the main hospital's staff never see these (RolesGuard).

/** Where an OPD visit is in the eye clinic's day, in order. */
export const EYE_STAGES = ['registered', 'vision', 'dilation', 'doctor', 'counselling', 'optical', 'billing', 'done'] as const;
export type EyeStage = (typeof EYE_STAGES)[number];

export const VISIT_TYPES = ['new', 'review', 'post-op', 'emergency'] as const;
export const PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export const QUEUE_STATUSES = ['waiting', 'called', 'in-progress', 'on-hold'] as const;

export const SURGERY_STATUSES = ['advised', 'scheduled', 'pre-op', 'in-ot', 'done', 'cancelled'] as const;
export type SurgeryStatus = (typeof SURGERY_STATUSES)[number];

export const OPTICAL_STATUSES = ['ordered', 'in-lab', 'ready', 'delivered', 'cancelled'] as const;
export type OpticalStatus = (typeof OPTICAL_STATUSES)[number];

// ---------- patient ----------

export type EyePatientDocument = EyePatient & Document;

@Schema({ timestamps: true, collection: 'eye_patients' })
export class EyePatient {
  /** Medical record number, EYE-000123. */
  @Prop({ required: true, unique: true })
  mrn: string;

  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ default: 0 })
  age: number;

  @Prop({ default: '' })
  sex: string;

  @Prop({ default: '' })
  phone: string;

  @Prop({ default: '' })
  city: string;

  /** Systemic conditions that change eye care: diabetes, hypertension, asthma, on blood thinners… */
  @Prop({ type: [String], default: [] })
  systemic: string[];

  @Prop({ default: '' })
  allergies: string;

  /** Spectacle wearer before this hospital, and since when. */
  @Prop({ default: '' })
  ocularHistory: string;

  /** Small face photo (data: URL, ~256 px) taken at registration. */
  @Prop({ default: '' }) photo: string;
  @Prop({ default: '' }) address: string;
  @Prop({ default: '' }) guardianName: string;
  /** Aadhaar, ABHA, voter ID…; only the type and the last digits are stored. */
  @Prop({ default: '' }) idType: string;
  @Prop({ default: '' }) idLast4: string;
  /** Self, Camp, Doctor referral, Insurance, Old patient… */
  @Prop({ default: '' }) referralSource: string;
  @Prop({ default: '' }) insuranceScheme: string;
  @Prop({ default: '' }) insuranceId: string;
  @Prop({ default: '' }) branch: string;
}
export const EyePatientSchema = SchemaFactory.createForClass(EyePatient);
EyePatientSchema.index({ name: 'text' });
EyePatientSchema.index({ phone: 1 });

// ---------- OPD visit ----------

export type EyeVisitDocument = EyeVisit & Document;

@Schema({ _id: false })
export class StageMark {
  @Prop({ required: true }) stage: string;
  @Prop({ required: true }) at: Date;
  @Prop({ default: '' }) by: string;
}
const StageMarkSchema = SchemaFactory.createForClass(StageMark);

@Schema({ _id: false })
export class EyeDiagnosis {
  /** RE, LE or BE (both eyes). */
  @Prop({ required: true }) eye: string;
  @Prop({ required: true }) name: string;
  @Prop({ default: '' }) code: string;
}
const EyeDiagnosisSchema = SchemaFactory.createForClass(EyeDiagnosis);

@Schema({ _id: false })
export class EyeDrop {
  @Prop({ required: true }) name: string;
  @Prop({ default: 'BE' }) eye: string;
  @Prop({ default: '' }) frequency: string;
  @Prop({ default: '' }) duration: string;
  @Prop({ default: '' }) instructions: string;
}
const EyeDropSchema = SchemaFactory.createForClass(EyeDrop);

@Schema({ timestamps: true, collection: 'eye_visits' })
export class EyeVisit {
  @Prop({ type: Types.ObjectId, ref: 'EyePatient', required: true, index: true })
  patientId: Types.ObjectId;

  @Prop({ required: true }) mrn: string;
  @Prop({ required: true }) patientName: string;
  @Prop({ default: 0 }) age: number;
  @Prop({ default: '' }) sex: string;

  /** Clinic day, YYYY-MM-DD. */
  @Prop({ required: true, index: true }) date: string;
  /** The day's token number, from 1. */
  @Prop({ required: true }) token: number;

  @Prop({ type: String, enum: VISIT_TYPES, default: 'new' }) visitType: string;
  @Prop({ default: '' }) complaint: string;
  @Prop({ default: '' }) doctor: string;
  /** Speciality clinic: Cataract & IOL, Glaucoma, Vitreo-Retina, Cornea… */
  @Prop({ default: 'Comprehensive Ophthalmology' }) department: string;
  @Prop({ default: '' }) room: string;
  @Prop({ type: String, enum: PRIORITIES, default: 'normal' }) priority: string;
  /** Where the patient is inside the current stage: waiting, called (sent for), in-progress, on-hold. */
  @Prop({ type: String, enum: QUEUE_STATUSES, default: 'waiting' }) queueStatus: string;
  /** Place in the current stage's queue (stage change, skip and hold move it). */
  @Prop({ type: Date, default: () => new Date() }) queuedAt: Date;
  @Prop({ type: Types.ObjectId, default: null }) appointmentId: Types.ObjectId | null;
  @Prop({ type: Types.ObjectId, default: null }) pharmacyBillId: Types.ObjectId | null;
  @Prop({ default: '' }) branch: string;
  /** Desk notes (who, when, what) added from the queue, screening or consultation. */
  @Prop({ type: [SchemaTypes.Mixed], default: [] }) notes: { at: Date; by: string; text: string }[];
  /** The last AI second opinion, kept so the copilot shows it straight away. */
  @Prop({ type: SchemaTypes.Mixed, default: null }) aiAssist: Record<string, any> | null;

  @Prop({ type: String, enum: EYE_STAGES, default: 'vision', index: true }) stage: EyeStage;
  @Prop({ type: [StageMarkSchema], default: [] }) stageLog: StageMark[];
  /** When dilating drops went in; the pupil is ready about 30 minutes later. */
  @Prop({ type: Date, default: null }) dilatedAt: Date | null;

  /** Optometry: visual acuity, IOP, auto-refraction, subjective refraction, keratometry, colour vision. */
  @Prop({ type: SchemaTypes.Mixed, default: null }) workup: Record<string, any> | null;
  @Prop({ default: '' }) workupBy: string;

  /** Ophthalmologist: slit lamp (anterior segment) and fundus for each eye. */
  @Prop({ type: SchemaTypes.Mixed, default: null }) exam: Record<string, any> | null;
  @Prop({ type: [EyeDiagnosisSchema], default: [] }) diagnoses: EyeDiagnosis[];
  @Prop({ type: [EyeDropSchema], default: [] }) drops: EyeDrop[];
  /** Spectacle prescription given at this visit (sph/cyl/axis/add per eye, PD, lens advice). */
  @Prop({ type: SchemaTypes.Mixed, default: null }) glassesRx: Record<string, any> | null;
  @Prop({ default: '' }) advice: string;
  @Prop({ default: '' }) followUpDate: string;
  @Prop({ default: false }) surgeryAdvised: boolean;
  @Prop({ default: '' }) examBy: string;
  @Prop({ type: Date, default: null }) examAt: Date | null;
}
export const EyeVisitSchema = SchemaFactory.createForClass(EyeVisit);
EyeVisitSchema.index({ date: 1, token: 1 }, { unique: true });

// ---------- surgery ----------

export type EyeSurgeryDocument = EyeSurgery & Document;

@Schema({ _id: false })
export class PostOpReview {
  /** Day 1, Week 1, Month 1… */
  @Prop({ required: true }) label: string;
  @Prop({ required: true }) date: string;
  @Prop({ default: '' }) va: string;
  @Prop({ default: '' }) iop: string;
  @Prop({ default: '' }) notes: string;
  @Prop({ default: '' }) by: string;
}
const PostOpReviewSchema = SchemaFactory.createForClass(PostOpReview);

@Schema({ timestamps: true, collection: 'eye_surgeries' })
export class EyeSurgery {
  @Prop({ type: Types.ObjectId, ref: 'EyePatient', required: true, index: true }) patientId: Types.ObjectId;
  @Prop({ required: true }) mrn: string;
  @Prop({ required: true }) patientName: string;
  @Prop({ default: 0 }) age: number;
  @Prop({ default: '' }) sex: string;
  @Prop({ type: Types.ObjectId, default: null }) visitId: Types.ObjectId | null;

  /** RE or LE. */
  @Prop({ required: true }) eye: string;
  @Prop({ required: true }) procedure: string;
  @Prop({ default: '' }) anaesthesia: string;
  @Prop({ default: '' }) surgeon: string;
  /** YYYY-MM-DD; empty until booked. */
  @Prop({ default: '', index: true }) date: string;
  @Prop({ default: '' }) time: string;
  @Prop({ default: '' }) theatre: string;

  @Prop({ type: String, enum: SURGERY_STATUSES, default: 'advised' }) status: SurgeryStatus;

  /** A-scan / IOL master: axial length, K1, K2, ACD, formula, A-constant, target refraction. */
  @Prop({ type: SchemaTypes.Mixed, default: null }) biometry: Record<string, any> | null;
  /** Chosen lens: type, brand, model, power. */
  @Prop({ type: SchemaTypes.Mixed, default: null }) iol: Record<string, any> | null;
  /** Fitness and checks before theatre, each true when done. */
  @Prop({ type: SchemaTypes.Mixed, default: {} }) checklist: Record<string, boolean>;
  @Prop({ default: '' }) preOpNotes: string;
  @Prop({ default: '' }) operativeNotes: string;
  @Prop({ default: '' }) complications: string;
  @Prop({ default: 0 }) packagePrice: number;
  @Prop({ type: [PostOpReviewSchema], default: [] }) reviews: PostOpReview[];
  /** Day-care ward nursing: checks, vitals, drops given, discharge. */
  @Prop({ type: SchemaTypes.Mixed, default: {} }) nursing: Record<string, any>;
}
export const EyeSurgerySchema = SchemaFactory.createForClass(EyeSurgery);

// ---------- optical shop ----------

export type OpticalOrderDocument = OpticalOrder & Document;

@Schema({ timestamps: true, collection: 'eye_optical_orders' })
export class OpticalOrder {
  @Prop({ required: true, unique: true }) orderNo: string;
  @Prop({ type: Types.ObjectId, ref: 'EyePatient', required: true, index: true }) patientId: Types.ObjectId;
  @Prop({ required: true }) mrn: string;
  @Prop({ required: true }) patientName: string;
  @Prop({ default: '' }) phone: string;
  @Prop({ type: Types.ObjectId, default: null }) visitId: Types.ObjectId | null;
  /** The prescription the lenses are cut to (copied from the visit). */
  @Prop({ type: SchemaTypes.Mixed, default: null }) rx: Record<string, any> | null;
  @Prop({ default: '' }) frame: string;
  @Prop({ type: Types.ObjectId, default: null }) frameStockId: Types.ObjectId | null;
  @Prop({ default: 0 }) framePrice: number;
  @Prop({ default: '' }) lensType: string;
  @Prop({ default: '' }) lensMaterial: string;
  @Prop({ type: [String], default: [] }) coatings: string[];
  @Prop({ default: 0 }) lensPrice: number;
  @Prop({ default: 0 }) total: number;
  @Prop({ default: 0 }) advance: number;
  @Prop({ default: '' }) dueDate: string;
  @Prop({ type: String, enum: OPTICAL_STATUSES, default: 'ordered' }) status: OpticalStatus;
  @Prop({ type: Date, default: null }) deliveredAt: Date | null;
}
export const OpticalOrderSchema = SchemaFactory.createForClass(OpticalOrder);

// ---------- billing ----------

export type EyeBillDocument = EyeBill & Document;

@Schema({ _id: false })
export class EyeBillItem {
  @Prop({ required: true }) label: string;
  @Prop({ default: '' }) category: string;
  @Prop({ default: 1 }) qty: number;
  @Prop({ default: 0 }) rate: number;
  /** GST % included in the amount (optical goods 12%; medical services 0). */
  @Prop({ default: 0 }) gstRate: number;
  @Prop({ type: Types.ObjectId, default: null }) stockId: Types.ObjectId | null;
  @Prop({ default: '' }) batch: string;
  @Prop({ required: true }) amount: number;
}
const PaymentSchema = SchemaFactory.createForClass(
  (() => {
    @Schema({ _id: false })
    class Payment {
      @Prop({ required: true }) mode: string;
      @Prop({ required: true }) amount: number;
      @Prop({ default: '' }) ref: string;
      @Prop({ type: Date, default: () => new Date() }) at: Date;
      @Prop({ default: '' }) by: string;
    }
    return Payment;
  })(),
);
const EyeBillItemSchema = SchemaFactory.createForClass(EyeBillItem);

@Schema({ timestamps: true, collection: 'eye_bills' })
export class EyeBill {
  @Prop({ required: true, unique: true }) billNo: string;
  @Prop({ type: Types.ObjectId, ref: 'EyePatient', required: true, index: true }) patientId: Types.ObjectId;
  @Prop({ required: true }) mrn: string;
  @Prop({ required: true }) patientName: string;
  @Prop({ type: Types.ObjectId, default: null }) visitId: Types.ObjectId | null;
  @Prop({ required: true, index: true }) date: string;
  @Prop({ type: [EyeBillItemSchema], default: [] }) items: EyeBillItem[];
  /** OPD, Pharmacy, Optical, Surgery. */
  @Prop({ default: 'OPD', index: true }) category: string;
  @Prop({ default: 0 }) discount: number;
  @Prop({ default: '' }) discountReason: string;
  @Prop({ default: 0 }) gstAmount: number;
  @Prop({ default: 0 }) total: number;
  @Prop({ default: 0 }) paid: number;
  @Prop({ default: '' }) paymentMode: string;
  @Prop({ type: [PaymentSchema], default: [] }) payments: { mode: string; amount: number; ref: string; at: Date; by: string }[];
  @Prop({ default: 0 }) refunded: number;
  @Prop({ default: '' }) insuranceScheme: string;
  @Prop({ default: '' }) claimNo: string;
  /** unpaid, partial or paid. */
  @Prop({ default: 'unpaid' }) status: string;
  @Prop({ default: '' }) createdBy: string;
}
export const EyeBillSchema = SchemaFactory.createForClass(EyeBill);

// ---------- counters ----------

export type EyeCounterDocument = EyeCounter & Document;

/** Running numbers for MRNs, optical orders and bills. */
@Schema({ collection: 'eye_counters' })
export class EyeCounter {
  @Prop({ required: true, unique: true }) key: string;
  @Prop({ default: 0 }) seq: number;
}
export const EyeCounterSchema = SchemaFactory.createForClass(EyeCounter);

// ---------- investigations (OCT, fundus photo, fields, biometry…) with images and the AI read ----------

export const INVESTIGATION_TESTS = [
  'Fundus photograph',
  'OCT macula',
  'OCT RNFL (glaucoma)',
  'Visual field (perimetry)',
  'Slit-lamp / anterior segment photo',
  'A-scan biometry',
  'B-scan ultrasound',
  'Corneal topography',
  'FFA (fluorescein angiography)',
] as const;

export type EyeInvestigationDocument = EyeInvestigation & Document;

@Schema({ timestamps: true, collection: 'eye_investigations' })
export class EyeInvestigation {
  @Prop({ type: Types.ObjectId, ref: 'EyePatient', required: true, index: true }) patientId: Types.ObjectId;
  @Prop({ required: true }) mrn: string;
  @Prop({ required: true }) patientName: string;
  @Prop({ default: 0 }) age: number;
  @Prop({ default: '' }) sex: string;
  @Prop({ type: Types.ObjectId, default: null }) visitId: Types.ObjectId | null;
  @Prop({ required: true }) test: string;
  /** RE, LE or BE. */
  @Prop({ default: 'BE' }) eye: string;
  @Prop({ required: true, index: true }) date: string;
  /** ordered → done (images in) → reported (doctor signed). */
  @Prop({ default: 'ordered' }) status: string;
  /** Image locations: a path on the web app (/demo/eye/…) or a data: URL from an upload. */
  @Prop({ type: [String], default: [] }) images: string[];
  @Prop({ default: '' }) findings: string;
  @Prop({ default: '' }) report: string;
  @Prop({ default: '' }) orderedBy: string;
  @Prop({ default: '' }) reportedBy: string;
  /** The AI's preliminary read, for the doctor to check. */
  @Prop({ type: SchemaTypes.Mixed, default: null }) aiRead: Record<string, any> | null;
}
export const EyeInvestigationSchema = SchemaFactory.createForClass(EyeInvestigation);

// ---------- stock: IOLs by power, eye drops, consumables ----------

export type EyeStockDocument = EyeStock & Document;

@Schema({ timestamps: true, collection: 'eye_stock' })
export class EyeStock {
  /** IOL, Drop or Consumable. */
  @Prop({ required: true, index: true }) kind: string;
  @Prop({ required: true }) name: string;
  @Prop({ default: '' }) brand: string;
  /** IOL power in dioptres (0 for other items). */
  @Prop({ default: 0 }) power: number;
  @Prop({ default: 0 }) qty: number;
  @Prop({ default: 0 }) reorderLevel: number;
  @Prop({ default: 0 }) price: number;
  @Prop({ default: '' }) expiry: string;
  @Prop({ default: '' }) sku: string;
  @Prop({ default: '' }) batch: string;
  /** What the shelf item is for the counter: Pharmacy or Optical (IOL / OT items are neither). */
  @Prop({ default: '' }) counter: string;
  /** Optical goods carry 12% GST. */
  @Prop({ default: 0 }) gstRate: number;
}
export const EyeStockSchema = SchemaFactory.createForClass(EyeStock);

// ---------- outreach eye camps ----------

export type EyeCampDocument = EyeCamp & Document;

@Schema({ timestamps: true, collection: 'eye_camps' })
export class EyeCamp {
  @Prop({ required: true }) name: string;
  @Prop({ required: true }) place: string;
  @Prop({ required: true, index: true }) date: string;
  @Prop({ default: '' }) sponsor: string;
  @Prop({ default: '' }) team: string;
  /** planned → done */
  @Prop({ default: 'planned' }) status: string;
  @Prop({ default: 0 }) screened: number;
  @Prop({ default: 0 }) cataract: number;
  @Prop({ default: 0 }) refractive: number;
  @Prop({ default: 0 }) glassesGiven: number;
  @Prop({ default: 0 }) diabeticScreened: number;
  @Prop({ default: 0 }) referred: number;
  @Prop({ default: 0 }) surgeriesBooked: number;
  @Prop({ default: '' }) notes: string;
}
export const EyeCampSchema = SchemaFactory.createForClass(EyeCamp);

// ---------- appointments ----------

export const APPOINTMENT_STATUSES = ['confirmed', 'pending', 'cancelled', 'completed', 'no-show'] as const;
export type EyeAppointmentDocument = EyeAppointment & Document;

@Schema({ timestamps: true, collection: 'eye_appointments' })
export class EyeAppointment {
  @Prop({ required: true, index: true }) date: string;
  /** HH:MM, 24 h. */
  @Prop({ required: true }) time: string;
  @Prop({ type: Types.ObjectId, ref: 'EyePatient', default: null }) patientId: Types.ObjectId | null;
  @Prop({ required: true }) patientName: string;
  @Prop({ default: '' }) mrn: string;
  @Prop({ default: '' }) phone: string;
  @Prop({ default: 0 }) age: number;
  @Prop({ default: '' }) sex: string;
  @Prop({ required: true }) department: string;
  @Prop({ default: '' }) doctor: string;
  @Prop({ default: '' }) room: string;
  @Prop({ default: '' }) reason: string;
  /** Phone, WhatsApp, Walk-in desk, Website, Camp referral. */
  @Prop({ default: 'Phone' }) source: string;
  @Prop({ type: String, enum: APPOINTMENT_STATUSES, default: 'pending' }) status: string;
  @Prop({ type: Types.ObjectId, default: null }) visitId: Types.ObjectId | null;
  @Prop({ default: '' }) branch: string;
  @Prop({ default: '' }) notes: string;
}
export const EyeAppointmentSchema = SchemaFactory.createForClass(EyeAppointment);

// ---------- staff (doctors, optometrists, counsellors…) ----------

export type EyeStaffDocument = EyeStaff & Document;

@Schema({ timestamps: true, collection: 'eye_staff' })
export class EyeStaff {
  @Prop({ required: true }) name: string;
  /** Doctor, Optometrist, Counsellor, Nurse, Pharmacist, Optician, Receptionist. */
  @Prop({ required: true }) role: string;
  @Prop({ default: '' }) qualification: string;
  @Prop({ default: '' }) department: string;
  @Prop({ default: '' }) room: string;
  @Prop({ default: '' }) branch: string;
  @Prop({ default: '' }) timings: string;
  @Prop({ default: true }) active: boolean;
}
export const EyeStaffSchema = SchemaFactory.createForClass(EyeStaff);

// ---------- hospital settings: name, departments, rooms and equipment ----------

export type EyeSettingsDocument = EyeSettings & Document;

@Schema({ timestamps: true, collection: 'eye_settings' })
export class EyeSettings {
  @Prop({ default: 'main', unique: true }) key: string;
  @Prop({ default: 'Eye Hospital OS' }) productName: string;
  @Prop({ default: '' }) hospitalName: string;
  @Prop({ default: '' }) tagline: string;
  @Prop({ default: '' }) address: string;
  @Prop({ default: '' }) phone: string;
  @Prop({ default: '' }) accreditation: string;
  @Prop({ type: [String], default: [] }) branches: string[];
  @Prop({ type: [String], default: [] }) departments: string[];
  @Prop({ type: [String], default: [] }) insuranceSchemes: string[];
  /** { name, type: Consultation | Diagnostics | Waiting | OT | Optical | Pharmacy, capacity } */
  @Prop({ type: [SchemaTypes.Mixed], default: [] }) rooms: { name: string; type: string; capacity: number }[];
  /** { id, name, kind, room, status: available | in-use | maintenance } */
  @Prop({ type: [SchemaTypes.Mixed], default: [] }) equipment: { id: string; name: string; kind: string; room: string; status: string }[];
  /** Minutes a patient may wait before the queue flags them as late. */
  @Prop({ default: 30 }) waitTargetMinutes: number;
}
export const EyeSettingsSchema = SchemaFactory.createForClass(EyeSettings);

// ---------- patient feedback (satisfaction) ----------

export type EyeFeedbackDocument = EyeFeedback & Document;

@Schema({ timestamps: true, collection: 'eye_feedback' })
export class EyeFeedback {
  @Prop({ type: Types.ObjectId, ref: 'EyePatient', required: true }) patientId: Types.ObjectId;
  @Prop({ type: Types.ObjectId, default: null }) visitId: Types.ObjectId | null;
  @Prop({ required: true, index: true }) date: string;
  /** 1 to 5 stars. */
  @Prop({ required: true }) rating: number;
  @Prop({ default: '' }) comment: string;
  /** Where it was given: Billing desk, Optical, Pharmacy, Phone. */
  @Prop({ default: 'Billing desk' }) source: string;
}
export const EyeFeedbackSchema = SchemaFactory.createForClass(EyeFeedback);

// ---------- offers & discounts (optical and pharmacy counters) ----------

export type EyeOfferDocument = EyeOffer & Document;

@Schema({ timestamps: true, collection: 'eye_offers' })
export class EyeOffer {
  @Prop({ required: true }) name: string;
  /** Which stock kind it applies to (Frame, Sunglass, Contact lens…) or 'All optical'. */
  @Prop({ required: true }) appliesTo: string;
  @Prop({ required: true }) percent: number;
  @Prop({ default: '' }) from: string;
  @Prop({ default: '' }) to: string;
  @Prop({ default: true }) active: boolean;
}
export const EyeOfferSchema = SchemaFactory.createForClass(EyeOffer);
