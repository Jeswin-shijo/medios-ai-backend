import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  DOSE_OUTCOMES,
  EQUIPMENT_STATUSES,
  NOTE_TYPES,
  NURSING_PRIORITIES,
  NURSING_TASK_KINDS,
  REQUEST_TYPES,
} from '../schemas/nursing.schemas';
import { INTAKE_KINDS, OUTPUT_KINDS } from '../nursing-rules';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const UHID = /^[A-Za-z0-9-]{3,30}$/;

export class WardQueryDto {
  @ApiPropertyOptional({ description: 'A ward code (GWB); empty for every ward' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^[A-Z0-9-]{1,12}$/, { message: 'ward must be a ward code' })
  ward?: string;
}

export class UhidParam {
  @Matches(UHID, { message: 'Not a valid UHID' })
  uhid: string;
}

export class IdParam {
  @IsMongoId({ message: 'Not a valid id' })
  id: string;
}

export class CreateTaskDto {
  @ApiProperty() @Transform(trim) @Matches(UHID, { message: 'Choose a patient' }) uhid: string;
  @ApiProperty() @Transform(trim) @IsString() @MinLength(2, { message: 'Write what needs doing' }) @MaxLength(120) title: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) detail?: string;
  @ApiProperty({ enum: NURSING_TASK_KINDS }) @IsIn(NURSING_TASK_KINDS as unknown as string[]) kind: string;
  @ApiProperty({ enum: NURSING_PRIORITIES }) @IsIn(NURSING_PRIORITIES as unknown as string[]) priority: string;
  @ApiProperty({ description: 'ISO time' }) @IsDateString({}, { message: 'Choose when it is due' }) dueAt: string;
}

export class TaskActionDto {
  @ApiProperty({ enum: ['start', 'complete', 'snooze', 'cancel', 'reopen'] })
  @IsIn(['start', 'complete', 'snooze', 'cancel', 'reopen'])
  action: 'start' | 'complete' | 'snooze' | 'cancel' | 'reopen';
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) notes?: string;
  @ApiPropertyOptional({ description: 'Snooze minutes (5–120), 15 by default' }) @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(120) minutes?: number;
}

export class AdministerDto {
  @ApiProperty() @IsMongoId({ message: 'Choose a medicine' }) medicationId: string;
  @ApiProperty({ description: 'The slot (ISO); for an SOS dose, leave empty: it is now' })
  @IsOptional()
  @IsDateString()
  slot?: string;
  @ApiProperty({ enum: DOSE_OUTCOMES }) @IsIn(DOSE_OUTCOMES as unknown as string[]) outcome: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(200) reason?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string;
}

export class IoEntryDto {
  @ApiProperty() @Transform(trim) @Matches(UHID, { message: 'Choose a patient' }) uhid: string;
  @ApiProperty({ enum: ['intake', 'output'] }) @IsIn(['intake', 'output']) direction: 'intake' | 'output';
  @ApiProperty({ enum: [...INTAKE_KINDS, ...OUTPUT_KINDS] }) @IsIn([...new Set([...INTAKE_KINDS, ...OUTPUT_KINDS])]) kind: string;
  @ApiProperty() @Type(() => Number) @IsNumber({}, { message: 'Enter the volume in ml' }) @Min(1, { message: 'The volume must be at least 1 ml' }) @Max(5000, { message: 'One entry can be at most 5,000 ml' }) volumeMl: number;
  @ApiPropertyOptional({ description: 'ISO time; now when empty' }) @IsOptional() @IsDateString() at?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}

export class IoQueryDto extends WardQueryDto {
  @ApiPropertyOptional({ enum: ['today', '24h', '48h', '7d'] }) @IsOptional() @IsIn(['today', '24h', '48h', '7d']) range?: 'today' | '24h' | '48h' | '7d';
  @ApiPropertyOptional() @IsOptional() @Matches(UHID) uhid?: string;
}

export class NoteDto {
  @ApiProperty() @Transform(trim) @Matches(UHID, { message: 'Choose a patient' }) uhid: string;
  @ApiProperty({ enum: NOTE_TYPES }) @IsIn(NOTE_TYPES as unknown as string[]) type: string;
  @ApiProperty() @Transform(trim) @IsString() @MinLength(3, { message: 'Write the note' }) @MaxLength(1000, { message: 'A note can be at most 1,000 characters' }) text: string;
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(8) @IsString({ each: true }) @MaxLength(30, { each: true }) tags?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() important?: boolean;
}

export class NotesQueryDto extends WardQueryDto {
  @ApiPropertyOptional() @IsOptional() @Matches(UHID) uhid?: string;
  @ApiPropertyOptional({ enum: NOTE_TYPES }) @IsOptional() @IsIn(NOTE_TYPES as unknown as string[]) type?: string;
  @ApiPropertyOptional({ enum: ['today', '24h', '7d', 'all'] }) @IsOptional() @IsIn(['today', '24h', '7d', 'all']) range?: string;
}

export class PatientRequestDto {
  @ApiProperty() @Transform(trim) @Matches(UHID, { message: 'Choose a patient' }) uhid: string;
  @ApiProperty({ enum: REQUEST_TYPES }) @IsIn(REQUEST_TYPES as unknown as string[]) type: string;
  @ApiPropertyOptional({ enum: NURSING_PRIORITIES }) @IsOptional() @IsIn(NURSING_PRIORITIES as unknown as string[]) priority?: string;
  @ApiPropertyOptional({ enum: ['call-bell', 'staff', 'family'] }) @IsOptional() @IsIn(['call-bell', 'staff', 'family']) via?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}

export class RequestActionDto {
  @ApiProperty({ enum: ['respond', 'resolve', 'note', 'escalate'] }) @IsIn(['respond', 'resolve', 'note', 'escalate']) action: 'respond' | 'resolve' | 'note' | 'escalate';
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}

export class HandoverItemDto {
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(200) text: string;
  @IsBoolean() done: boolean;
}

export class HandoverSaveDto extends WardQueryDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) summary?: string;
  @ApiPropertyOptional({ type: [HandoverItemDto] }) @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => HandoverItemDto) actions?: HandoverItemDto[];
  @ApiPropertyOptional({ type: [HandoverItemDto] }) @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => HandoverItemDto) questions?: HandoverItemDto[];
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(200) @Matches(UHID, { each: true }) reviewed?: string[];
}

export class HandoverCompleteDto extends WardQueryDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(2, { message: 'Write who takes the handover' }) @MaxLength(80) receivedBy: string;
}

export class SupplyMoveDto {
  @ApiProperty({ enum: ['use', 'restock', 'count'] }) @IsIn(['use', 'restock', 'count']) kind: 'use' | 'restock' | 'count';
  @ApiProperty({ description: 'How many used or restocked; for a count, the number on the shelf' }) @Type(() => Number) @IsInt({ message: 'Enter a whole number' }) @Min(0) @Max(100000) qty: number;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(200) note?: string;
}

export class SupplyRequestLineDto {
  @IsMongoId() item: string;
  @Type(() => Number) @IsInt() @Min(1, { message: 'Ask for at least 1' }) @Max(10000) qty: number;
}

export class SupplyRequestDto {
  @ApiProperty({ type: [SupplyRequestLineDto] }) @IsArray() @ArrayMinSize(1, { message: 'Add at least one item' }) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => SupplyRequestLineDto) lines: SupplyRequestLineDto[];
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}

export class SupplyRequestActionDto {
  @ApiProperty({ enum: ['receive', 'cancel'] }) @IsIn(['receive', 'cancel']) action: 'receive' | 'cancel';
}

export class EquipmentStatusDto {
  @ApiProperty({ enum: EQUIPMENT_STATUSES }) @IsIn(EQUIPMENT_STATUSES as unknown as string[]) status: string;
  @ApiPropertyOptional({ description: 'The patient, when in use' }) @IsOptional() @Matches(UHID) uhid?: string;
  @ApiPropertyOptional({ description: 'What is wrong, for maintenance or out of service' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(300) issue?: string;
}

export class EquipmentServicedDto {
  @ApiPropertyOptional({ description: 'Days until the next service (default 90)' }) @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(730) nextInDays?: number;
}

export class CollectSampleDto {
  @ApiProperty() @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value)) @Matches(/^S-\d{6}-\d{4}$/, { message: 'Not a sample number' }) sampleNumber: string;
}

export class NotifyLabDto {
  @ApiProperty() @IsMongoId() lineId: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(200) note?: string;
}

export class VitalsEntryDto {
  @ApiProperty() @Transform(trim) @Matches(UHID, { message: 'Choose a patient' }) uhid: string;
  @ApiProperty() @Type(() => Number) @IsInt({ message: 'Enter the systolic BP' }) @Min(40) @Max(300) bpSystolic: number;
  @ApiProperty() @Type(() => Number) @IsInt({ message: 'Enter the diastolic BP' }) @Min(20) @Max(200) bpDiastolic: number;
  @ApiProperty() @Type(() => Number) @IsInt({ message: 'Enter the heart rate' }) @Min(20) @Max(250) heartRate: number;
  @ApiPropertyOptional({ description: '°F' }) @IsOptional() @Type(() => Number) @IsNumber() @Min(90) @Max(110) temperature?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(50) @Max(100) spo2?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(4) @Max(60) respiratoryRate?: number;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(300) notes?: string;
}
