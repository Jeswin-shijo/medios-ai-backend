import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { UserRole } from '../../modules/users/schemas/user.schema';

/**
 * Runs after JwtAuthGuard; routes without @Roles are open to any signed-in user, except ambulance drivers: a driver
 * reaches only routes that name the driver role, and their own sign-in routes (/auth/*). Nothing else, so a driver
 * account can never read patients, bills or notes.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [context.getHandler(), context.getClass()]);
    const request = context.switchToHttp().getRequest();
    const user = request.user;
    if (user?.role === UserRole.DRIVER) {
      if (roles?.includes(UserRole.DRIVER)) return true;
      const path = String(request.originalUrl ?? request.url ?? '').split('?')[0];
      if (/^\/api\/auth(\/|$)/.test(path)) return true;
      throw new ForbiddenException('Drivers can only use the ambulance driver app');
    }
    // The eye hospital is a separate workstation with its own patients: an eye account reaches only routes that name
    // the eye role (the /api/eye module) and its own sign-in routes, never the main hospital's records.
    if (user?.role === UserRole.EYE) {
      if (roles?.includes(UserRole.EYE)) return true;
      const path = String(request.originalUrl ?? request.url ?? '').split('?')[0];
      if (/^\/api\/auth(\/|$)/.test(path)) return true;
      throw new ForbiddenException('Eye hospital accounts can only use the Eye Care workstation');
    }
    if (!roles?.length) return true;

    if (!user || !roles.includes(user.role)) {
      throw new ForbiddenException(`This action requires the ${roles.join(' or ')} role`);
    }
    return true;
  }
}
