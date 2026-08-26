import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module';
import { ImportJobsController } from './import-jobs.controller';
import { ImportJobsService } from './import-jobs.service';

/**
 * Bulk data migration (Phase 7): moving a school off its previous system.
 *
 * Every import runs upload → validate → commit, so nothing reaches a live
 * table until the school has seen a per-row dry run.
 */
@Module({
  imports: [FinanceModule],
  controllers: [ImportJobsController],
  providers: [ImportJobsService],
})
export class MigrationModule {}
