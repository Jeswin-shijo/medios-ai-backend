import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { UserRole } from '../../modules/users/schemas/user.schema';

const ctx = (role: string | undefined, url: string) =>
  ({
    getHandler: () => null,
    getClass: () => null,
    switchToHttp: () => ({ getRequest: () => ({ user: role ? { role } : undefined, originalUrl: url }) }),
  }) as never;
const guard = (roles: UserRole[] | undefined) => new RolesGuard({ getAllAndOverride: () => roles } as unknown as Reflector);

describe('RolesGuard and ambulance drivers', () => {
  test('a driver cannot open routes without @Roles (e.g. the patient list)', () => {
    assert.throws(() => guard(undefined).canActivate(ctx('driver', '/api/patients')), ForbiddenException);
  });
  test("a driver cannot open other roles' routes", () => {
    assert.throws(() => guard([UserRole.ADMIN, UserRole.DOCTOR]).canActivate(ctx('driver', '/api/ambulance/trips')), ForbiddenException);
  });
  test('a driver can use routes for drivers and their own sign-in routes', () => {
    assert.equal(guard([UserRole.DRIVER]).canActivate(ctx('driver', '/api/ambulance/driver-app/start')), true);
    assert.equal(guard(undefined).canActivate(ctx('driver', '/api/auth/me')), true);
    assert.throws(() => guard(undefined).canActivate(ctx('driver', '/api/authority')), ForbiddenException);
  });
  test('other roles keep the old rule: no @Roles means any signed-in user', () => {
    assert.equal(guard(undefined).canActivate(ctx('doctor', '/api/patients')), true);
    assert.throws(() => guard([UserRole.ADMIN]).canActivate(ctx('nurse', '/api/x')), ForbiddenException);
  });
});
