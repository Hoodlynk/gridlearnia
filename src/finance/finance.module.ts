import { Module } from '@nestjs/common';
import {
  FeeStructuresController,
  InvoicesController,
  PaymentsController,
  StudentAccountsController,
} from './finance.controller';
import { FeeStructuresService } from './fee-structures.service';
import { InvoicesService } from './invoices.service';
import { PaymentsService } from './payments.service';
import { StudentAccountsService } from './student-accounts.service';

/**
 * Finance (Phase 6): fee structures, invoicing, receipting, and the per-student
 * balance those two maintain. Exported because the bulk-import engine (Phase 7)
 * writes migrated invoices and payments through the same services, so a
 * migrated ledger goes through exactly the validation a keyed-in one does.
 */
@Module({
  controllers: [
    FeeStructuresController,
    InvoicesController,
    PaymentsController,
    StudentAccountsController,
  ],
  providers: [
    FeeStructuresService,
    InvoicesService,
    PaymentsService,
    StudentAccountsService,
  ],
  exports: [
    FeeStructuresService,
    InvoicesService,
    PaymentsService,
    StudentAccountsService,
  ],
})
export class FinanceModule {}
