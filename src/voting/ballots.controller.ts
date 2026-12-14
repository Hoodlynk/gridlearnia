import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { RateLimit, perMinute } from '../rate-limit/decorators/rate-limit.decorator';
import { AnyMember } from '../rbac/decorators/access.decorator';
import { BallotsService } from './ballots.service';
import { CastBallotDto, VerifyReceiptDto } from './dto/voting.dto';

/**
 * The voter's side. Open to anyone in the school (students, parents, staff,
 * board members): the service shows each person only the votes they are on
 * the list for.
 */
@ApiTags('voting')
@ApiBearerAuth()
@RequireTenant()
@AnyMember()
@Controller()
export class BallotsController {
  constructor(private readonly ballots: BallotsService) {}

  @Get('ballots')
  @ApiOperation({ summary: 'Votes I am on the list for: open first' })
  mine(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.ballots.mine(tenant.id, user.id);
  }

  @Get('ballots/:id')
  @ApiOperation({ summary: 'My ballot paper, and the results once they are out' })
  get(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.ballots.get(tenant.id, user.id, id);
  }

  @Post('ballots/:id')
  @HttpCode(200)
  @RateLimit(perMinute(10))
  @ApiOperation({ summary: 'Cast my ballot; returns the receipt, shown only this once' })
  cast(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CastBallotDto,
  ) {
    return this.ballots.cast(tenant.id, user.id, id, dto);
  }

  @Post('ballots/:id/verify')
  @HttpCode(200)
  @RateLimit(perMinute(10))
  @ApiOperation({ summary: 'What the ballot with this receipt recorded' })
  verify(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyReceiptDto,
  ) {
    return this.ballots.verify(tenant.id, user.id, id, dto.receipt);
  }

  @Get('news')
  @ApiOperation({ summary: 'School news for me, newest first' })
  news(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Query('limit') limit?: string,
  ) {
    return this.ballots.news(tenant.id, user.id, Number(limit) || 20);
  }
}
