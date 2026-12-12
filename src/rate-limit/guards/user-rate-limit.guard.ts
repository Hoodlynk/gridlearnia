import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FastifyReply } from 'fastify';
import { AuthenticatedRequest } from '../../common/types';
import { RateLimitPolicy } from '../decorators/rate-limit.decorator';
import { TokenBucketStore } from '../token-bucket.store';

/**
 * Global guard, right after authentication: rate limits by identity rather
 * than by IP. One bucket per signed-in user and one per school, so a school
 * behind a single NAT address isn't throttled as one client, and a user
 * can't escape their limit by changing networks.
 */
@Injectable()
export class UserRateLimitGuard implements CanActivate {
  private readonly perUser: RateLimitPolicy;
  private readonly perSchool: RateLimitPolicy;

  constructor(
    private readonly store: TokenBucketStore,
    config: ConfigService,
  ) {
    const windowSeconds = config.getOrThrow<number>('throttle.ttlMs') / 1000;
    const user = config.getOrThrow<number>('throttle.userLimit');
    const school = config.getOrThrow<number>('throttle.schoolLimit');
    this.perUser = { capacity: user, refillPerSecond: user / windowSeconds };
    this.perSchool = { capacity: school, refillPerSecond: school / windowSeconds };
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const reply = context.switchToHttp().getResponse<FastifyReply>();
    if (!request.user) return true; // public route: the per-IP limit applies

    const checks: [string, RateLimitPolicy][] = [[`user:${request.user.id}`, this.perUser]];
    if (request.tenant) checks.push([`school:${request.tenant.id}`, this.perSchool]);

    for (const [key, policy] of checks) {
      const decision = await this.store.consume(key, policy.capacity, policy.refillPerSecond);
      if (!decision.allowed) {
        reply.header('retry-after', String(decision.retryAfterSeconds));
        throw new HttpException(
          'Too many requests. Please slow down and try again.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    return true;
  }
}
