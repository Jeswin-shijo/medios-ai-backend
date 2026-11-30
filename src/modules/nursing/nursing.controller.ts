import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserRole } from '../users/schemas/user.schema';
import { NursingContextService } from './nursing-context.service';
import { NursingRecordsService } from './nursing-records.service';
import { NursingBoardService } from './nursing-board.service';
import { NursingSuppliesService } from './nursing-supplies.service';
import {
  AdministerDto,
  CreateTaskDto,
  EquipmentServicedDto,
  EquipmentStatusDto,
  HandoverCompleteDto,
  HandoverSaveDto,
  IdParam,
  IoEntryDto,
  IoQueryDto,
  NoteDto,
  NotesQueryDto,
  NotifyLabDto,
  PatientRequestDto,
  RequestActionDto,
  SupplyMoveDto,
  SupplyRequestActionDto,
  SupplyRequestDto,
  TaskActionDto,
  UhidParam,
  VitalsEntryDto,
  WardQueryDto,
} from './dto/nursing.dto';

/** Who reads the nurse workstation: nurses, doctors and admins. */
const READ = [UserRole.ADMIN, UserRole.NURSE, UserRole.DOCTOR];
/** Who does the ward's nursing work: give doses, chart fluids, run tasks, hand over. */
const WARD = [UserRole.ADMIN, UserRole.NURSE];
/** Notes and patient requests: anyone on the ward team. */
const TEAM = [UserRole.ADMIN, UserRole.NURSE, UserRole.DOCTOR];
const REQUESTS = [UserRole.ADMIN, UserRole.NURSE, UserRole.DOCTOR, UserRole.STAFF];
/** The ward store and equipment. */
const STORE = [UserRole.ADMIN, UserRole.NURSE, UserRole.STAFF];

@ApiTags('Nursing')
@ApiBearerAuth()
@Controller('nursing')
export class NursingController {
  constructor(
    private readonly ctx: NursingContextService,
    private readonly records: NursingRecordsService,
    private readonly board: NursingBoardService,
    private readonly supplies: NursingSuppliesService,
  ) {}

  // ---------- reads ----------

  @Get('wards')
  @Roles(...READ)
  @ApiOperation({ summary: 'The wards and how many patients are in each' })
  wards() {
    return this.ctx.wardList();
  }

  @Get('dashboard')
  @Roles(...READ)
  @ApiOperation({ summary: 'The nurse dashboard: counts, the top of the queue, open requests and supply alerts' })
  dashboard(@Query() q: WardQueryDto) {
    return this.board.dashboard(q.ward);
  }

  @Get('patients')
  @Roles(...READ)
  @ApiOperation({ summary: 'My patients: everyone in a bed (in one ward), with status and the next task' })
  patients(@Query() q: WardQueryDto) {
    return this.board.patients(q.ward);
  }

  @Get('patients/:uhid')
  @Roles(...READ)
  @ApiOperation({ summary: 'One inpatient: vitals trend, the day’s doses, open tasks, fluids and notes' })
  patient(@Param() p: UhidParam) {
    return this.board.patientDetail(p.uhid);
  }

  @Get('priority')
  @Roles(...READ)
  @ApiOperation({ summary: 'The priority queue: immediate, overdue, due soon and upcoming work' })
  priority(@Query() q: WardQueryDto) {
    return this.board.priority(q.ward);
  }

  @Get('tasks')
  @Roles(...READ)
  @ApiOperation({ summary: 'Nursing tasks with the vitals, doses and samples the ward owes' })
  tasks(@Query() q: WardQueryDto) {
    return this.board.tasks(q.ward);
  }

  @Get('mar')
  @Roles(...READ)
  @ApiOperation({ summary: 'The medication administration record for today' })
  mar(@Query() q: WardQueryDto) {
    return this.board.mar(q.ward);
  }

  @Get('vitals')
  @Roles(...READ)
  @ApiOperation({ summary: 'Vitals monitoring: latest readings, early-warning status, trend and alerts' })
  vitals(@Query() q: WardQueryDto, @Query('hours') hours?: string) {
    const h = [1, 6, 12, 24].includes(Number(hours)) ? Number(hours) : 24;
    return this.board.vitalsBoard(q.ward, h);
  }

  @Get('io')
  @Roles(...READ)
  @ApiOperation({ summary: 'The intake and output chart' })
  io(@Query() q: IoQueryDto) {
    return this.records.ioBoard(q.ward, q.range ?? 'today', q.uhid);
  }

  @Get('notes')
  @Roles(...READ)
  @ApiOperation({ summary: 'Nursing notes' })
  notes(@Query() q: NotesQueryDto) {
    return this.records.notesList(q.ward, { uhid: q.uhid, type: q.type, range: q.range });
  }

  @Get('requests')
  @Roles(...READ)
  @ApiOperation({ summary: 'Patient requests: open ones, and those resolved today' })
  requests(@Query() q: WardQueryDto) {
    return this.records.requestList(q.ward);
  }

  @Get('lab')
  @Roles(...READ)
  @ApiOperation({ summary: 'The lab tracker: every test of the ward’s patients and where it is' })
  lab(@Query() q: WardQueryDto) {
    return this.board.lab(q.ward);
  }

  @Get('handover')
  @Roles(...READ)
  @ApiOperation({ summary: 'This shift’s handover: patients, pending work, alerts and the draft' })
  handover(@Query() q: WardQueryDto) {
    return this.board.handover(q.ward);
  }

  @Get('handover/history')
  @Roles(...READ)
  @ApiOperation({ summary: 'Completed handovers, newest first' })
  handoverHistory(@Query() q: WardQueryDto) {
    return this.board.handoverHistory(q.ward);
  }

  @Get('supplies')
  @Roles(...READ, UserRole.STAFF)
  @ApiOperation({ summary: 'The ward store, equipment, alerts, stock trend and reorder suggestions' })
  suppliesPage() {
    return this.supplies.page();
  }

  @Get('supplies/items/:id')
  @Roles(...READ, UserRole.STAFF)
  @ApiOperation({ summary: 'One store item and its last 30 movements' })
  supplyItem(@Param() p: IdParam) {
    return this.supplies.itemHistory(p.id);
  }

  // ---------- ward work ----------

  @Post('vitals')
  @Roles(...WARD)
  @ApiOperation({ summary: 'Record a set of vitals for an inpatient' })
  recordVitals(@CurrentUser() user: any, @Body() dto: VitalsEntryDto) {
    return this.records.recordVitals(user, dto);
  }

  @Post('mar/administer')
  @Roles(...WARD)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Give, skip or hold a dose (an allergy blocks Given)' })
  administer(@CurrentUser() user: any, @Body() dto: AdministerDto) {
    return this.records.administer(user, dto);
  }

  @Post('tasks')
  @Roles(...WARD)
  @ApiOperation({ summary: 'Add a nursing task' })
  createTask(@CurrentUser() user: any, @Body() dto: CreateTaskDto) {
    return this.records.createTask(user, dto);
  }

  @Patch('tasks/:id')
  @Roles(...WARD)
  @ApiOperation({ summary: 'Start, complete, snooze, cancel or reopen a task' })
  taskAction(@CurrentUser() user: any, @Param() p: IdParam, @Body() dto: TaskActionDto) {
    return this.records.taskAction(user, p.id, dto);
  }

  @Post('io')
  @Roles(...WARD)
  @ApiOperation({ summary: 'Chart an intake or output' })
  addIo(@CurrentUser() user: any, @Body() dto: IoEntryDto) {
    return this.records.addIo(user, dto);
  }

  @Delete('io/:id')
  @Roles(...WARD)
  @ApiOperation({ summary: 'Remove your own entry (within 2 hours)' })
  removeIo(@CurrentUser() user: any, @Param() p: IdParam) {
    return this.records.removeIo(user, p.id);
  }

  @Post('notes')
  @Roles(...TEAM)
  @ApiOperation({ summary: 'Write a nursing note' })
  addNote(@CurrentUser() user: any, @Body() dto: NoteDto) {
    return this.records.addNote(user, dto);
  }

  @Post('notes/:id/review')
  @Roles(...TEAM)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark an important note read (not by its writer)' })
  reviewNote(@CurrentUser() user: any, @Param() p: IdParam) {
    return this.records.reviewNote(user, p.id);
  }

  @Post('requests')
  @Roles(...REQUESTS)
  @ApiOperation({ summary: 'Log a patient request (call bell, staff or family)' })
  raiseRequest(@CurrentUser() user: any, @Body() dto: PatientRequestDto) {
    return this.records.raiseRequest(user, dto);
  }

  @Patch('requests/:id')
  @Roles(...REQUESTS)
  @ApiOperation({ summary: 'Respond to, resolve, note or escalate a request' })
  requestAction(@CurrentUser() user: any, @Param() p: IdParam, @Body() dto: RequestActionDto) {
    return this.records.requestAction(user, p.id, dto);
  }

  @Post('lab/notify')
  @Roles(...WARD)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ask the lab about a test (a Lab alert)' })
  notifyLab(@CurrentUser() user: any, @Body() dto: NotifyLabDto) {
    return this.board.notifyLab(user, dto.lineId, dto.note);
  }

  @Patch('handover')
  @Roles(...WARD)
  @ApiOperation({ summary: 'Save the handover draft' })
  saveHandover(@CurrentUser() user: any, @Body() dto: HandoverSaveDto) {
    return this.board.saveHandover(user, dto);
  }

  @Post('handover/complete')
  @Roles(...WARD)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete the handover to the next shift' })
  completeHandover(@CurrentUser() user: any, @Body() dto: HandoverCompleteDto) {
    return this.board.completeHandover(user, dto);
  }

  // ---------- the ward store ----------

  @Post('supplies/items/:id/move')
  @Roles(...STORE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Use, restock or count an item' })
  moveStock(@CurrentUser() user: any, @Param() p: IdParam, @Body() dto: SupplyMoveDto) {
    return this.supplies.move(user, p.id, dto);
  }

  @Post('supplies/requests')
  @Roles(...STORE)
  @ApiOperation({ summary: 'Request supplies from the main store' })
  requestSupplies(@CurrentUser() user: any, @Body() dto: SupplyRequestDto) {
    return this.supplies.requestSupplies(user, dto);
  }

  @Patch('supplies/requests/:id')
  @Roles(...STORE)
  @ApiOperation({ summary: 'Receive (restocks the ward) or cancel a supply request' })
  supplyRequestAction(@CurrentUser() user: any, @Param() p: IdParam, @Body() dto: SupplyRequestActionDto) {
    return this.supplies.requestAction(user, p.id, dto.action);
  }

  @Patch('equipment/:id/status')
  @Roles(...STORE)
  @ApiOperation({ summary: 'Set equipment available, in use, under maintenance or out of service' })
  equipmentStatus(@CurrentUser() user: any, @Param() p: IdParam, @Body() dto: EquipmentStatusDto) {
    return this.supplies.setEquipmentStatus(user, p.id, dto);
  }

  @Post('equipment/:id/serviced')
  @Roles(...STORE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record a service and set the next one' })
  equipmentServiced(@CurrentUser() user: any, @Param() p: IdParam, @Body() dto: EquipmentServicedDto) {
    return this.supplies.serviced(user, p.id, dto);
  }
}
