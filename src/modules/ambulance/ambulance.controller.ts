import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { actorOf } from '../beds/actor';
import { UserRole } from '../users/schemas/user.schema';
import { AmbulanceService, type DispatchInput, type DriverStartInput, type LocationInput } from './ambulance.service';

/** Who sees and runs ambulance dispatch (as the ER board). */
const FRONT = [UserRole.ADMIN, UserRole.DOCTOR, UserRole.NURSE, UserRole.STAFF];

@ApiTags('Ambulance')
@Controller('ambulance')
export class AmbulanceController {
  constructor(private readonly ambulance: AmbulanceService) {}

  // ---------- staff (signed in) ----------

  @Get('base')
  @ApiBearerAuth()
  @Roles(...FRONT)
  @ApiOperation({ summary: "The hospital's location (the ambulances' destination)" })
  base() {
    return this.ambulance.base();
  }

  @Put('base')
  @ApiBearerAuth()
  @Roles(UserRole.ADMIN, UserRole.STAFF)
  @ApiOperation({ summary: "Set the hospital's location" })
  setBase(@Body() body: { lat?: unknown; lng?: unknown; label?: unknown }) {
    return this.ambulance.setBase(body);
  }

  @Put('alert-numbers')
  @ApiBearerAuth()
  @Roles(UserRole.ADMIN, UserRole.STAFF)
  @ApiOperation({ summary: 'Mobiles that get a WhatsApp alert for urgent and critical runs' })
  setAlertNumbers(@Body('numbers') numbers: unknown) {
    return this.ambulance.setAlertNumbers(numbers);
  }

  @Post('alert-numbers/test')
  @ApiBearerAuth()
  @Roles(UserRole.ADMIN, UserRole.STAFF)
  @ApiOperation({ summary: 'Send a test WhatsApp alert to every alert number' })
  testAlert(@CurrentUser() user: unknown) {
    return this.ambulance.testAlert(actorOf(user));
  }

  @Get('alerts')
  @ApiBearerAuth()
  @Roles(UserRole.DOCTOR)
  @ApiOperation({ summary: 'Runs the emergency alerts look at: active ones and arrivals of the last 15 minutes' })
  alerts() {
    return this.ambulance.alerts();
  }

  @Post('driver-app/start')
  @ApiBearerAuth()
  @Roles(UserRole.DRIVER)
  @ApiOperation({ summary: 'Driver app: start an emergency from where the ambulance is (patient on board, or going to a scene)' })
  driverStart(@CurrentUser() user: unknown, @Body() body: DriverStartInput) {
    return this.ambulance.driverStart(actorOf(user), body);
  }

  @Post('driver-app/resume')
  @ApiBearerAuth()
  @Roles(UserRole.DRIVER)
  @ApiOperation({ summary: "Driver app: the driver's open run (with a fresh link token), or null" })
  driverResume(@CurrentUser() user: unknown) {
    return this.ambulance.driverResume(actorOf(user));
  }

  @Get('trips')
  @ApiBearerAuth()
  @Roles(...FRONT)
  @ApiOperation({ summary: 'Ambulance runs, latest first; active=true for the ones still on the road' })
  list(@Query('active') active?: string) {
    return this.ambulance.list(active === 'true');
  }

  @Get('trips/:id')
  @ApiBearerAuth()
  @Roles(...FRONT)
  @ApiOperation({ summary: 'One run with its route' })
  get(@Param('id') id: string) {
    return this.ambulance.get(id);
  }

  @Post('trips')
  @ApiBearerAuth()
  @Roles(...FRONT)
  @ApiOperation({ summary: "Dispatch an ambulance; returns the driver's link token once" })
  dispatch(@CurrentUser() user: unknown, @Body() body: DispatchInput) {
    return this.ambulance.dispatch(actorOf(user), body);
  }

  @Post('trips/:id/link')
  @ApiBearerAuth()
  @Roles(...FRONT)
  @ApiOperation({ summary: 'A new driver link (the old one stops working)' })
  newLink(@Param('id') id: string) {
    return this.ambulance.newLink(id);
  }

  @Post('trips/:id/status')
  @ApiBearerAuth()
  @Roles(...FRONT)
  @ApiOperation({ summary: 'Move a run on (or cancel it) from the hospital side' })
  status(@CurrentUser() user: unknown, @Param('id') id: string, @Body('status') status: unknown) {
    return this.ambulance.staffStatus(actorOf(user), id, status);
  }

  @Post('trips/:id/ack')
  @ApiBearerAuth()
  // Only a doctor takes an emergency case (the first one becomes its doctor).
  @Roles(UserRole.DOCTOR)
  @ApiOperation({ summary: "Doctor's 'I'll take this case' / OK for the emergency alert of this run" })
  ack(@CurrentUser() user: unknown, @Param('id') id: string) {
    return this.ambulance.acknowledge(actorOf(user), id);
  }

  // ---------- driver (link token, no sign-in) ----------

  @Public()
  @Get('driver/:id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: "The driver's view of the run (token from the link)" })
  driverView(@Param('id') id: string, @Query('token') token: string) {
    return this.ambulance.driverView(id, token);
  }

  @Public()
  @Post('driver/:id/location')
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  @ApiOperation({ summary: "The driver's phone reports where the ambulance is" })
  driverLocation(@Param('id') id: string, @Body() body: LocationInput & { token?: unknown }) {
    return this.ambulance.driverLocation(id, body.token, body);
  }

  @Public()
  @Post('driver/:id/status')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'The driver marks reached patient / heading to hospital / arrived' })
  driverStatus(@Param('id') id: string, @Body() body: { token?: unknown; status?: unknown }) {
    return this.ambulance.driverStatus(id, body.token, body.status);
  }
}
