import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Admission, AdmissionSchema } from '../beds/schemas/admission.schema';
import { Bed, BedSchema } from '../beds/schemas/bed.schema';
import { Ward, WardSchema } from '../beds/schemas/ward.schema';
import { Patient, PatientSchema } from '../patients/schemas/patient.schema';
import { Medication, MedicationSchema } from '../medications/schemas/medication.schema';
import { LabRequest, LabRequestSchema } from '../lab/schemas/lab-request.schema';
import { LabSample, LabSampleSchema } from '../lab/schemas/lab-sample.schema';
import { LabLine, LabLineSchema } from '../lab/schemas/lab-line.schema';
import { TaskAlertItem, TaskAlertItemSchema } from '../tasks-alerts/schemas/task-alert.schema';
import { VitalsRecord, VitalsRecordSchema } from '../vitals/schemas/vitals.schema';
import { VitalsModule } from '../vitals/vitals.module';
import {
  Equipment,
  EquipmentSchema,
  IoEntry,
  IoEntrySchema,
  MedAdministration,
  MedAdministrationSchema,
  NursingNote,
  NursingNoteSchema,
  NursingTask,
  NursingTaskSchema,
  PatientRequest,
  PatientRequestSchema,
  ShiftHandover,
  ShiftHandoverSchema,
  SupplyItem,
  SupplyItemSchema,
  SupplyMovement,
  SupplyMovementSchema,
  SupplyRequest,
  SupplyRequestSchema,
} from './schemas/nursing.schemas';
import { NursingContextService } from './nursing-context.service';
import { NursingRecordsService } from './nursing-records.service';
import { NursingBoardService } from './nursing-board.service';
import { NursingSuppliesService } from './nursing-supplies.service';
import { NursingController } from './nursing.controller';

/** The nurse workstation: the ward's patients, MAR, vitals, fluids, notes, requests, tasks, handover and the ward store. */
@Module({
  imports: [
    VitalsModule,
    MongooseModule.forFeature([
      { name: Admission.name, schema: AdmissionSchema },
      { name: Bed.name, schema: BedSchema },
      { name: Ward.name, schema: WardSchema },
      { name: Patient.name, schema: PatientSchema },
      { name: Medication.name, schema: MedicationSchema },
      { name: LabRequest.name, schema: LabRequestSchema },
      { name: LabSample.name, schema: LabSampleSchema },
      { name: LabLine.name, schema: LabLineSchema },
      { name: TaskAlertItem.name, schema: TaskAlertItemSchema },
      { name: VitalsRecord.name, schema: VitalsRecordSchema },
      { name: NursingTask.name, schema: NursingTaskSchema },
      { name: MedAdministration.name, schema: MedAdministrationSchema },
      { name: IoEntry.name, schema: IoEntrySchema },
      { name: NursingNote.name, schema: NursingNoteSchema },
      { name: PatientRequest.name, schema: PatientRequestSchema },
      { name: ShiftHandover.name, schema: ShiftHandoverSchema },
      { name: SupplyItem.name, schema: SupplyItemSchema },
      { name: SupplyMovement.name, schema: SupplyMovementSchema },
      { name: SupplyRequest.name, schema: SupplyRequestSchema },
      { name: Equipment.name, schema: EquipmentSchema },
    ]),
  ],
  controllers: [NursingController],
  providers: [NursingContextService, NursingRecordsService, NursingBoardService, NursingSuppliesService],
})
export class NursingModule {}
