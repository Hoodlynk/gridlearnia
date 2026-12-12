import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthenticatedRequest } from '../../common/types';
import { REQUIRE_SUPER_ADMIN_KEY } from '../decorators/require-super-admin.decorator';
import { ROLE_KEYS } from '../rbac.constants';
import { RbacService } from '../rbac.service';
import { DbScopes } from '../../prisma/db-scope';

/** Global guard: enforces @RequireSuperAdmin() metadata. Runs after JwtAuthGuard. */
@Injectable()
export class SuperAdminGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly rbacService: RbacService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<boolean>(
      REQUIRE_SUPER_ADMIN_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!required) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!user) {
      throw new ForbiddenException('Platform administrator access required');
    }

    // Platform grants only: being an admin of some school is not enough.
    const access = await this.rbacService.getAccess(user.id, null);
    if (!access.roles.includes(ROLE_KEYS.SUPER_ADMIN)) {
      throw new ForbiddenException('Platform administrator access required');
    }

    // Platform routes work across schools by design: widen the database
    // scope only now, after the super-admin check has passed.
    DbScopes.replace({ kind: 'platform', reason: 'super-admin' });

    return true;
  }
}
