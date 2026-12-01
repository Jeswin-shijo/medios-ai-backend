import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ErModule } from '../er/er.module';
import { AmbulanceController } from './ambulance.controller';
import { AmbulanceBase, AmbulanceBaseSchema, AmbulanceTrip, AmbulanceTripSchema } from './ambulance.schema';
import { AmbulanceService } from './ambulance.service';
import { WhatsappService } from './whatsapp.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AmbulanceTrip.name, schema: AmbulanceTripSchema },
      { name: AmbulanceBase.name, schema: AmbulanceBaseSchema },
    ]),
    ErModule,
  ],
  controllers: [AmbulanceController],
  providers: [AmbulanceService, WhatsappService],
})
export class AmbulanceModule {}
