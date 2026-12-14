import { Injectable, Logger, OnApplicationBootstrap, Type } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { routesOf } from './route-access';

/**
 * Start-up check: every route declares who may call it. The guard already
 * refuses an undeclared route and the route audit test blocks one in CI; this
 * names any that slipped through, loudly, in the server log.
 */
@Injectable()
export class RouteAuditOnBoot implements OnApplicationBootstrap {
  private readonly logger = new Logger('RouteAudit');

  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap(): void {
    const rows = this.discovery
      .getControllers()
      .map((wrapper) => wrapper.metatype as Type | null)
      .filter((metatype): metatype is Type => typeof metatype === 'function')
      .flatMap((controller) => routesOf(controller));
    const bad = rows.filter((row) => row.problems.length > 0);
    if (bad.length === 0) {
      this.logger.log(`${rows.length} routes, each declares its access`);
      return;
    }
    for (const row of bad) {
      this.logger.error(`${row.method} ${row.path} (${row.handler}): ${row.problems.join('; ')}`);
    }
  }
}
