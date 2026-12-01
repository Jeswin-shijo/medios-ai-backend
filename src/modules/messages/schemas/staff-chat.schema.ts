import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

/** A person in a staff conversation, as shown in the list (kept so a renamed account still reads right). */
@Schema({ _id: false })
export class ChatMember {
  @Prop({ required: true })
  id: string;

  @Prop({ required: true })
  name: string;

  @Prop({ default: '' })
  role: string;

  @Prop({ default: '' })
  department: string;
}

/** A conversation between staff: one-to-one (two members) or a named group. */
@Schema({ timestamps: true })
export class StaffConversation {
  /** User ids of the members; a direct chat has exactly two. */
  @Prop({ type: [String], required: true, index: true })
  memberIds: string[];

  @Prop({ type: [ChatMember], default: [] })
  members: ChatMember[];

  @Prop({ default: false })
  isGroup: boolean;

  /** Groups only (e.g. "Cardiology team"). */
  @Prop({ default: '' })
  title: string;

  @Prop({ default: '' })
  lastText: string;

  @Prop({ default: '' })
  lastSenderName: string;

  @Prop({ type: Date, default: null })
  lastAt: Date | null;

  /** When each member last read the conversation: user id → time. */
  @Prop({ type: Map, of: Date, default: {} })
  readAt: Map<string, Date>;
}

export type StaffConversationDocument = StaffConversation & Document<Types.ObjectId>;
export const StaffConversationSchema = SchemaFactory.createForClass(StaffConversation);
StaffConversationSchema.index({ memberIds: 1, lastAt: -1 });

/** One message in a staff conversation. */
@Schema({ timestamps: { createdAt: true, updatedAt: false } })
export class StaffMessage {
  @Prop({ required: true, index: true })
  conversationId: string;

  @Prop({ required: true })
  senderId: string;

  @Prop({ required: true })
  senderName: string;

  @Prop({ default: '' })
  senderRole: string;

  @Prop({ required: true })
  text: string;

  /** A patient the message is about, so the reader can open their record. */
  @Prop({ default: '' })
  uhid: string;

  @Prop({ default: '' })
  patientName: string;

  createdAt?: Date;
}

export type StaffMessageDocument = StaffMessage & Document<Types.ObjectId>;
export const StaffMessageSchema = SchemaFactory.createForClass(StaffMessage);
StaffMessageSchema.index({ conversationId: 1, createdAt: 1 });
