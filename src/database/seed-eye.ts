import mongoose, { Types } from 'mongoose';
import * as bcrypt from 'bcryptjs';
import { existsSync } from 'fs';
import { join } from 'path';
import { User, UserRole, UserSchema } from '../modules/users/schemas/user.schema';
import {
  EyeAppointment,
  EyeAppointmentSchema,
  EyeBill,
  EyeBillSchema,
  EyeCamp,
  EyeCampSchema,
  EyeCounter,
  EyeCounterSchema,
  EyeInvestigation,
  EyeInvestigationSchema,
  EyePatient,
  EyePatientSchema,
  EyeSettings,
  EyeSettingsSchema,
  EyeFeedback,
  EyeFeedbackSchema,
  EyeOffer,
  EyeOfferSchema,
  EyeStaff,
  EyeStaffSchema,
  EyeStock,
  EyeStockSchema,
  EyeSurgery,
  EyeSurgerySchema,
  EyeVisit,
  EyeVisitSchema,
  OpticalOrder,
  OpticalOrderSchema,
} from '../modules/eye/schemas/eye.schemas';
import { EYE_PRICE_LIST, PRE_OP_CHECKS } from '../modules/eye/eye-catalog';
import { resolveDemoPassword } from './seed-password';

// Demo data for the Eye Hospital workstation (Bejan Singh Eye Hospital, Nagercoil), built around the day it runs:
// 30 days of history for the reports and charts, today's live OPD at every stage, appointments, surgery list,
// investigations with real retinal photos, pharmacy and optical stock. Touches only eye_* collections and the eye
// logins. Run on the morning of a demo:   npm run seed:eye
// Doctor names, departments, branches and insurance schemes are from the hospital's public website (bseh.org);
// the patients and their records are invented.

const envFile = join(__dirname, '..', '..', '.env');
if (!process.env.MONGODB_URI && existsSync(envFile)) process.loadEnvFile(envFile);
const MONGODB_URI = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/medios_hospital';

// ---------- helpers ----------
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOffset = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return iso(d);
};
const TODAY = iso(new Date());
const at = (day: string, hh: number, mm = 0) => new Date(`${day}T${pad(hh)}:${pad(Math.max(0, Math.min(59, mm)))}:00`);
/** Seeded random, so every run builds the same hospital. */
let seed = 20261202;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
const chance = (p: number) => rnd() < p;
const price = (label: string) => EYE_PRICE_LIST.find((p) => p.label === label)!.amount;

/** Today's clinic opened at 8:00; spread "minutes ago" so nothing lands before opening when seeded early. */
const now = new Date();
const opened = at(TODAY, 8, 0).getTime();
const span = Math.max(30, (now.getTime() - opened) / 60000);
const ago = (minutes: number) => new Date(now.getTime() - Math.min(minutes, span - 5) * 60000);

// ---------- the hospital ----------
const DEPARTMENTS = [
  'Cataract & IOL',
  'Glaucoma',
  'Vitreo-Retina',
  'Cornea',
  'Refractive Surgery (LASIK)',
  'Pediatric Ophthalmology',
  'Uveitis',
  'Orbit & Oculoplasty',
  'Neuro-ophthalmology',
  'Contact Lens Clinic',
  'Low Vision Aid',
  'Electrophysiology',
  'Comprehensive Ophthalmology',
  'Ocular Anesthesiology',
  'Ocular Prosthetics',
];
const DOCTORS = [
  { name: 'Dr. S. M. Bejan Singh', qualification: 'M.S., D.O.M.S. — Founder & Medical Director', department: 'Cataract & IOL', room: 'C-1', branch: 'Nagercoil', timings: '10:00 am – 8:00 pm' },
  { name: 'Dr. Rooshitha Bejan Singh', qualification: 'M.B.B.S., D.O. — Administrator', department: 'Vitreo-Retina', room: 'C-2', branch: 'Nagercoil', timings: '10:00 am – 8:00 pm' },
  { name: 'Dr. Sanjana Bejan Singh', qualification: 'MBBS, MS, FRCS (Glasgow), FRME', department: 'Vitreo-Retina', room: 'C-3', branch: 'Nagercoil', timings: '10:00 am – 2:00 pm' },
  { name: 'Dr. Niranjana Bejan Singh', qualification: 'MBBS, MS, FCMS', department: 'Cornea', room: 'C-4', branch: 'Nagercoil', timings: '9:00 am – 2:00 pm' },
  { name: 'Dr. Kishore Kumar Jacob', qualification: 'MBBS, DO, MS', department: 'Comprehensive Ophthalmology', room: 'C-5', branch: 'Nagercoil', timings: '9:30 am – 1:00 pm' },
  { name: 'Dr. Rebaikhan', qualification: 'MBBS, DO', department: 'Comprehensive Ophthalmology', room: 'C-6', branch: 'Nagercoil', timings: '4:00 pm – 9:00 pm' },
  { name: 'Dr. Joe Christopher', qualification: 'MBBS, MS, DNB, FASIOL', department: 'Glaucoma', room: 'C-7', branch: 'Nagercoil', timings: '9:00 am – 2:00 pm' },
  { name: 'Dr. Dhivya Nedunchezhian', qualification: 'MBBS, MS, PDFG', department: 'Pediatric Ophthalmology', room: 'C-8', branch: 'Nagercoil', timings: '9:00 am – 6:00 pm' },
  { name: 'Dr. Anoop Ravi', qualification: 'MBBS, DO, FICO (UK), MRCS (Edin)', department: 'Comprehensive Ophthalmology', room: 'M-1', branch: 'Marthandam', timings: '9:00 am – 5:00 pm' },
];
const DOC_FOR: Record<string, string> = {
  'Cataract & IOL': 'Dr. S. M. Bejan Singh',
  'Vitreo-Retina': 'Dr. Sanjana Bejan Singh',
  Cornea: 'Dr. Niranjana Bejan Singh',
  'Refractive Surgery (LASIK)': 'Dr. Niranjana Bejan Singh',
  'Contact Lens Clinic': 'Dr. Niranjana Bejan Singh',
  Glaucoma: 'Dr. Joe Christopher',
  'Pediatric Ophthalmology': 'Dr. Dhivya Nedunchezhian',
  'Comprehensive Ophthalmology': 'Dr. Kishore Kumar Jacob',
  Uveitis: 'Dr. Rooshitha Bejan Singh',
};
const roomOf = (doctor: string) => DOCTORS.find((d) => d.name === doctor)?.room ?? 'C-5';
const OTHER_STAFF = [
  { name: 'Suresh Kumar', role: 'Optometrist', qualification: 'M.Sc. Optometry', department: 'Refraction', room: 'R-1' },
  { name: 'Anusha Mary', role: 'Optometrist', qualification: 'B.Sc. Optometry', department: 'Refraction', room: 'R-2' },
  { name: 'Vignesh R', role: 'Optometrist', qualification: 'B.Sc. Optometry', department: 'Diagnostics', room: 'D-1' },
  { name: 'Shalini J', role: 'Counsellor', qualification: 'MSW', department: 'Counselling', room: 'CN-1' },
  { name: 'Ramesh Babu', role: 'Pharmacist', qualification: 'B.Pharm', department: 'Pharmacy', room: 'Pharmacy' },
  { name: 'Jebaraj S', role: 'Optician', qualification: 'Diploma in Opticianry', department: 'Optical', room: 'Optical' },
  { name: 'Kavitha N', role: 'Receptionist', qualification: '', department: 'Front Office', room: 'Reception' },
  { name: 'Sister Beula', role: 'Nurse', qualification: 'B.Sc. Nursing', department: 'OT', room: 'OT-1' },
];
const INSURANCE = ['CMCHIS', 'ECHS', 'ESI', 'KKNPP', 'ISRO Health Scheme', 'BSNL GHI', 'TNNHIS (Medi Assist)', 'TNNHIS (MD India)', 'Medi Assist', 'MD India', 'Vidal Health', 'Star Health', 'United Sompo', 'ICICI Lombard', 'Bajaj Allianz', 'Care Health', 'Niva Bupa', 'HDFC ERGO', 'Tata AIG', 'Aditya Birla Health'];
const ROOMS = [
  ...DOCTORS.map((d) => ({ name: d.room, type: 'Consultation', capacity: 1 })),
  { name: 'R-1', type: 'Refraction', capacity: 1 },
  { name: 'R-2', type: 'Refraction', capacity: 1 },
  { name: 'D-1', type: 'Diagnostics', capacity: 2 },
  { name: 'D-2', type: 'Diagnostics', capacity: 1 },
  { name: 'Dilation Hall', type: 'Waiting', capacity: 20 },
  { name: 'Main Waiting', type: 'Waiting', capacity: 60 },
  { name: 'CN-1', type: 'Counselling', capacity: 2 },
  { name: 'OT-1', type: 'OT', capacity: 1 },
  { name: 'OT-2', type: 'OT', capacity: 1 },
  { name: 'Laser Suite', type: 'OT', capacity: 1 },
  { name: 'Optical', type: 'Optical', capacity: 4 },
  { name: 'Pharmacy', type: 'Pharmacy', capacity: 3 },
];
const EQUIPMENT = [
  ['eq-sl1', 'Slit lamp 1', 'Slit lamp', 'C-1', 'available'],
  ['eq-sl2', 'Slit lamp 2', 'Slit lamp', 'C-2', 'in-use'],
  ['eq-sl3', 'Slit lamp 3', 'Slit lamp', 'C-7', 'in-use'],
  ['eq-ar', 'Auto-refractometer', 'Refraction', 'R-1', 'in-use'],
  ['eq-nct', 'Non-contact tonometer', 'Tonometer', 'R-1', 'available'],
  ['eq-oct', 'OCT', 'Imaging', 'D-1', 'in-use'],
  ['eq-fc', 'Fundus camera', 'Imaging', 'D-1', 'available'],
  ['eq-vf', 'Visual field analyser', 'Perimetry', 'D-2', 'available'],
  ['eq-argos', 'Argos biometer', 'Biometry', 'D-2', 'available'],
  ['eq-phaco', 'Phaco machine', 'Surgery', 'OT-1', 'in-use'],
  ['eq-yag', 'YAG laser', 'Laser', 'Laser Suite', 'maintenance'],
  ['eq-lensx', 'LenSx femtosecond laser', 'Refractive laser', 'Laser Suite', 'available'],
  ['eq-ex500', 'EX500 excimer laser', 'Refractive laser', 'Laser Suite', 'available'],
].map(([id, name, kind, room, status]) => ({ id, name, kind, room, status }));

// ---------- people ----------
const FIRST_M = ['Murugan', 'Rajendran', 'Joseph', 'Subramaniam', 'Ganesan', 'Arul', 'Karthik', 'Selvaraj', 'Anand', 'Daniel', 'Rajan', 'Suresh', 'Ravi', 'Mani', 'Prabhu', 'Jeyakumar', 'Christopher', 'Paulraj', 'Sathish', 'Manoj', 'Dinesh', 'Aravind', 'Balu', 'Kumaresan', 'Sivakumar', 'Thomas', 'Vincent', 'Abdul Kader'];
const FIRST_F = ['Lakshmi', 'Selvi', 'Mary', 'Fathima', 'Anjali', 'Priya', 'Meena', 'Vasanthi', 'Geetha', 'Poornima', 'Kavya', 'Devi', 'Rani', 'Jeyanthi', 'Sheela', 'Esther', 'Saroja', 'Kamala', 'Beula', 'Nirmala', 'Pushpa', 'Shanthi', 'Ruby', 'Divya'];
const INITIAL = ['S', 'K', 'P', 'R', 'M', 'J', 'T', 'A', 'V', 'N', 'G', 'D'];
const TOWNS = ['Nagercoil', 'Marthandam', 'Thuckalay', 'Colachel', 'Kanyakumari', 'Eraniel', 'Kuzhithurai', 'Boothapandi', 'Suchindram', 'Thengapattinam', 'Azhagiapandipuram', 'Valliyoor', 'Karungal', 'Kaliyakkavilai', 'Rajakkamangalam'];
const REFERRAL = ['Self', 'Self', 'Self', 'Old patient', 'Camp referral', 'Doctor referral', 'Insurance', 'Relative'];

const KEY = [
  { name: 'Murugan S', age: 64, sex: 'Male', city: 'Nagercoil', systemic: ['Diabetes', 'Hypertension'], insuranceScheme: 'CMCHIS', ocularHistory: 'Reading glasses for 15 years' },
  { name: 'Lakshmi Ammal', age: 71, sex: 'Female', city: 'Marthandam', systemic: ['Hypertension'], allergies: 'Sulfa drugs', ocularHistory: 'Blurred vision both eyes 1 year' },
  { name: 'Arul Prakash', age: 28, sex: 'Male', city: 'Thuckalay', systemic: [], ocularHistory: 'Specs since school' },
  { name: 'Selvi K', age: 55, sex: 'Female', city: 'Colachel', systemic: ['Diabetes'], insuranceScheme: 'Star Health' },
  { name: 'Joseph Antony', age: 67, sex: 'Male', city: 'Kanyakumari', systemic: ['Diabetes', 'On blood thinners'], ocularHistory: 'Glaucoma drops 3 years', insuranceScheme: 'ECHS' },
  { name: 'Priya Dharshini', age: 19, sex: 'Female', city: 'Nagercoil', systemic: [] },
  { name: 'Rajendran P', age: 59, sex: 'Male', city: 'Eraniel', systemic: ['Hypertension'] },
  { name: 'Mary Pushpam', age: 74, sex: 'Female', city: 'Kuzhithurai', systemic: ['Diabetes', 'Asthma'], allergies: 'Penicillin', ocularHistory: 'Right eye cataract surgery 2022', insuranceScheme: 'CMCHIS' },
  { name: 'Karthik Raja', age: 8, sex: 'Male', city: 'Nagercoil', systemic: [], ocularHistory: 'Teacher noticed squinting at board', guardianName: 'Raja M (father)' },
  { name: 'Vasanthi M', age: 46, sex: 'Female', city: 'Boothapandi', systemic: [] },
  { name: 'Subramaniam T', age: 69, sex: 'Male', city: 'Suchindram', systemic: ['Diabetes'], insuranceScheme: 'TNNHIS (Medi Assist)' },
  { name: 'Fathima Beevi', age: 62, sex: 'Female', city: 'Thengapattinam', systemic: ['Hypertension'] },
  { name: 'Ganesan R', age: 72, sex: 'Male', city: 'Azhagiapandipuram', systemic: [], insuranceScheme: 'CMCHIS' },
  { name: 'Anjali Nair', age: 34, sex: 'Female', city: 'Nagercoil', systemic: [], ocularHistory: 'Contact lens user' },
];

const DX_BY_DEPT: Record<string, { name: string; code: string }[]> = {
  'Cataract & IOL': [
    { name: 'Immature senile cataract', code: 'H25.9' },
    { name: 'Mature senile cataract', code: 'H25.2' },
    { name: 'Pseudophakia', code: 'Z96.1' },
    { name: 'Posterior capsular opacification', code: 'H26.4' },
  ],
  Glaucoma: [
    { name: 'Primary open-angle glaucoma', code: 'H40.11' },
    { name: 'Ocular hypertension', code: 'H40.05' },
    { name: 'Primary angle-closure glaucoma', code: 'H40.2' },
  ],
  'Vitreo-Retina': [
    { name: 'Non-proliferative diabetic retinopathy', code: 'E11.329' },
    { name: 'Proliferative diabetic retinopathy', code: 'E11.35' },
    { name: 'Diabetic macular oedema', code: 'E11.311' },
    { name: 'Age-related macular degeneration', code: 'H35.3' },
  ],
  Cornea: [
    { name: 'Dry eye disease', code: 'H04.12' },
    { name: 'Pterygium', code: 'H11.0' },
    { name: 'Corneal ulcer', code: 'H16.0' },
    { name: 'Allergic conjunctivitis', code: 'H10.1' },
  ],
  'Refractive Surgery (LASIK)': [{ name: 'Myopia', code: 'H52.1' }],
  'Pediatric Ophthalmology': [
    { name: 'Amblyopia', code: 'H53.0' },
    { name: 'Squint (strabismus)', code: 'H50.9' },
    { name: 'Myopia', code: 'H52.1' },
  ],
  'Comprehensive Ophthalmology': [
    { name: 'Presbyopia', code: 'H52.4' },
    { name: 'Myopia', code: 'H52.1' },
    { name: 'Astigmatism', code: 'H52.2' },
    { name: 'Bacterial conjunctivitis', code: 'H10.0' },
    { name: 'Chalazion', code: 'H00.1' },
  ],
  Uveitis: [{ name: 'Anterior uveitis', code: 'H20.0' }],
  'Contact Lens Clinic': [{ name: 'Myopia', code: 'H52.1' }],
};
const HISTORY_DEPTS = ['Cataract & IOL', 'Cataract & IOL', 'Cataract & IOL', 'Comprehensive Ophthalmology', 'Comprehensive Ophthalmology', 'Comprehensive Ophthalmology', 'Vitreo-Retina', 'Vitreo-Retina', 'Glaucoma', 'Glaucoma', 'Cornea', 'Pediatric Ophthalmology', 'Refractive Surgery (LASIK)', 'Uveitis', 'Contact Lens Clinic'];
const SNELLEN = ['6/6', '6/9', '6/12', '6/18', '6/24', '6/36', '6/60'];

const va = (re: string, le: string, rePh = '', lePh = '') => ({ re: { unaided: re, pinhole: rePh }, le: { unaided: le, pinhole: lePh } });
const rx = (r: [number, number, number, number?], l: [number, number, number, number?], pd = 63, lensType = 'Single vision') => ({
  re: { sph: r[0], cyl: r[1], axis: r[2], add: r[3] ?? 0 },
  le: { sph: l[0], cyl: l[1], axis: l[2], add: l[3] ?? 0 },
  pd,
  lensType,
  use: 'Constant wear',
});

async function main() {
  console.log('👁  Seeding Bejan Singh Eye Hospital demo for', TODAY);
  await mongoose.connect(MONGODB_URI);
  const M = {
    Users: mongoose.model(User.name, UserSchema),
    Patients: mongoose.model(EyePatient.name, EyePatientSchema),
    Visits: mongoose.model(EyeVisit.name, EyeVisitSchema),
    Surgeries: mongoose.model(EyeSurgery.name, EyeSurgerySchema),
    Optical: mongoose.model(OpticalOrder.name, OpticalOrderSchema),
    Bills: mongoose.model(EyeBill.name, EyeBillSchema),
    Counters: mongoose.model(EyeCounter.name, EyeCounterSchema),
    Investigations: mongoose.model(EyeInvestigation.name, EyeInvestigationSchema),
    Stock: mongoose.model(EyeStock.name, EyeStockSchema),
    Camps: mongoose.model(EyeCamp.name, EyeCampSchema),
    Appointments: mongoose.model(EyeAppointment.name, EyeAppointmentSchema),
    Staff: mongoose.model(EyeStaff.name, EyeStaffSchema),
    Settings: mongoose.model(EyeSettings.name, EyeSettingsSchema),
    Feedback: mongoose.model(EyeFeedback.name, EyeFeedbackSchema),
    Offers: mongoose.model(EyeOffer.name, EyeOfferSchema),
  };
  await Promise.all(Object.entries(M).filter(([k]) => k !== 'Users').map(([, m]) => (m as any).deleteMany({})));

  // ---- logins (role eye: they open only the Eye Hospital workstation) ----
  const passwordHash = await bcrypt.hash(resolveDemoPassword(), 10);
  const logins = [
    { email: 'eye@medios.ai', name: 'Dr. S. M. Bejan Singh', specialty: 'Medical Director · Cataract & IOL', department: 'Eye Hospital' },
    { email: 'optom@medios.ai', name: 'Suresh Kumar', specialty: 'Optometrist', department: 'Eye Hospital' },
    { email: 'eyedesk@medios.ai', name: 'Kavitha N', specialty: 'Front Office', department: 'Eye Hospital' },
    { email: 'eyepharmacy@medios.ai', name: 'Ramesh Babu', specialty: 'Pharmacist', department: 'Eye Hospital' },
    { email: 'eyeoptical@medios.ai', name: 'Jebaraj S', specialty: 'Optician', department: 'Eye Hospital' },
  ];
  for (const u of logins) {
    await M.Users.updateOne({ email: u.email }, { $set: { ...u, passwordHash, role: UserRole.EYE, isActive: true, failedLoginAttempts: 0, lockedUntil: null }, $setOnInsert: { tokenVersion: 0 } }, { upsert: true });
  }

  // ---- settings and staff ----
  await M.Settings.create({
    key: 'main',
    productName: 'JESA Eye Hospital OS',
    hospitalName: 'Bejan Singh Eye Hospital',
    tagline: 'Clear sight, close to home.',
    address: '2/313C, M.S. Road, Vettoornimadam, Nagercoil, Kanyakumari District, Tamil Nadu',
    phone: '04652 237491',
    accreditation: 'NABH accredited Eye Care Organisation',
    branches: ['Nagercoil', 'Marthandam', 'Valliyoor'],
    departments: DEPARTMENTS,
    insuranceSchemes: INSURANCE,
    rooms: ROOMS,
    equipment: EQUIPMENT,
    waitTargetMinutes: 30,
  });
  await M.Staff.insertMany([...DOCTORS.map((d) => ({ ...d, role: 'Doctor' })), ...OTHER_STAFF.map((s) => ({ ...s, branch: 'Nagercoil', timings: '8:00 am – 8:00 pm' }))]);

  // ---- patients: the demo's named cases, then a district's worth of others ----
  const patientDocs: any[] = [];
  const phone = () => `9${int(4, 9)}${String(int(10000000, 99999999))}`;
  for (const k of KEY) patientDocs.push({ ...k, phone: phone(), referralSource: pick(REFERRAL), branch: 'Nagercoil', address: `${int(1, 120)}, ${pick(['Main Road', 'Church Street', 'Temple Street', 'Market Road', 'North Street'])}, ${k.city}` });
  for (let i = 0; i < 230; i++) {
    const male = chance(0.5);
    const city = pick(TOWNS);
    patientDocs.push({
      name: `${pick(male ? FIRST_M : FIRST_F)} ${pick(INITIAL)}`,
      age: chance(0.12) ? int(4, 17) : int(20, 85),
      sex: male ? 'Male' : 'Female',
      phone: phone(),
      city,
      address: `${int(1, 200)}, ${pick(['Main Road', 'Church Street', 'Temple Street', 'Market Road', 'North Street', 'East Car Street'])}, ${city}`,
      systemic: [...(chance(0.35) ? ['Diabetes'] : []), ...(chance(0.3) ? ['Hypertension'] : [])],
      referralSource: pick(REFERRAL),
      insuranceScheme: chance(0.3) ? pick(INSURANCE) : '',
      insuranceId: '',
      branch: city === 'Marthandam' || city === 'Kuzhithurai' ? 'Marthandam' : city === 'Valliyoor' ? 'Valliyoor' : 'Nagercoil',
      idType: chance(0.6) ? 'Aadhaar' : '',
      idLast4: String(int(1000, 9999)),
    });
  }
  for (const p of patientDocs) if (p.insuranceScheme) p.insuranceId = `${p.insuranceScheme.slice(0, 3).toUpperCase()}-${int(100000, 999999)}`;
  const patients = await M.Patients.insertMany(patientDocs.map((p, i) => ({ ...p, mrn: `EYE-${String(i + 1).padStart(6, '0')}`, createdAt: at(dayOffset(-int(31, 900)), 10) })));
  const P = (name: string) => patients.find((p: any) => p.name === name)!;
  const ref = (p: any) => ({ patientId: p._id, mrn: p.mrn, patientName: p.name, age: p.age, sex: p.sex });
  const others = patients.slice(KEY.length);

  // ---- stock: IOLs, pharmacy, optical ----
  const stock: any[] = [];
  for (const [name, brand, priceRs, powers] of [
    ['AcrySof IQ (foldable hydrophobic)', 'Alcon', 9500, [19, 20, 20.5, 21, 21.5, 22, 22.5, 23]],
    ['Aurovue (foldable hydrophilic)', 'Aurolab', 3500, [19.5, 20, 20.5, 21, 21.5, 22, 23, 24]],
    ['PMMA rigid PCIOL', 'Appasamy', 900, [20, 21, 22, 22.5, 23, 24]],
  ] as [string, string, number, number[]][]) {
    for (const power of powers) stock.push({ kind: 'IOL', name, brand, power, qty: power === 22.5 && brand === 'Alcon' ? 1 : 2 + Math.round((power * 7) % 5), reorderLevel: 2, price: priceRs, expiry: dayOffset(400), batch: `L${int(1000, 9999)}` });
  }
  const PHARM = [
    ['Drop', 'Moxifloxacin 0.5% eye drops 5 ml', 'Vigamox', 42, 20, 180],
    ['Drop', 'Prednisolone acetate 1% eye drops 10 ml', 'Pred Forte', 12, 15, 95],
    ['Drop', 'Moxifloxacin + Dexamethasone eye drops 5 ml', 'Moxicip-D', 30, 15, 145],
    ['Drop', 'Nepafenac 0.1% eye drops 5 ml', 'Nevanac', 18, 10, 320],
    ['Drop', 'Carboxymethylcellulose 0.5% (lubricant) 10 ml', 'Refresh Tears', 60, 20, 150],
    ['Drop', 'Timolol 0.5% eye drops 5 ml', 'Iotim', 30, 10, 60],
    ['Drop', 'Latanoprost 0.005% eye drops 2.5 ml', 'Xalatan', 8, 10, 420],
    ['Drop', 'Brimonidine 0.2% eye drops 5 ml', 'Alphagan', 16, 8, 210],
    ['Drop', 'Olopatadine 0.1% eye drops 5 ml', 'Olopat', 22, 10, 135],
    ['Drop', 'Tropicamide + Phenylephrine eye drops 5 ml', 'Tropicacyl Plus', 25, 10, 70],
    ['Drop', 'Homatropine 2% eye drops 5 ml', 'Homide', 14, 6, 55],
    ['Ointment', 'Ciprofloxacin eye ointment 5 g', 'Ciplox', 20, 8, 45],
    ['Tablet', 'Acetazolamide 250 mg (strip of 10)', 'Diamox', 40, 15, 38],
    ['Tablet', 'Vitamin A + antioxidant (strip of 10)', 'Ocuvite', 35, 10, 165],
    ['Pharmacy consumable', 'Eye shield (pair)', 'Generic', 50, 20, 40],
  ] as const;
  for (const [kind, name, brand, qty, reorder, priceRs] of PHARM) stock.push({ kind, name, brand, qty, reorderLevel: reorder, price: priceRs, batch: `B${int(10000, 99999)}`, expiry: name.includes('Nepafenac') || name.includes('Homatropine') ? dayOffset(int(20, 50)) : dayOffset(int(120, 700)), gstRate: 12, counter: 'Pharmacy', sku: `PH-${int(1000, 9999)}` });
  const OPTICAL = [
    ['Frame', 'TR90 full-rim', 'Titan Eye+', 34, 8, 1800],
    ['Frame', 'Metal half-rim', 'Titan Eye+', 22, 8, 1500],
    ['Frame', 'RB5154 Clubmaster', 'Ray-Ban', 9, 4, 7490],
    ['Frame', 'Air flex rimless', 'Vincent Chase', 18, 6, 2200],
    ['Frame', 'Kids flexible frame', 'Fastrack', 14, 6, 1200],
    ['Frame', 'Economy acetate frame', 'Mavadi', 60, 15, 450],
    ['Sunglass', 'Aviator polarized', 'Ray-Ban', 7, 3, 8990],
    ['Sunglass', 'Wayfarer polarized', 'Fastrack', 15, 5, 1599],
    ['Sunglass', 'Post-op wrap-around dark glasses', 'Generic', 80, 20, 150],
    ['Contact lens', 'Acuvue Oasys (6 lens box)', 'Johnson & Johnson', 5, 6, 3200],
    ['Contact lens', 'Biofinity monthly (3 lens box)', 'CooperVision', 9, 4, 2100],
    ['Contact lens', 'Daily disposable (30 lens box)', 'Bausch & Lomb', 12, 5, 1450],
    ['Spectacle lens', 'CR-39 single vision ARC (pair)', 'J.M. Surfacing', 120, 30, 900],
    ['Spectacle lens', 'Blue-cut single vision (pair)', 'Essilor Crizal', 40, 10, 2600],
    ['Spectacle lens', 'Progressive ARC (pair)', 'Essilor Varilux', 16, 6, 6500],
    ['Optical accessory', 'Lens cleaning solution 100 ml', 'Renu', 45, 15, 180],
    ['Optical accessory', 'Spectacle case', 'Generic', 140, 30, 120],
  ] as const;
  for (const [kind, name, brand, qty, reorder, priceRs] of OPTICAL) stock.push({ kind, name, brand, qty, reorderLevel: reorder, price: priceRs, gstRate: 12, counter: 'Optical', sku: `OP-${int(1000, 9999)}` });
  for (const [kind, name, brand, qty, reorder, priceRs] of [
    ['Consumable', 'Viscoelastic (HPMC 2%)', 'Appavisc', 18, 10, 250],
    ['Consumable', 'Phaco pack (sterile)', 'Generic', 6, 8, 1200],
    ['Consumable', 'Trypan blue 0.06%', 'Auroblue', 14, 5, 300],
  ] as const)
    stock.push({ kind, name, brand, qty, reorderLevel: reorder, price: priceRs, expiry: dayOffset(365) });
  // Everything on the shelf arrived months ago, except this fortnight's new frame collection.
  for (const x of stock) x.createdAt = at(dayOffset(-int(60, 300)), 11);
  for (const [name, priceRs] of [['Premium Series titanium rimless', 5490], ['Premium Series acetate cat-eye', 4290]] as [string, number][])
    stock.push({ kind: 'Frame', name, brand: 'Titan Eye+', qty: 12, reorderLevel: 4, price: priceRs, gstRate: 12, counter: 'Optical', sku: `OP-${int(1000, 9999)}`, createdAt: at(dayOffset(-int(1, 6)), 11) });
  const stockDocs = await M.Stock.insertMany(stock);
  const S = (name: string) => stockDocs.find((s: any) => s.name === name)!;

  // ---- 30 days of history ----
  const visits: any[] = [];
  const bills: any[] = [];
  const surgeries: any[] = [];
  const orders: any[] = [];
  const appointments: any[] = [];
  let billSeq = 0;
  let orderSeq = 0;
  const seen = new Set<string>();
  const billNo = (cat: string) => `${cat === 'Pharmacy' ? 'PH' : cat === 'Optical' ? 'OP' : 'EB'}-${String(++billSeq).padStart(5, '0')}`;
  const payment = (amount: number, day: string, hh: number) => {
    const mode = pick(['Cash', 'Cash', 'UPI', 'UPI', 'UPI', 'Card']);
    return { mode, amount, ref: mode === 'UPI' ? `UPI${int(100000, 999999)}` : '', at: at(day, hh, int(0, 59)), by: 'Kavitha N' };
  };
  for (let d = -60; d <= -1; d++) {
    const day = dayOffset(d);
    const dow = new Date(`${day}T12:00:00`).getDay();
    const n = dow === 0 ? int(6, 10) : int(16, 28);
    for (let t = 1; t <= n; t++) {
      const p = pick(others);
      const dept = p.age < 16 ? 'Pediatric Ophthalmology' : pick(HISTORY_DEPTS);
      const doctor = DOC_FOR[dept] ?? 'Dr. Kishore Kumar Jacob';
      const isNew = !seen.has(String(p._id));
      seen.add(String(p._id));
      const startH = int(8, 17);
      const startM = int(0, 59);
      const dur = int(55, 160);
      const start = at(day, startH, startM);
      const end = new Date(start.getTime() + dur * 60000);
      const dx = pick(DX_BY_DEPT[dept] ?? DX_BY_DEPT['Comprehensive Ophthalmology']);
      const dilated = ['Vitreo-Retina', 'Cataract & IOL', 'Glaucoma'].includes(dept) || chance(0.3);
      const hasDrops = chance(0.55);
      const glasses = ['Comprehensive Ophthalmology', 'Pediatric Ophthalmology', 'Contact Lens Clinic'].includes(dept) && chance(0.6);
      const visitId = new Types.ObjectId();
      const v: any = {
        _id: visitId,
        ...ref(p),
        date: day,
        token: t,
        visitType: isNew ? 'new' : chance(0.15) ? 'post-op' : 'review',
        complaint: pick(['Blurred vision', 'Glasses check', 'Review', 'Watering', 'Redness', 'Diabetic eye check', 'Post-op review', 'Floaters']),
        doctor,
        department: dept,
        room: roomOf(doctor),
        priority: pick(['normal', 'normal', 'normal', 'high', 'low']),
        queueStatus: 'waiting',
        queuedAt: end,
        branch: p.branch,
        stage: 'done',
        stageLog: [
          { stage: 'registered', at: start, by: 'Kavitha N' },
          { stage: 'vision', at: start, by: 'Kavitha N' },
          { stage: 'doctor', at: new Date(start.getTime() + dur * 0.45 * 60000), by: 'Suresh Kumar' },
          { stage: 'done', at: end, by: 'Kavitha N' },
        ],
        dilatedAt: dilated ? new Date(start.getTime() + dur * 0.2 * 60000) : null,
        workup: { va: va(pick(SNELLEN), pick(SNELLEN)), iop: { re: int(11, dept === 'Glaucoma' ? 28 : 20), le: int(11, dept === 'Glaucoma' ? 26 : 20), method: dept === 'Glaucoma' ? 'Applanation' : 'NCT' }, ...(glasses ? { subjective: { re: { sph: -int(1, 12) / 4, va: '6/6' }, le: { sph: -int(1, 12) / 4, va: '6/6' } } } : {}) },
        workupBy: pick(['Suresh Kumar', 'Anusha Mary']),
        diagnoses: [{ eye: pick(['RE', 'LE', 'BE']), name: dx.name, code: dx.code }],
        drops: hasDrops ? [{ name: pick(PHARM.filter((x) => x[0] === 'Drop')).at(1) as string, eye: 'BE', frequency: '1 drop 4 times a day', duration: '2 weeks', instructions: '' }] : [],
        glassesRx: glasses ? rx([-int(1, 12) / 4, -int(0, 4) / 4, 180], [-int(1, 12) / 4, -int(0, 4) / 4, 170], int(58, 66)) : null,
        examBy: doctor,
        examAt: new Date(start.getTime() + dur * 0.6 * 60000),
        followUpDate: chance(0.35) ? dayOffset(d + pick([30, 60, 90])) : '',
        surgeryAdvised: dept === 'Cataract & IOL' && chance(0.4),
        createdAt: start,
        updatedAt: end,
      };
      // OPD bill
      const items = [{ label: isNew ? 'Consultation (new)' : 'Consultation (review)', category: 'Consultation', qty: 1, rate: price(isNew ? 'Consultation (new)' : 'Consultation (review)'), gstRate: 0 }];
      if (glasses) items.push({ label: 'Refraction / glasses test', category: 'Investigation', qty: 1, rate: price('Refraction / glasses test'), gstRate: 0 });
      if (dilated) items.push({ label: 'Dilated fundus examination', category: 'Investigation', qty: 1, rate: price('Dilated fundus examination'), gstRate: 0 });
      if (dept === 'Vitreo-Retina' && chance(0.4)) items.push({ label: 'OCT macula', category: 'Investigation', qty: 1, rate: price('OCT macula'), gstRate: 0 });
      if (dept === 'Glaucoma' && chance(0.4)) items.push({ label: 'Visual field (perimetry)', category: 'Investigation', qty: 1, rate: price('Visual field (perimetry)'), gstRate: 0 });
      const opdTotal = items.reduce((s, i) => s + i.rate, 0);
      bills.push({ billNo: billNo('OPD'), ...ref(p), visitId, date: day, category: 'OPD', items: items.map((i) => ({ ...i, amount: i.rate })), discount: 0, gstAmount: 0, total: opdTotal, paid: opdTotal, payments: [payment(opdTotal, day, Math.min(20, startH + 1))], status: 'paid', createdBy: 'Kavitha N', createdAt: end, insuranceScheme: p.insuranceScheme && chance(0.3) ? p.insuranceScheme : '' });
      bills[bills.length - 1].paymentMode = bills[bills.length - 1].payments[0].mode;
      // Pharmacy
      if (hasDrops && chance(0.8)) {
        const st = stockDocs.find((s: any) => s.name.startsWith(v.drops[0].name.split(' eye')[0].split(' (')[0])) ?? pick(stockDocs.filter((s: any) => s.kind === 'Drop'));
        const qty = int(1, 2);
        const amount = st.price * qty;
        const bid = new Types.ObjectId();
        v.pharmacyBillId = bid;
        bills.push({ _id: bid, billNo: billNo('Pharmacy'), ...ref(p), visitId, date: day, category: 'Pharmacy', items: [{ label: `${st.brand} ${st.name}`, category: 'Pharmacy', qty, rate: st.price, gstRate: 12, stockId: st._id, batch: st.batch, amount }], discount: 0, gstAmount: Math.round((amount * 12) / 112 * 100) / 100, total: amount, paid: amount, payments: [payment(amount, day, Math.min(20, startH + 2))], paymentMode: 'Cash', status: 'paid', createdBy: 'Ramesh Babu', createdAt: end });
      }
      // Optical
      if (glasses && chance(0.55)) {
        const frame = pick(stockDocs.filter((s: any) => s.kind === 'Frame'));
        const lensPrice = pick([900, 900, 2600, 6500]);
        const total = frame.price + lensPrice;
        const status = d < -4 ? 'delivered' : d < -2 ? pick(['ready', 'delivered']) : pick(['in-lab', 'ready']);
        orders.push({ orderNo: `OPT-${String(++orderSeq).padStart(5, '0')}`, ...ref(p), phone: p.phone, visitId, rx: v.glassesRx, frame: `${frame.brand} ${frame.name}`, frameStockId: frame._id, framePrice: frame.price, lensType: lensPrice === 6500 ? 'Progressive' : 'Single vision', lensMaterial: 'CR-39 (plastic)', coatings: lensPrice === 2600 ? ['Anti-reflection (ARC)', 'Blue-cut'] : ['Anti-reflection (ARC)'], lensPrice, total, advance: status === 'delivered' ? total : Math.round(total / 2), dueDate: dayOffset(d + 3), status, deliveredAt: status === 'delivered' ? at(dayOffset(d + 3), 17) : null, createdAt: end, updatedAt: end });
      }
      if (chance(0.06)) {
        const item = pick(stockDocs.filter((s: any) => ['Sunglass', 'Contact lens', 'Optical accessory'].includes(s.kind)));
        bills.push({ billNo: billNo('Optical'), ...ref(p), visitId: null, date: day, category: 'Optical', items: [{ label: `${item.brand} ${item.name}`, category: 'Optical', qty: 1, rate: item.price, gstRate: 12, stockId: item._id, amount: item.price }], discount: 0, gstAmount: Math.round((item.price * 12) / 112 * 100) / 100, total: item.price, paid: item.price, payments: [payment(item.price, day, 17)], paymentMode: 'UPI', status: 'paid', createdBy: 'Jebaraj S', createdAt: end });
      }
      // Appointment that brought them (most visits were booked)
      if (chance(0.6)) appointments.push({ date: day, time: `${pad(startH)}:${pad(Math.floor(startM / 15) * 15)}`, patientId: p._id, patientName: p.name, mrn: p.mrn, phone: p.phone, age: p.age, sex: p.sex, department: dept, doctor, room: roomOf(doctor), reason: v.complaint, source: pick(['Phone', 'Phone', 'WhatsApp', 'Website']), status: 'completed', visitId, branch: p.branch });
      visits.push(v);
    }
    // A few no-shows and cancellations each day.
    for (let k = 0; k < int(1, 3); k++) {
      const p = pick(others);
      appointments.push({ date: day, time: `${pad(int(9, 17))}:${pick(['00', '15', '30', '45'])}`, patientId: p._id, patientName: p.name, mrn: p.mrn, phone: p.phone, age: p.age, sex: p.sex, department: pick(HISTORY_DEPTS), doctor: '', reason: 'Review', source: 'Phone', status: pick(['no-show', 'cancelled']), branch: p.branch });
    }
    // Surgeries on that day
    if (dow !== 0) {
      for (let k = 0; k < int(2, 5); k++) {
        const p = pick(others.filter((o: any) => o.age > 45));
        const proc = pick(['Phaco + foldable IOL', 'Phaco + foldable IOL', 'SICS + PCIOL', 'SICS + PCIOL', 'Intravitreal anti-VEGF injection', 'Trabeculectomy', 'Pterygium excision + conjunctival autograft', 'LASIK / refractive surgery']);
        const isIol = /IOL/.test(proc);
        const power = pick([20, 20.5, 21, 21.5, 22, 22.5, 23]);
        const pkg = { 'Phaco + foldable IOL': 28000, 'SICS + PCIOL': 12000, 'Intravitreal anti-VEGF injection': 12000, Trabeculectomy: 25000, 'Pterygium excision + conjunctival autograft': 15000, 'LASIK / refractive surgery': 45000 }[proc] ?? 15000;
        const surgeon = /anti-VEGF/.test(proc) ? 'Dr. Sanjana Bejan Singh' : /Trab/.test(proc) ? 'Dr. Joe Christopher' : /LASIK|Pterygium/.test(proc) ? 'Dr. Niranjana Bejan Singh' : 'Dr. S. M. Bejan Singh';
        const reviews: any[] = [];
        if (d <= -1) reviews.push({ label: 'Day 1', date: dayOffset(d + 1), va: pick(['6/12', '6/9', '6/18']), iop: String(int(12, 20)), notes: 'AC quiet, IOL centred', by: surgeon });
        if (d <= -7) reviews.push({ label: 'Week 1', date: dayOffset(d + 7), va: pick(['6/9', '6/6']), iop: String(int(12, 18)), notes: 'Healing well', by: surgeon });
        if (d <= -30) reviews.push({ label: 'Month 1', date: dayOffset(d + 30), va: '6/6', iop: String(int(12, 17)), notes: 'Final glasses given', by: surgeon });
        surgeries.push({ ...ref(p), eye: pick(['RE', 'LE']), procedure: proc, anaesthesia: /Phaco|anti-VEGF|LASIK/.test(proc) ? 'Topical' : 'Peribulbar', surgeon, date: dayOffset(d), time: `${pad(int(8, 15))}:${pick(['00', '30'])}`, theatre: /anti-VEGF/.test(proc) ? 'Injection room' : /LASIK/.test(proc) ? 'Laser Suite' : pick(['OT-1', 'OT-2']), status: 'done', biometry: isIol ? { al: 22 + int(0, 30) / 10, k1: 43 + int(0, 8) / 4, k2: 44 + int(0, 8) / 4, formula: 'SRK/T', aConstant: 118.7, target: -0.25 } : null, iol: isIol ? { type: proc.startsWith('Phaco') ? 'Foldable hydrophobic' : 'PMMA rigid', brand: proc.startsWith('Phaco') ? 'Alcon AcrySof IQ' : 'Appasamy', power } : null, checklist: Object.fromEntries(PRE_OP_CHECKS.map((c) => [c.key, true])), packagePrice: pkg, operativeNotes: 'Uneventful.', reviews, nursing: { checks: { shield: true, postVitals: true, dropsTaught: true, instructions: true, review: true }, dischargedAt: at(dayOffset(d), 17), dischargedBy: 'Sister Beula' } });
        bills.push({ billNo: billNo('Surgery'), ...ref(p), visitId: null, date: dayOffset(d), category: 'Surgery', items: [{ label: `${proc} package`, category: 'Surgery', qty: 1, rate: pkg, gstRate: 0, amount: pkg }], discount: 0, gstAmount: 0, total: pkg, paid: pkg, payments: [{ mode: p.insuranceScheme ? `Insurance (${p.insuranceScheme})` : pick(['Cash', 'UPI', 'Card']), amount: pkg, ref: '', at: at(dayOffset(d), 16), by: 'Kavitha N' }], paymentMode: p.insuranceScheme ? 'Insurance' : 'Cash', status: 'paid', insuranceScheme: p.insuranceScheme ?? '', createdBy: 'Kavitha N', createdAt: at(dayOffset(d), 16) });
      }
    }
  }
  // One post-op review with a pressure spike, for the critical alert.
  const spike = surgeries.find((s) => s.date === dayOffset(-3) && s.reviews.length);
  if (spike) spike.reviews.push({ label: 'Day 3', date: dayOffset(-1), va: '6/24', iop: '29', notes: 'Corneal oedema, IOP raised — started Timolol + Diamox', by: spike.surgeon });

  // ---- today: the live OPD ----
  type Today = { p: any; stage: string; mins: number; dept: string; type: string; complaint: string; priority: string; queueStatus?: string; extra?: any; booked?: boolean };
  const today: Today[] = [
    { p: P('Lakshmi Ammal'), stage: 'done', mins: 170, dept: 'Cataract & IOL', type: 'new', complaint: 'Blurred vision both eyes, cannot read newspaper', priority: 'normal', booked: true },
    { p: P('Arul Prakash'), stage: 'optical', mins: 125, dept: 'Comprehensive Ophthalmology', type: 'review', complaint: 'Headache while using laptop, glasses check', priority: 'low', booked: true },
    { p: P('Joseph Antony'), stage: 'doctor', mins: 100, dept: 'Glaucoma', type: 'review', complaint: 'Glaucoma review, drops finished', priority: 'high', queueStatus: 'waiting', booked: true },
    { p: P('Rajendran P'), stage: 'dilation', mins: 80, dept: 'Vitreo-Retina', type: 'new', complaint: 'Diminished near vision', priority: 'normal', booked: true },
    { p: P('Mary Pushpam'), stage: 'dilation', mins: 55, dept: 'Cataract & IOL', type: 'post-op', complaint: 'Left eye cataract surgery review', priority: 'high' },
    { p: P('Karthik Raja'), stage: 'vision', mins: 30, dept: 'Pediatric Ophthalmology', type: 'new', complaint: 'Child cannot see the blackboard', priority: 'normal', booked: true },
    { p: P('Vasanthi M'), stage: 'vision', mins: 20, dept: 'Cornea', type: 'new', complaint: 'Itching and redness both eyes', priority: 'normal' },
    { p: P('Subramaniam T'), stage: 'vision', mins: 12, dept: 'Vitreo-Retina', type: 'emergency', complaint: 'Sudden floaters and shadow right eye', priority: 'urgent', queueStatus: 'called' },
    { p: P('Ganesan R'), stage: 'counselling', mins: 95, dept: 'Cataract & IOL', type: 'review', complaint: 'Cataract counselling, surgery date', priority: 'normal', booked: true },
    { p: P('Selvi K'), stage: 'doctor', mins: 70, dept: 'Vitreo-Retina', type: 'review', complaint: 'Diabetic eye check', priority: 'normal', queueStatus: 'in-progress', booked: true },
    { p: P('Fathima Beevi'), stage: 'billing', mins: 110, dept: 'Cornea', type: 'review', complaint: 'Pterygium review before surgery', priority: 'normal', booked: true },
  ];
  // Fill the rest of today's queue from the district.
  const fill: [string, number][] = [['done', 5], ['vision', 3], ['dilation', 2], ['doctor', 4], ['counselling', 1], ['optical', 1], ['billing', 2]];
  const pool = others.filter((o: any) => !seen.has(String(o._id))).slice(0, 40);
  let pi = 0;
  for (const [stage, n] of fill) {
    for (let k = 0; k < n; k++) {
      const p = pool[pi++] ?? pick(others);
      const dept = p.age < 16 ? 'Pediatric Ophthalmology' : pick(HISTORY_DEPTS);
      today.push({
        p,
        stage,
        mins: stage === 'done' ? int(90, 200) : stage === 'vision' ? int(5, 40) : stage === 'dilation' ? int(25, 70) : int(40, 150),
        dept,
        type: chance(0.6) ? 'new' : 'review',
        complaint: pick(['Blurred vision', 'Glasses check', 'Watering', 'Redness', 'Diabetic eye check', 'Itching', 'Pain in eye']),
        priority: pick(['normal', 'normal', 'normal', 'high', 'low']),
        queueStatus: stage === 'doctor' && k === 0 ? 'in-progress' : 'waiting',
        booked: chance(0.6),
      });
    }
  }
  today.sort((a, b) => b.mins - a.mins);
  const todayVisits: any[] = [];
  today.forEach((t, i) => {
    const doctor = DOC_FOR[t.dept] ?? 'Dr. Kishore Kumar Jacob';
    const start = ago(t.mins);
    const order = ['vision', 'dilation', 'doctor', 'counselling', 'optical', 'billing', 'done'];
    const upto = order.indexOf(t.stage);
    const steps = order.slice(0, upto + 1).filter((s) => s !== 'dilation' || t.stage === 'dilation' || ['Vitreo-Retina', 'Cataract & IOL', 'Glaucoma'].includes(t.dept));
    const stageLog = [{ stage: 'registered', at: start, by: 'Kavitha N' }, ...steps.map((s, k) => ({ stage: s, at: new Date(start.getTime() + (t.mins * 60000 * k) / Math.max(1, steps.length)), by: k === 0 ? 'Kavitha N' : 'Suresh Kumar' }))];
    const pastVision = upto >= 1;
    const pastDoctor = upto >= 3;
    const dx = pick(DX_BY_DEPT[t.dept] ?? DX_BY_DEPT['Comprehensive Ophthalmology']);
    const id = new Types.ObjectId();
    todayVisits.push({
      _id: id,
      ...ref(t.p),
      date: TODAY,
      token: i + 1,
      visitType: t.type,
      complaint: t.complaint,
      doctor,
      department: t.dept,
      room: roomOf(doctor),
      priority: t.priority,
      queueStatus: t.queueStatus ?? 'waiting',
      queuedAt: stageLog[stageLog.length - 1].at,
      branch: 'Nagercoil',
      stage: t.stage,
      stageLog,
      dilatedAt: steps.includes('dilation') ? stageLog.find((m) => m.stage === 'dilation')?.at ?? null : null,
      workup: pastVision ? { va: va(pick(SNELLEN), pick(SNELLEN), '6/9', '6/9'), iop: { re: int(12, 20), le: int(12, 20), method: 'NCT' } } : null,
      workupBy: pastVision ? 'Suresh Kumar' : '',
      diagnoses: pastDoctor ? [{ eye: pick(['RE', 'LE', 'BE']), name: dx.name, code: dx.code }] : [],
      drops: pastDoctor && chance(0.6) ? [{ name: pick(PHARM.filter((x) => x[0] === 'Drop')).at(1) as string, eye: 'BE', frequency: '1 drop 4 times a day', duration: '2 weeks', instructions: '' }] : [],
      examBy: pastDoctor ? doctor : '',
      examAt: pastDoctor ? stageLog.find((m) => m.stage === 'doctor')?.at ?? null : null,
      createdAt: start,
      updatedAt: start,
      ...(t.extra ?? {}),
    });
    if (t.booked) appointments.push({ date: TODAY, time: `${pad(start.getHours())}:${pad(Math.floor(start.getMinutes() / 15) * 15)}`, patientId: t.p._id, patientName: t.p.name, mrn: t.p.mrn, phone: t.p.phone, age: t.p.age, sex: t.p.sex, department: t.dept, doctor, room: roomOf(doctor), reason: t.complaint, source: pick(['Phone', 'WhatsApp', 'Website']), status: 'completed', visitId: id, branch: 'Nagercoil' });
  });
  const V = (name: string) => todayVisits.find((v) => v.patientName === name)!;
  // The named cases' clinical detail.
  Object.assign(V('Lakshmi Ammal'), {
    workup: { va: va('6/36', '6/18', '6/24', '6/12'), iop: { re: 15, le: 16, method: 'NCT' }, autoRef: { re: { sph: -1.5, cyl: -0.75, axis: 90 }, le: { sph: -1, cyl: -0.5, axis: 85 } }, keratometry: { re: { k1: 43.5, k2: 44.25 }, le: { k1: 43.75, k2: 44.5 } } },
    exam: { anterior: { re: { cornea: 'Clear', ac: 'Normal depth', lens: 'Mature senile cataract' }, le: { cornea: 'Clear', lens: 'NS grade 2' } }, fundus: { re: { disc: 'Hazy view' }, le: { disc: 'CDR 0.3', macula: 'Normal' } } },
    diagnoses: [{ eye: 'RE', name: 'Mature senile cataract', code: 'H25.2' }, { eye: 'LE', name: 'Immature senile cataract', code: 'H25.9' }],
    drops: [{ name: 'Moxifloxacin 0.5% eye drops', eye: 'RE', frequency: '1 drop 4 times a day', duration: '3 days before surgery', instructions: 'Pre-op' }],
    advice: 'Right eye SICS + IOL. Biometry done today.',
    surgeryAdvised: true,
    followUpDate: dayOffset(30),
  });
  Object.assign(V('Arul Prakash'), {
    workup: { va: va('6/18', '6/24', '6/6', '6/6'), autoRef: { re: { sph: -2.25, cyl: -0.5, axis: 180 }, le: { sph: -2.75, cyl: -0.75, axis: 170 } }, subjective: { re: { sph: -2, cyl: -0.5, axis: 180, va: '6/6' }, le: { sph: -2.5, cyl: -0.75, axis: 170, va: '6/6' } }, iop: { re: 14, le: 14, method: 'NCT' } },
    diagnoses: [{ eye: 'BE', name: 'Myopia', code: 'H52.1' }, { eye: 'BE', name: 'Astigmatism', code: 'H52.2' }],
    drops: [],
    glassesRx: rx([-2, -0.5, 180], [-2.5, -0.75, 170], 62),
    advice: 'Blue-cut ARC lenses for screen use. 20-20-20 rule.',
    followUpDate: dayOffset(365),
  });
  Object.assign(V('Joseph Antony'), { workup: { va: va('6/9', '6/12'), iop: { re: 21, le: 19, method: 'Applanation' } }, diagnoses: [], drops: [], examBy: '', examAt: null });
  Object.assign(V('Selvi K'), { workup: { va: va('6/9', '6/12', '6/6', '6/9'), iop: { re: 15, le: 16, method: 'NCT' } }, diagnoses: [], drops: [], examBy: '', examAt: null });
  Object.assign(V('Rajendran P'), { workup: { va: va('6/6', '6/9'), iop: { re: 17, le: 18, method: 'NCT' }, autoRef: { re: { sph: 0.75, cyl: 0, axis: 0 }, le: { sph: 1, cyl: -0.25, axis: 90 } } }, diagnoses: [], drops: [], examBy: '', examAt: null });
  Object.assign(V('Mary Pushpam'), { workup: { va: va('6/9', '6/12'), iop: { re: 16, le: 18, method: 'NCT' } }, diagnoses: [], drops: [], examBy: '', examAt: null });
  Object.assign(V('Ganesan R'), { workup: { va: va('6/60', '6/12', '6/36', '6/9'), iop: { re: 15, le: 15, method: 'NCT' } }, diagnoses: [{ eye: 'RE', name: 'Mature senile cataract', code: 'H25.2' }], surgeryAdvised: true, advice: 'RE SICS + PCIOL. Counselling for lens options.' });
  Object.assign(V('Fathima Beevi'), { diagnoses: [{ eye: 'LE', name: 'Pterygium', code: 'H11.0' }, { eye: 'BE', name: 'Dry eye disease', code: 'H04.12' }], drops: [{ name: 'Carboxymethylcellulose 0.5% (lubricant)', eye: 'BE', frequency: '1 drop 4 times a day', duration: '1 month', instructions: '' }] });
  for (const name of ['Karthik Raja', 'Vasanthi M', 'Subramaniam T']) Object.assign(V(name), { workup: null, workupBy: '', diagnoses: [], drops: [] });

  // Today's OPD bills for finished visits, and pharmacy for some.
  for (const v of todayVisits.filter((x) => x.stage === 'done' || x.stage === 'optical')) {
    const items = [{ label: v.visitType === 'new' ? 'Consultation (new)' : 'Consultation (review)', category: 'Consultation', qty: 1, rate: price(v.visitType === 'new' ? 'Consultation (new)' : 'Consultation (review)'), gstRate: 0, amount: price(v.visitType === 'new' ? 'Consultation (new)' : 'Consultation (review)') }];
    if (v.dilatedAt) items.push({ label: 'Dilated fundus examination', category: 'Investigation', qty: 1, rate: 150, gstRate: 0, amount: 150 });
    if (v.patientName === 'Lakshmi Ammal') items.push({ label: 'A-scan biometry', category: 'Investigation', qty: 1, rate: 500, gstRate: 0, amount: 500 });
    const total = items.reduce((s, i) => s + i.amount, 0);
    const pay = payment(total, TODAY, now.getHours());
    pay.at = new Date(Math.min(now.getTime(), v.stageLog[v.stageLog.length - 1].at.getTime() + 5 * 60000));
    bills.push({ billNo: billNo('OPD'), ...ref({ _id: v.patientId, mrn: v.mrn, name: v.patientName, age: v.age, sex: v.sex }), visitId: v._id, date: TODAY, category: 'OPD', items, discount: 0, gstAmount: 0, total, paid: total, payments: [pay], paymentMode: pay.mode, status: 'paid', createdBy: 'Kavitha N', createdAt: pay.at });
    if (v.drops.length && v.stage === 'done' && chance(0.6)) {
      const st = stockDocs.find((s: any) => s.name.startsWith(v.drops[0].name.split(' eye')[0].split(' (')[0])) ?? S('Carboxymethylcellulose 0.5% (lubricant) 10 ml');
      const bid = new Types.ObjectId();
      v.pharmacyBillId = bid;
      bills.push({ _id: bid, billNo: billNo('Pharmacy'), ...ref({ _id: v.patientId, mrn: v.mrn, name: v.patientName, age: v.age, sex: v.sex }), visitId: v._id, date: TODAY, category: 'Pharmacy', items: [{ label: `${st.brand} ${st.name}`, category: 'Pharmacy', qty: 1, rate: st.price, gstRate: 12, stockId: st._id, batch: st.batch, amount: st.price }], discount: 0, gstAmount: Math.round((st.price * 12) / 112 * 100) / 100, total: st.price, paid: st.price, payments: [{ ...pay, amount: st.price }], paymentMode: pay.mode, status: 'paid', createdBy: 'Ramesh Babu', createdAt: pay.at });
    }
  }
  visits.push(...todayVisits);

  // ---- today's surgery list and the week ahead ----
  const allChecks = Object.fromEntries(PRE_OP_CHECKS.map((c) => [c.key, true]));
  const murugan = P('Murugan S');
  surgeries.push(
    { ...ref(murugan), eye: 'RE', procedure: 'Phaco + foldable IOL', anaesthesia: 'Topical', surgeon: 'Dr. S. M. Bejan Singh', date: TODAY, time: '14:00', theatre: 'OT-1', status: 'pre-op', biometry: { al: 23.42, k1: 43.25, k2: 44, acd: 3.1, formula: 'SRK/T', aConstant: 118.7, target: -0.25 }, iol: { type: 'Foldable hydrophobic', brand: 'Alcon AcrySof IQ', power: 21.5 }, checklist: { ...allChecks, marking: false }, packagePrice: 28000, preOpNotes: 'RBS 168 mg/dl. BP 150/90.', nursing: { checks: { idBand: true, consent: true, jewellery: true, vitals: true }, vitals: [{ at: ago(50), bp: '150/90', pulse: 82, rbs: 168, by: 'Sister Beula' }], drops: [{ at: ago(30), drug: 'Moxifloxacin 0.5%', by: 'Sister Beula' }], notes: [] } },
    { ...ref(others[3]), eye: 'LE', procedure: 'SICS + PCIOL', anaesthesia: 'Peribulbar', surgeon: 'Dr. S. M. Bejan Singh', date: TODAY, time: '09:30', theatre: 'OT-1', status: 'done', biometry: { al: 23.1, k1: 43.75, k2: 44.5, formula: 'SRK/T', aConstant: 118.4 }, iol: { type: 'PMMA rigid', brand: 'Appasamy', power: 22 }, checklist: allChecks, packagePrice: 12000, operativeNotes: 'Uneventful.', nursing: { checks: { idBand: true, consent: true, jewellery: true, gown: true, dilated: true, antibiotic: true, marked: true, vitals: true, shield: true, postVitals: true }, vitals: [{ at: ago(200), bp: '138/84', pulse: 76, rbs: 142, by: 'Sister Beula' }, { at: ago(60), bp: '132/80', pulse: 74, rbs: null, by: 'Sister Beula' }], drops: [], notes: [] } },
    { ...ref(others[5]), eye: 'RE', procedure: 'Intravitreal anti-VEGF injection', anaesthesia: 'Topical', surgeon: 'Dr. Sanjana Bejan Singh', date: TODAY, time: '11:00', theatre: 'Injection room', status: 'in-ot', checklist: allChecks, packagePrice: 12000 },
    { ...ref(others[8]), eye: 'LE', procedure: 'Phaco + foldable IOL', anaesthesia: 'Topical', surgeon: 'Dr. S. M. Bejan Singh', date: TODAY, time: '15:30', theatre: 'OT-1', status: 'scheduled', iol: { type: 'Foldable hydrophilic', brand: 'Aurolab Aurovue', power: 22.5 }, checklist: { consent: true, bp: true, sugar: true, biometry: true }, packagePrice: 28000 },
    { ...ref(others[11]), eye: 'RE', procedure: 'LASIK / refractive surgery', anaesthesia: 'Topical', surgeon: 'Dr. Niranjana Bejan Singh', date: TODAY, time: '12:30', theatre: 'Laser Suite', status: 'scheduled', checklist: { consent: true, bp: true }, packagePrice: 45000 },
    { ...ref(P('Lakshmi Ammal')), visitId: V('Lakshmi Ammal')._id, eye: 'RE', procedure: 'SICS + PCIOL', anaesthesia: 'Peribulbar', surgeon: 'Dr. S. M. Bejan Singh', date: dayOffset(2), time: '09:30', theatre: 'OT-1', status: 'scheduled', biometry: { al: 22.9, k1: 43.5, k2: 44.25, acd: 2.9, formula: 'SRK/T', aConstant: 118.4, target: 0 }, iol: { type: 'PMMA rigid', brand: 'Appasamy', power: 22.5 }, checklist: { consent: true, bp: true, sugar: true, syringing: true }, packagePrice: 12000 },
    { ...ref(P('Ganesan R')), visitId: V('Ganesan R')._id, eye: 'RE', procedure: 'SICS + PCIOL', anaesthesia: 'Peribulbar', surgeon: 'Dr. S. M. Bejan Singh', date: '', status: 'advised', checklist: {}, packagePrice: 12000 },
    { ...ref(P('Fathima Beevi')), eye: 'LE', procedure: 'Pterygium excision + conjunctival autograft', anaesthesia: 'Peribulbar', surgeon: 'Dr. Niranjana Bejan Singh', date: dayOffset(5), time: '11:00', theatre: 'OT-2', status: 'scheduled', checklist: { consent: true }, packagePrice: 15000 },
    { ...ref(P('Mary Pushpam')), eye: 'LE', procedure: 'Phaco + foldable IOL', anaesthesia: 'Topical', surgeon: 'Dr. S. M. Bejan Singh', date: dayOffset(-7), time: '10:00', theatre: 'OT-1', status: 'done', biometry: { al: 23.8, k1: 44, k2: 44.5, acd: 3.2, formula: 'SRK/T', aConstant: 118.7, target: -0.25 }, iol: { type: 'Foldable hydrophobic', brand: 'Aurolab Aurovue', power: 20.5 }, checklist: allChecks, packagePrice: 28000, operativeNotes: 'Uneventful phaco. IOL in the bag.', reviews: [{ label: 'Day 1', date: dayOffset(-6), va: '6/18', iop: '18', notes: 'Mild corneal oedema, AC quiet', by: 'Dr. S. M. Bejan Singh' }] },
  );
  for (let d = 1; d <= 6; d++) {
    for (let k = 0; k < int(1, 3); k++) {
      const p = pick(others.filter((o: any) => o.age > 50));
      surgeries.push({ ...ref(p), eye: pick(['RE', 'LE']), procedure: pick(['Phaco + foldable IOL', 'SICS + PCIOL', 'Trabeculectomy']), anaesthesia: 'Peribulbar', surgeon: 'Dr. S. M. Bejan Singh', date: dayOffset(d), time: `${pad(int(9, 15))}:00`, theatre: 'OT-1', status: 'scheduled', checklist: { consent: true }, packagePrice: 15000 });
    }
  }

  // ---- appointments ahead ----
  const laterToday = [] as string[];
  for (let m = Math.ceil((now.getHours() * 60 + now.getMinutes() + 20) / 15) * 15; m <= 19 * 60 + 30 && laterToday.length < 10; m += 20) laterToday.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
  for (const time of laterToday) {
    const p = pick(others);
    const dept = pick(HISTORY_DEPTS);
    appointments.push({ date: TODAY, time, patientId: p._id, patientName: p.name, mrn: p.mrn, phone: p.phone, age: p.age, sex: p.sex, department: dept, doctor: DOC_FOR[dept] ?? '', room: roomOf(DOC_FOR[dept] ?? ''), reason: pick(['Review', 'Glasses check', 'Diabetic eye check', 'Post-op review']), source: pick(['Phone', 'WhatsApp', 'Website']), status: pick(['confirmed', 'confirmed', 'pending']), branch: 'Nagercoil' });
  }
  for (const nm of ['Thomas V', 'Nirmala K']) appointments.push({ date: TODAY, time: laterToday[0] ?? '18:00', patientId: null, patientName: nm, mrn: '', phone: phone(), age: int(30, 70), sex: nm.startsWith('Thomas') ? 'Male' : 'Female', department: 'Comprehensive Ophthalmology', doctor: 'Dr. Rebaikhan', room: 'C-6', reason: 'New patient — blurred vision', source: 'Phone', status: 'pending', branch: 'Nagercoil' });
  appointments.push({ date: TODAY, time: '10:30', patientId: others[20]._id, patientName: others[20].name, mrn: others[20].mrn, phone: others[20].phone, age: others[20].age, sex: others[20].sex, department: 'Glaucoma', doctor: 'Dr. Joe Christopher', room: 'C-7', reason: 'Review', source: 'Phone', status: 'cancelled', branch: 'Nagercoil' });
  appointments.push({ date: TODAY, time: '11:30', patientId: null, patientName: 'Kavya R', mrn: '', phone: phone(), age: 26, sex: 'Female', department: 'Optical', doctor: '', room: 'Optical', reason: 'Contact lens trial', source: 'WhatsApp', status: 'confirmed', branch: 'Nagercoil' });
  for (let d = 1; d <= 7; d++) {
    for (let k = 0; k < (d === 1 ? 22 : int(10, 18)); k++) {
      const p = pick(others);
      const dept = pick([...HISTORY_DEPTS, 'Optical']);
      appointments.push({ date: dayOffset(d), time: `${pad(int(9, 18))}:${pick(['00', '15', '30', '45'])}`, patientId: p._id, patientName: p.name, mrn: p.mrn, phone: p.phone, age: p.age, sex: p.sex, department: dept, doctor: DOC_FOR[dept] ?? '', room: roomOf(DOC_FOR[dept] ?? ''), reason: pick(['Review', 'Glasses check', 'Diabetic eye check', 'Post-op review', 'Cataract evaluation']), source: pick(['Phone', 'WhatsApp', 'Website', 'Camp referral']), status: chance(0.75) ? 'confirmed' : 'pending', branch: 'Nagercoil' });
    }
  }

  // ---- earlier history for the named cases (follow-ups, trends) ----
  const histVisit = (p: any, d: number, dept: string, extra: any) => ({ ...ref(p), date: dayOffset(d), token: 900 + Math.abs(d), visitType: 'review', complaint: 'Review', doctor: DOC_FOR[dept], department: dept, room: roomOf(DOC_FOR[dept]), priority: 'normal', queueStatus: 'waiting', queuedAt: at(dayOffset(d), 11), stage: 'done', stageLog: [{ stage: 'registered', at: at(dayOffset(d), 10), by: 'Kavitha N' }, { stage: 'done', at: at(dayOffset(d), 11, 20), by: 'Kavitha N' }], examBy: DOC_FOR[dept], examAt: at(dayOffset(d), 11), ...extra });
  visits.push(
    histVisit(P('Joseph Antony'), -90, 'Glaucoma', { workup: { va: va('6/9', '6/12'), iop: { re: 24, le: 22, method: 'Applanation' } }, exam: { fundus: { re: { disc: 'CDR 0.7, inferior notch' }, le: { disc: 'CDR 0.6' } } }, diagnoses: [{ eye: 'BE', name: 'Primary open-angle glaucoma', code: 'H40.11' }], drops: [{ name: 'Latanoprost 0.005% eye drops', eye: 'BE', frequency: '1 drop at bedtime', duration: 'Continue', instructions: '' }], advice: 'Continue drops. Fields and OCT RNFL next visit.', followUpDate: dayOffset(1) }),
    histVisit(P('Joseph Antony'), -200, 'Glaucoma', { workup: { va: va('6/9', '6/9'), iop: { re: 26, le: 23, method: 'Applanation' } }, diagnoses: [{ eye: 'BE', name: 'Primary open-angle glaucoma', code: 'H40.11' }] }),
    histVisit(P('Selvi K'), -180, 'Vitreo-Retina', { workup: { va: va('6/9', '6/9'), iop: { re: 14, le: 15, method: 'NCT' } }, diagnoses: [{ eye: 'BE', name: 'Non-proliferative diabetic retinopathy', code: 'E11.329' }], advice: 'Mild NPDR. Strict sugar control. Review in 6 months.', followUpDate: dayOffset(-2) }),
    histVisit(P('Murugan S'), -60, 'Cataract & IOL', { workup: { va: va('6/24', '6/18', '6/12', '6/9'), iop: { re: 16, le: 17, method: 'NCT' } }, diagnoses: [{ eye: 'BE', name: 'Immature senile cataract', code: 'H25.9' }, { eye: 'RE', name: 'Non-proliferative diabetic retinopathy', code: 'E11.329' }], surgeryAdvised: true, followUpDate: dayOffset(-30) }),
    histVisit(P('Fathima Beevi'), -14, 'Cornea', { workup: { va: va('6/9', '6/12') }, diagnoses: [{ eye: 'LE', name: 'Pterygium', code: 'H11.0' }], surgeryAdvised: true, followUpDate: dayOffset(3) }),
  );

  await M.Visits.insertMany(visits);
  await M.Bills.insertMany(bills);
  await M.Optical.insertMany([
    ...orders,
    { orderNo: `OPT-${String(++orderSeq).padStart(5, '0')}`, ...ref(P('Priya Dharshini')), phone: P('Priya Dharshini').phone, rx: rx([-3.5, -0.5, 10], [-3.25, -0.75, 170], 60), frame: 'Titan Eye+ TR90 full-rim', frameStockId: S('TR90 full-rim')._id, framePrice: 1800, lensType: 'Single vision', lensMaterial: 'Polycarbonate', coatings: ['Anti-reflection (ARC)', 'Blue-cut'], lensPrice: 2600, total: 4400, advance: 2000, dueDate: TODAY, status: 'ready' },
    { orderNo: `OPT-${String(++orderSeq).padStart(5, '0')}`, ...ref(murugan), phone: murugan.phone, rx: rx([0.5, -0.5, 90, 2.5], [0.75, 0, 0, 2.5], 64, 'Progressive'), frame: 'Titan Eye+ Metal half-rim', frameStockId: S('Metal half-rim')._id, framePrice: 1500, lensType: 'Progressive', lensMaterial: 'CR-39 (plastic)', coatings: ['Anti-reflection (ARC)'], lensPrice: 6500, total: 8000, advance: 4000, dueDate: dayOffset(2), status: 'in-lab' },
  ]);
  await M.Surgeries.insertMany(surgeries);
  await M.Appointments.insertMany(appointments);
  await M.Investigations.insertMany([
    { ...ref(P('Selvi K')), test: 'Fundus photograph', eye: 'RE', date: TODAY, status: 'done', images: ['/demo/eye/fundus-npdr.jpg'], orderedBy: 'Dr. Sanjana Bejan Singh', findings: 'Diabetic screening photo', visitId: V('Selvi K')._id },
    { ...ref(P('Subramaniam T')), test: 'Fundus photograph', eye: 'RE', date: TODAY, status: 'done', images: ['/demo/eye/fundus-pdr.jpg'], orderedBy: 'Dr. Sanjana Bejan Singh', findings: 'Sudden floaters RE', visitId: V('Subramaniam T')._id },
    { ...ref(murugan), test: 'Fundus photograph', eye: 'LE', date: TODAY, status: 'done', images: ['/demo/eye/fundus-normal.jpg'], orderedBy: 'Dr. S. M. Bejan Singh' },
    { ...ref(P('Anjali Nair')), test: 'OCT macula', eye: 'RE', date: TODAY, status: 'done', images: ['/demo/eye/fundus-dme.jpg'], orderedBy: 'Dr. Sanjana Bejan Singh', findings: 'Post anti-VEGF review' },
    { ...ref(P('Lakshmi Ammal')), test: 'Slit-lamp / anterior segment photo', eye: 'RE', date: TODAY, status: 'done', images: ['/demo/eye/cataract.png'], orderedBy: 'Dr. S. M. Bejan Singh', visitId: V('Lakshmi Ammal')._id },
    { ...ref(P('Fathima Beevi')), test: 'Slit-lamp / anterior segment photo', eye: 'LE', date: TODAY, status: 'done', images: ['/demo/eye/pterygium.jpg'], orderedBy: 'Dr. Niranjana Bejan Singh', visitId: V('Fathima Beevi')._id },
    { ...ref(P('Joseph Antony')), test: 'OCT RNFL (glaucoma)', eye: 'BE', date: TODAY, status: 'ordered', images: [], orderedBy: 'Dr. Joe Christopher', visitId: V('Joseph Antony')._id },
    { ...ref(P('Joseph Antony')), test: 'Visual field (perimetry)', eye: 'BE', date: TODAY, status: 'ordered', images: [], orderedBy: 'Dr. Joe Christopher', visitId: V('Joseph Antony')._id },
  ]);
  await M.Camps.insertMany([
    { name: 'Free eye screening camp', place: 'Lions Club Hall, Nagercoil', date: dayOffset(-12), sponsor: 'Lions Club Nagercoil · Kanyakumari District Blindness Prevention Society', team: 'Dr. Kishore Kumar Jacob, 2 optometrists, 3 nurses', status: 'done', screened: 186, cataract: 41, refractive: 58, glassesGiven: 37, diabeticScreened: 44, referred: 52, surgeriesBooked: 29, notes: 'Bus arranged for surgery patients on Saturday.' },
    { name: 'School vision screening', place: 'Government school, Colachel', date: dayOffset(-4), sponsor: 'JM Charitable Trust', team: '2 optometrists', status: 'done', screened: 412, cataract: 0, refractive: 63, glassesGiven: 48, diabeticScreened: 0, referred: 9, surgeriesBooked: 0, notes: '3 children suspected amblyopia, called for full check-up.' },
    { name: 'Diabetic retinopathy awareness camp', place: 'Primary Health Centre, Eraniel', date: dayOffset(6), sponsor: 'JM Charitable Trust', team: 'Dr. Rooshitha Bejan Singh, fundus camera team', status: 'planned' },
  ]);
  // ---- patient feedback (1-5 stars at the billing desk), 30 days ----
  const COMMENTS = ['Very good care, doctor explained clearly', 'Waiting time was long', 'Staff were kind', 'Clean hospital', 'Surgery went well, I can see clearly now', 'Billing was quick', 'Please add more chairs in the dilation hall', 'Good optical shop'];
  const fb: any[] = [];
  for (let d = -29; d <= 0; d++) {
    for (let k = 0; k < int(4, 9); k++) {
      const p = pick(patients);
      const rating = chance(0.72) ? 5 : chance(0.7) ? 4 : chance(0.6) ? 3 : int(1, 2);
      fb.push({ patientId: p._id, date: dayOffset(d), rating, comment: chance(0.35) ? pick(COMMENTS) : '', source: pick(['Billing desk', 'Billing desk', 'Optical', 'Pharmacy', 'Phone']) });
    }
  }
  await M.Feedback.insertMany(fb);
  await M.Offers.insertMany([
    { name: '20% off sunglasses', appliesTo: 'Sunglass', percent: 20, from: dayOffset(-10), to: dayOffset(20), active: true },
    { name: 'Kids frame week', appliesTo: 'Frame', percent: 10, from: dayOffset(-3), to: dayOffset(4), active: true },
    { name: 'Contact lens starter', appliesTo: 'Contact lens', percent: 15, from: dayOffset(-40), to: dayOffset(-5), active: false },
  ]);
  // A few desk notes on today's visits.
  await M.Visits.updateOne({ _id: V('Joseph Antony')._id }, { $push: { notes: { at: ago(60), by: 'Suresh Kumar', text: 'Says drops finished 10 days ago; cost was the problem. Check scheme cover.' } } });
  await M.Visits.updateOne({ _id: V('Mary Pushpam')._id }, { $push: { notes: { at: ago(40), by: 'Kavitha N', text: 'Came with daughter; needs wheelchair to OT block.' } } });

  await M.Counters.insertMany([
    { key: 'mrn', seq: patients.length },
    { key: 'bill', seq: billSeq },
    { key: 'optical', seq: orderSeq },
  ]);

  console.log(`✅ ${patients.length} patients · ${visits.length} visits (${todayVisits.length} today) · ${bills.length} bills · ${surgeries.length} surgeries · ${appointments.length} appointments · ${stockDocs.length} stock items`);
  console.log('   Logins (password Admin@123 locally): eye@ (doctor), optom@, eyedesk@, eyepharmacy@, eyeoptical@medios.ai');
}

main()
  .catch((err) => {
    console.error('seed-eye failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
