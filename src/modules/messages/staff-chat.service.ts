import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { User, UserDocument } from '../users/schemas/user.schema';
import { Patient } from '../patients/schemas/patient.schema';
import { StaffConversation, StaffConversationDocument, StaffMessage, StaffMessageDocument } from './schemas/staff-chat.schema';

/** The signed-in person, as the JWT strategy attaches them. */
export interface ChatActor {
  _id: unknown;
  name: string;
  role: string;
  department?: string;
}

const MAX_TEXT = 2000;
const MAX_GROUP = 20;
const PAGE = 200;

const idOf = (a: ChatActor) => String(a._id);

/**
 * Staff messaging: one-to-one and group conversations between hospital staff (doctor to doctor, doctor to nurse,
 * and so on). Only members can read or write a conversation. Unread counts come from each member's last read time.
 */
@Injectable()
export class StaffChatService {
  constructor(
    @InjectModel(StaffConversation.name) private readonly conversations: Model<StaffConversationDocument>,
    @InjectModel(StaffMessage.name) private readonly messages: Model<StaffMessageDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Patient.name) private readonly patients: Model<Patient>,
  ) {}

  /** Everyone active the person can start a conversation with (not themselves). */
  async people(actor: ChatActor) {
    const rows = await this.users
      .find({ isActive: true, _id: { $ne: actor._id } })
      .select('name role department specialty avatar')
      .sort({ name: 1 })
      .lean()
      .exec();
    return rows.map((u) => ({
      id: String(u._id),
      name: u.name,
      role: u.role,
      department: u.department || u.specialty || '',
      avatar: u.avatar || '',
    }));
  }

  /** The person's conversations, latest first, each with its unread count. */
  async list(actor: ChatActor) {
    const me = idOf(actor);
    const rows = await this.conversations.find({ memberIds: me }).sort({ lastAt: -1, updatedAt: -1 }).limit(100).exec();
    return Promise.all(rows.map(async (c) => ({ ...this.view(c, me), unread: await this.unreadIn(c, me) })));
  }

  /** Opens the one-to-one conversation with a colleague (made the first time), or starts a group. */
  async open(actor: ChatActor, memberIds: unknown, title?: unknown) {
    const me = idOf(actor);
    const others = [...new Set((Array.isArray(memberIds) ? memberIds : []).map(String))].filter((id) => id !== me);
    if (!others.length) throw new BadRequestException('Choose at least one colleague.');
    if (others.length > MAX_GROUP) throw new BadRequestException(`A group can have at most ${MAX_GROUP} people.`);
    if (others.some((id) => !isValidObjectId(id))) throw new BadRequestException('Unknown colleague.');
    const found = await this.users.find({ _id: { $in: others }, isActive: true }).select('name role department specialty').lean().exec();
    if (found.length !== others.length) throw new BadRequestException('Unknown colleague.');

    const isGroup = others.length > 1;
    if (!isGroup) {
      const existing = await this.conversations.findOne({ isGroup: false, memberIds: { $all: [me, others[0]], $size: 2 } }).exec();
      if (existing) return { ...this.view(existing, me), unread: await this.unreadIn(existing, me) };
    }
    const members = [
      { id: me, name: actor.name, role: actor.role, department: actor.department ?? '' },
      ...found.map((u) => ({ id: String(u._id), name: u.name, role: u.role, department: u.department || u.specialty || '' })),
    ];
    const name = typeof title === 'string' ? title.trim().slice(0, 60) : '';
    const created = await this.conversations.create({
      memberIds: [me, ...others],
      members,
      isGroup,
      title: isGroup ? name || members.map((m) => m.name.split(' ')[0]).join(', ') : '',
      readAt: { [me]: new Date() },
    });
    return { ...this.view(created, me), unread: 0 };
  }

  /** Messages of a conversation the person is in; `since` returns only newer ones (for polling). */
  async history(actor: ChatActor, conversationId: string, since?: string) {
    await this.member(actor, conversationId);
    const filter: Record<string, unknown> = { conversationId };
    const after = since ? new Date(since) : null;
    if (after && !Number.isNaN(after.getTime())) filter.createdAt = { $gt: after };
    const rows = await this.messages.find(filter).sort({ createdAt: -1 }).limit(PAGE).lean().exec();
    return rows.reverse().map((m) => this.messageView(m));
  }

  async send(actor: ChatActor, conversationId: string, text: unknown, uhid?: unknown) {
    const conv = await this.member(actor, conversationId);
    const body = typeof text === 'string' ? text.trim() : '';
    if (!body) throw new BadRequestException('Type a message.');
    if (body.length > MAX_TEXT) throw new BadRequestException(`Keep a message under ${MAX_TEXT} characters.`);
    let patient: { uhid: string; name: string } | null = null;
    if (typeof uhid === 'string' && uhid.trim()) {
      const p = await this.patients.findOne({ uhid: uhid.trim() }).select('uhid name').lean().exec();
      if (!p) throw new BadRequestException('That patient was not found.');
      patient = { uhid: p.uhid, name: (p as unknown as { name: string }).name };
    }
    const me = idOf(actor);
    const saved = await this.messages.create({
      conversationId,
      senderId: me,
      senderName: actor.name,
      senderRole: actor.role,
      text: body,
      uhid: patient?.uhid ?? '',
      patientName: patient?.name ?? '',
    });
    conv.lastText = body.slice(0, 140);
    conv.lastSenderName = actor.name;
    conv.lastAt = saved.createdAt ?? new Date();
    conv.readAt.set(me, conv.lastAt);
    await conv.save();
    return this.messageView(saved.toObject());
  }

  async markRead(actor: ChatActor, conversationId: string) {
    const conv = await this.member(actor, conversationId);
    conv.readAt.set(idOf(actor), new Date());
    await conv.save();
    return { ok: true };
  }

  /** Unread messages across all the person's conversations (the sidebar badge). */
  async unreadTotal(actor: ChatActor) {
    const me = idOf(actor);
    const rows = await this.conversations.find({ memberIds: me, lastAt: { $ne: null } }).exec();
    const counts = await Promise.all(rows.map((c) => this.unreadIn(c, me)));
    return counts.reduce((t, n) => t + n, 0);
  }

  private async member(actor: ChatActor, conversationId: string) {
    if (!isValidObjectId(conversationId)) throw new NotFoundException('Conversation not found.');
    const conv = await this.conversations.findById(conversationId).exec();
    if (!conv) throw new NotFoundException('Conversation not found.');
    if (!conv.memberIds.includes(idOf(actor))) throw new ForbiddenException('You are not in this conversation.');
    return conv;
  }

  private unreadIn(c: StaffConversationDocument, me: string) {
    if (!c.lastAt) return Promise.resolve(0);
    const read = c.readAt?.get(me);
    if (read && read >= c.lastAt) return Promise.resolve(0);
    return this.messages.countDocuments({ conversationId: String(c._id), senderId: { $ne: me }, ...(read ? { createdAt: { $gt: read } } : {}) }).exec();
  }

  private view(c: StaffConversationDocument, me: string) {
    const others = c.members.filter((m) => m.id !== me);
    return {
      id: String(c._id),
      isGroup: c.isGroup,
      title: c.isGroup ? c.title : (others[0]?.name ?? 'Conversation'),
      members: c.members.map((m) => ({ id: m.id, name: m.name, role: m.role, department: m.department })),
      lastText: c.lastText,
      lastSenderName: c.lastSenderName,
      lastAt: c.lastAt,
    };
  }

  private messageView(m: Partial<StaffMessage> & { _id?: unknown; createdAt?: Date }) {
    return {
      id: String(m._id),
      senderId: m.senderId,
      senderName: m.senderName,
      senderRole: m.senderRole,
      text: m.text,
      uhid: m.uhid || undefined,
      patientName: m.patientName || undefined,
      at: m.createdAt,
    };
  }
}
