import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AuthenticatedRequest } from '../common/types';
import { QuotaService } from './quota.service';

/**
 * Global guard, after authentication: counts every request a school makes
 * against Tenant.maxApiCallsPerDay (429 over the limit in enforce mode).
 * Requests with no school (sign-in, public pages, platform admins) are not
 * counted here; the per-IP and per-user rate limits cover those.
 */
@Injectable()
export class TenantQuotaGuard implements CanActivate {
  constructor(private readonly quotas: QuotaService) {}

  canActivate(context: ExecutionContext): boolean {
    const { tenant } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (tenant) {
      this.quotas.recordApiCall(tenant);
    }
    return true;
  }
}
