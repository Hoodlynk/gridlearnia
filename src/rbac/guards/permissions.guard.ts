import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { AuthenticatedRequest } from '../../common/types';
import { ACCESS_KEY, AccessPolicy } from '../decorators/access.decorator';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { REQUIRE_SUPER_ADMIN_KEY } from '../decorators/require-super-admin.decorator';
import { RbacService } from '../rbac.service';

/**
 * Global guard, last in the chain: deny by default. A signed-in route passes
 * only when it declares who may call it:
 *  - @RequirePermissions(...)  checked here through RbacService.decide();
 *  - @RequireSuperAdmin()      checked by SuperAdminGuard before this one;
 *  - @SignedIn() / @AnyMember() / @ForPersona(...)  (decorators/access.decorator.ts).
 * A route with none of these is refused, and the route audit test
 * (route-audit.spec.ts) fails the build before it can ship.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly logger = new Logger(PermissionsGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly rbacService: RbacService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) {
      return true;
    }

    const { user, tenant } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!user) {
      throw new ForbiddenException({ code: 'SIGN_IN_REQUIRED', message: 'Sign in to continue' });
    }

    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets);
    if (required && required.length > 0) {
      // Permissions in the school this request acts in (plus platform grants).
      const access = await this.rbacService.getAccess(user.id, tenant?.id ?? null);
      const decision = this.rbacService.decide(access, required);
      if (!decision.allowed) throw this.rbacService.denial(decision);
      return true;
    }

    if (this.reflector.getAllAndOverride<boolean>(REQUIRE_SUPER_ADMIN_KEY, targets)) {
      return true; // SuperAdminGuard has already checked it
    }

    const policy = this.reflector.getAllAndOverride<AccessPolicy>(ACCESS_KEY, targets);
    switch (policy?.kind) {
      case 'signed-in':
        return true;
      case 'member':
        if (!tenant) {
          throw new ForbiddenException({
            code: 'SCHOOL_REQUIRED',
            message: 'You must belong to a school to do this',
          });
        }
        return true;
      case 'persona': {
        const info = await this.rbacService.getPersonas(user.id, tenant?.id ?? null);
        if (!policy.personas.some((p) => info.personas.includes(p))) {
          throw new ForbiddenException({
            code: 'PERSONA_REQUIRED',
            reason: 'persona',
            message: 'This page is not part of your account',
          });
        }
        return true;
      }
      default: {
        const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
        this.logger.error(
          `Undeclared route refused: ${request.method} ${request.routeOptions?.url ?? request.url}. Add @RequirePermissions, @SignedIn, @AnyMember or @ForPersona.`,
        );
        throw new ForbiddenException({
          code: 'ROUTE_UNDECLARED',
          reason: 'undeclared',
          message: 'This action is not available',
        });
      }
    }
  }
}
