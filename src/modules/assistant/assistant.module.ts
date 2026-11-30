import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AiModule } from '../ai/ai.module';
import { Consultation, ConsultationSchema } from '../consultations/schemas/consultation.schema';
import { LabTestReport, LabTestReportSchema } from '../lab-reports/schemas/lab-report.schema';
import { Medication, MedicationSchema } from '../medications/schemas/medication.schema';
import { Patient, PatientSchema } from '../patients/schemas/patient.schema';
import { VitalsRecord, VitalsRecordSchema } from '../vitals/schemas/vitals.schema';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';

@Module({
  imports: [
    AiModule,
    MongooseModule.forFeature([
      { name: Patient.name, schema: PatientSchema },
      { name: Medication.name, schema: MedicationSchema },
      { name: VitalsRecord.name, schema: VitalsRecordSchema },
      { name: LabTestReport.name, schema: LabTestReportSchema },
      { name: Consultation.name, schema: ConsultationSchema },
    ]),
  ],
  controllers: [AssistantController],
  providers: [AssistantService],
})
export class AssistantModule {}
