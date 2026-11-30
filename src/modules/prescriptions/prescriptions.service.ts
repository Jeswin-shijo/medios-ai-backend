import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Actor } from '../beds/actor';
import { PharmacyPrescriptionsService } from '../pharmacy/pharmacy-prescriptions.service';
import { allergyNameChecks, nameChecks } from '../pharmacy/pharmacy-rules';
import { recordOnTimeline } from '../timeline/timeline-record';
import { displayTime } from '../../common/utils/clinic-time';
import { Prescription, PrescriptionDocument } from './schemas/prescription.schema';

const ALTERNATIVES: Record<string, { generic: string; alternatives: string[] }> = {
  metformin: {
    generic: 'Metformin Hydrochloride (Glucophage)',
    alternatives: ['Glycomet 500mg', 'Riomet', 'Janumet (Metformin + Sitagliptin)'],
  },
  telmisartan: {
    generic: 'Telmisartan (Micardis)',
    alternatives: ['Telma 40', 'Cresort 40', 'Losartan 50mg', 'Olmesartan 20mg'],
  },
  atorvastatin: {
    generic: 'Atorvastatin Calcium (Lipitor)',
    alternatives: ['Atorva 10', 'Lipikind 10', 'Rosuvastatin 5mg'],
  },
};

/** The server owns these: a client body (the web PUTs the whole record back) never sets them. */
function withoutPharmacyFields<T extends object>(body: T): T {
  const clean = { ...body } as Record<string, unknown>;
  delete clean.pharmacyRev;
  delete clean.pharmacyBy;
  delete clean.pharmacyPending;
  return clean as T;
}

@Injectable()
export class PrescriptionsService {
  private readonly logger = new Logger(PrescriptionsService.name);

  constructor(
    @InjectModel(Prescription.name)
    private prescriptionModel: Model<PrescriptionDocument>,
    private readonly pharmacy: PharmacyPrescriptionsService,
  ) {}

  async findByPatient(uhid: string): Promise<Prescription[]> {
    return this.prescriptionModel.find({ uhid }).sort({ createdAt: -1 }).exec();
  }

  async findOne(id: string): Promise<PrescriptionDocument> {
    const rx = await this.prescriptionModel.findById(id).exec();
    if (!rx) {
      throw new NotFoundException(`Prescription ${id} not found`);
    }
    return rx;
  }

  async create(data: Partial<Prescription>, actor: Actor): Promise<PrescriptionDocument> {
    const rx = new this.prescriptionModel({ ...withoutPharmacyFields(data), pharmacyRev: 1, pharmacyPending: true, pharmacyBy: { id: actor.id, name: actor.name } });
    const saved = await rx.save();
    await this.handOff(saved);
    await this.afterSave(saved);
    return saved;
  }

  async update(id: string, updates: Partial<Prescription>, actor: Actor): Promise<PrescriptionDocument> {
    const rx = await this.findOne(id);
    Object.assign(rx, withoutPharmacyFields(updates));
    // An atomic increment of the stored value: a stale copy of the record can never repeat a revision.
    rx.$inc('pharmacyRev', 1);
    // Always written, even when the loaded copy already says true: a sync may have cleared it since the load.
    rx.pharmacyPending = true;
    rx.markModified('pharmacyPending');
    rx.pharmacyBy = { id: actor.id, name: actor.name };
    const saved = await rx.save();
    await this.handOff(saved);
    await this.afterSave(saved);
    return saved;
  }

  /** Keeps the medication list and the timeline in step with a saved prescription. Never fails the save. */
  private async afterSave(rx: PrescriptionDocument): Promise<void> {
    try {
      await this.syncMedications(rx);
    } catch (e) {
      this.logger.error(`Prescription ${String(rx._id)} saved but the medication list was not updated: ${e instanceof Error ? e.message : String(e)}`);
    }
    const items = rx.items ?? [];
    await recordOnTimeline(this.prescriptionModel.db, {
      uhid: rx.uhid,
      date: rx.date,
      time: displayTime((rx as unknown as { createdAt?: Date }).createdAt ?? new Date()),
      category: 'Prescription',
      title: `Prescription · ${items.length} medicine${items.length === 1 ? '' : 's'}`,
      subtitle: items.map((i) => `${i.medicine} ${i.dose} ${i.frequency}`.trim()).join(', ').slice(0, 200),
      doctor: rx.doctor,
      status: 'Completed',
      source: 'prescription',
      sourceId: String(rx._id),
    });
  }

  /**
   * The patient's current medication list follows the prescription: a prescribed medicine is
   * added or updated (dose, frequency, instructions), and one marked Stopped/Completed/Paused
   * here changes its status there. Medicines not on the prescription are left alone: stopping
   * them is the doctor's own action on the Medications screen.
   */
  private async syncMedications(rx: PrescriptionDocument): Promise<void> {
    const meds = this.prescriptionModel.db.models.Medication as Model<any> | undefined;
    if (!meds) return;
    const current = await meds.find({ uhid: rx.uhid }).exec();
    const byName = (name: string) => {
      const n = name.trim().toLowerCase();
      const same = current.filter((m) => String(m.medicine).trim().toLowerCase() === n);
      return same.find((m) => m.status === 'Active') ?? same.find((m) => m.status === 'Paused') ?? same[0];
    };
    for (const item of rx.items ?? []) {
      if (!item.medicine?.trim()) continue;
      const found = byName(item.medicine);
      const fields = {
        medicine: item.medicine.trim(),
        brand: item.brand ?? '',
        dose: item.dose,
        frequency: item.frequency,
        duration: item.duration,
        route: item.route || 'Oral',
        instructions: item.instructions ?? '',
        indication: item.indication ?? '',
        status: item.status || 'Active',
      };
      if (found && found.status !== 'Stopped' && found.status !== 'Completed') {
        const changed = found.dose !== fields.dose || found.frequency !== fields.frequency;
        Object.assign(found, fields, changed && fields.status === 'Active' ? { startDate: rx.date } : {});
        await found.save();
      } else if (fields.status === 'Active' || fields.status === 'Paused') {
        // New to the list, or restarted after being stopped.
        await meds.create({ uhid: rx.uhid, ...fields, startDate: rx.date });
      }
    }
  }

  /** Tells Pharmacy about the saved revision. The save never fails because of Pharmacy: reconcile picks it up later. */
  private async handOff(rx: PrescriptionDocument): Promise<void> {
    try {
      await this.pharmacy.sync(String(rx._id));
    } catch (e) {
      this.logger.error(`Prescription ${String(rx._id)} was saved but not sent to Pharmacy yet: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Drug pairs (clashes, doubles) and, when the patient is given, their recorded allergies. Red first. */
  async checkInteractions(medicines: string[], uhid?: string) {
    const patients = this.prescriptionModel.db.models.Patient as Model<any> | undefined;
    const patient = uhid && patients ? await patients.findOne({ uhid }).select('allergies').lean<{ allergies?: string[] }>().exec() : null;
    const flags = [...allergyNameChecks(medicines, patient?.allergies ?? []), ...nameChecks(medicines)];
    flags.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'red' ? -1 : 1));
    const warnings = flags.map((f) => `${f.severity === 'red' ? 'Red' : 'Amber'}: ${f.text}`);
    return {
      allergiesChecked: !!patient,
      hasInteractions: warnings.length > 0,
      warnings,
      checkedMedicinesCount: medicines.length,
    };
  }

  async getAlternatives(medicine: string) {
    const key = medicine.toLowerCase();
    for (const [k, v] of Object.entries(ALTERNATIVES)) {
      if (key.includes(k)) {
        return v;
      }
    }
    return {
      generic: medicine,
      alternatives: [`Generic alternative for ${medicine}`],
    };
  }
}
