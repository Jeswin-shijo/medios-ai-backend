// What an Indian eye hospital picks from every day. The hospital edits these lists; the screens offer them as
// choices but accept free text too.

export const EYE_PRICE_LIST: { label: string; category: string; amount: number }[] = [
  { label: 'Consultation (new)', category: 'Consultation', amount: 300 },
  { label: 'Consultation (review)', category: 'Consultation', amount: 150 },
  { label: 'Refraction / glasses test', category: 'Investigation', amount: 100 },
  { label: 'IOP (applanation tonometry)', category: 'Investigation', amount: 100 },
  { label: 'Dilated fundus examination', category: 'Investigation', amount: 150 },
  { label: 'A-scan biometry', category: 'Investigation', amount: 500 },
  { label: 'IOL Master biometry', category: 'Investigation', amount: 1200 },
  { label: 'OCT macula', category: 'Investigation', amount: 1500 },
  { label: 'OCT RNFL (glaucoma)', category: 'Investigation', amount: 1500 },
  { label: 'Visual field (perimetry)', category: 'Investigation', amount: 800 },
  { label: 'Fundus photography', category: 'Investigation', amount: 400 },
  { label: 'Slit-lamp photography', category: 'Investigation', amount: 200 },
  { label: 'Registration fee', category: 'Registration', amount: 50 },
  { label: 'B-scan ultrasound', category: 'Investigation', amount: 800 },
  { label: 'Corneal topography', category: 'Investigation', amount: 1000 },
  { label: 'FFA (fluorescein angiography)', category: 'Investigation', amount: 2500 },
  { label: 'Syringing (lacrimal)', category: 'Procedure', amount: 200 },
  { label: 'Foreign body removal', category: 'Procedure', amount: 300 },
  { label: 'YAG capsulotomy', category: 'Laser', amount: 2500 },
  { label: 'Laser PRP (per sitting)', category: 'Laser', amount: 3500 },
  { label: 'Intravitreal injection (anti-VEGF)', category: 'Procedure', amount: 12000 },
  { label: 'Eye drops & medicines', category: 'Pharmacy', amount: 0 },
];

export const EYE_PROCEDURES: { name: string; price: number; anaesthesia: string }[] = [
  { name: 'Phaco + foldable IOL', price: 28000, anaesthesia: 'Topical' },
  { name: 'SICS + PCIOL', price: 12000, anaesthesia: 'Peribulbar' },
  { name: 'Phaco + premium (toric/multifocal) IOL', price: 65000, anaesthesia: 'Topical' },
  { name: 'Trabeculectomy', price: 25000, anaesthesia: 'Peribulbar' },
  { name: 'Pterygium excision + conjunctival autograft', price: 15000, anaesthesia: 'Peribulbar' },
  { name: 'DCR (dacryocystorhinostomy)', price: 18000, anaesthesia: 'Local' },
  { name: 'Intravitreal anti-VEGF injection', price: 12000, anaesthesia: 'Topical' },
  { name: 'Vitrectomy (PPV)', price: 55000, anaesthesia: 'Peribulbar' },
  { name: 'LASIK / refractive surgery', price: 45000, anaesthesia: 'Topical' },
  { name: 'Squint correction', price: 30000, anaesthesia: 'General' },
  { name: 'Chalazion incision & curettage', price: 3000, anaesthesia: 'Local' },
];

export const EYE_DIAGNOSES: { name: string; code: string }[] = [
  { name: 'Immature senile cataract', code: 'H25.9' },
  { name: 'Mature senile cataract', code: 'H25.2' },
  { name: 'Posterior subcapsular cataract', code: 'H25.04' },
  { name: 'Pseudophakia', code: 'Z96.1' },
  { name: 'Posterior capsular opacification', code: 'H26.4' },
  { name: 'Myopia', code: 'H52.1' },
  { name: 'Hypermetropia', code: 'H52.0' },
  { name: 'Astigmatism', code: 'H52.2' },
  { name: 'Presbyopia', code: 'H52.4' },
  { name: 'Primary open-angle glaucoma', code: 'H40.11' },
  { name: 'Primary angle-closure glaucoma', code: 'H40.2' },
  { name: 'Ocular hypertension', code: 'H40.05' },
  { name: 'Non-proliferative diabetic retinopathy', code: 'E11.329' },
  { name: 'Proliferative diabetic retinopathy', code: 'E11.35' },
  { name: 'Diabetic macular oedema', code: 'E11.311' },
  { name: 'Age-related macular degeneration', code: 'H35.3' },
  { name: 'Hypertensive retinopathy', code: 'H35.03' },
  { name: 'Retinal detachment', code: 'H33.0' },
  { name: 'Allergic conjunctivitis', code: 'H10.1' },
  { name: 'Bacterial conjunctivitis', code: 'H10.0' },
  { name: 'Dry eye disease', code: 'H04.12' },
  { name: 'Pterygium', code: 'H11.0' },
  { name: 'Corneal ulcer', code: 'H16.0' },
  { name: 'Chalazion', code: 'H00.1' },
  { name: 'Nasolacrimal duct obstruction', code: 'H04.5' },
  { name: 'Amblyopia', code: 'H53.0' },
  { name: 'Squint (strabismus)', code: 'H50.9' },
];

export const EYE_DROPS: { name: string; frequency: string; duration: string }[] = [
  { name: 'Moxifloxacin 0.5% eye drops', frequency: '1 drop 4 times a day', duration: '1 week' },
  { name: 'Prednisolone acetate 1% eye drops', frequency: '1 drop 6 times a day, tapering weekly', duration: '6 weeks' },
  { name: 'Moxifloxacin + Dexamethasone eye drops', frequency: '1 drop 4 times a day', duration: '2 weeks' },
  { name: 'Nepafenac 0.1% eye drops', frequency: '1 drop 3 times a day', duration: '4 weeks' },
  { name: 'Carboxymethylcellulose 0.5% (lubricant)', frequency: '1 drop 4 times a day', duration: '1 month' },
  { name: 'Timolol 0.5% eye drops', frequency: '1 drop twice a day', duration: 'Continue' },
  { name: 'Latanoprost 0.005% eye drops', frequency: '1 drop at bedtime', duration: 'Continue' },
  { name: 'Brimonidine 0.2% eye drops', frequency: '1 drop twice a day', duration: 'Continue' },
  { name: 'Olopatadine 0.1% eye drops', frequency: '1 drop twice a day', duration: '2 weeks' },
  { name: 'Tropicamide + Phenylephrine (dilating)', frequency: '1 drop every 10 minutes x 3', duration: 'In clinic' },
  { name: 'Homatropine 2% eye drops', frequency: '1 drop twice a day', duration: '1 week' },
  { name: 'Ciprofloxacin eye ointment', frequency: 'At bedtime', duration: '1 week' },
];

export const LENS_TYPES = ['Single vision', 'Bifocal (Kryptok)', 'Bifocal (D-top)', 'Progressive', 'Reading only'];
export const LENS_MATERIALS = ['CR-39 (plastic)', 'Polycarbonate', 'High-index 1.67', 'Glass'];
export const LENS_COATINGS = ['Anti-reflection (ARC)', 'Blue-cut', 'Photochromic', 'Hard coat', 'UV400'];

export const PRE_OP_CHECKS: { key: string; label: string }[] = [
  { key: 'consent', label: 'Informed consent signed' },
  { key: 'bp', label: 'BP checked (< 160/100)' },
  { key: 'sugar', label: 'Blood sugar checked (RBS < 200)' },
  { key: 'ecg', label: 'ECG / physician fitness (age > 50)' },
  { key: 'syringing', label: 'Lacrimal syringing patent' },
  { key: 'biometry', label: 'Biometry done, IOL power chosen' },
  { key: 'xylocaine', label: 'Xylocaine sensitivity test' },
  { key: 'antibiotic', label: 'Pre-op antibiotic drops started' },
  { key: 'marking', label: 'Operative eye marked' },
];
