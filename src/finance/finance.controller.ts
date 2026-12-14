import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { InvoiceStatus, PaymentStatus, Tenant } from '@prisma/client';
import { FastifyReply } from 'fastify';
import { ExportService } from '../export/export.service';
import { BALANCE_COLUMNS, INVOICE_COLUMNS } from '../export/reports';
import { parseFormat, sendExport } from '../export/send-export';
import { money, sum, ZERO } from './money';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import {
  CreateFeeStructureDto,
  UpdateFeeStructureDto,
} from './dto/fee-structure.dto';
import {
  CreateInvoiceDto,
  GenerateInvoicesDto,
  InvoiceStatusDto,
  UpdateInvoiceDto,
} from './dto/invoice.dto';
import {
  AllocatePaymentDto,
  CreatePaymentDto,
  UpdatePaymentDto,
} from './dto/payment.dto';
import { FeeStructuresService } from './fee-structures.service';
import { InvoicesService } from './invoices.service';
import { PaymentsService } from './payments.service';
import { StudentAccountsService } from './student-accounts.service';
import { formatAmount } from '../common/locale';

@ApiTags('finance')
@ApiBearerAuth()
@RequireTenant()
@Controller('finance/fee-structures')
export class FeeStructuresController {
  constructor(private readonly service: FeeStructuresService) {}

  @Get()
  @RequirePermissions('finance:view')
  @ApiQuery({ name: 'academicYearId', required: false })
  @ApiQuery({ name: 'campusId', required: false })
  @ApiQuery({ name: 'gradeId', required: false })
  @ApiOperation({ summary: 'List fee structures' })
  list(
    @CurrentTenant() tenant: Tenant,
    @Query('academicYearId') academicYearId?: string,
    @Query('campusId') campusId?: string,
    @Query('gradeId') gradeId?: string,
  ) {
    return this.service.list(tenant.id, { academicYearId, campusId, gradeId });
  }

  @Get(':id')
  @RequirePermissions('finance:view')
  @ApiOperation({ summary: 'Get a fee structure with its items' })
  get(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(tenant.id, id);
  }

  @Post()
  @RequirePermissions('finance:create')
  @ApiOperation({ summary: 'Create a fee structure' })
  create(@CurrentTenant() tenant: Tenant, @Body() dto: CreateFeeStructureDto) {
    return this.service.create(tenant.id, dto);
  }

  @Patch(':id')
  @RequirePermissions('finance:update')
  @ApiOperation({ summary: 'Update a fee structure (items are replaced wholesale)' })
  update(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFeeStructureDto,
  ) {
    return this.service.update(tenant.id, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('finance:delete')
  @ApiOperation({ summary: 'Archive a fee structure' })
  remove(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(tenant.id, id);
  }
}

@ApiTags('finance')
@ApiBearerAuth()
@RequireTenant()
@Controller('finance/invoices')
export class InvoicesController {
  constructor(
    private readonly service: InvoicesService,
    private readonly exportService: ExportService,
  ) {}

  @Get()
  @RequirePermissions('finance:view')
  @ApiQuery({ name: 'studentId', required: false })
  @ApiQuery({ name: 'academicYearId', required: false })
  @ApiQuery({ name: 'termId', required: false })
  @ApiQuery({ name: 'status', required: false, enum: InvoiceStatus })
  @ApiQuery({ name: 'unpaidOnly', required: false, type: Boolean })
  @ApiQuery({ name: 'take', required: false, type: Number })
  @ApiQuery({ name: 'skip', required: false, type: Number })
  @ApiOperation({ summary: 'List invoices' })
  list(
    @CurrentTenant() tenant: Tenant,
    @Query('studentId') studentId?: string,
    @Query('academicYearId') academicYearId?: string,
    @Query('termId') termId?: string,
    @Query('status') status?: InvoiceStatus,
    @Query('unpaidOnly') unpaidOnly?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.service.list(tenant.id, {
      studentId,
      academicYearId,
      termId,
      status,
      unpaidOnly: unpaidOnly === 'true',
      take: take ? Number(take) : undefined,
      skip: skip ? Number(skip) : undefined,
    });
  }

  // Declared before @Get(':id') — otherwise "export" is captured as an id.
  @Get('export')
  @RequirePermissions('finance:export')
  @ApiQuery({ name: 'format', required: false, enum: ['csv', 'pdf'] })
  @ApiQuery({ name: 'academicYearId', required: false })
  @ApiQuery({ name: 'termId', required: false })
  @ApiQuery({ name: 'status', required: false, enum: InvoiceStatus })
  @ApiQuery({ name: 'unpaidOnly', required: false, type: Boolean })
  @ApiOperation({
    summary: 'Download the invoice register, branded with the school name and logo',
  })
  async export(
    @CurrentTenant() tenant: Tenant,
    @Res() reply: FastifyReply,
    @Query('format') format?: string,
    @Query('academicYearId') academicYearId?: string,
    @Query('termId') termId?: string,
    @Query('status') status?: InvoiceStatus,
    @Query('unpaidOnly') unpaidOnly?: string,
  ) {
    // Exports are a print of the whole filtered set, not a page of it.
    const { items } = await this.service.list(tenant.id, {
      academicYearId,
      termId,
      status,
      unpaidOnly: unpaidOnly === 'true',
      take: 200,
    });

    const filters = [
      status ? `status ${status}` : null,
      unpaidOnly === 'true' ? 'unpaid only' : null,
    ].filter(Boolean);

    const file = await this.exportService.render(tenant.id, parseFormat(format), {
      title: 'Invoice register',
      subtitle: filters.length ? filters.join(' · ') : undefined,
      fileName: 'invoice-register',
      columns: INVOICE_COLUMNS,
      rows: items,
      summary: [
        { label: 'Invoices', value: String(items.length) },
        {
          label: 'Total billed',
          value: formatAmount(money(sum(items.map((i) => i.total))), tenant.currency),
        },
        {
          label: 'Total outstanding',
          value: formatAmount(money(sum(items.map((i) => i.balance))), tenant.currency),
        },
      ],
    });
    return sendExport(reply, file);
  }

  @Get(':id')
  @RequirePermissions('finance:view')
  @ApiOperation({ summary: 'Get an invoice with lines and payments' })
  get(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(tenant.id, id);
  }

  @Post()
  @RequirePermissions('finance:create')
  @ApiOperation({ summary: 'Raise an invoice for one student' })
  create(@CurrentTenant() tenant: Tenant, @Body() dto: CreateInvoiceDto) {
    return this.service.create(tenant.id, dto);
  }

  @Post('generate')
  @RequirePermissions('finance:create')
  @ApiOperation({
    summary: 'Bill a whole class from its fee structure (skips already-billed students)',
  })
  generate(@CurrentTenant() tenant: Tenant, @Body() dto: GenerateInvoicesDto) {
    return this.service.generateForClass(tenant.id, dto);
  }

  @Patch(':id')
  @RequirePermissions('finance:update')
  @ApiOperation({ summary: 'Update an invoice (lines are DRAFT-only)' })
  update(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateInvoiceDto,
  ) {
    return this.service.update(tenant.id, id, dto);
  }

  @Patch(':id/status')
  @RequirePermissions('finance:approve')
  @ApiOperation({ summary: 'Issue or void an invoice' })
  setStatus(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InvoiceStatusDto,
  ) {
    return this.service.setStatus(tenant.id, id, dto.status);
  }

  @Delete(':id')
  @RequirePermissions('finance:delete')
  @ApiOperation({ summary: 'Delete an invoice (only while it has no payments)' })
  remove(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(tenant.id, id);
  }
}

@ApiTags('finance')
@ApiBearerAuth()
@RequireTenant()
@Controller('finance/payments')
export class PaymentsController {
  constructor(private readonly service: PaymentsService) {}

  @Get()
  @RequirePermissions('finance:view')
  @ApiQuery({ name: 'studentId', required: false })
  @ApiQuery({ name: 'method', required: false })
  @ApiQuery({ name: 'status', required: false, enum: PaymentStatus })
  @ApiQuery({ name: 'from', required: false, description: 'ISO date' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO date' })
  @ApiQuery({ name: 'take', required: false, type: Number })
  @ApiQuery({ name: 'skip', required: false, type: Number })
  @ApiOperation({ summary: 'List payments' })
  list(
    @CurrentTenant() tenant: Tenant,
    @Query('studentId') studentId?: string,
    @Query('method') method?: string,
    @Query('status') status?: PaymentStatus,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.service.list(tenant.id, {
      studentId,
      method,
      status,
      from,
      to,
      take: take ? Number(take) : undefined,
      skip: skip ? Number(skip) : undefined,
    });
  }

  @Get(':id')
  @RequirePermissions('finance:view')
  @ApiOperation({ summary: 'Get a payment with its allocations' })
  get(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(tenant.id, id);
  }

  @Post()
  @RequirePermissions('finance:create')
  @ApiOperation({ summary: 'Record a payment (auto-allocates oldest-first)' })
  create(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: CreatePaymentDto,
  ) {
    return this.service.create(tenant.id, dto, user.id);
  }

  @Patch(':id')
  @RequirePermissions('finance:update')
  @ApiOperation({ summary: 'Update a payment (bouncing it releases its invoices)' })
  update(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePaymentDto,
  ) {
    return this.service.update(tenant.id, id, dto);
  }

  @Post(':id/allocations')
  @RequirePermissions('finance:update')
  @ApiOperation({ summary: 'Replace how a payment is split across invoices' })
  allocate(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AllocatePaymentDto,
  ) {
    return this.service.allocate(tenant.id, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('finance:delete')
  @ApiOperation({ summary: 'Delete a payment and release its invoices' })
  remove(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(tenant.id, id);
  }
}

@ApiTags('finance')
@ApiBearerAuth()
@RequireTenant()
@Controller('finance/accounts')
export class StudentAccountsController {
  constructor(
    private readonly service: StudentAccountsService,
    private readonly exportService: ExportService,
  ) {}

  @Get()
  @RequirePermissions('finance:view')
  @ApiQuery({ name: 'campusId', required: false })
  @ApiQuery({ name: 'minBalance', required: false, type: Number })
  @ApiQuery({ name: 'take', required: false, type: Number })
  @ApiOperation({ summary: 'Outstanding balances, biggest debtor first' })
  list(
    @CurrentTenant() tenant: Tenant,
    @Query('campusId') campusId?: string,
    @Query('minBalance') minBalance?: string,
    @Query('take') take?: string,
  ) {
    return this.service.list(tenant.id, {
      campusId,
      minBalance: minBalance ? Number(minBalance) : undefined,
      take: take ? Number(take) : undefined,
    });
  }

  // Declared before @Get(':studentId') — otherwise "export" is captured as an id.
  @Get('export')
  @RequirePermissions('finance:export')
  @ApiQuery({ name: 'format', required: false, enum: ['csv', 'pdf'] })
  @ApiQuery({ name: 'campusId', required: false })
  @ApiQuery({ name: 'minBalance', required: false, type: Number })
  @ApiOperation({
    summary: 'Download the fee balances statement, branded with the school name and logo',
  })
  async export(
    @CurrentTenant() tenant: Tenant,
    @Res() reply: FastifyReply,
    @Query('format') format?: string,
    @Query('campusId') campusId?: string,
    @Query('minBalance') minBalance?: string,
  ) {
    const rows = await this.service.list(tenant.id, {
      campusId,
      minBalance: minBalance ? Number(minBalance) : undefined,
      take: 500,
    });

    const file = await this.exportService.render(tenant.id, parseFormat(format), {
      title: 'Fee balances',
      subtitle:
        minBalance !== undefined ? `balance of ${minBalance} and above` : undefined,
      fileName: 'fee-balances',
      columns: BALANCE_COLUMNS,
      rows,
      summary: [
        { label: 'Students', value: String(rows.length) },
        {
          label: 'Total outstanding',
          value: formatAmount(
            money(rows.reduce((total, row) => total.plus(row.balance), ZERO)),
            tenant.currency,
          ),
        },
      ],
    });
    return sendExport(reply, file);
  }

  @Get(':studentId')
  @RequirePermissions('finance:view')
  @ApiOperation({ summary: "One student's fee account" })
  get(
    @CurrentTenant() tenant: Tenant,
    @Param('studentId', ParseUUIDPipe) studentId: string,
  ) {
    return this.service.get(tenant.id, studentId);
  }
}
