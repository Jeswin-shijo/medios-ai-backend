import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserRole } from '../users/schemas/user.schema';
import { EyeService } from './eye.service';
import { EyeExtraService } from './eye-extra.service';
import { EyeOpsService } from './eye-ops.service';
import { EyeMoreService } from './eye-more.service';

/** The eye hospital's own workstation: eye accounts, and the main hospital's admin to look in. */
@ApiTags('Eye Hospital')
@ApiBearerAuth()
@Roles(UserRole.EYE, UserRole.ADMIN)
@Controller('eye')
export class EyeController {
  constructor(
    private readonly eye: EyeService,
    private readonly extra: EyeExtraService,
    private readonly ops: EyeOpsService,
    private readonly more: EyeMoreService,
  ) {}

  @Get('catalog')
  @ApiOperation({ summary: 'Price list, procedures, diagnoses, drops and lens options' })
  catalog() {
    return this.eye.catalog();
  }

  @Get('dashboard')
  dashboard(@Query('date') date?: string): Promise<Record<string, unknown>> {
    return this.eye.dashboard(date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined);
  }

  // patients
  @Get('patients')
  patients(@Query('q') q?: string) {
    return this.eye.listPatients(q);
  }

  @Post('patients')
  createPatient(@Body() body: any) {
    return this.eye.createPatient(body);
  }

  @Get('patients/duplicates')
  duplicates(@Query('phone') phone?: string, @Query('name') name?: string) {
    return this.eye.duplicates(phone, name);
  }

  @Patch('patients/:id')
  updatePatient(@Param('id') id: string, @Body() body: any) {
    return this.eye.updatePatient(id, body);
  }

  @Get('patients/:id')
  patient(@Param('id') id: string) {
    return this.eye.getPatient(id);
  }

  // OPD visits
  @Get('visits')
  visits(@Query('date') date?: string) {
    return this.eye.listVisits(date);
  }

  @Post('visits')
  @ApiOperation({ summary: 'Check a patient in: issues the day token and sends them to vision testing' })
  checkIn(@Body() body: any, @CurrentUser('name') by: string) {
    return this.eye.checkIn(body, by);
  }

  @Get('visits/:id')
  visit(@Param('id') id: string) {
    return this.eye.getVisit(id);
  }

  @Patch('visits/:id/stage')
  stage(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.eye.moveStage(id, String(body?.stage ?? ''), by);
  }

  @Patch('visits/:id/workup')
  workup(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.eye.saveWorkup(id, body, by);
  }

  @Patch('visits/:id/exam')
  exam(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.eye.saveExam(id, body, by);
  }

  // surgery
  @Get('surgeries')
  surgeries(@Query('status') status?: string, @Query('date') date?: string) {
    return this.eye.listSurgeries(status, date);
  }

  @Post('surgeries')
  createSurgery(@Body() body: any) {
    return this.eye.createSurgery(body);
  }

  @Patch('surgeries/:id')
  updateSurgery(@Param('id') id: string, @Body() body: any) {
    return this.eye.updateSurgery(id, body);
  }

  @Post('surgeries/:id/reviews')
  review(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.eye.addReview(id, body, by);
  }

  // optical shop
  @Get('optical')
  optical(@Query('status') status?: string) {
    return this.eye.listOptical(status);
  }

  @Post('optical')
  createOptical(@Body() body: any) {
    return this.eye.createOptical(body);
  }

  @Patch('optical/:id/status')
  opticalStatus(@Param('id') id: string, @Body() body: any) {
    return this.eye.setOpticalStatus(id, String(body?.status ?? ''), !!body?.balancePaid);
  }

  // billing
  @Get('bills')
  bills(@Query('date') date?: string) {
    return this.eye.listBills(date);
  }

  @Post('bills')
  createBill(@Body() body: any, @CurrentUser('name') by: string) {
    return this.eye.createBill(body, by);
  }

  @Patch('bills/:id/pay')
  pay(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.eye.payBill(id, body, by);
  }

  @Patch('bills/:id/refund')
  refund(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.eye.refundBill(id, body, by);
  }

  // recalls
  @Get('recalls')
  recalls() {
    return this.eye.recalls();
  }

  // AI
  @Get('ai/status')
  aiStatus() {
    return this.extra.aiStatus();
  }

  @Post('visits/:id/ai-assist')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'AI second opinion on a visit (findings only, no identifiers)' })
  assist(@Param('id') id: string) {
    return this.extra.assist(id);
  }

  @Post('ai/counsel')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Patient leaflet in Tamil and English' })
  counsel(@Body() body: any) {
    return this.extra.counsel(body);
  }

  // investigations
  @Get('investigations')
  investigations(@Query('patientId') patientId?: string, @Query('status') status?: string, @Query('date') date?: string) {
    return this.extra.listInvestigations({ patientId, status, date });
  }

  @Post('investigations')
  createInvestigation(@Body() body: any, @CurrentUser('name') by: string) {
    return this.extra.createInvestigation(body, by);
  }

  @Patch('investigations/:id')
  updateInvestigation(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.extra.updateInvestigation(id, body, by);
  }

  @Post('investigations/:id/ai-read')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  readInvestigation(@Param('id') id: string) {
    return this.extra.readInvestigation(id);
  }

  // stock
  @Get('stock')
  stock(@Query('kind') kind?: string) {
    return this.extra.listStock(kind);
  }

  @Get('stock/iol')
  iol(@Query('power') power?: string) {
    return this.eye.iolAvailability(Number(power));
  }

  @Post('stock')
  createStock(@Body() body: any) {
    return this.extra.createStock(body);
  }

  @Patch('stock/:id/adjust')
  adjustStock(@Param('id') id: string, @Body() body: any) {
    return this.extra.adjustStock(id, body?.delta);
  }

  // camps
  @Get('camps')
  camps() {
    return this.extra.listCamps();
  }

  @Post('camps')
  createCamp(@Body() body: any) {
    return this.extra.createCamp(body);
  }

  @Patch('camps/:id')
  updateCamp(@Param('id') id: string, @Body() body: any) {
    return this.extra.updateCamp(id, body);
  }

  // operations: settings, staff, queue, command center, appointments, pharmacy, optical, billing, reports
  @Get('settings')
  settings() {
    return this.ops.settings();
  }

  @Patch('settings')
  updateSettings(@Body() body: any) {
    return this.ops.updateSettings(body);
  }

  @Patch('equipment/:id')
  equipment(@Param('id') id: string, @Body() body: any) {
    return this.ops.setEquipmentStatus(id, String(body?.status ?? ''));
  }

  @Get('staff')
  staff(@Query('role') role?: string) {
    return this.ops.listStaff(role);
  }

  @Post('staff')
  createStaff(@Body() body: any) {
    return this.ops.createStaff(body);
  }

  @Patch('staff/:id')
  updateStaff(@Param('id') id: string, @Body() body: any) {
    return this.ops.updateStaff(id, body);
  }

  @Get('queue')
  queue() {
    return this.ops.queue();
  }

  @Post('queue/next')
  callNext(@Body() body: any) {
    return this.ops.callNext(body);
  }

  @Patch('visits/:id/queue')
  queueAction(@Param('id') id: string, @Body() body: any) {
    return this.ops.queueAction(id, body);
  }

  @Get('command')
  command(): Promise<Record<string, unknown>> {
    return this.ops.command();
  }

  @Post('ai/brief')
  @Throttle({ default: { limit: 6, ttl: 60000 } })
  brief() {
    return this.ops.brief();
  }

  @Get('appointments/stats')
  appointmentStats(@Query('month') month?: string) {
    return this.ops.appointmentStats(month);
  }

  @Get('appointments')
  appointments(@Query('from') from?: string, @Query('to') to?: string, @Query('status') status?: string, @Query('q') q?: string, @Query('department') department?: string) {
    return this.ops.listAppointments({ from, to, status, q, department });
  }

  @Post('appointments')
  createAppointment(@Body() body: any) {
    return this.ops.createAppointment(body);
  }

  @Patch('appointments/:id')
  updateAppointment(@Param('id') id: string, @Body() body: any) {
    return this.ops.updateAppointment(id, body);
  }

  @Post('appointments/:id/check-in')
  checkInAppointment(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.ops.checkInAppointment(id, body, by);
  }

  @Get('pharmacy/queue')
  pharmacyQueue(): Promise<Record<string, unknown>[]> {
    return this.ops.pharmacyQueue();
  }

  @Get('pharmacy/stats')
  pharmacyStats() {
    return this.ops.pharmacyStats();
  }

  @Patch('stock/:id/receive')
  receive(@Param('id') id: string, @Body() body: any) {
    return this.ops.receiveStock(id, body);
  }

  @Get('optical/dashboard')
  opticalDashboard() {
    return this.ops.opticalDashboard();
  }

  @Get('billing/summary')
  billingSummary(@Query('date') date?: string) {
    return this.ops.billingSummary(date);
  }

  @Get('visits/:id/bill-suggest')
  billSuggest(@Param('id') id: string) {
    return this.ops.billSuggest(id);
  }

  @Get('reports')
  reports(@Query('days') days?: string) {
    return this.ops.reports(days);
  }

  // notes, feedback, offers, nursing, optical customers, screening numbers
  @Post('visits/:id/notes')
  note(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.more.addNote(id, body?.text, by);
  }

  @Post('feedback')
  addFeedback(@Body() body: any) {
    return this.more.addFeedback(body);
  }

  @Get('feedback/summary')
  feedbackSummary() {
    return this.more.feedbackSummary(30);
  }

  @Get('offers')
  offers() {
    return this.more.listOffers();
  }

  @Post('offers')
  createOffer(@Body() body: any) {
    return this.more.createOffer(body);
  }

  @Patch('offers/:id')
  updateOffer(@Param('id') id: string, @Body() body: any) {
    return this.more.updateOffer(id, body);
  }

  @Get('optical/customers')
  opticalCustomers(@Query('q') q?: string) {
    return this.more.opticalCustomers(q);
  }

  @Get('nursing')
  nursing(): Promise<Record<string, unknown>> {
    return this.more.nursingBoard();
  }

  @Patch('surgeries/:id/nursing')
  nursingUpdate(@Param('id') id: string, @Body() body: any, @CurrentUser('name') by: string) {
    return this.more.nursingUpdate(id, body, by);
  }

  @Get('screening/stats')
  screeningStats() {
    return this.more.screeningStats();
  }
}
