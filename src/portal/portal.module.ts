import { Module } from '@nestjs/common';
import { DashboardsModule } from '../dashboards/dashboards.module';
import { ExamsModule } from '../exams/exams.module';
import { PortalController } from './portal.controller';
import { PortalService } from './portal.service';

@Module({
  imports: [DashboardsModule, ExamsModule],
  controllers: [PortalController],
  providers: [PortalService],
})
export class PortalModule {}
