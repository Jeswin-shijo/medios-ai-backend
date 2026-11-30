import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../users/schemas/user.schema';
import { ASSIST_CONTEXTS, AssistContext, DRAFT_MAX, QUESTION_MAX } from './assistant-ai';
import { AssistantService } from './assistant.service';

export class AskAssistantDto {
  @IsString()
  @IsNotEmpty({ message: 'Type or say a question first.' })
  @MaxLength(QUESTION_MAX, { message: `Keep the question under ${QUESTION_MAX} characters.` })
  question: string;

  @IsIn(ASSIST_CONTEXTS as unknown as string[])
  context: AssistContext;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  uhid?: string;

  /** What is on screen now: the note or medicines being written. */
  @IsOptional()
  @IsString()
  @MaxLength(DRAFT_MAX)
  draft?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  reportId?: string;
}

@ApiTags('AI Assistant')
@ApiBearerAuth()
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Post('ask')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.NURSE, UserRole.PHARMACIST, UserRole.LAB)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Ask the clinical assistant (English, Tamil or Tanglish), optionally about one patient, note or lab report' })
  ask(@Body() body: AskAssistantDto) {
    return this.assistant.ask(body);
  }
}
