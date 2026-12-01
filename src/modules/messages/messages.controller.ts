import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { MessagesService } from './messages.service';
import { StaffChatService, type ChatActor } from './staff-chat.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Messages & Teleconsultation')
@ApiBearerAuth()
@Controller('messages')
export class MessagesController {
  constructor(
    private readonly messagesService: MessagesService,
    private readonly staffChat: StaffChatService,
  ) {}

  // ---------- Staff messaging (doctor to doctor, doctor to nurse, ...) ----------

  @Get('staff/people')
  @ApiOperation({ summary: 'Colleagues the signed-in person can message' })
  people(@CurrentUser() user: ChatActor) {
    return this.staffChat.people(user);
  }

  @Get('staff/conversations')
  @ApiOperation({ summary: "The signed-in person's conversations, latest first, with unread counts" })
  conversations(@CurrentUser() user: ChatActor) {
    return this.staffChat.list(user);
  }

  @Post('staff/conversations')
  @ApiOperation({ summary: 'Open the one-to-one conversation with a colleague, or start a group' })
  open(@CurrentUser() user: ChatActor, @Body('memberIds') memberIds: unknown, @Body('title') title?: unknown) {
    return this.staffChat.open(user, memberIds, title);
  }

  @Get('staff/conversations/:id/messages')
  @ApiOperation({ summary: 'Messages of a conversation; `since` returns only newer ones' })
  @ApiQuery({ name: 'since', required: false })
  history(@CurrentUser() user: ChatActor, @Param('id') id: string, @Query('since') since?: string) {
    return this.staffChat.history(user, id, since);
  }

  @Post('staff/conversations/:id/messages')
  @ApiOperation({ summary: 'Send a message, optionally about a patient (uhid)' })
  send(@CurrentUser() user: ChatActor, @Param('id') id: string, @Body('text') text: unknown, @Body('uhid') uhid?: unknown) {
    return this.staffChat.send(user, id, text, uhid);
  }

  @Post('staff/conversations/:id/read')
  @ApiOperation({ summary: 'Mark a conversation as read' })
  read(@CurrentUser() user: ChatActor, @Param('id') id: string) {
    return this.staffChat.markRead(user, id);
  }

  @Get('unread-count')
  @ApiOperation({ summary: "Unread staff messages for the signed-in person" })
  async getUnreadCount(@CurrentUser() user: ChatActor) {
    return { unreadCount: await this.staffChat.unreadTotal(user) };
  }

  // ---------- Patient threads (older) ----------

  @Get('threads')
  @ApiOperation({ summary: 'Get chat threads filtered by category' })
  @ApiQuery({ name: 'category', required: false })
  async findAll(@Query('category') category?: string) {
    return this.messagesService.findAll(category);
  }

  @Get('threads/:id')
  @ApiOperation({ summary: 'Get message history of a thread' })
  async findOne(@Param('id') id: string) {
    return this.messagesService.findOne(id);
  }

  @Post('threads/:id/send')
  @ApiOperation({ summary: 'Send a message in a thread' })
  async sendMessage(
    @Param('id') id: string,
    @Body('text') text: string,
    @Body('sender') sender?: string,
    @Body('attachment') attachment?: any,
  ) {
    return this.messagesService.sendMessage(
      id,
      sender || 'doctor',
      text,
      attachment,
    );
  }

  @Patch('threads/:id/read')
  @ApiOperation({ summary: 'Mark thread as read' })
  async markAsRead(@Param('id') id: string) {
    return this.messagesService.markAsRead(id);
  }
}
