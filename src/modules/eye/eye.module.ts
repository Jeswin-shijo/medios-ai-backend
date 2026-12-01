import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { EyeController } from './eye.controller';
import { EyeService } from './eye.service';
import { EyeExtraService } from './eye-extra.service';
import { EyeOpsService } from './eye-ops.service';
import { EyeMoreService } from './eye-more.service';
import { AiModule } from '../ai/ai.module';
import {
  EyeBill,
  EyeBillSchema,
  EyeCamp,
  EyeCampSchema,
  EyeAppointment,
  EyeAppointmentSchema,
  EyeFeedback,
  EyeFeedbackSchema,
  EyeOffer,
  EyeOfferSchema,
  EyeStaff,
  EyeStaffSchema,
  EyeSettings,
  EyeSettingsSchema,
  EyeInvestigation,
  EyeInvestigationSchema,
  EyeStock,
  EyeStockSchema,
  EyeCounter,
  EyeCounterSchema,
  EyePatient,
  EyePatientSchema,
  EyeSurgery,
  EyeSurgerySchema,
  EyeVisit,
  EyeVisitSchema,
  OpticalOrder,
  OpticalOrderSchema,
} from './schemas/eye.schemas';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: EyePatient.name, schema: EyePatientSchema },
      { name: EyeVisit.name, schema: EyeVisitSchema },
      { name: EyeSurgery.name, schema: EyeSurgerySchema },
      { name: OpticalOrder.name, schema: OpticalOrderSchema },
      { name: EyeBill.name, schema: EyeBillSchema },
      { name: EyeCounter.name, schema: EyeCounterSchema },
      { name: EyeInvestigation.name, schema: EyeInvestigationSchema },
      { name: EyeStock.name, schema: EyeStockSchema },
      { name: EyeCamp.name, schema: EyeCampSchema },
      { name: EyeAppointment.name, schema: EyeAppointmentSchema },
      { name: EyeFeedback.name, schema: EyeFeedbackSchema },
      { name: EyeOffer.name, schema: EyeOfferSchema },
      { name: EyeStaff.name, schema: EyeStaffSchema },
      { name: EyeSettings.name, schema: EyeSettingsSchema },
    ]),
    AiModule,
  ],
  controllers: [EyeController],
  providers: [EyeService, EyeExtraService, EyeOpsService, EyeMoreService],
})
export class EyeModule {}
