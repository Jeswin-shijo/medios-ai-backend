import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MessageThread, MessageThreadSchema } from './schemas/message.schema';
import { StaffConversation, StaffConversationSchema, StaffMessage, StaffMessageSchema } from './schemas/staff-chat.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Patient, PatientSchema } from '../patients/schemas/patient.schema';
import { MessagesService } from './messages.service';
import { StaffChatService } from './staff-chat.service';
import { MessagesController } from './messages.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MessageThread.name, schema: MessageThreadSchema },
      { name: StaffConversation.name, schema: StaffConversationSchema },
      { name: StaffMessage.name, schema: StaffMessageSchema },
      { name: User.name, schema: UserSchema },
      { name: Patient.name, schema: PatientSchema },
    ]),
  ],
  controllers: [MessagesController],
  providers: [MessagesService, StaffChatService],
  exports: [MessagesService, MongooseModule],
})
export class MessagesModule {}
