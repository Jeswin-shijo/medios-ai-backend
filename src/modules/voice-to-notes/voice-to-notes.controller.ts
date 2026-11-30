import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '../users/schemas/user.schema';
import { SOURCE_LANGUAGES, SourceLanguage, TRANSCRIPT_MAX } from './voice-note-ai';
import { VoiceToNotesService } from './voice-to-notes.service';

export class StructureNoteDto {
  @IsString()
  @IsNotEmpty({ message: 'Record some speech before creating a note.' })
  @MaxLength(TRANSCRIPT_MAX, { message: `The transcript is over ${TRANSCRIPT_MAX.toLocaleString('en-IN')} characters. Save this part and record the rest separately.` })
  transcript: string;

  @IsIn(SOURCE_LANGUAGES as unknown as string[])
  language: SourceLanguage;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  template?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  uhid?: string;
}

@ApiTags('Voice to Notes')
@ApiBearerAuth()
@Controller('voice-to-notes')
export class VoiceToNotesController {
  constructor(private readonly voiceService: VoiceToNotesService) {}

  @Post('structure')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.DOCTOR, UserRole.ADMIN, UserRole.NURSE)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Turn a speech transcript (English, Tamil or mixed) into a standard English clinical note' })
  structure(@Body() body: StructureNoteDto) {
    return this.voiceService.structure(body);
  }

  @Get('templates')
  @ApiOperation({ summary: 'Get clinical dictation templates' })
  getTemplates() {
    return this.voiceService.getTemplates();
  }
}
