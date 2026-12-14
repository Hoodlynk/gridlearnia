import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { PlatformRolesController } from './platform-roles.controller';
import { RbacService } from './rbac.service';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';
import { RouteAuditOnBoot } from './route-audit.boot';
import { StepUpService } from './step-up.service';
import { TeachingScopeService } from './teaching-scope.service';

@Global()
@Module({
  imports: [DiscoveryModule],
  controllers: [RolesController, PlatformRolesController],
  providers: [RbacService, RolesService, StepUpService, TeachingScopeService, RouteAuditOnBoot],
  exports: [RbacService, StepUpService, TeachingScopeService],
})
export class RbacModule {}
