import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AiModule } from '../ai/ai.module';
import { Patient, PatientSchema } from '../patients/schemas/patient.schema';
import { VoiceToNotesService } from './voice-to-notes.service';
import { VoiceToNotesController } from './voice-to-notes.controller';

@Module({
  imports: [AiModule, MongooseModule.forFeature([{ name: Patient.name, schema: PatientSchema }])],
  controllers: [VoiceToNotesController],
  providers: [VoiceToNotesService],
  exports: [VoiceToNotesService],
})
export class VoiceToNotesModule {}
